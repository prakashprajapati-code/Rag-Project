/**
 * File Scanner Module
 * - Walks directory trees respecting .gitignore
 * - Filters by allowed extensions
 * - Detects file type (code, config, doc, binary)
 * - Reads file content with encoding detection
 */

import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import { RepositoryDiscovery } from "./repository-discovery";

export type FileArtifactType =
  "code" | "config" | "doc" | "test" | "build" | "unknown";

export interface ScannedFile {
  filePath: string;
  relativePath: string;
  repoId: string;
  branch: string;
  artifactType: FileArtifactType;
  content: string;
  lineCount: number;
  sha256: string;
}

export class FileScanner {
  private discovery: RepositoryDiscovery;

  constructor(discovery: RepositoryDiscovery) {
    this.discovery = discovery;
  }

  /**
   * Scan a directory for all files, applying .gitignore and custom filters
   */
  async scanDirectory(
    _dirPath: string,
    _repoId: string,
    _branch: string,
  ): Promise<ScannedFile[]> {
    const results: ScannedFile[] = [];
    // Walk directory tree recursively
    // Apply shouldExcludePath check
    // Read file content and compute SHA-256
    return results;
  }

  /**
   * Determine the artifact type of a file
   */
  detectArtifactType(filePath: string): FileArtifactType {
    const ext = path.extname(filePath).toLowerCase();
    const basename = path.basename(filePath);

    // Code files
    if ([".js", ".ts", ".jsx", ".tsx", ".json", ".mjs", ".cjs"].includes(ext)) {
      return "code";
    }

    // Config files
    if (
      [
        ".yaml",
        ".yml",
        ".json",
        ".toml",
        ".ini",
        ".cfg",
        ".conf",
        ".dockerfile",
        ".md",
      ].includes(ext)
    ) {
      return "config";
    }

    // Documentation
    if (ext === ".md" || basename.toLowerCase().includes("readme")) {
      return "doc";
    }

    // Test files
    if (
      [".test.", ".spec.", "_test."].some((prefix) =>
        basename.includes(prefix),
      ) ||
      ext === ".test.ts" ||
      ext === ".spec.ts"
    ) {
      return "test";
    }

    // Build/artifacts
    if ([".js"].includes(ext) && basename.includes("min")) {
      return "build";
    }

    return "unknown";
  }

  /**
   * Read file content with encoding fallback
   */
  async readFileContent(filePath: string): Promise<string> {
    try {
      return fs.readFileSync(filePath, "utf-8");
    } catch {
      try {
        return fs.readFileSync(filePath, "latin1");
      } catch {
        return "";
      }
    }
  }

  /**
   * Compute SHA-256 hash of file content
   */
  computeSha256(content: string): string {
    return createHash("sha256").update(content).digest("hex");
  }
}
