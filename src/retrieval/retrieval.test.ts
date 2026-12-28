import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { CodeTokenizer } from "./code-tokenizer";
import { RETRIEVAL_SCHEMA_SQL } from "./schema";
import {
  executeFtsSearch,
  executeTrgmSearch,
  weightedRRF,
} from "./postgres-fts";
import {
  searchApiRoute,
  searchConfigKey,
  searchDbTableColumn,
  searchDocumentation,
  searchFilePathExact,
  searchSymbolExact,
} from "./exact-symbol-retrieval";
import { mergeAndDeduplicate, type ChunkMetadata } from "./chunk-merger";
import { HybridEngine } from "./hybrid-engine";
import { CrossEncoderReranker } from "./reranker";

interface Row {
  id: string;
  file_path: string;
  symbol_name: string;
  line_start: number;
  line_end: number;
  content: string;
  rank?: number;
  similarity?: number;
}

type ExactKind =
  "symbol" | "file_path" | "api_route" | "db_table" | "config_key" | "doc";

function row(id: string, overrides: Partial<Omit<Row, "id">> = {}): Row {
  return {
    id,
    file_path: `src/${id}.ts`,
    symbol_name: id,
    line_start: 1,
    line_end: 10,
    content: `content for ${id}`,
    ...overrides,
  };
}

function createMockPool(handler: (sql: string, params: unknown[]) => Row[]): {
  pool: Pool;
  calls: Array<{ sql: string; params: unknown[] }>;
} {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return { rows: handler(sql, params), rowCount: 0 };
  });
  return { pool: { query } as unknown as Pool, calls };
}

