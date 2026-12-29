/**
 * Entity Discovery using ts-morph
 *
 * Discovers code entities from source files using the TypeScript Compiler API.
 */

import {
  Node as MorphNode,
  Project,
  SyntaxKind,
  type SourceFile,
} from "ts-morph";
import { graphNodeId } from "./graph-ids";
import type { GraphNodeRow, GraphNodeType } from "./types";

export interface DiscoveredEntity {
  id: string;
  name: string;
  type: GraphNodeType;
  filePath: string;
  symbolName: string;
  lineStart: number;
  lineEnd: number;
  exported: boolean;
  isDefaultExport: boolean;
  metadata: Record<string, unknown>;
}

export type EntityType = GraphNodeType;

export interface EntityDiscoveryOptions {
  repoId: string;
  branch: string;
  maxSymbols?: number;
}

function isExported(node: MorphNode): boolean {
  const candidate = node as MorphNode & {
    getModifiers?: () => MorphNode[];
    getVariableStatement?: () => MorphNode | undefined;
  };
  const modifiers = candidate.getModifiers?.() ?? [];
  if (modifiers.some((m) => m.getKind() === SyntaxKind.ExportKeyword)) {
    return true;
  }
  const parent = node.getParent();
  if (parent && MorphNode.isExportDeclaration(parent)) return true;
  const statement = candidate.getVariableStatement?.();
  if (statement) return isExported(statement);
  return false;
}

