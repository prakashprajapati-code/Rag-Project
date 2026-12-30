import { afterEach, describe, expect, it, vi } from "vitest";
import type { HybridResult } from "../retrieval/hybrid-engine";
import { RetrievalService } from "./retrieval.service";

function result(
  id: string,
  score: number,
  source: HybridResult["source"] = ["lexical"],
): HybridResult {
  return {
    id,
    score,
    file_path: `src/${id}.ts`,
    symbol_name: id,
    line_range: [1, 5],
    content: `content for ${id}`,
    source,
  };
}

function createService(
  overrides: {
    pool?: any;
    embedding?: any;
    vectorStore?: any;
    graphExpansion?: any;
  } = {},
): RetrievalService {
  const resolver = {
    resolve: () => ({ repoId: "repo-1", branch: "main" }),
  } as any;
  return new RetrievalService(
    overrides.pool ?? ({ query: vi.fn() } as any),
    overrides.embedding ??
      ({
        embed: vi.fn().mockResolvedValue([1]),
      } as any),
    overrides.vectorStore ??
      ({ searchSimilar: vi.fn().mockResolvedValue([]) } as any),
    {},
    resolver,
    overrides.graphExpansion ??
      ({ expand: vi.fn().mockResolvedValue([]) } as any),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RetrievalService", () => {
  it("merges graph expansion results, combines provenance and caps topK", async () => {
    const graphExpansion = {
      expand: vi
        .fn()
        .mockResolvedValue([
          result("s1", 0.7, ["graph"]),
          result("g1", 0.8, ["graph"]),
          result("g2", 0.1, ["graph"]),
        ]),
    };
    const service = createService({ graphExpansion });
    const seeds = [result("s1", 0.9), result("s2", 0.5)];
    vi.spyOn(service, "hybridSearch").mockResolvedValue(seeds);

    const results = await service.hybridWithGraphSearch("query", "repo-1", 3, {
      maxGraphHops: 2,
    });

    expect(graphExpansion.expand).toHaveBeenCalledWith(
      seeds,
      "repo-1",
      "main",
      { maxGraphHops: 2 },
    );
    expect(results.map((item) => item.id)).toEqual(["s1", "g1", "s2"]);
    expect(results).toHaveLength(3);
    expect(results[0].source).toEqual(["lexical", "graph"]);
  });

  it("returns hybrid seeds when graph expansion fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const graphExpansion = {
      expand: vi.fn().mockRejectedValue(new Error("graph down")),
    };
    const service = createService({ graphExpansion });
    const seeds = [result("s1", 0.9)];
    vi.spyOn(service, "hybridSearch").mockResolvedValue(seeds);

    const results = await service.hybridWithGraphSearch("query", "repo-1", 5);

    expect(results).toEqual(seeds);
    expect(warn).toHaveBeenCalled();
  });

  it("continues with lexical retrieval when embedding generation fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const embedding = {
      embed: vi.fn().mockRejectedValue(new Error("embed down")),
    };
    const vectorStore = {
      searchSimilar: vi.fn(),
    };
    const pool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("ts_rank_cd")) {
          return {
            rows: [
              {
                id: "c1",
                file_path: "src/user.ts",
                symbol_name: "getUser",
                line_start: 1,
                line_end: 5,
                content: "export function getUser() {}",
                rank: 0.9,
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const service = createService({ pool, embedding, vectorStore });

    const results = await service.hybridSearch("getUser", "repo-1", 5);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "c1",
      file_path: "src/user.ts",
      line_range: [1, 5],
    });
    expect(results[0].source).toContain("lexical");
    expect(vectorStore.searchSimilar).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});
