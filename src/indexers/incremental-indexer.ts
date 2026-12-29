/**
 * Incremental Indexer Module
 * - SHA-256 content hashing (per file and per chunk)
 * - Detects added, modified, renamed, and deleted files
 * - Transactional/atomic PostgreSQL index updates
 * - Upserts chunks by stable id and removes stale chunks on modification
 */

import { createHash } from "node:crypto";
import * as path from "node:path";

export type ChangeType = "added" | "modified" | "renamed" | "deleted";

export interface ChunkHashEntry {
  chunkHash: string;
  repoId: string;
  branch: string;
  filePath: string;
  lineRange: [number, number];
  symbolName: string | null;
  embeddingModel: string;
  dimensions: number;
}

export interface IndexableChunk {
  id?: string;
  chunkHash: string;
  content: string;
  symbolName?: string | null;
  symbolType?: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  artifactType?: string;
  framework?: string | null;
  language?: string | null;
  apiRoute?: string | null;
  dbTable?: string | null;
  dbColumn?: string | null;
  configKey?: string | null;
  permissions?: string[];
  tokenCount?: number;
  keyImports?: string[];
  apiMethod?: string | null;
  apiHandler?: string | null;
  routeMiddlewares?: string[];
  embeddingModel?: string | null;
  embeddingDimensions?: number | null;
  embedding?: number[] | string | null;
}

export interface IndexChange {
  changeType: ChangeType;
  filePath: string;
  oldFilePath?: string;
  newChunkHashes: string[];
  oldChunkHashes: string[];
  repoId: string;
  branch: string;
  newChunks?: IndexableChunk[];
  contentHash?: string;
}

export interface DetectChangesOptions {
  previousChunkHashes?: Map<string, string[]>;
  newChunks?: Map<string, IndexableChunk[]>;
}

export interface SqlQueryResult {
  rows?: unknown[];
  rowCount?: number | null;
}

export interface SqlClient {
  query(sql: string, params?: unknown[]): Promise<SqlQueryResult>;
  connect?: () => Promise<SqlClient & { release?: () => void }>;
}

export class IncrementalIndexer {
  private contentHashes: Map<string, string> = new Map(); // filePath -> sha256

  /**
   * Compute SHA-256 hash of file content.
   */
  computeFileHash(content: string): string {
    return createHash("sha256").update(content).digest("hex");
  }

  /**
   * Compute SHA-256 hash of a chunk.
   */
  computeChunkHash(content: string): string {
    return createHash("sha256").update(content).digest("hex");
  }

  /**
   * Detect added, modified, renamed and deleted files between two snapshots.
   *
   * Renames are detected first by identical content hash, then by a unique
   * identical basename for modified renames (e.g. moved to another folder).
   */
  detectChanges(
    previousFiles: Map<string, string>, // filePath -> contentHash
    currentFiles: Map<string, string>, // filePath -> contentHash
    repoId: string,
    branch: string,
    options: DetectChangesOptions = {},
  ): IndexChange[] {
    const added: string[] = [];
    const modified: string[] = [];
    const deleted: string[] = [];
    const renamedPairs: Array<{ oldPath: string; newPath: string }> = [];

    for (const [filePath, currentHash] of currentFiles) {
      const previousHash = previousFiles.get(filePath);
      if (previousHash === undefined) {
        added.push(filePath);
      } else if (previousHash !== currentHash) {
        modified.push(filePath);
      }
    }

    for (const filePath of previousFiles.keys()) {
      if (!currentFiles.has(filePath)) {
        deleted.push(filePath);
      }
    }

    // Pass 1: exact content match between deleted and added files.
    const remainingAdded = [...added];
    const remainingDeleted: string[] = [];
    for (const delPath of deleted) {
      const delHash = previousFiles.get(delPath);
      const matchIndex = remainingAdded.findIndex(
        (newPath) =>
          delHash !== undefined && currentFiles.get(newPath) === delHash,
      );
      if (matchIndex !== -1) {
        const newPath = remainingAdded[matchIndex];
        renamedPairs.push({ oldPath: delPath, newPath });
        remainingAdded.splice(matchIndex, 1);
      } else {
        remainingDeleted.push(delPath);
      }
    }

    // Pass 2: same basename (move/rename with edits) when unambiguous.
    const finalDeleted: string[] = [];
    const finalAdded = [...remainingAdded];
    for (const oldPath of remainingDeleted) {
      const oldBase = path.basename(oldPath);
      const candidates = finalAdded.filter(
        (newPath) => path.basename(newPath) === oldBase,
      );
      const oldBaseCount = remainingDeleted.filter(
        (p) => path.basename(p) === oldBase,
      ).length;
      if (candidates.length === 1 && oldBaseCount === 1) {
        const newPath = candidates[0];
        renamedPairs.push({ oldPath, newPath });
        const idx = finalAdded.indexOf(newPath);
        if (idx !== -1) finalAdded.splice(idx, 1);
      } else {
        finalDeleted.push(oldPath);
      }
    }

    const changes: IndexChange[] = [];

    for (const filePath of finalAdded) {
      const newChunks = options.newChunks?.get(filePath) ?? [];
      changes.push({
        changeType: "added",
        filePath,
        newChunkHashes: newChunks.map((chunk) => chunk.chunkHash),
        oldChunkHashes: [],
        repoId,
        branch,
        newChunks,
        contentHash: currentFiles.get(filePath),
      });
    }

    for (const filePath of modified) {
      const newChunks = options.newChunks?.get(filePath) ?? [];
      changes.push({
        changeType: "modified",
        filePath,
        newChunkHashes: newChunks.map((chunk) => chunk.chunkHash),
        oldChunkHashes: options.previousChunkHashes?.get(filePath) ?? [],
        repoId,
        branch,
        newChunks,
        contentHash: currentFiles.get(filePath),
      });
    }

    for (const filePath of finalDeleted) {
      changes.push({
        changeType: "deleted",
        filePath,
        newChunkHashes: [],
        oldChunkHashes: options.previousChunkHashes?.get(filePath) ?? [],
        repoId,
        branch,
      });
    }

    for (const { oldPath, newPath } of renamedPairs) {
      const newChunks = options.newChunks?.get(newPath) ?? [];
      changes.push({
        changeType: "renamed",
        filePath: newPath,
        oldFilePath: oldPath,
        newChunkHashes: newChunks.map((chunk) => chunk.chunkHash),
        oldChunkHashes: options.previousChunkHashes?.get(oldPath) ?? [],
        repoId,
        branch,
        newChunks,
        contentHash: currentFiles.get(newPath),
      });
    }

    return changes;
  }