function isDefaultExport(node: MorphNode): boolean {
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

function isFunctionInitializer(node: MorphNode | undefined): boolean {
  return Boolean(
    node &&
    (MorphNode.isArrowFunction(node) || MorphNode.isFunctionExpression(node)),
  );
}

function lineRange(node: MorphNode): { lineStart: number; lineEnd: number } {
  return {
    lineStart: node.getStartLineNumber(),
    lineEnd: node.getEndLineNumber(),
  };
}

export class EntityDiscovery {
  private readonly repoId: string;
  private readonly branch: string;
  private readonly maxSymbols: number;

  constructor(options: EntityDiscoveryOptions) {
    this.repoId = options.repoId;
    this.branch = options.branch;
    this.maxSymbols = options.maxSymbols ?? 2000;
  }

  private makeEntity(params: {
    name: string;
    type: GraphNodeType;
    filePath: string;
    symbolName?: string;
    node: MorphNode;
    exported?: boolean;
    isDefaultExport?: boolean;
    metadata?: Record<string, unknown>;
  }): DiscoveredEntity {
    const range = lineRange(params.node);
    return {
      id: graphNodeId(
        this.repoId,
        this.branch,
        params.type,
        params.name,
        params.filePath,
      ),
      name: params.name,
      type: params.type,
      filePath: params.filePath,
      symbolName: params.symbolName ?? params.name,
      lineStart: range.lineStart,
      lineEnd: range.lineEnd,
      exported: params.exported ?? false,
      isDefaultExport: params.isDefaultExport ?? false,
      metadata: params.metadata ?? {},
    };
  }

  discoverFromSourceFile(
    sourceFile: SourceFile,
    relativePath?: string,
  ): DiscoveredEntity[] {
    const filePath =
      relativePath ??
      sourceFile.getFilePath().replace(/\\/g, "/").replace(/^\/+/, "");
    const entities: DiscoveredEntity[] = [];

    for (const fn of sourceFile.getFunctions()) {
      if (entities.length >= this.maxSymbols) return entities;
      const name = fn.getName();
      if (!name) continue;
      entities.push(
        this.makeEntity({
          name,
          type: "Function",
          filePath,
          node: fn,
          exported: isExported(fn),
          isDefaultExport: isDefaultExport(fn),
          metadata: {
            kind: "function",
            parameters: fn.getParameters().map((p) => p.getName()),
            returnType: fn.getReturnTypeNode()?.getText() ?? null,
          },
        }),
      );
    }

    for (const cls of sourceFile.getClasses()) {
      if (entities.length >= this.maxSymbols) return entities;
      const name = cls.getName();
      if (name) {
        entities.push(
          this.makeEntity({
            name,
            type: "Class",
            filePath,
            node: cls,
            exported: isExported(cls),
            isDefaultExport: isDefaultExport(cls),
            metadata: {
              kind: "class",
              extends: cls.getExtends()?.getText() ?? null,
              implements: cls.getImplements().map((i) => i.getText()),
            },
          }),
        );
      }

      for (const method of cls.getMethods()) {
        if (entities.length >= this.maxSymbols) return entities;
        const methodName = method.getName();
        entities.push(
          this.makeEntity({
            name: methodName,
            type: "Method",
            filePath,
            symbolName: name ? `${name}.${methodName}` : methodName,
            node: method,
            exported: isExported(cls),
            metadata: {
              kind: "method",
              parentClass: name ?? null,
              parameters: method.getParameters().map((p) => p.getName()),
              returnType: method.getReturnTypeNode()?.getText() ?? null,
            },
          }),
        );
      }

      for (const property of cls.getProperties()) {
        if (entities.length >= this.maxSymbols) return entities;
        if (!isFunctionInitializer(property.getInitializer())) continue;
        const propertyName = property.getName();
        entities.push(
          this.makeEntity({
            name: propertyName,
            type: "Method",
            filePath,
            symbolName: name ? `${name}.${propertyName}` : propertyName,
            node: property,
            exported: isExported(cls),
            metadata: {
              kind: "method",
              parentClass: name ?? null,
              arrowProperty: true,
            },
          }),
        );
      }
    }

    for (const iface of sourceFile.getInterfaces()) {
      if (entities.length >= this.maxSymbols) return entities;
      entities.push(
        this.makeEntity({
          name: iface.getName(),
          type: "Interface",
          filePath,
          node: iface,
          exported: isExported(iface),
          isDefaultExport: isDefaultExport(iface),
          metadata: { kind: "interface" },
        }),
      );
    }

    for (const alias of sourceFile.getTypeAliases()) {
      if (entities.length >= this.maxSymbols) return entities;
      entities.push(
        this.makeEntity({
          name: alias.getName(),
          type: "Type",
          filePath,
          node: alias,
          exported: isExported(alias),
          metadata: { kind: "type" },
        }),
      );
    }

    for (const enumDecl of sourceFile.getEnums()) {
      if (entities.length >= this.maxSymbols) return entities;
      entities.push(
        this.makeEntity({
          name: enumDecl.getName(),
          type: "Enum",
          filePath,
          node: enumDecl,
          exported: isExported(enumDecl),
          metadata: { kind: "enum" },
        }),
      );
    }

    for (const statement of sourceFile.getVariableStatements()) {
      const exported = isExported(statement);
      for (const declaration of statement.getDeclarations()) {
        if (entities.length >= this.maxSymbols) return entities;
        if (!MorphNode.isIdentifier(declaration.getNameNode())) continue;
        const name = declaration.getName();
        const isFunction = isFunctionInitializer(declaration.getInitializer());
        entities.push(
          this.makeEntity({
            name,
            type: isFunction ? "Function" : "Variable",
            filePath,
            node: declaration,
            exported,
            metadata: {
              kind: isFunction ? "function" : "variable",
            },
          }),
        );
      }
    }

    return entities;
  }
}

/**
 * Legacy function wrapper retained for compatibility.
 */
export async function discoverEntitiesFromFile(
  filePath: string,
  project: Project,
  options: { maxSymbols?: number; repoId?: string; branch?: string } = {},
): Promise<DiscoveredEntity[]> {
  const sourceFile = project.getSourceFile(filePath);
  if (!sourceFile) return [];
  return new EntityDiscovery({
    repoId: options.repoId ?? "default",
    branch: options.branch ?? "main",
    maxSymbols: options.maxSymbols,
  }).discoverFromSourceFile(sourceFile);
}

export function entityToNodeRow(
  entity: DiscoveredEntity,
  repoId: string,
  branch: string,
): GraphNodeRow {
  return {
    id: entity.id,
    repoId,
    branch,
    nodeType: entity.type,
    name: entity.name,
    filePath: entity.filePath,
    symbolName: entity.symbolName,
    lineStart: entity.lineStart,
    lineEnd: entity.lineEnd,
    metadata: {
      exported: entity.exported,
      isDefaultExport: entity.isDefaultExport,
      ...entity.metadata,
    },
  };
}

export default { EntityDiscovery, discoverEntitiesFromFile };
