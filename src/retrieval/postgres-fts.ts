/**
 * PostgreSQL Full-Text Search (FTS) with pg_trgm support
 *
 * Persists lexical search in PostgreSQL using a generated code-aware
 * `tsvector_column` (GIN indexed) and `pg_trgm` indexes for fuzzy/substring
 * matching. Every query is parameterized and natively scoped by
 * `repo_id`, `branch`, and chunk `permissions`.
 */

import { Pool, type QueryResultRow } from "pg";
import { CodeTokenizer } from "./code-tokenizer";

export interface LexicalHit {
  id: string;
  score: number;
  file_path: string;
  symbol_name: string;
  line_start: number;
  line_end: number;
  content: string;
}

export interface ExactHit {
  id: string;
  exact_match: boolean;
  file_path: string;
  symbol_name: string;
  line_start: number;
  line_end: number;
  content: string;
}

export interface ChunkRecord {
  id: string;
  file_path: string;
  symbol_name: string;
  line_start: number;
  line_end: number;
  content: string;
}

interface ChunkRow extends QueryResultRow {
  id: string;
  file_path: string | null;
  symbol_name: string | null;
  line_start: number | null;
  line_end: number | null;
  content: string | null;
}

interface FtsRow extends ChunkRow {
  rank: number;
}

interface TrgmRow extends ChunkRow {
  similarity: number;
}

function toChunkRecord(row: ChunkRow): ChunkRecord {
  const lineStart = row.line_start ?? 0;
  const lineEnd = row.line_end ?? lineStart;
  return {
    id: row.id,
    file_path: row.file_path ?? "",
    symbol_name: row.symbol_name ?? "",
    line_start: lineStart,
    line_end: lineEnd,
    content: row.content ?? "",
  };
}

/**
 * Append the RBAC visibility predicate to a parameterized query.
 * Protected chunks require an overlap with the caller's permissions;
 * chunks with no declared permissions are treated as public.
 */
function appendPermissionFilter(
  permissions: string[] | undefined,
  params: Array<string | number | string[]>,
): string {
  if (permissions === undefined) {
    return "";
  }
  params.push(permissions);
  return ` AND (cardinality(permissions) = 0 OR permissions && $${params.length}::text[])`;
}

/**
 * Build a safe tsquery string from code-aware tokenizer output.
 * Tokenizer output is alphanumeric, so `to_tsquery` receives only plain terms.
 */
export function buildTsQuery(query: string): string {
  const tokens = CodeTokenizer.tokenize(query)
    .flatMap((token) => token.split(/[^a-z0-9]+/gi))
    .map((token) => token.replace(/[^a-z0-9]/gi, ""))
    .filter((token) => token.length > 0);

  return Array.from(new Set(tokens)).join(" & ");
}

/** Legacy alias: returns the parameterized tsquery expression value. */
export function buildFtsQuery(query: string): string {
  return buildTsQuery(query);
}

/**
 * Execute FTS search against the persistent chunks table.
 * Uses `ts_rank_cd` over the GIN-indexed `tsvector_column`.
 */
export async function executeFtsSearch(
  query: string,
  repoId: string,
  branch: string,
  db: Pool,
  options: {
    fuzzy?: boolean;
    limit?: number;
    permissions?: string[];
  } = {},
): Promise<LexicalHit[]> {
  const tsQuery = buildTsQuery(query);
  if (!tsQuery) {
    return [];
  }

  const limit = options.limit ?? 10;
  const params: Array<string | number | string[]> = [
    repoId,
    branch,
    tsQuery,
    limit,
  ];
  const permissionSql = appendPermissionFilter(options.permissions, params);

  const result = await db.query<FtsRow>(
    `SELECT id, file_path, symbol_name, line_start, line_end, content,
            ts_rank_cd(tsvector_column, to_tsquery('english', $3)) AS rank
     FROM chunks
     WHERE tsvector_column @@ to_tsquery('english', $3)
       AND repo_id = $1
       AND branch = $2${permissionSql}
     ORDER BY rank DESC, id ASC
     LIMIT $4`,
    params,
  );

  return result.rows.map((row) => ({
    ...toChunkRecord(row),
    score: row.rank,
  }));
}

/**
 * Execute pg_trgm fuzzy/substring search for partial symbol names and file paths.
 */
