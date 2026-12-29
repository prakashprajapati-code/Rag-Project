/**
 * Ai-RAG System - Independent Standalone Server
 *
 * Exposes RAG as a standalone HTTP server with:
 * - REST + SSE endpoints
 * - MCP server for IDE/agent integration
 * - Auto-index on startup
 * - Health monitoring
 */

import "dotenv/config";

import express, { Request, Response } from "express";
import http from "http";
import { execSync } from "node:child_process";
import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import { EnvConfig } from "../config/env";
import {
  loadProjectsConfig,
  getProjects,
  getAutoIndexProjects,
  createAdHocProject,
} from "../config/projects";
import { resolveModelProfile } from "../context/model-profiles";

// ---------------------------------------------------------------------------
// Database pool setup using pg (not neon)
// ---------------------------------------------------------------------------

const DATABASE_URL = EnvConfig.DATABASE_URL || "postgresql://localhost/ai_rag";
const pool = new Pool({
  connectionString: DATABASE_URL,
});

// ---------------------------------------------------------------------------
// Express app setup
// ---------------------------------------------------------------------------

const PORT = EnvConfig.PORT || 3100;
const NODE_ENV = EnvConfig.NODE_ENV || "development";
const AUTO_INDEX_ON_START = process.env.AUTO_INDEX_ON_START === "true";

// Create Express app
const app: express.Express = express();
const server = http.createServer(app);

// ---------------------------------------------------------------------------
// Socket.IO for real-time features (SSE streaming)
// ---------------------------------------------------------------------------

import { Server as SocketIOServer } from "socket.io";

const io = new SocketIOServer(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

// ---------------------------------------------------------------------------
// Engine instances (initialized lazily)
// ---------------------------------------------------------------------------

export interface EmbeddingProviderType {
  getInstance: () => EmbeddingProviderType;
  // Add relevant methods here
}

export let embeddingProvider: any = {};
export let retrievalEngine: any = {};
export const retrievalAgenticQuery: any = {};
export let graphTraversal: any = {};
export let modelProfile: any = {};

// ---------------------------------------------------------------------------
// Job tracking interface
// ---------------------------------------------------------------------------

export interface IndexingJob {
  id: string;
  repoId: string;
  status: "pending" | "running" | "indexing" | "complete" | "failed";
  progress: number; // 0-100
  message: string;
  startedAt: Date;
  completedAt?: Date;
}

const indexingActiveJobs: Record<string, IndexingJob> = {};
let nextIndexingJobId = 1;

// ---------------------------------------------------------------------------
// Express middleware
// ---------------------------------------------------------------------------

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Health check endpoint
app.get("/health", (req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: "ai-rag",
    version: "0.1.0",
    environment: NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});

// Projects listing endpoint
app.get("/api/projects", async (req: Request, res: Response) => {
  try {
    const { config } = loadProjectsConfig();
    const projects = getProjects(config);

    // Enrich with sync status from DB
    const projectDetails = await Promise.all(
      projects.map(async (project) => {
        const repoId = project.repoId;
        const pool = new Pool({
          connectionString: EnvConfig.DATABASE_URL,
        });
        // Count chunks for this project
        const chunkCountResult = await pool.query(
          `select count(*) as count from chunks where repo_id = $1`,
          [repoId],
        );
        const chunkCount = Number(chunkCountResult.rows[0].count);

        // Get latest commit sha from repositories table
        const repoRowResult = await pool.query(
          `select commit_sha as "commitSha" from repositories where repo_id = $1 limit 1`,
          [repoId],
        );
        const repoRow = repoRowResult.rows[0];

        await pool.end();

        return {
          repoId: project.repoId,
          rootPath: project.rootPath,
          branch: project.branch,
          autoIndexOnBoot: project.autoIndexOnBoot,
          excludePatterns: project.excludePatterns,
          chunkCount: chunkCount > 0 ? chunkCount : 0,
          lastCommit: repoRow ? repoRow.commitSha : null,
          syncStatus: "synced",
        };
      }),
    );

    res.json({
      projects: projectDetails,
      total: projectDetails.length,
    });
  } catch (error) {
    console.error("Error fetching projects:", error);
    res.status(500).json({ error: "Failed to load projects config" });
  }
});

// ---------------------------------------------------------------------------
// Query endpoint — REST + SSE streaming
// ---------------------------------------------------------------------------

app.post("/api/query", async (req: Request, res: Response) => {
  const {
    question,
    repoId,
    topK = 10,
    configuration = "hybrid",
  } = req.body || {};

  if (!question) {
    return res
      .status(400)
      .json({ error: "Missing 'question' in request body" });
  }

  // Determine which repo to search
  const targetRepoId = repoId || "express-project";

  try {
    // Ensure engines are initialized
    await ensureEnginesInitialized();

    // Run retrieval based on configuration
    let results: any[] = [];

    switch (configuration) {
      case "vector": {
        results =
          (await retrievalEngine?.vectorSearch(question, targetRepoId, topK)) ||
          [];
        break;
      }
      case "lexical": {
        results =
          (await retrievalEngine?.lexicalSearch(
            question,
            targetRepoId,
            topK,
          )) || [];
        break;
      }
      case "hybrid": {
        results =
          (await retrievalEngine?.hybridSearch(question, targetRepoId, topK)) ||
          [];
        break;
      }
      case "hybrid+graph": {
        results =
          (await retrievalEngine?.hybridWithGraphSearch(
            question,
            targetRepoId,
            topK,
          )) || [];
        break;
      }
      case "agentic": {
        results = await retrievalAgenticQuery(question, targetRepoId, topK);
        break;
      }
      default:
        results =
          (await retrievalEngine?.hybridSearch(question, targetRepoId, topK)) ||
          [];
    }

    // Stream results via SSE/Socket.IO
    const resultStream = {
      question,
      results,
      configuration,
      timestamp: new Date().toISOString(),
    };

    // Send initial response
    res.json(resultStream);

    // Also push via Socket.IO for SSE-capable clients
    io.emit("query-results", resultStream);
  } catch (error) {
    console.error("Query error:", error);
    res.status(500).json({
      error: "Query processing failed",
      details: (error as Error).message,
    });
  }
});

// SSE streaming endpoint for long-running queries
app.get("/api/query/stream", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  // Send initial message
  res.write(`event: connected\ndata: {"status":"connected"}\n\n`);

  // Keep connection alive — client can send retry/timeout messages
  req.on("close", () => {
    console.log("Client disconnected from query stream");
  });
});

