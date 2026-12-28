/**
 * @huggingface/transformers (ONNX) Local Embedding Provider
 *
 * Zero-server local embedding using ONNX-runtime-web with @huggingface/transformers.
 * Supports models like:
 * - jina-embeddings-v2-base-code (768 dim)
 * - nomic-embed-text (768 dim)
 * - Qwen3-Embedding-0.6B (4096 dim)
 *
 * Note: Full ONNX implementation requires @huggingface/transformers and ONNX models.
 * This is a skeleton for the interface.
 */
import { EmbeddingProvider } from "./provider";

export class TransformersOnnxEmbeddingProvider implements EmbeddingProvider {
  private readonly dimensionsMap: Record<string, number> = {
    "jina-embeddings-v2-base-code": 768,
    "nomic-embed-text": 768,
    "Qwen3-Embedding-0.6B": 4096,
    "all-MiniLM-L6-v2": 384,
  };

  /** Provider model identifier - always returns default for skeleton implementation */
  static readonly MODEL_ID = "jina-embeddings-v2-base-code";

  get modelId(): string {
    return TransformersOnnxEmbeddingProvider.MODEL_ID;
  }

  get dimensions(): number {
    return this.dimensionsMap[this.modelId] || 768;
  }

  get maxTokens(): number {
    return 8192;
  }

  constructor(_modelId: string = "jina-embeddings-v2-base-code") {
    // Constructor parameter accepted for future use
  }

  async embed(_text: string): Promise<number[]> {
    // In a full implementation, this would use the ONNX runtime to run inference
    // on the embedding model. For now, throw a helpful error.
    throw new Error(
      "Transformers ONNX embedding not fully implemented. " +
        "Install @huggingface/transformers and load an ONNX model, or use OllamaOpenAIEmbeddingProvider.",
    );
  }

  async embedBatch(_texts: string[]): Promise<number[][]> {
    throw new Error("Transformers ONNX batch embedding not fully implemented.");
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