  /**
   * Apply index changes atomically. When given a Pool (with connect()) a
   * dedicated client and BEGIN/COMMIT/ROLLBACK transaction is used; a raw
   * client is also wrapped in a transaction on the same connection.
   */
  async applyChanges(changes: IndexChange[], dbClient: unknown): Promise<void> {
    const candidate = dbClient as SqlClient;
    if (
      !candidate ||
      (typeof candidate.query !== "function" &&
        typeof candidate.connect !== "function")
    ) {
      throw new Error("applyChanges requires a database client with query()");
    }

    const pooled: SqlClient & { release?: () => void } =
      typeof candidate.connect === "function"
        ? await candidate.connect()
        : candidate;
    const released = pooled !== candidate;

    try {
      await pooled.query("BEGIN");
      try {
        for (const change of changes) {
          switch (change.changeType) {
            case "added":
              await this.handleAdded(change, pooled);
              break;
            case "modified":
              await this.handleModified(change, pooled);
              break;
            case "deleted":
              await this.handleDeleted(change, pooled);
              break;
            case "renamed":
              await this.handleRenamed(change, pooled);
              break;
          }
        }
        await pooled.query("COMMIT");
      } catch (error) {
        try {
          await pooled.query("ROLLBACK");
        } catch {
          // Preserve original error.
        }
        throw error;
      }
    } finally {
      if (released && typeof pooled.release === "function") {
        pooled.release();
      }
    }
  }

  private async handleAdded(change: IndexChange, db: SqlClient): Promise<void> {
    for (const [index, chunk] of (change.newChunks ?? []).entries()) {
      await this.upsertChunk(change, chunk, index, db, change.filePath);
    }
    await this.upsertIndexedFile(change, db);
  }

  private async handleModified(
    change: IndexChange,
    db: SqlClient,
  ): Promise<void> {
    const newChunks = change.newChunks ?? [];
    const newHashes = newChunks.map((chunk) => chunk.chunkHash);

    if (newHashes.length === 0) {
      await db.query(
        "DELETE FROM chunks WHERE repo_id = $1 AND branch = $2 AND file_path = $3",
        [change.repoId, change.branch, change.filePath],
      );
    } else {
      // Keep unchanged chunk_hash rows (and their embeddings), remove stale ones.
      await db.query(
        `DELETE FROM chunks
         WHERE repo_id = $1 AND branch = $2 AND file_path = $3
           AND NOT (chunk_hash = ANY($4::text[]))`,
        [change.repoId, change.branch, change.filePath, newHashes],
      );
      for (const [index, chunk] of newChunks.entries()) {
        await this.upsertChunk(change, chunk, index, db, change.filePath);
      }
    }
    await this.upsertIndexedFile(change, db);
  }

  private async handleDeleted(
    change: IndexChange,
    db: SqlClient,
  ): Promise<void> {
    await db.query(
      "DELETE FROM chunks WHERE repo_id = $1 AND branch = $2 AND file_path = $3",
      [change.repoId, change.branch, change.filePath],
    );
    await db.query(
      "DELETE FROM indexed_files WHERE repo_id = $1 AND branch = $2 AND file_path = $3",
      [change.repoId, change.branch, change.filePath],
    );
  }

