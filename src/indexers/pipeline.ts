/**
 * Unified Multi-Project RAG Indexing Pipeline
 *
 * Orchestrates:
 * - M1: repository discovery, scanning, AST/semantic/non-code parsing & chunking
 * - M2: configurable embedding generation with chunk_hash embedding reuse
 * - M3: persistent PostgreSQL chunks (`tsvector` + GIN indexes via schema)
 * - M4: knowledge graph nodes/edges persisted to `graph_nodes`/`graph_edges`
 * - Incremental updates via SHA-256 content hashes and indexed_files snapshots
 *
 * Usage:
 *   npm run index:all
 *   npm run index:all -- --repo express-project
 *   npm run index:all -- --path /abs/path/to/project --branch main
 */

import "dotenv/config";
import * as path from "node:path";
import { Pool } from "pg";
import {
  loadProjectsConfig,
  createAdHocProject,
  type ProjectEntry,
} from "../config/projects";
import { RepositoryDiscovery } from "./repository-discovery";
import { FileScanner, type ScannedFile } from "./file-scanner";
import { LanguageDetector } from "./language-detector";
import { FrameworkDetector } from "./framework-detector";
import { AstParser } from "./ast-parser";
import { TsSemanticExtractor } from "./ts-semantic-extractor";
import { Chunker, type CodeChunk } from "./chunker";
import { NonCodeExtractors } from "./non-code-extractors";
import {
  IncrementalIndexer,
  type IndexChange,
  type IndexableChunk,
  type SqlClient,
} from "./incremental-indexer";
import { ensureRetrievalSchema } from "../retrieval/schema";
import { GraphBuilder } from "../graph/graph-builder";
import { ensureGraphSchema } from "../graph/schema";
import {
  analyzeProjectGraph,
  type ProjectGraphAnalysis,
} from "../graph/relationship-discovery";
import { OllamaOpenAIEmbeddingProvider } from "../embeddings/ollama-openai-provider";
import type { EmbeddingProvider } from "../embeddings/provider";

export interface PipelineOptions {
  configPath?: string;
  repoId?: string;
  rootPath?: string;
  branch?: string;
  maxTokens?: number;
  embed?: boolean;
  graph?: boolean;
  dryRun?: boolean;
  databaseUrl?: string;
  db?: unknown;
  embeddingProvider?: EmbeddingProvider | null;
  projects?: ProjectEntry[];
  log?: (message: string) => void;
}

export interface ProjectPipelineResult {
  repoId: string;
  branch: string;
  rootPath: string;
  filesScanned: number;
  filesChanged: number;
  filesIndexed: number;
  chunksCreated: number;
  chunksEmbedded: number;
  chunksReusedEmbeddings: number;
  graphNodes: number;
  graphEdges: number;
  changes: {
    added: number;
    modified: number;
    renamed: number;
    deleted: number;
  };
}

export interface PipelineResult {
  projects: ProjectPipelineResult[];
  totals: {
    filesScanned: number;
    filesChanged: number;
    filesIndexed: number;
    chunksCreated: number;
    chunksEmbedded: number;
    graphNodes: number;
    graphEdges: number;
    changes: {
      added: number;
      modified: number;
      renamed: number;
      deleted: number;
    };
  };
}

interface QueryableDb {
  query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows?: unknown[]; rowCount?: number | null }>;
}

interface BuildContext {
  repoId: string;
  branch: string;
  astParser: AstParser;
  semanticExtractor: TsSemanticExtractor;
  chunker: Chunker;
  extractors: NonCodeExtractors;
  languageDetector: LanguageDetector;
  frameworkDetector: FrameworkDetector;
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export interface ProgressReporterOptions {
  prefix?: string;
  now?: () => number;
  intervalMs?: number;
}

export class ProgressReporter {
  private readonly log: (message: string) => void;
  private readonly prefix: string;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private label = "";
  private unit = "items";
  private total = 0;
  private done = 0;
  private startedAt = 0;
  private lastReportedAt = 0;
  private lastPercent = -1;

  constructor(
    log: (message: string) => void,
    options: ProgressReporterOptions = {},
  ) {
    this.log = log;
    this.prefix = options.prefix ?? "";
    this.now = options.now ?? Date.now;
    this.intervalMs = options.intervalMs ?? 2000;
  }

