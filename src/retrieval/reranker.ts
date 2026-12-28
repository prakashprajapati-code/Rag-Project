/**
 * Configurable Reranker Interface
 *
 * Provides a uniform interface for optional cross-encoder reranking
 * or heuristic-based reranking after RRF fusion.
 *
 * Supports:
 * - Local / remote cross-encoder reranker API (latency-budgeted, optional)
 * - Heuristic/symbol-boost fallback when no cross-encoder is available
 * - Configurable timeout / max latency budget
 */

export interface RerankerConfig {
  /** Maximum time in milliseconds for reranking */
  maxTimeMs?: number;
  /** Whether to use cross-encoder if available, fall back to heuristic */
  useCrossEncoder?: boolean;
  /** Custom cross-encoder model name or path */
  crossEncoderModel?: string;
  /** Heuristic reranker to use as fallback */
  heuristic?: boolean;
  /** Local/remote reranker API endpoint */
  endpoint?: string;
  /** Optional bearer token for the reranker API */
  apiKey?: string;
}

export interface RerankerResult {
  id: string;
  score: number;
  file_path: string;
  symbol_name: string;
  content?: string;
}

export interface Reranker {
  /** Name/identifier of this reranker */
  getName(): string;

  /** Rerank results given a query and current results */
  rerank(query: string, results: RerankerResult[]): Promise<RerankerResult[]>;
}

interface RerankApiResponse {
  results?: Array<{
    index?: number;
    relevance_score?: number;
    score?: number;
  }>;
  scores?: number[];
}

/**
 * Heuristic reranker that boosts results based on exact symbol matches.
 * Useful when running on CPU-constrained hardware without a cross-encoder model.
 */
export class HeuristicReranker implements Reranker {
  private config: RerankerConfig;

  constructor(config: RerankerConfig = {}) {
    this.config = config;
  }

  getName(): string {
    return "heuristic";
  }

  async rerank(
    query: string,
    results: RerankerResult[],
  ): Promise<RerankerResult[]> {
    return results
      .map((result) => {
        const boost = this.calculateBoost(query, result);
        return {
          ...result,
          score: Math.round(result.score * boost * 1000) / 1000,
        };
      })
      .sort((a, b) => b.score - a.score);
  }

  private calculateBoost(
    query: string,
    result: {
      file_path: string;
      symbol_name: string;
    },
  ): number {
    let boost = 1.0;
    const lowerQuery = query.toLowerCase();
    const lowerSymbol = result.symbol_name.toLowerCase();
    const lowerFile = result.file_path.toLowerCase();

    if (lowerSymbol === lowerQuery) {
      boost *= 1.8;
    } else if (
      query
        .toLowerCase()
        .split(" ")
        .every((t) => lowerSymbol.includes(t))
    ) {
      boost *= 1.5;
    }

    const queryTerms = lowerQuery
      .split(" ")
      .filter((t) => t.length > 1 && !/^\d+$/.test(t));
    const matchingTerms = queryTerms.filter((t) => lowerSymbol.includes(t));
    if (matchingTerms.length > 0) {
      boost *= 1 + matchingTerms.length * 0.25;
    }

    if (
      lowerFile.includes(lowerQuery) ||
      query
        .toLowerCase()
        .split(" ")
        .every((t) => lowerFile.includes(t))
    ) {
      boost *= 1.2;
    }

    if (lowerSymbol.startsWith(lowerQuery)) {
      boost *= 1.3;
    }

    return Math.min(boost, 2.5);
  }
}

/**
 * Cross-encoder reranker backed by a local/remote reranker HTTP API.
 *
 * Request:  POST <endpoint>
 *           { model, query, documents: [{ id, text }] }
 * Response: { results: [{ index, relevance_score }] } or { scores: number[] }
 *
 * Enforces `maxTimeMs` via AbortController. When no endpoint is configured,
 * or the API fails/times out, it falls back to HeuristicReranker unless
 * heuristic fallback is explicitly disabled.
 */
export class CrossEncoderReranker implements Reranker {
  private modelName: string;
  private config: RerankerConfig;

  constructor(modelName: string, config: RerankerConfig = {}) {
    this.modelName = modelName;
    this.config = config;
  }

  getName(): string {
    return `cross-encoder:${this.modelName}`;
  }

  async rerank(
    query: string,
    results: RerankerResult[],
  ): Promise<RerankerResult[]> {
    if (results.length === 0) {
      return [];
    }

    const endpoint = this.config.endpoint;
    if (!endpoint) {
      return this.fallback(query, results);
    }

    const maxTimeMs = this.config.maxTimeMs ?? 3000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), maxTimeMs);

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (this.config.apiKey) {
        headers.authorization = `Bearer ${this.config.apiKey}`;
      }

      const response = await fetch(endpoint, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: this.modelName,
          query,
          documents: results.map((result) => ({
            id: result.id,
            text:
              result.content ||
              `${result.file_path} ${result.symbol_name}`.trim(),
          })),
        }),
      });

      if (!response.ok) {
        throw new Error(`Reranker API returned ${response.status}`);
      }

      const payload = (await response.json()) as RerankApiResponse;
      const scores = new Map<number, number>();

      if (Array.isArray(payload.results)) {
        for (const item of payload.results) {
          if (typeof item.index === "number") {
            const score = item.relevance_score ?? item.score;
            if (typeof score === "number") {
              scores.set(item.index, score);
            }
          }
        }
      } else if (Array.isArray(payload.scores)) {
        payload.scores.forEach((score, index) => {
          if (typeof score === "number") {
            scores.set(index, score);
          }
        });
      }

      if (scores.size === 0) {
        throw new Error("Reranker API returned no scores");
      }

      return results
        .map((result, index) => ({
          ...result,
          score: scores.get(index) ?? result.score,
        }))
        .sort((a, b) => b.score - a.score);
    } catch {
      return this.fallback(query, results);
    } finally {
      clearTimeout(timer);
    }
  }

  private async fallback(
    query: string,
    results: RerankerResult[],
  ): Promise<RerankerResult[]> {
    if (this.config.heuristic === false) {
      return results;
    }
    return new HeuristicReranker(this.config).rerank(query, results);
  }
}

/**
 * Reranker factory - creates appropriate reranker based on config and resources.
 */
export function createReranker(
  config: {
    type: "heuristic" | "cross-encoder" | "auto";
    model?: string;
    rerankerConfig?: RerankerConfig;
  },
  _dbPool?: unknown,
): Reranker {
  const { type, model, rerankerConfig } = config;

  switch (type) {
    case "heuristic":
      return new HeuristicReranker(rerankerConfig);

    case "cross-encoder":
      if (!model) {
        throw new Error("cross-encoder model name is required");
      }
      return new CrossEncoderReranker(model, rerankerConfig);

    case "auto":
    default: {
      const useCrossEncoder = rerankerConfig?.useCrossEncoder ?? true;
      return useCrossEncoder && model
        ? new CrossEncoderReranker(model, rerankerConfig)
        : new HeuristicReranker(rerankerConfig);
    }
  }
}
