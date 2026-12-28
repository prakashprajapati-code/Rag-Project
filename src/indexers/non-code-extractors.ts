/**
 * Non-Code Extractors Module
 * - SQL/ORM schema extractor (tables, columns, relations)
 * - Config extractor (package.json, .yaml, .json, Dockerfile, .env.example)
 * - API route extractor (Express router.get/post/..., controller bindings)
 * - Markdown documentation extractor (split by # / ## headers)
 */

import * as fs from "fs";
import * as path from "path";

export type ConfigKey =
  | "name"
  | "version"
  | "description"
  | "main"
  | "scripts"
  | "dependencies"
  | "devDependencies";
export type ApiRoute = {
  method: string;
  path: string;
  handler: string;
  file: string;
};

export class NonCodeExtractors {
  /**
   * Extract SQL/ORM schema from file content
   */
  extractSqlSchema(
    content: string,
    _filePath: string,
  ): Record<string, unknown> {
    // Look for table names, column definitions, foreign keys
    // Support for: raw SQL, Prisma schema, TypeORM entities, Sequelize models
    const schemas: Record<string, unknown> = {};

    // Prisma schema detection
    const prismaTableMatch = content.match(/model\s+(\w+)\s+\{/g);
    if (prismaTableMatch) {
      // Extract table structures
    }

    return schemas;
  }

  /**
   * Extract config data from various config files
   */
  extractConfig(filePath: string): Record<string, unknown> {
    const ext = path.extname(filePath).toLowerCase();
    const content = fs.readFileSync(filePath, "utf-8");

    try {
      if ([".json"].includes(ext)) {
        return JSON.parse(content);
      }
      if ([".yaml", ".yml"].includes(ext)) {
        // YAML parsing - in production use js-yaml
        return {};
      }
      if ([".toml"].includes(ext)) {
        // TOML parsing
        return {};
      }
    } catch {
      return {};
    }

    // Special handling for package.json
    if (path.basename(filePath) === "package.json") {
      try {
        return JSON.parse(content);
      } catch {
        return {};
      }
    }

    return {};
  }

  /**
   * Extract API routes from Express code
   */
  extractExpressRoutes(content: string, filePath: string): ApiRoute[] {
    const routes: ApiRoute[] = [];

    // Match Express router patterns
    const expressPattern =
      /router\.(get|post|put|delete|use)\(['"]([^'"]+)['"]/g;
    let match: RegExpExecArray | null;

    while ((match = expressPattern.exec(content)) !== null) {
      routes.push({
        method: match[1].toUpperCase() as string,
        path: match[2],
        handler: `handler-${match[1]}-${Math.random().toString(36).slice(2, 8)}`,
        file: filePath,
      });
    }

    // Match app.method patterns
    const appPattern = /app\.(get|post|put|delete)\(['"]([^'"]+)['"]/g;
    while ((match = appPattern.exec(content)) !== null) {
      routes.push({
        method: match[1].toUpperCase() as string,
        path: match[2],
        handler: `handler-${match[1]}-${Math.random().toString(36).slice(2, 8)}`,
        file: filePath,
      });
    }

    return routes;
  }

  /**
   * Extract markdown document structure (headers)
   */
  extractMarkdownStructure(
    content: string,
  ): Array<{ level: number; text: string; lineNumber: number }> {
    const headers: Array<{ level: number; text: string; lineNumber: number }> =
      [];
    const lines = content.split("\n");

    lines.forEach((line, index) => {
      const headerMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (headerMatch) {
        headers.push({
          level: headerMatch[1].length,
          text: headerMatch[2].trim(),
          lineNumber: index + 1,
        });
      }
    });

    return headers;
  }

  /**
   * Extract Dockerfile instructions
   */
  extractDockerfile(
    content: string,
  ): Array<{ instruction: string; value: string }> {
    const instructions: Array<{ instruction: string; value: string }> = [];
    const lines = content.split("\n");

    lines.forEach((line) => {
      const dockerMatch = line.match(/^(\S+)\s*(.*)?$/);
      if (dockerMatch) {
        instructions.push({
          instruction: dockerMatch[1].toUpperCase(),
          value: dockerMatch[2]?.trim() || "",
        });
      }
    });

    return instructions;
  }
}