function exactRoute(
  sql: string,
  routes: Partial<Record<ExactKind, Row[]>>,
): Row[] | null {
  if (sql.includes("artifact_type IN")) return routes.doc ?? [];
  if (sql.includes("LOWER(COALESCE(config_key")) {
    return routes.config_key ?? [];
  }
  if (sql.includes("LOWER(COALESCE(db_table")) {
    return routes.db_table ?? [];
  }
  if (sql.includes("LOWER(COALESCE(api_route")) {
    return routes.api_route ?? [];
  }
  if (sql.includes("LOWER(COALESCE(symbol_name, '')) = LOWER($3)")) {
    return routes.symbol ?? [];
  }
  if (sql.includes("LOWER(file_path) = LOWER($3)")) {
    return routes.file_path ?? [];
  }
  return null;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("M3 code-aware tokenizer", () => {
  it("splits camelCase, snake_case and acronyms while preserving exact token", () => {
    expect(CodeTokenizer.tokenize("getUserById")).toEqual([
      "get",
      "user",
      "by",
      "id",
      "getuserbyid",
    ]);
    expect(CodeTokenizer.tokenize("user_service")).toEqual([
      "user",
      "service",
      "user_service",
    ]);
    expect(CodeTokenizer.tokenize("HTMLParser")).toEqual([
      "html",
      "parser",
      "htmlparser",
    ]);
  });
});

describe("M3 persistent retrieval schema", () => {
  it("defines tsvector GIN, trigram, metadata and permission fields", () => {
    expect(RETRIEVAL_SCHEMA_SQL).toContain("code_tokenize_text");
    expect(RETRIEVAL_SCHEMA_SQL).toContain(
      "tsvector_column tsvector GENERATED",
    );
    expect(RETRIEVAL_SCHEMA_SQL).toContain("USING GIN (tsvector_column)");
    expect(RETRIEVAL_SCHEMA_SQL).toContain("gin_trgm_ops");
    expect(RETRIEVAL_SCHEMA_SQL).toContain("permissions text[]");
    expect(RETRIEVAL_SCHEMA_SQL).toContain("repo_id text NOT NULL");
    expect(RETRIEVAL_SCHEMA_SQL).toContain("branch text NOT NULL");
    expect(RETRIEVAL_SCHEMA_SQL).toContain("api_route text");
    expect(RETRIEVAL_SCHEMA_SQL).toContain("db_table text");
    expect(RETRIEVAL_SCHEMA_SQL).toContain("config_key text");
  });
});

describe("M3 PostgreSQL lexical and trigram search", () => {
  it("uses the real query, ts_rank_cd, repo/branch and RBAC parameterized filters", async () => {
    const hit = row("c1", {
      file_path: "src/user.ts",
      symbol_name: "getUserById",
      line_start: 10,
      line_end: 20,
      content: "export function getUserById() {}",
    });
    const { pool, calls } = createMockPool((sql, params) => {
      if (sql.includes("ts_rank_cd")) {
        expect(params[2]).toBe("get & user & by & id & getuserbyid");
        return [{ ...hit, rank: 0.91 }];
      }
      return [];
    });

    const maliciousRepo = "repo' OR 1=1 --";
    const results = await executeFtsSearch(
      "getUserById",
      maliciousRepo,
      "feat/rbac",
      pool,
      { limit: 5, permissions: ["team-a"] },
    );

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "c1",
      score: 0.91,
      file_path: "src/user.ts",
      symbol_name: "getUserById",
      line_start: 10,
      line_end: 20,
    });

    const ftsCall = calls.find((call) => call.sql.includes("ts_rank_cd"));
    expect(ftsCall).toBeDefined();
    expect(ftsCall!.sql).toContain("ts_rank_cd(tsvector_column");
    expect(ftsCall!.sql).toContain("repo_id = $1");
    expect(ftsCall!.sql).toContain("branch = $2");
    expect(ftsCall!.sql).toContain(
      "cardinality(permissions) = 0 OR permissions && $5::text[]",
    );
    expect(ftsCall!.sql).not.toContain(maliciousRepo);
    expect(ftsCall!.params).toEqual([
      maliciousRepo,
      "feat/rbac",
      "get & user & by & id & getuserbyid",
      5,
      ["team-a"],
    ]);
  });

  it("performs parameterized pg_trgm fuzzy search on symbol names and file paths", async () => {
    const hit = row("c2", {
      file_path: "src/services/user.ts",
      symbol_name: "getUser",
      line_start: 3,
      line_end: 8,
    });
    const { pool, calls } = createMockPool((sql) => {
      if (sql.includes("similarity(")) {
        return [{ ...hit, similarity: 0.82 }];
      }
      return [];
    });

    const results = await executeTrgmSearch("getUser", "repo-1", "main", pool, {
      limit: 7,
      permissions: ["team-a"],
    });

    expect(results[0]).toMatchObject({
      id: "c2",
      score: 0.82,
      file_path: "src/services/user.ts",
      symbol_name: "getUser",
    });

    const trgmCall = calls.find((call) => call.sql.includes("similarity("));
    expect(trgmCall).toBeDefined();
    expect(trgmCall!.sql).toContain("ILIKE '%' || $3 || '%'");
    expect(trgmCall!.sql).toContain("repo_id = $1");
    expect(trgmCall!.sql).toContain("branch = $2");
    expect(trgmCall!.params).toEqual([
      "repo-1",
      "main",
      "getUser",
      7,
      ["team-a"],
    ]);
  });
});

