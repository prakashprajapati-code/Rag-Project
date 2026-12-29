/**
 * Config module for Ai-RAG system
 * Uses Zod for type-safe, validated configuration
 */

import { z } from "zod";

// --- Environment Variables ---

const envSchema = z.object({
  // Database configuration
  DATABASE_URL: z.string().url(),

  // LLM Gateway configuration
  LLM_PROVIDER: z.enum(["ollama", "openai", "anthropic"]).default("ollama"),
  OLLAMA_BASE_URL: z.string().url().default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().default("qwen3.5:4b"),
  LLM_MODEL_PROFILE: z.string().default("qwen3.5-4b"),
  OLLAMA_TIMEOUT_SECONDS: z.coerce.number().default(60),
  PROJECTS_CONFIG_PATH: z.string().optional(),

  // Embedding provider configuration
  EMBEDDING_PROVIDER: z
    .enum(["ollama", "huggingface", "openai"])
    .default("ollama"),
  OLLAMA_EMBED_MODEL: z.string().default("nomic-embed-text"),
  HUGGINGFACE_API_TOKEN: z.string().optional(),

  // Application configuration
  PORT: z.coerce
    .number()
    .default(4000)
    .refine((val) => val >= 1 && val <= 65535, {
      message: "Port must be between 1 and 65535",
    }),
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
});

// Parse and validate environment
export const EnvConfig = envSchema.parse(process.env);

// --- Typed Config Export ---

export type EnvConfig = z.infer<typeof envSchema>;

export const DATABASE_URL: string = EnvConfig.DATABASE_URL;
export const LLM_PROVIDER: string = EnvConfig.LLM_PROVIDER;
export const OLLAMA_BASE_URL: string = EnvConfig.OLLAMA_BASE_URL;
export const OLLAMA_MODEL: string = EnvConfig.OLLAMA_MODEL;
export const LLM_MODEL_PROFILE: string = EnvConfig.LLM_MODEL_PROFILE;
export const OLLAMA_TIMEOUT_SECONDS: number = EnvConfig.OLLAMA_TIMEOUT_SECONDS;
export const PROJECTS_CONFIG_PATH: string | undefined =
  EnvConfig.PROJECTS_CONFIG_PATH;
export const EMBEDDING_PROVIDER: string = EnvConfig.EMBEDDING_PROVIDER;
export const OLLAMA_EMBED_MODEL: string = EnvConfig.OLLAMA_EMBED_MODEL;
export const HUGGINGFACE_API_TOKEN: string | undefined =
  EnvConfig.HUGGINGFACE_API_TOKEN;
export const PORT: number = EnvConfig.PORT;
export const NODE_ENV: string = EnvConfig.NODE_ENV;
