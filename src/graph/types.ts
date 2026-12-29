/**
 * Shared knowledge graph row/type definitions.
 */

export type GraphNodeType =
  | "File"
  | "Function"
  | "Class"
  | "Method"
  | "Interface"
  | "Type"
  | "Enum"
  | "Variable"
  | "Module"
  | "Service"
  | "APIRoute"
  | "DBTable"
  | "Config"
  | "Test"
  | "Doc"
  | "ExternalDep";

export type GraphEdgeType =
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

export interface GraphNodeRow {
  id: string;
  repoId: string;
  branch: string;
  nodeType: GraphNodeType;
  name: string;
  filePath: string | null;
  symbolName: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  metadata: Record<string, unknown>;
}

export interface GraphEdgeRow {
  id: string;
  repoId: string;
  branch: string;
  sourceId: string;
  targetId: string;
  edgeType: GraphEdgeType;
  filePath: string | null;
  metadata: Record<string, unknown>;
}

export interface GraphBuildResult {
  nodes: GraphNodeRow[];
  edges: GraphEdgeRow[];
}

export interface GraphApplyResult {
  nodesWritten: number;
  edgesWritten: number;
}

export function graphNodeKey(node: GraphNodeRow): string {
  return `${node.repoId}|${node.branch}|${node.nodeType}|${node.name}|${node.filePath ?? ""}`;
}

export function graphEdgeKey(edge: GraphEdgeRow): string {
  return `${edge.repoId}|${edge.branch}|${edge.sourceId}|${edge.targetId}|${edge.edgeType}`;
}
