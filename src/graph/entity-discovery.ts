/**
 * Entity Discovery using ts-morph
 *
 * Discovers code entities from indexed chunks using ts-morph's
 * TypeScript Compiler API for semantic symbol resolution.
 */

import { Project } from "ts-morph";

export interface DiscoveredEntity {
  id: string;
  name: string;
  type: EntityType;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  metadata: Record<string, unknown>;
}

export type EntityType =
  | "File"
  | "Function"
  | "Class"
  | "Method"
  | "Interface"
  | "Type"
  | "Enum"
  | "Variable"
  | "Module"
  | "APIRoute"
  | "DBTable"
  | "Config"
  | "Test"
  | "Doc"
  | "ExternalDep";

export async function discoverEntitiesFromFile(
  filePath: string,
  project: Project,
  options: { maxSymbols?: number } = {},
): Promise<DiscoveredEntity[]> {
  const { maxSymbols = 200 } = options;
  const sourceFile = project.getSourceFile(filePath);
  if (!sourceFile) return [];

  const entities: DiscoveredEntity[] = [];
  const nodes: any[] = sourceFile.getDescendants();

  for (const node of nodes) {
    if (entities.length >= maxSymbols) break;
    const kindName: string = node.getKindName();

    // Only include declaration kinds that have a name
    let name: string | undefined;
    if (typeof (node as any).getName === "function") {
      name = (node as any).getName();
    }

    if (!name) continue;

    let type: EntityType | null = null;
    switch (kindName) {
      case "FunctionDeclaration":
        type = "Function";
        break;
      case "ClassDeclaration":
        type = "Class";
        break;
      case "MethodDeclaration":
        type = "Method";
        break;
      case "InterfaceDeclaration":
        type = "Interface";
        break;
      case "TypeAliasDeclaration":
        type = "Type";
        break;
      case "EnumDeclaration":
        type = "Enum";
        break;
      case "VariableDeclaration":
        type = "Variable";
        break;
      default:
        continue;
    }

    // Get line numbers safely
    let startLine: number = 0;
    let endLine: number = 0;
    try {
      const startPos: any = (node as any).getStartLinePos?.();
      if (startPos && typeof startPos.getLineNumber === "function") {
        startLine = startPos.getLineNumber();
      }
      const endPos: any = (node as any).getEndLinePos?.();
      if (endPos && typeof endPos.getLineNumber === "function") {
        endLine = endPos.getLineNumber();
      }
    } catch {
      // Ignore line number errors
    }

    entities.push({
      id: `${type}_${name}_${filePath}_${startLine}`,
      name,
      type,
      filePath: sourceFile.getFilePath(),
      lineStart: startLine,
      lineEnd: endLine,
      metadata: {},
    });
  }

  return entities;
}

export default { discoverEntitiesFromFile };
