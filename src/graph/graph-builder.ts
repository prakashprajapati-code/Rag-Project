/**
 * Knowledge Graph Builder (pipeline graph stage)
 *
 * Converts indexed chunks and ts-morph semantic analysis into normalized graph
 * nodes and edges:
 * - File, Function, Class, Method, Interface, Type, Enum, Variable
 * - Module, Service, APIRoute, DBTable, Config, Test, Doc, ExternalDep
 * - DEFINES, IMPORTS, EXPORTS, CALLS, USES, EXTENDS, IMPLEMENTS, TESTS,
 *   REFERENCES, ROUTES_TO, READS_FROM, WRITES_TO
 *
 * File-scoped nodes/edges are replaced atomically for changed/deleted files
 * and inbound edges to removed symbols are cleaned up during incremental
 * indexing.
 */

import type {
  IndexChange,
  IndexableChunk,
  SqlClient,
} from "../indexers/incremental-indexer";
import { DbOperationExtractor } from "./framework-edges";
import { graphEdgeId, graphFileNodeId, graphNodeId } from "./graph-ids";
import type { ProjectGraphAnalysis } from "./relationship-discovery";
import {
  graphEdgeKey,
  type GraphApplyResult,
  type GraphBuildResult,
  type GraphEdgeRow,
  type GraphEdgeType,
  type GraphNodeRow,
  type GraphNodeType,
} from "./types";

export type {
  GraphApplyResult,
  GraphBuildResult,
  GraphEdgeRow,
  GraphEdgeType,
  GraphNodeRow,
  GraphNodeType,
} from "./types";

function symbolTypeToNodeType(symbolType: string | null): GraphNodeType | null {
  switch ((symbolType ?? "").toLowerCase()) {
    case "function":
      return "Function";
    case "class":
      return "Class";
    case "method":
      return "Method";
    case "interface":
      return "Interface";
    case "type":
      return "Type";
    case "enum":
      return "Enum";
    case "variable":
      return "Variable";
    default:
      return null;
  }
}

function isTestPath(filePath: string): boolean {
  return (
    /__tests__|\/tests?\//.test(filePath) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(filePath)
  );
}

export class GraphBuilder {
  private readonly dbExtractor = new DbOperationExtractor();

  constructor(private readonly analysis?: ProjectGraphAnalysis) {}

  private addNode = (
    nodes: Map<string, GraphNodeRow>,
    node: GraphNodeRow,
  ): string => {
    const existing = nodes.get(node.id);
    if (existing) {
      existing.metadata = { ...existing.metadata, ...node.metadata };
    } else {
      nodes.set(node.id, node);
    }
    return node.id;
  };

  private createEdge = (
    change: IndexChange,
    sourceId: string,
    targetId: string,
    edgeType: GraphEdgeType,
    metadata: Record<string, unknown> = {},
  ): GraphEdgeRow => ({
    id: graphEdgeId(change.repoId, change.branch, sourceId, targetId, edgeType),
    repoId: change.repoId,
    branch: change.branch,
    sourceId,
    targetId,
    edgeType,
    filePath: change.filePath,
    metadata,
  });

  private addEdge = (
    edges: Map<string, GraphEdgeRow>,
    edge: GraphEdgeRow,
  ): void => {
    if (!edges.has(graphEdgeKey(edge))) edges.set(graphEdgeKey(edge), edge);
  };

