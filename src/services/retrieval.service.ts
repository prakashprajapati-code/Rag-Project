/**
 * Retrieval Service
 *
 * Wires the embedding provider, vector store, and HybridEngine into the
 * retrieval operations exposed to the REST API and MCP tools.
 */

import { Pool } from "pg";
import { EmbeddingProvider } from "../embeddings/provider";
import { PostgresVectorStore } from "../embeddings/postgres-vector-store";
import {
  createHybridEngine,
  type HybridEngineConfig,
  type HybridResult,
  type SourceType,
} from "../retrieval/hybrid-engine";
import { executeFtsSearch } from "../retrieval/postgres-fts";
import { ProjectResolver } from "./project-resolver.service";
import { GraphExpansionService } from "./graph-expansion.service";

function toResult(
  hit: {
    id: string;
    score: number;
    file_path: string;
    symbol_name: string;
    line_start: number;
    line_end: number;
    content: string;
  },
  source: SourceType,
): HybridResult {
  return {
    id: hit.id,
    score: hit.score,
    file_path: hit.file_path,
    symbol_name: hit.symbol_name,
    line_range: [hit.line_start, hit.line_end],
    content: hit.content,
    source: [source],
  };
}

export class RetrievalService {
  private resolver: ProjectResolver;
  private graphExpansion: GraphExpansionService;

  constructor(
    private pool: Pool,
    private embeddingProvider: EmbeddingProvider,
    private vectorStore: PostgresVectorStore,
    private config: HybridEngineConfig = {},
    resolver: ProjectResolver = new ProjectResolver(),
    graphExpansion?: GraphExpansionService,
  ) {
    this.resolver = resolver;
    this.graphExpansion = graphExpansion ?? new GraphExpansionService(pool);
  }

  async vectorSearch(
    query: string,
    repoId?: string,
    topK: number = 10,
  ): Promise<HybridResult[]> {
    const project = this.resolver.resolve(repoId);
    const embedding = await this.embeddingProvider.embed(query);
    const hits = await this.vectorStore.searchSimilar(embedding, topK, {
      repoId: project.repoId,
      branch: project.branch,
    });
    return hits.map(({ chunk, similarity }) =>
      toResult(
        {
          id: chunk.id,
          score: similarity,
          file_path: chunk.file_path ?? "",
          symbol_name: chunk.symbol_name ?? "",
          line_start: chunk.line_start ?? 0,
          line_end: chunk.line_end ?? 0,
          content: chunk.content ?? "",
        },
        "vector",
      ),
    );
  }

  async lexicalSearch(
    query: string,
    repoId?: string,
    topK: number = 10,
  ): Promise<HybridResult[]> {
    const project = this.resolver.resolve(repoId);
    const hits = await executeFtsSearch(
      query,
      project.repoId,
      project.branch,
      this.pool,
      { limit: topK, permissions: this.config.permissions },
    );
    return hits.map((hit) => toResult(hit, "lexical"));
  }

  async hybridSearch(
    query: string,
    repoId?: string,
    topK: number = 10,
  ): Promise<HybridResult[]> {
    const project = this.resolver.resolve(repoId);
    let vectorResults: Array<{ id: string; score: number }> = [];
    try {
      const embedding = await this.embeddingProvider.embed(query);
      const vectorHits = await this.vectorStore.searchSimilar(embedding, topK, {
        repoId: project.repoId,
        branch: project.branch,
      });
      vectorResults = vectorHits.map(({ chunk, similarity }) => ({
        id: chunk.id as string,
        score: similarity as number,
      }));
    } catch (error) {
      console.warn(
        "Vector search unavailable; continuing with lexical/exact retrieval:",
        error instanceof Error ? error.message : error,
      );
    }
    const engine = createHybridEngine(this.pool, {
      ...this.config,
      limit: topK,
    });
    const { results } = await engine.search(
      query,
      project.repoId,
      project.branch,
      vectorResults,
    );
    return results.slice(0, topK);
  }

  async hybridWithGraphSearch(
    query: string,
    repoId?: string,
    topK: number = 10,
    options: { maxGraphHops?: number } = {},
  ): Promise<HybridResult[]> {
    const project = this.resolver.resolve(repoId);
    const seeds = await this.hybridSearch(query, project.repoId, topK);
    if (seeds.length === 0) return [];

    let graphResults: HybridResult[] = [];
    try {
      graphResults = await this.graphExpansion.expand(
        seeds,
        project.repoId,
        project.branch,
        { maxGraphHops: options.maxGraphHops },
      );
    } catch (error) {
      console.warn(
        "Graph expansion failed; returning hybrid results:",
        error instanceof Error ? error.message : error,
      );
      return seeds;
    }

    const merged = new Map<string, HybridResult>();
    for (const result of [...seeds, ...graphResults]) {
      const existing = merged.get(result.id);
      if (!existing) {
        merged.set(result.id, {
          ...result,
          source: [...result.source],
        });
        continue;
      }
      existing.score = Math.max(existing.score, result.score);
      existing.source = Array.from(
        new Set([...existing.source, ...result.source]),
      );
    }

    return Array.from(merged.values())
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, topK);
  }
}
