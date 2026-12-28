/**
 * AST Parser Module (web-tree-sitter WASM)
 * - Parses JS/JSX with tree-sitter-javascript WASM and TS/TSX with tree-sitter-typescript WASM
 * - Extracts hierarchical syntax nodes (classes, methods, functions, arrow functions,
 *   interfaces, type aliases, enums, variables, grouped imports, exports, route expressions)
 * - Produces exact 1-based inclusive line ranges from AST node positions
 * - Complementary to ts-morph semantic extraction
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import {
  Parser,
  Language,
  type Node as SyntaxNode,
  type Tree,
} from "web-tree-sitter";
import { countTokens } from "./token-counter";

export type AstChunkNodeType =
  | "function"
  | "class"
  | "method"
  | "import"
  | "export"
  | "block"
  | "expression"
  | "interface"
  | "type"
  | "enum"
  | "variable";

export type AstChunk = {
  filePath: string;
  symbolName: string | null;
  parentSymbol: string | null;
  lineStart: number;
  lineEnd: number;
  text: string;
  tokenCount: number;
  nodeType: AstChunkNodeType;
  exported?: boolean;
  parentClass?: string | null;
};

type GrammarKey = "js" | "ts" | "tsx";

const FUNCTION_VALUE_TYPES = new Set([
  "arrow_function",
  "function_expression",
  "function",
  "generator_function",
]);

const DECLARATION_CONTAINER_TYPES = new Set([
  "function_declaration",
  "generator_function_declaration",
  "class_declaration",
  "abstract_class_declaration",
  "interface_declaration",
  "type_alias_declaration",
  "enum_declaration",
  "lexical_declaration",
  "variable_declaration",
]);

function getModuleRequire(): NodeRequire {
  return typeof require === "function"
    ? require
    : createRequire(path.join(process.cwd(), "package.json"));
}

export class AstParser {
  private static initPromise: Promise<void> | null = null;
  private static languages: Record<GrammarKey, Language> | null = null;

  private parser: Parser | null = null;

  /**
   * Initialize tree-sitter WASM runtime and load JS, TS, and TSX grammars once.
   */
  static async init(): Promise<void> {
    if (AstParser.languages) return;
    if (!AstParser.initPromise) {
      AstParser.initPromise = (async () => {
        try {
          const req = getModuleRequire();
          await Parser.init({
            locateFile: (file: string) =>
              file.endsWith(".wasm")
                ? req.resolve("web-tree-sitter/web-tree-sitter.wasm")
                : file,
          });
          const [js, ts, tsx] = await Promise.all([
            Language.load(
              req.resolve("tree-sitter-javascript/tree-sitter-javascript.wasm"),
            ),
            Language.load(
              req.resolve("tree-sitter-typescript/tree-sitter-typescript.wasm"),
            ),
            Language.load(
              req.resolve("tree-sitter-typescript/tree-sitter-tsx.wasm"),
            ),
          ]);
          AstParser.languages = { js, ts, tsx };
        } catch (err) {
          AstParser.initPromise = null;
          throw err;
        }
      })();
    }
    await AstParser.initPromise;
  }

  async init(): Promise<void> {
    await AstParser.init();
    if (!this.parser) {
      this.parser = new Parser();
    }
  }

  static async create(): Promise<AstParser> {
    const parser = new AstParser();
    await parser.init();
    return parser;
  }

  private getParser(): Parser {
    if (!this.parser || !AstParser.languages) {
      throw new Error(
        "AstParser is not initialized. Call `await parser.init()` or `await AstParser.create()` first.",
      );
    }
    return this.parser;
  }

  private getGrammarKey(filePath: string): GrammarKey {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".tsx") return "tsx";
    if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "ts";
    return "js";
  }

  private parseTree(content: string, filePath: string): Tree {
    const parser = this.getParser();
    const key = this.getGrammarKey(filePath);
    const languages = AstParser.languages as Record<GrammarKey, Language>;
    parser.setLanguage(languages[key]);
    parser.reset();
    const tree = parser.parse(content);
    if (!tree) {
      throw new Error(`tree-sitter failed to parse file: ${filePath}`);
    }
    return tree;
  }

  private buildChunk(
    node: SyntaxNode,
    lines: string[],
    filePath: string,
    nodeType: AstChunkNodeType,
    symbolName: string | null,
    parentSymbol: string | null,
    parentClass: string | null,
    exported = false,
    overrideRange?: { lineStart: number; lineEnd: number },
  ): AstChunk {
    const lineStart = overrideRange
      ? overrideRange.lineStart
      : node.startPosition.row + 1;
    const lineEnd = overrideRange
      ? overrideRange.lineEnd
      : Math.max(lineStart, node.endPosition.row + 1);
    const text = lines.slice(lineStart - 1, lineEnd).join("\n");

    return {
      filePath,
      symbolName,
      parentSymbol,
      lineStart,
      lineEnd,
      text,
      tokenCount: countTokens(text),
      nodeType,
      exported,
      parentClass,
    };
  }

  private emitClass(
    node: SyntaxNode,
    lines: string[],
    filePath: string,
    enclosingClass: string | null,
    exported: boolean,
    out: AstChunk[],
  ): void {
    const className = node.childForFieldName("name")?.text ?? null;
    out.push(
      this.buildChunk(
        node,
        lines,
        filePath,
        "class",
        className,
        enclosingClass,
        enclosingClass,
        exported,
      ),
    );

    const body =
      node.childForFieldName("body") ??
      node.namedChildren.find((c) => c.type === "class_body");
    if (!body) return;

    for (const member of body.namedChildren) {
      if (member.type === "method_definition") {
        const methodName = member.childForFieldName("name")?.text ?? null;
        out.push(
          this.buildChunk(
            member,
            lines,
            filePath,
            "method",
            methodName,
            className,
            className,
            false,
          ),
        );
      } else if (
        member.type === "public_field_definition" ||
        member.type === "field_definition"
      ) {
        const value = member.childForFieldName("value");
        const fieldName = member.childForFieldName("name")?.text ?? null;
        if (value && FUNCTION_VALUE_TYPES.has(value.type)) {
          out.push(
            this.buildChunk(
              member,
              lines,
              filePath,
              "method",
              fieldName,
              className,
              className,
              false,
            ),
          );
        }
      } else if (
        member.type === "class_declaration" ||
        member.type === "abstract_class_declaration"
      ) {
        this.emitClass(member, lines, filePath, className, false, out);
      }
    }
  }

  private emitVariableStatement(
    node: SyntaxNode,
    lines: string[],
    filePath: string,
    exported: boolean,
    out: AstChunk[],
  ): void {
    const declarators = node.namedChildren.filter(
      (c) => c.type === "variable_declarator",
    );
    let emittedFunction = false;

    for (const declarator of declarators) {
      const value = declarator.childForFieldName("value");
      const nameNode = declarator.childForFieldName("name");
      if (value && FUNCTION_VALUE_TYPES.has(value.type)) {
        out.push(
          this.buildChunk(
            declarator,
            lines,
            filePath,
            "function",
            nameNode?.text ?? null,
            null,
            null,
            exported,
          ),
        );
        emittedFunction = true;
      }
    }

    if (!emittedFunction && declarators.length > 0) {
      const firstName = declarators[0].childForFieldName("name")?.text ?? null;
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "variable",
          firstName,
          null,
          null,
          exported,
        ),
      );
    }
  }

  private walkTopLevel(
    statements: SyntaxNode[],
    lines: string[],
    filePath: string,
    out: AstChunk[],
  ): void {
    let i = 0;
    while (i < statements.length) {
      const node = statements[i];

      // Group contiguous top-level imports (allowing <= 2 lines of comments between them)
      if (node.type === "import_statement") {
        let endIdx = i;
        let lastEndLine = node.endPosition.row + 1;
        const startLine = node.startPosition.row + 1;
        while (endIdx + 1 < statements.length) {
          const next = statements[endIdx + 1];
          if (next.type !== "import_statement") break;
          if (next.startPosition.row + 1 - lastEndLine > 3) break;
          endIdx++;
          lastEndLine = Math.max(lastEndLine, next.endPosition.row + 1);
        }
        out.push(
          this.buildChunk(
            node,
            lines,
            filePath,
            "import",
            null,
            null,
            null,
            false,
            { lineStart: startLine, lineEnd: lastEndLine },
          ),
        );
        i = endIdx + 1;
        continue;
      }

      this.emitTopLevelStatement(node, lines, filePath, false, out);
      i++;
    }
  }

  private emitTopLevelStatement(
    node: SyntaxNode,
    lines: string[],
    filePath: string,
    exported: boolean,
    out: AstChunk[],
  ): void {
    if (node.type === "export_statement") {
      const declaration = node.namedChildren.find((c) =>
        DECLARATION_CONTAINER_TYPES.has(c.type),
      );
      if (declaration) {
        this.emitTopLevelStatement(declaration, lines, filePath, true, out);
        return;
      }
      // export { ... }, export * from ..., export default identifier
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "export",
          null,
          null,
          null,
          true,
        ),
      );
      return;
    }

    if (
      node.type === "function_declaration" ||
      node.type === "generator_function_declaration"
    ) {
      const name = node.childForFieldName("name")?.text ?? null;
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "function",
          name,
          null,
          null,
          exported,
        ),
      );
      return;
    }

    if (
      node.type === "class_declaration" ||
      node.type === "abstract_class_declaration"
    ) {
      this.emitClass(node, lines, filePath, null, exported, out);
      return;
    }

    if (
      node.type === "lexical_declaration" ||
      node.type === "variable_declaration"
    ) {
      this.emitVariableStatement(node, lines, filePath, exported, out);
      return;
    }

    if (node.type === "interface_declaration") {
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "interface",
          node.childForFieldName("name")?.text ?? null,
          null,
          null,
          exported,
        ),
      );
      return;
    }

    if (node.type === "type_alias_declaration") {
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "type",
          node.childForFieldName("name")?.text ?? null,
          null,
          null,
          exported,
        ),
      );
      return;
    }

    if (node.type === "enum_declaration") {
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "enum",
          node.childForFieldName("name")?.text ?? null,
          null,
          null,
          exported,
        ),
      );
      return;
    }

    if (node.type === "expression_statement") {
      // Skip pure string directives like "use strict" / "use client"
      if (
        node.namedChildren.length === 1 &&
        node.namedChildren[0].type === "string"
      ) {
        return;
      }
      const first = node.namedChildren[0];
      let label: string | null = null;
      if (first && first.type === "assignment_expression") {
        const left = first.childForFieldName("left")?.text ?? "";
        if (left && left.length <= 50) label = left;
      }
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "expression",
          label,
          null,
          null,
          exported,
        ),
      );
      return;
    }

    if (node.type === "import_statement") {
      out.push(
        this.buildChunk(
          node,
          lines,
          filePath,
          "import",
          null,
          null,
          null,
          false,
        ),
      );
      return;
    }

    // Other top-level statements (if/for/try blocks, labeled statements, etc.)
    out.push(
      this.buildChunk(
        node,
        lines,
        filePath,
        "block",
        null,
        null,
        null,
        exported,
      ),
    );
  }

  /**
   * Parse source content with web-tree-sitter and return syntax AST chunks.
   * Requires `await parser.init()` to have completed first.
   */
  parseContent(content: string, filePath: string): AstChunk[] {
    if (!content || content.trim().length === 0) return [];
    const normalized = content.replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");
    const tree = this.parseTree(normalized, filePath);
    try {
      const root = tree.rootNode;
      const out: AstChunk[] = [];
      this.walkTopLevel(root.namedChildren, lines, filePath, out);
      out.sort((a, b) => a.lineStart - b.lineStart || a.lineEnd - b.lineEnd);
      return out;
    } finally {
      tree.delete();
    }
  }

  /**
   * Parse a file from disk using web-tree-sitter.
   */
  parseFile(filePath: string): AstChunk[] {
    const content = this.readFileContent(filePath);
    if (content === "") return [];
    return this.parseContent(content, filePath);
  }

  async parseFileAsync(filePath: string): Promise<AstChunk[]> {
    await this.init();
    return this.parseFile(filePath);
  }

  async parseContentAsync(
    content: string,
    filePath: string,
  ): Promise<AstChunk[]> {
    await this.init();
    return this.parseContent(content, filePath);
  }

  /**
   * Extract imported module specifiers from ESM imports and CommonJS require() calls.
   */
  extractImportSpecifiers(content: string, filePath: string): string[] {
    if (!content || content.trim().length === 0) return [];
    const normalized = content.replace(/\r\n/g, "\n");
    const tree = this.parseTree(normalized, filePath);
    const specifiers: string[] = [];
    const seen = new Set<string>();

    const pushSpec = (raw: string): void => {
      const clean = raw.replace(/^['"]|['"]$/g, "");
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        specifiers.push(clean);
      }
    };

    const visit = (node: SyntaxNode): void => {
      if (node.type === "import_statement") {
        const str = node.namedChildren.find((c) => c.type === "string");
        if (str) pushSpec(str.text);
        return;
      }
      if (node.type === "call_expression") {
        const fn = node.childForFieldName("function");
        if (fn && fn.text === "require") {
          const args = node.childForFieldName("arguments");
          const str = args?.namedChildren.find((c) => c.type === "string");
          if (str) pushSpec(str.text);
        }
      }
      for (const child of node.namedChildren) {
        visit(child);
      }
    };

    try {
      visit(tree.rootNode);
    } finally {
      tree.delete();
    }
    return specifiers;
  }

  /**
   * Read file content with BOM stripped (empty string on failure).
   */
  private readFileContent(filePath: string): string {
    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    } catch {
      return "";
    }
  }
}
