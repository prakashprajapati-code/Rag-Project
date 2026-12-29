/**
 * Framework-Specific Edge Extraction for Knowledge Graph
 *
 * Detects Express route bindings and DB/ORM read/write operations from source
 * code so the graph can link routes to handlers and services to DB tables.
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
 * Pattern for matching framework-specific code constructs
 */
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

export type DbOperationKind = "read" | "write";

export interface DbOperation {
  table: string;
  operation: DbOperationKind;
  raw?: string;
}

/**
 * Express-specific framework edges
 * - ROUTES_TO: route -> handler/middleware
 * - READS_FROM: route -> dependencies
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
    default:
      return undefined;
  }
}

export function detectAndGetFramework(
  sourceFiles: string[],
): FrameworkEdgeConfig | undefined {
  for (const filePath of sourceFiles) {
    let content = "";
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    if (/express|app\.use|router\./.test(content)) return expressEdges;
    if (/react|useHook|<.+>/.test(content)) return reactEdges;
    if (/django|urlpatterns|render\(.*template/.test(content)) {
      return djangoEdges;
    }
  }
  return undefined;
}

/**
 * Attach framework metadata to matching relationships.
 */
export function enhanceWithFrameworkEdges(
  relationships: DiscoveredRelationship[],
  framework: string,
): DiscoveredRelationship[] {
  const edgeConfig = getFrameworkEdges(framework);
  if (!edgeConfig) return relationships;
  const enhanced = [...relationships];
  for (const pattern of edgeConfig.patterns) {
    for (const rel of relationships) {
      const haystack = `${rel.filePath} ${rel.sourceEntity} ${rel.targetEntity}`;
      const match = haystack.match(pattern.pattern);
      if (match) {
        enhanced.push({
          ...rel,
          metadata: {
            ...(rel.metadata || {}),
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

const SQL_KEYWORDS = new Set([
  "select",
  "from",
  "where",
  "join",
  "inner",
  "left",
  "right",
  "full",
  "outer",
  "on",
  "as",
  "and",
  "or",
  "set",
  "values",
  "into",
  "table",
  "lateral",
  "dual",
  "unnest",
]);

const IGNORED_DB_PROPERTIES = new Set([
  "query",
  "raw",
  "transaction",
  "connect",
  "begin",
  "commit",
  "rollback",
  "execute",
  "models",
  "getRepository",
  "createQueryBuilder",
]);

function normalizeTable(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^["'`[]+|["'`\]]+$/g, "")
    .replace(/\s+.*$/, "");
  const parts = cleaned.split(".");
  return parts[parts.length - 1] ?? cleaned;
}

function isReadMethod(method: string): boolean {
  return /^(find|findAll|findOne|findMany|findById|findUnique|findFirst|findAndCount|findRaw|select|aggregate|groupBy|count|query|exist|exists)/i.test(
    method,
  );
}

function isWriteMethod(method: string): boolean {
  return /^(create|createMany|insert|save|update|updateMany|upsert|delete|deleteMany|destroy|remove|replace)/i.test(
    method,
  );
}

/**
 * Extracts read/write table operations from ORM calls and SQL query strings.
 */
export class DbOperationExtractor {
  extract(text: string): DbOperation[] {
    const operations: DbOperation[] = [];
    const seen = new Set<string>();
    const push = (table: string, operation: DbOperationKind, raw?: string) => {
      const normalized = normalizeTable(table);
      if (!normalized) return;
      const key = `${operation}:${normalized.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      operations.push({ table: normalized, operation, raw });
    };

    // Prisma-style client calls: prisma.user.findMany(...)
    const prismaPattern = /\bprisma\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\(/g;
    let match: RegExpExecArray | null;
    while ((match = prismaPattern.exec(text)) !== null) {
      const [, table, method] = match;
      if (isReadMethod(method)) push(table, "read", match[0]);
      else if (isWriteMethod(method)) push(table, "write", match[0]);
    }

    // Generic db/sequelize/knex/dataSource table calls: db.users.findMany(...)
    const dbTablePattern =
      /\b(?:db|sequelize|knex|dataSource)\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\(/g;
    while ((match = dbTablePattern.exec(text)) !== null) {
      const [, table, method] = match;
      if (IGNORED_DB_PROPERTIES.has(table)) continue;
      if (isReadMethod(method)) push(table, "read", match[0]);
      else if (isWriteMethod(method)) push(table, "write", match[0]);
    }

    // TypeORM repository calls: getRepository(User).find(...)
    const typeOrmPattern =
      /getRepository\s*\(\s*([A-Za-z_]\w*)\s*\)\s*\.\s*([A-Za-z_]\w*)\s*\(/g;
    while ((match = typeOrmPattern.exec(text)) !== null) {
      const [, table, method] = match;
      if (isReadMethod(method)) push(table, "read", match[0]);
      else if (isWriteMethod(method)) push(table, "write", match[0]);
    }

    // Raw SQL string arguments: .query("SELECT ... FROM users")
    const sqlPattern =
      /\b(?:query|execute|raw|unsafe)\s*\(\s*([`'"])([\s\S]*?)\1/g;
    while ((match = sqlPattern.exec(text)) !== null) {
      for (const op of this.extractFromSql(match[2]))
        push(op.table, op.operation, op.raw);
    }

    return operations;
  }

  extractFromSql(sql: string): DbOperation[] {
    const operations: DbOperation[] = [];
    const add = (table: string, operation: DbOperationKind) => {
      if (!table || SQL_KEYWORDS.has(table.toLowerCase())) return;
      const normalized = normalizeTable(table);
      if (!normalized) return;
      operations.push({ table: normalized, operation, raw: sql.slice(0, 120) });
    };

    const identifier = '(["`\\[]?[A-Za-z_][\\w.$]*)';
    const writePatterns: RegExp[] = [
      new RegExp(`\\bINSERT\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+${identifier}`, "gi"),
      new RegExp(`\\bREPLACE\\s+INTO\\s+${identifier}`, "gi"),
      new RegExp(`\\bUPDATE\\s+${identifier}`, "gi"),
      new RegExp(`\\bDELETE\\s+FROM\\s+${identifier}`, "gi"),
    ];
    for (const re of writePatterns) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(sql)) !== null) add(m[1], "write");
    }

    // Do not treat UPDATE ... SET ... as a read source.
    const readSql = sql.replace(
      new RegExp(`\\bUPDATE\\s+${identifier}\\s+SET`, "gi"),
      " ",
    );
    const readPatterns = [
      new RegExp(`\\bFROM\\s+${identifier}`, "gi"),
      new RegExp(`\\bJOIN\\s+${identifier}`, "gi"),
    ];
    for (const re of readPatterns) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(readSql)) !== null) add(m[1], "read");
    }

    // De-duplicate write/read pairs accidentally matched from nested clauses.
    const seen = new Set<string>();
    return operations.filter((op) => {
      const key = `${op.operation}:${op.table.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
}

export default {
  expressEdges,
  reactEdges,
  djangoEdges,
  getFrameworkEdges,
  detectAndGetFramework,
  enhanceWithFrameworkEdges,
  DbOperationExtractor,
};
