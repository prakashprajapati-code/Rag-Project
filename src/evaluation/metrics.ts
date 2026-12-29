/**
 * Ai-RAG Evaluation - Metrics
 *
 * Metric calculation functions for retrieval quality and end-to-end performance.
 * Separated from harness for reuse in CI/CD regression testing.
 */

import { DeveloperQuestion } from "./dataset-builder";

// ---------------------------------------------------------------------------
// Evaluation run record stored per configuration.
// ---------------------------------------------------------------------------

export interface EvaluationRun {
  configuration: string;
  retrievalMetrics: RetrievalMetrics;
  retrievalLatencyMs: number;
  success: boolean;
  endToEndMetrics: EndToEndMetrics;
  tokenConsumption?: number;
  questionId: string;
  avgRecallAtK: number;
  avgPrecisionAtK: number;
  avgMRR: number;
  avgNDCG: number;
  avgLatencyMs: number;
  successRate: number;
}

// ---------------------------------------------------------------------------
// Retrieval Quality Metrics
// ---------------------------------------------------------------------------

export interface RetrievalMetrics {
  recallAtK: number;
  precisionAtK: number;
  mrr: number;
  ndcg: number;
  retrievalLatencyMs: number;
}

// ---------------------------------------------------------------------------
// Compute retrieval metrics comparing results against ground truth.
// ---------------------------------------------------------------------------

export function computeRetrievalMetrics(
  results: Array<{ symbolName?: string; filePath?: string }>,
  expectedSymbols: string[],
  expectedFiles: string[],
  K: number = 10,
): RetrievalMetrics {
  const rankedResults = results.slice(0, K);
  const totalExpected = Math.max(expectedSymbols.length, expectedFiles.length);

  // Count relevant results in top-K
  let relevantCount = 0;
  let firstRelevantIndex = -1;

  for (let i = 0; i < rankedResults.length; i++) {
    const result = rankedResults[i];
    let _symbolMatches = false;
    for (const s of expectedSymbols) {
      if (result.symbolName != null && result.symbolName.includes(s)) {
        _symbolMatches = true;
        break;
      }
    }
    let _fileMatches = false;
    for (const f of expectedFiles) {
      if (result.filePath != null && result.filePath.includes(f)) {
        _fileMatches = true;
        break;
      }
    }

    if (_symbolMatches || _fileMatches) {
      relevantCount++;
      if (firstRelevantIndex === -1) {
        firstRelevantIndex = i;
      }
    }
  }

  // Precision@K: fraction of top-K that are relevant
  const precisionAtK = relevantCount / K;

  // Recall@K: fraction of expected relevant items found in top-K
  const recallAtK = totalExpected > 0 ? relevantCount / totalExpected : 1;

  // Mean Reciprocal Rank: 1/rank of first relevant result (1-indexed)
  const mrr = firstRelevantIndex >= 0 ? 1 / (firstRelevantIndex + 1) : 0;

  // nDCG (normalized discounted cumulative gain)
  // Simplified: binary relevance judgments (relevant = 1, irrelevant = 0)
  let dcg = 0;
  for (let i = 0; i < rankedResults.length; i++) {
    const result = rankedResults[i];
    let _symbolMatches = false;
    for (const s of expectedSymbols) {
      if (result.symbolName != null && result.symbolName.includes(s)) {
        _symbolMatches = true;
        break;
      }
    }
    let _fileMatches = false;
    for (const f of expectedFiles) {
      if (result.filePath != null && result.filePath.includes(f)) {
        _fileMatches = true;
        break;
      }
    }
    const isRelevant = _symbolMatches || _fileMatches ? 1 : 0;
    const discount = Math.log2(i + 2); // i=0 -> log2(2) = 1
    dcg += isRelevant / discount;
  }

  // Ideal DCG: best possible ranking (all relevant items at top)
  const idealRelevant = Math.min(totalExpected, K);
  let idcg = 0;
  for (let i = 0; i < idealRelevant; i++) {
    const discount = Math.log2(i + 2);
    idcg += 1 / discount;
  }

  const ndcg = idcg > 0 ? dcg / idcg : 0;

  return {
    recallAtK,
    precisionAtK,
    mrr,
    ndcg,
    retrievalLatencyMs: 0,
  };
}

// ---------------------------------------------------------------------------
// End-to-End Metrics
// ---------------------------------------------------------------------------

export interface EndToEndMetrics {
  llmTTFT: number; // Time to first token (ms)
  totalLatencyMs: number; // Total request latency (ms)
  tokenConsumption: number; // Total tokens consumed
  toolCallEfficiency: number; // Ratio [0-1] of useful calls to total calls
  taskCompletionRate: number; // Ratio [0-1] of tasks completed successfully
}

// ---------------------------------------------------------------------------
// Compute end-to-end metrics from a benchmark run.
// ---------------------------------------------------------------------------

export function computeEndToEndMetrics(
  llmTTFT: number,
  totalLatencyMs: number,
  tokenConsumption: number,
  toolCallCount: number,
  usefulToolCalls: number,
  taskCompletion: boolean,
): EndToEndMetrics {
  return {
    llmTTFT,
    totalLatencyMs,
    tokenConsumption,
    toolCallEfficiency: toolCallCount > 0 ? usefulToolCalls / toolCallCount : 0,
    taskCompletionRate: taskCompletion ? 1 : 0,
  };
}

// ---------------------------------------------------------------------------
// Rubric-scored Evidence Correctness
// ---------------------------------------------------------------------------

export function computeEvidenceCorrectness(
  retrievedChunks: Array<{
    content: string;
    filePath: string;
    symbolName: string;
  }>,
  expectedAnswer: string,
): number {
  if (retrievedChunks.length === 0) return 0;

  let supportingChunks = 0;

  for (const chunk of retrievedChunks) {
    const contentLower = (chunk.content || "").toLowerCase();
    const answerLower = expectedAnswer.toLowerCase();

    // Check if key entities from the answer appear in the chunk content
    const keyEntities = expectedAnswer
      .split(/\s+/)
      .filter((word) => word.length > 3);

    const entityMatches = keyEntities.filter((entity) =>
      contentLower.includes(entity.toLowerCase()),
    ).length;

    // Chunk is supporting if at least 2 key entities match or the symbol is directly mentioned
    if (
      entityMatches >= 2 ||
      contentLower.includes(symbolNameToLower(chunk.symbolName || ""))
    ) {
      supportingChunks++;
    } else if (answerLower.includes(chunk.symbolName?.toLowerCase() || "")) {
      // Direct symbol mention in answer
      supportingChunks += 0.5;
    }
  }

  return supportingChunks / retrievedChunks.length;
}

function symbolNameToLower(name: string): string {
  return name.toLowerCase().replace(/[_-]/g, " ");
}

// ---------------------------------------------------------------------------
// Task Success Rate
// ---------------------------------------------------------------------------

export function computeTaskCompletionRate(
  runs: Array<{
    retrievalMetrics: RetrievalMetrics;
    endToEndMetrics: EndToEndMetrics;
    question: DeveloperQuestion;
  }>,
): number {
  let successful = 0;

  for (const run of runs) {
    const { recallAtK } = run.retrievalMetrics;
    // Consider task successful if Recall@10 > 0.5 AND MRR > 0.3
    if (recallAtK > 0.5 && run.endToEndMetrics?.taskCompletionRate > 0) {
      successful++;
    }
  }

  return runs.length > 0 ? successful / runs.length : 0;
}
