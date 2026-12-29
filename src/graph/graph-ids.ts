import { createHash } from "node:crypto";
import type { GraphNodeType } from "./types";

/**
 * Deterministic graph identifier helper. The same hash input always yields
 * the same id across full and incremental indexing runs.
 */
export function stableGraphId(prefix: string, parts: string[]): string {
  const hash = createHash("sha1").update(parts.join("|")).digest("hex");
  return `${prefix}_${hash}`;
}

export function graphNodeId(
  repoId: string,
  branch: string,
  nodeType: GraphNodeType,
  name: string,
  filePath: string | null = "",
): string {
  return stableGraphId("node", [
    repoId,
    branch,
    nodeType,
    name,
    filePath ?? "",
  ]);
}

export function graphFileNodeId(
  repoId: string,
  branch: string,
  filePath: string,
): string {
  return graphNodeId(repoId, branch, "File", filePath, filePath);
}

export function graphEdgeId(
  repoId: string,
  branch: string,
  sourceId: string,
  targetId: string,
  edgeType: string,
): string {
  return stableGraphId("edge", [repoId, branch, sourceId, targetId, edgeType]);
}
