/**
 * PostgreSQL Vector Store
 *
 * Handles storing and retrieving embeddings using the pg package.
 * Embeddings are stored as JSON arrays and cosine similarity is computed in application code.
 *
 * Note: This is a simplified implementation using the pg package directly.
 * Full pgvector integration requires the pgvector PostgreSQL extension and
 * proper ORM type declarations.
 */
import { Pool } from "pg";

// UUID generation without importing the uuid package (ESM/CJS conflict)
function generateUuid(): string {
  // Simple UUID v4 format: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
  const s4 = () => Math.floor(Math.random() * 0x10000).toString(16);
  return `${s4()}${s4()}-${s4()}-4${s4()}-${s4()}-${s4()}${s4()}${s4()}`;
}

/** Compute cosine similarity between two vectors */
function computeSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error("Vectors must have the same dimensions");
  }
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] ** 2;
    normB += b[i] ** 2;
  }
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Embedding stored as JSON string */
function embeddingToString(embedding: number[]): string {
  return JSON.stringify(embedding);
}

function stringToEmbedding(embeddingStr: string | null): number[] | null {
  if (embeddingStr == null) return null;
  try {
    const parsed: unknown = JSON.parse(embeddingStr);
    if (!Array.isArray(parsed)) return null;
    return parsed as number[];
  } catch {
    return null;
  }
}

/**
 * Vector store class using pg Pool directly.
 */
export class PostgresVectorStore {
  private pool: Pool;

  constructor(connectionStringOrPool: string | Pool) {
    this.pool =
      typeof connectionStringOrPool === "string"
        ? new Pool({ connectionString: connectionStringOrPool })
        : connectionStringOrPool;
  }

  async upsertChunk(
    repoId: string,
    branch: string,
    filePath: string,
    chunkHash: string,
    content: string,
    embedding: number[],
  ): Promise<any> {
    const embeddingJson = embeddingToString(embedding);
    const client = await this.pool.connect();

    try {
      // Check if chunk already exists
      const existing = await client.query(
        "SELECT * FROM chunks WHERE chunk_hash = $1",
        [chunkHash],
      );

      if (existing.rows.length > 0) {
        await client.query(
          "UPDATE chunks SET content = $1, embedding = $2, updated_at = NOW() WHERE chunk_hash = $3",
          [content, embeddingJson, chunkHash],
        );
        return existing.rows[0];
      }

      // Insert new chunk
      const result = await client.query(
        `INSERT INTO chunks (id, repo_id, branch, file_path, chunk_hash, content, token_count, embedding_model, embedding_dimensions, embedding, artifact_type, framework, language, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW()) RETURNING *`,
        [
          generateUuid(),
          repoId,
          branch,
          filePath,
          chunkHash,
          content,
          content ? Math.ceil(content.split(" ").length / 1.3) : 0,
          "unknown",
          embedding.length,
          embeddingJson,
          "code",
          "other",
          "typescript",
        ],
      );

      return result.rows[0];
    } finally {
      client.release();
    }
  }

  async getChunkByHash(chunkHash: string): Promise<any> {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        "SELECT * FROM chunks WHERE chunk_hash = $1",
        [chunkHash],
      );
      return result.rows[0] ?? null;
    } finally {
      client.release();
    }
  }

  async searchSimilar(
    queryEmbedding: number[],
    _k: number = 10,
    filters?: {
      repoId?: string;
      branch?: string;
      artifactType?: string;
      framework?: string;
      language?: string;
    },
  ): Promise<any[]> {
    const client = await this.pool.connect();
    try {
      let query = "SELECT * FROM chunks";
      // Vector search only considers chunks that have a stored embedding.
      const conditions: string[] = ["embedding IS NOT NULL"];
      const values: any[] = [];
      let paramCount = 0;

      if (filters?.repoId) {
        conditions.push(`repo_id = $${++paramCount}`);
        values.push(filters.repoId);
      }
      if (filters?.branch) {
        conditions.push(`branch = $${++paramCount}`);
        values.push(filters.branch);
      }
      if (filters?.artifactType) {
        conditions.push(`artifact_type = $${++paramCount}`);
        values.push(filters.artifactType);
      }
      if (filters?.framework) {
        conditions.push(`framework = $${++paramCount}`);
        values.push(filters.framework);
      }
      if (filters?.language) {
        conditions.push(`language = $${++paramCount}`);
        values.push(filters.language);
      }

      if (conditions.length > 0) {
        query += " WHERE " + conditions.join(" AND ");
      }

      const result = await client.query(query, values);
      const chunks = result.rows;

      // Skip rows whose stored embedding is missing, invalid, or has a
      // dimension that does not match the query embedding.
      const results = chunks.flatMap((chunk: any) => {
        const stored = stringToEmbedding(chunk.embedding);
        if (
          !stored ||
          stored.length === 0 ||
          stored.length !== queryEmbedding.length
        ) {
          return [];
        }
        const similarity = computeSimilarity(queryEmbedding, stored);
        return [{ chunk, similarity }];
      });

      results.sort((a: any, b: any) => b.similarity - a.similarity);
      return results.slice(0, _k);
    } finally {
      client.release();
    }
  }

  getIndexParams(): { m: number; ef_construction: number } {
    return { m: 16, ef_construction: 400 };
  }

  async cleanupOrphans(): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query("DELETE FROM chunks WHERE FALSE");
      return 0;
    } finally {
      client.release();
    }
  }
}
