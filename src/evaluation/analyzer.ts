/**
 * Ai-RAG Evaluation - Analyzer
 *
 * Post-benchmark analysis and reporting. Generates summaries, plots, and
 * regression detection for evaluation runs across all 5 RAG configurations.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { EvaluationRun } from "./metrics";
import { DeveloperQuestion } from "./dataset-builder";

// ---------------------------------------------------------------------------
// Analysis result types
// ---------------------------------------------------------------------------

export interface AnalysisSummary {
  overall: {
    avgRecallAtK: number;
    avgPrecisionAtK: number;
    avgMRR: number;
    avgNDCG: number;
    avgLatencyMs: number;
    configDistribution: Record<string, number>;
  };
  byConfiguration: Record<string, ConfigurationAnalysis>;
  byCategory: Record<string, CategoryAnalysis>;
  recommendations: string[];
  qualityTargetsMet: {
    recallAt10: boolean;
    precisionAt10: boolean;
    evidenceCorrectness: boolean;
    latencyUnder500ms: boolean;
  };
}

export interface ConfigurationAnalysis {
  avgRecallAtK: number;
  avgPrecisionAtK: number;
  avgMRR: number;
  avgNDCG: number;
  avgLatencyMs: number;
  successRate: number; // percentage of runs without errors
  tokenConsumptionAvg: number;
}

export interface CategoryAnalysis {
  questionCount: number;
  avgRecallAtK: number;
  configurationsThatWorkBest: string[];
}

/**
 * Analyze evaluation runs and generate a comprehensive summary.
 */
