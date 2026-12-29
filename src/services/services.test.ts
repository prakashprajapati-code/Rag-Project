import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectResolver } from "./project-resolver.service";
import { FileReaderService } from "./file-reader.service";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-rag-services-"));
  tempDirs.push(dir);
  return dir;
}

function writeConfig(
  dir: string,
  projects: Array<Record<string, unknown>>,
): string {
  const configPath = path.join(dir, "projects.config.json");
  fs.writeFileSync(configPath, JSON.stringify({ projects }, null, 2));
  return configPath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("ProjectResolver", () => {
  it("resolves the sole configured project when repoId is omitted", () => {
    const dir = makeTempDir();
    const root = path.join(dir, "app");
    fs.mkdirSync(root);
    const configPath = writeConfig(dir, [
      { repoId: "my-app", rootPath: root, branch: "dev" },
    ]);

    expect(new ProjectResolver(configPath).resolve()).toMatchObject({
      repoId: "my-app",
      branch: "dev",
    });
  });

  it("resolves the single auto-index project when several exist", () => {
    const dir = makeTempDir();
    const rootA = path.join(dir, "a");
    const rootB = path.join(dir, "b");
    fs.mkdirSync(rootA);
    fs.mkdirSync(rootB);
    const configPath = writeConfig(dir, [
      { repoId: "a", rootPath: rootA, autoIndexOnBoot: false },
      { repoId: "b", rootPath: rootB, autoIndexOnBoot: true },
    ]);

    expect(new ProjectResolver(configPath).resolve().repoId).toBe("b");
  });

  it("throws a clear error when the default is ambiguous", () => {
    const dir = makeTempDir();
    const rootA = path.join(dir, "a");
    const rootB = path.join(dir, "b");
    fs.mkdirSync(rootA);
    fs.mkdirSync(rootB);
    const configPath = writeConfig(dir, [
      { repoId: "a", rootPath: rootA },
      { repoId: "b", rootPath: rootB },
    ]);

    expect(() => new ProjectResolver(configPath).resolve()).toThrow(
      /Specify repoId.*a, b/,
    );
  });

  it("throws when an explicit repoId is not configured", () => {
    const dir = makeTempDir();
    const root = path.join(dir, "app");
    fs.mkdirSync(root);
    const configPath = writeConfig(dir, [{ repoId: "my-app", rootPath: root }]);

    expect(() => new ProjectResolver(configPath).resolve("missing")).toThrow(
      /Project missing not found/,
    );
  });
});

describe("FileReaderService", () => {
  it("reads line ranges from the configured default project", () => {
    const dir = makeTempDir();
    const root = path.join(dir, "custom-repo");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, "src.ts"), "one\ntwo\nthree\nfour\n");
    const configPath = writeConfig(dir, [
      { repoId: "custom-repo", rootPath: root },
    ]);
    const reader = new FileReaderService(new ProjectResolver(configPath));

    const result = reader.read({
      filePath: "src.ts",
      lineStart: 2,
      lineEnd: 3,
    });
    expect(result).toMatchObject({
      repoId: "custom-repo",
      content: "two\nthree",
      lineStart: 2,
      lineEnd: 3,
      totalLines: 5,
      truncated: false,
    });
  });

  it("rejects path traversal and absolute paths", () => {
    const dir = makeTempDir();
    const root = path.join(dir, "repo");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(dir, "secret.txt"), "secret");
    const configPath = writeConfig(dir, [{ repoId: "repo", rootPath: root }]);
    const reader = new FileReaderService(new ProjectResolver(configPath));

    expect(() => reader.read({ filePath: "../secret.txt" })).toThrow(
      /escapes project root/,
    );
    expect(() =>
      reader.read({ filePath: path.join(dir, "secret.txt") }),
    ).toThrow(/must be relative/);
  });

  it("rejects symlinks that escape the project root", () => {
    const dir = makeTempDir();
    const root = path.join(dir, "repo");
    fs.mkdirSync(root);
    const outside = path.join(dir, "secret.txt");
    fs.writeFileSync(outside, "secret");
    fs.symlinkSync(outside, path.join(root, "link.txt"));
    const configPath = writeConfig(dir, [{ repoId: "repo", rootPath: root }]);
    const reader = new FileReaderService(new ProjectResolver(configPath));

    expect(() => reader.read({ filePath: "link.txt" })).toThrow(
      /escapes project root/,
    );
  });

  it("truncates long files and validates line ranges", () => {
    const dir = makeTempDir();
    const root = path.join(dir, "repo");
    fs.mkdirSync(root);
    const lines = Array.from({ length: 600 }, (_, i) => `line ${i + 1}`);
    fs.writeFileSync(path.join(root, "big.txt"), lines.join("\n"));
    const configPath = writeConfig(dir, [{ repoId: "repo", rootPath: root }]);
    const reader = new FileReaderService(new ProjectResolver(configPath));

    const result = reader.read({ filePath: "big.txt" });
    expect(result.truncated).toBe(true);
    expect(result.lineCount).toBe(600);
    expect(result.content).toContain(
      "[Content truncated: 100 additional lines omitted]",
    );

    expect(() =>
      reader.read({ filePath: "big.txt", lineStart: 5, lineEnd: 2 }),
    ).toThrow(/lineStart must be less than or equal to lineEnd/);
  });
});