  private async handleRenamed(
    change: IndexChange,
    db: SqlClient,
  ): Promise<void> {
    const oldPath = change.oldFilePath ?? change.filePath;
    const newChunks = change.newChunks ?? [];

    if (newChunks.length === 0) {
      await db.query(
        `UPDATE chunks SET file_path = $4, updated_at = NOW()
         WHERE repo_id = $1 AND branch = $2 AND file_path = $3`,
        [change.repoId, change.branch, oldPath, change.filePath],
      );
      if (oldPath !== change.filePath) {
        await db.query(
          `UPDATE indexed_files SET file_path = $4, content_hash = COALESCE($5, content_hash), updated_at = NOW()
           WHERE repo_id = $1 AND branch = $2 AND file_path = $3`,
          [
            change.repoId,
            change.branch,
            oldPath,
            change.filePath,
            change.contentHash ?? null,
          ],
        );
      } else {
        await this.upsertIndexedFile(change, db);
      }
      return;
    }

    if (oldPath !== change.filePath) {
      await db.query(
        "DELETE FROM chunks WHERE repo_id = $1 AND branch = $2 AND file_path = $3",
        [change.repoId, change.branch, oldPath],
      );
      await db.query(
        "DELETE FROM indexed_files WHERE repo_id = $1 AND branch = $2 AND file_path = $3",
        [change.repoId, change.branch, oldPath],
      );
    }
    for (const [index, chunk] of newChunks.entries()) {
      await this.upsertChunk(change, chunk, index, db, change.filePath);
    }
    await this.upsertIndexedFile(change, db);
  }

  private async upsertIndexedFile(
    change: IndexChange,
    db: SqlClient,
  ): Promise<void> {
    if (!change.contentHash) return;
    await db.query(
      `INSERT INTO indexed_files (repo_id, branch, file_path, content_hash, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (repo_id, branch, file_path) DO UPDATE SET
         content_hash = EXCLUDED.content_hash,
         updated_at = NOW()`,
      [change.repoId, change.branch, change.filePath, change.contentHash],
    );
  }

  private async upsertChunk(
    change: IndexChange,
    chunk: IndexableChunk,
    index: number,
    db: SqlClient,
    filePath: string,
  ): Promise<void> {
    const embedding =
      chunk.embedding == null
        ? null
        : typeof chunk.embedding === "string"
          ? chunk.embedding
          : JSON.stringify(chunk.embedding);
    const embeddingDimensions =
      chunk.embeddingDimensions ??
      (Array.isArray(chunk.embedding) ? chunk.embedding.length : null);
    const id =
      chunk.id ??
      `${change.repoId}:${change.branch}:${filePath}:${chunk.chunkHash}:${index}`;
    const permissions = chunk.permissions ?? [];

    await db.query(
      `INSERT INTO chunks (
         id, repo_id, branch, file_path, chunk_hash, content,
         symbol_name, symbol_type, line_start, line_end, artifact_type,
         framework, language, api_route, db_table, db_column, config_key,
         permissions, token_count, embedding_model, embedding_dimensions,
         embedding, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11,
         $12, $13, $14, $15, $16, $17,
         $18, $19, $20, $21,
         $22, NOW()
       )
       ON CONFLICT (id) DO UPDATE SET
         repo_id = EXCLUDED.repo_id,
         branch = EXCLUDED.branch,
         file_path = EXCLUDED.file_path,
         chunk_hash = EXCLUDED.chunk_hash,
         content = EXCLUDED.content,
         symbol_name = EXCLUDED.symbol_name,
         symbol_type = EXCLUDED.symbol_type,
         line_start = EXCLUDED.line_start,
         line_end = EXCLUDED.line_end,
         artifact_type = EXCLUDED.artifact_type,
         framework = EXCLUDED.framework,
         language = EXCLUDED.language,
         api_route = EXCLUDED.api_route,
         db_table = EXCLUDED.db_table,
         db_column = EXCLUDED.db_column,
         config_key = EXCLUDED.config_key,
         permissions = EXCLUDED.permissions,
         token_count = EXCLUDED.token_count,
         embedding_model = EXCLUDED.embedding_model,
         embedding_dimensions = EXCLUDED.embedding_dimensions,
         embedding = EXCLUDED.embedding,
         updated_at = NOW()`,
      [
        id,
        change.repoId,
        change.branch,
        filePath,
        chunk.chunkHash,
        chunk.content,
        chunk.symbolName ?? null,
        chunk.symbolType ?? null,
        chunk.lineStart ?? null,
        chunk.lineEnd ?? null,
        chunk.artifactType ?? "code",
        chunk.framework ?? null,
        chunk.language ?? null,
        chunk.apiRoute ?? null,
        chunk.dbTable ?? null,
        chunk.dbColumn ?? null,
        chunk.configKey ?? null,
        permissions,
        chunk.tokenCount ?? 0,
        chunk.embeddingModel ?? null,
        embeddingDimensions,
        embedding,
      ],
    );
  }
}