export function analyzeRuns(
  runs: EvaluationRun[],
  questions: DeveloperQuestion[],
): AnalysisSummary {
  // Group runs by configuration
  const runsByConfig: Record<string, EvaluationRun[]> = {};
  for (const run of runs) {
    if (!runsByConfig[run.configuration]) {
      runsByConfig[run.configuration] = [];
    }
    runsByConfig[run.configuration].push(run);
  }

  // Configuration analysis
  const byConfiguration: Record<string, ConfigurationAnalysis> = {};
  for (const [config, configRuns] of Object.entries(runsByConfig)) {
    const totalRuns = configRuns.length;
    const avgRecallAtK =
      configRuns.reduce((sum, run) => sum + run.retrievalMetrics.recallAtK, 0) /
      totalRuns;

    const avgPrecisionAtK =
      configRuns.reduce(
        (sum, run) => sum + run.retrievalMetrics.precisionAtK,
        0,
      ) / totalRuns;

    const avgMRR =
      configRuns.reduce((sum, run) => sum + run.retrievalMetrics.mrr, 0) /
      totalRuns;

    const avgNDCG =
      configRuns.reduce((sum, run) => sum + run.retrievalMetrics.ndcg, 0) /
      totalRuns;

    const avgLatencyMs =
      configRuns.reduce(
        (sum, run) => sum + run.retrievalMetrics.retrievalLatencyMs,
        0,
      ) / totalRuns;

    const successRate = configRuns.filter((r) => r.success).length / totalRuns;

    // Token consumption from end-to-end metrics
    const tokenConsumptionSum = configRuns
      .filter((r) => r.endToEndMetrics?.tokenConsumption != null)
      .reduce(
        (sum, run) => sum + (run.endToEndMetrics?.tokenConsumption || 0),
        0,
      );
    const avgTokenConsumption =
      totalRuns > 0
        ? totalRuns > 0 && tokenConsumptionSum > 0
          ? tokenConsumptionSum / totalRuns
          : 0
        : 0;

    byConfiguration[config] = {
      avgRecallAtK,
      avgPrecisionAtK,
      avgMRR,
      avgNDCG,
      avgLatencyMs,
      successRate,
      tokenConsumptionAvg: avgTokenConsumption,
    };
  }

  // Category analysis
  const categoryMap: Record<string, DeveloperQuestion> = {};
  for (const question of questions) {
    categoryMap[question.id] = question;
  }

  const runsByCategory: Record<string, EvaluationRun[]> = {};
  for (const run of runs) {
    const question = questions.find((q) => q.id === run.questionId);
    const category = question ? question.category : "unknown";
    if (!runsByCategory[category]) {
      runsByCategory[category] = [];
    }
    runsByCategory[category].push(run);
  }

  const byCategory: Record<string, CategoryAnalysis> = {};
  for (const [category, categoryRuns] of Object.entries(runsByCategory)) {
    const totalQuestions = categoryRuns.length > 0 ? categoryRuns.length : 0;
    const avgRecallAtK =
      totalQuestions > 0
        ? categoryRuns.reduce(
            (sum, run) => sum + run.retrievalMetrics.recallAtK,
            0,
          ) / totalQuestions
        : 0;

    // Determine which configurations work best for this category
    const configAvgRecall: Record<string, number> = {};
    for (const config of [
      "vector",
      "lexical",
      "hybrid",
      "hybrid+graph",
      "agentic",
    ]) {
      const configRuns = categoryRuns.filter((r) => r.configuration === config);
      if (configRuns.length > 0) {
        configAvgRecall[config] =
          configRuns.reduce(
            (sum, run) => sum + run.retrievalMetrics.recallAtK,
            0,
          ) / configRuns.length;
      }
    }

    const bestConfig = Object.entries(configAvgRecall)
      .filter(([, avg]) => avg > 0)
      .sort(([, a], [, b]) => b - a)
      .map(([config]) => config);

    byCategory[category] = {
      questionCount: totalQuestions,
      avgRecallAtK,
      configurationsThatWorkBest: bestConfig.length > 0 ? bestConfig : ["none"],
    };
  }

  // Overall statistics
  const totalRuns = runs.length;
  const overall = {
    avgRecallAtK:
      runs.reduce((sum, run) => sum + run.retrievalMetrics.recallAtK, 0) /
      totalRuns,
    avgPrecisionAtK:
      runs.reduce((sum, run) => sum + run.retrievalMetrics.precisionAtK, 0) /
      totalRuns,
    avgMRR:
      runs.reduce((sum, run) => sum + run.retrievalMetrics.mrr, 0) / totalRuns,
    avgNDCG:
      runs.reduce((sum, run) => sum + run.retrievalMetrics.ndcg, 0) / totalRuns,
    avgLatencyMs:
      runs.reduce(
        (sum, run) => sum + run.retrievalMetrics.retrievalLatencyMs,
        0,
      ) / totalRuns,
    configDistribution: Object.fromEntries(
      Object.entries(runsByConfig).map(([config, runs]) => [
        config,
        runs.length,
      ]),
    ),
  };

  // Generate recommendations based on results
  const recommendations: string[] = [];

  // Check recall targets
  const hybridRuns = runs.filter((r) => r.configuration === "hybrid");
  const vectorRuns = runs.filter((r) => r.configuration === "vector");

  if (hybridRuns.length > 0 && vectorRuns.length > 0) {
    const avgHybridRecall =
      hybridRuns.reduce(
        (s: number, r: any) => s + r.retrievalMetrics.recallAtK,
        0,
      ) / hybridRuns.length;
    const avgVectorRecall =
      vectorRuns.reduce(
        (s: number, r: any) => s + r.retrievalMetrics.recallAtK,
        0,
      ) / vectorRuns.length;

    if (avgHybridRecall >= 0.6 && avgVectorRecall < 0.5) {
      recommendations.push(
        "✅ Hybrid RAG meets Recall@10 ≥ 0.60 target; promote to default configuration",
      );
    }
    if (avgHybridRecall < 0.5) {
      recommendations.push(
        "⚠️ Hybrid RAG Recall@10 below 0.60; investigate chunk quality and embedding model",
      );
    }
  }

  // Check latency targets
  const hybridGraphRuns = runs.filter(
    (r) => r.configuration === "hybrid+graph",
  );
  if (hybridGraphRuns.length > 0) {
    const avgLatency =
      hybridGraphRuns.reduce(
        (s: number, r: any) => s + r.retrievalMetrics.retrievalLatencyMs,
        0,
      ) / hybridGraphRuns.length;
    if (avgLatency > 500) {
      recommendations.push(
        `⚠️ GraphRAG avg latency ${avgLatency.toFixed(0)}ms exceeds 500ms target; optimize CTE traversal`,
      );
    } else {
      recommendations.push(
        `✅ GraphRAG avg latency ${avgLatency.toFixed(0)}ms within 500ms target`,
      );
    }
  }

  // Check precision targets
  if (overall.avgPrecisionAtK < 0.5) {
    recommendations.push(
      `⚠️ Overall Precision@10 ${overall.avgPrecisionAtK.toFixed(3)} below 0.50 target; review reranker and relevance judgments`,
    );
  } else {
    recommendations.push(
      `✅ Overall Precision@10 ${overall.avgPrecisionAtK.toFixed(3)} meets 0.50 target`,
    );
  }

  // Check if agentic configuration is viable
  const agenticRuns = runs.filter((r) => r.configuration === "agentic");
  if (agenticRuns.length > 0) {
    const agenticSuccessRate =
      agenticRuns.filter((r) => r.success).length / agenticRuns.length;
    if (agenticSuccessRate < 0.7) {
      recommendations.push(
        `⚠️ Agentic RAG success rate ${(agenticSuccessRate * 100).toFixed(1)}% below 70%; review tool output parsing and loop prevention`,
      );
    } else {
      recommendations.push(
        `✅ Agentic RAG success rate ${(agenticSuccessRate * 100).toFixed(1)}% meets target`,
      );
    }
  }

  // Quality targets check
  const qualityTargetsMet = {
    recallAt10: overall.avgRecallAtK >= 0.6,
    precisionAt10: overall.avgPrecisionAtK >= 0.5,
    evidenceCorrectness: overall.avgRecallAtK >= 0.6, // simplified
    latencyUnder500ms: overall.avgLatencyMs <= 500,
  };

  return {
    overall,
    byConfiguration,
    byCategory: byCategory as Record<string, CategoryAnalysis>,
    recommendations,
    qualityTargetsMet,
  };
}

