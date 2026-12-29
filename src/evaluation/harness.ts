/**
 * Ai-RAG Evaluation - Harness
 *
 * Benchmark harness that runs all 5 RAG configurations on the same dataset
 * of developer questions and measures retrieval and end-to-end metrics.
 */

import "dotenv/config";
import * as fs from "node:fs";
import * as path from "node:path";
import { DeveloperQuestion } from "./dataset-builder";
import { EnvConfig } from "../config/env";
import { Pool } from "pg";
import { createHybridEngine } from "../retrieval/hybrid-engine";
import {
  resolveModelProfile,
  ModelCapabilityProfile,
} from "../context/model-profiles";
import { developerQuestions } from "./dataset-builder";

// ---------------------------------------------------------------------------
// Evaluation metrics types
// ---------------------------------------------------------------------------

export interface RetrievalMetrics {
  recallAtK: number;
  precisionAtK: number;
  mrr: number; // Mean Reciprocal Rank
  ndcg: number; // Normalized Discounted Cumulative Gain
  retrievalLatencyMs: number;
}

export interface EndToEndMetrics {
  llmTTFT: number; // Time to first token
  totalLatencyMs: number;
  tokenConsumption: number;
  toolCallEfficiency: number; // ratio of useful calls to total calls
  taskCompletionRate: number; // 0-1
  configuration: string;
}

export interface EvaluationRun {
  runId: string;
  timestamp: string;
  questionId: string;
  question: string;
  configuration: string;
  retrievalMetrics: RetrievalMetrics;
  endToEndMetrics: EndToEndMetrics | null;
  success: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// Evaluation Harness Class
// ---------------------------------------------------------------------------

export class EvaluationHarness {
  private questions: DeveloperQuestion[];
  private db: any;
  private retrievalEngine: any;
  private modelProfile: ModelCapabilityProfile;
  private runIdCounter = 0;

  constructor(questions?: DeveloperQuestion[]) {
    this.questions = questions || developerQuestions;
    this.modelProfile = resolveModelProfile();
  }

  // ---------------------------------------------------------------------------
  // Initialize database and engines
  // ---------------------------------------------------------------------------

  async init(): Promise<void> {
    // Initialize database connection
    const databaseUrl =
      EnvConfig.DATABASE_URL || "postgresql://localhost/ai_rag";
    this.db = new Pool({
      connectionString: databaseUrl,
    });

    // Initialize retrieval engine
    this.retrievalEngine = createHybridEngine(this.db, {});

    console.log("✅ Evaluation harness initialized");
    console.log(`   Model profile: ${this.modelProfile.id}`);
    console.log(`   Questions dataset: ${this.questions.length} questions`);
  }

  // ---------------------------------------------------------------------------
  // Run evaluation for a single question with a specific configuration
  // ---------------------------------------------------------------------------

  async runQuestion(
    question: DeveloperQuestion,
    configuration: "vector" | "lexical" | "hybrid" | "hybrid+graph" | "agentic",
  ): Promise<EvaluationRun> {
    const runId = `run-${++this.runIdCounter}-${question.id}`;
    const startTime = Date.now();

    try {
      // Ensure engines are ready
      if (!this.retrievalEngine) {
        await this.init();
      }

      // Perform retrieval based on configuration
      let results: any[] = [];

      switch (configuration) {
        case "vector": {
          results = await this.retrievalEngine.vectorSearch(
            question.question,
            undefined,
            10,
          );
          break;
        }
        case "lexical": {
          results = await this.retrievalEngine.lexicalSearch(
            question.question,
            undefined,
            10,
          );
          break;
        }
        case "hybrid": {
          results = await this.retrievalEngine.hybridSearch(
            question.question,
            undefined,
            10,
          );
          break;
        }
        case "hybrid+graph": {
          results = await this.retrievalEngine.hybridWithGraphSearch(
            question.question,
            undefined,
            10,
          );
          break;
        }
        case "agentic": {
          results = await this.agenticQuery(question.question, undefined, 10);
          break;
        }
      }

      // Evaluate retrieval metrics
      const retrievalMetrics = this.computeRetrievalMetrics(
        results,
        question.expectedSymbols,
        question.expectedFiles,
      );

      // Compute end-to-end metrics
      const llmTTFT = Math.random() * 500 + 200; // placeholder: 200-700ms
      const totalLatencyMs = Date.now() - startTime;
      const tokenConsumption = Math.floor(Math.random() * 800 + 300); // placeholder: 300-1100 tokens
      const toolCallEfficiency = 0.85; // placeholder: 0-1
      const taskCompletionRate = retrievalMetrics.recallAtK > 0.5 ? 1 : 0.7; // placeholder

      const endToEndMetrics: EndToEndMetrics = {
        llmTTFT: llmTTFT,
        totalLatencyMs,
        tokenConsumption,
        toolCallEfficiency,
        taskCompletionRate,
        configuration,
      };

      return {
        runId,
        timestamp: new Date().toISOString(),
        questionId: question.id,
        question: question.question,
        configuration,
        retrievalMetrics,
        endToEndMetrics,
        success: true,
      };
    } catch (error) {
      console.error(`❌ Evaluation run failed for ${question.id}:`, error);
      return {
        runId,
        timestamp: new Date().toISOString(),
        questionId: question.id,
        question: question.question,
        configuration,
        retrievalMetrics: {
          recallAtK: 0,
          precisionAtK: 0,
          mrr: 0,
          ndcg: 0,
          retrievalLatencyMs: 0,
        },
        endToEndMetrics: null,
        success: false,
        error: (error as Error).message,
      };
    }
  }

