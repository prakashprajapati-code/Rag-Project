/**
 * Hybrid Retrieval Engine
 *
 * Combines vector similarity, lexical FTS, exact lookups and fuzzy trigram
 * search via weighted RRF, optional chunk merging, and optional reranking.
 */

import { Pool } from "pg";
import { fuseRrf } from "./rrf-fusion";
import { createReranker } from "./reranker";
import {
  runExactRetrievers,
  type ExactRetrievalResult,
} from "./exact-symbol-retrieval";
import {
  executeFtsSearch,
  executeTrgmSearch,
  getChunksByIds,
  type ChunkRecord,
  type LexicalHit,
} from "./postgres-fts";
import { mergeAndDeduplicate, type ChunkMetadata } from "./chunk-merger";

/** All possible retrieval source types */
export type SourceType =
  | "vector"
  | "lexical"
  | "exact"
  | "fuzzy"
  | "graph"
  | "file_path"
  | "api_route"
  | "db_table"
  | "config_key"
  | "doc";

export interface HybridResult {
  id: string;
  score: number;
  file_path: string;
  symbol_name: string;
  line_range: [number, number];
  content?: string;
  source: SourceType[];
}

export interface HybridEngineConfig {
  /** RRF k parameter (typically 40-60, default 60) */
  rrfK?: number;
  /** Source weights for vector, lexical, exact, fuzzy retrieval */
  sourceWeights?: {
    vector?: number;
    lexical?: number;
    exact?: number;
    fuzzy?: number;
  };
  /** Optional reranker configuration */
  reranker?: {
    type: "heuristic" | "cross-encoder" | "auto";
    model?: string;
    endpoint?: string;
    apiKey?: string;
    maxTimeMs?: number;
    useCrossEncoder?: boolean;
  };
  /** Maximum number of results to return */
  limit?: number;
  /** Whether to merge overlapping chunks in results */
  mergeChunks?: boolean;
  /** Whether to apply reranking after fusion/merge */
  rerank?: boolean;
  /** Caller permissions for RBAC SQL scoping */
  permissions?: string[];
}

interface MetadataEntry {
  id: string;
  file_path: string;
  symbol_name: string;
  line_start: number;
  line_end: number;
  content: string;
}

export class HybridEngine {
  private config: Required<
    Omit<HybridEngineConfig, "reranker" | "permissions">
  > & {
    reranker?: HybridEngineConfig["reranker"];
    permissions?: string[];
  };
  private dbPool: Pool;

  constructor(dbPool: Pool, config: HybridEngineConfig = {}) {
    this.dbPool = dbPool;
    this.config = {
      rrfK: config.rrfK ?? 60,
      sourceWeights: {
        vector: config.sourceWeights?.vector ?? 1.0,
        lexical: config.sourceWeights?.lexical ?? 1.0,
        exact: config.sourceWeights?.exact ?? 1.5,
        fuzzy: config.sourceWeights?.fuzzy ?? 0.8,
      },
      reranker: config.reranker,
      limit: config.limit ?? 10,
      mergeChunks: config.mergeChunks ?? true,
      rerank: config.rerank ?? false,
      permissions: config.permissions,
    };
  }

