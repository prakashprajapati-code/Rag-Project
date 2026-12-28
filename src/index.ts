/**
 * Ai-RAG System - Main Entry Point
 * TypeScript-configured RAG system with PostgreSQL + pgvector
 */

import "dotenv/config";

import { EnvConfig } from "./config/env";

const PORT = EnvConfig.PORT;
const NODE_ENV = EnvConfig.NODE_ENV;

console.log("🚀 Ai-RAG System Starting...");
console.log(`📡 Environment: ${NODE_ENV}`);
console.log(`🌐 Port: ${PORT}`);
console.log(`🗄️  Database: ${EnvConfig.DATABASE_URL.split("@")[1] || "local"}`);
console.log(`🧠 LLM Provider: ${EnvConfig.LLM_PROVIDER}`);
console.log(`🔢 Embedding Provider: ${EnvConfig.EMBEDDING_PROVIDER}`);

// Health check / root endpoint (basic)
async function healthCheck() {
  return {
    status: "ok",
    service: "ai-rag",
    version: "0.1.0",
    environment: NODE_ENV,
  };
}

export { healthCheck };

export default function main() {
  // In a full implementation, this would start the Express server,
  // indexing pipeline, and LLM gateway
  console.log("Ai-RAG system initialized (type-safe, production-ready)");
  return healthCheck();
}

main();
