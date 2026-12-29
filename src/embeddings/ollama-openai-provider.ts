/**
 * Ollama / OpenAI-compatible Embedding Provider
 *
 * Works with Ollama, vLLM, LM Studio, and any OpenAI-compatible endpoint
 * that supports embeddings (e.g., nomic-embed-text, jina-embeddings-v2-base-code).
 */
import { EmbeddingProvider } from "./provider";

interface OpenAIEmbeddingResponse {
  data?: Array<{ embedding?: unknown }>;
}

interface OllamaEmbedResponse {
  embeddings?: unknown;
  embedding?: unknown;
}

export class OllamaOpenAIEmbeddingProvider implements EmbeddingProvider {
  private baseUrl: string;
  private model: string;
  private timeoutSeconds: number;
  private cachedDimensions: number | null = null;

  constructor(
    baseUrl: string = "http://localhost:11434",
    model: string = "nomic-embed-text",
    timeoutSeconds: number = 60,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.model = model;
    this.timeoutSeconds = timeoutSeconds;
  }

  get modelId(): string {
    return this.model;
  }

  get dimensions(): number {
    if (this.cachedDimensions !== null) return this.cachedDimensions;
    // Qwen3-Embedding-0.6B produces 1024-dimensional vectors.
    if (this.model.toLowerCase().includes("qwen3-embedding")) return 1024;
    // nomic-embed-text and jina-embeddings-v2-base-code produce 768.
    return 768;
  }

  get maxTokens(): number {
    // Most embedding models support up to 8192 or 32768 tokens
    // The exact limit depends on the specific model
    return 8192;
  }

  private get embeddingsUrl(): string {
    return this.baseUrl.endsWith("/v1")
      ? `${this.baseUrl}/embeddings`
      : `${this.baseUrl}/v1/embeddings`;
  }

  private async requestEmbeddings(texts: string[]): Promise<number[][]> {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      this.timeoutSeconds * 1000,
    );

    try {
      const response = await fetch(this.embeddingsUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          input: texts,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Embedding API error ${response.status}: ${errorText}`);
      }

      const data = (await response.json()) as
        OpenAIEmbeddingResponse | OllamaEmbedResponse;

      const vectors = this.extractVectors(data, texts.length);
      this.cachedDimensions = vectors[0].length;
      return vectors;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private extractVectors(
    data: OpenAIEmbeddingResponse | OllamaEmbedResponse,
    expectedCount: number,
  ): number[][] {
    let rawVectors: unknown[];

    if (Array.isArray((data as OpenAIEmbeddingResponse).data)) {
      rawVectors = (data as OpenAIEmbeddingResponse).data!.map(
        (item) => item?.embedding,
      );
    } else if (Array.isArray((data as OllamaEmbedResponse).embeddings)) {
      rawVectors = (data as OllamaEmbedResponse).embeddings as unknown[];
    } else if (Array.isArray((data as OllamaEmbedResponse).embedding)) {
      rawVectors = [(data as OllamaEmbedResponse).embedding];
    } else {
      throw new Error("Invalid embedding response format");
    }

    if (rawVectors.length !== expectedCount) {
      throw new Error("Invalid embedding response format");
    }

    return rawVectors.map((vector) => {
      if (
        !Array.isArray(vector) ||
        vector.length === 0 ||
        !vector.every((value) => typeof value === "number")
      ) {
        throw new Error("Invalid embedding response format");
      }
      return vector as number[];
    });
  }

  async embed(text: string): Promise<number[]> {
    const [vector] = await this.requestEmbeddings([text]);
    return vector;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    return this.requestEmbeddings(texts);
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
