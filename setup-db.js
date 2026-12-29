/**
 * Ensures the database has the required PostgreSQL extensions (vector, pg_trgm)
 * and that the schema is in place. Uses the connection string from env.ts
 * or falls back to the DATABASE_URL environment variable.
 */

const dotenv = require("dotenv");
dotenv.config();

const { Pool } = require("pg");

const config = {
  DATABASE_URL:
    process.env.DATABASE_URL ||
    "postgresql://ai_rag_user:ai_rag_pass@localhost:5432/ai_rag",
  LLM_PROVIDER: process.env.LLM_PROVIDER || "ollama",
  OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL || "http://localhost:11434",
  OLLAMA_MODEL: process.env.OLLAMA_MODEL || "qwen3:0.6b",
  OLLAMA_TIMEOUT_SECONDS: process.env.OLLAMA_TIMEOUT_SECONDS
    ? Number(process.env.OLLAMA_TIMEOUT_SECONDS)
    : 60,
  EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER || "ollama",
  OLLAMA_EMBED_MODEL: process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text",
  HUGGINGFACE_API_TOKEN: process.env.HUGGINGFACE_API_TOKEN,
  PORT: process.env.PORT ? Number(process.env.PORT) : 4000,
  NODE_ENV: process.env.NODE_ENV || "development",
};

const pool = new Pool({
  connectionString: config.DATABASE_URL,
});

const main = async () => {
  let client;

  try {
    client = await pool.connect();
    console.log("Database connected successfully");

    // Check which extensions are available before attempting to create them
    const available = await client.query(
      "SELECT name FROM pg_available_extensions WHERE name IN ('vector', 'pg_trgm')",
    );
    const availableNames = new Set(available.rows.map((r) => r.name));

    // Create vector extension if available, otherwise inform the user
    if (availableNames.has("vector")) {
      await client.query("CREATE EXTENSION IF NOT EXISTS vector");
      console.log("pgvector extension created");
    } else {
      console.warn(
        "pgvector extension is not available on this PostgreSQL instance. " +
          "Install postgresql-16-pgvector on the DB host or use the pgvector/pgvector:pg16 Docker image.",
      );
    }

    // Create pg_trgm extension if available
    if (availableNames.has("pg_trgm")) {
      await client.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
      console.log("pg_trgm extension created");
    } else {
      console.warn(
        "pg_trgm extension is not available on this PostgreSQL instance.",
      );
    }

    // Create the persistent retrieval schema and indexes (M3)
    await client.query(`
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

        CREATE TABLE IF NOT EXISTS repositories (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        repo_id text NOT NULL,
        name text NOT NULL,
        path text NOT NULL,
        branch text DEFAULT 'main' NOT NULL,
        commit_sha text DEFAULT '' NOT NULL,
        created_at timestamp with time zone DEFAULT now() NOT NULL,
        updated_at timestamp with time zone DEFAULT now() NOT NULL
        );

      CREATE TABLE IF NOT EXISTS indexed_files (
        repo_id text NOT NULL,
        branch text NOT NULL DEFAULT 'main',
        file_path text NOT NULL,
        content_hash text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (repo_id, branch, file_path)
      );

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
    `);
    console.log("Retrieval schema created");
  } catch (err) {
    console.error("Database operation failed:", err);
    process.exit(1);
  } finally {
    // Always release the client back to the pool
    client.release();
    await pool.end();
  }
};

main();
