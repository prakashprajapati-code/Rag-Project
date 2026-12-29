/**
 * Benchmark: 2-hop graph traversal latency against PostgreSQL
 *
 * Target: <= 100ms on a 500+ file project.
 *
 * Seeds a synthetic 550-file graph (nodes + IMPORTS/CALLS edges) into the
 * configured PostgreSQL database, then measures real recursive CTE traversal
 * latency through GraphTraversal, including cycle protection.
 *
 * Usage: npx tsx scripts/benchmark-graph-traversal.ts
 */

import "dotenv/config";
import { Pool } from "pg";
import { ensureGraphSchema } from "../src/graph/schema";
import { GraphTraversal } from "../src/graph/traversal";

const REPO_ID = "__graph_benchmark__";
const BRANCH = "main";
const NUM_NODES = 550;

async function seedSyntheticGraph(pool: Pool): Promise<void> {
  await cleanup(pool);
  const nodeIds = Array.from({ length: NUM_NODES }, (_, i) => `bench_n_${i}`);
  const filePaths = nodeIds.map((id) => `src/file_${id}.ts`);

  await pool.query(
    `INSERT INTO graph_nodes (
       id, repo_id, branch, node_type, name, file_path, symbol_name
     )
     SELECT
       unnest($1::text[]),
       $2,
       $3,
       'File',
       unnest($4::text[]),
       unnest($4::text[]),
       NULL`,
    [nodeIds, REPO_ID, BRANCH, filePaths],
  );

  // 549 chain IMPORTS edges + 100 cross CALLS edges = 649 edges.
  await pool.query(
    `INSERT INTO graph_edges (
       id, repo_id, branch, source_id, target_id, edge_type, metadata
     )
     SELECT
       'bench_edge_import_' || i,
       $1,
       $2,
       'bench_n_' || i,
       'bench_n_' || (i + 1),
       'IMPORTS',
       '{}'::jsonb
     FROM generate_series(0, $3 - 2) AS i`,
    [REPO_ID, BRANCH, NUM_NODES],
  );
  await pool.query(
    `INSERT INTO graph_edges (
       id, repo_id, branch, source_id, target_id, edge_type, metadata
     )
     SELECT
       'bench_edge_call_' || i,
       $1,
       $2,
       'bench_n_' || i,
       'bench_n_' || ((i + ($3 / 2)::int) % $3),
       'CALLS',
       '{}'::jsonb
     FROM generate_series(0, 99) AS i`,
    [REPO_ID, BRANCH, NUM_NODES],
  );

  // One deliberate cycle to exercise cycle protection in the recursive CTE.
  await pool.query(
    `INSERT INTO graph_edges (
       id, repo_id, branch, source_id, target_id, edge_type, metadata
     )
     VALUES (
       'bench_edge_cycle',
       $1,
       $2,
       'bench_n_1',
       'bench_n_0',
       'IMPORTS',
       '{}'::jsonb
     )`,
    [REPO_ID, BRANCH],
  );
}

async function cleanup(pool: Pool): Promise<void> {
  await pool.query(
    `DELETE FROM graph_edges WHERE repo_id = $1 AND branch = $2`,
    [REPO_ID, BRANCH],
  );
  await pool.query(
    `DELETE FROM graph_nodes WHERE repo_id = $1 AND branch = $2`,
    [REPO_ID, BRANCH],
  );
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to benchmark graph traversal");
  }
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await ensureGraphSchema(pool);
    await seedSyntheticGraph(pool);
    const traversal = new GraphTraversal(pool);

    // Warm up (also verifies cycle-protected CTE executes).
    for (let i = 0; i < 5; i++) {
      await traversal.traverse(["bench_n_0"], {
        repoId: REPO_ID,
        branch: BRANCH,
        edgeTypes: ["IMPORTS", "CALLS"],
        maxDepth: 2,
        direction: "outgoing",
      });
    }

    const iterations = 100;
    const durations: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const start = process.hrtime.bigint();
      await traversal.traverse(["bench_n_0"], {
        repoId: REPO_ID,
        branch: BRANCH,
        edgeTypes: ["IMPORTS", "CALLS"],
        maxDepth: 2,
        direction: "outgoing",
      });
      const end = process.hrtime.bigint();
      durations.push(Number(end - start) / 1_000_000);
    }

    durations.sort((a, b) => a - b);
    const avg = durations.reduce((sum, value) => sum + value, 0) / iterations;
    const p95 = durations[Math.floor(iterations * 0.95)];
    const max = durations[durations.length - 1];

    const edgeCount = await pool.query(
      `SELECT count(*)::int AS count FROM graph_edges
       WHERE repo_id = $1 AND branch = $2`,
      [REPO_ID, BRANCH],
    );

    // Verify cycle protection on the deliberate cycle (n_1 -> n_0).
    const cycleCheck = await traversal.traverse(["bench_n_0"], {
      repoId: REPO_ID,
      branch: BRANCH,
      edgeTypes: ["IMPORTS"],
      maxDepth: 2,
      direction: "outgoing",
    });
    if (!cycleCheck.cycle_detected) {
      throw new Error("Cycle detection failed on synthetic cyclic graph");
    }

    console.log(`Graph nodes: ${NUM_NODES} files`);
    console.log(`Graph edges: ${edgeCount.rows[0]?.count ?? 0}`);
    console.log(`Iterations: ${iterations}`);
    console.log(`Average 2-hop traversal: ${avg.toFixed(3)}ms`);
    console.log(`P95 2-hop traversal: ${p95.toFixed(3)}ms`);
    console.log(`Max 2-hop traversal: ${max.toFixed(3)}ms`);
    console.log("Target: <= 100ms per 2-hop traversal on 500+ file project");

    if (avg > 100) {
      throw new Error(
        `2-hop traversal benchmark failed: average ${avg.toFixed(2)}ms > 100ms`,
      );
    }
  } finally {
    try {
      await cleanup(pool);
    } catch {
      // Ignore cleanup errors.
    }
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
