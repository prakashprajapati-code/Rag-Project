/**
 * Embedding Search Utilities
 *
 * Provides helper functions for searching and filtering embedded chunks.
 */
/** Compute cosine similarity between two vectors */
export function computeSimilarity(a: number[], b: number[]): number {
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

/** Sort chunks by similarity score (descending) */
export function sortBySimilarity(
  chunks: { chunk: any; similarity: number }[],
): { chunk: any; similarity: number }[] {
  return [...chunks].sort((a, b) => b.similarity - a.similarity);
}

/** Filter chunks by metadata */
export function filterByMetadata(
  chunks: any[],
  filters: {
    repoId?: string;
    branch?: string;
    artifactType?: string;
    framework?: string;
    language?: string;
  },
): any[] {
  return chunks.filter((chunk) => {
    if (filters.repoId && chunk.repoId !== filters.repoId) return false;
    if (filters.branch && chunk.branch !== filters.branch) return false;
    if (filters.artifactType && chunk.artifactType !== filters.artifactType)
      return false;
    if (filters.framework && chunk.framework !== filters.framework)
      return false;
    if (filters.language && chunk.language !== filters.language) return false;
    return true;
  });
}

/** Batch compute embeddings using a provider */
export async function batchEmbed(
  provider: any,
  texts: string[],
): Promise<number[][]> {
  // Use embedBatch if available, otherwise fall back to individual embed calls
  if ("embedBatch" in provider) {
    return (provider as any).embedBatch(texts);
  }

  // Fallback: embed individually
  const results: number[][] = [];
  for (const text of texts) {
    results.push(await provider.embed(text));
  }
  return results;
}

/** Get embedding dimensions from provider */
export function getEmbeddingDimensions(provider: any): number {
  return provider.dimensions;
}
