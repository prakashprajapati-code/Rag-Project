/**
 * PostgreSQL Retrieval Schema
 *
 * Defines the persistent `chunks` table and indexes required by M3:
 * - Code-aware full-text search via `tsvector_column` + GIN index
 * - Trigram indexes for partial file path / symbol matching
 * - Metadata columns for exact symbol, route, DB, config and doc lookups
 * - RBAC scoping through the `permissions` text array
 */

export const RETRIEVAL_SCHEMA_SQL = `
CREATE OR REPLACE FUNCTION code_tokenize_text(input text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(input, '') || ' ' || regexp_replace(
    regexp_replace(
      regexp_replace(coalesce(input, ''), '([a-z0-9])([A-Z])', '\\1 \\2', 'g'),
      '([A-Z]+)([A-Z][a-z])', '\\1 \\2', 'g'
    ),
    '[^a-zA-Z0-9]+', ' ', 'g'
  );
$$;

CREATE TABLE IF NOT EXISTS chunks (
  id text PRIMARY KEY,
  repo_id text NOT NULL,
  branch text NOT NULL DEFAULT 'main',
  file_path text NOT NULL,
  chunk_hash text NOT NULL,
  content text NOT NULL DEFAULT '',
  symbol_name text,
  symbol_type text,
  line_start integer,
  line_end integer,
  artifact_type text NOT NULL DEFAULT 'code',
  framework text,
  language text,
  api_route text,
  db_table text,
  db_column text,
  config_key text,
  permissions text[] NOT NULL DEFAULT '{}'::text[],
  token_count integer NOT NULL DEFAULT 0,
  embedding_model text,
  embedding_dimensions integer,
  embedding text,
  tsvector_column tsvector GENERATED ALWAYS AS (
    to_tsvector(
      'english',
      code_tokenize_text(
        coalesce(symbol_name, '') || ' ' ||
        coalesce(symbol_type, '') || ' ' ||
        coalesce(file_path, '') || ' ' ||
        coalesce(api_route, '') || ' ' ||
        coalesce(db_table, '') || ' ' ||
        coalesce(db_column, '') || ' ' ||
        coalesce(config_key, '') || ' ' ||
        coalesce(content, '')
      )
    )
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chunks_repo_branch
  ON chunks (repo_id, branch);

CREATE INDEX IF NOT EXISTS idx_chunks_tsvector
  ON chunks USING GIN (tsvector_column);

CREATE INDEX IF NOT EXISTS idx_chunks_file_path_trgm
  ON chunks USING GIN (file_path gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_chunks_symbol_name_trgm
  ON chunks USING GIN (symbol_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_chunks_metadata_lookup
  ON chunks (repo_id, branch, symbol_name);

CREATE INDEX IF NOT EXISTS idx_chunks_api_route_lookup
  ON chunks (repo_id, branch, api_route);

CREATE INDEX IF NOT EXISTS idx_chunks_db_lookup
  ON chunks (repo_id, branch, db_table, db_column);

CREATE INDEX IF NOT EXISTS idx_chunks_config_lookup
  ON chunks (repo_id, branch, config_key);

CREATE TABLE IF NOT EXISTS indexed_files (
  repo_id text NOT NULL,
  branch text NOT NULL DEFAULT 'main',
  file_path text NOT NULL,
  content_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, branch, file_path)
);
`;

export interface SchemaQueryClient {
  query(sql: string): Promise<unknown>;
}

/** Idempotently create the retrieval schema and indexes. */
export async function ensureRetrievalSchema(
  db: SchemaQueryClient,
): Promise<void> {
  await db.query(RETRIEVAL_SCHEMA_SQL);
}