  start(label: string, total: number, unit = "items"): void {
    this.label = label;
    this.unit = unit;
    this.total = total;
    this.done = 0;
    this.startedAt = this.now();
    this.lastReportedAt = this.startedAt;
    this.lastPercent = -1;
    this.report();
  }

  tick(done: number): void {
    if (!this.label) return;
    this.done = Math.min(Math.max(0, done), this.total);
    this.report();
  }

  private report(): void {
    const now = this.now();
    const percent =
      this.total > 0 ? Math.floor((this.done / this.total) * 100) : 0;
    const shouldReport =
      this.lastPercent < 0 ||
      this.done >= this.total ||
      percent >= this.lastPercent + 10 ||
      now - this.lastReportedAt >= this.intervalMs;
    if (!shouldReport) return;

    this.lastReportedAt = now;
    this.lastPercent = percent;
    const elapsed = now - this.startedAt;
    const etaMs =
      this.done <= 0
        ? null
        : this.done >= this.total
          ? 0
          : Math.round((elapsed / this.done) * (this.total - this.done));
    const eta =
      etaMs === null ? "Estimating..." : `ETA ${formatDuration(etaMs)}`;
    this.log(
      `${this.prefix}${this.label} ${this.done}/${this.total} ${this.unit} ` +
        `(${percent}%) elapsed ${formatDuration(elapsed)} ${eta}`,
    );
  }
}

function resolveProjects(options: PipelineOptions): ProjectEntry[] {
  if (options.projects && options.projects.length > 0) {
    return options.projects;
  }

  if (options.rootPath) {
    return [
      createAdHocProject({
        rootPath: options.rootPath,
        repoId: options.repoId,
        branch: options.branch ?? "main",
      }),
    ];
  }

  const { config } = loadProjectsConfig(options.configPath);
  let projects = config.projects;
  if (options.repoId) {
    const found = projects.find((project) => project.repoId === options.repoId);
    if (!found) {
      throw new Error(`Project not found in config: ${options.repoId}`);
    }
    projects = [found];
  }
  return projects;
}

function toIndexableChunks(
  codeChunks: CodeChunk[],
  context: {
    repoId: string;
    branch: string;
    filePath: string;
    framework: string | null;
    language: string;
    artifactType: string;
  },
  metadataHints: {
    apiRoute?: string | null;
    apiMethod?: string | null;
    apiHandler?: string | null;
    routeMiddlewares?: string[];
    dbTable?: string | null;
    dbColumn?: string | null;
    configKey?: string | null;
  } = {},
): IndexableChunk[] {
  return codeChunks.map((chunk) => ({
    id: `${context.repoId}:${context.branch}:${context.filePath}:${chunk.metadata.chunkIndex}`,
    chunkHash: chunk.metadata.sha256,
    content: chunk.text,
    symbolName: chunk.metadata.symbolName,
    symbolType: chunk.metadata.symbolType ?? null,
    lineStart: chunk.metadata.lineRangeStart,
    lineEnd: chunk.metadata.lineRangeEnd,
    artifactType: chunk.metadata.artifactType ?? context.artifactType,
    framework: context.framework,
    language: context.language,
    apiRoute: metadataHints.apiRoute ?? null,
    apiMethod: metadataHints.apiMethod ?? null,
    apiHandler: metadataHints.apiHandler ?? null,
    routeMiddlewares: metadataHints.routeMiddlewares ?? [],
    dbTable: metadataHints.dbTable ?? null,
    dbColumn: metadataHints.dbColumn ?? null,
    configKey: metadataHints.configKey ?? null,
    permissions: [],
    tokenCount: chunk.metadata.tokenCount,
    keyImports: chunk.metadata.keyImports,
  }));
}

async function buildChunksForFile(
  file: ScannedFile,
  context: BuildContext,
): Promise<IndexableChunk[]> {
  const relativePath = file.relativePath;
  const ext = path.extname(relativePath).toLowerCase();
  const lowerBase = path.basename(relativePath).toLowerCase();
  const languageResult = context.languageDetector.detectLanguage(
    relativePath,
    file.content,
  );
  const frameworkResult = context.frameworkDetector.detectFramework(
    relativePath,
    file.content,
    languageResult.language,
  );
  const framework =
    frameworkResult.framework === "unknown"
      ? (languageResult.framework ?? null)
      : frameworkResult.framework;
  const language = languageResult.language;

  // Allocate chunk IDs sequentially across the entire file so multi-section
  // artifacts (tables, markdown sections) cannot collide on per-call indices.
  let chunkCounter = 0;
  const assignIds = (items: IndexableChunk[]): IndexableChunk[] =>
    items.map((item) => ({
      ...item,
      id: `${context.repoId}:${context.branch}:${relativePath}:${chunkCounter++}`,
    }));

  const isCode =
    [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"].includes(
      ext,
    ) && !lowerBase.endsWith(".d.ts");

  if (isCode) {
    const astChunks = await context.astParser.parseContentAsync(
      file.content,
      relativePath,
    );
    const imports = context.astParser.extractImportSpecifiers(
      file.content,
      relativePath,
    );
    let semanticImports: string[] = [];
    try {
      const symbols = context.semanticExtractor.extractFromFile(file.filePath);
      semanticImports = symbols
        .filter((symbol) => symbol.kind === "import")
        .flatMap((symbol) => symbol.imports ?? []);
    } catch {
      // Semantic extraction is best-effort for files outside tsconfig scope.
    }

    const routes =
      ext === ".js" ||
      ext === ".jsx" ||
      ext === ".ts" ||
      ext === ".tsx" ||
      ext === ".mjs" ||
      ext === ".cjs" ||
      ext === ".mts" ||
      ext === ".cts"
        ? context.extractors.extractExpressRoutes(file.content, relativePath)
        : [];

    const codeChunks = context.chunker.createChunks(astChunks, relativePath, {
      keyImports: [...imports, ...semanticImports],
      artifactType: file.artifactType === "test" ? "test" : "code",
    });

    const result: IndexableChunk[] = [];
    for (const chunk of codeChunks) {
      const route = routes.find(
        (candidate) =>
          candidate.line != null &&
          candidate.line >= chunk.metadata.lineRangeStart &&
          candidate.line <= chunk.metadata.lineRangeEnd,
      );
      result.push(
        ...toIndexableChunks(
          [chunk],
          {
            repoId: context.repoId,
            branch: context.branch,
            filePath: relativePath,
            framework,
            language,
            artifactType: file.artifactType === "test" ? "test" : "code",
          },
          {
            apiRoute: route?.path ?? null,
            apiMethod: route?.method ?? null,
            apiHandler: route?.handler ?? null,
            routeMiddlewares: route?.middlewares ?? [],
          },
        ),
      );
    }
    return assignIds(result);
  }

  if (ext === ".sql" || ext === ".prisma") {
    const schema = context.extractors.extractSqlSchema(
      file.content,
      relativePath,
    );
    const chunks: IndexableChunk[] = [];
    const lines = file.content.split("\n");

    if (schema.tables.length > 0) {
      for (const table of schema.tables) {
        const start = table.lineStart ?? 1;
        const end = table.lineEnd ?? lines.length;
        const tableText = lines.slice(start - 1, end).join("\n");
        if (!tableText.trim()) continue;
        const tableChunks = context.chunker.createArtifactChunks(
          tableText,
          relativePath,
          {
            artifactType: "schema",
            symbolName: table.name,
            symbolType: "db_table",
            lineStart: start,
            lineEnd: end,
          },
        );
        chunks.push(
          ...toIndexableChunks(
            tableChunks,
            {
              repoId: context.repoId,
              branch: context.branch,
              filePath: relativePath,
              framework,
              language,
              artifactType: "schema",
            },
            { dbTable: table.name },
          ),
        );
      }
    } else if (file.content.trim()) {
      const artifactChunks = context.chunker.createArtifactChunks(
        file.content,
        relativePath,
        {
          artifactType: "schema",
          symbolName: path.basename(relativePath),
          symbolType: "schema",
          lineStart: 1,
          lineEnd: lines.length,
        },
      );
      chunks.push(
        ...toIndexableChunks(artifactChunks, {
          repoId: context.repoId,
          branch: context.branch,
          filePath: relativePath,
          framework,
          language,
          artifactType: "schema",
        }),
      );
    }
    return assignIds(chunks);
  }

  if (
    ext === ".md" ||
    ext === ".mdx" ||
    ext === ".markdown" ||
    lowerBase.startsWith("readme") ||
    lowerBase.startsWith("changelog") ||
    lowerBase.startsWith("license")
  ) {
    const sections = context.extractors.extractMarkdownSections(file.content);
    const lines = file.content.split("\n");
    const chunks: IndexableChunk[] = [];
    for (const section of sections) {
      if (!section.content.trim() && !section.heading) continue;
      const rawSection = lines
        .slice(section.lineStart - 1, section.lineEnd)
        .join("\n");
      if (!rawSection.trim()) continue;
      const sectionChunks = context.chunker.createArtifactChunks(
        rawSection,
        relativePath,
        {
          artifactType: "doc",
          symbolName: section.heading || path.basename(relativePath),
          symbolType: section.heading ? "section" : "doc",
          lineStart: section.lineStart,
          lineEnd: section.lineEnd,
        },
      );
      chunks.push(
        ...toIndexableChunks(sectionChunks, {
          repoId: context.repoId,
          branch: context.branch,
          filePath: relativePath,
          framework,
          language,
          artifactType: "doc",
        }),
      );
    }
    return assignIds(chunks);
  }

  if (file.artifactType === "config") {
    const parsedConfig = context.extractors.extractConfigFromContent(
      file.content,
      relativePath,
    );
    const configKeys = Object.keys(parsedConfig).slice(0, 20).join(",");
    const artifactChunks = context.chunker.createArtifactChunks(
      file.content,
      relativePath,
      {
        artifactType: "config",
        symbolName: path.basename(relativePath),
        symbolType: "config",
        lineStart: 1,
        lineEnd: file.lineCount,
      },
    );
    return assignIds(
      toIndexableChunks(
        artifactChunks,
        {
          repoId: context.repoId,
          branch: context.branch,
          filePath: relativePath,
          framework,
          language,
          artifactType: "config",
        },
        { configKey: configKeys || null },
      ),
    );
  }

  // Remaining text artifacts (fallback): chunk as unknown text artifact.
  const fallbackChunks = context.chunker.createArtifactChunks(
    file.content,
    relativePath,
    {
      artifactType: file.artifactType,
      symbolName: path.basename(relativePath),
      symbolType: file.artifactType,
      lineStart: 1,
      lineEnd: file.lineCount,
    },
  );
  return assignIds(
    toIndexableChunks(fallbackChunks, {
      repoId: context.repoId,
      branch: context.branch,
      filePath: relativePath,
      framework,
      language,
      artifactType: file.artifactType,
    }),
  );
}

async function loadPreviousSnapshot(
  db: QueryableDb | null,
  repoId: string,
  branch: string,
): Promise<{
  files: Map<string, string>;
  chunkHashes: Map<string, string[]>;
}> {
  const files = new Map<string, string>();
  const chunkHashes = new Map<string, string[]>();
  if (!db) return { files, chunkHashes };

  const fileResult = await db.query(
    "SELECT file_path, content_hash FROM indexed_files WHERE repo_id = $1 AND branch = $2",
    [repoId, branch],
  );
  for (const row of (fileResult.rows ?? []) as Array<{
    file_path: string;
    content_hash: string;
  }>) {
    files.set(row.file_path, row.content_hash);
  }

  const chunkResult = await db.query(
    "SELECT file_path, chunk_hash FROM chunks WHERE repo_id = $1 AND branch = $2",
    [repoId, branch],
  );
  for (const row of (chunkResult.rows ?? []) as Array<{
    file_path: string;
    chunk_hash: string;
  }>) {
    const list = chunkHashes.get(row.file_path) ?? [];
    if (!list.includes(row.chunk_hash)) list.push(row.chunk_hash);
    chunkHashes.set(row.file_path, list);
  }
  return { files, chunkHashes };
}

function createDefaultEmbeddingProvider(): EmbeddingProvider | null {
  const provider = (process.env.EMBEDDING_PROVIDER ?? "ollama").toLowerCase();
  if (provider !== "ollama" && provider !== "openai") return null;
  const baseUrl = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";
  const model = process.env.OLLAMA_EMBED_MODEL ?? "nomic-embed-text";
  const timeout = Number(process.env.OLLAMA_TIMEOUT_SECONDS ?? "60");
  return new OllamaOpenAIEmbeddingProvider(
    baseUrl,
    model,
    Number.isFinite(timeout) ? timeout : 60,
  );
}

async function embedChangedChunks(
  changes: IndexChange[],
  provider: EmbeddingProvider | null,
  db: QueryableDb | null,
  log: (message: string) => void,
  progress?: ProgressReporter,
): Promise<{ embedded: number; reused: number }> {
  const uniqueByHash = new Map<string, IndexableChunk[]>();
  for (const change of changes) {
    for (const chunk of change.newChunks ?? []) {
      const list = uniqueByHash.get(chunk.chunkHash) ?? [];
      list.push(chunk);
      uniqueByHash.set(chunk.chunkHash, list);
    }
  }
  if (uniqueByHash.size === 0) return { embedded: 0, reused: 0 };

  let reused = 0;
  const hashes = Array.from(uniqueByHash.keys());
  if (db) {
    try {
      const existing = await db.query(
        `SELECT chunk_hash, embedding, embedding_model, embedding_dimensions
         FROM chunks
         WHERE chunk_hash = ANY($1::text[]) AND embedding IS NOT NULL`,
        [hashes],
      );
      for (const row of (existing.rows ?? []) as Array<{
        chunk_hash: string;
        embedding: string | number[];
        embedding_model: string | null;
        embedding_dimensions: number | null;
      }>) {
        const chunks = uniqueByHash.get(row.chunk_hash);
        if (!chunks) continue;
        let embedding: number[] | null = null;
        if (Array.isArray(row.embedding)) {
          embedding = row.embedding;
        } else {
          try {
            const parsed = JSON.parse(row.embedding);
            if (Array.isArray(parsed)) embedding = parsed as number[];
          } catch {
            embedding = null;
          }
        }
        if (!embedding) continue;
        for (const chunk of chunks) {
          chunk.embedding = embedding;
          chunk.embeddingModel =
            row.embedding_model ?? provider?.modelId ?? null;
          chunk.embeddingDimensions =
            row.embedding_dimensions ?? embedding.length;
        }
        reused++;
        uniqueByHash.delete(row.chunk_hash);
      }
    } catch {
      // Existing embedding lookup is an optimization; continue if unavailable.
    }
  }

  if (!provider) {
    return { embedded: 0, reused };
  }

  const pending = Array.from(uniqueByHash.values()).map((chunks) => chunks[0]);
  const batchSize = 32;
  let embedded = 0;
  progress?.start("embedding", pending.length, "chunks");
  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    try {
      const vectors = await provider.embedBatch(
        batch.map((chunk) => chunk.content),
      );
      if (!Array.isArray(vectors) || vectors.length !== batch.length) {
        throw new Error("Embedding provider returned unexpected batch size");
      }
      batch.forEach((chunk, index) => {
        const vector = vectors[index];
        if (!Array.isArray(vector) || vector.length === 0) return;
        for (const target of uniqueByHash.get(chunk.chunkHash) ?? [chunk]) {
          target.embedding = vector;
          target.embeddingModel = provider.modelId;
          target.embeddingDimensions = vector.length;
        }
        embedded++;
      });
      progress?.tick(Math.min(i + batchSize, pending.length));
    } catch (error) {
      log(
        `  ! Embedding batch failed (${(error as Error).message}); continuing without embeddings`,
      );
      break;
    }
  }

