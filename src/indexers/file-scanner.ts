/**
 * File Scanner Module
 * - Walks directory trees respecting .gitignore (root + nested .gitignore files)
 * - Applies custom security/noise exclusions via RepositoryDiscovery
 * - Filters by artifact types (code, test, config, schema, doc)
 * - Skips binary, oversized, minified, SVG/base64 files before/while reading
 * - Computes real SHA-256 file content hashes
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { RepositoryDiscovery, type ParsedRepo } from "./repository-discovery";

type IgnoreMatcher = ReturnType<RepositoryDiscovery["createGitignoreMatcher"]>;

interface GitignoreScope {
  baseDir: string;
  matcher: IgnoreMatcher;
}

export type FileArtifactType =
  "code" | "config" | "doc" | "test" | "build" | "schema" | "unknown";

export interface ScannedFile {
  filePath: string;
  relativePath: string;
  repoId: string;
  branch: string;
  artifactType: FileArtifactType;
  content: string;
  lineCount: number;
  sha256: string;
  sizeBytes?: number;
}

export interface ScannedProject {
  repo: ParsedRepo;
  files: ScannedFile[];
}

export interface FileScannerOptions {
  includeUnknownText?: boolean;
}

const CODE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export class FileScanner {
  private discovery: RepositoryDiscovery;
  private includeUnknownText: boolean;

  constructor(
    discovery: RepositoryDiscovery,
    options: FileScannerOptions = {},
  ) {
    this.discovery = discovery;
    this.includeUnknownText = options.includeUnknownText ?? false;
  }

  /**
   * Build list of `.gitignore` scopes for directories from repo root down to dirPath
   * (excluding the repo root itself, which RepositoryDiscovery already applies).
   */
  private initialGitignoreScopes(rootAbs: string): GitignoreScope[] {
    const repoRoot = this.discovery.getRepoRoot();
    const scopes: GitignoreScope[] = [];
    const relative = path.relative(repoRoot, rootAbs);

    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      let current = repoRoot;
      for (const segment of relative.split(path.sep)) {
        current = path.join(current, segment);
        this.pushGitignoreForDir(current, scopes);
      }
    } else if (path.resolve(rootAbs) !== repoRoot) {
      this.pushGitignoreForDir(rootAbs, scopes);
    }
    return scopes;
  }

  private pushGitignoreForDir(dir: string, scopes: GitignoreScope[]): void {
    const giPath = path.join(dir, ".gitignore");
    if (fs.existsSync(giPath) && fs.statSync(giPath).isFile()) {
      try {
        const rules = this.discovery.parseGitignore(
          fs.readFileSync(giPath, "utf8"),
        );
        scopes.push({
          baseDir: dir,
          matcher: this.discovery.createGitignoreMatcher(
            rules.map((r) => r.pattern),
          ),
        });
      } catch {
        // Ignore unreadable .gitignore
      }
    }
  }

  /**
   * Evaluate nested .gitignore precedence (outermost -> innermost, last match wins).
   */
  private isIgnoredByScopes(
    scopes: GitignoreScope[],
    targetPath: string,
    isDirectory: boolean,
  ): boolean {
    let ignored = false;
    for (const scope of scopes) {
      const rel = path.relative(scope.baseDir, targetPath);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
      const res = RepositoryDiscovery.safeIgnoreTest(
        scope.matcher,
        toPosix(rel),
        isDirectory,
      );
      if (res.ignored) ignored = true;
      else if (res.unignored) ignored = false;
    }
    return ignored;
  }

  /**
   * Scan a directory for all non-excluded text/source files, applying .gitignore
   * and custom security/size/binary/line-length heuristics.
   */
  async scanDirectory(
    dirPath: string,
    repoId: string,
    branch: string,
  ): Promise<ScannedFile[]> {
    const rootAbs = path.resolve(dirPath);
    const results: ScannedFile[] = [];
    if (!fs.existsSync(rootAbs)) return results;

    const maxBytes = this.discovery.getMaxFileSizeBytes();

    const walk = async (
      currentDir: string,
      scopes: GitignoreScope[],
    ): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(currentDir, {
          withFileTypes: true,
        });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const fullPath = path.join(currentDir, entry.name);

        if (entry.isDirectory()) {
          if (this.discovery.isExcludedDirectory(fullPath)) continue;
          if (this.isIgnoredByScopes(scopes, fullPath, true)) continue;
          const nextScopes = [...scopes];
          this.pushGitignoreForDir(fullPath, nextScopes);
          await walk(fullPath, nextScopes);
          continue;
        }

        if (!entry.isFile()) continue;

        if (entry.name === ".gitignore") continue;
        if (this.discovery.shouldExcludePath(fullPath)) continue;
        if (this.isIgnoredByScopes(scopes, fullPath, false)) continue;

        let stat: fs.Stats;
        try {
          stat = await fs.promises.stat(fullPath);
        } catch {
          continue;
        }
        if (stat.size > maxBytes || stat.size === 0) continue;

        let buffer: Buffer;
        try {
          buffer = await fs.promises.readFile(fullPath);
        } catch {
          continue;
        }

        // Fast binary check before decoding
        const probe = buffer.subarray(0, 8192);
        if (probe.includes(0)) continue;

        let content = buffer.toString("utf8");
        if (content.charCodeAt(0) === 0xfeff) {
          content = content.slice(1);
        }
        if (content.trim().length === 0) continue;

        if (this.discovery.getContentExclusionReason(content, stat.size)) {
          continue;
        }

        const artifactType = this.detectArtifactType(fullPath);
        if (artifactType === "unknown" && !this.includeUnknownText) {
          continue;
        }

        const relToRepo = path.relative(this.discovery.getRepoRoot(), fullPath);
        const relativePath = toPosix(
          relToRepo && !relToRepo.startsWith("..")
            ? relToRepo
            : path.relative(rootAbs, fullPath),
        );

        results.push({
          filePath: fullPath,
          relativePath,
          repoId,
          branch,
          artifactType,
          content,
          lineCount: content.split("\n").length,
          sha256: this.computeSha256(buffer),
          sizeBytes: stat.size,
        });
      }
    };

    await walk(rootAbs, this.initialGitignoreScopes(rootAbs));
    results.sort((a, b) => a.filePath.localeCompare(b.filePath));
    return results;
  }

  /**
   * Discover projects under a base directory and scan each with its own repoId/branch.
   */
  async scanProjects(basePath: string): Promise<ScannedProject[]> {
    const repos = await this.discovery.discoverRepos(basePath);
    const projects: ScannedProject[] = [];
    for (const repo of repos) {
      const scanner =
        path.resolve(repo.path) === path.resolve(this.discovery.getRepoRoot())
          ? this
          : new FileScanner(
              new RepositoryDiscovery(repo.path, [], {
                maxFileSizeBytes: this.discovery.getMaxFileSizeBytes(),
              }),
              { includeUnknownText: this.includeUnknownText },
            );
      const files = await scanner.scanDirectory(
        repo.path,
        repo.repoId,
        repo.branch,
      );
      projects.push({ repo, files });
    }
    return projects;
  }

  /**
   * Determine the artifact type of a file from filename and extension.
   */
  detectArtifactType(filePath: string): FileArtifactType {
    const ext = path.extname(filePath).toLowerCase();
    const basename = path.basename(filePath);
    const lowerBase = basename.toLowerCase();
    const segments = filePath.split(/[\\/]/);

    if (lowerBase === "dockerfile" || lowerBase.startsWith("dockerfile.")) {
      return "config";
    }
    if (
      lowerBase === ".env.example" ||
      lowerBase === ".env.sample" ||
      lowerBase === ".env.template"
    ) {
      return "config";
    }

    // Test files must be checked before generic code classification
    if (
      /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(basename) ||
      segments.includes("__tests__")
    ) {
      return "test";
    }

    if (ext === ".sql" || ext === ".prisma") {
      return "schema";
    }

    if (CODE_EXTENSIONS.has(ext)) {
      return "code";
    }

    if (
      ext === ".md" ||
      ext === ".mdx" ||
      ext === ".markdown" ||
      lowerBase.startsWith("readme") ||
      lowerBase.startsWith("license") ||
      lowerBase.startsWith("changelog")
    ) {
      return "doc";
    }

    if (
      [
        ".json",
        ".yaml",
        ".yml",
        ".toml",
        ".ini",
        ".cfg",
        ".conf",
        ".properties",
      ].includes(ext)
    ) {
      return "config";
    }

    if ([".min.js", ".min.css"].some((suffix) => lowerBase.endsWith(suffix))) {
      return "build";
    }

    return "unknown";
  }

  /**
   * Read file content as UTF-8 (strips BOM; returns "" on failure).
   */
  async readFileContent(filePath: string): Promise<string> {
    try {
      const raw = await fs.promises.readFile(filePath, "utf8");
      return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    } catch {
      return "";
    }
  }

  /**
   * Compute SHA-256 hex digest of file content.
   */
  computeSha256(content: string | Buffer): string {
    return createHash("sha256").update(content).digest("hex");
  }
}
