import * as fs from "fs";

/**
 * AST Parser Module
 * - Syntax parsing utilities for JS/TS/JSX/TSX
 * - Produces syntax chunks with line ranges and metadata
 * - Complementary to ts-morph semantic extraction
 * - Falls back to pattern-based extraction when WASM not available
 */

export type AstChunk = {
  filePath: string;
  symbolName: string | null;
  parentSymbol: string | null;
  lineStart: number;
  lineEnd: number;
  text: string;
  tokenCount: number;
  nodeType:
    | "function"
    | "class"
    | "method"
    | "import"
    | "export"
    | "block"
    | "expression";
};

export class AstParser {
  private languageCache: Map<string, string[]> = new Map();

  /**
   * Parse a file and extract AST chunks
   * Falls back to pattern-based extraction
   */
  parseFile(filePath: string): AstChunk[] {
    const chunks: AstChunk[] = [];
    const content = this.readFileContent(filePath);
    if (content === "") return chunks;

    const lines = content.split("\n");

    // Extract function declarations
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const funcMatch = line.match(/^function\s+(\w+)\s*\(/i);
      if (funcMatch) {
        chunks.push({
          filePath: filePath,
          symbolName: funcMatch[1],
          parentSymbol: null,
          lineStart: i + 1,
          lineEnd: i + 1,
          text: line,
          tokenCount: this.estimateTokenCount(line),
          nodeType: "function",
        });
      }
    }

    // Extract class declarations
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const classMatch = line.match(/^class\s+(\w+)/i);
      if (classMatch) {
        chunks.push({
          filePath: filePath,
          symbolName: classMatch[1],
          parentSymbol: null,
          lineStart: i + 1,
          lineEnd: i + 1,
          text: line,
          tokenCount: this.estimateTokenCount(line),
          nodeType: "class",
        });
      }
    }

    // Extract import statements
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const importMatch = line.match(/^import\s+.*from\s+['"](.+)['"]/i);
      if (importMatch) {
        chunks.push({
          filePath: filePath,
          symbolName: importMatch[1],
          parentSymbol: null,
          lineStart: i + 1,
          lineEnd: i + 1,
          text: line,
          tokenCount: this.estimateTokenCount(line),
          nodeType: "import",
        });
      }
    }

    // Extract export statements
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const exportMatch = line.match(
        /^export\s+(?:default\s+)?(?:function|class|const|let|var|interface)\s+(\w+)/i,
      );
      if (exportMatch) {
        chunks.push({
          filePath: filePath,
          symbolName: exportMatch[1],
          parentSymbol: null,
          lineStart: i + 1,
          lineEnd: i + 1,
          text: line,
          tokenCount: this.estimateTokenCount(line),
          nodeType: "export",
        });
      }
    }

    return chunks;
  }

  /**
   * Read file content
   */
  private readFileContent(filePath: string): string {
    try {
      return fs.readFileSync(filePath, "utf-8");
    } catch {
      return "";
    }
  }

  /**
   * Estimate token count (rough: ~4 chars per token)
   */
  private estimateTokenCount(text: string): number {
    return Math.ceil(text.length / 4);
  }
}