describe("M3 exact lookup retrievers", () => {
  it("returns real line ranges and content for each metadata-backed lookup", async () => {
    const symbol = row("sym", {
      symbol_name: "getUserById",
      file_path: "src/user.ts",
      line_start: 42,
      line_end: 51,
    });
    const file = row("file", {
      file_path: "src/auth/login.ts",
      line_start: 1,
      line_end: 25,
    });
    const api = row("api", {
      symbol_name: "loginHandler",
      file_path: "src/routes/auth.ts",
      line_start: 7,
      line_end: 19,
    });
    const db = row("db", {
      symbol_name: "users.email",
      file_path: "src/db/users.ts",
      line_start: 12,
      line_end: 14,
    });
    const config = row("cfg", {
      symbol_name: "JWT_SECRET",
      file_path: "src/config/auth.ts",
      line_start: 5,
      line_end: 5,
      content: "JWT_SECRET is required",
    });
    const doc = row("doc", {
      file_path: "README.md",
      symbol_name: "",
      line_start: 30,
      line_end: 40,
      content: "Authentication endpoint documentation",
    });

    const { pool, calls } = createMockPool(
      (sql) =>
        exactRoute(sql, {
          symbol: [symbol],
          file_path: [file],
          api_route: [api],
          db_table: [db],
          config_key: [config],
          doc: [doc],
        }) ?? [],
    );

    const symbolResults = await searchSymbolExact(
      "getUserById",
      "repo",
      "main",
      pool,
      ["team-a"],
    );
    expect(symbolResults[0]).toMatchObject({
      id: "sym",
      line_range: [42, 51],
      content: "content for sym",
    });

    const fileResults = await searchFilePathExact(
      "./src/auth/login.ts",
      "repo",
      "main",
      pool,
    );
    expect(fileResults[0].line_range).toEqual([1, 25]);

    const apiResults = await searchApiRoute(
      "api/auth/login",
      "repo",
      "main",
      pool,
    );
    expect(apiResults[0].file_path).toBe("src/routes/auth.ts");

    const dbResults = await searchDbTableColumn(
      "users.email",
      "repo",
      "main",
      pool,
    );
    expect(dbResults[0].line_range).toEqual([12, 14]);

    const configResults = await searchConfigKey(
      "JWT_SECRET",
      "repo",
      "main",
      pool,
    );
    expect(configResults[0].line_range).toEqual([5, 5]);

    const docResults = await searchDocumentation(
      "Authentication",
      "repo",
      "main",
      pool,
    );
    expect(docResults[0].file_path).toBe("README.md");
    expect(docResults[0].line_range).toEqual([30, 40]);

    const symbolCall = calls.find((call) =>
      call.sql.includes("LOWER(COALESCE(symbol_name, '')) = LOWER($3)"),
    );
    expect(symbolCall).toBeDefined();
    expect(symbolCall!.sql).toContain("permissions && $4::text[]");
    expect(symbolCall!.params).toEqual([
      "repo",
      "main",
      "getUserById",
      ["team-a"],
    ]);
  });
});

describe("M3 weighted RRF and chunk merging", () => {
  it("computes weighted RRF over Map sources and merges overlapping chunks", () => {
    const fused = weightedRRF(
      new Map([
        [
          "vector",
          [
            { id: "a", score: 0.9, rank: 1 },
            { id: "b", score: 0.8, rank: 2 },
          ],
        ],
        ["exact", [{ id: "b", score: 1, rank: 1 }]],
      ]),
      60,
      { vector: 1, exact: 1.5 },
    );
    expect(fused.find((f) => f.id === "b")!.fusedScore).toBeGreaterThan(
      fused.find((f) => f.id === "a")!.fusedScore,
    );

    const chunks: ChunkMetadata[] = [
      {
        id: "1",
        file_path: "src/a.ts",
        line_range: [10, 20],
        symbol_name: "foo",
        score: 0.5,
        content: "foo",
        sources: ["vector"],
      },
      {
        id: "2",
        file_path: "src/a.ts",
        line_range: [20, 30],
        symbol_name: "bar",
        score: 0.7,
        content: "bar",
        sources: ["lexical"],
      },
      {
        id: "3",
        file_path: "src/a.ts",
        line_range: [10, 30],
        symbol_name: "foo",
        score: 0.4,
        content: "foo",
        sources: ["exact"],
      },
    ];
    const merged = mergeAndDeduplicate(chunks);
    expect(merged).toHaveLength(1);
    expect(merged[0].line_range).toEqual([10, 30]);
    expect(merged[0].symbol_name).toContain("foo");
    expect(merged[0].symbol_name).toContain("bar");
    expect(merged[0].sources).toEqual(
      expect.arrayContaining(["vector", "lexical", "exact"]),
    );
  });
});

