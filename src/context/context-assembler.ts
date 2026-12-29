/**
 * Context Assembler
 *
 * Assembles retrieved evidence into a structured, token-bounded context
 * for LLM consumption. Handles:
 * - Contiguous line-range merging & noise removal
 * - Token budget enforcement
 * - Format: path/to/file.ts:42-89
 * - Evidence provenance preservation
 */

import { ModelCapabilityProfile } from "../config/model-profiles";
import { EvidenceBlock } from "./evidence-ranker";
import { countTokens } from "./tokenizer";

export interface ContextAssemblerConfig {
  /** Model capability profile */
  profile: ModelCapabilityProfile;
  /** Maximum number of evidence blocks to include */
  maxBlocks?: number;
  /** Whether to merge adjacent/overlapping line ranges */
  mergeAdjacentBlocks: boolean;
  /** Whether to duplicate evidence */
  deduplicate: boolean;
}

export interface AssembledContext {
  /** Formatted context string */
  context: string;
  /** Token count of the assembled context */
  tokenCount: number;
  /** Number of evidence blocks included */
  blockCount: number;
  /** Breakdown by file */
  fileBreakdown: Record<string, number>;
  /** Whether the context fits within the model's window */
  withinBudget: boolean;
  /** Remaining tokens available */
  remainingTokens: number;
}

/**
 * Assembles retrieved evidence blocks into a formatted context string
 * bounded by the model's token budget.
 */
export class ContextAssembler {
  private config: ContextAssemblerConfig;

  constructor(config: ContextAssemblerConfig) {
    this.config = config;
  }

  /**
   * Assemble evidence blocks into a context string.
   * Enforces strict token budgets with zero overflow.
   */
  assemble(
    blocks: EvidenceBlock[],
    systemPromptTokens: number,
    toolSchemaTokens: number,
    historyTokens: number,
  ): AssembledContext {
    // Step 1: Sort blocks by relevance (highest score first)
    const sortedBlocks = [...blocks]
      .sort((a, b) => b.relevanceScore - a.relevanceScore)
      .slice(0, this.config.maxBlocks ?? 20);

    // Step 2: Deduplicate if configured
    let dedupedBlocks = sortedBlocks;
    if (this.config.deduplicate) {
      dedupedBlocks = this.deduplicateBlocks(sortedBlocks);
    }

    // Step 3: Merge adjacent line ranges if configured
    let mergedBlocks = dedupedBlocks;
    if (this.config.mergeAdjacentBlocks) {
      mergedBlocks = this.mergeAdjacentRanges(dedupedBlocks);
    }

    // Step 4: Build the formatted context string from block objects
    const blockStrings = mergedBlocks.map(
      (block, index) => `
### Block ${index + 1}: ${block.filePath}:${block.lineRange[0]}-${block.lineRange[1]}

\`\`\`
${block.symbolName ?? "code"}

${block.filePath}:${block.lineRange[0]}-${block.lineRange[1]}
\`\`\`

**Provenance**: ${block.retrievalProvenance}
**Symbol**: ${block.symbolName ?? "N/A"}
**Line range**: ${block.lineRange[0]}-${block.lineRange[1]}
`,
    );

    const rawContext = blockStrings.join("\n");

    // Step 5: Count tokens and check budget
    const contextTokens = countTokens(
      rawContext,
      this.config.profile.tokenizerType ?? "cl100k_base",
    );

    // Calculate available tokens
    const reservedForOthers =
      systemPromptTokens + toolSchemaTokens + historyTokens;
    const availableTokens =
      this.config.profile.maxContextTokens -
      reservedForOthers -
      this.config.profile.safetyBufferTokens;

    let withinBudget = contextTokens <= availableTokens;
    let finalBlocks = mergedBlocks;
    let finalTokenCount = contextTokens;

    // Step 6: If over budget, trim blocks from the end until within budget
    while (!withinBudget && finalBlocks.length > 0) {
      finalBlocks = finalBlocks.slice(0, -1);
      const blockStringsTrimmed = finalBlocks.map(
        (block, index) => `
### Block ${index + 1}: ${block.filePath}:${block.lineRange[0]}-${block.lineRange[1]}

\`\`\`
${block.symbolName ?? "code"}

${block.filePath}:${block.lineRange[0]}-${block.lineRange[1]}
\`\`\`

**Provenance**: ${block.retrievalProvenance}
**Symbol**: ${block.symbolName ?? "N/A"}
**Line range**: ${block.lineRange[0]}-${block.lineRange[1]}
`,
      );
      finalTokenCount = countTokens(
        blockStringsTrimmed.join("\n"),
        this.config.profile.tokenizerType ?? "cl100k_base",
      );
      withinBudget = finalTokenCount <= availableTokens;
    }

    // Final token count with the retained blocks
    const finalBlockStrings = finalBlocks.map(
      (block, index) => `
### Block ${index + 1}: ${block.filePath}:${block.lineRange[0]}-${block.lineRange[1]}

\`\`\`
${block.symbolName ?? "code"}

${block.filePath}:${block.lineRange[0]}-${block.lineRange[1]}
\`\`\`

**Provenance**: ${block.retrievalProvenance}
**Symbol**: ${block.symbolName ?? "N/A"}
**Line range**: ${block.lineRange[0]}-${block.lineRange[1]}
`,
    );

    const actualContext = finalBlockStrings.join("\n");
    const actualTokenCount = countTokens(
      actualContext,
      this.config.profile.tokenizerType ?? "cl100k_base",
    );

    // Step 7: Build file breakdown
    const fileBreakdown: Record<string, number> = {};
    for (const block of finalBlocks) {
      fileBreakdown[block.filePath] = (fileBreakdown[block.filePath] || 0) + 1;
    }

    return {
      context: actualContext,
      tokenCount: actualTokenCount,
      blockCount: finalBlocks.length,
      fileBreakdown,
      withinBudget,
      remainingTokens: availableTokens - actualTokenCount,
    };
  }

