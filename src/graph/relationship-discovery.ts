/**
 * Relationship Discovery using ts-morph
 *
 * Discovers relationships between code entities using ts-morph's
 * TypeScript Compiler API for semantic resolution of imports, calls,
 * and other dependencies.
 */

import { SourceFile } from "ts-morph";

export interface DiscoveredRelationship {
  id: string;
  sourceEntity: string;
  sourceType: string;
  targetEntity: string;
  targetType: string;
  relationshipType: RelationshipType;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  metadata: Record<string, unknown>;
}

export type RelationshipType =
  | "IMPORTS"
  | "EXPORTS"
  | "DEFINES"
  | "CALLS"
  | "USES"
  | "IMPLEMENTS"
  | "EXTENDS"
  | "TESTS"
  | "REFERENCES"
  | "ROUTES_TO"
  | "READS_FROM"
  | "WRITES_TO";

// DB/ORM-specific relationship discovery
export function discoverReadsFrom(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const nodes: any[] = sourceFile.getDescendants?.() || [];

  for (const node of nodes) {
    if (node.getKindName?.() !== "CallExpression") continue;
    try {
      const callExpr: any = node;
      const expr: any = callExpr.getExpression();
      if (!expr) continue;

      // Look for DB table references in calls like db.query, prisma.user.findMany, etc.
      let calledEntity: string = "";
      if (expr.kind === "Identifier") {
        calledEntity = expr.getText?.() || "";
      } else if (expr.kind === "PropertyAccessExpression") {
        const obj: any = expr.getExpression();
        const prop: any = expr.getPropertyName;
        if (obj && prop) {
          calledEntity = `${obj.getText?.() || ""}.${prop.getText?.() || ""}`;
        }
      }

      // Filter for likely DB/table references
      const dbTablePatterns =
        /(?:db|prisma|sequelize|knex|dataSource)\.(?:query|find|findMany|findOne|select|insert|update|delete)/i;
      if (dbTablePatterns.test(calledEntity)) {
        // Extract table name from the call
        const tableMatch = calledEntity.match(
          /(?:db|prisma|sequelize|knex|dataSource)\.([a-zA-Z_][a-zA-Z0-9_]*)/i,
        );
        const tableName = tableMatch ? tableMatch[1] : calledEntity;

        if (tableName) {
          relationships.push({
            id: `readsfrom_${tableName}_${sourceFile.getFilePath()}`,
            sourceEntity: calledEntity,
            sourceType: "Function",
            targetEntity: tableName,
            targetType: "DBTable",
            relationshipType: "READS_FROM",
            filePath: sourceFile.getFilePath(),
            lineStart: callExpr.getStartLinePos?.().getLineNumber?.() ?? 0,
            lineEnd: callExpr.getEndLinePos?.().getLineNumber?.() ?? 0,
            metadata: { calledEntity },
          });
        }
      }
    } catch {
      // Ignore individual call expression errors
    }
  }

  return relationships;
}

export function discoverWritesTo(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const nodes: any[] = sourceFile.getDescendants?.() || [];

  for (const node of nodes) {
    if (node.getKindName?.() !== "CallExpression") continue;
    try {
      const callExpr: any = node;
      const expr: any = callExpr.getExpression();
      if (!expr) continue;

      let calledEntity: string = "";
      if (expr.kind === "Identifier") {
        calledEntity = expr.getText?.() || "";
      } else if (expr.kind === "PropertyAccessExpression") {
        const obj: any = expr.getExpression();
        const prop: any = expr.getPropertyName;
        if (obj && prop) {
          calledEntity = `${obj.getText?.() || ""}.${prop.getText?.() || ""}`;
        }
      }

      // Look for DB table write operations
      const dbWritePatterns =
        /(?:db|prisma|sequelize|knex|dataSource)\.(?:create|save|update|upsert|deleteFrom|insertInto)/i;
      if (dbWritePatterns.test(calledEntity)) {
        const tableMatch = calledEntity.match(
          /(?:db|prisma|sequelize|knex|dataSource)\.([a-zA-Z_][a-zA-Z0-9_]*)/i,
        );
        const tableName = tableMatch ? tableMatch[1] : calledEntity;

        if (tableName) {
          relationships.push({
            id: `writeto_${tableName}_${sourceFile.getFilePath()}`,
            sourceEntity: calledEntity,
            sourceType: "Function",
            targetEntity: tableName,
            targetType: "DBTable",
            relationshipType: "WRITES_TO",
            filePath: sourceFile.getFilePath(),
            lineStart: callExpr.getStartLinePos?.().getLineNumber?.() ?? 0,
            lineEnd: callExpr.getEndLinePos?.().getLineNumber?.() ?? 0,
            metadata: { calledEntity },
          });
        }
      }
    } catch {
      // Ignore individual call expression errors
    }
  }

  return relationships;
}

