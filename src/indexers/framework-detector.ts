/**
 * Framework Detector Module
 * - Detects frameworks from imports/requires, decorators, code patterns, and file conventions
 * - Express: express import, express.Router(), router/app.method routes
 * - React: react import, hooks, JSX syntax
 * - Next.js: next.config, next/* imports, app router / pages router conventions, data APIs
 * - Prisma: .prisma schema models, @prisma/client, PrismaClient
 * - TypeORM: typeorm import, @Entity, @Column, @PrimaryGeneratedColumn decorators
 * - Also tracks NestJS, Fastify, Sequelize, Mongoose when present
 */

export type DetectedFramework =
  | "express"
  | "react"
  | "nextjs"
  | "prisma"
  | "typeorm"
  | "nestjs"
  | "fastify"
  | "sequelize"
  | "mongoose"
  | "koa"
  | "unknown";

export interface FrameworkInfo {
  framework: DetectedFramework;
  confidence: number;
  language: string;
  evidence: string[];
  frameworks?: DetectedFramework[];
}

export interface FrameworkMatch {
  framework: Exclude<DetectedFramework, "unknown">;
  score: number;
  evidence: string[];
}

// Priority tie-break order (nextjs deliberately ranks ahead of react)
const FRAMEWORK_PRIORITY: Array<Exclude<DetectedFramework, "unknown">> = [
  "nextjs",
  "prisma",
  "typeorm",
  "nestjs",
  "express",
  "fastify",
  "koa",
  "sequelize",
  "mongoose",
  "react",
];

interface Accumulator {
  score: number;
  evidence: Set<string>;
}

function addEvidence(
  acc: Map<DetectedFramework, Accumulator>,
  framework: Exclude<DetectedFramework, "unknown">,
  weight: number,
  evidence: string,
): void {
  let entry = acc.get(framework);
  if (!entry) {
    entry = { score: 0, evidence: new Set<string>() };
    acc.set(framework, entry);
  }
  entry.score += weight;
  entry.evidence.add(evidence);
}