  return { embedded, reused };
}

let cachedAstParser: AstParser | null = null;
async function getAstParser(): Promise<AstParser> {
  if (!cachedAstParser) {
    cachedAstParser = await AstParser.create();
  }
  return cachedAstParser;
}

export async function indexProject(
  project: ProjectEntry,
  options: PipelineOptions & {
    db: QueryableDb | null;
    astParser: AstParser;
    log: (message: string) => void;
  },
): Promise<ProjectPipelineResult> {
  const rootPath = path.resolve(project.rootPath);
  const branch = project.branch || "main";
  const discovery = new RepositoryDiscovery(rootPath, [], {
    customIgnorePatterns: project.excludePatterns,
  });
  const scanner = new FileScanner(discovery);
  const progress = new ProgressReporter(options.log, {
    prefix: `[${project.repoId}] `,
  });
  options.log(`[${project.repoId}] scanning files...`);
  const scannedFiles = await scanner.scanDirectory(
    rootPath,
    project.repoId,
    branch,
  );

  const previous = await loadPreviousSnapshot(
    options.dryRun ? null : options.db,
    project.repoId,
    branch,
  );
  const currentFiles = new Map<string, string>();
  const scannedByPath = new Map<string, ScannedFile>();
  for (const file of scannedFiles) {
    currentFiles.set(file.relativePath, file.sha256);
    scannedByPath.set(file.relativePath, file);
  }

  const indexer = new IncrementalIndexer();
  const preliminaryChanges = indexer.detectChanges(
    previous.files,
    currentFiles,
    project.repoId,
    branch,
  );

  const changedPaths = new Set(
    preliminaryChanges
      .filter((change) => change.changeType !== "deleted")
      .map((change) => change.filePath),
  );

  const context: BuildContext = {
    repoId: project.repoId,
    branch,
    astParser: options.astParser,
    semanticExtractor: new TsSemanticExtractor({
      projectRoot: rootPath,
      excludePatterns: project.excludePatterns,
    }),
    chunker: new Chunker(options.maxTokens ?? 400),
    extractors: new NonCodeExtractors(),
    languageDetector: new LanguageDetector(),
    frameworkDetector: new FrameworkDetector(),
  };

  const chunksByFile = new Map<string, IndexableChunk[]>();
  if (changedPaths.size > 0) {
    progress.start("chunking", changedPaths.size, "files");
    let processedFiles = 0;
    for (const relativePath of changedPaths) {
      const file = scannedByPath.get(relativePath);
      if (!file) continue;
      chunksByFile.set(relativePath, await buildChunksForFile(file, context));
      progress.tick(++processedFiles);
    }
  }

  const changes = indexer.detectChanges(
    previous.files,
    currentFiles,
    project.repoId,
    branch,
    {
      previousChunkHashes: previous.chunkHashes,
      newChunks: chunksByFile,
    },
  );

  let embedded = 0;
  let reused = 0;
  if (!options.dryRun && options.embed !== false) {
    const provider =
      options.embeddingProvider !== undefined
        ? options.embeddingProvider
        : createDefaultEmbeddingProvider();
    const embeddingStats = await embedChangedChunks(
      changes,
      provider,
      options.db,
      options.log,
      progress,
    );
    embedded = embeddingStats.embedded;
    reused = embeddingStats.reused;
  }

  if (!options.dryRun && options.db) {
    options.log(`[${project.repoId}] storing changes...`);
    await indexer.applyChanges(changes, options.db);
  }

  let graphNodes = 0;
  let graphEdges = 0;
  if (!options.dryRun && options.db && options.graph !== false) {
    options.log(`[${project.repoId}] building graph...`);
    let analysis: ProjectGraphAnalysis | undefined;
    if (changes.length > 0) {
      try {
        analysis = await analyzeProjectGraph({
          repoId: project.repoId,
          branch,
          rootPath,
          files: scannedFiles.map((file) => ({
            filePath: file.relativePath,
            content: file.content,
          })),
        });
      } catch (error) {
        options.log(
          `  ! Semantic graph analysis failed (${(error as Error).message}); using chunk-only graph`,
        );
      }
    }
    const graphResult = await new GraphBuilder(analysis).applyChanges(
      changes,
      options.db,
    );
    graphNodes = graphResult.nodesWritten;
    graphEdges = graphResult.edgesWritten;
  }

  const counts = { added: 0, modified: 0, renamed: 0, deleted: 0 };
  for (const change of changes) counts[change.changeType]++;
  const chunksCreated = Array.from(chunksByFile.values()).reduce(
    (sum, chunks) => sum + chunks.length,
    0,
  );

  const result: ProjectPipelineResult = {
    repoId: project.repoId,
    branch,
    rootPath,
    filesScanned: scannedFiles.length,
    filesChanged: changes.length,
    filesIndexed: chunksByFile.size,
    chunksCreated,
    chunksEmbedded: embedded,
    chunksReusedEmbeddings: reused,
    graphNodes,
    graphEdges,
    changes: counts,
  };

  options.log(
    `[${project.repoId}] scanned=${result.filesScanned} changed=${result.filesChanged} ` +
      `chunks=${result.chunksCreated} embedded=${result.chunksEmbedded} ` +
      `reused=${result.chunksReusedEmbeddings} ` +
      `graphNodes=${result.graphNodes} graphEdges=${result.graphEdges} ` +
      `(added=${counts.added}, modified=${counts.modified}, renamed=${counts.renamed}, deleted=${counts.deleted})`,
  );

  return result;
}

