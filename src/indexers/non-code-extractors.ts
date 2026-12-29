/**
 * Non-Code Extractors Module
 * - SQL/ORM schema extractor (raw SQL, Prisma, TypeORM: tables, columns, relations)
 * - Config extractor (package.json, .json, .yaml/.yml, .toml, Dockerfile, .env.example)
 * - API route extractor (Express router/app routes, middleware and controller bindings)
 * - Markdown documentation extractor (split sections by # / ## headers)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";

export type ApiRoute = {
  method: string;
  path: string;
  handler: string;
  controller?: string;
  middlewares?: string[];
  file: string;
  line?: number;
};

export type SqlColumn = {
  name: string;
  type: string;
  nullable?: boolean;
  primaryKey?: boolean;
  unique?: boolean;
  references?: { table: string; column?: string };
};

export type SqlRelation = {
  fromColumn: string;
  toTable: string;
  toColumn?: string;
  kind?: "foreign_key" | "relation";
};

export type SqlTableSchema = {
  name: string;
  columns: SqlColumn[];
  relations: SqlRelation[];
  lineStart?: number;
  lineEnd?: number;
};

export type SqlSchemaExtraction = {
  tables: SqlTableSchema[];
};

export type MarkdownSection = {
  heading: string;
  level: number;
  content: string;
  lineStart: number;
  lineEnd: number;
};

function lineAt(content: string, index: number): number {
  return content.slice(0, Math.max(0, index)).split("\n").length;
}

function stripIdentifier(raw: string): string {
  return raw
    .trim()
    .replace(/^[`"[]/, "")
    .replace(/[`"\]]$/, "")
    .replace(/\s+/g, " ");
}

function splitTopLevel(input: string, separator = ","): string[] {
  const results: string[] = [];
  let current = "";
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (const ch of input) {
    if (quote) {
      current += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === separator && depth === 0) {
      results.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) results.push(current);
  return results;
}

function parseSqlTableBody(body: string): {
  columns: SqlColumn[];
  relations: SqlRelation[];
} {
  const columns: SqlColumn[] = [];
  const relations: SqlRelation[] = [];
  const columnByName = new Map<string, SqlColumn>();

  for (const rawPart of splitTopLevel(body)) {
    const part = rawPart.trim();
    if (!part) continue;

    const tableConstraint = part.match(
      /^(?:CONSTRAINT\s+\S+\s+)?(PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK)\b/i,
    );
    if (tableConstraint) {
      const constraintType = tableConstraint[1].toUpperCase();
      if (constraintType === "PRIMARY KEY") {
        const cols = part.match(/\(([^)]+)\)/);
        if (cols) {
          for (const col of splitTopLevel(cols[1])) {
            const name = stripIdentifier(col);
            const existing = columnByName.get(name.toLowerCase());
            if (existing) existing.primaryKey = true;
          }
        }
      } else if (constraintType === "FOREIGN KEY") {
        const fk = part.match(
          /FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([`"\w.]+)\s*(?:\(([^)]+)\))?/i,
        );
        if (fk) {
          const fromColumns = splitTopLevel(fk[1]).map(stripIdentifier);
          const toTable = stripIdentifier(fk[2]);
          const toColumns = fk[3]
            ? splitTopLevel(fk[3]).map(stripIdentifier)
            : [];
          fromColumns.forEach((fromColumn, index) => {
            const toColumn = toColumns[index];
            relations.push({
              fromColumn,
              toTable,
              toColumn,
              kind: "foreign_key",
            });
            const existing = columnByName.get(fromColumn.toLowerCase());
            if (existing) {
              existing.references = { table: toTable, column: toColumn };
            }
          });
        }
      }
      continue;
    }

    const match = part.match(
      /^([`"\w]+)\s+([A-Za-z][\w]*(?:\s*\([^)]*\))?(?:\s*\[\])?)([\s\S]*)$/,
    );
    if (!match) continue;
    const name = stripIdentifier(match[1]);
    const type = match[2].trim();
    const rest = match[3] ?? "";
    const upper = rest.toUpperCase();
    const column: SqlColumn = {
      name,
      type,
      nullable:
        !/\bNOT\s+NULL\b/i.test(rest) && !/\bPRIMARY\s+KEY\b/i.test(rest),
      primaryKey: /\bPRIMARY\s+KEY\b/i.test(rest),
      unique: /\bUNIQUE\b/i.test(rest),
    };

    const inlineRef = rest.match(/REFERENCES\s+([`"\w.]+)\s*(?:\(([^)]+)\))?/i);
    if (inlineRef) {
      const toTable = stripIdentifier(inlineRef[1]);
      const toColumn = inlineRef[2]
        ? stripIdentifier(splitTopLevel(inlineRef[2])[0] ?? inlineRef[2])
        : undefined;
      column.references = { table: toTable, column: toColumn };
      relations.push({
        fromColumn: name,
        toTable,
        toColumn,
        kind: "foreign_key",
      });
    }
    if (upper.includes("DEFAULT NULL")) column.nullable = true;

    columns.push(column);
    columnByName.set(name.toLowerCase(), column);
  }

  return { columns, relations };
}

function parseSqlContent(content: string): SqlTableSchema[] {
  const tables: SqlTableSchema[] = [];
  const createRe =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.$]+)\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = createRe.exec(content)) !== null) {
    const openIndex = createRe.lastIndex - 1;
    let depth = 0;
    let quote: string | null = null;
    let closeIndex = -1;
    for (let i = openIndex; i < content.length; i++) {
      const ch = content[i];
      if (quote) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          closeIndex = i;
          break;
        }
      }
    }
    if (closeIndex === -1) continue;

    const rawName = stripIdentifier(match[1]);
    const name = rawName.split(".").slice(-1)[0] ?? rawName;
    const body = content.slice(openIndex + 1, closeIndex);
    const parsed = parseSqlTableBody(body);
    tables.push({
      name,
      columns: parsed.columns,
      relations: parsed.relations,
      lineStart: lineAt(content, match.index),
      lineEnd: lineAt(content, closeIndex),
    });
    createRe.lastIndex = closeIndex + 1;
  }

  // Table-level foreign keys added via ALTER TABLE.
  const alterRe =
    /ALTER\s+TABLE\s+(?:ONLY\s+)?([`"\w.$]+)\s+ADD\s+(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([`"\w.]+)\s*(?:\(([^)]+)\))?/gi;
  while ((match = alterRe.exec(content)) !== null) {
    const tableName = stripIdentifier(match[1]).split(".").slice(-1)[0];
    const fromColumns = splitTopLevel(match[2]).map(stripIdentifier);
    const toTable = stripIdentifier(match[3]);
    const toColumns = match[4]
      ? splitTopLevel(match[4]).map(stripIdentifier)
      : [];
    const table = tables.find(
      (t) => t.name.toLowerCase() === tableName.toLowerCase(),
    );
    if (!table) continue;
    fromColumns.forEach((fromColumn, index) => {
      const relation: SqlRelation = {
        fromColumn,
        toTable,
        toColumn: toColumns[index],
        kind: "foreign_key",
      };
      table.relations.push(relation);
      const column = table.columns.find(
        (c) => c.name.toLowerCase() === fromColumn.toLowerCase(),
      );
      if (column)
        column.references = { table: toTable, column: toColumns[index] };
    });
  }

  return tables;
}

function parsePrismaContent(content: string): SqlTableSchema[] {
  const tables: SqlTableSchema[] = [];
  const modelRe = /model\s+(\w+)\s*\{([\s\S]*?)\}/g;
  let match: RegExpExecArray | null;
  while ((match = modelRe.exec(content)) !== null) {
    const modelName = match[1];
    const body = match[2];
    const lineStart = lineAt(content, match.index);
    const lineEnd = lineStart + body.split("\n").length;
    const mapped = body.match(/@@map\s*\(\s*["']([^"']+)["']\s*\)/);
    const tableName = mapped ? mapped[1] : modelName;
    tables.push({
      name: tableName,
      columns: [],
      relations: [],
      lineStart,
      lineEnd,
    });
  }

  const modelNames = new Set(tables.map((table) => table.name));

  for (let tableIndex = 0; tableIndex < tables.length; tableIndex++) {
    const modelMatch = Array.from(content.matchAll(modelRe))[tableIndex];
    if (!modelMatch) continue;
    const modelName = modelMatch[1];
    const body = modelMatch[2];
    const table = tables[tableIndex];
    const columnByName = new Map<string, SqlColumn>();

    // Model names are PascalCase; keep a lookup of original model names too.
    const modelToTable = new Map<string, string>();
    for (const m of content.matchAll(modelRe)) {
      const mapped = m[2].match(/@@map\s*\(\s*["']([^"']+)["']\s*\)/);
      modelToTable.set(m[1], mapped ? mapped[1] : m[1]);
    }

    for (const rawLine of body.split("\n")) {
      const line = rawLine.replace(/\/\/.*$/, "").trim();
      if (!line || line.startsWith("@@")) continue;
      const fieldMatch = line.match(
        /^(\w+)\s+([A-Za-z_]\w*)(\[\])?(\?)?\s*(.*)$/,
      );
      if (!fieldMatch) continue;
      const [, fieldName, fieldType, isArray, optional, rest] = fieldMatch;
      const targetTable = modelToTable.get(fieldType);
      if (targetTable || isArray) {
        const fieldsMatch = rest.match(/fields\s*:\s*\[([^\]]+)\]/);
        const refsMatch = rest.match(/references\s*:\s*\[([^\]]+)\]/);
        const fromColumns = fieldsMatch
          ? fieldsMatch[1].split(",").map((s) => stripIdentifier(s))
          : [fieldName];
        const toColumns = refsMatch
          ? refsMatch[1].split(",").map((s) => stripIdentifier(s))
          : [];
        if (targetTable) {
          fromColumns.forEach((fromColumn, index) => {
            table.relations.push({
              fromColumn,
              toTable: targetTable,
              toColumn: toColumns[index],
              kind: "relation",
            });
            const referencedColumn = columnByName.get(fromColumn.toLowerCase());
            if (referencedColumn) {
              referencedColumn.references = {
                table: targetTable,
                column: toColumns[index],
              };
            }
          });
        }
        continue;
      }

      const column: SqlColumn = {
        name: fieldName,
        type: fieldType + (isArray ?? ""),
        nullable: Boolean(optional) || Boolean(isArray),
        primaryKey: /@id\b/.test(rest),
        unique: /@unique\b/.test(rest),
      };
      table.columns.push(column);
      columnByName.set(fieldName.toLowerCase(), column);
    }

    if (modelNames.has(modelName)) {
      // Keep table name as mapped/defined; references above use modelToTable.
    }
  }

  return tables;
}

function parseTypeOrmContent(content: string): SqlTableSchema[] {
  const tables: SqlTableSchema[] = [];
  const entityRe =
    /@Entity\s*\(\s*(?:['"`]([^'"`]+)['"`])?\s*\)\s*(?:export\s+)?class\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
  let match: RegExpExecArray | null;
  while ((match = entityRe.exec(content)) !== null) {
    const table: SqlTableSchema = {
      name: match[1] || match[2],
      columns: [],
      relations: [],
      lineStart: lineAt(content, match.index),
      lineEnd: lineAt(content, match.index + match[0].length),
    };
    const body = match[3];
    const lines = body.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const relationMatch = line.match(
        /@(ManyToOne|OneToOne|OneToMany|ManyToMany)\s*\(\s*(?:\([^)]*\)\s*=>|[^)]*=>)\s*(\w+)/,
      );
      if (relationMatch) {
        const nextLine = (lines[i + 1] ?? "").trim();
        const prop = nextLine.match(/^(\w+)\s*[?!]?\s*:/);
        if (prop) {
          table.relations.push({
            fromColumn: prop[1],
            toTable: relationMatch[2],
            kind: "relation",
          });
        }
        continue;
      }
      const columnMatch = line.match(
        /@(Column|PrimaryGeneratedColumn|PrimaryColumn|CreateDateColumn|UpdateDateColumn)\b([^\n]*)/,
      );
      if (!columnMatch) continue;
      const nextLine = (lines[i + 1] ?? "").trim();
      const prop = nextLine.match(/^(\w+)\s*[?!]?\s*:\s*([\w<>[\]|]+)/);
      if (!prop) continue;
      table.columns.push({
        name: prop[1],
        type: prop[2],
        nullable: nextLine.includes("?"),
        primaryKey: columnMatch[1] !== "Column",
      });
    }
    tables.push(table);
  }
  return tables;
}

export class NonCodeExtractors {
  /**
   * Extract SQL/ORM schema from file content.
   * Supports raw SQL, Prisma schema, and basic TypeORM entities.
   */
  extractSqlSchema(content: string, filePath: string): SqlSchemaExtraction {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".prisma" || /^\s*model\s+\w+\s*\{/m.test(content)) {
      return { tables: parsePrismaContent(content) };
    }
    if (
      /@Entity\s*\(/.test(content) ||
      /@Column\s*\(/.test(content) ||
      /@PrimaryGeneratedColumn\s*\(/.test(content)
    ) {
      return { tables: parseTypeOrmContent(content) };
    }
    return { tables: parseSqlContent(content) };
  }

  /**
   * Extract config data from a config file.
   */
  extractConfig(filePath: string): Record<string, unknown> {
    let content: string;
    try {
      content = fs.readFileSync(filePath, "utf-8");
    } catch {
      return {};
    }
    return this.extractConfigFromContent(content, filePath);
  }

  /**
   * Extract config data from in-memory file content.
   * Supports package.json/.json, .yaml/.yml, .toml, Dockerfile, .env.example.
   */
  extractConfigFromContent(
    content: string,
    filePath: string,
  ): Record<string, unknown> {
    const basename = path.basename(filePath);
    const lowerBase = basename.toLowerCase();
    const ext = path.extname(basename).toLowerCase();

    if (lowerBase === "dockerfile" || lowerBase.startsWith("dockerfile.")) {
      return { instructions: this.extractDockerfile(content) };
    }

    if (lowerBase.startsWith(".env")) {
      const parsed: Record<string, string> = {};
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        if (key) parsed[key] = value;
      }
      return parsed;
    }

    if (ext === ".json") {
      try {
        const parsed = JSON.parse(content);
        return parsed && typeof parsed === "object"
          ? (parsed as Record<string, unknown>)
          : { value: parsed };
      } catch {
        return {};
      }
    }

    if (ext === ".yaml" || ext === ".yml") {
      try {
        const parsed = parseYaml(content);
        return parsed && typeof parsed === "object"
          ? (parsed as Record<string, unknown>)
          : {};
      } catch {
        return {};
      }
    }

    if (ext === ".toml") {
      return this.parseToml(content);
    }

    if (ext === ".ini" || ext === ".cfg" || ext === ".conf") {
      const parsed: Record<string, string> = {};
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#") || line.startsWith(";")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        parsed[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
      return parsed;
    }

    return {};
  }

  private parseToml(content: string): Record<string, unknown> {
    const root: Record<string, unknown> = {};
    let current: Record<string, unknown> = root;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("[") && line.endsWith("]")) {
        const sectionName = line.slice(1, -1).trim();
        if (!sectionName) continue;
        const parts = sectionName.split(".").map((p) => p.trim());
        let target = root;
        for (const part of parts) {
          const existing = target[part];
          if (existing && typeof existing === "object") {
            target = existing as Record<string, unknown>;
          } else {
            const next: Record<string, unknown> = {};
            target[part] = next;
            target = next;
          }
        }
        current = target;
        continue;
      }
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line
        .slice(0, eq)
        .trim()
        .replace(/^["']|["']$/g, "");
      let rawValue = line.slice(eq + 1).trim();
      rawValue = rawValue.replace(/\s+#.*$/, "");
      let value: unknown = rawValue;
      if (
        (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
        (rawValue.startsWith("'") && rawValue.endsWith("'"))
      ) {
        value = rawValue.slice(1, -1);
      } else if (rawValue === "true" || rawValue === "false") {
        value = rawValue === "true";
      } else if (/^-?\d+(?:\.\d+)?$/.test(rawValue)) {
        value = Number(rawValue);
      } else if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
        try {
          value = JSON.parse(rawValue);
        } catch {
          value = rawValue;
        }
      }
      current[key] = value;
    }
    return root;
  }

  private findMatchingParen(content: string, openIndex: number): number {
    let depth = 0;
    let quote: string | null = null;
    let escaped = false;
    for (let i = openIndex; i < content.length; i++) {
      const ch = content[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  private static unquoteString(raw: string): string | null {
    const trimmed = raw.trim();
    if (
      trimmed.length >= 2 &&
      ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`")))
    ) {
      return trimmed.slice(1, -1);
    }
    return null;
  }

  /**
   * Extract API routes from Express code, including middleware and controller
   * bindings. Supports router/app verb calls and chained router.route() calls.
   */
  extractExpressRoutes(content: string, filePath: string): ApiRoute[] {
    const routes: ApiRoute[] = [];
    const callRe =
      /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\.\s*(get|post|put|patch|delete|all|use|route)\s*\(/g;
    let match: RegExpExecArray | null;
    const allowedReceivers =
      /(?:^|\.)(?:app|router|api|[A-Za-z_$][\w$]*Router)$/;

    const parseCall = (
      startIndex: number,
      openParenIndex: number,
      method: string,
      receiver: string,
      fixedPath?: string,
    ): { route: ApiRoute | null; closeIndex: number } => {
      const closeIndex = this.findMatchingParen(content, openParenIndex);
      if (closeIndex === -1) return { route: null, closeIndex: -1 };
      const argsRaw = content.slice(openParenIndex + 1, closeIndex);
      const args = splitTopLevel(argsRaw)
        .map((arg) => arg.trim())
        .filter(Boolean);

      let routePath = fixedPath;
      let handlerArgs = args;
      if (routePath === undefined) {
        const firstString =
          args.length > 0 ? NonCodeExtractors.unquoteString(args[0]) : null;
        if (firstString !== null) {
          routePath = firstString;
          handlerArgs = args.slice(1);
        } else if (method === "use") {
          routePath = "/";
        } else {
          return { route: null, closeIndex };
        }
      }

      const normalizedMethod = method.toUpperCase();
      const handler =
        handlerArgs.length > 0 ? handlerArgs[handlerArgs.length - 1] : "";
      const middlewares = handlerArgs.slice(0, -1);
      const controller = handler
        ? handler.split(".")[0]?.replace(/[()\s]/g, "") || handler
        : undefined;

      return {
        route: {
          method: normalizedMethod === "USE" ? "USE" : normalizedMethod,
          path: routePath ?? "/",
          handler,
          controller,
          middlewares,
          file: filePath,
          line: lineAt(content, startIndex),
        },
        closeIndex,
      };
    };

    while ((match = callRe.exec(content)) !== null) {
      const receiver = match[1];
      const method = match[2].toLowerCase();
      if (!allowedReceivers.test(receiver)) continue;
      const openIndex = callRe.lastIndex - 1;

      if (method === "route") {
        const firstResult = parseCall(
          match.index,
          openIndex,
          "route",
          receiver,
        );
        if (!firstResult.route || firstResult.closeIndex === -1) continue;
        const routePath = firstResult.route.path;
        let cursor = firstResult.closeIndex + 1;
        // Parse chained .get(...).post(...) calls attached to router.route().
        while (cursor < content.length) {
          const rest = content.slice(cursor);
          const chainMatch = rest.match(
            /^\s*\.\s*(get|post|put|patch|delete|all)\s*\(/,
          );
          if (!chainMatch) break;
          const chainOpen = cursor + chainMatch[0].length - 1;
          const chainResult = parseCall(
            cursor,
            chainOpen,
            chainMatch[1],
            receiver,
            routePath,
          );
          if (chainResult.route) routes.push(chainResult.route);
          if (chainResult.closeIndex === -1) break;
          cursor = chainResult.closeIndex + 1;
        }
        callRe.lastIndex = cursor;
        continue;
      }

      const parsed = parseCall(match.index, openIndex, method, receiver);
      if (parsed.route) routes.push(parsed.route);
      if (parsed.closeIndex > callRe.lastIndex)
        callRe.lastIndex = parsed.closeIndex + 1;
    }

    routes.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    return routes;
  }

  /**
   * Extract markdown document heading structure.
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
   * Split markdown documentation into sections by # / ## / ### headings with
   * exact inclusive line ranges.
   */
  extractMarkdownSections(content: string): MarkdownSection[] {
    const lines = content.split("\n");
    const headingIndices: Array<{
      index: number;
      level: number;
      text: string;
    }> = [];

    lines.forEach((line, index) => {
      const headerMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (headerMatch) {
        headingIndices.push({
          index,
          level: headerMatch[1].length,
          text: headerMatch[2].trim(),
        });
      }
    });

    const sections: MarkdownSection[] = [];
    if (headingIndices.length === 0) {
      if (lines.length > 0 && lines.some((line) => line.trim())) {
        sections.push({
          heading: "",
          level: 0,
          content: content,
          lineStart: 1,
          lineEnd: lines.length,
        });
      }
      return sections;
    }

    const firstHeadingIndex = headingIndices[0].index;
    if (firstHeadingIndex > 0) {
      const introContent = lines.slice(0, firstHeadingIndex).join("\n");
      if (introContent.trim()) {
        sections.push({
          heading: "",
          level: 0,
          content: introContent,
          lineStart: 1,
          lineEnd: firstHeadingIndex,
        });
      }
    }

    for (let i = 0; i < headingIndices.length; i++) {
      const current = headingIndices[i];
      const next = headingIndices[i + 1];
      const contentStart = current.index + 1;
      const contentEnd = next ? next.index - 1 : lines.length - 1;
      const sectionContent = lines
        .slice(contentStart, contentEnd + 1)
        .join("\n");
      sections.push({
        heading: current.text,
        level: current.level,
        content: sectionContent,
        lineStart: current.index + 1,
        lineEnd: Math.max(current.index + 1, contentEnd + 1),
      });
    }

    return sections;
  }

  /**
   * Extract Dockerfile instructions.
   */
  extractDockerfile(
    content: string,
  ): Array<{ instruction: string; value: string }> {
    const instructions: Array<{ instruction: string; value: string }> = [];
    const lines = content.split("\n");

    lines.forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) return;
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