  buildFileGraph(change: IndexChange): GraphBuildResult {
    const nodes = new Map<string, GraphNodeRow>();
    const edges = new Map<string, GraphEdgeRow>();

    const addEdge = (
      sourceId: string,
      targetId: string,
      edgeType: GraphEdgeType,
      metadata: Record<string, unknown> = {},
    ): void =>
      this.addEdge(
        edges,
        this.createEdge(change, sourceId, targetId, edgeType, metadata),
      );

    const chunks = change.newChunks ?? [];
    const firstChunk = chunks[0];

    const fileId = graphFileNodeId(
      change.repoId,
      change.branch,
      change.filePath,
    );
    this.addNode(nodes, {
      id: fileId,
      repoId: change.repoId,
      branch: change.branch,
      nodeType: "File",
      name: change.filePath,
      filePath: change.filePath,
      symbolName: null,
      lineStart: 1,
      lineEnd: null,
      metadata: {
        language: firstChunk?.language ?? null,
        framework: firstChunk?.framework ?? null,
        contentHash: change.contentHash ?? null,
      },
    });

    if (isTestPath(change.filePath)) {
      const testId = graphNodeId(
        change.repoId,
        change.branch,
        "Test",
        change.filePath,
        change.filePath,
      );
      this.addNode(nodes, {
        id: testId,
        repoId: change.repoId,
        branch: change.branch,
        nodeType: "Test",
        name: change.filePath,
        filePath: change.filePath,
        symbolName: null,
        lineStart: 1,
        lineEnd: null,
        metadata: { testFile: true },
      });
      addEdge(fileId, testId, "DEFINES", { test: true });
    }

    const addedDbTables = new Set<string>();
    const addedConfigs = new Set<string>();
    const addedDocs = new Set<string>();
    const addedRoutes = new Set<string>();

    for (const chunk of chunks) {
      this.collectChunkGraph(change, fileId, chunk, nodes, addEdge, {
        addedDbTables,
        addedConfigs,
        addedDocs,
        addedRoutes,
      });
    }

    // Merge ts-morph semantic entities/relationships for this file.
    if (this.analysis) {
      const semantic = this.analysis.getFileGraph(change.filePath);
      for (const node of semantic.nodes) this.addNode(nodes, node);
      for (const edge of semantic.edges) this.addEdge(edges, edge);

      for (const operation of this.analysis.getDbOperations(change.filePath)) {
        const tableId = this.ensureDbTableNode(change, operation.table, nodes);
        const edgeType: GraphEdgeType =
          operation.operation === "write" ? "WRITES_TO" : "READS_FROM";
        addEdge(operation.sourceId, tableId, edgeType, {
          table: operation.table,
          raw: operation.raw ?? null,
          lineStart: operation.lineStart,
          lineEnd: operation.lineEnd,
        });
      }
    } else {
      // Fallback when builder is used standalone without semantic analysis.
      this.collectDbOperationsFromChunks(
        change,
        fileId,
        chunks,
        nodes,
        addEdge,
      );
    }

    return {
      nodes: Array.from(nodes.values()),
      edges: Array.from(edges.values()),
    };
  }

  private ensureDbTableNode(
    change: IndexChange,
    table: string,
    nodes: Map<string, GraphNodeRow>,
  ): string {
    const tableId = graphNodeId(
      change.repoId,
      change.branch,
      "DBTable",
      table,
      null,
    );
    this.addNode(nodes, {
      id: tableId,
      repoId: change.repoId,
      branch: change.branch,
      nodeType: "DBTable",
      name: table,
      filePath: null,
      symbolName: table,
      lineStart: null,
      lineEnd: null,
      metadata: { table },
    });
    return tableId;
  }

  private collectDbOperationsFromChunks(
    change: IndexChange,
    fileId: string,
    chunks: IndexableChunk[],
    nodes: Map<string, GraphNodeRow>,
    addEdge: (
      sourceId: string,
      targetId: string,
      edgeType: GraphEdgeType,
      metadata?: Record<string, unknown>,
    ) => void,
  ): void {
    for (const chunk of chunks) {
      const artifactType = chunk.artifactType ?? "code";
      if (artifactType !== "code" && artifactType !== "test") continue;
      const operations = this.dbExtractor.extract(chunk.content);
      if (operations.length === 0) continue;
      const sourceId = chunk.symbolName
        ? graphNodeId(
            change.repoId,
            change.branch,
            symbolTypeToNodeType(chunk.symbolType ?? null) ?? "Function",
            chunk.symbolName,
            change.filePath,
          )
        : fileId;
      for (const operation of operations) {
        const tableId = this.ensureDbTableNode(change, operation.table, nodes);
        addEdge(
          sourceId,
          tableId,
          operation.operation === "write" ? "WRITES_TO" : "READS_FROM",
          { table: operation.table, raw: operation.raw ?? null },
        );
      }
    }
  }

