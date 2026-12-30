/**
 * Bounded Graph Expansion Service
 *
 * Expands hybrid retrieval seeds through the knowledge graph to add nearby
 * code chunks (dependencies, dependents, routes, DB access, tests) with
 * explicit graph provenance.
 */

import type { Pool, QueryResultRow } from "pg";
import {
  createGraphTraversal,
  type EdgeType,
  type GraphNodeDetails,
  type GraphTraversal,
  type TraversalNode,
} from "../graph/traversal";
import type { HybridResult } from "../retrieval/hybrid-engine";

const GRAPH_EXPANSION_EDGE_TYPES: EdgeType[] = [
  "IMPORTS",
  "CALLS",
  "USES",
  "EXTENDS",
  "IMPLEMENTS",
  "ROUTES_TO",
  "READS_FROM",
  "WRITES_TO",
  "REFERENCES",
  "TESTS",
];

export interface GraphExpansionOptions {
  /** Maximum number of hybrid seed results used as graph entry points */
  maxSeeds?: number;
  /** Maximum graph traversal depth (clamped to 1-2) */
  maxGraphHops?: number;
  /** Maximum number of neighboring graph nodes to expand */
  maxGraphNodes?: number;
  /** Per-hop score decay applied to graph-derived results */
  seedScoreDecay?: number;
}

interface ChunkRow extends QueryResultRow {
  id: string;
  file_path: string | null;
  symbol_name: string | null;
  line_start: number | null;
  line_end: number | null;
  content: string | null;
}

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), min), max);
}

export class GraphExpansionService {
  private readonly traversal: GraphTraversal;

  constructor(
    private readonly pool: Pool,
    traversal?: GraphTraversal,
  ) {
    this.traversal = traversal ?? createGraphTraversal(pool);
  }

  async expand(
    seeds: HybridResult[],
    repoId: string,
    branch: string,
    options: GraphExpansionOptions = {},
  ): Promise<HybridResult[]> {
    if (seeds.length === 0) return [];

    const maxSeeds = clampInt(options.maxSeeds, 5, 1, 10);
    const maxGraphHops = clampInt(options.maxGraphHops, 1, 1, 2);
    const maxGraphNodes = clampInt(options.maxGraphNodes, 20, 1, 100);
    const decay =
      options.seedScoreDecay !== undefined &&
      Number.isFinite(options.seedScoreDecay)
        ? Math.max(0, options.seedScoreDecay)
        : 0.75;

    const topSeeds = seeds.slice(0, maxSeeds);
    const identifiers = Array.from(
      new Set(
        topSeeds
          .flatMap((seed) => [seed.symbol_name, seed.file_path])
          .filter((value): value is string => Boolean(value?.trim())),
      ),
    );
    if (identifiers.length === 0) return [];

    try {
      const seedNodeIds = await this.traversal.resolveNodeIds(
        repoId,
        branch,
        identifiers,
      );
      if (seedNodeIds.length === 0) return [];

      const seedNodeIdSet = new Set(seedNodeIds);
      const [outgoing, incoming] = await Promise.all([
        this.traversal.traverse(seedNodeIds, {
          repoId,
          branch,
          edgeTypes: GRAPH_EXPANSION_EDGE_TYPES,
          maxDepth: maxGraphHops,
          direction: "outgoing",
        }),
        this.traversal.traverse(seedNodeIds, {
          repoId,
          branch,
          edgeTypes: GRAPH_EXPANSION_EDGE_TYPES,
          maxDepth: maxGraphHops,
          direction: "incoming",
        }),
      ]);

      const nodeById = new Map<string, TraversalNode>();
      for (const node of [...outgoing.nodes, ...incoming.nodes]) {
        if (seedNodeIdSet.has(node.id)) continue;
        const existing = nodeById.get(node.id);
        if (!existing || node.depth < existing.depth) {
          nodeById.set(node.id, node);
        }
      }

      const candidates = Array.from(nodeById.values())
        .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))
        .slice(0, maxGraphNodes);
      if (candidates.length === 0) return [];

      const details = await this.traversal.getNodeDetails(
        repoId,
        branch,
        candidates.map((node) => node.id),
      );
      const detailById = new Map(details.map((detail) => [detail.id, detail]));
      const filePaths = Array.from(
        new Set(
          details
            .map((detail) => detail.file_path)
            .filter((value): value is string => Boolean(value)),
        ),
      );
      if (filePaths.length === 0) return [];

      const chunks = await this.fetchChunks(
        repoId,
        branch,
        filePaths,
        maxGraphNodes,
      );
      const chunksByFile = new Map<string, ChunkRow[]>();
      for (const chunk of chunks) {
        if (!chunk.file_path) continue;
        const existing = chunksByFile.get(chunk.file_path) ?? [];
        existing.push(chunk);
        chunksByFile.set(chunk.file_path, existing);
      }

      const seedIds = new Set(seeds.map((seed) => seed.id));
      const baseScore = Math.max(...topSeeds.map((seed) => seed.score), 0);
      const seen = new Set<string>();
      const results: HybridResult[] = [];

      for (const node of candidates) {
        const detail = detailById.get(node.id);
        if (!detail?.file_path) continue;
        const chunk = this.findChunkForNode(
          detail,
          chunksByFile.get(detail.file_path) ?? [],
        );
        if (!chunk || seedIds.has(chunk.id) || seen.has(chunk.id)) continue;
        seen.add(chunk.id);

        const lineStart = chunk.line_start ?? detail.line_start ?? 0;
        const lineEnd = chunk.line_end ?? detail.line_end ?? lineStart;
        results.push({
          id: chunk.id,
          score: baseScore * Math.pow(decay, node.depth),
          file_path: chunk.file_path ?? detail.file_path,
          symbol_name: chunk.symbol_name ?? detail.symbol_name ?? detail.name,
          line_range: [lineStart, lineEnd],
          content: chunk.content ?? "",
          source: ["graph"],
        });
      }

      return results;
    } catch (error) {
      console.warn(
        `Graph expansion failed for ${repoId}/${branch}:`,
        error instanceof Error ? error.message : error,
      );
      return [];
    }
  }

  private async fetchChunks(
    repoId: string,
    branch: string,
    filePaths: string[],
    maxGraphNodes: number,
  ): Promise<ChunkRow[]> {
    const result = await this.pool.query<ChunkRow>(
      `SELECT id, file_path, symbol_name, line_start, line_end, content
       FROM chunks
       WHERE repo_id = $1 AND branch = $2 AND file_path = ANY($3::text[])
       ORDER BY file_path, line_start, id
       LIMIT $4`,
      [repoId, branch, filePaths, Math.max(maxGraphNodes * 4, 20)],
    );
    return result.rows;
  }

  private findChunkForNode(
    detail: GraphNodeDetails,
    chunks: ChunkRow[],
  ): ChunkRow | undefined {
    if (chunks.length === 0) return undefined;

    if (detail.symbol_name) {
      const symbolMatch = chunks.find(
        (chunk) => chunk.symbol_name === detail.symbol_name,
      );
      if (symbolMatch) return symbolMatch;
    }

    const lineStart = detail.line_start;
    const lineEnd = detail.line_end;
    if (lineStart !== null && lineEnd !== null) {
      const overlapping = chunks.find((chunk) => {
        if (chunk.line_start === null || chunk.line_end === null) return false;
        return chunk.line_start <= lineEnd && chunk.line_end >= lineStart;
      });
      if (overlapping) return overlapping;
    }

    return chunks[0];
  }
}
