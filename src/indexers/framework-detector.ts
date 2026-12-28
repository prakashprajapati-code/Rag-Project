/**
 * Framework Detector Module
 * - Detects frameworks from code patterns, imports, and configuration
 * - Express: router.get/post, app.method routes
 * - React: import from 'react', JSX elements
 * - Next.js: next/config, getStaticProps, getServerSideProps
 * - Prisma/TypeORM: schema definitions, entity decorators
 */

import { LanguageDetector } from "./language-detector";

export type DetectedFramework =
  "express" | "react" | "nextjs" | "prisma" | "typeorm" | "unknown";

export interface FrameworkInfo {
  framework: DetectedFramework;
  confidence: number;
  language: string;
  evidence: string[]; // Specific patterns that triggered detection
}

export class FrameworkDetector {
  private languageDetector: LanguageDetector;

  constructor() {
    this.languageDetector = new LanguageDetector();
  }

  /**
   * Detect framework from file content and language
   */
  detectFramework(
    filePath: string,
    content: string,
    _language: string,
  ): FrameworkInfo {
    const evidence: string[] = [];
    const langDetector = this.languageDetector;
    const langResult = langDetector.detectLanguage(filePath, content);

    // Check for Express patterns
    const expressPatterns = [
      "app.get(",
      "app.post(",
      "app.put(",
      "app.delete(",
      "router.get(",
      "router.post(",
    ];

    for (const pattern of expressPatterns) {
      if (content.includes(pattern)) {
        evidence.push("Express route pattern detected");
      }
    }

    // Check for React patterns
    const reactPatterns = ['from"react"', "'react'", "useState", "useEffect"];

    for (const pattern of reactPatterns) {
      if (content.includes(pattern)) {
        evidence.push("React hook/import pattern detected");
      }
    }

    // Check for Next.js patterns
    const nextPatterns = [
      "getStaticProps",
      "getServerSideProps",
      "getStaticPaths",
      "next/config",
    ];

    for (const pattern of nextPatterns) {
      if (content.includes(pattern)) {
        evidence.push("Next.js pattern detected");
      }
    }

    let framework: DetectedFramework = "unknown";
    let confidence = 0;

    if (
      evidence.some(function (ev) {
        return ev.includes("Express");
      })
    ) {
      framework = "express";
      confidence = 0.8;
    } else if (
      evidence.some(function (ev) {
        return ev.includes("React");
      })
    ) {
      framework = "react";
      confidence = 0.8;
    } else if (
      evidence.some(function (ev) {
        return ev.includes("Next.js");
      })
    ) {
      framework = "nextjs";
      confidence = 0.8;
    }

    return {
      framework: framework,
      confidence: confidence,
      language: langResult.language,
      evidence: evidence,
    };
  }
}