export async function executeTrgmSearch(
  pattern: string,
  repoId: string,
  branch: string,
  db: Pool,
  options: { limit?: number; permissions?: string[] } = {},
): Promise<LexicalHit[]> {
  if (!pattern.trim()) {
    return [];
  }

  const limit = options.limit ?? 10;
  const params: Array<string | number | string[]> = [
    repoId,
    branch,
    pattern,
    limit,
  ];
  const permissionSql = appendPermissionFilter(options.permissions, params);

  const result = await db.query<TrgmRow>(
    `SELECT id, file_path, symbol_name, line_start, line_end, content,
            GREATEST(
              similarity(COALESCE(file_path, ''), $3),
              similarity(COALESCE(symbol_name, ''), $3),
              CASE
                WHEN COALESCE(file_path, '') ILIKE '%' || $3 || '%'
                  OR COALESCE(symbol_name, '') ILIKE '%' || $3 || '%'
                THEN 0.5
                ELSE 0
              END
            ) AS similarity
     FROM chunks
     WHERE repo_id = $1
       AND branch = $2
       AND (
         COALESCE(file_path, '') ILIKE '%' || $3 || '%'
         OR COALESCE(symbol_name, '') ILIKE '%' || $3 || '%'
         OR similarity(COALESCE(file_path, ''), $3) > 0.1
         OR similarity(COALESCE(symbol_name, ''), $3) > 0.1
       )${permissionSql}
     ORDER BY similarity DESC, id ASC
     LIMIT $4`,
    params,
  );

  return result.rows.map((row) => ({
    ...toChunkRecord(row),
    score: row.similarity,
  }));
}

/**
 * Code-aware search that combines FTS + trigram search.
 */
export async function searchCode(
  query: string,
  repoId: string,
  branch: string,
  db: Pool,
  options: {
    fuzzy?: boolean;
    limit?: number;
    includeExact?: boolean;
    permissions?: string[];
  } = {},
): Promise<
  Array<{
    id: string;
    score: number;
    file_path: string;
    symbol_name: string;
    line_start: number;
    line_end: number;
    content: string;
    source: "vector" | "lexical" | "exact" | "fuzzy";
  }>
> {
  const limit = options.limit ?? 10;

  const exactResults = await executeFtsSearch(query, repoId, branch, db, {
    limit,
    permissions: options.permissions,
  });

  if (options.fuzzy) {
    const fuzzyResults = await executeTrgmSearch(query, repoId, branch, db, {
      limit,
      permissions: options.permissions,
    });

    const merged = new Map<
      string,
      {
        hit: LexicalHit;
        fuzzyBoost: boolean;
      }
    >();

    exactResults.forEach((hit) => {
      merged.set(hit.id, { hit: { ...hit }, fuzzyBoost: false });
    });

    fuzzyResults.forEach((hit) => {
      const existing = merged.get(hit.id);
      if (!existing) {
        merged.set(hit.id, { hit: { ...hit }, fuzzyBoost: true });
      } else {
        existing.hit.score = Math.max(existing.hit.score, hit.score * 0.8);
        existing.fuzzyBoost = true;
      }
    });

    return Array.from(merged.values())
      .sort((a, b) => b.hit.score - a.hit.score)
      .slice(0, limit)
      .map(({ hit, fuzzyBoost }) => ({
        ...hit,
        source: fuzzyBoost ? "fuzzy" : "lexical",
      }));
  }

  return exactResults.map((hit) => ({
    ...hit,
    source: "lexical",
  }));
}

/**
 * Execute exact lookup search against typed metadata columns.
 * Types: symbol, file_path, api_route, db_table, db_column, config_key, doc_search
 */
