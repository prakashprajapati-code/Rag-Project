import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