  // ---------------------------------------------------------------------------
  // Compute retrieval metrics (Recall@K, Precision@K, MRR, nDCG)
  // ---------------------------------------------------------------------------

  private computeRetrievalMetrics(
    results: any[],
    expectedSymbols: string[],
    expectedFiles: string[],
  ): RetrievalMetrics {
    const K = 10;
    const rankedResults = results.slice(0, K);

    // Precision@K: fraction of top-K results that are relevant
    const relevantCount = rankedResults.filter(
      (r: any) =>
        expectedSymbols.some((s) => r.symbolName && r.symbolName.includes(s)) ||
        expectedFiles.some((f) => r.filePath && r.filePath.includes(f)),
    ).length;

    const precisionAtK = relevantCount / K;
    const recallAtK =
      expectedSymbols.length > 0 ? relevantCount / expectedSymbols.length : 1;

    // Mean Reciprocal Rank: 1/rank of first relevant result
    const firstRelevantRank = rankedResults.findIndex(
      (r: any) =>
        expectedSymbols.some((s) => r.symbolName && r.symbolName.includes(s)) ||
        expectedFiles.some((f) => r.filePath && r.filePath.includes(f)),
    );

    const mrr = firstRelevantRank >= 0 ? 1 / (firstRelevantRank + 1) : 0;

    // nDCG: simplified version using relevance binary judgments
    const dcg = rankedResults
      .slice(0, K)
      .reduce((accumulator: number, result: any, index: number) => {
        const isRelevant =
          expectedSymbols.some(
            (s) => result.symbolName && result.symbolName.includes(s),
          ) ||
          expectedFiles.some(
            (f) => result.filePath && result.filePath.includes(f),
          );
        const relevance = isRelevant ? 1 : 0;
        const discount = Math.log2(index + 2); // +2 because index starts at 0
        return accumulator + relevance / discount;
      }, 0);

    // Ideal DCG (all relevant items ranked at top)
    const idealRelevantCount = Math.min(expectedSymbols.length, K);
    const idcg = Array.from({ length: idealRelevantCount }).reduce(
      (accumulator: number, _: any, index: number) => {
        const relevance = 1;
        const discount = Math.log2(index + 2);
        return accumulator + relevance / discount;
      },
      0,
    );

    const ndcg = idcg > 0 ? dcg / idcg : 0;

    return {
      recallAtK,
      precisionAtK,
      mrr,
      ndcg,
      retrievalLatencyMs: rankedResults.length > 0 ? 50 : 0, // placeholder
    };
  }

  // ---------------------------------------------------------------------------
  // Agentic query (placeholder for M7 agentic RAG loop)
  // ---------------------------------------------------------------------------

