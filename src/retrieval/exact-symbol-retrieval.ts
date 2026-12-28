/**
 * Exact Symbol Search Retrieval
 *
 * Implements exact lookup retrievers for:
 * - Symbol name (function, class, method, interface, variable)
 * - File path search
 * - API route/endpoint search (`/api/...`)
 * - DB table / column search (`users.email`)
 * - Config key & error message search
 * - Documentation search
 */

import { Pool } from "pg";
import { executeExactSearch, type ExactHit } from "./postgres-fts";

export interface ExactRetrievalResult {
  id: string;
  file_path: string;
  symbol_name: string;
  line_range: [number, number];
  content?: string;
}

function toExactRetrievalResult(hit: ExactHit): ExactRetrievalResult {
  return {
    id: hit.id,
    file_path: hit.file_path,
    symbol_name: hit.symbol_name,
    line_range: [hit.line_start, hit.line_end],
    content: hit.content,
  };
}

/**
 * Retriever for exact symbol name lookup.
 */
export async function searchSymbolExact(
  symbolName: string,
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<ExactRetrievalResult[]> {
  const result = await executeExactSearch(
    symbolName.trim(),
    repoId,
    branch,
    db,
    "symbol",
    permissions,
  );
  return result.map(toExactRetrievalResult);
}

/**
 * Retriever for file path exact search.
 */
export async function searchFilePathExact(
  filePath: string,
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<ExactRetrievalResult[]> {
  const normalized = filePath.trim().replace(/^\.\//, "");
  const result = await executeExactSearch(
    normalized,
    repoId,
    branch,
    db,
    "file_path",
    permissions,
  );
  return result.map(toExactRetrievalResult);
}

/**
 * Retriever for API route/endpoint search (`/api/...`).
 */
export async function searchApiRoute(
  routePattern: string,
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<ExactRetrievalResult[]> {
  const trimmed = routePattern.trim();
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const result = await executeExactSearch(
    normalized,
    repoId,
    branch,
    db,
    "api_route",
    permissions,
  );
  return result.map(toExactRetrievalResult);
}

/**
 * Retriever for DB table / column search (`users` or `users.email`).
 */
export async function searchDbTableColumn(
  searchTerm: string,
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<ExactRetrievalResult[]> {
  const result = await executeExactSearch(
    searchTerm.trim(),
    repoId,
    branch,
    db,
    "db_table",
    permissions,
  );
  return result.map(toExactRetrievalResult);
}

/**
 * Retriever for config key & error message search.
 */
export async function searchConfigKey(
  key: string,
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<ExactRetrievalResult[]> {
  const result = await executeExactSearch(
    key.trim(),
    repoId,
    branch,
    db,
    "config_key",
    permissions,
  );
  return result.map(toExactRetrievalResult);
}

/**
 * Retriever for documentation search.
 */
export async function searchDocumentation(
  query: string,
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<ExactRetrievalResult[]> {
  const result = await executeExactSearch(
    query.trim(),
    repoId,
    branch,
    db,
    "doc_search",
    permissions,
  );
  return result.map(toExactRetrievalResult);
}

/**
 * Run all exact lookup retrievers in parallel for a given query.
 */
export async function runExactRetrievers(
  query: string,
  repoId: string,
  branch: string,
  db: Pool,
  permissions?: string[],
): Promise<{
  symbolResults: ExactRetrievalResult[];
  filePathResults: ExactRetrievalResult[];
  apiRouteResults: ExactRetrievalResult[];
  dbTableResults: ExactRetrievalResult[];
  configKeyResults: ExactRetrievalResult[];
  docResults: ExactRetrievalResult[];
}> {
  const trimmedQuery = query.trim();
  const [
    symbolResults,
    filePathResults,
    apiRouteResults,
    dbTableResults,
    configKeyResults,
    docResults,
  ] = await Promise.all([
    searchSymbolExact(trimmedQuery, repoId, branch, db, permissions),
    searchFilePathExact(trimmedQuery, repoId, branch, db, permissions),
    searchApiRoute(trimmedQuery, repoId, branch, db, permissions),
    searchDbTableColumn(trimmedQuery, repoId, branch, db, permissions),
    searchConfigKey(trimmedQuery, repoId, branch, db, permissions),
    searchDocumentation(trimmedQuery, repoId, branch, db, permissions),
  ]);

  return {
    symbolResults,
    filePathResults,
    apiRouteResults,
    dbTableResults,
    configKeyResults,
    docResults,
  };
}
