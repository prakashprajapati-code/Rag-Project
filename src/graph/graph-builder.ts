/**
 * Knowledge Graph Builder (pipeline graph stage)
 *
 * Converts indexed chunks into normalized graph nodes and edges:
 * - File, Function, Class, Method, Interface, Type, Enum, Variable
 * - APIRoute, DBTable, Config, Doc, Test, ExternalDep
 * - DEFINES, IMPORTS, ROUTES_TO edges
 *
 * File-scoped nodes/edges are replaced atomically for changed/deleted files
 * so stale graph data is removed during incremental indexing.
 */

import { createHash } from "node:crypto";
import type {
  IndexChange,
  IndexableChunk,
  SqlClient,
} from "../indexers/incremental-indexer";

export type GraphNodeType =
  | "File"
  | "Function"
  | "Class"
  | "Method"
  | "Interface"
  | "Type"
  | "Enum"
  | "Variable"
  | "Module"
  | "APIRoute"
  | "DBTable"
  | "Config"
  | "Test"
  | "Doc"
  | "ExternalDep";

export type GraphEdgeType =
  | "IMPORTS"
  | "EXPORTS"
  | "DEFINES"
  | "CALLS"
  | "USES"
  | "IMPLEMENTS"
  | "EXTENDS"
  | "TESTS"
  | "REFERENCES"
  | "ROUTES_TO"
  | "READS_FROM"
  | "WRITES_TO";

export interface GraphNodeRow {
  id: string;
  repoId: string;
  branch: string;
  nodeType: GraphNodeType;
  name: string;
  filePath: string | null;
  symbolName: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  metadata: Record<string, unknown>;
}

export interface GraphEdgeRow {
  id: string;
  repoId: string;
  branch: string;
  sourceId: string;
  targetId: string;
  edgeType: GraphEdgeType;
  filePath: string | null;
  metadata: Record<string, unknown>;
}

export interface GraphBuildResult {
  nodes: GraphNodeRow[];
  edges: GraphEdgeRow[];
}

export interface GraphApplyResult {
  nodesWritten: number;
  edgesWritten: number;
}

function stableGraphId(prefix: string, parts: string[]): string {
  const hash = createHash("sha1").update(parts.join("|")).digest("hex");
  return `${prefix}_${hash}`;
}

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

function nodeKey(node: GraphNodeRow): string {
  return `${node.repoId}|${node.branch}|${node.nodeType}|${node.name}|${node.filePath ?? ""}`;
}

function edgeKey(edge: GraphEdgeRow): string {
  return `${edge.repoId}|${edge.branch}|${edge.sourceId}|${edge.targetId}|${edge.edgeType}`;
}