describe("M3 hybrid retrieval pipeline", () => {
  it("runs parallel retrieval → RRF → chunk merge → rerank", async () => {
    const chunkA = row("a", {
      file_path: "src/user.ts",
      symbol_name: "getUserById",
      line_start: 10,
      line_end: 20,
      content: "function getUserById() { return user; }",
    });
    const chunkB = row("b", {
      file_path: "src/user.ts",
      symbol_name: "findUser",
      line_start: 18,
      line_end: 30,
      content: "function findUser() { return user; }",
    });
    const chunkC = row("c", {
      file_path: "src/user.ts",
      symbol_name: "UserService",
      line_start: 28,
      line_end: 40,
      content: "class UserService {}",
    });
    const chunkD = row("d", {
      file_path: "src/other.ts",
      symbol_name: "helper",
      line_start: 1,
      line_end: 5,
      content: "export function helper() {}",
    });

    const { pool, calls } = createMockPool((sql, params) => {
      if (sql.includes("ts_rank_cd")) {
        return [
          { ...chunkA, rank: 0.9 },
          { ...chunkB, rank: 0.7 },
        ];
      }
      if (sql.includes("similarity(")) {
        return [{ ...chunkC, similarity: 0.85 }];
      }
      if (sql.includes("id = ANY(")) {
        expect(params[2]).toEqual(["d"]);
        return [chunkD];
      }
      return (
        exactRoute(sql, {
          symbol: [chunkA],
        }) ?? []
      );
    });

    const engine = new HybridEngine(pool, {
      rrfK: 60,
      mergeChunks: true,
      rerank: true,
      permissions: ["team-a"],
      reranker: { type: "heuristic" },
    });

    const response = await engine.search("getUserById", "repo", "main", [
      { id: "a", score: 0.9 },
      { id: "b", score: 0.8 },
      { id: "d", score: 0.7 },
    ]);

    expect(response.meta.mergeApplied).toBe(true);
    expect(response.meta.rerankApplied).toBe(true);
    expect(response.meta.totalSources).toBe(4);
    expect(response.results).toHaveLength(2);

    const merged = response.results[0];
    expect(merged.line_range).toEqual([10, 40]);
    expect(merged.symbol_name).toContain("getUserById");
    expect(merged.symbol_name).toContain("UserService");
    expect(merged.source).toEqual(
      expect.arrayContaining(["vector", "lexical", "exact", "fuzzy"]),
    );
    expect(merged.content).toContain("function getUserById");
    expect(merged.content).toContain("class UserService");

    const nonMerged = response.results.find((r) => r.id === "d");
    expect(nonMerged?.file_path).toBe("src/other.ts");

    for (const call of calls) {
      expect(call.sql).not.toContain("team-a");
      expect(call.params.join(",")).toContain("team-a");
    }
  });

  it.each([
    {
      query: "getUserById",
      kind: "symbol" as ExactKind,
      expected: row("exact-symbol", {
        file_path: "src/user.ts",
        symbol_name: "getUserById",
        line_start: 42,
        line_end: 51,
      }),
      expectedSource: "exact",
    },
    {
      query: "/api/auth/login",
      kind: "api_route" as ExactKind,
      expected: row("exact-api", {
        file_path: "src/routes/auth.ts",
        symbol_name: "loginHandler",
        line_start: 7,
        line_end: 19,
      }),
      expectedSource: "api_route",
    },
    {
      query: "users.email",
      kind: "db_table" as ExactKind,
      expected: row("exact-db", {
        file_path: "src/db/users.ts",
        symbol_name: "users.email",
        line_start: 12,
        line_end: 14,
      }),
      expectedSource: "db_table",
    },
  ])(
    "ranks exact definition at the top for $query",
    async ({ query, kind, expected, expectedSource }) => {
      const competitor = row("competitor", {
        file_path: "src/misc.ts",
        symbol_name: "unrelated",
        line_start: 1,
        line_end: 5,
      });

      const { pool } = createMockPool((sql) => {
        if (sql.includes("ts_rank_cd")) {
          return [
            { ...expected, rank: 0.95 },
            { ...competitor, rank: 0.6 },
          ];
        }
        if (sql.includes("similarity(")) return [];
        if (sql.includes("id = ANY(")) return [competitor];
        return exactRoute(sql, { [kind]: [expected] }) ?? [];
      });

      const engine = new HybridEngine(pool, {
        mergeChunks: false,
        rerank: false,
      });
      const response = await engine.search(query, "repo", "main", [
        { id: "competitor", score: 0.99 },
        { id: expected.id, score: 0.5 },
      ]);

      expect(response.results[0].id).toBe(expected.id);
      expect(response.results[0].line_range).toEqual([
        expected.line_start,
        expected.line_end,
      ]);
      expect(response.results[0].source).toContain("exact");
      expect(response.results[0].source).toContain(expectedSource);
    },
  );

  it("improves recall@1 and MRR over vector-only and lexical-only baselines", async () => {
    const target = row("target", {
      file_path: "src/user.ts",
      symbol_name: "getUserById",
      line_start: 42,
      line_end: 51,
    });
    const competitor = row("competitor", {
      file_path: "src/other.ts",
      symbol_name: "other",
      line_start: 1,
      line_end: 5,
    });

    const { pool } = createMockPool((sql) => {
      if (sql.includes("ts_rank_cd")) {
        return [
          { ...competitor, rank: 0.9 },
          { ...target, rank: 0.8 },
        ];
      }
      if (sql.includes("similarity(")) return [];
      if (sql.includes("id = ANY(")) return [competitor];
      return exactRoute(sql, { symbol: [target] }) ?? [];
    });

    const vectorOnly = ["competitor", "target"];
    const lexicalOnly = ["competitor", "target"];
    const engine = new HybridEngine(pool, {
      mergeChunks: false,
      rerank: false,
    });
    const response = await engine.search("getUserById", "repo", "main", [
      { id: "competitor", score: 0.99 },
      { id: "target", score: 0.8 },
    ]);
    const hybrid = response.results.map((r) => r.id);

    const metrics = (ranked: string[]) => {
      const rank = ranked.indexOf("target");
      return {
        recallAt1: rank === 0 ? 1 : 0,
        mrr: rank >= 0 ? 1 / (rank + 1) : 0,
      };
    };

    const vectorMetrics = metrics(vectorOnly);
    const lexicalMetrics = metrics(lexicalOnly);
    const hybridMetrics = metrics(hybrid);

    expect(hybridMetrics.recallAt1).toBeGreaterThan(vectorMetrics.recallAt1);
    expect(hybridMetrics.recallAt1).toBeGreaterThan(lexicalMetrics.recallAt1);
    expect(hybridMetrics.mrr).toBeGreaterThan(vectorMetrics.mrr);
    expect(hybridMetrics.mrr).toBeGreaterThan(lexicalMetrics.mrr);
  });
});