// Index endpoint
app.post("/api/index", async (req: Request, res: Response) => {
  const { repoId, path: explicitPath } = req.body || {};

  try {
    const jobId = `index-${nextIndexingJobId++}`;
    indexingActiveJobs[jobId] = {
      id: jobId,
      repoId: repoId || "unknown",
      status: "pending",
      progress: 0,
      message: "Job created, waiting to start",
      startedAt: new Date(),
      completedAt: undefined,
    };

    // If a specific path is provided, create an ad-hoc project
    if (explicitPath) {
      const adHocProject = createAdHocProject({
        rootPath: explicitPath,
        repoId,
      });
      // Run indexing pipeline
      await runIndexingPipeline(adHocProject);
      indexingActiveJobs[jobId].status = "complete";
      indexingActiveJobs[jobId].progress = 100;
      indexingActiveJobs[jobId].message = "Indexing completed successfully";
    } else if (repoId) {
      // Index specific repo
      indexingActiveJobs[jobId].status = "indexing";
      indexingActiveJobs[jobId].progress = 10;

      const project = getAutoIndexProjects(loadProjectsConfig().config).find(
        (p: any) => p.repoId === repoId,
      );

      if (project) {
        await runIndexingPipeline(project);
        indexingActiveJobs[jobId].status = "complete";
        indexingActiveJobs[jobId].progress = 100;
        indexingActiveJobs[jobId].message = "Indexing completed successfully";
      } else {
        indexingActiveJobs[jobId].status = "failed";
        indexingActiveJobs[jobId].message =
          `Project ${repoId} not found in auto-index config`;
      }
    } else {
      // Index all projects
      indexingActiveJobs[jobId].status = "indexing";
      indexingActiveJobs[jobId].progress = 10;

      const config = loadProjectsConfig().config;
      const autoIndexProjects = getAutoIndexProjects(config);

      // Run indexing for each project in sequence
      for (const project of autoIndexProjects) {
        const progressIncrement = Math.floor(
          80 / Math.max(autoIndexProjects.length, 1),
        );
        indexingActiveJobs[jobId].progress = Math.min(
          indexingActiveJobs[jobId].progress + progressIncrement,
          90,
        );
        await runIndexingPipeline(project);
      }

      indexingActiveJobs[jobId].status = "complete";
      indexingActiveJobs[jobId].progress = 100;
      indexingActiveJobs[jobId].message = "All projects indexed successfully";
    }

    // Notify via Socket.IO
    io.emit("job-status", indexingActiveJobs[jobId]);

    res.json({
      jobId,
      status: indexingActiveJobs[jobId].status,
      message: indexingActiveJobs[jobId].message,
    });
  } catch (error) {
    console.error("Indexing error:", error);
    const jobId = `index-${nextIndexingJobId++}`;
    indexingActiveJobs[jobId] = {
      id: jobId,
      repoId: repoId || "unknown",
      status: "failed",
      progress: 0,
      message: (error as Error).message,
      startedAt: new Date(),
      completedAt: new Date(),
    };
    res
      .status(500)
      .json({ error: "Indexing failed", details: (error as Error).message });
  }
});