export interface RelationshipDiscoveryOptions {
  allowedTypes?: RelationshipType[];
  excludedTypes?: RelationshipType[];
  includeExternal?: boolean;
}

export function discoverImports(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const importDecls: any[] = sourceFile.getImportDeclarations?.();

  if (!importDecls) return relationships;

  for (const imp of importDecls) {
    try {
      const moduleName: string = imp.getModuleSpecifier?.getText?.() || "";
      const isTypeOnly: boolean = imp.isTypeOnly?.() ?? false;

      // Named imports
      const namedExports: any[] = imp.getNamedExports?.();
      if (namedExports) {
        for (const ne of namedExports) {
          const name: string = ne.getName;
          if (name) {
            relationships.push({
              id: `import_${name}_${sourceFile.getFilePath()}`,
              sourceEntity: name,
              sourceType: "Module",
              targetEntity: moduleName,
              targetType: "ExternalDep",
              relationshipType: "IMPORTS",
              filePath: sourceFile.getFilePath(),
              lineStart: ne.getStartLinePos?.().getLineNumber?.() ?? 0,
              lineEnd: ne.getEndLinePos?.().getLineNumber?.() ?? 0,
              metadata: { isTypeOnly },
            });
          }
        }
      }

      // Default import
      if (isTypeOnly === false) {
        relationships.push({
          id: `import_${moduleName}_${sourceFile.getFilePath()}`,
          sourceEntity: moduleName,
          sourceType: "Module",
          targetEntity: moduleName,
          targetType: "ExternalDep",
          relationshipType: "IMPORTS",
          filePath: sourceFile.getFilePath(),
          lineStart: imp.getStartLinePos?.().getLineNumber?.() ?? 0,
          lineEnd: imp.getEndLinePos?.().getLineNumber?.() ?? 0,
          metadata: { isTypeOnly },
        });
      }
    } catch {
      // Ignore errors for individual import declarations
    }
  }

  return relationships;
}

export function discoverCalls(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const nodes: any[] = sourceFile.getDescendants?.();

  if (!nodes) return relationships;

  for (const node of nodes) {
    if (node.getKindName?.() !== "CallExpression") continue;
    try {
      const callExpr: any = node;
      const expr: any = callExpr.getExpression();
      if (!expr) continue;

      let calledEntity: string = "";
      if (expr.kind === "Identifier") {
        calledEntity = expr.getText?.() || "";
      } else if (expr.kind === "PropertyAccessExpression") {
        const obj: any = expr.getExpression();
        const prop: any = expr.getPropertyName;
        if (obj && prop) {
          calledEntity = `${obj.getText?.() || ""}.${prop.getText?.() || ""}`;
        }
      }

      if (calledEntity) {
        relationships.push({
          id: `call_${calledEntity}_${sourceFile.getFilePath()}`,
          sourceEntity: calledEntity,
          sourceType: "Function",
          targetEntity: calledEntity,
          targetType: "Function",
          relationshipType: "CALLS",
          filePath: sourceFile.getFilePath(),
          lineStart: callExpr.getStartLinePos?.().getLineNumber?.() ?? 0,
          lineEnd: callExpr.getEndLinePos?.().getLineNumber?.() ?? 0,
          metadata: {},
        });
      }
    } catch {
      // Ignore individual call expression errors
    }
  }

  return relationships;
}

