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

  constructor(
    private pool: Pool,
    private embeddingProvider: EmbeddingProvider,
    private vectorStore: PostgresVectorStore,
    private config: HybridEngineConfig = {},
    resolver: ProjectResolver = new ProjectResolver(),
  ) {
    this.resolver = resolver;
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
    const embedding = await this.embeddingProvider.embed(query);
    const vectorHits = await this.vectorStore.searchSimilar(embedding, topK, {
      repoId: project.repoId,
      branch: project.branch,
    });
    const vectorResults = vectorHits.map(({ chunk, similarity }) => ({
      id: chunk.id as string,
      score: similarity as number,
    }));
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
  ): Promise<HybridResult[]> {
    return this.hybridSearch(query, repoId, topK);
  }
}