export async function runPipeline(
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const log = options.log ?? ((message: string) => console.log(message));
  const projects = resolveProjects(options);

  if (projects.length === 0) {
    return {
      projects: [],
      totals: {
        filesScanned: 0,
        filesChanged: 0,
        filesIndexed: 0,
        chunksCreated: 0,
        chunksEmbedded: 0,
        graphNodes: 0,
        graphEdges: 0,
        changes: { added: 0, modified: 0, renamed: 0, deleted: 0 },
      },
    };
  }

  let ownedPool: Pool | null = null;
  let db: QueryableDb | null = null;
  if (!options.dryRun) {
    if (options.db) {
      db = options.db as QueryableDb;
    } else {
      const databaseUrl =
        options.databaseUrl ?? process.env.DATABASE_URL ?? undefined;
      if (!databaseUrl) {
        throw new Error(
          "DATABASE_URL is required for indexing (or pass --dry-run)",
        );
      }
      ownedPool = new Pool({ connectionString: databaseUrl });
      db = ownedPool as unknown as QueryableDb;
    }
    await ensureRetrievalSchema(db as unknown as SqlClient);
    if (options.graph !== false) {
      await ensureGraphSchema(db as unknown as SqlClient);
    }
  }

  const astParser = await getAstParser();
  const results: ProjectPipelineResult[] = [];

  try {
    for (const project of projects) {
      results.push(
        await indexProject(project, {
          ...options,
          db,
          astParser,
          log,
        }),
      );
    }
  } finally {
    if (ownedPool) {
      await ownedPool.end();
    }
  }

  const totals: PipelineResult["totals"] = {
    filesScanned: 0,
    filesChanged: 0,
    filesIndexed: 0,
    chunksCreated: 0,
    chunksEmbedded: 0,
    graphNodes: 0,
    graphEdges: 0,
    changes: { added: 0, modified: 0, renamed: 0, deleted: 0 },
  };
  for (const result of results) {
    totals.filesScanned += result.filesScanned;
    totals.filesChanged += result.filesChanged;
    totals.filesIndexed += result.filesIndexed;
    totals.chunksCreated += result.chunksCreated;
    totals.chunksEmbedded += result.chunksEmbedded;
    totals.graphNodes += result.graphNodes;
    totals.graphEdges += result.graphEdges;
    totals.changes.added += result.changes.added;
    totals.changes.modified += result.changes.modified;
    totals.changes.renamed += result.changes.renamed;
    totals.changes.deleted += result.changes.deleted;
  }

  log(
    `Indexing complete: projects=${results.length} scanned=${totals.filesScanned} ` +
      `changed=${totals.filesChanged} chunks=${totals.chunksCreated} ` +
      `embedded=${totals.chunksEmbedded} graphNodes=${totals.graphNodes} ` +
      `graphEdges=${totals.graphEdges}`,
  );

  return { projects: results, totals };
}

