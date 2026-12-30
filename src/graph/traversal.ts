/**
 * Cycle-Safe Recursive CTE Traversal for Knowledge Graph
 *
 * Supports multi-hop graph traversal with cycle protection using a
 * visited_ids[] path array + MAX_DEPTH cap to prevent infinite loops
 * on circular imports/recursion. All queries are parameterized and scoped
 * by repo_id / branch.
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

export type TraversalDirection = "outgoing" | "incoming";

export interface GraphQueryClient {
  query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows?: any[]; rowCount?: number | null }>;
}

export interface TraversalOptions {
  repoId: string;
  branch: string;
  edgeTypes?: EdgeType[];
  maxDepth?: number;
  direction?: TraversalDirection;
  cycleProtection?: boolean;
}

export interface TraversalNode {
  id: string;
  depth: number;
  path: string[];
  startId: string;
  cycleDetected: boolean;
}

export type TraversalResult = {
  node_ids: string[];
  path: string[]; // path of "source|edgeType|target" strings
  depth: number;
  cycle_detected: boolean;
  nodes: TraversalNode[];
  maxDepthReached: number;
};

export interface GraphNodeDetails {
  id: string;
  node_type: string;
  name: string;
  file_path: string | null;
  symbol_name: string | null;
  line_start: number | null;
  line_end: number | null;
  metadata: Record<string, unknown>;
}

const MAX_DEPTH_LIMIT = 20;

function clampDepth(maxDepth: number | undefined, fallback = 10): number {
  if (!Number.isFinite(maxDepth) || (maxDepth as number) < 1) return fallback;
  return Math.min(Math.floor(maxDepth as number), MAX_DEPTH_LIMIT);
}

/**
 * Build the recursive CTE SQL used for n-hop traversal.
 * Parameters:
 *   $1 repo_id (text)
 *   $2 branch (text)
 *   $3 start node ids (text[])
 *   $4 edge types filter (text[] | null)
 *   $5 max depth (integer)
 */
export function buildTraversalSql(
  direction: TraversalDirection = "outgoing",
  edgeTypes?: EdgeType[],
  cycleProtection: boolean = true,
): string {
  const edgeFilter = "($4::text[] IS NULL OR e.edge_type = ANY($4::text[]))";
  const cycleFilter = cycleProtection
    ? "AND NOT (e.target_id = ANY(t.visited_ids))"
    : "";

  if (direction === "incoming") {
    return `
      WITH RECURSIVE traversal (
        start_id, node_id, edge_type, depth, visited_ids, edge_path, cycle_detected
      ) AS (
        SELECT
          e.target_id AS start_id,
          e.source_id AS node_id,
          e.edge_type,
          1 AS depth,
          ARRAY[e.target_id, e.source_id]::text[] AS visited_ids,
          ARRAY[e.source_id || '|' || e.edge_type || '|' || e.target_id]::text[] AS edge_path,
          false AS cycle_detected
        FROM graph_edges e
        WHERE e.repo_id = $1 AND e.branch = $2
          AND e.target_id = ANY($3::text[])
          AND ${edgeFilter}
        UNION ALL
        SELECT
          t.start_id,
          e.source_id AS node_id,
          e.edge_type,
          t.depth + 1,
          t.visited_ids || e.source_id,
          t.edge_path || (e.source_id || '|' || e.edge_type || '|' || e.target_id),
          t.cycle_detected OR EXISTS (
            SELECT 1 FROM graph_edges cyc
            WHERE cyc.repo_id = $1 AND cyc.branch = $2
              AND cyc.target_id = t.node_id
              AND cyc.source_id = ANY(t.visited_ids)
          )
        FROM traversal t
        JOIN graph_edges e
          ON e.repo_id = $1 AND e.branch = $2 AND e.target_id = t.node_id
        WHERE t.depth < $5
          ${cycleProtection ? "AND NOT (e.source_id = ANY(t.visited_ids))" : ""}
          AND ${edgeFilter}
      )
      SELECT DISTINCT ON (node_id)
        node_id, start_id, depth, edge_path, cycle_detected
      FROM traversal
      ORDER BY node_id, depth ASC, edge_path ASC
    `;
  }

  return `
    WITH RECURSIVE traversal (
      start_id, node_id, edge_type, depth, visited_ids, edge_path, cycle_detected
    ) AS (
      SELECT
        e.source_id AS start_id,
        e.target_id AS node_id,
        e.edge_type,
        1 AS depth,
        ARRAY[e.source_id, e.target_id]::text[] AS visited_ids,
        ARRAY[e.source_id || '|' || e.edge_type || '|' || e.target_id]::text[] AS edge_path,
        false AS cycle_detected
      FROM graph_edges e
      WHERE e.repo_id = $1 AND e.branch = $2
        AND e.source_id = ANY($3::text[])
        AND ${edgeFilter}
      UNION ALL
      SELECT
        t.start_id,
        e.target_id AS node_id,
        e.edge_type,
        t.depth + 1,
        t.visited_ids || e.target_id,
        t.edge_path || (e.source_id || '|' || e.edge_type || '|' || e.target_id),
        t.cycle_detected OR EXISTS (
          SELECT 1 FROM graph_edges cyc
          WHERE cyc.repo_id = $1 AND cyc.branch = $2
            AND cyc.source_id = t.node_id
            AND cyc.target_id = ANY(t.visited_ids)
        )
      FROM traversal t
      JOIN graph_edges e
        ON e.repo_id = $1 AND e.branch = $2 AND e.source_id = t.node_id
      WHERE t.depth < $5
        ${cycleFilter}
        AND ${edgeFilter}
    )
    SELECT DISTINCT ON (node_id)
      node_id, start_id, depth, edge_path, cycle_detected
    FROM traversal
    ORDER BY node_id, depth ASC, edge_path ASC
  `;
}

