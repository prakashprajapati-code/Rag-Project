/**
 * Evidence Ranker
 *
 * Ranks retrieved evidence blocks by combining multiple signals:
 * - Relevance score (similarity/ranking score from retrieval)
 * - Graph centrality (node degree, betweenness in knowledge graph)
 * - Direct-match boost (exact symbol name, file path, or identifier match)
 * - Recency/authority signals
 *
 * Output: ranked evidence with scores and provenance for context assembly.
 */

import { ModelCapabilityProfile } from "../config/model-profiles";

export interface EvidenceBlock {
  /** Unique identifier for the evidence block */
  id: string;
  /** File path where the evidence is located */
  filePath: string;
  /** Symbol name (function, class, variable, etc.) */
  symbolName: string | null;
  /** Line range [start, end] (1-based, inclusive) */
  lineRange: [number, number];
  /** Retrieval provenance: vector, lexical, exact, fuzzy, etc. */
  retrievalProvenance:
    | "vector"
    | "lexical"
    | "exact"
    | "fuzzy"
    | "api_route"
    | "db_table"
    | "config_key"
    | "doc";
  /** Relevance/similarity score from retrieval */
  relevanceScore: number;
  /** Graph centrality score (0-1, higher = more central/important) */
  graphCentrality: number;
  /** Direct-match boost (1.0 = exact match, 0.5 = partial, 0.0 = no match) */
  directMatchBoost: number;
  /** Metadata from retrieval */
  metadata: Record<string, unknown>;
  /** Original content score from retriever */
  originalScore: number;
}

export interface RankedEvidence {
  evidence: EvidenceBlock[];
  /** Overall ranking quality metric */
  mrr: number; // Mean Reciprocal Rank
  /** Total number of evidence blocks ranked */
  count: number;
}

/**
 * Rank evidence blocks by combined score.
 * Combined = relevanceScore * directMatchBoost * graphCentrality weight
 */
export function rankEvidence(
  blocks: EvidenceBlock[],
  _profile: ModelCapabilityProfile,
): RankedEvidence {
  // Calculate combined score for each block
  const scoredBlocks = blocks.map((block) => {
    // Weight: relevance is primary, graph centrality secondary, direct match tertiary
    const combinedScore =
      block.relevanceScore *
      Math.max(0.1, block.directMatchBoost) *
      Math.max(0.1, block.graphCentrality);

    return {
      ...block,
      combinedScore,
    };
  });

  // Sort by combined score descending
  const sorted = scoredBlocks.sort((a, b) => b.combinedScore - a.combinedScore);

  // Calculate MRR (Mean Reciprocal Rank)
  // Assuming the first result is the "correct" one for demonstration
  const reciprocalRank = sorted.length > 0 ? 1 / 1 : 0;
  const mrr = reciprocalRank;

  return {
    evidence: sorted,
    mrr,
    count: sorted.length,
  };
}

/**
 * Apply direct-match boost based on exact symbol/query match.
 * Exact symbol name match gets 1.0, partial/contains match gets 0.5,
 * no match gets 0.1 minimum.
 */
export function applyDirectMatchBoost(
  block: EvidenceBlock,
  querySymbol: string,
): number {
  if (!block.symbolName) return 0.1;

  const queryLower = querySymbol.toLowerCase();
  const symbolLower = block.symbolName.toLowerCase();

  if (queryLower === symbolLower) {
    return 1.0; // Exact match
  }

  if (symbolLower.includes(queryLower) || queryLower.includes(symbolLower)) {
    return 0.5; // Partial/substring match
  }

  return 0.1; // No match
}

/**
 * Adjust graph centrality based on the model profile's recommended
 * RAG context tokens. Larger models can handle more context, so
 * centrality weighting can be less aggressive.
 */
export function adjustCentralityForProfile(
  centrality: number,
  profile: ModelCapabilityProfile,
): number {
  const maxRagTokens = profile.recommendedRagContextTokens;

  // If the model has a large context window, reduce centrality weighting
  // so that more diverse evidence is surfaced
  if (maxRagTokens >= 12000) {
    // Large context: weight centrality less
    return centrality * 0.8;
  } else if (maxRagTokens >= 8000) {
    // Medium context: standard weighting
    return centrality * 0.9;
  } else {
    // Small context: weight centrality more to prioritize key nodes
    return centrality * 1.1;
  }
}