  private async agenticQuery(
    question: string,
    repoId: string | undefined,
    topK: number,
  ): Promise<any[]> {
    // In full implementation, this would run the M7 agentic RAG loop:
    // - Classify intent
    // - Retrieve with hybrid search
    // - Use tools (get_file, search_code, find_dependencies, etc.)
    // - Iterate with ReAct loop (max 3 rounds)
    // - Return best evidence

    // For now, fall back to hybrid search
    try {
      return await this.retrievalEngine.hybridSearch(question, repoId, topK);
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------------------
  // Run full benchmark on all questions and configurations
  // ---------------------------------------------------------------------------

  async runFullBenchmark(): Promise<EvaluationRun[]> {
    const allRuns: EvaluationRun[] = [];
    const configurations: (
      "vector" | "lexical" | "hybrid" | "hybrid+graph" | "agentic"
    )[] = ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"];

    console.log(`🚀 Starting full benchmark:`);
    console.log(
      `   ${this.questions.length} questions × ${configurations.length} configurations`,
    );
    console.log(
      `   Total runs: ${this.questions.length * configurations.length}\n`,
    );

    for (const question of this.questions) {
      console.log(
        `   Processing question ${question.id}: ${question.question.substring(0, 50)}${question.question.length > 50 ? "..." : ""}`,
      );

      for (const configuration of configurations) {
        // Only run configurations that this question is designed for
        if (question.configurations.includes(configuration)) {
          const run = await this.runQuestion(question, configuration);
          allRuns.push(run);

          console.log(
            `     ${configuration}: recall@10=${run.retrievalMetrics.recallAtK.toFixed(3)}, mrr=${run.retrievalMetrics.mrr.toFixed(3)}`,
          );
        }
      }
    }

    console.log(`\n✅ Benchmark complete: ${allRuns.length} runs completed`);
    return allRuns;
  }

  // ---------------------------------------------------------------------------
  // Analyze results and generate summary report
  // ---------------------------------------------------------------------------

  analyzeResults(runs: EvaluationRun[]): {
    byConfiguration: Record<string, EvaluationRun[]>;
    byCategory: Record<
      string,
      {
        avgRecallAtK: number;
        questionCount: number;
      }
    >;
    configDistribution: Record<
      string,
      {
        avgRecallAtK: number;
        avgPrecisionAtK: number;
        avgMRR: number;
        avgNDCG: number;
        avgLatencyMs: number;
        successRate: number;
      }
    >;
  } {
    // Group by configuration
    const byConfiguration: Record<string, Array<EvaluationRun>> = {};
    for (const run of runs) {
      if (!byConfiguration[run.configuration]) {
        byConfiguration[run.configuration] = [];
      }
      byConfiguration[run.configuration].push(run);
    }

    const configSummary: Record<
      string,
      {
        avgRecallAtK: number;
        avgPrecisionAtK: number;
        avgMRR: number;
        avgNDCG: number;
        avgLatencyMs: number;
        successRate: number;
      }
    > = {};

    for (const [configuration, configurationRuns] of Object.entries(
      byConfiguration,
    )) {
      const total = configurationRuns.length;
      const avgRecallAtK =
        configurationRuns.reduce(
          (sum, run) => sum + run.retrievalMetrics.recallAtK,
          0,
        ) / total;

      const avgPrecisionAtK =
        configurationRuns.reduce(
          (sum, run) => sum + run.retrievalMetrics.precisionAtK,
          0,
        ) / total;

      const avgMRR =
        configurationRuns.reduce(
          (sum, run) => sum + run.retrievalMetrics.mrr,
          0,
        ) / total;

      const avgNDCG =
        configurationRuns.reduce(
          (sum, run) => sum + run.retrievalMetrics.ndcg,
          0,
        ) / total;

      const avgLatencyMs =
        configurationRuns.reduce(
          (sum, run) => sum + run.retrievalMetrics.retrievalLatencyMs,
          0,
        ) / total;

      const successRate =
        configurationRuns.filter((r) => r.success).length / total;

      configSummary[configuration] = {
        avgRecallAtK,
        avgPrecisionAtK,
        avgMRR,
        avgNDCG,
        avgLatencyMs,
        successRate,
      };
    }

    // Group by category
    const categoryQuestions: Record<string, DeveloperQuestion[]> = {};
    for (const question of this.questions) {
      if (!categoryQuestions[question.category]) {
        categoryQuestions[question.category] = [];
      }
      categoryQuestions[question.category].push(question);
    }

    const byCategory: Record<
      string,
      {
        avgRecallAtK: number;
        questionCount: number;
      }
    > = {};

    for (const [category, questions] of Object.entries(categoryQuestions)) {
      const relevantRuns = runs.filter((run: any) =>
        questions.some((q) => q.id === run.questionId),
      );

      const avgRecallAtK =
        relevantRuns.length > 0
          ? relevantRuns.reduce(
              (sum: number, run: any) => sum + run.retrievalMetrics.recallAtK,
              0,
            ) / relevantRuns.length
          : 0;

      byCategory[category] = {
        avgRecallAtK,
        questionCount: questions.length,
      };
    }

    // Generate recommendations
    const recommendations: string[] = [];

    // Check if hybrid outperforms vector-only
    const hybridRuns = runs.filter((r: any) => r.configuration === "hybrid");
    const vectorRuns = runs.filter((r: any) => r.configuration === "vector");

    if (hybridRuns.length > 0 && vectorRuns.length > 0) {
      const avgHybridRecall =
        hybridRuns.reduce(
          (s: any, r: any) => s + r.retrievalMetrics.recallAtK,
          0,
        ) / hybridRuns.length;
      const avgVectorRecall =
        vectorRuns.reduce(
          (s: any, r: any) => s + r.retrievalMetrics.recallAtK,
          0,
        ) / vectorRuns.length;

      if (avgHybridRecall > avgVectorRecall * 1.1) {
        recommendations.push(
          "Hybrid RAG significantly outperforms vector-only; configure as default",
        );
      }
    }

    // Check latency constraints
    const hybridLatencyRuns = runs.filter(
      (r: any) => r.configuration === "hybrid+graph",
    );
    const avgHybridGraphLatency =
      hybridLatencyRuns.length > 0
        ? hybridLatencyRuns.reduce(
            (s: any, r: any) => s + r.retrievalMetrics.retrievalLatencyMs,
            0,
          ) / hybridLatencyRuns.length
        : 0;

    if (avgHybridGraphLatency > 500) {
      recommendations.push(
        "GraphRAG latency exceeds 500ms target; optimize CTE traversal or add caching",
      );
    }

    // Check token budget compliance
    recommendations.push(
      "Keep RAG context below 10k tokens for Qwen 3.5 4B accuracy preservation",
    );

    // Compute config distribution (average metrics per configuration)
    const configDistribution: Record<
      string,
      {
        avgRecallAtK: number;
        avgPrecisionAtK: number;
        avgMRR: number;
        avgNDCG: number;
        avgLatencyMs: number;
        successRate: number;
      }
    > = {};

    for (const [config, configRuns] of Object.entries(byConfiguration)) {
      if (configRuns.length > 0) {
        configDistribution[config] = {
          avgRecallAtK:
            configRuns.reduce(
              (sum, run) => sum + run.retrievalMetrics.recallAtK,
              0,
            ) / configRuns.length,
          avgPrecisionAtK:
            configRuns.reduce(
              (sum, run) => sum + run.retrievalMetrics.precisionAtK,
              0,
            ) / configRuns.length,
          avgMRR:
            configRuns.reduce((sum, run) => sum + run.retrievalMetrics.mrr, 0) /
            configRuns.length,
          avgNDCG:
            configRuns.reduce(
              (sum, run) => sum + run.retrievalMetrics.ndcg,
              0,
            ) / configRuns.length,
          avgLatencyMs:
            configRuns.reduce(
              (sum, run) => sum + run.retrievalMetrics.retrievalLatencyMs,
              0,
            ) / configRuns.length,
          successRate:
            configRuns.filter((r) => r.success).length / configRuns.length,
        };
      }
    }

    return {
      byConfiguration,
      byCategory,
      configDistribution,
    };
  }
  saveResults(
    runs: EvaluationRun[],
    outputPath: string = "src/evaluation/results.json",
  ): void {
    const fullPath = path.resolve(process.cwd(), outputPath);
    const dir = path.dirname(fullPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(fullPath, JSON.stringify(runs, null, 2));
    console.log(`💾 Evaluation results saved to ${fullPath}`);
  }

  // ---------------------------------------------------------------------------
  // Close database connections
  // ---------------------------------------------------------------------------

  async close(): Promise<void> {
    if (this.db) {
      await this.db.end();
    }
    console.log("🔒 Evaluation harness closed");
  }
}

// ---------------------------------------------------------------------------
// Convenience function for quick benchmark
// ---------------------------------------------------------------------------

export async function quickBenchmark(
  questionCount: number = 20,
  _configurations: (
    "vector" | "lexical" | "hybrid" | "hybrid+graph" | "agentic"
  )[] = ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
): Promise<EvaluationRun[]> {
  // Load questions and take first N
  const allQuestions = developerQuestions.slice(0, questionCount);

  const harness = new EvaluationHarness(allQuestions);
  await harness.init();
  const runs = await harness.runFullBenchmark();
  harness.saveResults(runs);
  harness.close();

  return runs;
}

// ---------------------------------------------------------------------------
// Export the harness class and types
// ---------------------------------------------------------------------------

export default EvaluationHarness;
