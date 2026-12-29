/**
 * Ai-RAG Indexing Queue
 *
 * Handles async background job queue for repo indexing + status endpoint.
 * Exported functions are used by the server and CLI.
 */

import "dotenv/config";
import {
  loadProjectsConfig,
  getProjects,
  createAdHocProject,
  ProjectEntry,
} from "../config/projects";
import { execSync } from "child_process";
import path from "node:path";
import fs from "node:fs";

// ---------------------------------------------------------------------------
// Job tracking interface
// ---------------------------------------------------------------------------

export interface IndexingJob {
  id: string;
  repoId: string;
  status: "pending" | "running" | "complete" | "failed";
  progress: number; // 0-100
  message: string;
  startedAt: Date;
  completedAt?: Date;
}

const activeJobs: Record<string, IndexingJob> = {};
let nextJobId = 1;

// ---------------------------------------------------------------------------
// Create a new indexing job
// ---------------------------------------------------------------------------

export function createIndexingJob(repoId: string): IndexingJob {
  const jobId = `idx-${Date.now()}-${nextJobId++}`;
  const job: IndexingJob = {
    id: jobId,
    repoId,
    status: "pending",
    progress: 0,
    message: "Job created, waiting to start",
    startedAt: new Date(),
    completedAt: undefined,
  };
  activeJobs[jobId] = job;
  return job;
}

// ---------------------------------------------------------------------------
// Update job progress
// ---------------------------------------------------------------------------

export function updateJobProgress(
  jobId: string,
  progress: number,
  message: string,
): void {
  const job = activeJobs[jobId];
  if (job) {
    job.progress = progress;
    job.message = message;
  }
}

// ---------------------------------------------------------------------------
// Complete a job
// ---------------------------------------------------------------------------

export function completeJob(
  jobId: string,
  message: string = "Indexing completed",
): void {
  const job = activeJobs[jobId];
  if (job) {
    job.status = "complete";
    job.progress = 100;
    job.message = message;
    job.completedAt = new Date();
  }
}

// ---------------------------------------------------------------------------
// Fail a job
// ---------------------------------------------------------------------------

export function failJob(jobId: string, error: Error): void {
  const job = activeJobs[jobId];
  if (job) {
    job.status = "failed";
    job.progress = 0;
    job.message = `Failed: ${error.message}`;
    job.completedAt = new Date();
  }
}

// ---------------------------------------------------------------------------
// Get job status
// ---------------------------------------------------------------------------

export function getJobStatus(jobId: string): IndexingJob | null {
  return activeJobs[jobId] || null;
}

// ---------------------------------------------------------------------------
// List all active jobs
// ---------------------------------------------------------------------------

export function listActiveJobs(): IndexingJob[] {
  return Object.values(activeJobs);
}

// ---------------------------------------------------------------------------
// Resolve projects config path
// ---------------------------------------------------------------------------

export function resolveProjectsConfigPath(explicitPath?: string): string {
  const configured =
    explicitPath ??
    process.env.PROJECTS_CONFIG_PATH ??
    path.join(process.cwd(), "projects.config.json");
  return path.resolve(configured);
}

// ---------------------------------------------------------------------------
// Load projects config
// ---------------------------------------------------------------------------

export function loadProjectsConfigFile(explicitPath?: string): {
  configPath: string;
  config: import("../config/projects").ProjectsConfig;
} {
  const { configPath, config } = loadProjectsConfig(explicitPath);
  return { configPath, config };
}

// ---------------------------------------------------------------------------
// Run indexing for a single project (pipeline entry point)
// ---------------------------------------------------------------------------

/**
 * Run the full M1→M2→M3→M4 indexing pipeline for one project.
 * This is a simplified version that delegates to the existing pipeline.
 * 
 * In production, this would be a proper async job that:
   1. Scans the repo (M1: file discovery, language detection, AST parsing)
   2. Chunks the content (hierarchical AST chunking with header injection)
   3. Embeds chunks (M2: batch embedding with pgvector)
   4. Builds knowledge graph (M4: entity/relationship discovery)
 */
export async function runIndexingPipeline(
  project: ProjectEntry,
): Promise<void> {
  const repoId = project.repoId;
  const rootPath = project.rootPath;
  const branch = project.branch || "main";

  console.log(
    `📦 Starting indexing pipeline for ${repoId} @ ${rootPath} (branch: ${branch})`,
  );

  try {
    // Step 1: Verify root path exists
    if (!fs.existsSync(rootPath)) {
      throw new Error(`Repository root path does not exist: ${rootPath}`);
    }

    // Step 2: Run the existing indexing pipeline (M1 + M2 + M3)
    // The existing pipeline is at src/indexers/pipeline.ts
    const pipelinePath = path.resolve(
      process.cwd(),
      "src/indexers/pipeline.ts",
    );

    if (!fs.existsSync(pipelinePath)) {
      throw new Error(`Indexing pipeline not found at ${pipelinePath}`);
    }

    // Execute via npx tsx to run the pipeline TS file
    const env = {
      ...process.env,
      REPO_ID: repoId,
      PROJECT_ROOT: rootPath,
      PROJECT_BRANCH: branch,
    };

    execSync(`npx tsx ${pipelinePath}`, { env, stdio: "inherit" });

    // Step 3: Post-indexing - verify what was indexed
    console.log(`✅ Indexing pipeline completed for ${repoId}`);
  } catch (error) {
    console.error(`❌ Indexing pipeline failed for ${repoId}:`, error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Index all configured projects (auto-index on server startup)
// ---------------------------------------------------------------------------

export async function indexAllProjects(): Promise<void> {
  const { config } = loadProjectsConfigFile();
  const autoIndexProjects = getProjects(config).filter(
    (p: ProjectEntry) => p.autoIndexOnBoot,
  );

  if (autoIndexProjects.length === 0) {
    console.log(
      "ℹ️  No projects with autoIndexOnBoot=true; skipping auto-index",
    );
    return;
  }

  console.log(
    `📦 Auto-indexing ${autoIndexProjects.length} configured project(s)`,
  );

  for (const project of autoIndexProjects) {
    try {
      await runIndexingPipeline(project);
    } catch (error) {
      console.error(`❌ Auto-index failed for ${project.repoId}:`, error);
    }
  }

  console.log(
    `✅ Auto-index complete for ${autoIndexProjects.length} project(s)`,
  );
}

// ---------------------------------------------------------------------------
// CLI-friendly: index a specific path (ad-hoc project)
// ---------------------------------------------------------------------------

export async function indexPath(
  filePath: string,
  repoId?: string,
): Promise<void> {
  const resolvedPath = path.resolve(filePath);

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Path does not exist: ${resolvedPath}`);
  }

  // Create ad-hoc project entry
  const project = createAdHocProject({ rootPath: resolvedPath, repoId });

  console.log(
    `📦 Indexing ad-hoc project ${project.repoId} at ${project.rootPath}`,
  );

  await runIndexingPipeline(project);
}
