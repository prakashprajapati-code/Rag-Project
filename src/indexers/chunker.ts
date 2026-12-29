/**
 * Hierarchical AST Chunker Module
 * - Chunks code with strict token caps (~350-450 tokens per chunk by default)
 *   using the shared js-tiktoken counter, including injected context headers.
 * - Contextual header injection (filePath, symbolName, parentClass, key imports)
 * - Accurate line ranges for split sub-chunks
 * - SHA-256 content hashing for incremental dedup
 */

import { createHash } from "node:crypto";
import { AstChunk } from "./ast-parser";
import { countTokens, sliceToTokenBudget } from "./token-counter";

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
  symbolType?: string | null;
};

export type CodeChunk = {
  id: string;
  text: string;
  metadata: ChunkMetadata;
  embedding?: number[] | undefined;
};

export interface ChunkerOptions {
  keyImports?: string[];
  artifactType?: string;
}

export interface ArtifactChunkOptions {
  artifactType: string;
  symbolName?: string | null;
  symbolType?: string | null;
  parentClass?: string | null;
  lineStart?: number;
  lineEnd?: number;
  keyImports?: string[];
}

type MetadataBase = Omit<
  ChunkMetadata,
  "chunkIndex" | "sha256" | "tokenCount" | "lineRangeStart" | "lineRangeEnd"
>;

const MAX_HEADER_IMPORTS = 8;

