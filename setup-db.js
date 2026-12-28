/**
 * Drizzle-kit migration configuration
 * Connects to the PostgreSQL database defined in env.ts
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
  try {
    await pool.connect();

    console.log("Database connected successfully");

    await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
    await pool.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");

    console.log("pgvector and pg_trgm extensions created");
  } catch (err) {
    console.error("Database connection failed:", err);
    process.exit(1);
  } finally {
    await pool.end();
  }
};

main();
