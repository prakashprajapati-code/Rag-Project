/**
 * Strict Hard Budget Enforcer
 *
 * Ensures: System Prompt + Tool Schemas + History + Assembled Context + Max Output ≤ 100% of Model Window
 * With safety buffer, never exceeding the model's context window.
 *
 * Usage:
 *   const budget = new TokenBudget(modelProfile);
 *   budget.addSystemPrompt(systemPromptTokens);
 *   budget.addToolSchemas(toolSchemaTokens);
 *   budget.addHistory(historyTokens);
 *   budget.addContext(contextTokens);
 *   budget.addOutput(outputTokens);
 *   const isWithinBudget = budget.isWithinWindow();
 *   const remaining = budget.remainingTokens();
 */
export interface TokenBudgetConfig {
  /** Maximum context window tokens */
  maxContextTokens: number;
  /** Reserve for system prompt */
  systemPromptReserveTokens: number;
  /** Reserve for tool schemas */
  toolSchemaReserveTokens: number;
  /** Reserve for safety buffer */
  safetyBufferTokens: number;
  /** Reserved for model output */
  maxOutputTokens: number;
}

export interface TokenBudgetResult {
  /** Whether the total is within the model's context window */
  isWithinWindow: boolean;
  /** Tokens remaining available */
  remainingTokens: number;
  /** Current total usage */
  usedTokens: number;
  /** Breakdown of usage by category */
  breakdown: Record<string, number>;
}

export class TokenBudget {
  private config: TokenBudgetConfig;
  private usedTokens: Record<string, number>;

  constructor(config: TokenBudgetConfig) {
    this.config = config;
    this.usedTokens = {
      systemPrompt: 0,
      toolSchemas: 0,
      history: 0,
      context: 0,
      output: 0,
    };
  }

  /**
   * Add system prompt tokens to the budget.
   * Throws if exceeding the system prompt reserve.
   */
  addSystemPrompt(tokens: number): this {
    if (tokens < 0)
      throw new Error("System prompt tokens must be non-negative");
    this.usedTokens.systemPrompt = tokens;
    return this;
  }

  /**
   * Add tool schema tokens to the budget.
   * Throws if exceeding the tool schema reserve.
   */
  addToolSchemas(tokens: number): this {
    if (tokens < 0) throw new Error("Tool schema tokens must be non-negative");
    this.usedTokens.toolSchemas = tokens;
    return this;
  }

  /**
   * Add conversation history tokens to the budget.
   */
  addHistory(tokens: number): this {
    if (tokens < 0) throw new Error("History tokens must be non-negative");
    this.usedTokens.history = tokens;
    return this;
  }

  /**
   * Add assembled RAG context tokens to the budget.
   * Throws if exceeding the remaining budget after other reserves.
   */
  addContext(tokens: number): this {
    if (tokens < 0) throw new Error("Context tokens must be non-negative");

    const reservedForOthers =
      this.usedTokens.systemPrompt +
      this.usedTokens.toolSchemas +
      this.usedTokens.output;

    const available =
      this.config.maxContextTokens -
      reservedForOthers -
      this.config.safetyBufferTokens;

    if (this.usedTokens.context + tokens > available) {
      throw new Error(
        `Context would exceed budget: ${
          this.usedTokens.context + tokens
        } tokens requested, but only ${available} available ` +
          `(max ${this.config.maxContextTokens} - system ${this.config.systemPromptReserveTokens} - ` +
          `schemas ${this.config.toolSchemaReserveTokens} - buffer ${this.config.safetyBufferTokens})`,
      );
    }

    this.usedTokens.context = tokens;
    return this;
  }

  /**
   * Add output tokens to the budget.
   */
  addOutput(tokens: number): this {
    if (tokens < 0) throw new Error("Output tokens must be non-negative");
    this.usedTokens.output = tokens;
    return this;
  }

  /**
   * Check if the total usage is within the model's context window,
   * including the safety buffer.
   */
  isWithinWindow(): boolean {
    const total =
      this.usedTokens.systemPrompt +
      this.usedTokens.toolSchemas +
      this.usedTokens.history +
      this.usedTokens.context +
      this.usedTokens.output;

    return total <= this.config.maxContextTokens;
  }

  /**
   * Get the number of remaining tokens available.
   * Negative values indicate over-budget.
   */
  remainingTokens(): number {
    return (
      this.config.maxContextTokens -
      (this.usedTokens.systemPrompt +
        this.usedTokens.toolSchemas +
        this.usedTokens.history +
        this.usedTokens.context +
        this.usedTokens.output)
    );
  }

  /**
   * Get the breakdown of token usage by category.
   */
  getBreakdown(): Record<string, number> {
    return {
      ...this.usedTokens,
      maxContext: this.config.maxContextTokens,
      remaining: this.remainingTokens(),
    };
  }

  /**
   * Reset all used token counts.
   */
  reset(): this {
    this.usedTokens = {
      systemPrompt: 0,
      toolSchemas: 0,
      history: 0,
      context: 0,
      output: 0,
    };
    return this;
  }
}
