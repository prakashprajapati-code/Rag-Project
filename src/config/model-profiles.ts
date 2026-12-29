/**
 * Configurable LLM capability profiles.
 *
 * The default profile targets a local Qwen 3.5 4B model, while larger/cloud
 * models can be selected through configuration without touching retrieval or
 * agent code.
 */

export type TokenizerType = "cl100k_base" | "qwen" | "model-native";

export interface ModelCapabilityProfile {
  id: string;
  label: string;
  provider: "ollama" | "openai" | "anthropic" | "openai-compatible";
  model: string;
  /** Full model context window. */
  maxContextTokens: number;
  /** High-signal working cap for assembled RAG context. */
  recommendedRagContextTokens: number;
  /** Reserved maximum output tokens. */
  maxOutputTokens: number;
  tokenizerType: TokenizerType;
  supportsNativeTools: boolean;
  /** Reserve for system prompt, tool schemas and safety buffer. */
  systemPromptReserveTokens: number;
  toolSchemaReserveTokens: number;
  safetyBufferTokens: number;
}

export const QWEN_35_4B_PROFILE: ModelCapabilityProfile = {
  id: "qwen3.5-4b",
  label: "Qwen 3.5 4B (local default)",
  provider: "ollama",
  model: "qwen3.5:4b",
  maxContextTokens: 32768,
  recommendedRagContextTokens: 10000,
  maxOutputTokens: 4096,
  tokenizerType: "cl100k_base",
  supportsNativeTools: true,
  systemPromptReserveTokens: 1500,
  toolSchemaReserveTokens: 3000,
  safetyBufferTokens: 512,
};

export const QWEN_3_32B_PROFILE: ModelCapabilityProfile = {
  id: "qwen3-32b",
  label: "Qwen 3 32B (local larger)",
  provider: "ollama",
  model: "qwen3:32b",
  maxContextTokens: 65536,
  recommendedRagContextTokens: 24000,
  maxOutputTokens: 8192,
  tokenizerType: "qwen",
  supportsNativeTools: true,
  systemPromptReserveTokens: 2000,
  toolSchemaReserveTokens: 4000,
  safetyBufferTokens: 1024,
};

export const GPT_4O_PROFILE: ModelCapabilityProfile = {
  id: "gpt-4o",
  label: "GPT-4o (cloud)",
  provider: "openai",
  model: "gpt-4o",
  maxContextTokens: 128000,
  recommendedRagContextTokens: 32000,
  maxOutputTokens: 16384,
  tokenizerType: "cl100k_base",
  supportsNativeTools: true,
  systemPromptReserveTokens: 2500,
  toolSchemaReserveTokens: 5000,
  safetyBufferTokens: 2048,
};

export const CLAUDE_SONNET_PROFILE: ModelCapabilityProfile = {
  id: "claude-sonnet",
  label: "Claude Sonnet (cloud)",
  provider: "anthropic",
  model: "claude-3-7-sonnet-latest",
  maxContextTokens: 200000,
  recommendedRagContextTokens: 48000,
  maxOutputTokens: 16384,
  tokenizerType: "model-native",
  supportsNativeTools: true,
  systemPromptReserveTokens: 3000,
  toolSchemaReserveTokens: 6000,
  safetyBufferTokens: 4096,
};

export const MODEL_PROFILES: Record<string, ModelCapabilityProfile> = {
  [QWEN_35_4B_PROFILE.id]: QWEN_35_4B_PROFILE,
  [QWEN_3_32B_PROFILE.id]: QWEN_3_32B_PROFILE,
  [GPT_4O_PROFILE.id]: GPT_4O_PROFILE,
  [CLAUDE_SONNET_PROFILE.id]: CLAUDE_SONNET_PROFILE,
};

export const DEFAULT_MODEL_PROFILE_ID = QWEN_35_4B_PROFILE.id;

/**
 * Resolve a profile by explicit profile ID, model identifier, or provider
 * fallback. Unknown local models fall back to the Qwen 3.5 4B profile while
 * preserving the requested model name so indexing/retrieval remain unchanged.
 */
export function resolveModelProfile(
  modelOrProfileId?: string,
  provider?: ModelCapabilityProfile["provider"],
): ModelCapabilityProfile {
  const requested =
    modelOrProfileId ??
    process.env.LLM_MODEL_PROFILE ??
    DEFAULT_MODEL_PROFILE_ID;

  const direct = MODEL_PROFILES[requested];
  if (direct) return direct;

  const byModelName = Object.values(MODEL_PROFILES).find(
    (profile) => profile.model === requested,
  );
  if (byModelName) return byModelName;

  const base = provider
    ? Object.values(MODEL_PROFILES).find((p) => p.provider === provider)
    : undefined;

  return {
    ...(base ?? QWEN_35_4B_PROFILE),
    model: requested,
  };
}
