/**
 * Ollama / OpenAI-compatible Embedding Provider
 *
 * Works with Ollama, vLLM, LM Studio, and any OpenAI-compatible endpoint
 * that supports embeddings (e.g., nomic-embed-text, jina-embeddings-v2-base-code).
 */
import { EmbeddingProvider } from "./provider";

export class OllamaOpenAIEmbeddingProvider implements EmbeddingProvider {
  private baseUrl: string;
  private model: string;
  private timeoutSeconds: number;

  constructor(
    baseUrl: string = "http://localhost:11434",
    model: string = "nomic-embed-text",
    timeoutSeconds: number = 60,
  ) {
    this.baseUrl = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
    this.model = model;
    this.timeoutSeconds = timeoutSeconds;
  }

  get modelId(): string {
    return this.model;
  }

  get dimensions(): number {
    // nomic-embed-text produces 768-dimensional vectors
    // jina-embeddings-v2-base-code produces 768-dimensional vectors
    // Qwen3-Embedding-0.6B produces 4096-dimensional vectors
    // This is model-dependent; in a full implementation, this would be
    // fetched from the model config or an /api/tags endpoint
    return 768;
  }

  get maxTokens(): number {
    // Most embedding models support up to 8192 or 32768 tokens
    // The exact limit depends on the specific model
    return 8192;
  }

  private async fetchEmbedding(text: string): Promise<number[]> {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      this.timeoutSeconds * 1000,
    );

    try {
      const response = await fetch(`${this.baseUrl}/api/embeddings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          prompt: text,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Embedding API error ${response.status}: ${errorText}`);
      }

      const data = (await response.json()) as {
        data: { embedding: number[] };
        model: string;
      };

      if (!data.data || !Array.isArray(data.data.embedding)) {
        throw new Error("Invalid embedding response format");
      }

      return data.data.embedding;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async embed(text: string): Promise<number[]> {
    return this.fetchEmbedding(text);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    // Process batch requests - for Ollama, we can send multiple prompts
    // or iterate. Here we iterate for simplicity, but a production implementation
    // might parallelize or use a batch endpoint.
    const results: number[][] = [];
    for (const text of texts) {
      results.push(await this.fetchEmbedding(text));
    }
    return results;
  }

  similarity(a: number[], b: number[]): number {
    if (a.length !== b.length) {
      throw new Error("Vectors must have the same dimensions");
    }

    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] ** 2;
      normB += b[i] ** 2;
    }

    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }
}
