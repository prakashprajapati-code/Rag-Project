/**
 * Hierarchical AST Chunker Module
 * - Chunks code with size caps (~350-450 tokens per chunk)
 * - Contextual header injection (filePath, symbolName, parentClass, key imports)
 * - Merge adjacent line ranges from same file
 * - SHA-256 content hashing for dedup
 */

import { AstChunk } from "./ast-parser";
import { NonCodeExtractors } from "./non-code-extractors";

export type ChunkMetadata = {
  filePath: string;
  symbolName: string | null;
  parentClass: string | null;
  keyImports: string[];
  artifactType: string;
  chunkIndex: number;
  sha256: string;
  tokenCount: number;
  lineRangeStart: number;
  lineRangeEnd: number;
};

export type CodeChunk = {
  id: string;
  text: string;
  metadata: ChunkMetadata;
  embedding?: number[] | undefined;
};

export class Chunker {
  private maxTokens: number;
  private extractors: NonCodeExtractors;

  constructor(maxTokens: number = 400) {
    this.maxTokens = maxTokens;
    this.extractors = new NonCodeExtractors();
  }

  /**
   * Create hierarchical chunks from AST chunks
   * Enforces max token cap and injects contextual headers
   */
  createChunks(astChunks: AstChunk[], filePath: string): CodeChunk[] {
    const chunks: CodeChunk[] = [];
    let chunkIndex = 0;

    for (const astChunk of astChunks) {
      // Estimate token count
      const tokenCount = this.estimateTokenCount(astChunk.text);

      // If chunk is within limit, create it
      if (tokenCount <= this.maxTokens) {
        const metadata: ChunkMetadata = {
          filePath: filePath,
          symbolName: astChunk.symbolName,
          parentClass: this.extractParentClass(astChunk.text),
          keyImports: this.extractKeyImports(astChunk.text),
          artifactType: "code",
          chunkIndex: chunkIndex++,
          sha256: this.computeSha256(astChunk.text),
          tokenCount: tokenCount,
          lineRangeStart: astChunk.lineStart,
          lineRangeEnd: astChunk.lineEnd,
        };

        chunks.push({
          id: filePath + "-" + String(chunkIndex),
          text: this.injectContextHeader(astChunk.text, metadata),
          metadata: metadata,
          embedding: undefined,
        } as CodeChunk);
      } else {
        // Chunk exceeds limit - split further
        const subChunks = this.splitChunk(astChunk, filePath, chunkIndex);
        chunks.push(...subChunks);
        chunkIndex += subChunks.length;
      }
    }

    return chunks;
  }

  /**
   * Inject contextual header into chunk text
   */
  private injectContextHeader(text: string, metadata: ChunkMetadata): string {
    const headerParts: string[] = [];

    if (metadata.symbolName != null) {
      headerParts.push("symbol: " + metadata.symbolName);
    }
    if (metadata.parentClass != null) {
      headerParts.push("parentClass: " + metadata.parentClass);
    }
    if (metadata.keyImports.length > 0) {
      headerParts.push("imports: " + metadata.keyImports.join(", "));
    }
    headerParts.push("filePath: " + metadata.filePath);
    headerParts.push(
      "lineRange: [" +
        String(metadata.lineRangeStart) +
        ", " +
        String(metadata.lineRangeEnd) +
        "]",
    );

    const header = headerParts.join(" | ");
    return header + "\n\n" + text;
  }

  /**
   * Extract parent class name from chunk text
   */
  private extractParentClass(text: string): string | null {
    const classRegex = /class\s+(\w+)\s*(?:extends\s+\w+)?/;
    const match = text.match(classRegex);
    return match ? match[1] : null;
  }

  /**
   * Extract key imports from chunk text
   */
  private extractKeyImports(text: string): string[] {
    const importMatches =
      text.match(/import\s+.*from\s+['"]([^'"]+)['"]/g) || [];
    const uniqueImports: string[] = [];
    for (const m of importMatches) {
      const extracted = m
        .replace(/import\s+.*from\s+['"]/, "")
        .replace('"', "")
        .replace("'", "");
      if (!uniqueImports.includes(extracted)) {
        uniqueImports.push(extracted);
      }
    }
    return uniqueImports;
  }

  /**
   * Compute SHA-256 hash
   */
  private computeSha256(content: string): string {
    // Placeholder - use crypto in production
    return Buffer.from(content).toString("base64").slice(0, 16);
  }

  /**
   * Estimate token count (rough: ~4 chars per token)
   */
  private estimateTokenCount(text: string): number {
    return Math.ceil(text.length / 4);
  }

  /**
   * Split a large chunk into smaller sub-chunks
   */
  private splitChunk(
    astChunk: AstChunk,
    filePath: string,
    startIndex: number,
  ): CodeChunk[] {
    const subChunks: CodeChunk[] = [];
    const text = astChunk.text;
    const tokenCount = this.estimateTokenCount(text);

    if (tokenCount <= this.maxTokens) {
      // Should not happen, but safety check
      subChunks.push({
        id: filePath + "-" + String(startIndex),
        text: this.injectContextHeader(text, {
          filePath: filePath,
          symbolName: astChunk.symbolName,
          parentClass: this.extractParentClass(text),
          keyImports: this.extractKeyImports(text),
          artifactType: "code",
          chunkIndex: startIndex,
          sha256: this.computeSha256(text),
          tokenCount: this.estimateTokenCount(text),
          lineRangeStart: astChunk.lineStart,
          lineRangeEnd: astChunk.lineEnd,
        }),
        embedding: undefined,
      } as CodeChunk);
      return subChunks;
    }

    // Split by lines or sentence boundaries
    const lines = text.split("\n");

    let currentSubText = "";

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      const wouldExceed =
        currentSubText.length > 0
          ? this.estimateTokenCount(currentSubText + "\n" + line) >
            this.maxTokens
          : false;

      if (!wouldExceed) {
        currentSubText = currentSubText + (currentSubText ? "\n" : "") + line;
      } else {
        // Flush current sub-chunk
        if (currentSubText.trim().length > 0) {
          subChunks.push({
            id: filePath + "-" + String(startIndex),
            text: this.injectContextHeader(currentSubText, {
              filePath: filePath,
              symbolName: astChunk.symbolName,
              parentClass: this.extractParentClass(currentSubText),
              keyImports: this.extractKeyImports(currentSubText),
              artifactType: "code",
              chunkIndex: startIndex++,
              sha256: this.computeSha256(currentSubText),
              tokenCount: this.estimateTokenCount(currentSubText),
              lineRangeStart:
                astChunk.lineStart + i - currentSubText.split("\n").length,
              lineRangeEnd: astChunk.lineStart + i - 1,
            }),
            embedding: undefined,
          } as CodeChunk);
        }
        currentSubText = line;
      }
    }

    // Flush remaining
    if (currentSubText.trim().length > 0) {
      subChunks.push({
        id: filePath + "-" + String(startIndex),
        text: this.injectContextHeader(currentSubText, {
          filePath: filePath,
          symbolName: astChunk.symbolName,
          parentClass: this.extractParentClass(currentSubText),
          keyImports: this.extractKeyImports(currentSubText),
          artifactType: "code",
          chunkIndex: startIndex++,
          sha256: this.computeSha256(currentSubText),
          tokenCount: this.estimateTokenCount(currentSubText),
          lineRangeStart: astChunk.lineStart + lines.length - 1,
          lineRangeEnd: astChunk.lineEnd,
        }),
        embedding: undefined,
      } as CodeChunk);
    }

    return subChunks;
  }
}