  /**
   * Deduplicate blocks that reference the same file and overlapping line ranges.
   */
  private deduplicateBlocks(blocks: EvidenceBlock[]): EvidenceBlock[] {
    if (blocks.length <= 1) return blocks;

    const result: EvidenceBlock[] = [blocks[0]];

    for (let i = 1; i < blocks.length; i++) {
      const current = blocks[i];
      const last = result[result.length - 1];

      // Check if current block is from the same file with overlapping range
      if (
        current.filePath === last.filePath &&
        current.lineRange[0] <= last.lineRange[1] + 5 // 5-line tolerance
      ) {
        // Keep the one with higher relevance score
        if (current.relevanceScore >= last.relevanceScore) {
          result.pop();
          result.push(current);
        }
      } else {
        result.push(current);
      }
    }

    return result;
  }

  /**
   * Merge adjacent or overlapping line ranges from the same file.
   */
  private mergeAdjacentRanges(blocks: EvidenceBlock[]): EvidenceBlock[] {
    if (blocks.length <= 1) return blocks;

    // Sort by line start
    const sorted = [...blocks].sort((a, b) => a.lineRange[0] - b.lineRange[0]);

    const merged: EvidenceBlock[] = [sorted[0]];

    for (let i = 1; i < sorted.length; i++) {
      const current = sorted[i];
      const last = merged[merged.length - 1];

      // Adjacent or overlapping ranges from the same file
      if (
        current.filePath === last.filePath &&
        current.lineRange[0] <= last.lineRange[1] + 1
      ) {
        // Extend the last range to include the current
        const newLineRange: [number, number] = [
          last.lineRange[0],
          Math.max(last.lineRange[1], current.lineRange[1]),
        ];

        merged[merged.length - 1] = {
          ...last,
          lineRange: newLineRange,
        };
      } else {
        merged.push(current);
      }
    }

    return merged;
  }
}
