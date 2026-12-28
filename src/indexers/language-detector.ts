/**
 * Language Detector Module
 * - Detects programming language from file extension, shebang, and content analysis
 * - Handles monorepo path aliases (@/*, @/*
 * - Maps to framework categories (Express, React, Next.js, etc.)
 */

import * as path from "path";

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
  | "unknown";

export interface LanguageResult {
  language: DetectedLanguage;
  confidence: number;
  framework: string | null;
  detectionMethod: "extension" | "shebang" | "content" | "import-analysis";
}

export class LanguageDetector {
  /**
   * Detect language from file path and content
   */
  detectLanguage(filePath: string, content: string): LanguageResult {
    const ext = path.extname(filePath).toLowerCase();

    // Shebang detection
    if (content.startsWith("#!")) {
      if (content.includes("node"))
        return {
          language: "javascript",
          confidence: 0.9,
          framework: null,
          detectionMethod: "shebang",
        };
      if (content.includes("python"))
        return {
          language: "python",
          confidence: 0.9,
          framework: null,
          detectionMethod: "shebang",
        };
      if (content.includes("python3"))
        return {
          language: "python",
          confidence: 0.9,
          framework: null,
          detectionMethod: "shebang",
        };
    }

    // Extension-based detection
    const extensionMap: Record<
      string,
      { language: DetectedLanguage; framework: string | null }
    > = {
      ".js": { language: "javascript", framework: null },
      ".mjs": { language: "javascript", framework: null },
      ".cjs": { language: "javascript", framework: null },
      ".ts": { language: "typescript", framework: null },
      ".tsx": { language: "tsx", framework: null },
      ".jsx": { language: "jsx", framework: null },
      ".json": { language: "javascript", framework: null },
      ".yaml": { language: "javascript", framework: "config" },
      ".yml": { language: "javascript", framework: "config" },
      ".py": { language: "python", framework: null },
      ".go": { language: "go", framework: null },
      ".java": { language: "java", framework: null },
      ".rs": { language: "rust", framework: null },
    };

    if (extensionMap[ext] !== undefined) {
      return {
        language: extensionMap[ext].language,
        confidence: 0.95,
        framework: extensionMap[ext].framework,
        detectionMethod: "extension",
      };
    }

    // Content-based detection for Express, React, Next.js
    if (
      content.includes("express") ||
      content.includes("app.get") ||
      content.includes("router.get")
    ) {
      return {
        language: "javascript",
        confidence: 0.8,
        framework: "express",
        detectionMethod: "content",
      };
    }

    if (content.includes("react") || content.includes("from react")) {
      return {
        language: "javascript",
        confidence: 0.8,
        framework: "react",
        detectionMethod: "content",
      };
    }

    if (content.includes("next") || content.includes("getStaticProps")) {
      return {
        language: "javascript",
        confidence: 0.8,
        framework: "nextjs",
        detectionMethod: "content",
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
   * Detect framework from imports and patterns
   */
  detectFramework(content: string, language: DetectedLanguage): string | null {
    if (language !== "javascript" && language !== "typescript") return null;

    // Express patterns
    if (content.includes("express.router") || content.includes("app.get")) {
      return "express";
    }

    // React patterns
    if (content.includes("react") || content.includes("from react")) {
      return "react";
    }

    // Next.js patterns
    if (content.includes("next") || content.includes("getStaticProps")) {
      return "nextjs";
    }

    return null;
  }
}