export interface CliArgs {
  configPath?: string;
  repoId?: string;
  rootPath?: string;
  branch?: string;
  maxTokens?: number;
  embed: boolean;
  graph: boolean;
  dryRun: boolean;
  verbose: boolean;
}

export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    embed: true,
    graph: true,
    dryRun: false,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    switch (arg) {
      case "--config":
        args.configPath = next();
        break;
      case "--repo":
        args.repoId = next();
        break;
      case "--path":
        args.rootPath = next();
        break;
      case "--branch":
        args.branch = next();
        break;
      case "--max-tokens": {
        const value = Number(next());
        if (!Number.isFinite(value) || value < 32) {
          throw new Error("--max-tokens must be a number >= 32");
        }
        args.maxTokens = Math.floor(value);
        break;
      }
      case "--no-embed":
        args.embed = false;
        break;
      case "--no-graph":
        args.graph = false;
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--verbose":
        args.verbose = true;
        break;
      default:
        if (arg.startsWith("--")) {
          throw new Error(`Unknown option: ${arg}`);
        }
    }
  }
  return args;
}

export async function main(
  argv: string[] = process.argv.slice(2),
): Promise<void> {
  const parsed = parseCliArgs(argv);
  const result = await runPipeline({
    configPath: parsed.configPath,
    repoId: parsed.repoId,
    rootPath: parsed.rootPath,
    branch: parsed.branch,
    maxTokens: parsed.maxTokens,
    embed: parsed.embed,
    graph: parsed.graph,
    dryRun: parsed.dryRun,
    log: parsed.verbose
      ? (message) => console.log(message)
      : (message) => process.stdout.write(message + "\n"),
  });
  if (parsed.dryRun) {
    process.stdout.write(
      `Dry run complete: projects=${result.projects.length}, chunks=${result.totals.chunksCreated}\n`,
    );
  }
}

if (typeof require !== "undefined" && require.main === module) {
  main().catch((error) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  });
}