  /**
   * Execute full hybrid search:
   * parallel retrieval → weighted RRF → chunk merge → optional rerank
   */
  async search(
    query: string,
    repoId: string,
    branch: string,
    vectorResults: Array<{ id: string; score: number }>,
  ): Promise<{
    results: HybridResult[];
    meta: {
      totalSources: number;
      executionTime: number;
      rerankApplied: boolean;
      mergeApplied: boolean;
    };
  }> {
    const startTime = Date.now();
    const limit = this.config.limit;
    const permissions = this.config.permissions;

    // 1. Parallel retrieval across lexical, fuzzy trigram, and all exact lookups
    const [lexicalResults, fuzzyResults, exactResultSets] = await Promise.all([
      executeFtsSearch(query, repoId, branch, this.dbPool, {
        limit,
        permissions,
      }),
      executeTrgmSearch(query, repoId, branch, this.dbPool, {
        limit,
        permissions,
      }),
      runExactRetrievers(query, repoId, branch, this.dbPool, permissions),
    ]);

    const metadata = new Map<string, MetadataEntry>();
    const exactCategories = new Map<string, SourceType[]>();

    const putMetadata = (
      id: string,
      file_path: string,
      symbol_name: string,
      line_start: number,
      line_end: number,
      content: string,
    ): void => {
      if (!metadata.has(id)) {
        metadata.set(id, {
          id,
          file_path,
          symbol_name,
          line_start,
          line_end,
          content,
        });
      }
    };

    const recordHit = (hit: LexicalHit): void => {
      putMetadata(
        hit.id,
        hit.file_path,
        hit.symbol_name,
        hit.line_start,
        hit.line_end,
        hit.content,
      );
    };

    lexicalResults.forEach(recordHit);
    fuzzyResults.forEach(recordHit);

    const exactGroups: Array<{
      category: SourceType;
      hits: ExactRetrievalResult[];
    }> = [
      { category: "exact", hits: exactResultSets.symbolResults },
      { category: "file_path", hits: exactResultSets.filePathResults },
      { category: "api_route", hits: exactResultSets.apiRouteResults },
      { category: "db_table", hits: exactResultSets.dbTableResults },
      { category: "config_key", hits: exactResultSets.configKeyResults },
      { category: "doc", hits: exactResultSets.docResults },
    ];

    const exactMap = new Map<string, { id: string; score: number }>();
    for (const { category, hits } of exactGroups) {
      for (const hit of hits) {
        putMetadata(
          hit.id,
          hit.file_path,
          hit.symbol_name,
          hit.line_range[0],
          hit.line_range[1],
          hit.content ?? "",
        );
        const categories = exactCategories.get(hit.id) ?? [];
        if (!categories.includes(category)) {
          categories.push(category);
          exactCategories.set(hit.id, categories);
        }
        if (!exactMap.has(hit.id)) {
          exactMap.set(hit.id, { id: hit.id, score: 1 });
        }
      }
    }

    // Fetch metadata for ids that only came from the vector store
    const missingVectorIds = Array.from(
      new Set(
        vectorResults
          .map((result) => result.id)
          .filter((id) => !metadata.has(id)),
      ),
    );

    if (missingVectorIds.length > 0) {
      const fetched: ChunkRecord[] = await getChunksByIds(
        missingVectorIds,
        repoId,
        branch,
        this.dbPool,
        permissions,
      );
      for (const record of fetched) {
        putMetadata(
          record.id,
          record.file_path,
          record.symbol_name,
          record.line_start,
          record.line_end,
          record.content,
        );
      }
    }

    // 2. Weighted Reciprocal Rank Fusion
    const exactFused = Array.from(exactMap.values());
    const fused = fuseRrf(
      vectorResults,
      lexicalResults.map((result) => ({
        id: result.id,
        score: result.score,
      })),
      exactFused,
      fuzzyResults.map((result) => ({
        id: result.id,
        score: result.score,
      })),
      {
        k: this.config.rrfK,
        sourceWeights: this.config.sourceWeights,
      },
    );

    // 3. Map fused ids back to full result metadata
    let results: HybridResult[] = fused.map((fusedResult) => {
      const meta = metadata.get(fusedResult.id);
      const source: SourceType[] = [];

      if (fusedResult.ranks.vector !== undefined) source.push("vector");
      if (fusedResult.ranks.lexical !== undefined) source.push("lexical");
      if (fusedResult.ranks.exact !== undefined) source.push("exact");
      if (fusedResult.ranks.fuzzy !== undefined) source.push("fuzzy");

      for (const category of exactCategories.get(fusedResult.id) ?? []) {
        if (!source.includes(category)) source.push(category);
      }

      return {
        id: fusedResult.id,
        score: fusedResult.fusedScore,
        file_path: meta?.file_path ?? "",
        symbol_name: meta?.symbol_name ?? "",
        line_range: meta
          ? [meta.line_start, meta.line_end]
          : ([0, 0] as [number, number]),
        content: meta?.content,
        source,
      };
    });

    // 4. Merge duplicate / overlapping chunks from the same file
    let mergeApplied = false;
    if (this.config.mergeChunks && results.length > 0) {
      const mergeable = results.filter((result) => result.line_range[0] > 0);
      const passthrough = results.filter((result) => result.line_range[0] <= 0);

      if (mergeable.length > 0) {
        const chunks: ChunkMetadata[] = mergeable.map((result) => ({
          id: result.id,
          file_path: result.file_path,
          line_range: [...result.line_range] as [number, number],
          symbol_name: result.symbol_name,
          score: result.score,
          content: result.content,
          source: result.source[0],
          sources: result.source,
          retrievalSource: result.source.join(","),
        }));

        const merged = mergeAndDeduplicate(chunks);
        const mergedResults: HybridResult[] = merged.map((chunk) => {
          const source = (
            chunk.sources ??
            (chunk.retrievalSource ? chunk.retrievalSource.split(",") : [])
          ).filter(Boolean) as SourceType[];

          return {
            id: chunk.id,
            score: chunk.score,
            file_path: chunk.file_path,
            symbol_name: chunk.symbol_name,
            line_range: [...chunk.line_range] as [number, number],
            content: chunk.content,
            source: source.length > 0 ? source : ["vector"],
          };
        });

        results = [...mergedResults, ...passthrough].sort(
          (a, b) => b.score - a.score,
        );
        mergeApplied = true;
      }
    }

    // 5. Optional reranking (after RRF and chunk merge)
    let rerankApplied = false;
    if (this.config.rerank && results.length > 0) {
      const reranker = createReranker({
        type: this.config.reranker?.type ?? "auto",
        model: this.config.reranker?.model,
        rerankerConfig: {
          endpoint: this.config.reranker?.endpoint,
          apiKey: this.config.reranker?.apiKey,
          maxTimeMs: this.config.reranker?.maxTimeMs,
          useCrossEncoder: this.config.reranker?.useCrossEncoder,
        },
      });

      const byId = new Map(results.map((result) => [result.id, result]));
      const reranked = await reranker.rerank(
        query,
        results.map((result) => ({
          id: result.id,
          score: result.score,
          file_path: result.file_path,
          symbol_name: result.symbol_name,
          content: result.content,
        })),
      );

      results = reranked.map((rerankedResult) => {
        const original = byId.get(rerankedResult.id);
        if (!original) {
          return {
            id: rerankedResult.id,
            score: rerankedResult.score,
            file_path: rerankedResult.file_path,
            symbol_name: rerankedResult.symbol_name,
            line_range: [0, 0] as [number, number],
            content: rerankedResult.content,
            source: ["vector"] as SourceType[],
          };
        }
        return { ...original, score: rerankedResult.score };
      });
      rerankApplied = true;
    }

    const executionTime = Date.now() - startTime;
    const totalSources = [
      vectorResults,
      lexicalResults,
      exactFused,
      fuzzyResults,
    ].filter((source) => source.length > 0).length;

    return {
      results: results.slice(0, limit),
      meta: {
        totalSources,
        executionTime,
        rerankApplied,
        mergeApplied,
      },
    };
  }
}

/**
 * Convenience function to create a HybridEngine instance.
 */
export function createHybridEngine(
  dbPool: Pool,
  config: HybridEngineConfig = {},
): HybridEngine {
  return new HybridEngine(dbPool, config);
}

/**
 * Execute hybrid search with full pipeline:
 * parallel retrieval → RRF → chunk merge → optional rerank.
 */
export async function runHybridSearch(
  query: string,
  repoId: string,
  branch: string,
  db: Pool,
  vectorResults: Array<{ id: string; score: number }>,
  config: HybridEngineConfig = {},
) {
  const engine = createHybridEngine(db, config);
  return engine.search(query, repoId, branch, vectorResults);
}

export default HybridEngine;
