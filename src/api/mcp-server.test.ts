import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, type McpDependencies } from "./mcp-server";
import { ProjectResolver } from "../services/project-resolver.service";

const closers: Array<() => Promise<void>> = [];

async function connect(deps: McpDependencies) {
  const server = createMcpServer(deps);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  closers.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

function parseBody(response: any): any {
  expect(response.isError).toBeUndefined();
  const text = response.content.find(
    (item: { type: string }) => item.type === "text",
  )?.text;
  return JSON.parse(text);
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
});

describe("MCP server hybrid+graph and graph tools", () => {
  it("lists the new graph tools", async () => {
    const client = await connect({
      ensureEnginesInitialized: vi.fn().mockResolvedValue(undefined),
      getRetrievalEngine: () => ({}),
      runIndexingPipeline: vi.fn().mockResolvedValue(undefined),
    });

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);

    expect(names).toEqual(
      expect.arrayContaining([
        "search_code",
        "find_db_dependencies",
        "trace_execution_flow",
      ]),
    );
  });

  it("routes search_code to hybridWithGraphSearch by default and allows opt-out", async () => {
    vi.spyOn(ProjectResolver.prototype, "resolve").mockReturnValue({
      repoId: "test-repo",
      rootPath: "/tmp/repo",
      branch: "main",
      autoIndexOnBoot: false,
      excludePatterns: [],
    });
    const engine = {
      hybridSearch: vi.fn().mockResolvedValue([{ id: "seed" }]),
      hybridWithGraphSearch: vi
        .fn()
        .mockResolvedValue([{ id: "seed" }, { id: "graph" }]),
    };
    const client = await connect({
      ensureEnginesInitialized: vi.fn().mockResolvedValue(undefined),
      getRetrievalEngine: () => engine,
      runIndexingPipeline: vi.fn().mockResolvedValue(undefined),
    });

    const graphBody = parseBody(
      await client.callTool({
        name: "search_code",
        arguments: { query: "getUser", topK: 3, maxGraphHops: 2 },
      }),
    );
    expect(engine.hybridWithGraphSearch).toHaveBeenCalledWith(
      "getUser",
      "test-repo",
      3,
      { maxGraphHops: 2 },
    );
    expect(engine.hybridSearch).not.toHaveBeenCalled();
    expect(graphBody.data.configuration).toBe("hybrid+graph");

    const hybridBody = parseBody(
      await client.callTool({
        name: "search_code",
        arguments: { query: "getUser", includeGraph: false },
      }),
    );
    expect(engine.hybridSearch).toHaveBeenCalledWith(
      "getUser",
      "test-repo",
      10,
    );
    expect(hybridBody.data.configuration).toBe("hybrid");
  });

  it("exposes vector_search and routes to engine.vectorSearch", async () => {
    vi.spyOn(ProjectResolver.prototype, "resolve").mockReturnValue({
      repoId: "test-repo",
      rootPath: "/tmp/repo",
      branch: "main",
      autoIndexOnBoot: false,
      excludePatterns: [],
    });
    const ensureEnginesInitialized = vi.fn().mockResolvedValue(undefined);
    const engine = {
      vectorSearch: vi.fn().mockResolvedValue([{ id: "vec-1" }]),
    };
    const client = await connect({
      ensureEnginesInitialized,
      getRetrievalEngine: () => engine,
      runIndexingPipeline: vi.fn().mockResolvedValue(undefined),
    });

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("vector_search");

    const body = parseBody(
      await client.callTool({
        name: "vector_search",
        arguments: { query: "auth", topK: 5 },
      }),
    );
    expect(ensureEnginesInitialized).toHaveBeenCalled();
    expect(engine.vectorSearch).toHaveBeenCalledWith("auth", "test-repo", 5);
    expect(body.data.configuration).toBe("vector");
    expect(body.data.results).toEqual([{ id: "vec-1" }]);
  });

  it("exposes find_db_dependencies and trace_execution_flow through traversal", async () => {
    vi.spyOn(ProjectResolver.prototype, "resolve").mockReturnValue({
      repoId: "test-repo",
      rootPath: "/tmp/repo",
      branch: "main",
      autoIndexOnBoot: false,
      excludePatterns: [],
    });
    const traversal = {
      findDbDependencies: vi.fn().mockResolvedValue({
        nodes: ["node_1"],
        edges: [],
        tables: ["users"],
      }),
      resolveNodeIds: vi.fn().mockResolvedValue(["node_1"]),
      traceExecutionFlow: vi.fn().mockResolvedValue({
        nodes: [{ id: "node_1", depth: 0, path: [], startId: "node_1" }],
      }),
      getNodeDetails: vi.fn().mockResolvedValue([
        {
          id: "node_1",
          node_type: "Function",
          name: "getUser",
          file_path: "src/user.ts",
          symbol_name: "getUser",
          line_start: 1,
          line_end: 10,
          metadata: {},
        },
      ]),
    };
    const client = await connect({
      ensureEnginesInitialized: vi.fn().mockResolvedValue(undefined),
      getRetrievalEngine: () => ({}),
      runIndexingPipeline: vi.fn().mockResolvedValue(undefined),
      getGraphTraversal: () => traversal,
    });

    const dbBody = parseBody(
      await client.callTool({
        name: "find_db_dependencies",
        arguments: { tableName: "users" },
      }),
    );
    expect(traversal.findDbDependencies).toHaveBeenCalledWith(
      "users",
      "test-repo",
      "main",
    );
    expect(dbBody.data.tableName).toBe("users");

    const flowBody = parseBody(
      await client.callTool({
        name: "trace_execution_flow",
        arguments: { target: "getUser", maxHops: 4 },
      }),
    );
    expect(traversal.resolveNodeIds).toHaveBeenCalledWith(
      "test-repo",
      "main",
      "getUser",
    );
    expect(traversal.traceExecutionFlow).toHaveBeenCalledWith(
      "node_1",
      "test-repo",
      "main",
      4,
    );
    expect(traversal.getNodeDetails).toHaveBeenCalledWith("test-repo", "main", [
      "node_1",
    ]);
    expect(flowBody.data.details).toHaveLength(1);
  });
});