  private collectChunkGraph(
    change: IndexChange,
    fileId: string,
    chunk: IndexableChunk,
    nodes: Map<string, GraphNodeRow>,
    addEdge: (
      sourceId: string,
      targetId: string,
      edgeType: GraphEdgeType,
      metadata?: Record<string, unknown>,
    ) => void,
    seen: {
      addedDbTables: Set<string>;
      addedConfigs: Set<string>;
      addedDocs: Set<string>;
      addedRoutes: Set<string>;
    },
  ): void {
    const artifactType = chunk.artifactType ?? "code";

    if (artifactType === "schema" && chunk.dbTable) {
      if (!seen.addedDbTables.has(chunk.dbTable)) {
        seen.addedDbTables.add(chunk.dbTable);
        const targetId = this.ensureDbTableNode(change, chunk.dbTable, nodes);
        const existing = nodes.get(targetId);
        if (existing) {
          existing.lineStart = chunk.lineStart ?? existing.lineStart;
          existing.lineEnd = chunk.lineEnd ?? existing.lineEnd;
          existing.metadata = {
            ...existing.metadata,
            dbColumn: chunk.dbColumn ?? null,
            language: chunk.language ?? null,
            definedIn: change.filePath,
          };
        }
        addEdge(fileId, targetId, "DEFINES", { table: chunk.dbTable });
      }
    }

    if (chunk.apiRoute) {
      const routeName = `${chunk.apiMethod ?? "ROUTE"} ${chunk.apiRoute}`;
      if (!seen.addedRoutes.has(routeName)) {
        seen.addedRoutes.add(routeName);
        const targetId = graphNodeId(
          change.repoId,
          change.branch,
          "APIRoute",
          routeName,
          change.filePath,
        );
        this.addNode(nodes, {
          id: targetId,
          repoId: change.repoId,
          branch: change.branch,
          nodeType: "APIRoute",
          name: routeName,
          filePath: change.filePath,
          symbolName: chunk.symbolName ?? null,
          lineStart: chunk.lineStart ?? null,
          lineEnd: chunk.lineEnd ?? null,
          metadata: {
            routePath: chunk.apiRoute,
            routeMethod: chunk.apiMethod ?? null,
            handler: chunk.apiHandler ?? null,
            middlewares: chunk.routeMiddlewares ?? [],
            framework: chunk.framework ?? null,
          },
        });
        addEdge(fileId, targetId, "DEFINES", { route: chunk.apiRoute });

        const bindings = [
          chunk.apiHandler ?? null,
          ...(chunk.routeMiddlewares ?? []),
        ];
        for (const binding of bindings) {
          if (!binding) continue;
          const bindingName = binding.replace(/[()\s]/g, "");
          if (
            !bindingName ||
            bindingName.length > 128 ||
            !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(bindingName)
          ) {
            continue;
          }
          const resolvedIds =
            this.analysis?.findEntityIdsByName(bindingName) ?? [];
          let bindingId = resolvedIds[0];
          if (!bindingId) {
            bindingId = graphNodeId(
              change.repoId,
              change.branch,
              "Function",
              `handler:${bindingName}`,
              null,
            );
            this.addNode(nodes, {
              id: bindingId,
              repoId: change.repoId,
              branch: change.branch,
              nodeType: "Function",
              name: `handler:${bindingName}`,
              filePath: null,
              symbolName: bindingName,
              lineStart: null,
              lineEnd: null,
              metadata: { binding: true },
            });
          }
          addEdge(targetId, bindingId, "ROUTES_TO", {
            binding: bindingName,
            resolved: resolvedIds.length > 0,
          });
        }
      }
    }

    if (artifactType === "config") {
      const configName = chunk.symbolName ?? change.filePath;
      if (!seen.addedConfigs.has(configName)) {
        seen.addedConfigs.add(configName);
        const targetId = graphNodeId(
          change.repoId,
          change.branch,
          "Config",
          configName,
          change.filePath,
        );
        this.addNode(nodes, {
          id: targetId,
          repoId: change.repoId,
          branch: change.branch,
          nodeType: "Config",
          name: configName,
          filePath: change.filePath,
          symbolName: configName,
          lineStart: chunk.lineStart ?? null,
          lineEnd: chunk.lineEnd ?? null,
          metadata: {
            configKeys: chunk.configKey ?? null,
            framework: chunk.framework ?? null,
          },
        });
        addEdge(fileId, targetId, "DEFINES", { config: true });
      }
    }

    if (artifactType === "doc") {
      const docName = chunk.symbolName ?? change.filePath;
      if (!seen.addedDocs.has(docName)) {
        seen.addedDocs.add(docName);
        const targetId = graphNodeId(
          change.repoId,
          change.branch,
          "Doc",
          docName,
          change.filePath,
        );
        this.addNode(nodes, {
          id: targetId,
          repoId: change.repoId,
          branch: change.branch,
          nodeType: "Doc",
          name: docName,
          filePath: change.filePath,
          symbolName: docName,
          lineStart: chunk.lineStart ?? null,
          lineEnd: chunk.lineEnd ?? null,
          metadata: {},
        });
        addEdge(fileId, targetId, "DEFINES", { doc: true });

        if (this.analysis) {
          let refs = 0;
          for (const entityName of this.analysis.getKnownEntityNames()) {
            if (refs >= 25) break;
            if (entityName.length < 3) continue;
            if (!chunk.content.includes(entityName)) continue;
            const ids = this.analysis.findEntityIdsByName(entityName);
            if (ids.length === 0) continue;
            addEdge(targetId, ids[0], "REFERENCES", {
              entity: entityName,
              source: "doc",
            });
            refs++;
          }
        }
      }
    }

    if (
      (artifactType === "code" || artifactType === "test") &&
      chunk.symbolName
    ) {
      const nodeType = symbolTypeToNodeType(chunk.symbolType ?? null);
      if (nodeType) {
        const targetId = graphNodeId(
          change.repoId,
          change.branch,
          nodeType,
          chunk.symbolName,
          change.filePath,
        );
        this.addNode(nodes, {
          id: targetId,
          repoId: change.repoId,
          branch: change.branch,
          nodeType,
          name: chunk.symbolName,
          filePath: change.filePath,
          symbolName: chunk.symbolName,
          lineStart: chunk.lineStart ?? null,
          lineEnd: chunk.lineEnd ?? null,
          metadata: {
            symbolType: chunk.symbolType ?? null,
            language: chunk.language ?? null,
            framework: chunk.framework ?? null,
          },
        });
        addEdge(fileId, targetId, "DEFINES", { symbol: chunk.symbolName });
      }
    }
  }

