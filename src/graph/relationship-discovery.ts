/**
 * Relationship Discovery using ts-morph
 *
 * Resolves cross-file imports, exports, calls, inheritance, type usages,
 * re-export references, test links and DB read/write operations across
 * tsconfig path aliases and barrel exports.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  Node as MorphNode,
  Project,
  SyntaxKind,
  ts,
  type SourceFile,
} from "ts-morph";
import { EntityDiscovery, type DiscoveredEntity } from "./entity-discovery";
import { graphEdgeId, graphFileNodeId, graphNodeId } from "./graph-ids";
import { DbOperationExtractor, type DbOperation } from "./framework-edges";
import type {
  GraphEdgeRow,
  GraphEdgeType,
  GraphNodeRow,
  GraphNodeType,
} from "./types";

export interface DiscoveredRelationship {
  id: string;
  sourceEntity: string;
  sourceType: string;
  targetEntity: string;
  targetType: string;
  relationshipType: GraphEdgeType;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  metadata: Record<string, unknown>;
}

export type RelationshipType = GraphEdgeType;

export interface RelationshipDiscoveryOptions {
  repoId: string;
  branch: string;
  rootPath: string;
  files: Array<{ filePath: string; content: string }>;
}

export interface DbOperationReference extends DbOperation {
  sourceId: string;
  lineStart: number;
  lineEnd: number;
}

export interface SemanticFileGraph {
  nodes: GraphNodeRow[];
  edges: GraphEdgeRow[];
}

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

const RESOLVE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
];

function isCodeFile(filePath: string): boolean {
  if (filePath.endsWith(".d.ts")) return false;
  return CODE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

function isTestFile(filePath: string): boolean {
  return (
    /__tests__|\/tests?\//.test(filePath) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(filePath)
  );
}

function isServiceFile(filePath: string): boolean {
  return (
    /(^|\/)(?:services?)\//i.test(filePath) ||
    /\.service\.[cm]?[jt]sx?$/i.test(filePath)
  );
}

function isFunctionInitializer(node: MorphNode | undefined): boolean {
  return Boolean(
    node &&
    (MorphNode.isArrowFunction(node) || MorphNode.isFunctionExpression(node)),
  );
}

export class ProjectGraphAnalysis {
  private nodesByFile = new Map<string, Map<string, GraphNodeRow>>();
  private edgesByFile = new Map<string, Map<string, GraphEdgeRow>>();
  private entitiesByName = new Map<string, string[]>();
  private entitiesBySymbolName = new Map<string, string[]>();
  private entityNames = new Set<string>();
  private dbOpsByFile = new Map<string, DbOperationReference[]>();

  addNode(filePath: string, node: GraphNodeRow): void {
    const fileKey = filePath || "__shared__";
    const fileNodes = this.nodesByFile.get(fileKey) ?? new Map();
    const existing = fileNodes.get(node.id);
    if (existing) {
      existing.metadata = { ...existing.metadata, ...node.metadata };
    } else {
      fileNodes.set(node.id, node);
    }
    this.nodesByFile.set(fileKey, fileNodes);
    if (
      node.nodeType !== "File" &&
      node.nodeType !== "Module" &&
      node.nodeType !== "ExternalDep"
    ) {
      const nameIds = this.entitiesByName.get(node.name) ?? [];
      if (!nameIds.includes(node.id)) nameIds.push(node.id);
      this.entitiesByName.set(node.name, nameIds);
      if (node.symbolName) {
        const symbolIds = this.entitiesBySymbolName.get(node.symbolName) ?? [];
        if (!symbolIds.includes(node.id)) symbolIds.push(node.id);
        this.entitiesBySymbolName.set(node.symbolName, symbolIds);
      }
      this.entityNames.add(node.name);
    }
  }

  addEdge(filePath: string, edge: GraphEdgeRow): void {
    const fileKey = filePath || "__shared__";
    const fileEdges = this.edgesByFile.get(fileKey) ?? new Map();
    if (!fileEdges.has(edge.id)) fileEdges.set(edge.id, edge);
    this.edgesByFile.set(fileKey, fileEdges);
  }

  addDbOperation(filePath: string, operation: DbOperationReference): void {
    const list = this.dbOpsByFile.get(filePath) ?? [];
    const key = `${operation.sourceId}|${operation.operation}|${operation.table.toLowerCase()}`;
    if (
      !list.some(
        (item) =>
          `${item.sourceId}|${item.operation}|${item.table.toLowerCase()}` ===
          key,
      )
    ) {
      list.push(operation);
    }
    this.dbOpsByFile.set(filePath, list);
  }

  getFileGraph(filePath: string): SemanticFileGraph {
    return {
      nodes: Array.from(this.nodesByFile.get(filePath)?.values() ?? []),
      edges: Array.from(this.edgesByFile.get(filePath)?.values() ?? []),
    };
  }

  getDbOperations(filePath: string): DbOperationReference[] {
    return this.dbOpsByFile.get(filePath) ?? [];
  }

  findEntityIdsByName(name: string): string[] {
    const cleaned = name.replace(/[()\s]/g, "");
    if (!cleaned) return [];
    const direct =
      this.entitiesByName.get(cleaned) ??
      this.entitiesBySymbolName.get(cleaned) ??
      [];
    if (direct.length > 0) return direct;
    const last = cleaned.split(".").pop() ?? cleaned;
    return [...(this.entitiesByName.get(last) ?? [])];
  }

  getKnownEntityNames(): string[] {
    return Array.from(this.entityNames);
  }

  getAllNodes(): GraphNodeRow[] {
    const out: GraphNodeRow[] = [];
    for (const nodes of this.nodesByFile.values()) {
      out.push(...nodes.values());
    }
    return out;
  }
}

export class RelationshipDiscovery {
  private readonly repoId: string;
  private readonly branch: string;
  private readonly rootPath: string;
  private readonly sourceFiles: Map<string, string>;
  private project: Project | null = null;
  private fileMap = new Map<string, SourceFile>();
  private entitiesByFile = new Map<string, DiscoveredEntity[]>();
  private entitiesByName = new Map<
    string,
    Array<{ relPath: string; entity: DiscoveredEntity }>
  >();
  private nodeIdByRelAndName = new Map<string, string[]>();
  private analysis = new ProjectGraphAnalysis();
  private dbExtractor = new DbOperationExtractor();

  constructor(options: RelationshipDiscoveryOptions) {
    this.repoId = options.repoId;
    this.branch = options.branch;
    this.rootPath = path.resolve(options.rootPath);
    this.sourceFiles = new Map();
    for (const file of options.files) {
      const rel = toPosix(file.filePath).replace(/^\.?\//, "");
      if (!isCodeFile(rel)) continue;
      this.sourceFiles.set(rel, file.content);
    }
  }

  private getProject(): Project {
    if (this.project) return this.project;
    const tsconfigPath = path.join(this.rootPath, "tsconfig.json");
    if (fs.existsSync(tsconfigPath)) {
      this.project = new Project({
        tsConfigFilePath: tsconfigPath,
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
          skipLibCheck: true,
        },
      });
    }
    return this.project;
  }

  private relativePath(absPath: string): string {
    return toPosix(path.relative(this.rootPath, path.resolve(absPath)));
  }

  private addSourceFiles(): void {
    const project = this.getProject();
    for (const [relPath, content] of this.sourceFiles) {
      const absPath = path.resolve(this.rootPath, relPath);
      let sourceFile = project.getSourceFile(absPath);
      if (!sourceFile) {
        if (fs.existsSync(absPath)) {
          sourceFile = project.addSourceFileAtPath(absPath);
        } else {
          sourceFile = project.createSourceFile(absPath, content, {
            overwrite: true,
          });
        }
      }
      this.fileMap.set(relPath, sourceFile);
    }
  }

  private resolveModulePath(
    specifier: string,
    fromRelPath: string,
    importDecl?: {
      getModuleSpecifierSourceFile?: () => SourceFile | undefined;
    },
  ): string | null {
    const direct = importDecl?.getModuleSpecifierSourceFile?.();
    if (direct) {
      const rel = this.relativePath(direct.getFilePath());
      if (this.sourceFiles.has(rel)) return rel;
    }

    const fromAbs = path.resolve(this.rootPath, fromRelPath);
    const project = this.getProject();
    const compilerOptions = project.getCompilerOptions();
    try {
      const resolved = ts.resolveModuleName(
        specifier,
        fromAbs,
        compilerOptions,
        ts.sys,
      ).resolvedModule;
      if (resolved?.resolvedFileName) {
        const rel = this.relativePath(resolved.resolvedFileName);
        if (this.sourceFiles.has(rel)) return rel;
      }
    } catch {
      // Fall through to manual resolution.
    }

    const tryBase = (base: string): string | null => {
      const candidates = [
        base,
        ...RESOLVE_EXTENSIONS.map((ext) => base + ext),
        ...RESOLVE_EXTENSIONS.map((ext) => path.join(base, "index" + ext)),
      ];
      for (const candidate of candidates) {
        const rel = this.relativePath(candidate);
        if (this.sourceFiles.has(rel)) return rel;
      }
      return null;
    };

    if (specifier.startsWith(".")) {
      return tryBase(path.resolve(path.dirname(fromAbs), specifier));
    }

    const paths = compilerOptions.paths;
    const baseUrl = compilerOptions.baseUrl
      ? path.resolve(this.rootPath, compilerOptions.baseUrl)
      : this.rootPath;
    if (paths) {
      for (const [pattern, targets] of Object.entries(paths)) {
        if (!Array.isArray(targets)) continue;
        if (pattern.includes("*")) {
          const [prefix, suffix] = pattern.split("*");
          if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) {
            continue;
          }
          const middle = specifier.slice(
            prefix.length,
            specifier.length - suffix.length,
          );
          for (const target of targets) {
            const replaced = target.replace("*", middle);
            const found = tryBase(path.resolve(baseUrl, replaced));
            if (found) return found;
          }
        } else if (pattern === specifier) {
          for (const target of targets) {
            const found = tryBase(path.resolve(baseUrl, target));
            if (found) return found;
          }
        }
      }
    }
    return null;
  }

  private buildEntityIndex(): void {
    const discovery = new EntityDiscovery({
      repoId: this.repoId,
      branch: this.branch,
    });

    for (const [relPath, sourceFile] of this.fileMap) {
      const entities = discovery.discoverFromSourceFile(sourceFile, relPath);
      this.entitiesByFile.set(relPath, entities);
      const fileNode = graphFileNodeId(this.repoId, this.branch, relPath);
      for (const entity of entities) {
        const node: GraphNodeRow = {
          id: entity.id,
          repoId: this.repoId,
          branch: this.branch,
          nodeType: entity.type,
          name: entity.name,
          filePath: relPath,
          symbolName: entity.symbolName,
          lineStart: entity.lineStart,
          lineEnd: entity.lineEnd,
          metadata: {
            exported: entity.exported,
            isDefaultExport: entity.isDefaultExport,
            ...entity.metadata,
          },
        };
        this.analysis.addNode(relPath, node);
        this.addNodeId(relPath, entity.name, entity.id);
        const list = this.entitiesByName.get(entity.name) ?? [];
        list.push({ relPath, entity });
        this.entitiesByName.set(entity.name, list);

        this.addEdge(relPath, fileNode, entity.id, "DEFINES", {
          lineStart: entity.lineStart,
          lineEnd: entity.lineEnd,
        });
        if (entity.exported) {
          this.addEdge(relPath, fileNode, entity.id, "EXPORTS", {
            default: entity.isDefaultExport,
          });
        }
      }

      if (isServiceFile(relPath)) {
        const serviceEntity =
          entities.find(
            (entity) => entity.exported && /Service$/i.test(entity.name),
          ) ??
          entities.find((entity) =>
            ["Class", "Function", "Variable"].includes(entity.type),
          );
        const serviceName = serviceEntity
          ? serviceEntity.name.replace(/[^\w$]/g, "_")
          : path.basename(relPath).replace(/\.[^.]+$/, "");
        const serviceId = graphNodeId(
          this.repoId,
          this.branch,
          "Service",
          serviceName,
          relPath,
        );
        this.analysis.addNode(relPath, {
          id: serviceId,
          repoId: this.repoId,
          branch: this.branch,
          nodeType: "Service",
          name: serviceName,
          filePath: relPath,
          symbolName: serviceEntity?.symbolName ?? serviceName,
          lineStart: serviceEntity?.lineStart ?? 1,
          lineEnd: serviceEntity?.lineEnd ?? null,
          metadata: { serviceFile: true },
        });
        this.addNodeId(relPath, serviceName, serviceId);
        this.addEdge(relPath, fileNode, serviceId, "DEFINES", {
          service: true,
        });
      }

      if (isTestFile(relPath)) {
        const testId = graphNodeId(
          this.repoId,
          this.branch,
          "Test",
          relPath,
          relPath,
        );
        this.analysis.addNode(relPath, {
          id: testId,
          repoId: this.repoId,
          branch: this.branch,
          nodeType: "Test",
          name: relPath,
          filePath: relPath,
          symbolName: null,
          lineStart: 1,
          lineEnd: null,
          metadata: { testFile: true },
        });
        this.addEdge(relPath, fileNode, testId, "DEFINES", {
          test: true,
        });
      }
    }
  }

  private addNodeId(relPath: string, name: string, id: string): void {
    const key = `${relPath}:${name}`;
    const ids = this.nodeIdByRelAndName.get(key) ?? [];
    if (!ids.includes(id)) ids.push(id);
    this.nodeIdByRelAndName.set(key, ids);
  }

  private addEdge(
    filePath: string,
    sourceId: string,
    targetId: string,
    edgeType: GraphEdgeType,
    metadata: Record<string, unknown> = {},
  ): void {
    const edge: GraphEdgeRow = {
      id: graphEdgeId(this.repoId, this.branch, sourceId, targetId, edgeType),
      repoId: this.repoId,
      branch: this.branch,
      sourceId,
      targetId,
      edgeType,
      filePath,
      metadata,
    };
    this.analysis.addEdge(filePath, edge);
  }

  private ensureModuleNode(
    ownerFile: string,
    nodeType: GraphNodeType,
    name: string,
    metadata: Record<string, unknown> = {},
  ): string {
    const id = graphNodeId(this.repoId, this.branch, nodeType, name, null);
    this.analysis.addNode(ownerFile, {
      id,
      repoId: this.repoId,
      branch: this.branch,
      nodeType,
      name,
      filePath: null,
      symbolName: null,
      lineStart: null,
      lineEnd: null,
      metadata,
    });
    return id;
  }

  private symbolDeclaration(node: MorphNode): MorphNode | null {
    let symbol: any;
    try {
      symbol = (node as any).getSymbol?.();
    } catch {
      return null;
    }
    if (!symbol) return null;
    const seen = new Set<unknown>();
    let current = symbol;
    for (let i = 0; i < 8 && current; i++) {
      if (seen.has(current)) break;
      seen.add(current);
      try {
        const aliased = current.getAliasedSymbol?.();
        if (aliased && aliased !== current) {
          current = aliased;
          continue;
        }
      } catch {
        // Ignore alias resolution failures.
      }
      break;
    }
    let declarations: MorphNode[] = [];
    try {
      declarations = current.getDeclarations?.() ?? [];
    } catch {
      declarations = [];
    }
    for (const declaration of declarations) {
      const sourceFile = declaration.getSourceFile?.();
      if (!sourceFile) continue;
      const rel = this.relativePath(sourceFile.getFilePath());
      if (this.sourceFiles.has(rel)) return declaration;
    }
    return null;
  }

  private entityIdForDeclaration(
    declaration: MorphNode,
  ): { id: string; relPath: string; name: string } | null {
    const sourceFile = declaration.getSourceFile?.();
    if (!sourceFile) return null;
    const relPath = this.relativePath(sourceFile.getFilePath());
    if (!this.sourceFiles.has(relPath)) return null;
    let name: string | undefined;
    try {
      name = (declaration as any).getName?.();
    } catch {
      name = undefined;
    }
    if (!name) return null;
    const entities = this.entitiesByFile.get(relPath) ?? [];
    const line = declaration.getStartLineNumber();
    const candidates = entities.filter((entity) => entity.name === name);
    if (candidates.length === 0) return null;
    const exact = candidates.find((entity) => entity.lineStart === line);
    const containing = candidates.find(
      (entity) =>
        entity.lineStart <= line &&
        (entity.lineEnd ?? entity.lineStart) >= line,
    );
    const chosen =
      exact ??
      containing ??
      candidates.reduce((best, entity) =>
        Math.abs(entity.lineStart - line) < Math.abs(best.lineStart - line)
          ? entity
          : best,
      );
    return { id: chosen.id, relPath, name: chosen.name };
  }

  private resolveEntityFromSymbol(
    node: MorphNode,
  ): { id: string; relPath: string; name: string } | null {
    const declaration = this.symbolDeclaration(node);
    if (declaration) {
      const resolved = this.entityIdForDeclaration(declaration);
      if (resolved) return resolved;
      // Fallback for default exported anonymous declarations.
      let name = "";
      try {
        name = (declaration as any).getName?.() ?? "";
      } catch {
        name = "";
      }
      if (!name) return null;
    }
    const text = node.getText?.() ?? "";
    const cleaned = text.replace(/[()\s]/g, "");
    const last = cleaned.split(".").pop() ?? cleaned;
    const candidates = this.entitiesByName.get(last) ?? [];
    if (candidates.length === 1) {
      return {
        id: candidates[0].entity.id,
        relPath: candidates[0].relPath,
        name: candidates[0].entity.name,
      };
    }
    return null;
  }

  private enclosingSourceId(node: MorphNode, relPath: string): string {
    let current = node.getParent();
    while (current) {
      if (
        MorphNode.isFunctionDeclaration(current) ||
        MorphNode.isMethodDeclaration(current) ||
        MorphNode.isPropertyDeclaration(current) ||
        MorphNode.isVariableDeclaration(current)
      ) {
        if (
          MorphNode.isVariableDeclaration(current) &&
          !isFunctionInitializer(current.getInitializer())
        ) {
          current = current.getParent();
          continue;
        }
        const resolved = this.entityIdForDeclaration(current);
        if (resolved) return resolved.id;
      }
      if (MorphNode.isSourceFile(current)) break;
      current = current.getParent();
    }
    return graphFileNodeId(this.repoId, this.branch, relPath);
  }

  private analyzeImportsAndExports(
    relPath: string,
    sourceFile: SourceFile,
  ): void {
    const fileId = graphFileNodeId(this.repoId, this.branch, relPath);
    const isTest = isTestFile(relPath);
    const testId = isTest
      ? graphNodeId(this.repoId, this.branch, "Test", relPath, relPath)
      : null;

    for (const importDecl of sourceFile.getImportDeclarations()) {
      const specifier = importDecl.getModuleSpecifierValue();
      const targetRel = this.resolveModulePath(specifier, relPath, importDecl);
      const lineStart = importDecl.getStartLineNumber();
      const lineEnd = importDecl.getEndLineNumber();

      if (targetRel) {
        const targetFileId = graphFileNodeId(
          this.repoId,
          this.branch,
          targetRel,
        );
        const moduleId = this.ensureModuleNode(relPath, "Module", targetRel, {
          resolvedPath: targetRel,
          specifier,
          isModule: true,
        });
        this.addEdge(relPath, fileId, moduleId, "IMPORTS", {
          specifier,
          resolvedPath: targetRel,
          targetFileId,
          lineStart,
          lineEnd,
        });
        this.addEdge(relPath, fileId, targetFileId, "IMPORTS", {
          specifier,
          resolvedPath: targetRel,
          lineStart,
          lineEnd,
        });

        if (testId) {
          this.addEdge(relPath, testId, targetFileId, "TESTS", {
            specifier,
            lineStart,
            lineEnd,
          });
        }

        for (const named of importDecl.getNamedImports()) {
          const importedName = named.getName();
          const targetEntities =
            this.entitiesByName
              .get(importedName)
              ?.filter((item) => item.relPath === targetRel) ?? [];
          if (testId && targetEntities.length > 0) {
            for (const target of targetEntities) {
              this.addEdge(relPath, testId, target.entity.id, "TESTS", {
                specifier,
                importedName,
              });
            }
          }
          // Resolve re-exported/barrel symbols via the source file exports.
          if (targetEntities.length === 0) {
            const targetFile = this.fileMap.get(targetRel);
            if (targetFile) {
              for (const exportDecl of targetFile.getExportDeclarations()) {
                if (!exportDecl.getModuleSpecifierValue()) continue;
                const targetNamed = exportDecl
                  .getNamedExports()
                  .some((item) => item.getName() === importedName);
                if (targetNamed) {
                  const reExportTarget = this.resolveModulePath(
                    exportDecl.getModuleSpecifierValue() as string,
                    targetRel,
                    exportDecl,
                  );
                  if (reExportTarget) {
                    const barrelCandidates =
                      this.entitiesByName
                        .get(importedName)
                        ?.filter((item) => item.relPath === reExportTarget) ??
                      [];
                    if (testId) {
                      for (const target of barrelCandidates) {
                        this.addEdge(
                          relPath,
                          testId,
                          target.entity.id,
                          "TESTS",
                          { specifier, importedName, via: targetRel },
                        );
                      }
                    }
                  }
                }
              }
            }
          }
        }
      } else {
        const targetType: GraphNodeType = specifier.startsWith(".")
          ? "Module"
          : "ExternalDep";
        const targetId = this.ensureModuleNode(relPath, targetType, specifier, {
          specifier,
          external: targetType === "ExternalDep",
        });
        this.addEdge(relPath, fileId, targetId, "IMPORTS", {
          specifier,
          resolvedPath: null,
          lineStart,
          lineEnd,
        });
      }
    }

    for (const exportDecl of sourceFile.getExportDeclarations()) {
      const specifier = exportDecl.getModuleSpecifierValue();
      const lineStart = exportDecl.getStartLineNumber();
      if (specifier) {
        const targetRel = this.resolveModulePath(
          specifier,
          relPath,
          exportDecl,
        );
        if (targetRel) {
          const targetFileId = graphFileNodeId(
            this.repoId,
            this.branch,
            targetRel,
          );
          this.addEdge(relPath, fileId, targetFileId, "REFERENCES", {
            specifier,
            resolvedPath: targetRel,
            reExport: true,
            lineStart,
          });
          for (const named of exportDecl.getNamedExports()) {
            const name = named.getName();
            const targetEntities =
              this.entitiesByName
                .get(name)
                ?.filter((item) => item.relPath === targetRel) ?? [];
            for (const target of targetEntities) {
              this.addEdge(relPath, fileId, target.entity.id, "EXPORTS", {
                specifier,
                reExport: true,
                name,
              });
            }
          }
          if (exportDecl.getNamedExports().length === 0) {
            // export * from ...
            this.addEdge(relPath, fileId, targetFileId, "EXPORTS", {
              specifier,
              reExportAll: true,
            });
          }
        }
      } else {
        for (const named of exportDecl.getNamedExports()) {
          const name = named.getName();
          const localCandidates =
            this.entitiesByName
              .get(name)
              ?.filter((item) => item.relPath === relPath) ?? [];
          for (const target of localCandidates) {
            this.addEdge(relPath, fileId, target.entity.id, "EXPORTS", {
              name,
              lineStart,
            });
          }
        }
      }
    }
  }

  private analyzeInheritance(relPath: string, sourceFile: SourceFile): void {
    for (const cls of sourceFile.getClasses()) {
      const classEntity = this.entityIdForDeclaration(cls);
      if (!classEntity) continue;

      const base = cls.getExtends();
      if (base) {
        const target = this.resolveEntityFromSymbol(base);
        if (target && target.id !== classEntity.id) {
          this.addEdge(relPath, classEntity.id, target.id, "EXTENDS", {
            lineStart: cls.getStartLineNumber(),
          });
        }
      }

      for (const implemented of cls.getImplements()) {
        const target = this.resolveEntityFromSymbol(implemented);
        if (target && target.id !== classEntity.id) {
          this.addEdge(relPath, classEntity.id, target.id, "IMPLEMENTS", {
            lineStart: cls.getStartLineNumber(),
          });
        }
      }
    }

    for (const iface of sourceFile.getInterfaces()) {
      const ifaceEntity = this.entityIdForDeclaration(iface);
      if (!ifaceEntity) continue;
      for (const base of iface.getExtends()) {
        const target = this.resolveEntityFromSymbol(base);
        if (target && target.id !== ifaceEntity.id) {
          this.addEdge(relPath, ifaceEntity.id, target.id, "EXTENDS", {
            lineStart: iface.getStartLineNumber(),
          });
        }
      }
    }
  }

  private analyzeCallsAndUsages(relPath: string, sourceFile: SourceFile): void {
    for (const callExpr of sourceFile.getDescendantsOfKind(
      SyntaxKind.CallExpression,
    )) {
      const expression = callExpr.getExpression();
      if (expression.getKind() === SyntaxKind.SuperKeyword) continue;
      const sourceId = this.enclosingSourceId(callExpr, relPath);
      const target = this.resolveEntityFromSymbol(expression);
      if (!target || target.id === sourceId) continue;
      this.addEdge(relPath, sourceId, target.id, "CALLS", {
        callee: expression.getText(),
        lineStart: callExpr.getStartLineNumber(),
        lineEnd: callExpr.getEndLineNumber(),
      });
    }

    for (const newExpr of sourceFile.getDescendantsOfKind(
      SyntaxKind.NewExpression,
    )) {
      const expression = newExpr.getExpression();
      const sourceId = this.enclosingSourceId(newExpr, relPath);
      const target = this.resolveEntityFromSymbol(expression);
      if (!target || target.id === sourceId) continue;
      this.addEdge(relPath, sourceId, target.id, "USES", {
        kind: "new",
        type: expression.getText(),
        lineStart: newExpr.getStartLineNumber(),
      });
    }

    for (const typeRef of sourceFile.getDescendantsOfKind(
      SyntaxKind.TypeReference,
    )) {
      const typeName = typeRef.getTypeName();
      const sourceId = this.enclosingSourceId(typeRef, relPath);
      const target = this.resolveEntityFromSymbol(typeName);
      if (!target || target.id === sourceId) continue;
      this.addEdge(relPath, sourceId, target.id, "USES", {
        kind: "type",
        type: typeName.getText(),
        lineStart: typeRef.getStartLineNumber(),
      });
    }

    // Cross-file identifier references that are not calls/new/type references.
    for (const identifier of sourceFile.getDescendantsOfKind(
      SyntaxKind.Identifier,
    )) {
      const parent = identifier.getParent();
      if (
        parent &&
        (MorphNode.isCallExpression(parent) ||
          MorphNode.isNewExpression(parent) ||
          MorphNode.isTypeReference(parent) ||
          MorphNode.isImportSpecifier(parent) ||
          MorphNode.isImportClause(parent) ||
          MorphNode.isExportSpecifier(parent) ||
          MorphNode.isPropertyAccessExpression(parent) ||
          MorphNode.isPropertyAssignment(parent) ||
          MorphNode.isPropertyDeclaration(parent) ||
          MorphNode.isMethodDeclaration(parent) ||
          MorphNode.isFunctionDeclaration(parent) ||
          MorphNode.isClassDeclaration(parent) ||
          MorphNode.isInterfaceDeclaration(parent) ||
          MorphNode.isTypeAliasDeclaration(parent) ||
          MorphNode.isEnumDeclaration(parent) ||
          MorphNode.isVariableDeclaration(parent) ||
          MorphNode.isParameterDeclaration(parent))
      ) {
        continue;
      }
      const target = this.resolveEntityFromSymbol(identifier);
      if (!target || target.relPath === relPath) continue;
      const sourceId = this.enclosingSourceId(identifier, relPath);
      if (target.id === sourceId) continue;
      this.addEdge(relPath, sourceId, target.id, "REFERENCES", {
        kind: "identifier",
        name: identifier.getText(),
        lineStart: identifier.getStartLineNumber(),
      });
    }
  }

  private analyzeDbOperations(relPath: string, sourceFile: SourceFile): void {
    for (const callExpr of sourceFile.getDescendantsOfKind(
      SyntaxKind.CallExpression,
    )) {
      const text = callExpr.getText();
      const operations = this.dbExtractor.extract(text);
      if (operations.length === 0) continue;
      const sourceId = this.enclosingSourceId(callExpr, relPath);
      const lineStart = callExpr.getStartLineNumber();
      const lineEnd = callExpr.getEndLineNumber();
      for (const operation of operations) {
        this.analysis.addDbOperation(relPath, {
          ...operation,
          sourceId,
          lineStart,
          lineEnd,
        });
      }
    }
  }

  async analyze(): Promise<ProjectGraphAnalysis> {
    this.addSourceFiles();
    this.buildEntityIndex();

    for (const [relPath, sourceFile] of this.fileMap) {
      this.analyzeImportsAndExports(relPath, sourceFile);
      this.analyzeInheritance(relPath, sourceFile);
      this.analyzeCallsAndUsages(relPath, sourceFile);
      this.analyzeDbOperations(relPath, sourceFile);
    }

    return this.analysis;
  }
}

export function analyzeProjectGraph(
  options: RelationshipDiscoveryOptions,
): Promise<ProjectGraphAnalysis> {
  return new RelationshipDiscovery(options).analyze();
}

export default {
  RelationshipDiscovery,
  ProjectGraphAnalysis,
  analyzeProjectGraph,
};
