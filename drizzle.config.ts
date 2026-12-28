import "dotenv/config";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      "postgresql://ai_rag_user:ai_rag_pass@localhost:5432/ai_rag",
  },
  strict: true,
  verbose: false,
});