export function discoverUses(sourceFile: SourceFile): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const impDecls: any[] = sourceFile.getImportDeclarations?.();

  if (!impDecls) return relationships;

  for (const imp of impDecls) {
    const namedExports: any[] = imp.getNamedExports?.();
    if (!namedExports) continue;

    const moduleName: string = imp.getModuleSpecifier?.getText?.() || "";

    for (const ne of namedExports) {
      const exportName: string = ne.getName;
      if (!exportName) continue;

      // Check if symbol is used in file
      const allIds: any[] = sourceFile.getDescendants?.() || [];
      const usages: any[] = allIds.filter(
        (id: any) => id.getText?.() === exportName,
      );

      if (usages.length > 0) {
        relationships.push({
          id: `use_${exportName}_${sourceFile.getFilePath()}`,
          sourceEntity: exportName,
          sourceType: "Module",
          targetEntity: moduleName,
          targetType: "ExternalDep",
          relationshipType: "USES",
          filePath: sourceFile.getFilePath(),
          lineStart: usages[0].getStartLinePos?.().getLineNumber?.() ?? 0,
          lineEnd:
            usages[usages.length - 1].getEndLinePos?.().getLineNumber?.() ?? 0,
          metadata: { exportName, moduleName },
        });
      }
    }
  }

  return relationships;
}

export function discoverInheritance(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const nodes: any[] = sourceFile.getDescendants?.();

  if (!nodes) return relationships;

  for (const node of nodes) {
    if (node.getKindName?.() !== "ClassDeclaration") continue;
    try {
      const baseClasses: any[] = node.getBaseClasses?.() || [];
      for (const bc of baseClasses) {
        const baseName: string = bc.getName?.();
        if (baseName) {
          relationships.push({
            id: `extends_${baseName}_${node.getName?.()}_${sourceFile.getFilePath()}`,
            sourceEntity: node.getName?.() || "",
            sourceType: "Class",
            targetEntity: baseName,
            targetType: "Class",
            relationshipType: "EXTENDS",
            filePath: sourceFile.getFilePath(),
            lineStart: node.getStartLinePos?.().getLineNumber?.() ?? 0,
            lineEnd: node.getEndLinePos?.().getLineNumber?.() ?? 0,
            metadata: {},
          });
        }
      }
    } catch {
      // Ignore
    }
  }

  return relationships;
}

export function discoverRoutes(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const nodes: any[] = sourceFile.getDescendants?.();

  if (!nodes) return relationships;

  for (const node of nodes) {
    if (node.getKindName?.() !== "MethodDeclaration") continue;
    try {
      const decorators: any[] = node.getDecorators?.() || [];
      const hasRouteDecorator: boolean = decorators.some(
        (d: any) => d.getName?.() === "route",
      );

      if (hasRouteDecorator) {
        const methodName: string = node.getName?.() || "";
        relationships.push({
          id: `route_${methodName}_${sourceFile.getFilePath()}`,
          sourceEntity: methodName,
          sourceType: "APIRoute",
          targetEntity: "/",
          targetType: "String",
          relationshipType: "ROUTES_TO",
          filePath: sourceFile.getFilePath(),
          lineStart: node.getStartLinePos?.().getLineNumber?.() ?? 0,
          lineEnd: node.getEndLinePos?.().getLineNumber?.() ?? 0,
          metadata: { routePath: "/" },
        });
      }
    } catch {
      // Ignore
    }
  }

  return relationships;
}

/**
 * Discover EXPORTS relationships
 */
export function discoverExports(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const nodes: any[] = sourceFile.getDescendants?.() || [];

  for (const node of nodes) {
    if (node.getKindName?.() === "ExportDeclaration") {
      // Export declarations create edges to the exported entities
      const exportedNames: string[] = [];
      const symbol = node.getFirstDescendantByKind?.(163); // Identifier
      if (symbol && typeof symbol.getText === "function") {
        exportedNames.push(symbol.getText());
      }

      for (const name of exportedNames) {
        relationships.push({
          id: `exports_${name}_${sourceFile.getFilePath()}`,
          sourceEntity: name,
          sourceType: "Symbol",
          targetEntity: name,
          targetType: "Symbol",
          relationshipType: "EXPORTS",
          filePath: sourceFile.getFilePath(),
          lineStart: node.getStartLinePos?.().getLineNumber?.() ?? 0,
          lineEnd: node.getEndLinePos?.().getLineNumber?.() ?? 0,
          metadata: {},
        });
      }
    }
  }

  return relationships;
}

/**
 * Discover DEFINES relationships
 * Symbols define entities
 */
