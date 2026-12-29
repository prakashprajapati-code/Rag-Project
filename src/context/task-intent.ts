/**
 * Lightweight Task Intent Classifier
 *
 * Classifies the intent of a user request into one of several categories
 * to guide adaptive retrieval strategy selection and context assembly.
 */

export type TaskIntent =
  | "explanation"
  | "debugging"
  | "feature-dev"
  | "refactoring"
  | "architecture"
  | "dependency-impact"
  | "test-gen"
  | "docs";

export interface IntentClassification {
  primaryIntent: TaskIntent;
  confidence: number;
  secondaryIntents: TaskIntent[];
  detectedKeywords: string[];
}

/**
 * Keywords associated with each task intent.
 */
const intentKeywordsMap: Map<TaskIntent, string[]> = new Map([
  [
    "explanation",
    [
      "explain",
      "how does",
      "what does",
      "describe",
      "overview",
      "architecture",
      "purpose",
    ],
  ],
  [
    "debugging",
    ["bug", "error", "fix", "issue", "problem", "crash", "debug", "exception"],
  ],
  [
    "feature-dev",
    [
      "add",
      "new feature",
      "implement",
      "create",
      "support",
      "enhance",
      "introduce",
    ],
  ],
  [
    "refactoring",
    [
      "refactor",
      "restructure",
      "clean up",
      "improve",
      "redesign",
      "restyle",
      "simplify",
    ],
  ],
  [
    "architecture",
    [
      "architecture",
      "design",
      "pattern",
      "structure",
      "refactor to",
      "system design",
      "scalability",
    ],
  ],
  [
    "dependency-impact",
    [
      "impact",
      "affect",
      "dependent",
      "ripple",
      "change management",
      "modification",
      "modify",
    ],
  ],
  [
    "test-gen",
    ["test", "spec", "verify", "ensure", "coverage", "write test", "unit test"],
  ],
  [
    "docs",
    [
      "document",
      "readme",
      "tutorial",
      "guide",
      "write doc",
      "API doc",
      "usage",
    ],
  ],
]);

/**
 * Classify the task intent from a user query.
 * Uses keyword matching and heuristic rules.
 */
export function classifyIntent(query: string): IntentClassification {
  const lowerQuery = query.toLowerCase();

  // Score each intent based on keyword matches
  // Use object instead of Map for simpler numeric scoring
  const scores: Record<TaskIntent, number> = {
    explanation: 0,
    debugging: 0,
    "feature-dev": 0,
    refactoring: 0,
    architecture: 0,
    "dependency-impact": 0,
    "test-gen": 0,
    docs: 0,
  };

  const detectedKeywords: string[] = [];

  // Calculate scores from keyword matches
  for (const [intent, keywords] of intentKeywordsMap) {
    let score = 0;
    for (const keyword of keywords) {
      if (lowerQuery.includes(keyword.toLowerCase())) {
        score++;
        if (!detectedKeywords.includes(keyword)) {
          detectedKeywords.push(keyword);
        }
      }
    }
    scores[intent] = score;
  }

  // Find primary intent (highest score)
  let primaryIntent: TaskIntent = "explanation";
  let maxScore = 0;

  for (const [intent, score] of Object.entries(scores) as [string, number][]) {
    if (score > maxScore) {
      maxScore = score;
      primaryIntent = intent as TaskIntent;
    }
  }

  // Determine secondary intents
  const secondaryIntents: TaskIntent[] = [];
  for (const [intent, score] of Object.entries(scores) as [string, number][]) {
    if (score > 0 && (intent as TaskIntent) !== primaryIntent) {
      secondaryIntents.push(intent as TaskIntent);
    }
  }

  return {
    primaryIntent,
    confidence: maxScore > 0 ? 0.8 : 0.5,
    secondaryIntents,
    detectedKeywords,
  };
}

/**
 * Get the default intent for a given query type.
 */
export function getDefaultIntent(
  query: string,
  _fallback: TaskIntent = "explanation",
): TaskIntent {
  const classification = classifyIntent(query);
  return classification.primaryIntent;
}