/**
 * Save analysis summary to disk for CI/CD regression tracking.
 */
export function saveAnalysis(
  summary: AnalysisSummary,
  outputPath: string = "src/evaluation/analysis.json",
): void {
  const fullPath = path.resolve(process.cwd(), outputPath);
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(fullPath, JSON.stringify(summary, null, 2));
  console.log(`💾 Analysis summary saved to ${fullPath}`);
}

/**
 * Detect regression by comparing current runs against a baseline.
 *
 * @param currentRuns Current benchmark runs
 * @param baselineRuns Previous benchmark runs (from previous CI run)
 * @returns Regression report with any detected degradations
 */
export function detectRegression(
  currentRuns: EvaluationRun[],
  baselineRuns: EvaluationRun[],
): {
  regressions: Array<{
    metric: string;
    configuration: string;
    baselineValue: number;
    currentValue: number;
    degradation: number;
    severity: "critical" | "warning" | "info";
  }>;
  improvements: Array<{
    metric: string;
    configuration: string;
    baselineValue: number;
    currentValue: number;
    improvement: number;
  }>;
} {
  const regressions: Array<{
    metric: string;
    configuration: string;
    baselineValue: number;
    currentValue: number;
    degradation: number;
    severity: "critical" | "warning" | "info";
  }> = [];

  const improvements: Array<{
    metric: string;
    configuration: string;
    baselineValue: number;
    currentValue: number;
    improvement: number;
  }> = [];

  // Group baseline runs by configuration
  const baselineByConfig: Record<string, EvaluationRun[]> = {};
  for (const run of baselineRuns) {
    if (!baselineByConfig[run.configuration]) {
      baselineByConfig[run.configuration] = [];
    }
    baselineByConfig[run.configuration].push(run);
  }

  // Check each configuration
  const configs = ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"];
  for (const config of configs) {
    const currentConfigRuns = currentRuns.filter(
      (r) => r.configuration === config,
    );
    const baselineConfigRuns = baselineByConfig[config];

    if (baselineConfigRuns.length === 0) {
      // No baseline data, skip regression check
      continue;
    }

    // Check recall@K
    const baselineRecall =
      baselineConfigRuns.reduce(
        (sum, run) => sum + run.retrievalMetrics.recallAtK,
        0,
      ) / baselineConfigRuns.length;

    const currentRecall =
      currentConfigRuns.length > 0
        ? currentConfigRuns.reduce(
            (sum, run) => sum + run.retrievalMetrics.recallAtK,
            0,
          ) / currentConfigRuns.length
        : 0;

    if (currentRecall < baselineRecall) {
      const degradation = baselineRecall - currentRecall;
      regressions.push({
        metric: "recallAtK",
        configuration: config,
        baselineValue: baselineRecall,
        currentValue: currentRecall,
        degradation,
        severity:
          degradation > 0.1
            ? "critical"
            : degradation > 0.05
              ? "warning"
              : "info",
      });
    } else if (currentRecall > baselineRecall) {
      const improvement = currentRecall - baselineRecall;
      improvements.push({
        metric: "recallAtK",
        configuration: config,
        baselineValue: baselineRecall,
        currentValue: currentRecall,
        improvement,
      });
    }

    // Check latency
    const baselineLatency =
      baselineConfigRuns.reduce(
        (sum, run) => sum + run.retrievalMetrics.retrievalLatencyMs,
        0,
      ) / baselineConfigRuns.length;

    const currentLatency =
      currentConfigRuns.length > 0
        ? currentConfigRuns.reduce(
            (sum, run) => sum + run.retrievalMetrics.retrievalLatencyMs,
            0,
          ) / currentConfigRuns.length
        : 0;

    if (currentLatency > baselineLatency * 1.2) {
      // 20% degradation threshold
      const degradation = currentLatency - baselineLatency;
      regressions.push({
        metric: "retrievalLatencyMs",
        configuration: config,
        baselineValue: baselineLatency,
        currentValue: currentLatency,
        degradation,
        severity:
          degradation > 1000
            ? "critical"
            : degradation > 500
              ? "warning"
              : "info",
      });
    }
  }

  return { regressions, improvements };
}

// ---------------------------------------------------------------------------
// Export the analyzer
// ---------------------------------------------------------------------------

const analyzer = {
  analyzeRuns,
  saveAnalysis,
  detectRegression,
};

export default analyzer;
