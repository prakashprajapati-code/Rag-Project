CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION code_tokenize_text(input text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(input, '') || ' ' || regexp_replace(
    regexp_replace(
      regexp_replace(coalesce(input, ''), '([a-z0-9])([A-Z])', '\1 \2', 'g'),
      '([A-Z]+)([A-Z][a-z])', '\1 \2', 'g'
    ),
    '[^a-zA-Z0-9]+', ' ', 'g'
  );
$$;
--> statement-breakpoint
CREATE TABLE "chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"repo_id" text NOT NULL,
	"branch" text DEFAULT 'main' NOT NULL,
	"file_path" text NOT NULL,
	"chunk_hash" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"symbol_name" text,
	"symbol_type" text,
	"line_start" integer,
	"line_end" integer,
	"artifact_type" text DEFAULT 'code' NOT NULL,
	"framework" text,
	"language" text,
	"api_route" text,
	"db_table" text,
	"db_column" text,
	"config_key" text,
	"permissions" text[] DEFAULT '{}'::text[] NOT NULL,
	"token_count" integer DEFAULT 0 NOT NULL,
	"embedding_model" text,
	"embedding_dimensions" integer,
	"embedding" text,
	"tsvector_column" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', code_tokenize_text(coalesce(symbol_name, '') || ' ' || coalesce(symbol_type, '') || ' ' || coalesce(file_path, '') || ' ' || coalesce(api_route, '') || ' ' || coalesce(db_table, '') || ' ' || coalesce(db_column, '') || ' ' || coalesce(config_key, '') || ' ' || coalesce(content, '')))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_repo_branch ON chunks (repo_id, branch);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_tsvector ON chunks USING GIN (tsvector_column);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_file_path_trgm ON chunks USING GIN (file_path gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_symbol_name_trgm ON chunks USING GIN (symbol_name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_metadata_lookup ON chunks (repo_id, branch, symbol_name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_api_route_lookup ON chunks (repo_id, branch, api_route);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_db_lookup ON chunks (repo_id, branch, db_table, db_column);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_chunks_config_lookup ON chunks (repo_id, branch, config_key);
--> statement-breakpoint
CREATE TABLE "indexed_files" (
	"repo_id" text NOT NULL,
	"branch" text DEFAULT 'main' NOT NULL,
	"file_path" text NOT NULL,
	"content_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "indexed_files_pkey" PRIMARY KEY("repo_id","branch","file_path")
);
--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo_id" text NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"branch" text DEFAULT 'main' NOT NULL,
	"commit_sha" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