export function discoverDefines(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const nodes: any[] = sourceFile.getDescendants?.() || [];

  for (const node of nodes) {
    const kindName: string = node.getKindName?.();
    if (
      kindName === "FunctionDeclaration" ||
      kindName === "ClassDeclaration" ||
      kindName === "InterfaceDeclaration" ||
      kindName === "EnumDeclaration" ||
      kindName === "TypeAliasDeclaration"
    ) {
      const name: string | undefined = node.getName?.();
      if (name) {
        relationships.push({
          id: `defines_${name}_${sourceFile.getFilePath()}`,
          sourceEntity: name,
          sourceType: "Symbol",
          targetEntity: name,
          targetType: "Symbol",
          relationshipType: "DEFINES",
          filePath: sourceFile.getFilePath(),
          lineStart: node.getStartLinePos?.().getLineNumber?.() ?? 0,
          lineEnd: node.getEndLinePos?.().getLineNumber?.() ?? 0,
          metadata: {},
        });
      }
    }
  }

  return relationships;
}

/**
 * Discover TESTS relationships (test files reference code under test)
 */
export function discoverTests(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const filePath: string = sourceFile.getFilePath();

  // Check if this is a test file
  if (
    /__tests__|\/tests?\//.test(filePath) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(filePath)
  ) {
    const nodeName: string = "Test Suite";
    relationships.push({
      id: `tests_${filePath}`,
      sourceEntity: nodeName,
      sourceType: "Test",
      targetEntity: filePath,
      targetType: "File",
      relationshipType: "TESTS",
      filePath,
      lineStart: 1,
      lineEnd: 1,
      metadata: { testFile: filePath },
    });
  }

  return relationships;
}

/**
 * Discover REFERENCES relationships
 * References are imports that are used in code but not directly imported by name
 */
export function discoverReferences(
  sourceFile: SourceFile,
): DiscoveredRelationship[] {
  const relationships: DiscoveredRelationship[] = [];
  const impDecls: any[] = sourceFile.getImportDeclarations?.();

  if (!impDecls) return relationships;

  for (const imp of impDecls) {
    const namedExports: any[] = imp.getNamedExports?.();
    if (!namedExports) continue;

    const moduleName: string = imp.getModuleSpecifier?.getText?.() || "";

    for (const ne of namedExports) {
      const exportName: string = ne.getName;
      if (!exportName) continue;

      // Find usages of the export
      const allIds: any[] = sourceFile.getDescendants?.() || [];
      const usages: any[] = allIds.filter(
        (id: any) => id.getText?.() === exportName,
      );

      if (usages.length > 0) {
        relationships.push({
          id: `references_${exportName}_${moduleName}_${sourceFile.getFilePath()}`,
          sourceEntity: exportName,
          sourceType: "Import",
          targetEntity: moduleName,
          targetType: "ExternalDep",
          relationshipType: "REFERENCES",
          filePath: sourceFile.getFilePath(),
          lineStart: usages[0].getStartLinePos?.().getLineNumber?.() ?? 0,
          lineEnd:
            usages[usages.length - 1].getEndLinePos?.().getLineNumber?.() ?? 0,
          metadata: { exportName, moduleName },
        });
      }
    }
  }

  return relationships;
}

// Update discoverAllRelationships to include the new types
export function discoverAllRelationships(
  sourceFile: SourceFile,
  options: RelationshipDiscoveryOptions = {},
): DiscoveredRelationship[] {
  const { allowedTypes, excludedTypes } = options;
  const all: DiscoveredRelationship[] = [];

  all.push(...discoverImports(sourceFile));
  all.push(...discoverCalls(sourceFile));
  all.push(...discoverUses(sourceFile));
  all.push(...discoverInheritance(sourceFile));
  all.push(...discoverRoutes(sourceFile));
  all.push(...discoverExports(sourceFile));
  all.push(...discoverDefines(sourceFile));
  all.push(...discoverTests(sourceFile));
  all.push(...discoverReferences(sourceFile));
  all.push(...discoverReadsFrom(sourceFile));
  all.push(...discoverWritesTo(sourceFile));

  let filtered = all;
  if (allowedTypes && allowedTypes.length > 0) {
    filtered = filtered.filter((r: any) =>
      allowedTypes.includes(r.relationshipType),
    );
  }
  if (excludedTypes && excludedTypes.length > 0) {
    filtered = filtered.filter(
      (r: any) => !excludedTypes.includes(r.relationshipType),
    );
  }

  return filtered;
}

export default {
  discoverImports,
  discoverCalls,
  discoverUses,
  discoverInheritance,
  discoverRoutes,
  discoverExports,
  discoverDefines,
  discoverTests,
  discoverReferences,
  discoverAllRelationships,
};
