CREATE TABLE "graph_edges" (
	"id" text PRIMARY KEY NOT NULL,
	"repo_id" text NOT NULL,
	"branch" text DEFAULT 'main' NOT NULL,
	"source_id" text NOT NULL,
	"target_id" text NOT NULL,
	"edge_type" text NOT NULL,
	"file_path" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "graph_edges_repo_branch_source_target_edge_type_key" UNIQUE("repo_id","branch","source_id","target_id","edge_type")
);
--> statement-breakpoint
CREATE TABLE "graph_nodes" (
	"id" text PRIMARY KEY NOT NULL,
	"repo_id" text NOT NULL,
	"branch" text DEFAULT 'main' NOT NULL,
	"node_type" text NOT NULL,
	"name" text NOT NULL,
	"file_path" text,
	"symbol_name" text,
	"line_start" integer,
	"line_end" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_graph_nodes_repo_type
  ON graph_nodes (repo_id, branch, node_type, name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_graph_nodes_file
  ON graph_nodes (repo_id, branch, file_path);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_graph_edges_source
  ON graph_edges (repo_id, branch, source_id, edge_type);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_graph_edges_target
  ON graph_edges (repo_id, branch, target_id, edge_type);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_graph_edges_file
  ON graph_edges (repo_id, branch, file_path);