function uniqueStrings(values: string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function extractImportSpecifiers(text: string): string[] {
  const specs: string[] = [];
  const patterns = [
    /import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/g,
    /export\s+[\s\S]*?from\s+['"]([^'"]+)['"]/g,
    /import\s+['"]([^'"]+)['"]/g,
    /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return uniqueStrings(specs);
}

export class Chunker {
  private maxTokens: number;

  constructor(maxTokens: number = 400) {
    if (!Number.isFinite(maxTokens) || maxTokens < 32) {
      throw new Error("Chunker maxTokens must be a finite number >= 32");
    }
    this.maxTokens = Math.floor(maxTokens);
  }

  /**
   * Create hierarchical chunks from AST chunks. Every returned chunk (including
   * its injected header) is guaranteed to be <= maxTokens.
   */
  createChunks(
    astChunks: AstChunk[],
    filePath: string,
    options: ChunkerOptions = {},
  ): CodeChunk[] {
    const chunks: CodeChunk[] = [];
    const artifactType = options.artifactType ?? "code";

    const derivedImports = uniqueStrings(
      astChunks.flatMap((chunk) =>
        chunk.nodeType === "import" ? extractImportSpecifiers(chunk.text) : [],
      ),
    );
    const keyImports = uniqueStrings([
      ...derivedImports,
      ...(options.keyImports ?? []),
    ]).slice(0, MAX_HEADER_IMPORTS);

    let nextIndex = 0;
    const allocateIndex = (): number => nextIndex++;

    for (const astChunk of astChunks) {
      const parentClass =
        astChunk.parentClass ??
        (astChunk.nodeType === "method" ? astChunk.parentSymbol : null) ??
        (astChunk.parentSymbol && astChunk.parentSymbol !== astChunk.symbolName
          ? astChunk.parentSymbol
          : null);

      const base: MetadataBase = {
        filePath,
        symbolName: astChunk.symbolName ?? null,
        parentClass: parentClass ?? null,
        keyImports,
        artifactType,
        symbolType: astChunk.nodeType,
      };

      const built = this.buildChunksForText(
        astChunk.text,
        astChunk.lineStart,
        base,
        allocateIndex,
      );
      chunks.push(...built);
    }

    return chunks;
  }

  /**
   * Chunk non-code artifacts (configs, schemas, docs) with the same header
   * injection and strict token cap.
   */
  createArtifactChunks(
    text: string,
    filePath: string,
    options: ArtifactChunkOptions,
  ): CodeChunk[] {
    const lineStart = options.lineStart ?? 1;
    const keyImports = uniqueStrings(options.keyImports ?? []).slice(
      0,
      MAX_HEADER_IMPORTS,
    );
    const base: MetadataBase = {
      filePath,
      symbolName: options.symbolName ?? null,
      parentClass: options.parentClass ?? null,
      keyImports,
      artifactType: options.artifactType,
      symbolType: options.symbolType ?? options.artifactType,
    };
    let nextIndex = 0;
    return this.buildChunksForText(text, lineStart, base, () => nextIndex++, {
      lineEnd: options.lineEnd,
    });
  }

  private buildHeader(metadata: {
    filePath: string;
    symbolName: string | null;
    parentClass: string | null;
    keyImports: string[];
    lineRangeStart: number;
    lineRangeEnd: number;
  }): string {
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
      `lineRange: [${metadata.lineRangeStart}, ${metadata.lineRangeEnd}]`,
    );
    return headerParts.join(" | ");
  }

  private makeChunk(
    body: string,
    base: MetadataBase,
    lineRangeStart: number,
    lineRangeEnd: number,
    allocateIndex: () => number,
  ): CodeChunk {
    const header = this.buildHeader({
      ...base,
      lineRangeStart,
      lineRangeEnd,
    });
    const text = header + "\n\n" + body;
    const index = allocateIndex();
    const metadata: ChunkMetadata = {
      ...base,
      chunkIndex: index,
      sha256: this.computeSha256(text),
      tokenCount: countTokens(text),
      lineRangeStart,
      lineRangeEnd,
    };
    return {
      id: `${base.filePath}-${index}`,
      text,
      metadata,
      embedding: undefined,
    };
  }

  private buildChunksForText(
    text: string,
    lineStartBase: number,
    base: MetadataBase,
    allocateIndex: () => number,
    lineRangeOverride?: { lineEnd?: number },
  ): CodeChunk[] {
    const chunks: CodeChunk[] = [];
    if (!text || text.trim().length === 0) return chunks;

    const lines = text.split("\n");
    const initialEnd =
      lineRangeOverride?.lineEnd ?? lineStartBase + lines.length - 1;

    const wholeHeader = this.buildHeader({
      ...base,
      lineRangeStart: lineStartBase,
      lineRangeEnd: initialEnd,
    });
    if (countTokens(wholeHeader + "\n\n" + text) <= this.maxTokens) {
      chunks.push(
        this.makeChunk(text, base, lineStartBase, initialEnd, allocateIndex),
      );
      return chunks;
    }

    // Whole text exceeded the limit: split greedily by lines while
    // accounting for the header and exact token counts.
    let currentLines: string[] = [];
    let currentStartLine = lineStartBase;

    const fits = (
      candidateBody: string,
      startLine: number,
      endLine: number,
    ): boolean => {
      const header = this.buildHeader({
        ...base,
        lineRangeStart: startLine,
        lineRangeEnd: endLine,
      });
      return countTokens(header + "\n\n" + candidateBody) <= this.maxTokens;
    };

    const flushCurrent = (endLine: number): void => {
      if (currentLines.length === 0) return;
      const body = currentLines.join("\n");
      if (!body.trim()) {
        currentLines = [];
        return;
      }
      chunks.push(
        this.makeChunk(body, base, currentStartLine, endLine, allocateIndex),
      );
      currentLines = [];
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = lineStartBase + i;
      const candidateLines = [...currentLines, line];
      const candidateBody = candidateLines.join("\n");
      const candidateStart =
        currentLines.length > 0 ? currentStartLine : lineNo;

      if (fits(candidateBody, candidateStart, lineNo)) {
        currentLines = candidateLines;
        currentStartLine = candidateStart;
        continue;
      }

      if (currentLines.length > 0) {
        flushCurrent(lineNo - 1);
      }

      const singleFits = fits(line, lineNo, lineNo);
      if (singleFits) {
        currentLines = [line];
        currentStartLine = lineNo;
      } else {
        // A single line is larger than the token budget: split it into
        // token-bounded pieces with identical line ranges.
        const header = this.buildHeader({
          ...base,
          lineRangeStart: lineNo,
          lineRangeEnd: lineNo,
        });
        const headerTokens = countTokens(header + "\n\n");
        const bodyBudget = Math.max(1, this.maxTokens - headerTokens - 1);
        let remaining = line;
        while (remaining.length > 0) {
          let piece = sliceToTokenBudget(remaining, bodyBudget);
          if (!piece) piece = remaining.slice(0, 1);
          // Final exact guard against off-by-one tokenizer differences.
          while (
            piece.length > 1 &&
            countTokens(header + "\n\n" + piece) > this.maxTokens
          ) {
            piece = piece.slice(0, -1);
          }
          if (piece.trim()) {
            chunks.push(
              this.makeChunk(piece, base, lineNo, lineNo, allocateIndex),
            );
          }
          remaining = remaining.slice(piece.length);
        }
      }
    }

    if (currentLines.length > 0) {
      flushCurrent(lineStartBase + lines.length - 1);
    }

    return chunks;
  }

  private computeSha256(content: string): string {
    return createHash("sha256").update(content).digest("hex");
  }
}
