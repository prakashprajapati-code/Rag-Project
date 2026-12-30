import { afterEach, describe, expect, it, vi } from "vitest";
import type { HybridResult } from "../retrieval/hybrid-engine";
import { GraphExpansionService } from "./graph-expansion.service";

function seed(id: string, score: number): HybridResult {
  return {
    id,
    score,
    file_path: `src/${id}.ts`,
    symbol_name: id,
    line_range: [1, 5],
    content: `content for ${id}`,
    source: ["lexical"],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GraphExpansionService", () => {
  it("expands seeds with bounded, deduplicated, score-decayed graph results", async () => {
    const traversal = {
      resolveNodeIds: vi.fn().mockResolvedValue(["seed-node"]),
      traverse: vi.fn(
        async (_ids: string[], options: { direction: string }) => {
          if (options.direction === "outgoing") {
            return {
              node_ids: ["n2", "n1"],
              path: [],
              depth: 2,
              cycle_detected: false,
              nodes: [
                {
                  id: "n2",
                  depth: 2,
                  path: [],
                  startId: "seed-node",
                  cycleDetected: false,
                },
                {
                  id: "n1",
                  depth: 1,
                  path: [],
                  startId: "seed-node",
                  cycleDetected: false,
                },
              ],
              maxDepthReached: 2,
            };
          }
          return {
            node_ids: ["n1", "n3", "n4"],
            path: [],
            depth: 2,
            cycle_detected: false,
            nodes: [
              {
                id: "n1",
                depth: 1,
                path: [],
                startId: "seed-node",
                cycleDetected: false,
              },
              {
                id: "n3",
                depth: 1,
                path: [],
                startId: "seed-node",
                cycleDetected: false,
              },
              {
                id: "n4",
                depth: 2,
                path: [],
                startId: "seed-node",
                cycleDetected: false,
              },
            ],
            maxDepthReached: 2,
          };
        },
      ),
      getNodeDetails: vi.fn(
        async (_repo: string, _branch: string, ids: string[]) =>
          ids.map((id) => ({
            id,
            node_type: "Function",
            name: id,
            file_path: `src/${id}.ts`,
            symbol_name: `${id}Fn`,
            line_start: id === "n1" ? 10 : 30,
            line_end: id === "n1" ? 20 : 40,
            metadata: {},
          })),
      ),
    };
    const pool = {
      query: vi.fn(async (_sql: string, _params: unknown[]) => ({
        rows: [
          {
            id: "c1",
            file_path: "src/n1.ts",
            symbol_name: "n1Fn",
            line_start: 10,
            line_end: 20,
            content: "n1 content",
          },
          {
            id: "c2",
            file_path: "src/n2.ts",
            symbol_name: "n2Fn",
            line_start: 30,
            line_end: 40,
            content: "n2 content",
          },
          {
            id: "c3",
            file_path: "src/n3.ts",
            symbol_name: "n3Fn",
            line_start: 25,
            line_end: 35,
            content: "n3 content",
          },
          {
            id: "c4",
            file_path: "src/n4.ts",
            symbol_name: "n4Fn",
            line_start: 1,
            line_end: 5,
            content: "n4 content",
          },
        ],
        rowCount: 4,
      })),
    };

    const service = new GraphExpansionService(pool as any, traversal as any);
    const results = await service.expand([seed("seed", 0.8)], "repo", "main", {
      maxGraphHops: 9,
      maxGraphNodes: 3,
    });

    expect(traversal.traverse).toHaveBeenCalledTimes(2);
    expect(traversal.traverse).toHaveBeenCalledWith(
      ["seed-node"],
      expect.objectContaining({
        repoId: "repo",
        branch: "main",
        maxDepth: 2,
        direction: "outgoing",
      }),
    );
    expect(pool.query).toHaveBeenCalledTimes(1);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("repo_id = $1");
    expect(sql).toContain("branch = $2");
    expect(sql).toContain("file_path = ANY($3::text[])");
    expect(params.slice(0, 2)).toEqual(["repo", "main"]);
    expect(params[2]).toEqual(["src/n1.ts", "src/n3.ts", "src/n2.ts"]);

    expect(results.map((result) => result.id)).toEqual(["c1", "c3", "c2"]);
    expect(results[0]).toMatchObject({
      file_path: "src/n1.ts",
      symbol_name: "n1Fn",
      line_range: [10, 20],
      content: "n1 content",
      source: ["graph"],
    });
    expect(results[0].score).toBeCloseTo(0.8 * 0.75);
    expect(results[1].score).toBeCloseTo(0.8 * 0.75);
    expect(results[2].score).toBeCloseTo(0.8 * 0.75 ** 2);
  });

  it("returns empty for empty seeds without querying the graph", async () => {
    const traversal = {
      resolveNodeIds: vi.fn(),
      traverse: vi.fn(),
      getNodeDetails: vi.fn(),
    };
    const pool = { query: vi.fn() };
    const service = new GraphExpansionService(pool as any, traversal as any);

    await expect(service.expand([], "repo", "main")).resolves.toEqual([]);
    expect(traversal.resolveNodeIds).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("returns empty on graph failure or when no chunks match", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const traversal = {
      resolveNodeIds: vi.fn().mockResolvedValue(["seed-node"]),
      traverse: vi.fn().mockRejectedValue(new Error("graph down")),
      getNodeDetails: vi.fn(),
    };
    const pool = { query: vi.fn() };
    const service = new GraphExpansionService(pool as any, traversal as any);

    await expect(
      service.expand([seed("seed", 0.8)], "repo", "main"),
    ).resolves.toEqual([]);
    expect(warn).toHaveBeenCalled();
  });
});
