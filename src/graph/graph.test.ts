import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RelationshipDiscovery } from "./relationship-discovery";
import { GraphBuilder } from "./graph-builder";
import { DbOperationExtractor } from "./framework-edges";
import type { IndexChange } from "../indexers/incremental-indexer";
import { buildTraversalQuery, GraphTraversal } from "./traversal";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-rag-graph-"));
  tempDirs.push(dir);
  return dir;
}

function writeProject(root: string): void {
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src", "math.ts"),
    [
      "export function add(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "export const double = (x: number): number => x * 2;",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src", "barrel.ts"),
    [
      'export { add } from "./math";',
      'export { double } from "./math";',
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src", "main.ts"),
    [
      'import { add } from "./math";',
      'import { double } from "./barrel";',
      "export function main(): number {",
      "  return add(1, 2) + double(5);",
      "}",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src", "main.test.ts"),
    [
      'import { add } from "./math";',
      'test("main", () => { expect(add(1, 2)).toBe(3); });',
      "",
    ].join("\n"),
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M4 semantic relationship discovery", () => {
  it("resolves cross-file imports, calls and test links", async () => {
    const root = makeTempDir();
    writeProject(root);
    const analysis = await new RelationshipDiscovery({
      repoId: "test-repo",
      branch: "main",
      rootPath: root,
      files: [
        {
          filePath: "src/math.ts",
          content: fs.readFileSync(path.join(root, "src", "math.ts"), "utf8"),
        },
        {
          filePath: "src/barrel.ts",
          content: fs.readFileSync(path.join(root, "src", "barrel.ts"), "utf8"),
        },
        {
          filePath: "src/main.ts",
          content: fs.readFileSync(path.join(root, "src", "main.ts"), "utf8"),
        },
        {
          filePath: "src/main.test.ts",
          content: fs.readFileSync(
            path.join(root, "src", "main.test.ts"),
            "utf8",
          ),
        },
      ],
    }).analyze();

    const mainGraph = analysis.getFileGraph("src/main.ts");
    const edgeTypes = mainGraph.edges.map((edge) => edge.edgeType);

    expect(edgeTypes).toContain("IMPORTS");
    expect(edgeTypes).toContain("CALLS");
    expect(edgeTypes).toContain("DEFINES");
    expect(edgeTypes).toContain("EXPORTS");

    // add is imported from ./math and called from main().
    const addIds = analysis.findEntityIdsByName("add");
    expect(addIds.length).toBeGreaterThan(0);
    const calls = mainGraph.edges.filter((edge) => edge.edgeType === "CALLS");
    expect(calls.some((edge) => edge.targetId === addIds[0])).toBe(true);

    // double is imported via the barrel and still resolves to its definition.
    const doubleIds = analysis.findEntityIdsByName("double");
    expect(doubleIds.length).toBeGreaterThan(0);
    const doubleCalls = mainGraph.edges.filter(
      (edge) => edge.edgeType === "CALLS" && edge.targetId === doubleIds[0],
    );
    expect(doubleCalls.length).toBeGreaterThan(0);

    // The test file is linked to the imported file and symbol.
    const testGraph = analysis.getFileGraph("src/main.test.ts");
    const testEdges = testGraph.edges;
    expect(testEdges.some((edge) => edge.edgeType === "TESTS")).toBe(true);
    expect(
      testEdges.some(
        (edge) => edge.targetId === addIds[0] && edge.edgeType === "TESTS",
      ),
    ).toBe(true);
  });

  it("discovers unexported functions with local variable statements", async () => {
    const root = makeTempDir();
    const content = [
      "function hidden() {",
      "  const value = 1;",
      "  return value;",
      "}",
      "export function shown() {",
      "  const value = 2;",
      "  return value;",
      "}",
      "",
    ].join("\n");

    const analysis = await new RelationshipDiscovery({
      repoId: "test-repo",
      branch: "main",
      rootPath: root,
      files: [{ filePath: "src/sample.ts", content }],
    }).analyze();

    const nodes = analysis.getFileGraph("src/sample.ts").nodes;
    expect(
      nodes.find((node) => node.name === "hidden")?.metadata.exported,
    ).toBe(false);
    expect(nodes.find((node) => node.name === "shown")?.metadata.exported).toBe(
      true,
    );
  });

  it("removes inbound edges when a modified file drops a node", async () => {
    const repoId = "r";
    const branch = "main";
    const change: IndexChange = {
      changeType: "modified",
      filePath: "src/old.ts",
      newChunkHashes: [],
      oldChunkHashes: [],
      repoId,
      branch,
    };
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql: sql.trim(), params });
        if (sql.includes("SELECT id FROM graph_nodes")) {
          return { rows: [{ id: "node_1" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };

    await new GraphBuilder().applyChanges([change], db);

    const inboundCleanup = calls.find(
      (call) =>
        call.sql.includes("DELETE FROM graph_edges") &&
        call.sql.includes("target_id = ANY($3::text[])"),
    );
    expect(inboundCleanup).toBeDefined();
    expect(inboundCleanup?.params).toEqual([repoId, branch, ["node_1"]]);
  });

  it("extracts DB read/write operations from ORM calls and SQL", () => {
    const extractor = new DbOperationExtractor();
    const prisma = extractor.extract("prisma.user.findMany()");
    expect(prisma).toContainEqual(
      expect.objectContaining({ table: "user", operation: "read" }),
    );
    const sql = extractor.extract('.query("SELECT * FROM users;")');
    expect(sql).toContainEqual(
      expect.objectContaining({ table: "users", operation: "read" }),
    );
    const insert = extractor.extract('.query("INSERT INTO logs VALUES (1)")');
    expect(insert).toContainEqual(
      expect.objectContaining({ table: "logs", operation: "write" }),
    );
  });

  it("returns node line ranges and metadata from getNodeDetails", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return {
          rows: [
            {
              id: "node_1",
              node_type: "Function",
              name: "getUser",
              file_path: "src/user.ts",
              symbol_name: "getUser",
              line_start: 10,
              line_end: 24,
              metadata: { exported: true },
            },
          ],
          rowCount: 1,
        };
      },
    };

    const details = await new GraphTraversal(db).getNodeDetails(
      "repo",
      "main",
      ["node_1"],
    );

    expect(details).toEqual([
      {
        id: "node_1",
        node_type: "Function",
        name: "getUser",
        file_path: "src/user.ts",
        symbol_name: "getUser",
        line_start: 10,
        line_end: 24,
        metadata: { exported: true },
      },
    ]);
    expect(calls[0].sql).toContain("line_start, line_end, metadata");
    expect(calls[0].params).toEqual(["repo", "main", ["node_1"]]);
  });

  it("exposes cycle-safe recursive CTE SQL with repo scoping and max depth", () => {
    const { sql, params } = buildTraversalQuery(
      "node_1",
      ["IMPORTS", "CALLS"],
      2,
      true,
      "repo",
      "main",
    );

    expect(sql).toContain("WITH RECURSIVE");
    expect(sql).toContain("visited_ids");
    expect(sql).toContain("NOT (e.target_id = ANY(t.visited_ids))");
    expect(sql).toContain("$1");
    expect(sql).toContain("repo_id = $1");
    expect(params).toEqual([
      "repo",
      "main",
      ["node_1"],
      ["IMPORTS", "CALLS"],
      2,
    ]);
  });
});