function hasModuleImport(content: string, moduleName: string): boolean {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(?:from\\s*['"]${escaped}(?:/[^'"]*)?['"]|require\\(\\s*['"]${escaped}(?:/[^'"]*)?['"]\\s*\\)|import\\(\\s*['"]${escaped}(?:/[^'"]*)?['"]\\s*\\))`,
  );
  return re.test(content);
}

/**
 * Pure content+path framework analysis shared by FrameworkDetector and LanguageDetector.
 */
export function detectFrameworkMatches(
  filePath: string,
  content: string,
): FrameworkMatch[] {
  const acc = new Map<DetectedFramework, Accumulator>();
  const posixPath = filePath.split("\\").join("/");
  const basename = posixPath.split("/").pop() ?? posixPath;

  // --- Express ---
  if (hasModuleImport(content, "express")) {
    addEvidence(acc, "express", 3, "express module import/require");
  }
  if (/\b(?:express\.)?Router\s*\(/.test(content)) {
    addEvidence(acc, "express", 2, "Express Router() instantiation");
  }
  if (
    /\b(?:app|router|[A-Za-z_$][\w$]*[Rr]outer)\s*\.\s*(?:get|post|put|delete|patch|use|all|route)\s*\(/.test(
      content,
    )
  ) {
    addEvidence(acc, "express", 2, "Express route/middleware registration");
  }

  // --- Next.js (checked with strong weights so Next beats generic React) ---
  if (/^next\.config\.(?:js|ts|mjs|cjs|mts|cts)$/i.test(basename)) {
    addEvidence(acc, "nextjs", 7, "next.config configuration file");
  }
  if (
    hasModuleImport(content, "next") ||
    /from\s*['"]next\//.test(content) ||
    /require\(\s*['"]next\//.test(content)
  ) {
    addEvidence(acc, "nextjs", 4, "next package import");
  }
  if (
    /\b(?:getStaticProps|getServerSideProps|getStaticPaths|generateMetadata|generateStaticParams)\b/.test(
      content,
    )
  ) {
    addEvidence(acc, "nextjs", 3, "Next.js data/metadata function");
  }
  if (
    /(?:^|\/)app\/(?:[^/]+\/)*(?:page|layout|route|loading|error|not-found|template)\.[cm]?[jt]sx?$/.test(
      posixPath,
    )
  ) {
    addEvidence(acc, "nextjs", 5, "Next.js App Router file convention");
  }
  if (/(?:^|\/)pages\/(?:api\/)?[^/]+\.[cm]?[jt]sx?$/.test(posixPath)) {
    addEvidence(acc, "nextjs", 2, "Next.js Pages Router file convention");
  }

  // --- Prisma ---
  if (/\.prisma$/i.test(basename)) {
    addEvidence(acc, "prisma", 6, ".prisma schema file");
  }
  if (
    /\bmodel\s+[A-Za-z_][\w]*\s*\{/.test(content) &&
    /\.prisma$/i.test(basename)
  ) {
    addEvidence(acc, "prisma", 2, "Prisma model block");
  }
  if (
    hasModuleImport(content, "@prisma/client") ||
    /\bPrismaClient\b/.test(content)
  ) {
    addEvidence(acc, "prisma", 4, "@prisma/client or PrismaClient usage");
  }

  // --- TypeORM ---
  if (hasModuleImport(content, "typeorm")) {
    addEvidence(acc, "typeorm", 3, "typeorm module import/require");
  }
  if (/@Entity\s*\(/.test(content)) {
    addEvidence(acc, "typeorm", 4, "TypeORM @Entity decorator");
  }
  if (/@(?:Column|PrimaryGeneratedColumn|PrimaryColumn)\s*\(/.test(content)) {
    addEvidence(acc, "typeorm", 1.5, "TypeORM column decorators");
  }

  // --- NestJS / Fastify / Koa ---
  if (hasModuleImport(content, "@nestjs/common") || /@nestjs\//.test(content)) {
    addEvidence(acc, "nestjs", 4, "@nestjs package import");
  }
  if (/@Controller\s*\(/.test(content)) {
    addEvidence(acc, "nestjs", 2, "NestJS @Controller decorator");
  }
  if (hasModuleImport(content, "fastify")) {
    addEvidence(acc, "fastify", 4, "fastify module import/require");
  }
  if (hasModuleImport(content, "koa")) {
    addEvidence(acc, "koa", 4, "koa module import/require");
  }

  // --- Sequelize / Mongoose ---
  if (
    hasModuleImport(content, "sequelize") ||
    /\bDataTypes\.[A-Z]/.test(content)
  ) {
    addEvidence(acc, "sequelize", 3, "Sequelize ORM usage");
  }
  if (
    /\bsequelize\.define\s*\(|Model\.init\s*\(|\w+\.init\s*\(\s*\{/.test(
      content,
    )
  ) {
    addEvidence(acc, "sequelize", 1.5, "Sequelize model definition");
  }
  if (hasModuleImport(content, "mongoose")) {
    addEvidence(acc, "mongoose", 4, "mongoose module import/require");
  }
  if (/\bnew\s+(?:mongoose\.)?Schema\s*\(/.test(content)) {
    addEvidence(acc, "mongoose", 1.5, "Mongoose Schema construction");
  }

  // --- React ---
  if (hasModuleImport(content, "react")) {
    addEvidence(acc, "react", 3, "react module import/require");
  }
  if (
    /\buse(?:State|Effect|Context|Reducer|Memo|Callback|Ref|LayoutEffect|Transition|Id)\s*\(/.test(
      content,
    )
  ) {
    addEvidence(acc, "react", 1.5, "React hooks usage");
  }
  const isJsxLike =
    /\.[cm]?[jt]sx$/i.test(basename) || hasModuleImport(content, "react");
  if (
    isJsxLike &&
    /<\/?[A-Za-z][A-Za-z0-9._-]*(?:\s[^<>]*?)?\/?>/.test(content)
  ) {
    addEvidence(acc, "react", 1, "JSX element markup");
  }

  const matches: FrameworkMatch[] = [];
  for (const [key, value] of acc) {
    if (key === "unknown") continue;
    matches.push({
      framework: key as Exclude<DetectedFramework, "unknown">,
      score: value.score,
      evidence: Array.from(value.evidence).sort(),
    });
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (
      FRAMEWORK_PRIORITY.indexOf(a.framework) -
      FRAMEWORK_PRIORITY.indexOf(b.framework)
    );
  });
  return matches;
}

/**
 * Detect frameworks declared in package.json dependencies.
 */
export function detectFrameworksFromDependencies(pkg: {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}): Array<Exclude<DetectedFramework, "unknown">> {
  const deps = new Set<string>([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);

  const found = new Set<Exclude<DetectedFramework, "unknown">>();
  if (deps.has("next")) found.add("nextjs");
  if (deps.has("react") || deps.has("react-dom")) found.add("react");
  if (deps.has("express")) found.add("express");
  if (deps.has("prisma") || deps.has("@prisma/client")) found.add("prisma");
  if (deps.has("typeorm")) found.add("typeorm");
  if (deps.has("@nestjs/core") || deps.has("@nestjs/common"))
    found.add("nestjs");
  if (deps.has("fastify")) found.add("fastify");
  if (deps.has("sequelize")) found.add("sequelize");
  if (deps.has("mongoose")) found.add("mongoose");
  if (deps.has("koa")) found.add("koa");

  return FRAMEWORK_PRIORITY.filter((fw) => found.has(fw));
}

function fallbackLanguageFromPath(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return "typescript";
    case "tsx":
      return "tsx";
    case "jsx":
      return "jsx";
    case "js":
    case "mjs":
    case "cjs":
      return "javascript";
    case "prisma":
      return "prisma";
    default:
      return "unknown";
  }
}

export class FrameworkDetector {
  /**
   * Detect primary and secondary frameworks for a file.
   */
  detectFramework(
    filePath: string,
    content: string,
    language?: string,
  ): FrameworkInfo {
    const matches = detectFrameworkMatches(filePath, content);
    const lang =
      language && language.length > 0
        ? language
        : fallbackLanguageFromPath(filePath);

    if (matches.length === 0) {
      return {
        framework: "unknown",
        confidence: 0,
        language: lang,
        evidence: [],
        frameworks: [],
      };
    }

    const top = matches[0];
    const confidence = Math.min(
      0.99,
      Math.round((0.5 + top.score * 0.08) * 100) / 100,
    );

    return {
      framework: top.framework,
      confidence,
      language: lang,
      evidence: top.evidence,
      frameworks: matches.map((m) => m.framework),
    };
  }

  /**
   * Detect all frameworks present in a project's package.json.
   */
  detectFromPackageJson(pkg: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  }): Array<Exclude<DetectedFramework, "unknown">> {
    return detectFrameworksFromDependencies(pkg);
  }
}
