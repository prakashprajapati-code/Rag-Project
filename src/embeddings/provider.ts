/**
 * Embedding Provider Interface
 *
 * Defines the contract for embedding models used in the RAG system.
 * Implementations can be local (Ollama, HuggingFace/ONNX) or cloud (OpenAI).
 */
export interface EmbeddingProvider {
  /** Returns the model ID (e.g., "nomic-embed-text", "jina-embeddings-v2-base-code") */
  get modelId(): string;

  /** Returns the number of dimensions for the embedding vectors */
  get dimensions(): number;

  /** Returns the maximum token count the model supports */
  get maxTokens(): number;

  /** Generate embeddings for a single piece of text */
  embed(text: string): Promise<number[]>;

  /** Generate embeddings for a batch of texts (more efficient than individual calls) */
  embedBatch(texts: string[]): Promise<number[][]>;

  /** Get cosine similarity between two embedding vectors */
  similarity(a: number[], b: number[]): number;
}
