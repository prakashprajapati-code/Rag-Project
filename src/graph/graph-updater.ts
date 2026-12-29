/**
 * Graph Updater (Incremental Indexing & Stale-Edge Cleanup)
 *
 * Handles incremental graph updates during re-indexing:
 * - Atomically replaces file-scoped nodes/edges when a file changes
 * - Removes inbound edges that pointed to deleted symbols
 * - Removes stale graph data for deleted/renamed files
 * - Maintains graph consistency during concurrent queries
 */

import type { IndexChange, SqlClient } from "../indexers/incremental-indexer";
import { GraphBuilder } from "./graph-builder";
import type { ProjectGraphAnalysis } from "./relationship-discovery";

export type UpdateStatus =
  "up-to-date" | "updated" | "deleted" | "partially_updated";

export interface GraphUpdateResult {
  status: UpdateStatus;
  nodesWritten: number;
  edgesWritten: number;
}

export class GraphUpdater {
  constructor(private readonly analysis?: ProjectGraphAnalysis) {}

  async updateGraphForChange(
    change: IndexChange,
    dbClient: SqlClient,
  ): Promise<GraphUpdateResult> {
    if (!change || !dbClient?.query) {
      return { status: "up-to-date", nodesWritten: 0, edgesWritten: 0 };
    }
    const result = await new GraphBuilder(this.analysis).applyChanges(
      [change],
      dbClient,
    );
    return {
      status:
        change.changeType === "deleted"
          ? "deleted"
          : result.nodesWritten > 0 || result.edgesWritten > 0
            ? "updated"
            : "up-to-date",
      nodesWritten: result.nodesWritten,
      edgesWritten: result.edgesWritten,
    };
  }

  async batchUpdateGraph(
    changes: IndexChange[],
    dbClient: SqlClient,
  ): Promise<{
    statuses: UpdateStatus[];
    nodesWritten: number;
    edgesWritten: number;
  }> {
    if (!changes || changes.length === 0) {
      return { statuses: [], nodesWritten: 0, edgesWritten: 0 };
    }
    const result = await new GraphBuilder(this.analysis).applyChanges(
      changes,
      dbClient,
    );
    const statuses: UpdateStatus[] = changes.map((change) =>
      change.changeType === "deleted" ? "deleted" : "updated",
    );
    return {
      statuses,
      nodesWritten: result.nodesWritten,
      edgesWritten: result.edgesWritten,
    };
  }

  async cleanupStaleGraphEntries(
    repoId: string,
    branch: string,
    dbClient: SqlClient,
  ): Promise<{
    deletedNodes: number;
    deletedEdges: number;
  }> {
    if (!dbClient?.query) {
      return { deletedNodes: 0, deletedEdges: 0 };
    }

    try {
      // Delete edges whose source/target node is gone or whose file no longer
      // exists in chunks.
      const edgesResult = await dbClient.query(
        `DELETE FROM graph_edges e
         WHERE e.repo_id = $1 AND e.branch = $2
           AND (
             NOT EXISTS (
               SELECT 1 FROM graph_nodes n
               WHERE n.id = e.source_id AND n.repo_id = e.repo_id AND n.branch = e.branch
             )
             OR NOT EXISTS (
               SELECT 1 FROM graph_nodes n
               WHERE n.id = e.target_id AND n.repo_id = e.repo_id AND n.branch = e.branch
             )
             OR (
               e.file_path IS NOT NULL
               AND NOT EXISTS (
                 SELECT 1 FROM chunks c
                 WHERE c.repo_id = $1 AND c.branch = $2 AND c.file_path = e.file_path
               )
             )
           )
         RETURNING id`,
        [repoId, branch],
      );

      // Delete nodes for files that no longer exist in chunks.
      const nodesResult = await dbClient.query(
        `DELETE FROM graph_nodes n
         WHERE n.repo_id = $1 AND n.branch = $2
           AND n.file_path IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM chunks c
             WHERE c.repo_id = $1 AND c.branch = $2 AND c.file_path = n.file_path
           )
         RETURNING id`,
        [repoId, branch],
      );

      // Remove orphaned nodes (for example deleted DBTable placeholders) that
      // no longer participate in any edge or chunk file.
      const orphanResult = await dbClient.query(
        `DELETE FROM graph_nodes n
         WHERE n.repo_id = $1 AND n.branch = $2
           AND n.file_path IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM graph_edges e
             WHERE e.repo_id = $1 AND e.branch = $2
               AND (e.source_id = n.id OR e.target_id = n.id)
           )
         RETURNING id`,
        [repoId, branch],
      );

      return {
        deletedEdges: (edgesResult.rows ?? []).length,
        deletedNodes:
          (nodesResult.rows ?? []).length + (orphanResult.rows ?? []).length,
      };
    } catch (error) {
      console.error("Error cleaning up stale graph entries:", error);
      return { deletedNodes: 0, deletedEdges: 0 };
    }
  }
}

export async function updateGraphForChange(
  change: IndexChange,
  dbClient: SqlClient,
): Promise<UpdateStatus> {
  const result = await new GraphUpdater().updateGraphForChange(
    change,
    dbClient,
  );
  return result.status;
}

export async function batchUpdateGraph(
  changes: IndexChange[],
  dbClient: SqlClient,
): Promise<{
  statuses: UpdateStatus[];
  nodesWritten: number;
  edgesWritten: number;
}> {
  return new GraphUpdater().batchUpdateGraph(changes, dbClient);
}

export function getGraphCleanupPaths(changes: IndexChange[]): Set<string> {
  const paths = new Set<string>();
  for (const change of changes) {
    paths.add(change.filePath);
    if (
      change.changeType === "renamed" &&
      change.oldFilePath &&
      change.oldFilePath !== change.filePath
    ) {
      paths.add(change.oldFilePath);
    }
  }
  return paths;
}

export async function cleanupStaleGraphEntries(
  repoId: string,
  branch: string,
  dbClient: SqlClient,
): Promise<{
  deletedNodes: number;
  deletedEdges: number;
}> {
  return new GraphUpdater().cleanupStaleGraphEntries(repoId, branch, dbClient);
}

export default {
  GraphUpdater,
  updateGraphForChange,
  batchUpdateGraph,
  getGraphCleanupPaths,
  cleanupStaleGraphEntries,
};