// Job status endpoint
app.get("/api/jobs/:id", (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  const job = indexingActiveJobs[id];

  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }

  res.json(job);
});

// ---------------------------------------------------------------------------
// MCP (Model Context Protocol) Server
// ---------------------------------------------------------------------------

/**
 * MCP endpoints are mounted under /mcp
 * All tools are scoped by repo_id / project_path
 */

// List available projects
app.get("/mcp/list_projects", async (req: Request, res: Response) => {
  try {
    const { config } = loadProjectsConfig();
    const projects = getProjects(config).map((p: any) => ({
      repoId: p.repoId,
      rootPath: p.rootPath,
      branch: p.branch,
    }));
    res.json({ success: true, data: { projects, total: projects.length } });
  } catch (error) {
    console.error("MCP list_projects error:", error);
    res.status(500).json({ success: false, error: "Failed to list projects" });
  }
});

// Index a project via MCP
app.post("/mcp/index_project", async (req: Request, res: Response) => {
  const { repoId, path: explicitPath } = req.body || {};

  try {
    let project: any;
    if (explicitPath) {
      project = {
        repoId,
        rootPath: explicitPath,
        branch: "main",
        autoIndexOnBoot: true,
      };
    } else if (repoId) {
      const result = await findProjectByRepoId(repoId);
      if (!result) {
        return res
          .status(404)
          .json({ success: false, error: `Project ${repoId} not found` });
      }
      project = result.project;
    } else {
      const autoIndexProjects = getAutoIndexProjects(
        loadProjectsConfig().config,
      );
      if (autoIndexProjects.length === 0) {
        return res.status(400).json({
          success: false,
          error: "No projects with autoIndexOnBoot=true configured",
        });
      }
      project = autoIndexProjects[0];
    }

    // Run indexing pipeline
    await runIndexingPipeline(project);
    res.json({
      success: true,
      data: { repoId: project.repoId, status: "indexing_started" },
    });
  } catch (error) {
    console.error("MCP index_project error:", error);
    res.status(500).json({
      success: false,
      error: "Indexing failed",
      details: (error as Error).message,
    });
  }
});

// Search code via MCP
app.post("/mcp/search_code", async (req: Request, res: Response) => {
  const { query, repoId, topK = 10 } = req.body || {};

  if (!query) {
    return res
      .status(400)
      .json({ success: false, error: "Missing 'query' in request body" });
  }

  try {
    await ensureEnginesInitialized();
    const results =
      (await retrievalEngine?.hybridSearch(query, repoId, topK)) || [];
    res.json({
      success: true,
      data: { query, results, total: results.length, configuration: "hybrid" },
    });
  } catch (error) {
    console.error("MCP search_code error:", error);
    res.status(500).json({
      success: false,
      error: "Search failed",
      details: (error as Error).message,
    });
  }
});

// Get file via MCP
app.post("/mcp/get_file", async (req: Request, res: Response) => {
  const { repoId, filePath, lineStart, lineEnd } = req.body || {};

  if (!filePath) {
    return res
      .status(400)
      .json({ success: false, error: "Missing 'filePath' in request body" });
  }

  try {
    let targetRepoId = repoId || "express-project";
    const { config } = loadProjectsConfig();
    const project = getProjects(config).find(
      (p: any) => p.repoId === targetRepoId,
    );

    if (!project) {
      return res
        .status(404)
        .json({ success: false, error: `Project ${targetRepoId} not found` });
    }

    const fullPath = path.resolve(project.rootPath, filePath);

    if (!fs.existsSync(fullPath)) {
      return res
        .status(404)
        .json({ success: false, error: `File not found: ${fullPath}` });
    }

    const content = fs.readFileSync(fullPath, "utf8");
    const lines = content.split("\n");
    const startIdx = Math.max(0, (lineStart || 1) - 1);
    const endIdx = Math.min(lines.length, lineEnd || lines.length);
    const filteredLines = lines.slice(startIdx, endIdx);
    const fileContent = filteredLines.join("\n");

    const MAX_LINES = 500;
    const lineCount = filteredLines.length;
    let displayContent = fileContent;
    if (lineCount > MAX_LINES) {
      const excess = lineCount - MAX_LINES;
      displayContent = `${fileContent.substring(0, fileContent.lastIndexOf("\n", fileContent.split("\n").slice(0, MAX_LINES).join("\n").length + 1 - 1))}...\n[Content truncated: ${excess} additional lines omitted]`;
    }

    res.json({
      success: true,
      data: {
        repoId: targetRepoId,
        filePath,
        lineStart: lineStart || 1,
        lineEnd: lineEnd || lines.length,
        totalLines: lines.length,
        content: displayContent,
        lineCount,
        truncated: lineCount > MAX_LINES,
      },
    });
  } catch (error) {
    console.error("MCP get_file error:", error);
    res.status(500).json({
      success: false,
      error: "Failed to get file",
      details: (error as Error).message,
    });
  }
});

