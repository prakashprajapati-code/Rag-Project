/**
 * TypeScript Semantic Extractor Module (ts-morph)
 *
 * - Uses the TypeScript Compiler API through ts-morph for accurate symbol,
 *   import/export and line-range extraction.
 * - Supports classes, methods, functions, arrow-function variables,
 *   interfaces, type aliases, enums, variables, imports and exports.
 * - Resolves tsconfig path aliases (`@/*`) and cross-file symbols.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  Project,
  Node as MorphNode,
  SyntaxKind,
  ts,
  type ClassDeclaration,
  type SourceFile,
  type VariableDeclaration,
} from "ts-morph";
import ignore from "ignore";

export type SemanticSymbolKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "variable"
  | "import"
  | "export"
  | "method";

export type SemanticSymbol = {
  name: string;
  kind: SemanticSymbolKind;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  kindString: string;
  returnType?: string;
  parameters?: string[];
  exported: boolean;
  isDefaultExport: boolean;
  imports?: string[]; // Module names imported
  parentClass?: string | null;
};

export interface SemanticExtractorOptions {
  projectRoot: string;
  tsConfigPath?: string;
  // Exclude patterns similar to .gitignore
  excludePatterns?: string[];
}

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

const DEFAULT_EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".cache",
  "node_modules",
]);

function isExportedNode(node: MorphNode): boolean {
  const candidate = node as MorphNode & {
    getModifiers?: () => MorphNode[];
  };
  const modifiers = candidate.getModifiers?.() ?? [];
  if (modifiers.some((m) => m.getKind() === SyntaxKind.ExportKeyword)) {
    return true;
  }
  const parent = node.getParent();
  if (parent && MorphNode.isExportAssignment(parent)) return true;
  if (parent && MorphNode.isExportDeclaration(parent)) return true;
  return false;
}

function isDefaultExportedNode(node: MorphNode): boolean {
  const candidate = node as MorphNode & {
    getModifiers?: () => MorphNode[];
  };
  const modifiers = candidate.getModifiers?.() ?? [];
  if (modifiers.some((m) => m.getKind() === SyntaxKind.DefaultKeyword)) {
    return true;
  }
  const parent = node.getParent();
  if (parent && MorphNode.isExportAssignment(parent)) {
    return !parent.isExportEquals();
  }
  if (parent && MorphNode.isExportDeclaration(parent)) {
    return /\bexport\s+default\b/.test(parent.getText());
  }
  return false;
}

function lineRange(node: MorphNode): { lineStart: number; lineEnd: number } {
  return {
    lineStart: node.getStartLineNumber(),
    lineEnd: node.getEndLineNumber(),
  };
}

function isFunctionInitializer(node: MorphNode | undefined): boolean {
  return Boolean(
    node &&
    (MorphNode.isArrowFunction(node) || MorphNode.isFunctionExpression(node)),
  );
}

export class TsSemanticExtractor {
  private projectRoot: string;
  private tsConfigPath: string | undefined;
  private excludePatterns: string[];
  private project: Project | null = null;
  private ignoreMatcher: ReturnType<typeof ignore> | null = null;

  constructor(options: SemanticExtractorOptions) {
    this.projectRoot = path.resolve(options.projectRoot);
    this.tsConfigPath = options.tsConfigPath
      ? path.resolve(options.tsConfigPath)
      : undefined;
    this.excludePatterns = options.excludePatterns ?? [];
  }

  private getIgnoreMatcher(): ReturnType<typeof ignore> {
    if (!this.ignoreMatcher) {
      this.ignoreMatcher = ignore().add(this.excludePatterns);
    }
    return this.ignoreMatcher;
  }

  private getProject(): Project {
    if (this.project) return this.project;

    const candidateConfig = this.tsConfigPath
      ? this.tsConfigPath
      : path.join(this.projectRoot, "tsconfig.json");

    if (fs.existsSync(candidateConfig)) {
      this.project = new Project({
        tsConfigFilePath: candidateConfig,
        skipAddingFilesFromTsConfig: true,
      });
    } else {
      this.project = new Project({
        compilerOptions: {
          allowJs: true,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.CommonJS,
          moduleResolution: ts.ModuleResolutionKind.Node10,
          esModuleInterop: true,
        },
      });
    }
    return this.project;
  }

  private getSourceFile(filePath: string): SourceFile | null {
    const absPath = path.resolve(this.projectRoot, filePath);
    const project = this.getProject();
    const existing = project.getSourceFile(absPath);
    if (existing) return existing;
    if (!fs.existsSync(absPath)) return null;
    try {
      return project.addSourceFileAtPath(absPath);
    } catch {
      return null;
    }
  }

  private symbolFromNode(
    node: MorphNode,
    filePath: string,
  ): SemanticSymbol | null {
    const range = lineRange(node);
    const exported = isExportedNode(node);
    const isDefaultExport = isDefaultExportedNode(node);

    if (MorphNode.isClassDeclaration(node)) {
      return {
        name: node.getName() ?? "default",
        kind: "class",
        filePath,
        ...range,
        kindString: "class",
        exported,
        isDefaultExport,
      };
    }

    if (MorphNode.isFunctionDeclaration(node)) {
      return {
        name: node.getName() ?? "default",
        kind: "function",
        filePath,
        ...range,
        kindString: "function",
        returnType: node.getReturnTypeNode()?.getText(),
        parameters: node.getParameters().map((p) => p.getName()),
        exported,
        isDefaultExport,
      };
    }

    if (MorphNode.isMethodDeclaration(node)) {
      const parentClass = node.getParent();
      return {
        name: node.getName(),
        kind: "method",
        filePath,
        ...range,
        kindString: "method",
        returnType: node.getReturnTypeNode()?.getText(),
        parameters: node.getParameters().map((p) => p.getName()),
        exported,
        isDefaultExport,
        parentClass: MorphNode.isClassDeclaration(parentClass)
          ? (parentClass.getName() ?? null)
          : null,
      };
    }

    if (MorphNode.isInterfaceDeclaration(node)) {
      return {
        name: node.getName(),
        kind: "interface",
        filePath,
        ...range,
        kindString: "interface",
        exported,
        isDefaultExport,
      };
    }

    if (MorphNode.isTypeAliasDeclaration(node)) {
      return {
        name: node.getName(),
        kind: "type",
        filePath,
        ...range,
        kindString: "type",
        exported,
        isDefaultExport,
      };
    }

    if (MorphNode.isEnumDeclaration(node)) {
      return {
        name: node.getName(),
        kind: "enum",
        filePath,
        ...range,
        kindString: "enum",
        exported,
        isDefaultExport,
      };
    }

    if (MorphNode.isVariableDeclaration(node)) {
      const initializer = node.getInitializer();
      const isFunction = isFunctionInitializer(initializer);
      const returnsArrow = isFunction
        ? (initializer as MorphNode & {
            getReturnTypeNode?: () => MorphNode | undefined;
            getParameters?: () => Array<{ getName: () => string }>;
          })
        : null;
      return {
        name: node.getName(),
        kind: isFunction ? "function" : "variable",
        filePath,
        ...range,
        kindString: isFunction ? "function" : "variable",
        returnType: returnsArrow?.getReturnTypeNode?.()?.getText(),
        parameters: returnsArrow?.getParameters?.().map((p) => p.getName()),
        exported,
        isDefaultExport,
      };
    }

    return null;
  }

  private extractFromVariableDeclaration(
    declaration: VariableDeclaration,
    filePath: string,
  ): SemanticSymbol[] {
    // Skip destructuring declarations that have no single identifier name.
    if (!MorphNode.isIdentifier(declaration.getNameNode())) return [];
    const symbol = this.symbolFromNode(declaration, filePath);
    if (!symbol) return [];
    // A variable declaration inside an expression statement inherits export from
    // its variable statement ancestor.
    if (!symbol.exported) {
      const statement = declaration.getVariableStatement();
      if (statement && isExportedNode(statement)) {
        symbol.exported = true;
      }
    }
    return [symbol];
  }

  extractFromSourceFile(sourceFile: SourceFile): SemanticSymbol[] {
    const filePath = sourceFile.getFilePath();
    const symbols: SemanticSymbol[] = [];

    for (const importDecl of sourceFile.getImportDeclarations()) {
      const moduleSpecifier = importDecl.getModuleSpecifierValue();
      const range = lineRange(importDecl);
      symbols.push({
        name: moduleSpecifier,
        kind: "import",
        filePath,
        ...range,
        kindString: "import",
        exported: false,
        isDefaultExport: false,
        imports: [moduleSpecifier],
      });
    }

    for (const classDecl of sourceFile.getClasses()) {
      const classSymbol = this.symbolFromNode(classDecl, filePath);
      if (classSymbol) symbols.push(classSymbol);
      this.collectClassMethods(classDecl, filePath, symbols);
    }

    for (const fn of sourceFile.getFunctions()) {
      const symbol = this.symbolFromNode(fn, filePath);
      if (symbol) symbols.push(symbol);
    }

    for (const iface of sourceFile.getInterfaces()) {
      const symbol = this.symbolFromNode(iface, filePath);
      if (symbol) symbols.push(symbol);
    }

    for (const typeAlias of sourceFile.getTypeAliases()) {
      const symbol = this.symbolFromNode(typeAlias, filePath);
      if (symbol) symbols.push(symbol);
    }

    for (const enumDecl of sourceFile.getEnums()) {
      const symbol = this.symbolFromNode(enumDecl, filePath);
      if (symbol) symbols.push(symbol);
    }

    for (const variableStatement of sourceFile.getVariableStatements()) {
      const exported = isExportedNode(variableStatement);
      for (const declaration of variableStatement.getDeclarations()) {
        const extracted = this.extractFromVariableDeclaration(
          declaration,
          filePath,
        );
        if (exported) {
          for (const symbol of extracted) symbol.exported = true;
        }
        symbols.push(...extracted);
      }
    }

    for (const exportDecl of sourceFile.getExportDeclarations()) {
      const moduleSpecifier = exportDecl.getModuleSpecifierValue();
      const range = lineRange(exportDecl);
      const namedExports = exportDecl.getNamedExports();
      const exportName = moduleSpecifier
        ? `export * from ${moduleSpecifier}`
        : namedExports.length > 0
          ? `export { ${namedExports.map((e) => e.getName()).join(", ")} }`
          : "export";
      symbols.push({
        name: moduleSpecifier ?? exportName,
        kind: "export",
        filePath,
        ...range,
        kindString: "export",
        exported: true,
        isDefaultExport: /\bexport\s+default\b/.test(exportDecl.getText()),
        imports: moduleSpecifier ? [moduleSpecifier] : undefined,
      });
    }

    for (const exportAssignment of sourceFile.getExportAssignments()) {
      const range = lineRange(exportAssignment);
      symbols.push({
        name: exportAssignment.getExpression().getText(),
        kind: "export",
        filePath,
        ...range,
        kindString: "export",
        exported: true,
        isDefaultExport: !exportAssignment.isExportEquals(),
      });
    }

    symbols.sort(
      (a, b) =>
        a.lineStart - b.lineStart ||
        a.lineEnd - b.lineEnd ||
        a.name.localeCompare(b.name),
    );
    return symbols;
  }

  private collectClassMethods(
    classDecl: ClassDeclaration,
    filePath: string,
    out: SemanticSymbol[],
  ): void {
    for (const method of classDecl.getMethods()) {
      const symbol = this.symbolFromNode(method, filePath);
      if (symbol) out.push(symbol);
    }
    for (const property of classDecl.getProperties()) {
      const initializer = property.getInitializer();
      if (!isFunctionInitializer(initializer)) continue;
      const range = lineRange(property);
      const fn = initializer as MorphNode & {
        getReturnTypeNode?: () => MorphNode | undefined;
        getParameters?: () => Array<{ getName: () => string }>;
      };
      out.push({
        name: property.getName(),
        kind: "method",
        filePath,
        ...range,
        kindString: "method",
        returnType: fn.getReturnTypeNode?.()?.getText(),
        parameters: fn.getParameters?.().map((p) => p.getName()),
        exported: false,
        isDefaultExport: false,
        parentClass: classDecl.getName() ?? null,
      });
    }
  }

  /**
   * Extract symbols from a single source file using ts-morph.
   */
  extractFromFile(filePath: string): SemanticSymbol[] {
    const sourceFile = this.getSourceFile(filePath);
    if (!sourceFile) return [];
    return this.extractFromSourceFile(sourceFile);
  }

  /**
   * Walk the directory tree and extract symbols from every supported source
   * file, honoring exclude patterns and standard build/vendor directories.
   */
  async extractAllSymbols(directory: string): Promise<SemanticSymbol[]> {
    const root = path.resolve(this.projectRoot, directory);
    const symbols: SemanticSymbol[] = [];
    if (!fs.existsSync(root)) return symbols;

    const matcher = this.getIgnoreMatcher();
    const files: string[] = [];

    const walk = (dir: string, depth: number): void => {
      if (depth > 20) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        const rel = path
          .relative(this.projectRoot, full)
          .split(path.sep)
          .join("/");
        if (entry.isDirectory()) {
          if (DEFAULT_EXCLUDED_DIRS.has(entry.name)) continue;
          if (matcher.ignores(`${rel}/`)) continue;
          walk(full, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        if (entry.name.endsWith(".d.ts")) continue;
        if (!SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
          continue;
        }
        if (matcher.ignores(rel)) continue;
        files.push(full);
      }
    };

    walk(root, 0);
    for (const file of files) {
      const sourceFile = this.getSourceFile(file);
      if (!sourceFile) continue;
      symbols.push(...this.extractFromSourceFile(sourceFile));
    }
    return symbols;
  }

  private findSymbolInSourceFile(
    sourceFile: SourceFile,
    symbolName: string,
  ): SemanticSymbol | null {
    const symbols = this.extractFromSourceFile(sourceFile);
    const exact = symbols.find((symbol) => symbol.name === symbolName);
    if (exact) return exact;
    const lower = symbolName.toLowerCase();
    return (
      symbols.find((symbol) => symbol.name.toLowerCase() === lower) ?? null
    );
  }

  /**
   * Resolve a symbol across files, preferring the originating file, directly
   * imported modules, and then the rest of the ts-morph project.
   */
  resolveSymbol(symbolName: string, fromFile: string): SemanticSymbol | null {
    const fromAbs = path.resolve(this.projectRoot, fromFile);
    const fromSource = this.getSourceFile(fromAbs);

    if (fromSource) {
      const local = this.findSymbolInSourceFile(fromSource, symbolName);
      if (local) return local;

      for (const importDecl of fromSource.getImportDeclarations()) {
        const moduleSpecifier = importDecl.getModuleSpecifierValue();
        const resolved = this.resolveImportPath(moduleSpecifier, fromAbs);
        if (!resolved || !path.isAbsolute(resolved)) continue;
        const target = this.getSourceFile(resolved);
        if (!target) continue;
        const found = this.findSymbolInSourceFile(target, symbolName);
        if (found) return found;
      }
    }

    for (const sourceFile of this.getProject().getSourceFiles()) {
      if (sourceFile.getFilePath() === fromAbs) continue;
      const found = this.findSymbolInSourceFile(sourceFile, symbolName);
      if (found) return found;
    }
    return null;
  }

  /**
   * Resolve an import path using tsconfig baseUrl/paths and relative module
   * resolution. Returns an absolute path when resolvable, otherwise the
   * original import string (e.g. for external packages).
   */
  resolveImportPath(importPath: string, fromFile: string): string {
    const fromAbs = path.resolve(this.projectRoot, fromFile);
    const project = this.getProject();
    const compilerOptions = {
      ...project.getCompilerOptions(),
      allowJs: true,
      moduleResolution:
        project.getCompilerOptions().moduleResolution ??
        ts.ModuleResolutionKind.Node10,
    } as ts.CompilerOptions;

    const resolved = ts.resolveModuleName(
      importPath,
      fromAbs,
      compilerOptions,
      ts.sys,
    ).resolvedModule;

    if (resolved?.resolvedFileName) {
      return path.resolve(resolved.resolvedFileName);
    }

    // Fallback: manual relative resolution (useful for .js/.jsx imports).
    if (importPath.startsWith(".")) {
      const base = path.resolve(path.dirname(fromAbs), importPath);
      const candidates = [
        base,
        ...Array.from(SOURCE_EXTENSIONS).map((ext) => base + ext),
        path.join(base, "index.ts"),
        path.join(base, "index.tsx"),
        path.join(base, "index.js"),
        path.join(base, "index.jsx"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return path.resolve(candidate);
        }
      }
    }

    return importPath;
  }
}
