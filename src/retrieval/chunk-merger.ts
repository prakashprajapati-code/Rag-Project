/**
 * Duplicate & Overlapping Chunk Merger
 *
 * Merges adjacent line ranges from the same file to reduce redundancy
 * and improve context coherence in RAG output.
 *
 * Strategy:
 * - Group chunks by file_path
 * - Sort by line range start
 * - Merge overlapping or adjacent line ranges
 * - Keep the highest-scoring chunk's score/metadata when merging
 * - Combine symbol names and retrieval provenance when chunks differ
 */

export interface ChunkMetadata {
  id: string;
  file_path: string;
  line_range: [number, number]; // [startLine, endLine] (1-based, inclusive)
  symbol_name: string;
  score: number;
  content?: string;
  /** Additional provenance data */
  source?:
    | "vector"
    | "lexical"
    | "exact"
    | "fuzzy"
    | "graph"
    | "file_path"
    | "api_route"
    | "db_table"
    | "config_key"
    | "doc";
  /** All retrieval channels that contributed to this chunk */
  sources?: string[];
  /** Retrieval provenance string */
  retrievalSource?: string;
}

function mergeSources(current: ChunkMetadata, next: ChunkMetadata): string[] {
  const merged = new Set<string>();
  for (const source of current.sources ?? []) merged.add(source);
  if (current.source) merged.add(current.source);
  for (const source of next.sources ?? []) merged.add(source);
  if (next.source) merged.add(next.source);
  if (merged.size === 0) {
    for (const part of (current.retrievalSource ?? "").split(",")) {
      if (part.trim()) merged.add(part.trim());
    }
    for (const part of (next.retrievalSource ?? "").split(",")) {
      if (part.trim()) merged.add(part.trim());
    }
  }
  return Array.from(merged);
}

function mergeContent(
  currentContent: string | undefined,
  nextContent: string | undefined,
): string | undefined {
  if (!currentContent) return nextContent;
  if (!nextContent) return currentContent;
  if (currentContent.includes(nextContent)) return currentContent;
  if (nextContent.includes(currentContent)) return nextContent;
  return `${currentContent}\n${nextContent}`;
}

/**
 * Merge overlapping/adjacent chunks from the same file.
 * Chunks without a valid positive line range are kept independent.
 */
export function mergeOverlappingChunks(
  chunks: ChunkMetadata[],
): ChunkMetadata[] {
  if (chunks.length <= 1) {
    return chunks;
  }

  const byFile = new Map<string, ChunkMetadata[]>();
  for (const chunk of chunks) {
    if (!byFile.has(chunk.file_path)) {
      byFile.set(chunk.file_path, []);
    }
    byFile.get(chunk.file_path)!.push(chunk);
  }

  const mergedChunks: ChunkMetadata[] = [];

  for (const [, fileChunks] of byFile) {
    const sorted = [...fileChunks].sort(
      (a, b) => a.line_range[0] - b.line_range[0],
    );

    const merged: ChunkMetadata[] = [];
    let current: ChunkMetadata = {
      ...sorted[0],
      line_range: [...sorted[0].line_range] as [number, number],
    };

    for (let i = 1; i < sorted.length; i++) {
      const next = sorted[i];
      const hasValidRanges =
        current.line_range[0] > 0 &&
        next.line_range[0] > 0 &&
        next.line_range[0] <= current.line_range[1] + 1;

      if (hasValidRanges) {
        current.line_range[1] = Math.max(
          current.line_range[1],
          next.line_range[1],
        );

        if (next.score > current.score) {
          current.score = next.score;
          if (next.id) current.id = next.id;
        }

        if (next.symbol_name && current.symbol_name) {
          if (!current.symbol_name.includes(next.symbol_name)) {
            current.symbol_name =
              `${current.symbol_name}, ${next.symbol_name}`.trim();
          }
        } else if (next.symbol_name) {
          current.symbol_name = next.symbol_name;
        }

        const sources = mergeSources(current, next);
        current.sources = sources;
        current.retrievalSource = sources.join(",");
        current.content = mergeContent(current.content, next.content);
      } else {
        merged.push(current);
        current = {
          ...next,
          line_range: [...next.line_range] as [number, number],
        };
      }
    }

    merged.push(current);
    mergedChunks.push(...merged);
  }

  return mergedChunks;
}

/**
 * Remove duplicate chunks (exact same file_path and line_range).
 */
export function removeDuplicates(chunks: ChunkMetadata[]): ChunkMetadata[] {
  const seen = new Set<string>();
  const result: ChunkMetadata[] = [];

  for (const chunk of chunks) {
    const key = `${chunk.file_path}|${chunk.line_range[0]}|${chunk.line_range[1]}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(chunk);
    }
  }

  return result;
}

/**
 * Merge chunks and then remove duplicates.
 */
export function mergeAndDeduplicate(chunks: ChunkMetadata[]): ChunkMetadata[] {
  const merged = mergeOverlappingChunks(chunks);
  return removeDuplicates(merged);
}

/**
 * Format chunk for context assembly with clear file path and line range.
 */
export function formatChunkForContext(chunk: ChunkMetadata): string {
  const [start, end] = chunk.line_range;
  return `${chunk.file_path}:${start}-${end} [${chunk.symbol_name}] (score: ${chunk.score.toFixed(3)})`;
}

/**
 * Format multiple chunks for context assembly.
 */
export function formatChunksForContext(chunks: ChunkMetadata[]): string {
  return chunks
    .map(formatChunkForContext)
    .filter((s, i, arr) => arr.indexOf(s) === i)
    .join("\n");
}