export class GraphBuilder {
  buildFileGraph(change: IndexChange): GraphBuildResult {
    const nodes = new Map<string, GraphNodeRow>();
    const edges = new Map<string, GraphEdgeRow>();

    const addNode = (node: GraphNodeRow): string => {
      const existing = nodes.get(nodeKey(node));
      if (existing) return existing.id;
      nodes.set(nodeKey(node), node);
      return node.id;
    };

    const addEdge = (
      sourceId: string,
      targetId: string,
      edgeType: GraphEdgeType,
      metadata: Record<string, unknown> = {},
    ): void => {
      const edge: GraphEdgeRow = {
        id: stableGraphId("edge", [
          change.repoId,
          change.branch,
          sourceId,
          targetId,
          edgeType,
        ]),
        repoId: change.repoId,
        branch: change.branch,
        sourceId,
        targetId,
        edgeType,
        filePath: change.filePath,
        metadata,
      };
      edges.set(edgeKey(edge), edge);
    };

    const chunks = change.newChunks ?? [];
    const firstChunk = chunks[0];

    const fileId = stableGraphId("node", [
      change.repoId,
      change.branch,
      "File",
      change.filePath,
      "",
    ]);
    addNode({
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

    if (
      change.contentHash &&
      /(?:^|\/)(?:__tests__|tests?|spec)\//.test(change.filePath)
    ) {
      const testId = stableGraphId("node", [
        change.repoId,
        change.branch,
        "Test",
        change.filePath,
        change.filePath,
      ]);
      addNode({
        id: testId,
        repoId: change.repoId,
        branch: change.branch,
        nodeType: "Test",
        name: change.filePath,
        filePath: change.filePath,
        symbolName: null,
        lineStart: 1,
        lineEnd: null,
        metadata: {},
      });
      addEdge(fileId, testId, "TESTS");
    }

    const addedDbTables = new Set<string>();
    const addedConfigs = new Set<string>();
    const addedDocs = new Set<string>();
    const addedRoutes = new Set<string>();
    const addedImports = new Set<string>();

    for (const chunk of chunks) {
      this.collectChunkGraph(change, fileId, chunk, addNode, addEdge, {
        addedDbTables,
        addedConfigs,
        addedDocs,
        addedRoutes,
        addedImports,
      });
    }

    return {
      nodes: Array.from(nodes.values()),
      edges: Array.from(edges.values()),
    };
  }

  private collectChunkGraph(
    change: IndexChange,
    fileId: string,
    chunk: IndexableChunk,
    addNode: (node: GraphNodeRow) => string,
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
      addedImports: Set<string>;
    },
  ): void {
    const artifactType = chunk.artifactType ?? "code";

    if (artifactType === "schema" && chunk.dbTable) {
      if (!seen.addedDbTables.has(chunk.dbTable)) {
        seen.addedDbTables.add(chunk.dbTable);
        const targetId = stableGraphId("node", [
          change.repoId,
          change.branch,
          "DBTable",
          chunk.dbTable,
          change.filePath,
        ]);
        addNode({
          id: targetId,
          repoId: change.repoId,
          branch: change.branch,
          nodeType: "DBTable",
          name: chunk.dbTable,
          filePath: change.filePath,
          symbolName: chunk.dbTable,
          lineStart: chunk.lineStart ?? null,
          lineEnd: chunk.lineEnd ?? null,
          metadata: {
            dbColumn: chunk.dbColumn ?? null,
            language: chunk.language ?? null,
          },
        });
        addEdge(fileId, targetId, "DEFINES");
        // Add READS_FROM edge if the file contains read operations on the DB table
        if (
          chunk.symbolName &&
          /(?:db|prisma|sequelize|knex|dataSource)\.(?:query|find|findMany|findOne|select)/i.test(
            chunk.symbolName,
          )
        ) {
          addEdge(targetId, fileId, "READS_FROM", { symbol: chunk.symbolName });
        }
        // Add WRITES_TO edge if the file contains write operations on the DB table
        if (
          chunk.symbolName &&
          /(?:db|prisma|sequelize|knex|dataSource)\.(?:create|save|update|upsert|insert)/i.test(
            chunk.symbolName,
          )
        ) {
          addEdge(targetId, fileId, "WRITES_TO", { symbol: chunk.symbolName });
        }
      }
    }

    if (chunk.apiRoute) {
      const routeName = `${chunk.apiMethod ?? "ROUTE"} ${chunk.apiRoute}`;
      if (!seen.addedRoutes.has(routeName)) {
        seen.addedRoutes.add(routeName);
        const targetId = stableGraphId("node", [
          change.repoId,
          change.branch,
          "APIRoute",
          routeName,
          change.filePath,
        ]);
        addNode({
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
        addEdge(fileId, targetId, "DEFINES");
        // Link route to handler/middleware symbols when available.
        for (const binding of [
          chunk.apiHandler ?? null,
          ...(chunk.routeMiddlewares ?? []),
        ]) {
          if (!binding) continue;
          const bindingName = binding.replace(/[()\s]/g, "");
          // Skip inline arrow/function expressions; only graph named handlers
          // and middleware identifiers (e.g. controller.list, authMiddleware).
          if (
            !bindingName ||
            bindingName.length > 128 ||
            !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(bindingName)
          ) {
            continue;
          }
          const bindingId = stableGraphId("node", [
            change.repoId,
            change.branch,
            "Function",
            `handler:${bindingName}`,
            "",
          ]);
          addNode({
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
          addEdge(targetId, bindingId, "ROUTES_TO", { binding: bindingName });
        }
      }
    }

    if (artifactType === "config") {
      const configName = chunk.symbolName ?? change.filePath;
      if (!seen.addedConfigs.has(configName)) {
        seen.addedConfigs.add(configName);
        const targetId = stableGraphId("node", [
          change.repoId,
          change.branch,
          "Config",
          configName,
          change.filePath,
        ]);
        addNode({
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
        addEdge(fileId, targetId, "DEFINES");
      }
    }

    if (artifactType === "doc") {
      const docName = chunk.symbolName ?? change.filePath;
      if (!seen.addedDocs.has(docName)) {
        seen.addedDocs.add(docName);
        const targetId = stableGraphId("node", [
          change.repoId,
          change.branch,
          "Doc",
          docName,
          change.filePath,
        ]);
        addNode({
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
        addEdge(fileId, targetId, "DEFINES");
      }
    }

    if (
      (artifactType === "code" || artifactType === "test") &&
      chunk.symbolName
    ) {
      const nodeType = symbolTypeToNodeType(chunk.symbolType ?? null);
      if (nodeType) {
        const targetId = stableGraphId("node", [
          change.repoId,
          change.branch,
          nodeType,
          chunk.symbolName,
          change.filePath,
        ]);
        addNode({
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
        addEdge(fileId, targetId, "DEFINES");
      }
    }

    for (const importPath of chunk.keyImports ?? []) {
      if (!importPath || seen.addedImports.has(importPath)) continue;
      seen.addedImports.add(importPath);
      const isLocal = importPath.startsWith(".") || importPath.startsWith("@/");
      const depType: GraphNodeType = isLocal ? "Module" : "ExternalDep";
      const depId = stableGraphId("node", [
        change.repoId,
        change.branch,
        depType,
        importPath,
        "",
      ]);
      addNode({
        id: depId,
        repoId: change.repoId,
        branch: change.branch,
        nodeType: depType,
        name: importPath,
        filePath: null,
        symbolName: null,
        lineStart: null,
        lineEnd: null,
        metadata: { local: isLocal },
      });
      addEdge(fileId, depId, "IMPORTS");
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
          const pathsToCleanup = new Set<string>([change.filePath]);
          if (
            change.changeType === "renamed" &&
            change.oldFilePath &&
            change.oldFilePath !== change.filePath
          ) {
            pathsToCleanup.add(change.oldFilePath);
          }
          const paths = Array.from(pathsToCleanup);

          await pooled.query(
            `DELETE FROM graph_edges
             WHERE repo_id = $1 AND branch = $2 AND file_path = ANY($3::text[])`,
            [change.repoId, change.branch, paths],
          );
          await pooled.query(
            `DELETE FROM graph_nodes
             WHERE repo_id = $1 AND branch = $2 AND file_path = ANY($3::text[])`,
            [change.repoId, change.branch, paths],
          );

          if (change.changeType === "deleted") continue;

          const { nodes, edges } = this.buildFileGraph(change);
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
