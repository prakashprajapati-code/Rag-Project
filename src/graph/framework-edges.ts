/**
 * Framework-Specific Edge Creation for Knowledge Graph
 *
 * Creates graph edges specific to popular frameworks (Express, React, Angular,
 * Django, Flask) based on patterns detected in code. These edges enhance the
 * graph with framework-aware relationships beyond the base ts-morph discovery.
 */

import { DiscoveredRelationship } from "./relationship-discovery";
import * as fs from "node:fs";

export interface FrameworkEdgeConfig {
  /** Framework identifier */
  framework: "express" | "react" | "angular" | "django" | "flask" | "fastapi";
  /** Pattern matching rules for edge creation */
  patterns: FrameworkPattern[];
}

/**
 * Pattern for matching framework-specific code constructs */
export interface FrameworkPattern {
  /** Regex pattern to match against source code */
  pattern: RegExp;
  /** Edge type to create when pattern matches */
  edgeType: string;
  /** Whether this is a source or target node */
  direction: "source" | "target";
  /** Additional metadata to attach to the edge */
  metadata?: Record<string, unknown>;
}

/**
 * Express-specific framework edges
 * - ROUTES_TO: route → handler/middleware
 * - READS_FROM: route → dependencies
 */
export const expressEdges: FrameworkEdgeConfig = {
  framework: "express",
  patterns: [
    {
      pattern: /router\.(get|post|put|delete|patch|use)\(['"]([^'"]+)['"]/g,
      edgeType: "ROUTES_TO",
      direction: "source",
      metadata: { framework: "express", transport: "router" },
    },
    {
      pattern: /app\.(get|post|put|delete|patch)\(['"]([^'"]+)['"]/g,
      edgeType: "ROUTES_TO",
      direction: "source",
      metadata: { framework: "express", transport: "app" },
    },
    {
      pattern: /middleware\(['"]([^'"]+)['"]/g,
      edgeType: "READS_FROM",
      direction: "target",
      metadata: { framework: "express", type: "middleware" },
    },
  ],
};

/**
 * React-specific framework edges
 * - COMPONENT_RELATIONSHIP: parent → child component
 * - HOOK_USAGE: component → hook
 */
export const reactEdges: FrameworkEdgeConfig = {
  framework: "react",
  patterns: [
    {
      pattern: /<([A-Z][\w]*)[^>]*>/g,
      edgeType: "IMPORTS",
      direction: "source",
      metadata: { framework: "react", type: "component" },
    },
    {
      pattern: /useHook\(['"]([^'"]+)['"]/g,
      edgeType: "USES",
      direction: "target",
      metadata: { framework: "react", type: "hook" },
    },
  ],
};

/**
 * Django-specific framework edges
 * - URL_PATTERN: urlpattern → view function
 * - VIEW_DEPENDENCIES: view → template/model
 */
export const djangoEdges: FrameworkEdgeConfig = {
  framework: "django",
  patterns: [
    {
      pattern:
        /path\(['"]([^'"]+)['"]\s*,\s*view\s*=\s*([a-zA-Z_][a-zA-Z0-9_]*)/g,
      edgeType: "ROUTES_TO",
      direction: "source",
      metadata: { framework: "django", transport: "urlpattern" },
    },
    {
      pattern: /render\(.*template\s*=\s*['"]([^'"]+)['"]/g,
      edgeType: "READS_FROM",
      direction: "target",
      metadata: { framework: "django", type: "template" },
    },
  ],
};

/**
 * Framework edge factory - creates appropriate edge config based on framework
 */
export function getFrameworkEdges(
  framework: string,
): FrameworkEdgeConfig | undefined {
  const lowerFramework = framework.toLowerCase();
  switch (lowerFramework) {
    case "express":
      return expressEdges;
    case "react":
      return reactEdges;
    case "django":
      return djangoEdges;
    case "angular":
      // Angular edges would be defined here
      return undefined;
    case "flask":
      // Flask edges would be defined here
      return undefined;
    case "fastapi":
      // FastAPI edges would be defined here
      return undefined;
    default:
      return undefined;
  }
}

/**
 * Detect framework from source files and return appropriate edge config
 */
export function detectAndGetFramework(
  sourceFiles: string[],
): FrameworkEdgeConfig | undefined {
  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, "utf8");

    // Simple heuristic: check for framework-specific patterns
    if (/express|app\.use|router\./.test(content)) {
      return expressEdges;
    }
    if (/react|useHook|<.+>/.test(content)) {
      return reactEdges;
    }
    if (/django|urlpatterns|render\(.*template/.test(content)) {
      return djangoEdges;
    }
  }
  return undefined;
}

/**
 * Create framework edges from discovered relationships
 * Enhances existing relationships with framework-specific metadata
 */
export function enhanceWithFrameworkEdges(
  relationships: DiscoveredRelationship[],
  framework: string,
): DiscoveredRelationship[] {
  const edgeConfig = getFrameworkEdges(framework);
  if (!edgeConfig) return relationships;

  // Map existing relationships to framework patterns and add enhancements
  const enhanced = [...relationships];

  for (const pattern of edgeConfig.patterns) {
    for (const rel of relationships) {
      const match = rel.filePath.match(pattern.pattern);
      if (match) {
        // Add framework-specific metadata
        const existingMetadata = rel.metadata || {};
        enhanced.push({
          ...rel,
          metadata: {
            ...existingMetadata,
            ...pattern.metadata,
            framework,
            patternMatch: match[0],
          },
        });
      }
    }
  }

  return enhanced;
}

export default {
  expressEdges,
  reactEdges,
  djangoEdges,
  getFrameworkEdges,
  detectAndGetFramework,
  enhanceWithFrameworkEdges,
};
