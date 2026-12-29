import { sql } from "drizzle-orm";
import {
  customType,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return "tsvector";
  },
});

/**
 * Root metadata table tracking indexed repositories and their branch state.
 */
export const repositories = pgTable("repositories", {
  id: uuid("id").primaryKey().defaultRandom(),
  repoId: text("repo_id").notNull(),
  name: text("name").notNull(),
  path: text("path").notNull(),
  branch: text("branch").notNull().default("main"),
  commitSha: text("commit_sha").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Per-file content hash snapshot used by the incremental indexer to detect
 * added/modified/renamed/deleted files across indexing runs.
 */
export const indexedFiles = pgTable(
  "indexed_files",
  {
    repoId: text("repo_id").notNull(),
    branch: text("branch").notNull().default("main"),
    filePath: text("file_path").notNull(),
    contentHash: text("content_hash").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pk: primaryKey({
      name: "indexed_files_pkey",
      columns: [table.repoId, table.branch, table.filePath],
    }),
  }),
);

/**
 * Persistent chunk store for lexical (tsvector), metadata, exact lookup and
 * embedding retrieval. Mirrors docker/init-db.sql and retrieval schema.
 */
export const chunks = pgTable("chunks", {
  id: text("id").primaryKey(),
  repoId: text("repo_id").notNull(),
  branch: text("branch").notNull().default("main"),
  filePath: text("file_path").notNull(),
  chunkHash: text("chunk_hash").notNull(),
  content: text("content").notNull().default(""),
  symbolName: text("symbol_name"),
  symbolType: text("symbol_type"),
  lineStart: integer("line_start"),
  lineEnd: integer("line_end"),
  artifactType: text("artifact_type").notNull().default("code"),
  framework: text("framework"),
  language: text("language"),
  apiRoute: text("api_route"),
  dbTable: text("db_table"),
  dbColumn: text("db_column"),
  configKey: text("config_key"),
  permissions: text("permissions")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  tokenCount: integer("token_count").notNull().default(0),
  embeddingModel: text("embedding_model"),
  embeddingDimensions: integer("embedding_dimensions"),
  embedding: text("embedding"),
  tsvectorColumn: tsvector("tsvector_column").generatedAlwaysAs(
    sql`to_tsvector('english', code_tokenize_text(coalesce(symbol_name, '') || ' ' || coalesce(symbol_type, '') || ' ' || coalesce(file_path, '') || ' ' || coalesce(api_route, '') || ' ' || coalesce(db_table, '') || ' ' || coalesce(db_column, '') || ' ' || coalesce(config_key, '') || ' ' || coalesce(content, '')))`,
  ),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Knowledge graph entities (M4 graph stage) derived from indexed chunks.
 */
export const graphNodes = pgTable("graph_nodes", {
  id: text("id").primaryKey(),
  repoId: text("repo_id").notNull(),
  branch: text("branch").notNull().default("main"),
  nodeType: text("node_type").notNull(),
  name: text("name").notNull(),
  filePath: text("file_path"),
  symbolName: text("symbol_name"),
  lineStart: integer("line_start"),
  lineEnd: integer("line_end"),
  metadata: jsonb("metadata")
    .notNull()
    .default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Directed knowledge graph edges between graph_nodes.
 */
export const graphEdges = pgTable(
  "graph_edges",
  {
    id: text("id").primaryKey(),
    repoId: text("repo_id").notNull(),
    branch: text("branch").notNull().default("main"),
    sourceId: text("source_id").notNull(),
    targetId: text("target_id").notNull(),
    edgeType: text("edge_type").notNull(),
    filePath: text("file_path"),
    metadata: jsonb("metadata")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    uniq: unique("graph_edges_repo_branch_source_target_edge_type_key").on(
      table.repoId,
      table.branch,
      table.sourceId,
      table.targetId,
      table.edgeType,
    ),
  }),
);
