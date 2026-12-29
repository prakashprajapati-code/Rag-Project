import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RepositoryDiscovery } from "./repository-discovery";
import { FileScanner } from "./file-scanner";
import { LanguageDetector } from "./language-detector";
import { FrameworkDetector } from "./framework-detector";
import { AstParser } from "./ast-parser";
import { TsSemanticExtractor } from "./ts-semantic-extractor";
import { Chunker, type ChunkMetadata } from "./chunker";
import { NonCodeExtractors } from "./non-code-extractors";
import {
  IncrementalIndexer,
  type IndexableChunk,
  type SqlClient,
} from "./incremental-indexer";
import { countTokens } from "./token-counter";
import {
  runPipeline,
  parseCliArgs,
  ProgressReporter,
  formatDuration,
} from "./pipeline";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ai-rag-indexers-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(root: string, rel: string, content: string | Buffer): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M1 repository discovery, filtering and monorepo helpers", () => {
  it("scans .gitignore-aware files and excludes secrets, lockfiles, minified, SVG, base64 and oversized lines", async () => {
    const repo = makeTempDir("ai-rag-scan-");
    writeFile(repo, ".gitignore", "ignored/\n*.log\n");
    writeFile(repo, "package.json", JSON.stringify({ name: "demo" }));
    writeFile(repo, "package-lock.json", "{}");
    writeFile(repo, ".env", "SECRET_TOKEN=abc123");
    writeFile(
      repo,
      ".env.example",
      "PORT=3000\nDATABASE_URL=postgres://localhost/db",
    );
    writeFile(repo, "src/index.ts", "export const value = 1;\n");
    writeFile(repo, "src/bundle.min.js", "var a=1;");
    writeFile(repo, "assets/logo.svg", "<svg></svg>");
    writeFile(repo, "src/huge-line.ts", `const long = "${"x".repeat(2100)}";`);
    writeFile(repo, "src/base64.ts", `const blob = "${"A".repeat(500)}";`);
    writeFile(repo, "ignored/secret.ts", "export const hidden = true;");
    writeFile(repo, "debug.log", "log");
    writeFile(repo, "docs/README.md", "# Demo\n\nHello\n");
    writeFile(repo, "nested/.gitignore", "skip.ts\n");
    writeFile(repo, "nested/skip.ts", "export const skipped = 1;");
    writeFile(repo, "nested/keep.ts", "export const kept = 2;");

    const discovery = new RepositoryDiscovery(repo);
    const scanner = new FileScanner(discovery);
    const files = await scanner.scanDirectory(repo, "demo", "main");
    const paths = files.map((file) => file.relativePath).sort();

    expect(paths).toEqual([
      ".env.example",
      "docs/README.md",
      "nested/keep.ts",
      "package.json",
      "src/index.ts",
    ]);
    for (const file of files) {
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(file.repoId).toBe("demo");
      expect(file.branch).toBe("main");
    }
    expect(
      files.find((f) => f.relativePath === ".env.example")?.artifactType,
    ).toBe("config");
    expect(
      files.find((f) => f.relativePath === "docs/README.md")?.artifactType,
    ).toBe("doc");
  });

  it("applies custom ignore patterns and excludes binaries/build artifacts/oversized files", async () => {
    const repo = makeTempDir("ai-rag-custom-ignore-");
    writeFile(repo, "keep.md", "# Keep\n");
    writeFile(repo, "generated/output.md", "# Generated\n");
    writeFile(repo, "src/binary.md", Buffer.from([0x68, 0x00, 0x69]));
    writeFile(repo, "src/oversized.md", "a".repeat(300));
    writeFile(repo, "dist/bundle.js", "export const bundled = 1;");

    const discovery = new RepositoryDiscovery(repo, [], {
      maxFileSizeBytes: 200,
      customIgnorePatterns: ["generated/**"],
    });
    const files = await new FileScanner(discovery).scanDirectory(
      repo,
      "demo",
      "main",
    );
    expect(files.map((file) => file.relativePath)).toEqual(["keep.md"]);
  });

  it("discovers monorepo workspaces with negation and reads tsconfig path aliases", async () => {
    const repo = makeTempDir("ai-rag-monorepo-");
    writeFile(
      repo,
      "package.json",
      JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*", "!packages/skip"],
      }),
    );
    writeFile(
      repo,
      "packages/app/package.json",
      JSON.stringify({ name: "@demo/app" }),
    );
    writeFile(
      repo,
      "packages/skip/package.json",
      JSON.stringify({ name: "@demo/skip" }),
    );
    writeFile(
      repo,
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@/*": ["src/*"] },
        },
      }),
    );

    const discovery = new RepositoryDiscovery(repo);
    const workspaces = await discovery.discoverWorkspaces(repo);
    expect(workspaces.map((ws) => ws.name)).toEqual(["@demo/app"]);
    expect(workspaces[0].relativePath).toBe("packages/app");

    const aliases = discovery.getTsconfigAliases(repo);
    expect(aliases?.paths).toEqual({ "@/*": ["src/*"] });
    expect(aliases?.baseUrl).toBe(repo);
  });

  it("detects languages and frameworks for Express, React, Next.js, Prisma and TypeORM", () => {
    const lang = new LanguageDetector();
    const fw = new FrameworkDetector();

    const express = lang.detectLanguage(
      "src/routes.ts",
      "import express from 'express'; const router = express.Router(); router.get('/x', () => 1);",
    );
    expect(express.language).toBe("typescript");
    expect(express.framework).toBe("express");

    const react = lang.detectLanguage(
      "src/App.jsx",
      "import { useState } from 'react'; export function App(){ const [x]=useState(0); return <div>{x}</div>; }",
    );
    expect(react.framework).toBe("react");

    const next = fw.detectFramework(
      "app/page.tsx",
      "import Link from 'next/link'; export default function Page(){ return <Link href='/'>Hi</Link>; }",
    );
    expect(next.framework).toBe("nextjs");
    expect(next.frameworks).toContain("react");

    const prisma = lang.detectLanguage(
      "prisma/schema.prisma",
      "model User { id Int @id }",
    );
    expect(prisma.framework).toBe("prisma");

    const typeorm = fw.detectFramework(
      "entities/user.ts",
      "import { Entity, Column } from 'typeorm'; @Entity() class User { @Column() name: string; }",
    );
    expect(typeorm.framework).toBe("typeorm");

    expect(
      fw.detectFromPackageJson({
        dependencies: { next: "16", react: "19", express: "5" },
      }),
    ).toEqual(["nextjs", "express", "react"]);
  });
});

describe("M1 AST and ts-morph semantic extraction", () => {
  let parser: AstParser;

  beforeAll(async () => {
    parser = await AstParser.create();
  });

  it("parses TS/TSX with web-tree-sitter and exact line ranges", async () => {
    const content = [
      'import { foo } from "./foo";',
      "",
      "export function greet(name: string): string {",
      "  return `hi ${name}`;",
      "}",
      "",
      "export class Service {",
      "  run(id: number): void {",
      "    console.log(id);",
      "  }",
      "}",
      "",
      "export const add = (a: number, b: number) => a + b;",
      "",
      "export interface User {",
      "  id: string;",
      "}",
    ].join("\n");

    const chunks = parser.parseContent(content, "src/service.ts");
    const greet = chunks.find((c) => c.symbolName === "greet");
    expect(greet).toMatchObject({
      nodeType: "function",
      lineStart: 3,
      lineEnd: 5,
      exported: true,
    });
    const service = chunks.find((c) => c.symbolName === "Service");
    expect(service).toMatchObject({
      nodeType: "class",
      lineStart: 7,
      lineEnd: 11,
    });
    const run = chunks.find((c) => c.symbolName === "run");
    expect(run).toMatchObject({
      nodeType: "method",
      parentClass: "Service",
      lineStart: 8,
      lineEnd: 10,
    });
    const add = chunks.find((c) => c.symbolName === "add");
    expect(add).toMatchObject({
      nodeType: "function",
      lineStart: 13,
      lineEnd: 13,
    });
    const user = chunks.find((c) => c.symbolName === "User");
    expect(user).toMatchObject({
      nodeType: "interface",
      lineStart: 15,
      lineEnd: 17,
    });
    expect(chunks.find((c) => c.nodeType === "import")?.lineStart).toBe(1);

    const tsx = await parser.parseContentAsync(
      "export function App(){ return <div>Hello</div>; }",
      "src/App.tsx",
    );
    expect(tsx.find((c) => c.symbolName === "App")?.nodeType).toBe("function");
    expect(parser.extractImportSpecifiers(content, "src/service.ts")).toEqual([
      "./foo",
    ]);
  });

  it("extracts symbols, line ranges, imports and resolves aliases with ts-morph", () => {
    const repo = makeTempDir("ai-rag-semantic-");
    writeFile(
      repo,
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "CommonJS",
          moduleResolution: "Node",
          baseUrl: ".",
          paths: { "@/*": ["src/*"] },
          strict: true,
          allowJs: true,
        },
        include: ["src"],
      }),
    );
    writeFile(
      repo,
      "src/utils/math.ts",
      [
        "export function add(",
        "  a: number,",
        "  b: number,",
        "): number {",
        "  return a + b;",
        "}",
        "",
        "export interface Point {",
        "  x: number;",
        "  y: number;",
        "}",
        "",
        "export type PointMap = Record<string, Point>;",
        "",
        "export class Calculator {",
        "  multiply(a: number, b: number): number {",
        "    return a * b;",
        "  }",
        "}",
        "",
        "export const arrow = (value: string): string => value.trim();",
        "",
        "export default class DefaultThing {}",
      ].join("\n"),
    );
    writeFile(
      repo,
      "src/index.ts",
      [
        'import { add } from "@/utils/math";',
        "",
        "export class UserService {",
        "  getUser(",
        "    id: string,",
        "  ): string {",
        "    return add(1, 2) + id;",
        "  }",
        "}",
        "",
        "export enum Role { Admin }",
      ].join("\n"),
    );

    const extractor = new TsSemanticExtractor({ projectRoot: repo });
    const mathSymbols = extractor.extractFromFile("src/utils/math.ts");
    const add = mathSymbols.find((s) => s.name === "add");
    expect(add).toMatchObject({
      kind: "function",
      lineStart: 1,
      lineEnd: 6,
      returnType: "number",
      parameters: ["a", "b"],
      exported: true,
      isDefaultExport: false,
    });
    const point = mathSymbols.find((s) => s.name === "Point");
    expect(point).toMatchObject({
      kind: "interface",
      lineStart: 8,
      lineEnd: 11,
    });
    const pointMap = mathSymbols.find((s) => s.name === "PointMap");
    expect(pointMap?.kind).toBe("type");
    const multiply = mathSymbols.find((s) => s.name === "multiply");
    expect(multiply).toMatchObject({
      kind: "method",
      parentClass: "Calculator",
      lineStart: 16,
      lineEnd: 18,
    });
    const arrow = mathSymbols.find((s) => s.name === "arrow");
    expect(arrow).toMatchObject({
      kind: "function",
      parameters: ["value"],
      returnType: "string",
    });
    const defaultThing = mathSymbols.find((s) => s.name === "DefaultThing");
    expect(defaultThing).toMatchObject({
      kind: "class",
      exported: true,
      isDefaultExport: true,
    });

    const indexSymbols = extractor.extractFromFile("src/index.ts");
    const importSymbol = indexSymbols.find((s) => s.kind === "import");
    expect(importSymbol).toMatchObject({
      name: "@/utils/math",
      imports: ["@/utils/math"],
      lineStart: 1,
      lineEnd: 1,
    });
    const userService = indexSymbols.find((s) => s.name === "UserService");
    expect(userService).toMatchObject({
      kind: "class",
      exported: true,
      lineStart: 3,
      lineEnd: 9,
    });
    const getUser = indexSymbols.find((s) => s.name === "getUser");
    expect(getUser).toMatchObject({
      kind: "method",
      parentClass: "UserService",
      lineStart: 4,
      lineEnd: 8,
    });
    expect(indexSymbols.find((s) => s.name === "Role")?.kind).toBe("enum");

    expect(extractor.resolveImportPath("@/utils/math", "src/index.ts")).toBe(
      path.join(repo, "src/utils/math.ts"),
    );
    expect(extractor.resolveSymbol("add", "src/index.ts")).toMatchObject({
      name: "add",
      kind: "function",
    });

    const all = extractor.extractAllSymbols("src");
    return all.then((symbols) => {
      expect(symbols.some((s) => s.name === "add")).toBe(true);
      expect(symbols.some((s) => s.name === "UserService")).toBe(true);
    });
  });
});

describe("M1 non-code extractors", () => {
  const extractors = new NonCodeExtractors();

  it("extracts SQL/Prisma/TypeORM tables, columns and relations", () => {
    const sql = `
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE
);
CREATE TABLE posts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  title TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
`;
    const sqlSchema = extractors.extractSqlSchema(sql, "db/schema.sql");
    expect(sqlSchema.tables.map((t) => t.name)).toEqual(["users", "posts"]);
    const users = sqlSchema.tables[0];
    expect(users.columns.find((c) => c.name === "id")).toMatchObject({
      primaryKey: true,
    });
    expect(users.columns.find((c) => c.name === "email")).toMatchObject({
      nullable: false,
      unique: true,
    });
    const posts = sqlSchema.tables[1];
    expect(posts.columns.find((c) => c.name === "user_id")?.references).toEqual(
      {
        table: "users",
        column: "id",
      },
    );
    expect(posts.relations[0]).toMatchObject({
      fromColumn: "user_id",
      toTable: "users",
      toColumn: "id",
    });

    const prisma = `
model User {
  id    Int    @id @default(autoincrement())
  email String @unique
  posts Post[]
}

model Post {
  id       Int    @id
  title    String
  authorId Int
  author   User   @relation(fields: [authorId], references: [id])
}
`;
    const prismaSchema = extractors.extractSqlSchema(
      prisma,
      "prisma/schema.prisma",
    );
    expect(prismaSchema.tables.map((t) => t.name)).toEqual(["User", "Post"]);
    const postTable = prismaSchema.tables[1];
    expect(postTable.columns.map((c) => c.name)).toEqual([
      "id",
      "title",
      "authorId",
    ]);
    expect(
      postTable.columns.find((c) => c.name === "authorId")?.references,
    ).toEqual({ table: "User", column: "id" });

    const typeorm = `
@Entity("accounts")
export class Account {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  name: string;

  @ManyToOne(() => User)
  user: User;
}
`;
    const typeormSchema = extractors.extractSqlSchema(
      typeorm,
      "entities/account.ts",
    );
    expect(typeormSchema.tables[0].name).toBe("accounts");
    expect(typeormSchema.tables[0].columns.map((c) => c.name)).toEqual([
      "id",
      "name",
    ]);
    expect(typeormSchema.tables[0].relations[0]).toMatchObject({
      fromColumn: "user",
      toTable: "User",
    });
  });

  it("extracts config from JSON, YAML, TOML, Dockerfile and .env.example", () => {
    expect(
      extractors.extractConfigFromContent(
        JSON.stringify({ name: "app", scripts: { dev: "tsx" } }),
        "package.json",
      ),
    ).toEqual({ name: "app", scripts: { dev: "tsx" } });

    expect(
      extractors.extractConfigFromContent(
        "server:\n  port: 3000\n",
        "config/app.yaml",
      ),
    ).toEqual({ server: { port: 3000 } });

    expect(
      extractors.extractConfigFromContent(
        '[db]\nhost = "localhost"\nport = 5432\nenabled = true\n',
        "config.toml",
      ),
    ).toEqual({ db: { host: "localhost", port: 5432, enabled: true } });

    expect(
      extractors.extractConfigFromContent(
        "FROM node:22\n# comment\nWORKDIR /app\nEXPOSE 3000\n",
        "Dockerfile",
      ),
    ).toEqual({
      instructions: [
        { instruction: "FROM", value: "node:22" },
        { instruction: "WORKDIR", value: "/app" },
        { instruction: "EXPOSE", value: "3000" },
      ],
    });

    expect(
      extractors.extractConfigFromContent(
        '# example\nPORT=3000\nAPI_URL="http://localhost:4000"\n',
        ".env.example",
      ),
    ).toEqual({ PORT: "3000", API_URL: "http://localhost:4000" });
  });

  it("extracts Express routes with middleware/controller bindings and chained routes", () => {
    const content = `
const router = express.Router();
router.get("/api/users", authMiddleware, userController.list);
router.post(
  "/api/users",
  validateBody,
  userController.create,
);
app.delete("/api/users/:id", userController.remove);
router.route("/api/health")
  .get(healthCheck)
  .post(healthHandler);
`;
    const routes = extractors.extractExpressRoutes(content, "routes.ts");
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/users",
      "POST /api/users",
      "DELETE /api/users/:id",
      "GET /api/health",
      "POST /api/health",
    ]);
    expect(routes[0]).toMatchObject({
      handler: "userController.list",
      controller: "userController",
      middlewares: ["authMiddleware"],
      line: 3,
    });
    expect(routes[1]).toMatchObject({
      handler: "userController.create",
      middlewares: ["validateBody"],
    });
    expect(routes[3]).toMatchObject({ handler: "healthCheck" });
    expect(routes[4]).toMatchObject({ handler: "healthHandler" });
  });

  it("splits markdown by headings with exact line ranges", () => {
    const markdown = [
      "Intro text",
      "# Title",
      "Title body",
      "## Section A",
      "A body",
      "line 2",
      "## Section B",
      "B body",
    ].join("\n");
    const sections = extractors.extractMarkdownSections(markdown);
    expect(sections).toHaveLength(4);
    expect(sections[0]).toMatchObject({
      heading: "",
      level: 0,
      lineStart: 1,
      lineEnd: 1,
    });
    expect(sections[1]).toMatchObject({
      heading: "Title",
      level: 1,
      lineStart: 2,
      lineEnd: 3,
    });
    expect(sections[2]).toMatchObject({
      heading: "Section A",
      level: 2,
      content: "A body\nline 2",
      lineStart: 4,
      lineEnd: 6,
    });
    expect(sections[3]).toMatchObject({
      heading: "Section B",
      level: 2,
      content: "B body",
      lineStart: 7,
      lineEnd: 8,
    });
    expect(
      extractors.extractMarkdownStructure(markdown).map((h) => h.text),
    ).toEqual(["Title", "Section A", "Section B"]);
  });
});

describe("M1 hierarchical chunker", () => {
  it("enforces token cap including headers, injects context, hashes with SHA-256 and keeps line ranges", () => {
    const lines = Array.from(
      { length: 27 },
      (_, i) => `  const value${i} = computeSomething(${i}, "payload");`,
    );
    const body = ["function bigFunction() {", ...lines, "}"].join("\n");
    const chunks = new Chunker(80).createChunks(
      [
        {
          filePath: "src/big.ts",
          symbolName: null,
          parentSymbol: null,
          lineStart: 1,
          lineEnd: 1,
          text: 'import { helper } from "./util";',
          tokenCount: 0,
          nodeType: "import",
        },
        {
          filePath: "src/big.ts",
          symbolName: "bigFunction",
          parentSymbol: null,
          parentClass: null,
          lineStart: 2,
          lineEnd: 30,
          text: body,
          tokenCount: 0,
          nodeType: "function",
          exported: true,
        },
      ],
      "src/big.ts",
    );

    expect(chunks.length).toBeGreaterThan(1);
    const seenIds = new Set<string>();
    let previousEnd = 1;
    for (const chunk of chunks) {
      const metadata: ChunkMetadata = chunk.metadata;
      expect(seenIds.has(chunk.id)).toBe(false);
      seenIds.add(chunk.id);
      expect(metadata.tokenCount).toBeLessThanOrEqual(80);
      expect(countTokens(chunk.text)).toBe(metadata.tokenCount);
      expect(countTokens(chunk.text)).toBeLessThanOrEqual(80);
      expect(metadata.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(metadata.sha256).toBe(
        createHash("sha256").update(chunk.text).digest("hex"),
      );
      expect(chunk.text).toContain("filePath: src/big.ts");
      if (metadata.symbolType === "function") {
        expect(chunk.text).toContain("symbol: bigFunction");
      }
      expect(chunk.text).toContain("imports: ./util");
      expect(chunk.text).toContain(
        `lineRange: [${metadata.lineRangeStart}, ${metadata.lineRangeEnd}]`,
      );
      if (metadata.symbolType === "function") {
        expect(metadata.lineRangeStart).toBeGreaterThanOrEqual(2);
        expect(metadata.lineRangeEnd).toBeLessThanOrEqual(30);
        expect(metadata.lineRangeStart).toBeGreaterThan(previousEnd);
        previousEnd = metadata.lineRangeEnd;
      }
    }
    expect(
      chunks.some(
        (c) =>
          c.metadata.symbolType === "function" &&
          c.metadata.lineRangeEnd === 30,
      ),
    ).toBe(true);
  });

  it("splits a single overlong line and injects parentClass/artifactType", () => {
    const longLine = `const data = "${"abc".repeat(1500)}";`;
    const chunks = new Chunker(64).createChunks(
      [
        {
          filePath: "src/service.ts",
          symbolName: "run",
          parentSymbol: "Service",
          parentClass: "Service",
          lineStart: 10,
          lineEnd: 10,
          text: longLine,
          tokenCount: 0,
          nodeType: "method",
        },
      ],
      "src/service.ts",
      { artifactType: "test" },
    );

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(countTokens(chunk.text)).toBeLessThanOrEqual(64);
      expect(chunk.metadata.lineRangeStart).toBe(10);
      expect(chunk.metadata.lineRangeEnd).toBe(10);
      expect(chunk.metadata.parentClass).toBe("Service");
      expect(chunk.metadata.artifactType).toBe("test");
      expect(chunk.text).toContain("parentClass: Service");
      expect("artifactType" in chunk.metadata).toBe(true);
    }
  });

  it("chunks non-code artifacts with strict caps and exact ranges", () => {
    const content = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    );
    const chunks = new Chunker(50).createArtifactChunks(
      content,
      "docs/guide.md",
      {
        artifactType: "doc",
        symbolName: "Guide",
        symbolType: "section",
        lineStart: 5,
        lineEnd: 16,
      },
    );
    expect(chunks.length).toBeGreaterThan(0);
    let expectedStart = 5;
    for (const chunk of chunks) {
      expect(countTokens(chunk.text)).toBeLessThanOrEqual(50);
      expect(chunk.metadata.lineRangeStart).toBe(expectedStart);
      expectedStart = chunk.metadata.lineRangeEnd + 1;
      expect(chunk.metadata.artifactType).toBe("doc");
      expect(chunk.text).toContain("symbol: Guide");
    }
    expect(chunks[chunks.length - 1].metadata.lineRangeEnd).toBe(16);
  });
});

describe("M1 incremental indexer", () => {
  it("detects added, modified, renamed (content and basename) and deleted files", () => {
    const indexer = new IncrementalIndexer();
    const prev = new Map([
      ["src/a.ts", "hash-a-1"],
      ["old.ts", "hash-same"],
      ["src/moved.ts", "hash-move-1"],
      ["src/deleted.ts", "hash-del"],
    ]);
    const curr = new Map([
      ["src/a.ts", "hash-a-2"],
      ["new.ts", "hash-same"],
      ["lib/moved.ts", "hash-move-2"],
      ["src/added.ts", "hash-add"],
    ]);

    const newChunks = new Map<string, IndexableChunk[]>([
      ["src/added.ts", [{ chunkHash: "chunk-added", content: "added" }]],
    ]);
    const previousChunkHashes = new Map<string, string[]>([
      ["src/deleted.ts", ["old-chunk"]],
    ]);
    const changes = indexer.detectChanges(prev, curr, "repo", "main", {
      newChunks,
      previousChunkHashes,
    });
    const byType = (type: string) =>
      changes.filter((c) => c.changeType === type);

    expect(byType("added").map((c) => c.filePath)).toEqual(["src/added.ts"]);
    expect(byType("added")[0].newChunkHashes).toEqual(["chunk-added"]);
    expect(byType("modified").map((c) => c.filePath)).toEqual(["src/a.ts"]);
    expect(byType("deleted").map((c) => c.filePath)).toEqual([
      "src/deleted.ts",
    ]);
    expect(byType("deleted")[0].oldChunkHashes).toEqual(["old-chunk"]);
    expect(
      byType("renamed").map((c) => `${c.oldFilePath}->${c.filePath}`),
    ).toEqual(["old.ts->new.ts", "src/moved.ts->lib/moved.ts"]);
    // Renamed files must not also be reported as deleted.
    expect(byType("deleted").map((c) => c.filePath)).not.toContain("old.ts");
  });

  it("applies changes in a transaction and upserts chunks and indexed_files", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql: sql.trim(), params });
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as SqlClient;
    const release = vi.fn();
    const pool = {
      connect: vi.fn(async () => Object.assign(client, { release })),
    };

    const indexer = new IncrementalIndexer();
    await indexer.applyChanges(
      [
        {
          changeType: "added",
          filePath: "src/new.ts",
          newChunkHashes: ["h1"],
          oldChunkHashes: [],
          repoId: "repo",
          branch: "main",
          contentHash: "file-hash",
          newChunks: [
            {
              chunkHash: "h1",
              content: "chunk content",
              symbolName: "foo",
              lineStart: 1,
              lineEnd: 2,
              artifactType: "code",
              tokenCount: 5,
            },
          ],
        },
        {
          changeType: "modified",
          filePath: "src/a.ts",
          newChunkHashes: ["h2"],
          oldChunkHashes: ["h-old"],
          repoId: "repo",
          branch: "main",
          contentHash: "file-hash-2",
          newChunks: [
            { chunkHash: "h2", content: "new content", artifactType: "code" },
          ],
        },
        {
          changeType: "deleted",
          filePath: "src/gone.ts",
          newChunkHashes: [],
          oldChunkHashes: ["h-gone"],
          repoId: "repo",
          branch: "main",
        },
        {
          changeType: "renamed",
          filePath: "lib/moved.ts",
          oldFilePath: "src/moved.ts",
          newChunkHashes: ["h3"],
          oldChunkHashes: ["h-moved"],
          repoId: "repo",
          branch: "main",
          contentHash: "file-hash-3",
          newChunks: [
            { chunkHash: "h3", content: "moved content", artifactType: "code" },
          ],
        },
      ],
      pool,
    );

    expect(pool.connect).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(calls[0].sql).toBe("BEGIN");
    expect(calls[calls.length - 1].sql).toBe("COMMIT");
    const sqls = calls.map((c) => c.sql);
    expect(sqls.some((sql) => sql.startsWith("INSERT INTO chunks"))).toBe(true);
    expect(
      sqls.some(
        (sql) =>
          sql.startsWith("INSERT INTO indexed_files") &&
          sql.includes("ON CONFLICT (repo_id, branch, file_path)"),
      ),
    ).toBe(true);
    expect(
      sqls.some(
        (sql) =>
          sql.startsWith("DELETE FROM chunks") &&
          sql.includes("file_path = $3"),
      ),
    ).toBe(true);
    expect(
      sqls.some(
        (sql) =>
          sql.includes("DELETE FROM chunks") &&
          sql.includes("NOT (chunk_hash = ANY($4::text[]))"),
      ),
    ).toBe(true);
    expect(
      sqls.some((sql) => sql.startsWith("DELETE FROM indexed_files")),
    ).toBe(true);
    expect(
      sqls.some((sql) => sql.startsWith("UPDATE chunks SET file_path")),
    ).toBe(false);

    const insertChunk = calls.find((c) =>
      c.sql.startsWith("INSERT INTO chunks"),
    );
    expect(insertChunk?.params).toContain("repo");
    expect(insertChunk?.params).toContain("chunk content");
    expect(insertChunk?.params[10]).toBe("code");

    // Rollback on error.
    const failingClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith("INSERT INTO chunks")) throw new Error("boom");
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as SqlClient;
    const rollbackCalls: string[] = [];
    const trackingClient = {
      query: vi.fn(async (sql: string) => {
        rollbackCalls.push(sql.trim());
        return failingClient.query(sql);
      }),
    } as unknown as SqlClient;
    await expect(
      indexer.applyChanges(
        [
          {
            changeType: "added",
            filePath: "src/fail.ts",
            newChunkHashes: [],
            oldChunkHashes: [],
            repoId: "repo",
            branch: "main",
            newChunks: [{ chunkHash: "h", content: "x" }],
          },
        ],
        trackingClient,
      ),
    ).rejects.toThrow("boom");
    expect(rollbackCalls).toContain("ROLLBACK");
  });
});

describe("M1 unified pipeline", () => {
  function createMiniProject(): string {
    const repo = makeTempDir("ai-rag-pipeline-");
    writeFile(
      repo,
      "package.json",
      JSON.stringify({
        name: "mini-project",
        dependencies: { express: "5" },
      }),
    );
    writeFile(repo, ".env", "SECRET=do-not-index");
    writeFile(
      repo,
      "src/app.ts",
      [
        'import express from "express";',
        "const router = express.Router();",
        "export function getUser(id: string) {",
        "  return { id };",
        "}",
        'router.get("/api/users/:id", authMiddleware, userController.getUser);',
      ].join("\n"),
    );
    writeFile(
      repo,
      "db/schema.sql",
      "CREATE TABLE users (\n  id SERIAL PRIMARY KEY,\n  email TEXT NOT NULL\n);\n",
    );
    writeFile(repo, "config/app.yaml", "server:\n  port: 3000\n");
    writeFile(
      repo,
      "docs/README.md",
      "# Mini Project\n\nOverview text.\n\n## API\n\nUse /api/users.\n",
    );
    return repo;
  }

  it("parses, chunks and persists all artifact types with route/db/config/doc metadata", async () => {
    const repo = createMiniProject();
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const mockDb = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql: sql.trim(), params });
        if (sql.includes("SELECT file_path, content_hash FROM indexed_files")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("SELECT file_path, chunk_hash FROM chunks")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("SELECT chunk_hash, embedding")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };

    const result = await runPipeline({
      projects: [
        {
          repoId: "mini",
          rootPath: repo,
          branch: "main",
          autoIndexOnBoot: false,
          excludePatterns: [],
        },
      ],
      db: mockDb,
      embed: false,
      embeddingProvider: null,
      log: () => undefined,
    });

    expect(result.projects).toHaveLength(1);
    const project = result.projects[0];
    expect(project.repoId).toBe("mini");
    // .env is excluded before scanning.
    expect(project.filesScanned).toBe(5);
    expect(project.filesChanged).toBe(5);
    expect(project.changes.added).toBe(5);
    expect(project.chunksCreated).toBeGreaterThan(5);
    expect(project.graphNodes).toBeGreaterThan(0);
    expect(project.graphEdges).toBeGreaterThan(0);
    expect(calls.some((c) => c.sql === "BEGIN")).toBe(true);
    expect(calls.some((c) => c.sql === "COMMIT")).toBe(true);
    expect(
      calls.some((c) =>
        c.sql.includes("CREATE TABLE IF NOT EXISTS graph_nodes"),
      ),
    ).toBe(true);

    const chunkInserts = calls.filter((c) =>
      c.sql.startsWith("INSERT INTO chunks"),
    );
    expect(chunkInserts.length).toBeGreaterThan(0);
    // [0]=id [1]=repo [2]=branch [3]=file_path [4]=chunk_hash [5]=content
    // [6]=symbol [7]=symbol_type [8]=line_start [9]=line_end [10]=artifact_type
    // [11]=framework [12]=language [13]=api_route [14]=db_table [15]=db_column
    // [16]=config_key
    const routeChunk = chunkInserts.find(
      (c) => c.params[13] === "/api/users/:id",
    );
    expect(routeChunk).toBeDefined();
    expect(routeChunk?.params[10]).toBe("code");
    expect(routeChunk?.params[11]).toBe("express");
    expect(routeChunk?.params[12]).toBe("typescript");

    const schemaChunk = chunkInserts.find((c) => c.params[10] === "schema");
    expect(schemaChunk?.params[14]).toBe("users");
    expect(schemaChunk?.params[6]).toBe("users");

    const configChunk = chunkInserts.find((c) => c.params[10] === "config");
    expect(configChunk?.params[16]).toBe("server");

    const docChunk = chunkInserts.find((c) => c.params[10] === "doc");
    expect(docChunk).toBeDefined();
    expect(String(docChunk?.params[5])).toContain("# Mini Project");

    const symbolChunk = chunkInserts.find((c) => c.params[6] === "getUser");
    expect(symbolChunk).toBeDefined();
    expect(symbolChunk?.params[8]).toBe(3);
    expect(symbolChunk?.params[9]).toBe(5);

    // No secret file or content inserted.
    expect(chunkInserts.some((c) => String(c.params[3]).includes(".env"))).toBe(
      false,
    );
    expect(
      chunkInserts.some((c) => String(c.params[5]).includes("do-not-index")),
    ).toBe(false);

    const indexedFileInserts = calls.filter((c) =>
      c.sql.startsWith("INSERT INTO indexed_files"),
    );
    expect(indexedFileInserts).toHaveLength(5);
    expect(indexedFileInserts.some((c) => c.params[2] === "src/app.ts")).toBe(
      true,
    );

    const graphNodeInserts = calls.filter((c) =>
      c.sql.startsWith("INSERT INTO graph_nodes"),
    );
    const graphEdgeInserts = calls.filter((c) =>
      c.sql.startsWith("INSERT INTO graph_edges"),
    );
    expect(graphNodeInserts.length).toBe(project.graphNodes);
    expect(graphEdgeInserts.length).toBe(project.graphEdges);
    expect(graphNodeInserts.some((c) => c.params[3] === "APIRoute")).toBe(true);
    expect(
      graphNodeInserts.some(
        (c) => c.params[3] === "DBTable" && c.params[4] === "users",
      ),
    ).toBe(true);
    expect(graphNodeInserts.some((c) => c.params[3] === "Config")).toBe(true);
    expect(graphNodeInserts.some((c) => c.params[3] === "Doc")).toBe(true);
    expect(
      graphNodeInserts.some(
        (c) => c.params[3] === "Function" && c.params[4] === "getUser",
      ),
    ).toBe(true);
    expect(graphEdgeInserts.some((c) => c.params[5] === "IMPORTS")).toBe(true);
    expect(graphEdgeInserts.some((c) => c.params[5] === "ROUTES_TO")).toBe(
      true,
    );
    expect(
      calls.some(
        (c) =>
          c.sql.startsWith("DELETE FROM graph_nodes") &&
          Array.isArray(c.params[2]),
      ),
    ).toBe(true);
  });

  it("embeds chunks through the configured provider and tolerates provider failure", async () => {
    const repo = createMiniProject();
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const mockDb = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql: sql.trim(), params });
        return { rows: [], rowCount: 0 };
      }),
    };
    const embedBatch = vi.fn(async (texts: string[]) =>
      texts.map(() => [0.1, 0.2, 0.3]),
    );
    const provider = {
      modelId: "test-embed",
      dimensions: 3,
      maxTokens: 512,
      embed: vi.fn(async () => [0.1, 0.2, 0.3]),
      embedBatch,
      similarity: () => 1,
    };
    const logs: string[] = [];

    const result = await runPipeline({
      projects: [
        {
          repoId: "mini-embed",
          rootPath: repo,
          branch: "main",
          autoIndexOnBoot: false,
          excludePatterns: [],
        },
      ],
      db: mockDb,
      embed: true,
      embeddingProvider: provider,
      log: (message) => logs.push(message),
    });

    expect(embedBatch).toHaveBeenCalled();
    expect(result.projects[0].chunksEmbedded).toBeGreaterThan(0);
    expect(logs).toContain("[mini-embed] scanning files...");
    expect(logs.some((m) => m.includes("[mini-embed] chunking"))).toBe(true);
    expect(logs.some((m) => m.includes("[mini-embed] embedding"))).toBe(true);
    expect(logs).toContain("[mini-embed] storing changes...");
    expect(logs).toContain("[mini-embed] building graph...");
    const insertedChunk = calls.find((c) =>
      c.sql.startsWith("INSERT INTO chunks"),
    );
    expect(insertedChunk?.params[19]).toBe("test-embed");
    expect(insertedChunk?.params[20]).toBe(3);
    expect(JSON.parse(String(insertedChunk?.params[21]))).toEqual([
      0.1, 0.2, 0.3,
    ]);

    // Provider failure must not abort indexing.
    const failingCalls: string[] = [];
    const failingDb = {
      query: vi.fn(async (sql: string) => {
        failingCalls.push(sql.trim());
        return { rows: [], rowCount: 0 };
      }),
    };
    const failingProvider = {
      ...provider,
      embed: vi.fn(async () => {
        throw new Error("offline");
      }),
      embedBatch: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    const fallback = await runPipeline({
      projects: [
        {
          repoId: "mini-fallback",
          rootPath: repo,
          branch: "main",
          autoIndexOnBoot: false,
          excludePatterns: [],
        },
      ],
      db: failingDb,
      embed: true,
      embeddingProvider: failingProvider,
      log: () => undefined,
    });
    expect(fallback.projects[0].chunksCreated).toBeGreaterThan(0);
    expect(fallback.projects[0].chunksEmbedded).toBe(0);
    expect(failingCalls.some((sql) => sql === "COMMIT")).toBe(true);
  });

  it("supports dry-run and CLI argument parsing", async () => {
    const repo = createMiniProject();
    const result = await runPipeline({
      rootPath: repo,
      repoId: "dry",
      branch: "main",
      dryRun: true,
      embed: false,
      log: () => undefined,
    });
    expect(result.projects[0].chunksCreated).toBeGreaterThan(0);
    expect(result.totals.filesScanned).toBeGreaterThan(0);

    expect(
      parseCliArgs([
        "--repo",
        "express-project",
        "--no-embed",
        "--no-graph",
        "--dry-run",
        "--max-tokens",
        "300",
      ]),
    ).toEqual({
      repoId: "express-project",
      embed: false,
      graph: false,
      dryRun: true,
      verbose: false,
      maxTokens: 300,
    });
    expect(() => parseCliArgs(["--unknown"])).toThrow(/Unknown option/);
    expect(() => parseCliArgs(["--repo"])).toThrow(/Missing value/);
  });

  it("reports throttled progress with ETA", () => {
    const messages: string[] = [];
    let now = 0;
    const reporter = new ProgressReporter((message) => messages.push(message), {
      prefix: "[demo] ",
      now: () => now,
      intervalMs: 2000,
    });

    reporter.start("embedding", 10, "chunks");
    expect(messages).toEqual([
      "[demo] embedding 0/10 chunks (0%) elapsed 00:00 Estimating...",
    ]);

    now = 4000;
    reporter.tick(2);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toBe(
      "[demo] embedding 2/10 chunks (20%) elapsed 00:04 ETA 00:16",
    );

    now = 5000;
    reporter.tick(3);
    expect(messages).toHaveLength(3);
    expect(messages[2]).toBe(
      "[demo] embedding 3/10 chunks (30%) elapsed 00:05 ETA 00:11",
    );

    now = 5500;
    reporter.tick(3);
    expect(messages).toHaveLength(3);

    now = 7000;
    reporter.tick(3);
    expect(messages).toHaveLength(4);

    reporter.tick(10);
    expect(messages[messages.length - 1]).toContain(
      "embedding 10/10 chunks (100%)",
    );
    expect(messages[messages.length - 1]).toContain("ETA 00:00");
  });

  it("formats durations with optional hours", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(61000)).toBe("01:01");
    expect(formatDuration(3661000)).toBe("1:01:01");
  });
});