  async applyChanges(
    changes: IndexChange[],
    dbClient: unknown,
  ): Promise<GraphApplyResult> {
    if (!changes || changes.length === 0) {
      return { nodesWritten: 0, edgesWritten: 0 };
    }

    const candidate = dbClient as SqlClient;
    if (
      !candidate ||
      (typeof candidate.query !== "function" &&
        typeof candidate.connect !== "function")
    ) {
      throw new Error(
        "GraphBuilder.applyChanges requires a database client with query()",
      );
    }

    const pooled: SqlClient & { release?: () => void } =
      typeof candidate.connect === "function"
        ? await candidate.connect()
        : candidate;
    const released = pooled !== candidate;

    let nodesWritten = 0;
    let edgesWritten = 0;

    try {
      await pooled.query("BEGIN");
      try {
        for (const change of changes) {
          const paths = new Set<string>([change.filePath]);
          if (
            change.changeType === "renamed" &&
            change.oldFilePath &&
            change.oldFilePath !== change.filePath
          ) {
            paths.add(change.oldFilePath);
          }
          const pathList = Array.from(paths);

          // Capture existing nodes for changed/old paths to clean inbound edges
          // when a symbol/gen file is removed or renamed.
          const oldNodeResult = await pooled.query(
            `SELECT id FROM graph_nodes
             WHERE repo_id = $1 AND branch = $2 AND file_path = ANY($3::text[])`,
            [change.repoId, change.branch, pathList],
          );
          const oldNodeIds = (
            (oldNodeResult.rows ?? []) as Array<{
              id: string;
            }>
          ).map((row) => row.id);

          // Remove edges originating from the affected paths/nodes.
          await pooled.query(
            `DELETE FROM graph_edges
             WHERE repo_id = $1 AND branch = $2
               AND (file_path = ANY($3::text[]) OR source_id = ANY($4::text[]))`,
            [change.repoId, change.branch, pathList, oldNodeIds],
          );
          await pooled.query(
            `DELETE FROM graph_nodes
             WHERE repo_id = $1 AND branch = $2 AND file_path = ANY($3::text[])`,
            [change.repoId, change.branch, pathList],
          );

          if (change.changeType === "deleted") {
            if (oldNodeIds.length > 0) {
              await pooled.query(
                `DELETE FROM graph_edges
                 WHERE repo_id = $1 AND branch = $2 AND target_id = ANY($3::text[])`,
                [change.repoId, change.branch, oldNodeIds],
              );
            }
            continue;
          }

          const { nodes, edges } = this.buildFileGraph(change);
          const newNodeIds = new Set(nodes.map((node) => node.id));
          const removedNodeIds = oldNodeIds.filter((id) => !newNodeIds.has(id));

          // Delete inbound edges from other files that pointed to symbols which
          // no longer exist in this file after modification/rename.
          if (removedNodeIds.length > 0) {
            await pooled.query(
              `DELETE FROM graph_edges
               WHERE repo_id = $1 AND branch = $2 AND target_id = ANY($3::text[])`,
              [change.repoId, change.branch, removedNodeIds],
            );
          }

          for (const node of nodes) {
            await pooled.query(
              `INSERT INTO graph_nodes (
                 id, repo_id, branch, node_type, name, file_path,
                 symbol_name, line_start, line_end, metadata, updated_at
               ) VALUES (
                 $1, $2, $3, $4, $5, $6,
                 $7, $8, $9, $10::jsonb, NOW()
               )
               ON CONFLICT (id) DO UPDATE SET
                 repo_id = EXCLUDED.repo_id,
                 branch = EXCLUDED.branch,
                 node_type = EXCLUDED.node_type,
                 name = EXCLUDED.name,
                 file_path = EXCLUDED.file_path,
                 symbol_name = EXCLUDED.symbol_name,
                 line_start = EXCLUDED.line_start,
                 line_end = EXCLUDED.line_end,
                 metadata = EXCLUDED.metadata,
                 updated_at = NOW()`,
              [
                node.id,
                node.repoId,
                node.branch,
                node.nodeType,
                node.name,
                node.filePath,
                node.symbolName,
                node.lineStart,
                node.lineEnd,
                JSON.stringify(node.metadata),
              ],
            );
            nodesWritten++;
          }

          for (const edge of edges) {
            await pooled.query(
              `INSERT INTO graph_edges (
                 id, repo_id, branch, source_id, target_id, edge_type,
                 file_path, metadata, updated_at
               ) VALUES (
                 $1, $2, $3, $4, $5, $6,
                 $7, $8::jsonb, NOW()
               )
               ON CONFLICT (id) DO UPDATE SET
                 source_id = EXCLUDED.source_id,
                 target_id = EXCLUDED.target_id,
                 edge_type = EXCLUDED.edge_type,
                 file_path = EXCLUDED.file_path,
                 metadata = EXCLUDED.metadata,
                 updated_at = NOW()`,
              [
                edge.id,
                edge.repoId,
                edge.branch,
                edge.sourceId,
                edge.targetId,
                edge.edgeType,
                edge.filePath,
                JSON.stringify(edge.metadata),
              ],
            );
            edgesWritten++;
          }
        }
        await pooled.query("COMMIT");
      } catch (error) {
        try {
          await pooled.query("ROLLBACK");
        } catch {
          // Preserve original error.
        }
        throw error;
      }
    } finally {
      if (released && typeof pooled.release === "function") {
        pooled.release();
      }
    }

    return { nodesWritten, edgesWritten };
  }
}
