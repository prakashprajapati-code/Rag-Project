/**
 * Weighted Reciprocal Rank Fusion (RRF)
 *
 * Combines multiple retrieval sources (vector, lexical, exact symbol)
 * using configurable k and source weights.
 *
 * RRF formula: score = sum(weight_i / (rank_i + k))
 *
 * Where:
 * - rank_i is the 1-based rank of a result in source i
 * - k is a free parameter, typically chosen from [40, 60]
 * - weight_i is a source-specific weight to emphasize certain retrieval modes
 */

import { weightedRRF } from "./postgres-fts";
import type { Reranker } from "./reranker";

/**
 * Interface for RRF configuration
 */
export interface RrfConfig {
  /** RRF k parameter (typically 40-60, default 60) */
  k?: number;
  /** Source weights for vector, lexical, exact, fuzzy retrieval */
  sourceWeights?: {
    vector?: number;
    lexical?: number;
    exact?: number;
    fuzzy?: number;
  };
  /** Optional reranker to apply after RRF */
  reranker?: {
    name: string;
    rerank: Reranker["rerank"];
  };
}

/**
 * Combine vector, lexical, and exact symbol search results via weighted RRF
 *
 * @param vectorResults - Results from vector similarity search (id, score)
 * @param lexicalResults - Results from lexical/FTS search (id, score)
 * @param exactResults - Results from exact symbol/search lookups (id, score)
 * @param fuzzyResults - Results from fuzzy/trigram search (id, score)
 * @param config - RRF configuration
 * @returns Fusion results sorted by fused score, with ranks per source
 */
export function fuseRrf(
  vectorResults: Array<{ id: string; score: number }>,
  lexicalResults: Array<{ id: string; score: number }>,
  exactResults: Array<{ id: string; score: number }>,
  fuzzyResults: Array<{ id: string; score: number }>,
  config: RrfConfig = {},
): Array<{
  id: string;
  fusedScore: number;
  ranks: {
    vector?: number;
    lexical?: number;
    exact?: number;
    fuzzy?: number;
  };
  sources: ("vector" | "lexical" | "exact" | "fuzzy")[];
}> {
  const k = config.k ?? 60;
  const weights = {
    vector: config.sourceWeights?.vector ?? 1.0,
    lexical: config.sourceWeights?.lexical ?? 1.0,
    exact: config.sourceWeights?.exact ?? 1.5,
    fuzzy: config.sourceWeights?.fuzzy ?? 0.8,
  };

  // Build map of results by source with ranks
  const resultsBySource = new Map<
    string,
    Array<{ id: string; score: number; rank: number }>
  >();

  // Vector results - assign ranks based on provided order
  const vectorRanked = vectorResults.map((r, i) => ({
    id: r.id,
    score: r.score,
    rank: i + 1,
  }));
  resultsBySource.set("vector", vectorRanked);

  // Lexical results - assign ranks
  const lexicalRanked = lexicalResults.map((r, i) => ({
    id: r.id,
    score: r.score,
    rank: i + 1,
  }));
  resultsBySource.set("lexical", lexicalRanked);

  // Exact results - assign ranks
  const exactRanked = exactResults.map((r, i) => ({
    id: r.id,
    score: r.score,
    rank: i + 1,
  }));
  resultsBySource.set("exact", exactRanked);

  // Fuzzy results - assign ranks
  const fuzzyRanked = fuzzyResults.map((r, i) => ({
    id: r.id,
    score: r.score,
    rank: i + 1,
  }));
  resultsBySource.set("fuzzy", fuzzyRanked);

  // Apply weighted RRF
  const fused = weightedRRF(resultsBySource, k, weights);

  // Map fused results - weightedRRF returns { id, fusedScore, ranks }
  return fused
    .map((fusedResult) => ({
      id: fusedResult.id,
      fusedScore: fusedResult.fusedScore,
      ranks: fusedResult.ranks,
      sources: [
        "vector" in fusedResult.ranks ? "vector" : "",
        "lexical" in fusedResult.ranks ? "lexical" : "",
        "exact" in fusedResult.ranks ? "exact" : "",
        "fuzzy" in fusedResult.ranks ? "fuzzy" : "",
      ].filter(Boolean) as ("vector" | "lexical" | "exact" | "fuzzy")[],
    }))
    .sort((a, b) => b.fusedScore - a.fusedScore);
}

/**
 * Run hybrid retrieval: vector + lexical + exact symbol → RRF → optional rerank
 *
 * This is the main entry point for M3 hybrid retrieval.
 * Note: Full implementation includes parallel retrieval, but the core
 * RRF fusion is handled by fuseRrf() function.
 */
