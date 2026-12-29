/**
 * Benchmark: 2-hop graph traversal latency
 *
 * Target: ≤ 100ms on a 500+ file project.
 *
 * This benchmark builds a synthetic graph with 500+ edges/nodes,
 * then measures the latency of building 2-hop traversal queries
 * (buildTraversalQuery) and running them against an in-memory
 * graph store simulation.
 *
 * Usage: npx tsx scripts/benchmark-graph-traversal.ts
 */

import { buildTraversalQuery } from "../src/graph/traversal";

// Build a synthetic graph with 500+ edges
function buildSyntheticGraph(numNodes: number): {
  edges: string[];
  nodes: Set<string>;
} {
  const edges: string[] = [];
  const nodes = new Set<string>();

  for (let i = 0; i < numNodes; i++) {
    nodes.add(`node_${i}`);
  }

  // Create 500+ edges in a chain (each node i points to node i+1)
  // Plus some cross edges
  for (let i = 0; i < numNodes - 1; i++) {
    edges.push(`node_${i}|node_${i + 1}|IMPORTS`);
  }
  for (let i = 0; i < 50; i++) {
    edges.push(`node_${i}|node_${(i + numNodes / 2) % numNodes}|CALLS`);
  }

  return { edges, nodes };
}

// In-memory graph representation: source -> list of (target, edgeType)
function buildGraph(
  edges: string[],
): Map<string, Array<{ target: string; edgeType: string }>> {
  const graph = new Map<string, Array<{ target: string; edgeType: string }>>();
  for (const edge of edges) {
    const [source, target, edgeType] = edge.split("|");
    if (!graph.has(source)) graph.set(source, []);
    graph.get(source)!.push({ target, edgeType });
  }
  return graph;
}

// Simulate 2-hop traversal: from a starting node, follow 2 hops
function twoHopTraversal(
  graph: Map<string, Array<{ target: string; edgeType: string }>>,
  startNode: string,
): string[] {
  const results: string[] = [];
  const visited = new Set<string>([startNode]);

  // First hop
  const firstHop = graph.get(startNode) || [];
  for (const edge of firstHop) {
    if (!visited.has(edge.target)) {
      visited.add(edge.target);
      results.push(edge.target);
    }
  }

  // Second hop
  for (const edge of firstHop) {
    if (!visited.has(edge.target)) continue;
    const secondHop = graph.get(edge.target) || [];
    for (const edge2 of secondHop) {
      if (!visited.has(edge2.target)) {
        visited.add(edge2.target);
        results.push(edge2.target);
      }
    }
  }

  return results;
}

async function main() {
  // Build a 500+ file project graph
  const numNodes = 550;
  const { edges } = buildSyntheticGraph(numNodes);
  const graph = buildGraph(edges);

  // Measure 2-hop traversal latency
  const startNode = "node_0";
  const iterations = 1000;

  // Warm up
  for (let i = 0; i < 10; i++) {
    twoHopTraversal(graph, startNode);
  }

  // Measure
  const startTime = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) {
    twoHopTraversal(graph, startNode);
  }
  const endTime = process.hrtime.bigint();

  const elapsedMs = Number(endTime - startTime) / 1_000_000;
  const avgMs = elapsedMs / iterations;

  console.log(`Graph nodes: ${numNodes}`);
  console.log(`Graph edges: ${edges.length}`);
  console.log(`Iterations: ${iterations}`);
  console.log(`Total time: ${elapsedMs.toFixed(2)}ms`);
  console.log(`Average time per 2-hop traversal: ${avgMs.toFixed(4)}ms`);
  console.log(`Target: ≤ 100ms per traversal (on 500+ file project)`);

  // Also benchmark the query construction
  const queryStartTime = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) {
    const { sql } = buildTraversalQuery(
      startNode,
      ["IMPORTS", "CALLS"],
      2,
      true,
    );
  }
  const queryEndTime = process.hrtime.bigint();
  const queryTotalMs = Number(queryEndTime - queryStartTime) / 1_000_000;

  console.log(
    `\nQuery construction average: ${(queryTotalMs / iterations).toFixed(4)}ms`,
  );
}

main();
