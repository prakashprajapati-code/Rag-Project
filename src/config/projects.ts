/**
 * Project Path Registry
 *
 * Zod-validated registry of repositories/projects that can be indexed by the
 * unified multi-project RAG pipeline. Configuration lives in
 * `projects.config.json` at the repository root (or at PROJECTS_CONFIG_PATH).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";

export const projectEntrySchema = z.object({
  repoId: z
    .string()
    .min(1)
    .regex(
      /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
      "repoId must contain only letters, numbers, dots, underscores and dashes",
    ),
  rootPath: z.string().min(1, "rootPath must not be empty"),
  branch: z.string().min(1).default("main"),
  autoIndexOnBoot: z.boolean().default(false),
  excludePatterns: z.array(z.string().min(1)).default([]),
});

export const projectsConfigSchema = z.object({
  projects: z.array(projectEntrySchema).default([]),
});

export type ProjectEntry = z.infer<typeof projectEntrySchema>;
export type ProjectsConfig = z.infer<typeof projectsConfigSchema>;

export const DEFAULT_PROJECTS_CONFIG_PATH = "projects.config.json";

/**
 * Resolve the effective projects config path (explicit argument wins, then
 * PROJECTS_CONFIG_PATH, then cwd/projects.config.json).
 */
export function resolveProjectsConfigPath(explicitPath?: string): string {
  const configured =
    explicitPath ??
    process.env.PROJECTS_CONFIG_PATH ??
    path.join(process.cwd(), DEFAULT_PROJECTS_CONFIG_PATH);
  return path.resolve(configured);
}

/**
 * Parse and validate projects config JSON text.
 */
export function parseProjectsConfig(raw: string): ProjectsConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid projects config JSON: ${(error as Error).message}`,
    );
  }
  return projectsConfigSchema.parse(parsed);
}

/**
 * Read, validate and normalize a projects config file. Relative rootPaths are
 * resolved relative to the config file directory; absolute paths are kept.
 */
export function loadProjectsConfig(configPath?: string): {
  configPath: string;
  config: ProjectsConfig;
} {
  const resolvedPath = resolveProjectsConfigPath(configPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Projects config file not found: ${resolvedPath}`);
  }

  const raw = fs.readFileSync(resolvedPath, "utf8");
  const config = parseProjectsConfig(raw);
  const baseDir = path.dirname(resolvedPath);

  for (const project of config.projects) {
    if (!path.isAbsolute(project.rootPath)) {
      project.rootPath = path.resolve(baseDir, project.rootPath);
    } else {
      project.rootPath = path.resolve(project.rootPath);
    }
  }

  // Reject duplicate repoIds so indexing cannot overwrite an unrelated project.
  const seen = new Set<string>();
  for (const project of config.projects) {
    if (seen.has(project.repoId)) {
      throw new Error(`Duplicate repoId in projects config: ${project.repoId}`);
    }
    seen.add(project.repoId);
  }

  return { configPath: resolvedPath, config };
}

export function getProjects(config: ProjectsConfig): ProjectEntry[] {
  return config.projects;
}

export function findProject(
  config: ProjectsConfig,
  repoId: string,
): ProjectEntry | undefined {
  return config.projects.find((project) => project.repoId === repoId);
}

export function getAutoIndexProjects(config: ProjectsConfig): ProjectEntry[] {
  return config.projects.filter((project) => project.autoIndexOnBoot);
}

function slugifyRepoId(rawPath: string): string {
  const base = path.basename(path.resolve(rawPath));
  const slug = base
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return slug || "project";
}

/**
 * Build an ad-hoc project entry for CLI `index --path <path>` usage.
 */
export function createAdHocProject(options: {
  rootPath: string;
  repoId?: string;
  branch?: string;
  excludePatterns?: string[];
}): ProjectEntry {
  const rootPath = path.resolve(options.rootPath);
  return projectEntrySchema.parse({
    repoId: options.repoId ?? slugifyRepoId(rootPath),
    rootPath,
    branch: options.branch ?? "main",
    autoIndexOnBoot: false,
    excludePatterns: options.excludePatterns ?? [],
  });
}

/**
 * Validate a single project entry against the schema.
 */
export function validateProjectEntry(entry: unknown): ProjectEntry {
  return projectEntrySchema.parse(entry);
}