export async function executeExactSearch(
  query: string,
  repoId: string,
  branch: string,
  db: Pool,
  searchType:
    | "symbol"
    | "file_path"
    | "api_route"
    | "db_table"
    | "db_column"
    | "config_key"
    | "doc_search",
  permissions?: string[],
): Promise<ExactHit[]> {
  const params: Array<string | number | string[]> = [repoId, branch, query];
  const permissionSql = appendPermissionFilter(permissions, params);

  let whereClause: string;
  let orderClause = "ORDER BY id ASC";

  switch (searchType) {
    case "symbol":
      whereClause = "LOWER(COALESCE(symbol_name, '')) = LOWER($3)";
      break;

    case "file_path":
      whereClause = "LOWER(file_path) = LOWER($3)";
      break;

    case "api_route":
      whereClause = `(
        LOWER(COALESCE(api_route, '')) = LOWER($3)
        OR LOWER(COALESCE(api_route, '')) LIKE LOWER($3) || '/%'
        OR LOWER(COALESCE(api_route, '')) LIKE '%' || LOWER($3) || '%'
      )`;
      orderClause = `ORDER BY CASE
        WHEN LOWER(COALESCE(api_route, '')) = LOWER($3) THEN 0
        ELSE 1
      END, id ASC`;
      break;

    case "db_table":
      whereClause = `(
        LOWER(COALESCE(db_table, '') || '.' || COALESCE(db_column, '')) = LOWER($3)
        OR LOWER(COALESCE(db_table, '')) = LOWER($3)
        OR LOWER(COALESCE(db_column, '')) = LOWER($3)
      )`;
      orderClause = `ORDER BY CASE
        WHEN LOWER(COALESCE(db_table, '') || '.' || COALESCE(db_column, '')) = LOWER($3) THEN 0
        ELSE 1
      END, id ASC`;
      break;

    case "db_column":
      whereClause = "LOWER(COALESCE(db_column, '')) = LOWER($3)";
      break;

    case "config_key":
      whereClause = `(
        LOWER(COALESCE(config_key, '')) = LOWER($3)
        OR LOWER(COALESCE(content, '')) LIKE '%' || LOWER($3) || '%'
      )`;
      orderClause = `ORDER BY CASE
        WHEN LOWER(COALESCE(config_key, '')) = LOWER($3) THEN 0
        ELSE 1
      END, id ASC`;
      break;

    case "doc_search":
      whereClause = `(
        artifact_type IN ('doc', 'documentation', 'markdown')
        OR LOWER(file_path) LIKE '%.md'
        OR LOWER(file_path) LIKE '%.mdx'
        OR LOWER(file_path) LIKE '%.txt'
      ) AND (
        LOWER(COALESCE(content, '')) LIKE '%' || LOWER($3) || '%'
        OR LOWER(COALESCE(symbol_name, '')) LIKE '%' || LOWER($3) || '%'
        OR LOWER(file_path) LIKE '%' || LOWER($3) || '%'
      )`;
      break;
  }

  const result = await db.query<ChunkRow>(
    `SELECT id, file_path, symbol_name, line_start, line_end, content
     FROM chunks
     WHERE ${whereClause}
       AND repo_id = $1
       AND branch = $2${permissionSql}
     ${orderClause}
     LIMIT 20`,
    params,
  );

  return result.rows.map((row) => ({
    ...toChunkRecord(row),
    exact_match: true,
  }));
}

/**
 * Fetch full chunk metadata by id for results that originated from sources
 * which only carry ids/scores (e.g., the vector store).
 */
export async function getChunksByIds(
  ids: string[],
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<ChunkRecord[]> {
  if (ids.length === 0) {
    return [];
  }

  const params: Array<string | number | string[]> = [repoId, branch, ids];
  const permissionSql = appendPermissionFilter(permissions, params);

  const result = await db.query<ChunkRow>(
    `SELECT id, file_path, symbol_name, line_start, line_end, content
     FROM chunks
     WHERE id = ANY($3::text[])
       AND repo_id = $1
       AND branch = $2${permissionSql}
     ORDER BY id ASC`,
    params,
  );

  return result.rows.map(toChunkRecord);
}

/**
 * Weighted Reciprocal Rank Fusion (RRF)
 * score = sum(weight_i / (rank_i + k))
 */
export function weightedRRF(
  resultsBySource: Map<
    string,
    Array<{ id: string; score: number; rank: number }>
  >,
  k: number = 60,
  sourceWeights: Record<string, number> = {
    vector: 1.0,
    lexical: 1.0,
    exact: 1.5,
    fuzzy: 0.8,
  },
): Array<{
  id: string;
  fusedScore: number;
  ranks: Record<string, number>;
}> {
  const allIds = new Set<string>();
  for (const results of resultsBySource.values()) {
    for (const r of results) {
      allIds.add(r.id);
    }
  }

  const fusedScores = new Map<
    string,
    { score: number; ranks: Record<string, number> }
  >();

  for (const id of allIds) {
    let totalScore = 0;
    const ranks: Record<string, number> = {};

    for (const [source, results] of resultsBySource.entries()) {
      const sourceWeight = sourceWeights[source] ?? 1.0;
      const result = results.find((r) => r.id === id);
      if (result) {
        totalScore += sourceWeight / (result.rank + k);
        ranks[source] = result.rank;
      }
    }

    fusedScores.set(id, { score: totalScore, ranks });
  }

  return Array.from(fusedScores.entries())
    .sort((a, b) => {
      if (b[1].score !== a[1].score) {
        return b[1].score - a[1].score;
      }
      return a[0].localeCompare(b[0]);
    })
    .map(([id, { score, ranks }]) => ({
      id,
      fusedScore: score,
      ranks,
    }));
}
