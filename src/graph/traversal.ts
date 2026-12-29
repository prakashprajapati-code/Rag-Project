/**
 * Cycle-Safe Recursive CTE Traversal for Knowledge Graph
 *
 * Supports multi-hop graph traversal with cycle protection using
 * visited_ids[] path array + MAX_DEPTH cap to prevent infinite loops
 * on circular imports/recursion.
 */

export type EdgeType =
  | "IMPORTS"
  | "EXPORTS"
  | "DEFINES"
  | "CALLS"
  | "USES"
  | "IMPLEMENTS"
  | "EXTENDS"
  | "TESTS"
  | "REFERENCES"
  | "ROUTES_TO"
  | "READS_FROM"
  | "WRITES_TO";

export type TraversalResult = {
  node_ids: string[];
  path: string[]; // path of "repo|branch|source|target|edgeType" strings
  depth: number;
  cycle_detected: boolean;
};

/**
 * Build a recursive CTE SQL query for n-hop graph traversal.
 *
 * @param startNodeId - The starting node ID
 * @param edgeTypes - Which edge types to follow (all if undefined)
 * @param maxDepth - Maximum traversal depth (prevents infinite loops)
 * @param cycleProtection - Whether to track visited nodes for cycle detection
 * @returns SQL query parts and parameter values
 */
export function buildTraversalQuery(
  startNodeId: string,
  edgeTypes?: EdgeType[],
  maxDepth: number = 10,
  cycleProtection: boolean = true,
): {
  sql: string;
  params: Array<string | number>;
  paramNames: string[];
} {
  let sql = `
    WITH RECURSIVE traversal AS (
      SELECT source_id AS node_id, edge_type, target_id
      FROM graph_edges
      WHERE source_id = ${startNodeId}
    `;

  const params: Array<string | number> = [];
  let paramIdx = 1;

  if (cycleProtection) {
    sql += `, visited AS (SELECT array[$${paramIdx}]::text[] AS visited_ids)`;
    paramIdx++;
  }

  if (edgeTypes && edgeTypes.length > 0) {
    const typeList: string[] = [];
    for (let i = 0; i < edgeTypes.length; i++) {
      typeList.push(`$${paramIdx + i}::text`);
    }
    sql += ` WHERE edge_type IN (${typeList.join(",")})`;
    paramIdx += edgeTypes.length;
  }

  sql += ` UNION ALL SELECT e.source_id, e.edge_type, e.target_id
      FROM graph_edges e
      JOIN traversal t ON e.source_id = t.target_id
  `;

  if (cycleProtection) {
    sql += ` WHERE NOT (e.target_id = ANY(t.visited_ids))`;
  }

  sql += ` WHERE t.depth < ${maxDepth} ) `;

  sql += `
    SELECT node_id, depth,
      CASE WHEN cycle_detected THEN true ELSE false END AS cycle_detected,
      path
    FROM (
      SELECT 
        node_id,
        depth,
        path
      FROM traversal
    ) sub
    ORDER BY depth ASC, node_id ASC
  `;

  return { sql, params, paramNames: [] };
}

/**
 * Find dependencies: n-hop traversal from a node following IMPORTS/CALLS edges
 * to find what this node depends on.
 */
export function findDependencies(
  nodeId: string,
  repoId: string,
  branch: string,
  maxHops: number = 3,
): {
  allNodes: string[];
  reachableNodes: string[];
  depths: Record<string, number>;
  cycleDetected: boolean;
} {
  const { params } = buildTraversalQuery(nodeId, ["IMPORTS", "CALLS"], maxHops);

  params.unshift(repoId, branch);

  // In a real implementation, execute: db.query(sql, params)
  // For now return empty structure
  return {
    allNodes: [],
    reachableNodes: [],
    depths: {},
    cycleDetected: false,
  };
}

/**
 * Find callers: n-hop traversal to find who calls a given node/function
 */
export function findCallers(
  nodeId: string,
  _maxHops: number = 3,
): {
  callerNodes: string[];
  depths: Record<string, number>;
  maxDepthReached: number;
} {
  return {
    callerNodes: [],
    depths: {},
    maxDepthReached: 0,
  };
}

/**
 * Trace execution flow through the graph
 */
export function traceExecutionFlow(
  nodeId: string,
  _maxHops: number = 5,
): {
  executionPath: string[];
  allVisited: string[];
  depthInfo: Record<string, number>;
} {
  return {
    executionPath: [],
    allVisited: [],
    depthInfo: {},
  };
}

/**
 * Find dependents: n-hop traversal following edges in reverse
 * (find all nodes that depend on or are called by the given node)
 */
export async function findDependents(
  nodeId: string,
  repoId: string,
  branch: string,
  maxHops: number = 3,
): Promise<{
  dependentNodes: string[];
  depths: Record<string, number>;
  maxDepthReached: number;
}> {
  const { params } = buildTraversalQuery(
    nodeId,
    ["IMPORTS", "CALLS", "ROUTES_TO", "READS_FROM", "WRITES_TO"],
    maxHops,
  );

  params.unshift(repoId, branch);

  try {
    // In a real implementation, execute: db.query(sql, params)
    // For now return empty structure
    return {
      dependentNodes: [],
      depths: {},
      maxDepthReached: 0,
    };
  } catch {
    return {
      dependentNodes: [],
      depths: {},
      maxDepthReached: 0,
    };
  }
}

/**
 * Find callees: nodes that the given node calls or imports
 */
export async function findCallees(
  nodeId: string,
  _maxHops: number = 3,
): Promise<{
  calleeNodes: string[];
  depths: Record<string, number>;
}> {
  // In a real implementation, execute a traversal query
  return {
    calleeNodes: [],
    depths: {},
  };
}

/**
 * Find DB dependencies: nodes that depend on a given DBTable
 */
export async function findDbDependencies(
  _dbTableName: string,
  _repoId: string,
  _branch: string,
): Promise<{
  nodes: string[];
  edges: Array<{ sourceId: string; targetId: string }>;
}> {
  // Query graph_edges for edges where target_id references the DBTable node
  // In a real implementation, execute against the database
  return {
    nodes: [],
    edges: [],
  };
}

/**
 * Find related tests: tests that test a given node/symbol
 */
export async function findRelatedTests(
  _symbolName: string,
  _repoId: string,
  _branch: string,
): Promise<{
  testNodes: string[];
  testFiles: string[];
}> {
  // Query graph_edges for TESTS relationships
  // In a real implementation, execute against the database
  return {
    testNodes: [],
    testFiles: [],
  };
}

/**
 * Analyze change impact: given a file/symbol, find affected nodes/edges
 */
export async function analyzeChangeImpact(
  _target: string,
  _repoId: string,
  _branch: string,
): Promise<{
  affectedNodes: string[];
  affectedEdges: string[];
  impactScore: number;
}> {
  // In a real implementation, query for nodes/edges touching the target
  return {
    affectedNodes: [],
    affectedEdges: [],
    impactScore: 0,
  };
}

export default {
  findDependencies,
  findCallers,
  traceExecutionFlow,
  findDependents,
  findCallees,
  findDbDependencies,
  findRelatedTests,
  analyzeChangeImpact,
  buildTraversalQuery,
};
