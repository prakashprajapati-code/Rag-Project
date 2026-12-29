/**
 * PostgreSQL Knowledge Graph Schema (M4 graph stage)
 *
 * Normalized `graph_nodes` and `graph_edges` tables scoped by repo/branch,
 * with directional indexes for traversal and file-scoped cleanup during
 * incremental indexing.
 */

export const GRAPH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS graph_nodes (
  id text PRIMARY KEY,
  repo_id text NOT NULL,
  branch text NOT NULL DEFAULT 'main',
  node_type text NOT NULL,
  name text NOT NULL,
  file_path text,
  symbol_name text,
  line_start integer,
  line_end integer,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_graph_nodes_repo_type
  ON graph_nodes (repo_id, branch, node_type, name);

CREATE INDEX IF NOT EXISTS idx_graph_nodes_file
  ON graph_nodes (repo_id, branch, file_path);

CREATE TABLE IF NOT EXISTS graph_edges (
  id text PRIMARY KEY,
  repo_id text NOT NULL,
  branch text NOT NULL DEFAULT 'main',
  source_id text NOT NULL,
  target_id text NOT NULL,
  edge_type text NOT NULL,
  file_path text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, branch, source_id, target_id, edge_type)
);

CREATE INDEX IF NOT EXISTS idx_graph_edges_source
  ON graph_edges (repo_id, branch, source_id, edge_type);

CREATE INDEX IF NOT EXISTS idx_graph_edges_target
  ON graph_edges (repo_id, branch, target_id, edge_type);

CREATE INDEX IF NOT EXISTS idx_graph_edges_file
  ON graph_edges (repo_id, branch, file_path);
`;

export interface GraphSchemaClient {
  query(sql: string): Promise<unknown>;
}

/** Idempotently create graph tables and indexes. */
export async function ensureGraphSchema(db: GraphSchemaClient): Promise<void> {
  await db.query(GRAPH_SCHEMA_SQL);
}