/**
 * Backwards-compatible query builder used by the benchmark and tests.
 * Produces parameterized SQL ($1 repo, $2 branch, $3 start, $4 edge types,
 * $5 max depth) instead of interpolating identifiers into SQL.
 */
export function buildTraversalQuery(
  startNodeId: string,
  edgeTypes?: EdgeType[],
  maxDepth: number = 10,
  cycleProtection: boolean = true,
  repoId: string | null = null,
  branch: string | null = null,
  direction: TraversalDirection = "outgoing",
): {
  sql: string;
  params: Array<string | number | string[] | null>;
  paramNames: string[];
} {
  return {
    sql: buildTraversalSql(direction, edgeTypes, cycleProtection),
    params: [
      repoId,
      branch,
      [startNodeId],
      edgeTypes && edgeTypes.length > 0 ? edgeTypes : null,
      clampDepth(maxDepth),
    ],
    paramNames: ["repoId", "branch", "startNodeIds", "edgeTypes", "maxDepth"],
  };
}

function toRows<T>(result: { rows?: any[] }): T[] {
  return (result.rows ?? []) as T[];
}

function toNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export class GraphTraversal {
  constructor(private readonly db: GraphQueryClient) {}

  /**
   * Resolve a target identifier (node id, symbol/file name, symbol_name,
   * file_path, or API route string) into graph node ids.
   */
  async resolveNodeIds(
    repoId: string,
    branch: string,
    targets: string | string[],
    options: { nodeTypes?: string[] } = {},
  ): Promise<string[]> {
    const values = (Array.isArray(targets) ? targets : [targets]).filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    if (values.length === 0) return [];

    const params: unknown[] = [repoId, branch, values];
    let typeFilter = "";
    if (options.nodeTypes && options.nodeTypes.length > 0) {
      params.push(options.nodeTypes);
      typeFilter = ` AND node_type = ANY($${params.length}::text[])`;
    }

    // Also match API route node names like "GET /api/users" or metadata routePath.
    const result = await this.db.query(
      `SELECT DISTINCT id FROM graph_nodes
       WHERE repo_id = $1 AND branch = $2${typeFilter}
         AND (
           id = ANY($3::text[])
           OR name = ANY($3::text[])
           OR symbol_name = ANY($3::text[])
           OR file_path = ANY($3::text[])
           OR (node_type = 'APIRoute' AND metadata->>'routePath' = ANY($3::text[]))
         )`,
      params,
    );
    return toRows<{ id: string }>(result).map((row) => row.id);
  }

  /** Resolve a symbol/file name to node ids and node details. */
  async findSymbol(
    symbolName: string,
    repoId: string,
    branch: string,
  ): Promise<{ ids: string[]; nodes: GraphNodeDetails[] }> {
    const ids = await this.resolveNodeIds(repoId, branch, symbolName);
    if (ids.length === 0) return { ids: [], nodes: [] };
    const nodes = await this.getNodeDetails(repoId, branch, ids);
    return { ids, nodes };
  }

  async traverse(
    startNodeIds: string[],
    options: TraversalOptions,
  ): Promise<TraversalResult> {
    const empty: TraversalResult = {
      node_ids: [],
      path: [],
      depth: 0,
      cycle_detected: false,
      nodes: [],
      maxDepthReached: 0,
    };
    if (startNodeIds.length === 0) return empty;

    const maxDepth = clampDepth(options.maxDepth);
    const edgeTypes =
      options.edgeTypes && options.edgeTypes.length > 0
        ? options.edgeTypes
        : null;
    const sql = buildTraversalSql(
      options.direction ?? "outgoing",
      edgeTypes ?? undefined,
      options.cycleProtection ?? true,
    );
    const result = await this.db.query(sql, [
      options.repoId,
      options.branch,
      startNodeIds,
      edgeTypes,
      maxDepth,
    ]);

    const rows = toRows<{
      node_id: string;
      start_id: string;
      depth: number | string;
      edge_path: string[] | null;
      cycle_detected: boolean | null;
    }>(result);

    const byNode = new Map<string, TraversalNode>();
    let cycleDetected = false;
    let maxDepthReached = 0;

    for (const row of rows) {
      const depth = toNumber(row.depth);
      maxDepthReached = Math.max(maxDepthReached, depth);
      if (row.cycle_detected) cycleDetected = true;
      const existing = byNode.get(row.node_id);
      if (existing) {
        existing.depth = Math.min(existing.depth, depth);
      } else {
        byNode.set(row.node_id, {
          id: row.node_id,
          depth,
          path: Array.isArray(row.edge_path) ? row.edge_path : [],
          startId: row.start_id,
          cycleDetected: Boolean(row.cycle_detected),
        });
      }
    }

    const nodes = Array.from(byNode.values()).sort(
      (a, b) => a.depth - b.depth || a.id.localeCompare(b.id),
    );
    const pathSet = new Set<string>();
    for (const node of nodes) {
      for (const step of node.path) pathSet.add(step);
    }

    return {
      node_ids: nodes.map((node) => node.id),
      path: Array.from(pathSet),
      depth: maxDepthReached,
      cycle_detected: cycleDetected,
      nodes,
      maxDepthReached,
    };
  }

  private depthsFromNodes(nodes: TraversalNode[]): Record<string, number> {
    const depths: Record<string, number> = {};
    for (const node of nodes) depths[node.id] = node.depth;
    return depths;
  }

  async getNodeDetails(
    repoId: string,
    branch: string,
    ids: string[],
  ): Promise<GraphNodeDetails[]> {
    if (ids.length === 0) return [];
    const result = await this.db.query(
      `SELECT id, node_type, name, file_path, symbol_name,
              line_start, line_end, metadata
       FROM graph_nodes
       WHERE repo_id = $1 AND branch = $2 AND id = ANY($3::text[])
       ORDER BY node_type, name`,
      [repoId, branch, ids],
    );
    return toRows<GraphNodeDetails>(result).map((row) => ({
      ...row,
      metadata: row.metadata ?? {},
    }));
  }

  /**
   * Find dependencies: n-hop outgoing traversal following IMPORTS/CALLS/USES
   * to find what this node depends on.
   */
  async findDependencies(
    nodeId: string,
    repoId: string,
    branch: string,
    maxHops: number = 3,
  ): Promise<{
    allNodes: string[];
    reachableNodes: string[];
    depths: Record<string, number>;
    cycleDetected: boolean;
    nodes: TraversalNode[];
  }> {
    const startIds = await this.resolveNodeIds(repoId, branch, nodeId);
    const result = await this.traverse(startIds, {
      repoId,
      branch,
      edgeTypes: [
        "IMPORTS",
        "CALLS",
        "USES",
        "EXTENDS",
        "IMPLEMENTS",
        "REFERENCES",
      ],
      maxDepth: maxHops,
      direction: "outgoing",
    });
    return {
      allNodes: result.node_ids,
      reachableNodes: result.node_ids,
      depths: this.depthsFromNodes(result.nodes),
      cycleDetected: result.cycle_detected,
      nodes: result.nodes,
    };
  }

  /**
   * Find dependents: n-hop reverse traversal to find all nodes that depend on
   * or call the given node.
   */
  async findDependents(
    nodeId: string,
    repoId: string,
    branch: string,
    maxHops: number = 3,
  ): Promise<{
    dependentNodes: string[];
    depths: Record<string, number>;
    maxDepthReached: number;
    cycleDetected: boolean;
    nodes: TraversalNode[];
  }> {
    const startIds = await this.resolveNodeIds(repoId, branch, nodeId);
    const result = await this.traverse(startIds, {
      repoId,
      branch,
      edgeTypes: [
        "IMPORTS",
        "CALLS",
        "USES",
        "EXTENDS",
        "IMPLEMENTS",
        "ROUTES_TO",
        "READS_FROM",
        "WRITES_TO",
        "TESTS",
        "REFERENCES",
      ],
      maxDepth: maxHops,
      direction: "incoming",
    });
    return {
      dependentNodes: result.node_ids,
      depths: this.depthsFromNodes(result.nodes),
      maxDepthReached: result.maxDepthReached,
      cycleDetected: result.cycle_detected,
      nodes: result.nodes,
    };
  }

  /** Find callers of a function/method/node. */
  async findCallers(
    nodeId: string,
    repoId: string,
    branch: string,
    maxHops: number = 3,
  ): Promise<{
    callerNodes: string[];
    depths: Record<string, number>;
    maxDepthReached: number;
    cycleDetected: boolean;
    nodes: TraversalNode[];
  }> {
    const startIds = await this.resolveNodeIds(repoId, branch, nodeId);
    const result = await this.traverse(startIds, {
      repoId,
      branch,
      edgeTypes: ["CALLS", "ROUTES_TO"],
      maxDepth: maxHops,
      direction: "incoming",
    });
    return {
      callerNodes: result.node_ids,
      depths: this.depthsFromNodes(result.nodes),
      maxDepthReached: result.maxDepthReached,
      cycleDetected: result.cycle_detected,
      nodes: result.nodes,
    };
  }

  /** Find callees of a function/method/node. */
  async findCallees(
    nodeId: string,
    repoId: string,
    branch: string,
    maxHops: number = 3,
  ): Promise<{
    calleeNodes: string[];
    depths: Record<string, number>;
    cycleDetected: boolean;
    nodes: TraversalNode[];
  }> {
    const startIds = await this.resolveNodeIds(repoId, branch, nodeId);
    const result = await this.traverse(startIds, {
      repoId,
      branch,
      edgeTypes: ["CALLS"],
      maxDepth: maxHops,
      direction: "outgoing",
    });
    return {
      calleeNodes: result.node_ids,
      depths: this.depthsFromNodes(result.nodes),
      cycleDetected: result.cycle_detected,
      nodes: result.nodes,
    };
  }

  /** Trace execution flow starting from a function/method/route node. */
  async traceExecutionFlow(
    nodeId: string,
    repoId: string,
    branch: string,
    maxHops: number = 5,
  ): Promise<{
    executionPath: string[];
    allVisited: string[];
    depthInfo: Record<string, number>;
    cycleDetected: boolean;
    nodes: TraversalNode[];
  }> {
    const startIds = await this.resolveNodeIds(repoId, branch, nodeId);
    const result = await this.traverse(startIds, {
      repoId,
      branch,
      edgeTypes: ["ROUTES_TO", "CALLS", "USES", "READS_FROM", "WRITES_TO"],
      maxDepth: maxHops,
      direction: "outgoing",
    });
    const deepest = result.nodes.reduce<TraversalNode | null>(
      (best, node) => (!best || node.depth > best.depth ? node : best),
      null,
    );
    return {
      executionPath: deepest ? deepest.path : [],
      allVisited: result.node_ids,
      depthInfo: this.depthsFromNodes(result.nodes),
      cycleDetected: result.cycle_detected,
      nodes: result.nodes,
    };
  }

  /**
   * Trace an API route through middleware/controller handlers and DB access.
   */
  async traceApiRoute(
    route: string,
    repoId: string,
    branch: string,
    maxHops: number = 5,
  ): Promise<{
    route: string;
    routeNodes: string[];
    executionFlow: string[];
    files: string[];
    nodes: GraphNodeDetails[];
    cycleDetected: boolean;
  }> {
    const routePattern = `%${route.replace(/[%_]/g, "\\$&")}%`;
    const routeResult = await this.db.query(
      `SELECT id FROM graph_nodes
       WHERE repo_id = $1 AND branch = $2 AND node_type = 'APIRoute'
         AND (name ILIKE $3 ESCAPE '\\' OR metadata->>'routePath' ILIKE $3 ESCAPE '\\')
       ORDER BY name`,
      [repoId, branch, routePattern],
    );
    const routeIds = toRows<{ id: string }>(routeResult).map((row) => row.id);
    if (routeIds.length === 0) {
      return {
        route,
        routeNodes: [],
        executionFlow: [],
        files: [],
        nodes: [],
        cycleDetected: false,
      };
    }

    const result = await this.traverse(routeIds, {
      repoId,
      branch,
      edgeTypes: [
        "ROUTES_TO",
        "CALLS",
        "USES",
        "READS_FROM",
        "WRITES_TO",
        "IMPORTS",
      ],
      maxDepth: maxHops,
      direction: "outgoing",
    });
    const allIds = Array.from(new Set([...routeIds, ...result.node_ids]));
    const nodes = await this.getNodeDetails(repoId, branch, allIds);
    const files = Array.from(
      new Set(
        nodes
          .map((node) => node.file_path)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    return {
      route,
      routeNodes: routeIds,
      executionFlow: result.node_ids,
      files,
      nodes,
      cycleDetected: result.cycle_detected,
    };
  }

  /** Find nodes that depend on a given DBTable node. */
  async findDbDependencies(
    dbTableName: string,
    repoId: string,
    branch: string,
  ): Promise<{
    nodes: string[];
    edges: Array<{
      sourceId: string;
      targetId: string;
      edgeType: string;
    }>;
    tables: string[];
  }> {
    const tableResult = await this.db.query(
      `SELECT id, name FROM graph_nodes
       WHERE repo_id = $1 AND branch = $2 AND node_type = 'DBTable'
         AND (name = $3 OR lower(name) = lower($3) OR symbol_name = $3)`,
      [repoId, branch, dbTableName],
    );
    const tables = toRows<{ id: string; name: string }>(tableResult);
    if (tables.length === 0) return { nodes: [], edges: [], tables: [] };
    const tableIds = tables.map((table) => table.id);

    const edgeResult = await this.db.query(
      `SELECT source_id, target_id, edge_type FROM graph_edges
       WHERE repo_id = $1 AND branch = $2
         AND target_id = ANY($3::text[])
         AND edge_type IN ('READS_FROM', 'WRITES_TO')
       ORDER BY edge_type, source_id`,
      [repoId, branch, tableIds],
    );
    const edges = toRows<{
      source_id: string;
      target_id: string;
      edge_type: string;
    }>(edgeResult).map((row) => ({
      sourceId: row.source_id,
      targetId: row.target_id,
      edgeType: row.edge_type,
    }));
    const nodes = Array.from(new Set(edges.map((edge) => edge.sourceId)));
    return { nodes, edges, tables: tables.map((table) => table.name) };
  }

  /** Find tests related to a symbol or file. */
  async findRelatedTests(
    symbolName: string,
    repoId: string,
    branch: string,
  ): Promise<{
    testNodes: string[];
    testFiles: string[];
    nodes: TraversalNode[];
  }> {
    const targetIds = await this.resolveNodeIds(repoId, branch, symbolName);
    const result = await this.traverse(targetIds, {
      repoId,
      branch,
      edgeTypes: ["TESTS"],
      maxDepth: 2,
      direction: "incoming",
    });
    const testNodes = result.node_ids;
    const details = await this.getNodeDetails(repoId, branch, testNodes);
    const testFiles = Array.from(
      new Set(
        details
          .map((node) => node.file_path)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    return { testNodes, testFiles, nodes: result.nodes };
  }

  /** Analyze change impact for a file/symbol/route target. */
  async analyzeChangeImpact(
    target: string,
    repoId: string,
    branch: string,
  ): Promise<{
    affectedNodes: string[];
    affectedEdges: string[];
    impactScore: number;
    affectedFiles: string[];
    nodes: GraphNodeDetails[];
  }> {
    const startIds = await this.resolveNodeIds(repoId, branch, target);
    if (startIds.length === 0) {
      return {
        affectedNodes: [],
        affectedEdges: [],
        impactScore: 0,
        affectedFiles: [],
        nodes: [],
      };
    }

    const result = await this.traverse(startIds, {
      repoId,
      branch,
      edgeTypes: [
        "CALLS",
        "IMPORTS",
        "USES",
        "EXTENDS",
        "IMPLEMENTS",
        "ROUTES_TO",
        "READS_FROM",
        "WRITES_TO",
        "TESTS",
        "REFERENCES",
      ],
      maxDepth: 3,
      direction: "incoming",
    });
    const affectedNodes = Array.from(
      new Set([...startIds, ...result.node_ids]),
    );
    const details = await this.getNodeDetails(repoId, branch, affectedNodes);
    const affectedFiles = Array.from(
      new Set(
        details
          .map((node) => node.file_path)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    const affectedEdges = Array.from(new Set(result.path));
    return {
      affectedNodes,
      affectedEdges,
      impactScore: affectedNodes.length + affectedEdges.length * 0.5,
      affectedFiles,
      nodes: details,
    };
  }
}

export function createGraphTraversal(db: GraphQueryClient): GraphTraversal {
  return new GraphTraversal(db);
}

export async function findDependencies(
  db: GraphQueryClient,
  nodeId: string,
  repoId: string,
  branch: string,
  maxHops: number = 3,
) {
  return new GraphTraversal(db).findDependencies(
    nodeId,
    repoId,
    branch,
    maxHops,
  );
}

export async function findDependents(
  db: GraphQueryClient,
  nodeId: string,
  repoId: string,
  branch: string,
  maxHops: number = 3,
) {
  return new GraphTraversal(db).findDependents(nodeId, repoId, branch, maxHops);
}

export async function findCallers(
  db: GraphQueryClient,
  nodeId: string,
  repoId: string,
  branch: string,
  maxHops: number = 3,
) {
  return new GraphTraversal(db).findCallers(nodeId, repoId, branch, maxHops);
}

export async function findCallees(
  db: GraphQueryClient,
  nodeId: string,
  repoId: string,
  branch: string,
  maxHops: number = 3,
) {
  return new GraphTraversal(db).findCallees(nodeId, repoId, branch, maxHops);
}

export async function traceExecutionFlow(
  db: GraphQueryClient,
  nodeId: string,
  repoId: string,
  branch: string,
  maxHops: number = 5,
) {
  return new GraphTraversal(db).traceExecutionFlow(
    nodeId,
    repoId,
    branch,
    maxHops,
  );
}

export async function traceApiRoute(
  db: GraphQueryClient,
  route: string,
  repoId: string,
  branch: string,
  maxHops: number = 5,
) {
  return new GraphTraversal(db).traceApiRoute(route, repoId, branch, maxHops);
}

export async function findDbDependencies(
  db: GraphQueryClient,
  dbTableName: string,
  repoId: string,
  branch: string,
) {
  return new GraphTraversal(db).findDbDependencies(dbTableName, repoId, branch);
}

export async function findRelatedTests(
  db: GraphQueryClient,
  symbolName: string,
  repoId: string,
  branch: string,
) {
  return new GraphTraversal(db).findRelatedTests(symbolName, repoId, branch);
}

export async function analyzeChangeImpact(
  db: GraphQueryClient,
  target: string,
  repoId: string,
  branch: string,
) {
  return new GraphTraversal(db).analyzeChangeImpact(target, repoId, branch);
}

export default {
  GraphTraversal,
  createGraphTraversal,
  buildTraversalQuery,
  buildTraversalSql,
  findDependencies,
  findDependents,
  findCallers,
  findCallees,
  traceExecutionFlow,
  traceApiRoute,
  findDbDependencies,
  findRelatedTests,
  analyzeChangeImpact,
};
