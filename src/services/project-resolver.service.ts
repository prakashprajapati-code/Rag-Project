/**
 * Project Resolver Service
 *
 * Resolves a project entry from projects.config.json without hardcoding any
 * repoId. An explicit repoId must exist; when omitted, the configured projects
 * determine the default (sole project, or the single auto-index project).
 */

import {
  findProject,
  getAutoIndexProjects,
  getProjects,
  loadProjectsConfig,
  type ProjectEntry,
} from "../config/projects";

export class ProjectResolver {
  constructor(private configPath?: string) {}

  /**
   * Resolve the project for a request. Throws a user-facing error when the
   * repoId is unknown, no projects are configured, or the default is ambiguous.
   */
  resolve(repoId?: string): ProjectEntry {
    const { config } = loadProjectsConfig(this.configPath);
    const projects = getProjects(config);

    if (repoId) {
      const project = findProject(config, repoId);
      if (!project) {
        const available = projects.map((p) => p.repoId).join(", ") || "none";
        throw new Error(
          `Project ${repoId} not found. Available projects: ${available}`,
        );
      }
      return project;
    }

    if (projects.length === 0) {
      throw new Error(
        "No projects configured in projects.config.json. Add a project before using this tool.",
      );
    }

    if (projects.length === 1) {
      return projects[0];
    }

    const autoIndexProjects = getAutoIndexProjects(config);
    if (autoIndexProjects.length === 1) {
      return autoIndexProjects[0];
    }

    const available = projects.map((p) => p.repoId).join(", ");
    throw new Error(
      `Multiple projects configured. Specify repoId. Available projects: ${available}`,
    );
  }
}
