/**
 * Context Intelligence Model Capability Profiles
 *
 * Re-exports model capability profiles from the configuration module.
 * Used by the token budgeter and context assembler to enforce strict token limits.
 */

export * from "../config/model-profiles";

/** Default Qwen 3.5 4B profile tuned for local Ollama / vLLM / llama.cpp */
export const DEFAULT_MODEL_PROFILE_ID = "qwen3.5-4b";
