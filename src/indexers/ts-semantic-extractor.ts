/**
 * TypeScript Semantic Extractor Module
 * - Extracts semantic symbols from TypeScript/JavaScript source code
 * - Uses pattern-based extraction for key symbols
 * - Provides cross-file resolution awareness for tsconfig path aliases
 */

import * as fs from "fs";

export type SemanticSymbol = {
  name: string;
  kind:
    | "function"
    | "class"
    | "interface"
    | "type"
    | "variable"
    | "import"
    | "export"
    | "method";
  filePath: string;
  lineStart: number;
  lineEnd: number;
  kindString: string;
  returnType?: string;
  parameters?: string[];
  exported: boolean;
  isDefaultExport: boolean;
  imports?: string[]; // Module names imported
};

export interface SemanticExtractorOptions {
  projectRoot: string;
  tsConfigPath?: string;
  // Exclude patterns similar to .gitignore
  excludePatterns?: string[];
}

export class TsSemanticExtractor {
  private projectRoot: string;
  private tsConfigPath: string | undefined;

  constructor(options: SemanticExtractorOptions) {
    this.projectRoot = options.projectRoot;
    this.tsConfigPath = options.tsConfigPath;
  }

  /**
   * Extract symbols from a single source file using pattern analysis
   */
  extractFromFile(filePath: string): SemanticSymbol[] {
    const symbols: SemanticSymbol[] = [];
    const content = this.readFileContent(filePath);
    if (content === "") return symbols;

    const lines = content.split("\n");

    // Extract import declarations
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const importMatch = line.match(
        /^import\s+(?:(\w+)\s+from\s+['"]([^'"]+)['"]|default\s+['"]([^'"]+)['"]|['"]([^'"]+)['"])\s+from\s+['"]([^'"]+)['"]/i,
      );
      if (importMatch) {
        const moduleName =
          importMatch[2] || importMatch[3] || importMatch[4] || importMatch[5];
        symbols.push({
          name: moduleName || "default",
          kind: "import",
          filePath: filePath,
          lineStart: i + 1,
          lineEnd: i + 1,
          kindString: "import",
          exported: line.startsWith("export"),
          isDefaultExport: line.includes("default"),
          imports: [moduleName].filter(Boolean),
        });
      }
    }

    // Extract function declarations (function name() { ... })
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const funcMatch = line.match(/^function\s+(\w+)\s*\(/i);
      if (funcMatch) {
        symbols.push({
          name: funcMatch[1],
          kind: "function",
          filePath: filePath,
          lineStart: i + 1,
          lineEnd: i + 1,
          kindString: "function",
          exported: line.startsWith("export"),
          isDefaultExport: false,
        });
      }
    }

    // Extract class declarations
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const classMatch = line.match(/^class\s+(\w+)\s*(?:extends|\s)/i);
      if (classMatch) {
        symbols.push({
          name: classMatch[1],
          kind: "class",
          filePath: filePath,
          lineStart: i + 1,
          lineEnd: i + 1,
          kindString: "class",
          exported: line.startsWith("export"),
          isDefaultExport: false,
        });
      }
    }

    // Extract interface declarations
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const ifaceMatch = line.match(/^interface\s+(\w+)\s*/i);
      if (ifaceMatch) {
        symbols.push({
          name: ifaceMatch[1],
          kind: "interface",
          filePath: filePath,
          lineStart: i + 1,
          lineEnd: i + 1,
          kindString: "interface",
          exported: line.startsWith("export"),
          isDefaultExport: false,
        });
      }
    }

    // Extract variable/constant declarations (const/let/var name = ...)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const varMatch = line.match(/^(?:const|let|var)\s+(\w+)\s*=/i);
      if (varMatch) {
        symbols.push({
          name: varMatch[1],
          kind: "variable",
          filePath: filePath,
          lineStart: i + 1,
          lineEnd: i + 1,
          kindString: "variable",
          exported: line.startsWith("export"),
          isDefaultExport: false,
        });
      }
    }

    return symbols;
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
   * Extract all symbols from a directory tree
   */
  async extractAllSymbols(_directory: string): Promise<SemanticSymbol[]> {
    const symbols: SemanticSymbol[] = [];
    // In a full implementation, walk the directory and call extractFromFile
    // for each TypeScript/JavaScript file
    return symbols;
  }

  /**
   * Resolve symbol across files using tsconfig path aliases
   */
  resolveSymbol(_symbolName: string, _fromFile: string): SemanticSymbol | null {
    // Placeholder - in production, search through project files
    // using tsconfig path aliases (@/*, @/components/*, etc.)
    return null;
  }

  /**
   * Get import resolution considering path aliases
   */
  resolveImportPath(importPath: string, _fromFile: string): string {
    // Handle @/*, @/components/*, etc. path aliases from tsconfig
    // Return resolved absolute path
    return importPath;
  }
}
