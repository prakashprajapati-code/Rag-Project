/**
 * Code-Aware Identifier Tokenizer
 *
 * Splits identifiers into searchable tokens while preserving exact match capability.
 * Handles camelCase, PascalCase, snake_case, and kebab-case conventions.
 *
 * Tokenization strategies:
 * - camelCase:    getUserById  -> [get, user, by, id, getuserbyid]
 * - PascalCase:   UserService  -> [user, service, userservice]
 * - snake_case:   user_service -> [user, service, user_service]
 * - kebab-case:   user-service -> [user, service, user-service]
 * - Acronyms:     HTMLParser   -> [html, parser, htmlparser]
 */

export class CodeTokenizer {
  /** Split a camelCase/PascalCase identifier into individual words */
  static splitCamelCase(identifier: string): string[] {
    const words = identifier
      // lower/digit -> upper boundary: getUser -> get User
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      // acronym boundary: HTMLParser -> HTML Parser
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      // Treat any non-alphanumeric separator as a word boundary
      .replace(/[^a-zA-Z0-9]+/g, " ")
      .trim();

    if (!words) return [];
    return words
      .split(/\s+/)
      .map((part) => part.toLowerCase())
      .filter(Boolean);
  }

  /** Split snake_case identifier into tokens */
  static splitSnakeCase(identifier: string): string[] {
    return identifier
      .split("_")
      .filter(Boolean)
      .flatMap((part) => this.splitCamelCase(part));
  }

  /** Split kebab-case identifier into tokens */
  static splitKebabCase(identifier: string): string[] {
    return identifier
      .split("-")
      .filter(Boolean)
      .flatMap((part) => this.splitCamelCase(part));
  }

  /** Main entry point: tokenize any identifier and preserve the exact token */
  static tokenize(identifier: string): string[] {
    const trimmed = identifier.trim();
    if (!trimmed) return [];

    let tokens: string[];
    if (trimmed.includes("_")) {
      tokens = this.splitSnakeCase(trimmed);
    } else if (trimmed.includes("-")) {
      tokens = this.splitKebabCase(trimmed);
    } else {
      tokens = this.splitCamelCase(trimmed);
    }

    // Preserve the exact identifier token as well (lowercased for matching)
    const exact = trimmed.toLowerCase();
    if (exact && !tokens.includes(exact)) {
      tokens.push(exact);
    }
    return tokens;
  }

  /** Get both the normalized tokens and the original identifier for exact matching */
  static tokenizeWithExact(identifier: string): {
    tokens: string[];
    normalized: string;
    original: string;
  } {
    const tokens = this.tokenize(identifier);
    const normalized = tokens.join(" ");
    return { tokens, normalized, original: identifier };
  }
}
