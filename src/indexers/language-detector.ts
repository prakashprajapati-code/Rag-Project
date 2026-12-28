/**
 * Language Detector Module
 * - Detects programming/markup/data language from extension, filename, shebang, and imports
 * - Separates language (javascript/typescript/tsx/json/sql/...) from framework (express/react/...)
 * - Uses FrameworkDetector's shared pattern analysis (works for JS, TS, JSX, and TSX)
 */

import * as path from "path";
import { detectFrameworkMatches } from "./framework-detector";

export type DetectedLanguage =
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "express"
  | "react"
  | "nextjs"
  | "node"
  | "python"
  | "go"
  | "java"
  | "rust"
  | "json"
  | "yaml"
  | "sql"
  | "markdown"
  | "prisma"
  | "dockerfile"
  | "env"
  | "css"
  | "html"
  | "unknown";

export interface LanguageResult {
  language: DetectedLanguage;
  confidence: number;
  framework: string | null;
  detectionMethod:
    "extension" | "filename" | "shebang" | "content" | "import-analysis";
}

const EXTENSION_MAP: Record<string, DetectedLanguage> = {
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "jsx",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".sql": "sql",
  ".prisma": "prisma",
  ".md": "markdown",
  ".mdx": "markdown",
  ".markdown": "markdown",
  ".py": "python",
  ".go": "go",
  ".java": "java",
  ".rs": "rust",
  ".css": "css",
  ".html": "html",
};

const FRAMEWORK_LANGUAGES = new Set<DetectedLanguage>([
  "javascript",
  "typescript",
  "jsx",
  "tsx",
  "express",
  "react",
  "nextjs",
  "node",
]);

export class LanguageDetector {
  /**
   * Detect language from file path and content.
   */
  detectLanguage(filePath: string, content: string): LanguageResult {
    const basename = path.basename(filePath);
    const lowerBase = basename.toLowerCase();

    if (
      lowerBase === "dockerfile" ||
      lowerBase.startsWith("dockerfile.") ||
      lowerBase === ".env.example" ||
      lowerBase === ".env.sample" ||
      lowerBase === ".env.template"
    ) {
      return {
        language: lowerBase.startsWith("dockerfile") ? "dockerfile" : "env",
        confidence: 0.99,
        framework: null,
        detectionMethod: "filename",
      };
    }

    // Shebang on first line only
    if (content.startsWith("#!")) {
      const firstLine = content.split("\n", 1)[0];
      if (firstLine.includes("node")) {
        return {
          language: "javascript",
          confidence: 0.99,
          framework: this.detectFramework(content, "javascript"),
          detectionMethod: "shebang",
        };
      }
      if (firstLine.includes("python")) {
        return {
          language: "python",
          confidence: 0.99,
          framework: null,
          detectionMethod: "shebang",
        };
      }
    }

    const ext = path.extname(basename).toLowerCase();
    const mapped = EXTENSION_MAP[ext];
    if (mapped) {
      const framework =
        FRAMEWORK_LANGUAGES.has(mapped) || mapped === "prisma"
          ? this.detectFramework(content, mapped)
          : null;
      return {
        language: mapped,
        confidence: 0.95,
        framework,
        detectionMethod: "extension",
      };
    }

    // Content / import-analysis fallback for extensionless or unknown files
    const matches = detectFrameworkMatches(filePath, content);
    if (matches.length > 0) {
      return {
        language: "javascript",
        confidence: 0.8,
        framework: matches[0].framework,
        detectionMethod: "import-analysis",
      };
    }

    return {
      language: "unknown",
      confidence: 0,
      framework: null,
      detectionMethod: "extension",
    };
  }

  /**
   * Detect framework from imports and patterns for JS/TS/JSX/TSX files.
   */
  detectFramework(content: string, language: DetectedLanguage): string | null {
    if (
      language !== "prisma" &&
      !FRAMEWORK_LANGUAGES.has(language) &&
      language !== "unknown"
    ) {
      return null;
    }
    const hintExt =
      language === "typescript"
        ? "ts"
        : language === "tsx"
          ? "tsx"
          : language === "jsx"
            ? "jsx"
            : language === "prisma"
              ? "prisma"
              : "js";
    const matches = detectFrameworkMatches(`file.${hintExt}`, content);
    return matches.length > 0 ? matches[0].framework : null;
  }
}