describe("M3 reranker interface", () => {
  const results = [
    {
      id: "a",
      score: 0.5,
      file_path: "src/a.ts",
      symbol_name: "foo",
      content: "foo content",
    },
    {
      id: "b",
      score: 0.4,
      file_path: "src/b.ts",
      symbol_name: "getUserById",
      content: "getUserById content",
    },
  ];

  it("calls the configured local cross-encoder API and applies its scores", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("bge-reranker-v2");
      expect(body.query).toBe("getUserById");
      expect(body.documents).toHaveLength(2);
      return {
        ok: true,
        json: async () => ({
          results: [
            { index: 1, relevance_score: 0.99 },
            { index: 0, relevance_score: 0.01 },
          ],
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const reranker = new CrossEncoderReranker("bge-reranker-v2", {
      endpoint: "http://localhost:8080/rerank",
      maxTimeMs: 1000,
    });
    const reranked = await reranker.rerank("getUserById", results);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:8080/rerank");
    expect(reranked.map((r) => r.id)).toEqual(["b", "a"]);
    expect(reranked[0].score).toBe(0.99);
  });

  it("falls back to heuristic reranking when the API fails or times out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("timeout");
      }),
    );

    const reranker = new CrossEncoderReranker("bge-reranker-v2", {
      endpoint: "http://localhost:8080/rerank",
      maxTimeMs: 50,
    });
    const reranked = await reranker.rerank("getUserById", results);

    expect(reranked[0].id).toBe("b");
    expect(reranker.getName()).toBe("cross-encoder:bge-reranker-v2");
  });
});
