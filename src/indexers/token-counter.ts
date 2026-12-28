/**
 * Shared token counting utilities.
 * Uses js-tiktoken (cl100k_base BPE) for accurate token counts on code and prose,
 * with a conservative lexical fallback if the tokenizer cannot be loaded.
 */

import { createRequire } from "node:module";
import * as path from "node:path";

interface BpeEncoder {
  encode(text: string): ArrayLike<number>;
}

interface JsTiktokenModule {
  getEncoding(name: string): BpeEncoder;
}

let cachedEncoder: BpeEncoder | null | undefined;

function loadEncoder(): BpeEncoder | null {
  if (cachedEncoder !== undefined) {
    return cachedEncoder;
  }
  try {
    const nodeRequire =
      typeof require === "function"
        ? require
        : createRequire(path.join(process.cwd(), "package.json"));
    const mod = nodeRequire("js-tiktoken") as JsTiktokenModule;
    cachedEncoder = mod.getEncoding("cl100k_base");
  } catch {
    cachedEncoder = null;
  }
  return cachedEncoder;
}

/**
 * Warm up and return whether the real BPE encoder is active.
 */
export function initTokenCounter(): boolean {
  return loadEncoder() !== null;
}

/**
 * Conservative fallback token estimate approximating BPE subword merges.
 */
export function estimateTokensFallback(text: string): number {
  if (text.length === 0) return 0;
  const matches = text.match(/[A-Za-z_$]+|\d+|[^\sA-Za-z_$\d]/g);
  if (!matches) {
    return Math.ceil(text.length / 4);
  }
  let tokens = 0;
  for (const token of matches) {
    if (/^[A-Za-z_$]+$/.test(token)) {
      // Split camelCase / PascalCase boundaries and cap long identifiers.
      const parts = token.match(
        /[A-Z]+(?=[A-Z][a-z]|[0-9]|$)|[A-Z]?[a-z]+|[0-9]+|[A-Z]+/g,
      );
      const partCount = parts ? parts.length : 1;
      tokens += Math.max(partCount, Math.ceil(token.length / 8));
    } else {
      tokens += 1;
    }
  }
  // Whitespace/indentation contributes occasional tokens in BPE.
  return Math.ceil(tokens * 1.05) + Math.floor(text.length / 160);
}

/**
 * Count tokens using real BPE (cl100k_base) when available.
 */
export function countTokens(text: string): number {
  if (text.length === 0) return 0;
  const encoder = loadEncoder();
  if (!encoder) {
    return estimateTokensFallback(text);
  }
  try {
    return encoder.encode(text).length;
  } catch {
    return estimateTokensFallback(text);
  }
}

/**
 * Return the largest UTF-16-safe prefix of text whose token count is <= maxTokens.
 */
export function sliceToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || text.length === 0) return "";
  if (countTokens(text) <= maxTokens) return text;

  let low = 0;
  let high = text.length;
  while (low < high) {
    let mid = Math.ceil((low + high) / 2);
    const code = text.charCodeAt(mid - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      mid -= 1;
    }
    if (countTokens(text.slice(0, mid)) <= maxTokens) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return text.slice(0, low);
}
