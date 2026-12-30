import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { PostgresVectorStore } from "./postgres-vector-store";

interface ChunkRow {
  id: string;
  embedding: string | null;
}

interface SearchResult {
  chunk: ChunkRow;
  similarity: number;
}

function createFakePool(rows: ChunkRow[]) {
  const client = {
    query: vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows })),
    release: vi.fn(),
  };
  const pool = {
    connect: vi.fn(async () => client),
  };
  return { pool: pool as unknown as Pool, client };
}

describe("PostgresVectorStore.searchSimilar", () => {
  it("skips rows whose stored embedding is null, invalid JSON, or has the wrong dimension", async () => {
    const rows: ChunkRow[] = [
      { id: "valid", embedding: "[1,0]" },
      { id: "null-embedding", embedding: null },
      { id: "json-null", embedding: "null" },
      { id: "invalid-json", embedding: "not-json" },
      { id: "empty-array", embedding: "[]" },
      { id: "wrong-dim", embedding: "[1]" },
    ];
    const { pool } = createFakePool(rows);
    const store = new PostgresVectorStore(pool);

    const results = (await store.searchSimilar([1, 0], 10)) as SearchResult[];

    expect(results.map((r) => r.chunk.id)).toEqual(["valid"]);
  });

  it("excludes rows without embeddings from the SQL query", async () => {
    const { pool, client } = createFakePool([]);
    const store = new PostgresVectorStore(pool);

    await store.searchSimilar([1, 0], 10);

    expect(client.query.mock.calls[0][0]).toContain("embedding IS NOT NULL");
  });

  it("returns only valid rows sorted by descending similarity and honors topK", async () => {
    const rows: ChunkRow[] = [
      { id: "identical", embedding: "[1,0]" },
      { id: "orthogonal", embedding: "[0,1]" },
    ];
    const { pool } = createFakePool(rows);
    const store = new PostgresVectorStore(pool);

    const results = (await store.searchSimilar([1, 0], 1)) as SearchResult[];

    expect(results.map((r) => r.chunk.id)).toEqual(["identical"]);
    expect(results[0].similarity).toBe(1);
  });
});