// ---------------------------------------------------------------------------
// Background indexing pipeline
// ---------------------------------------------------------------------------

async function runIndexingPipeline(project: any): Promise<void> {
  console.log(
    `📦 Starting indexing pipeline for ${project.repoId} at ${project.rootPath}`,
  );

  try {
    if (!fs.existsSync(project.rootPath)) {
      throw new Error(
        `Repository root path does not exist: ${project.rootPath}`,
      );
    }

    const pipelinePath = path.resolve(
      process.cwd(),
      "src/indexers/pipeline.ts",
    );
    if (!fs.existsSync(pipelinePath)) {
      throw new Error(`Indexing pipeline not found at ${pipelinePath}`);
    }

    const env = {
      ...process.env,
      REPO_ID: project.repoId,
      PROJECT_ROOT: project.rootPath,
      PROJECT_BRANCH: project.branch || "main",
    };
    execSync(`npx tsx ${pipelinePath}`, { env, stdio: "inherit" });

    console.log(`✅ Indexing pipeline completed for ${project.repoId}`);
  } catch (error) {
    console.error(`❌ Indexing pipeline failed for ${project.repoId}:`, error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Ensure engines initialized
// ---------------------------------------------------------------------------

async function ensureEnginesInitialized(): Promise<void> {
  if (embeddingProvider) return;

  try {
    const embeddingModule: any = await import("../embeddings/provider.js");
    embeddingProvider = (
      embeddingModule.default?.EmbeddingProvider ||
      embeddingModule.EmbeddingProvider ||
      {}
    ).getInstance();

    const retrievalModule: any = await import("../retrieval/hybrid-engine.js");
    retrievalEngine = (
      retrievalModule.default?.HybridRetrievalEngine ||
      retrievalModule.HybridRetrievalEngine ||
      {}
    ).getInstance();

    const graphModule: any = await import("../graph/traversal.js");
    graphTraversal = (
      graphModule.default?.GraphTraversal ||
      graphModule.GraphTraversal ||
      {}
    ).getInstance();

    modelProfile = resolveModelProfile();

    console.log("✅ All engines initialized successfully");
  } catch (error) {
    console.error("Failed to initialize engines:", error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Find project by repoId
// ---------------------------------------------------------------------------

async function findProjectByRepoId(repoId: string): Promise<any> {
  const config = loadProjectsConfig().config;
  return getProjects(config).find((p: any) => p.repoId === repoId);
}

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

function startServer(): void {
  server.listen(PORT, () => {
    console.log(`🚀 Ai-RAG Server running at http://127.0.0.1:${PORT}`);
    console.log(`   Health:   http://127.0.0.1:${PORT}/health`);
    console.log(`   Projects: http://127.0.0.1:${PORT}/api/projects`);
    console.log(`   API:      http://127.0.0.1:${PORT}/api/query`);
    console.log(`   MCP:      http://127.0.0.1:${PORT}/mcp/`);
    console.log(`   \nEnvironment: ${NODE_ENV}`);
    console.log(`   Auto-index on start: ${AUTO_INDEX_ON_START}`);

    if (AUTO_INDEX_ON_START) {
      console.log("📦 Auto-indexing all configured projects on startup...");
      const autoIndexProjects = getAutoIndexProjects(
        loadProjectsConfig().config,
      );
      autoIndexProjects.forEach((project) => {
        runIndexingPipeline(project).catch((err) =>
          console.error(`Auto-index failed for ${project.repoId}:`, err),
        );
      });
    }
  });

  const shutdown = (signal: string) => {
    console.log(`\n${signal} received ... shutting down`);
    server.close(() => {
      console.log("HTTP server closed");
      process.exit(0);
    });
    setTimeout(() => {
      console.error("Forced exit after 30s");
      process.exit(1);
    }, 30000);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

export { startServer, app, pool, ensureEnginesInitialized };

if (require.main === module) {
  startServer();
}
