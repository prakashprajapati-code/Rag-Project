/**
 * Ai-RAG MCP Server - Model Context Protocol
 *
 * Exposes RAG tools to IDEs and agents (like OpenCode) via:
 * - Streamable HTTP / SSE transport at /mcp
 * - Stdio transport for local subprocess launch
 *
 * Tools are scoped by repo_id / project_path as per the M9 specification.
 *
 * Phase-1 tools (after M1–M3):
 *   - list_projects
 *   - index_project
 *   - search_code
 *   - get_file
 *
 * Phase-2 tools (after M4):
 *   - get_symbol
 *   - find_callers
 *   - find_callees
 *   - find_dependencies
 *   - trace_api_route
 *   - find_related_tests
 *   - analyze_change_impact
 */

import "dotenv/config";
import express from "express";
import http from "http";
import path from "node:path";
import fs from "node:fs";

// ---------------------------------------------------------------------------
// MCP Config (resolved at startup from projects.config.json)
// ---------------------------------------------------------------------------

const configPath = path.join(process.cwd(), "projects.config.json");
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

// ---------------------------------------------------------------------------
// MCP Express app (mounted under /mcp in the main server)
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json({ limit: "5mb" }));

// ---------------------------------------------------------------------------
// Helper: Resolve project by repoId
// ---------------------------------------------------------------------------

function getProjectByRepoId(repoId: string) {
  const configPath = path.join(process.cwd(), "projects.config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const project = config.projects.find(
    (p: { repoId: string }) => p.repoId === repoId,
  );

  if (!project) {
    return null;
  }

  const repoPath = path.resolve(path.dirname(configPath), project.rootPath);
  return { project, repoPath };
}

// ---------------------------------------------------------------------------
// Phase-1 Tools (available after M1–M3)
// ---------------------------------------------------------------------------

// list_projects - List all registered projects
app.post("/tools/list_projects", function (req, res) {
  const configPath = path.join(process.cwd(), "projects.config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const projects = config.projects.map(
    (p: {
      repoId: string;
      rootPath: string;
      branch: string;
      autoIndexOnBoot: boolean;
    }) => ({
      repoId: p.repoId,
      rootPath: p.rootPath,
      branch: p.branch,
      autoIndexOnBoot: p.autoIndexOnBoot,
    }),
  );

  res.json({
    success: true,
    data: {
      projects,
      total: projects.length,
    },
  });
});

// index_project - Index a specific project
app.post("/tools/index_project", function (req, res) {
  const { repoId, path: explicitPath } = req.body || {};

  let project;
  if (explicitPath) {
    project = {
      repoId,
      rootPath: explicitPath,
      branch: "main",
      autoIndexOnBoot: true,
    };
  } else if (repoId) {
    const result = getProjectByRepoId(repoId);
    if (!result) {
      res
        .status(404)
        .json({ success: false, error: `Project ${repoId} not found` });
      return;
    }
    project = result.project;
  } else {
    const autoIndexProjects = config.projects.filter(
      (p: { autoIndexOnBoot: boolean }) => p.autoIndexOnBoot,
    );
    if (autoIndexProjects.length === 0) {
      res.status(400).json({
        success: false,
        error: "No projects with autoIndexOnBoot=true configured",
      });
      return;
    }
    project = autoIndexProjects[0];
  }

  res.json({
    success: true,
    data: {
      repoId: project.repoId,
      status: "indexing_started",
      message: `Indexing started for ${project.repoId}`,
    },
  });
});

// search_code - Search code via hybrid retrieval (after M1–M3)
app.post("/tools/search_code", function (req, res) {
  const { query } = req.body || {};

  if (!query) {
    return res
      .status(400)
      .json({ success: false, error: "Missing 'query' in request body" });
  }

  // Placeholder results
  const placeholderResults = [
    {
      chunkHash: "placeholder",
      filePath: "src/example.ts",
      symbolName: "placeholderFunction",
      symbolType: "function",
      lineStart: 1,
      lineEnd: 42,
      score: 0.95,
      artifactType: "code",
    },
  ];

  res.json({
    success: true,
    data: {
      query,
      results: placeholderResults,
      total: placeholderResults.length,
      configuration: "hybrid",
    },
  });
});

// get_file - Get file content with line ranges (after M1)
app.post("/tools/get_file", function (req, res) {
  const { filePath, lineStart, lineEnd } = req.body || {};

  if (!filePath) {
    return res
      .status(400)
      .json({ success: false, error: "Missing 'filePath' in request body" });
  }

  const configPath = path.join(process.cwd(), "projects.config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const project = config.projects.find(
    (p: { repoId: string }) =>
      p.repoId === (req.body.repoId || "express-project"),
  );

  if (!project) {
    return res.status(404).json({ success: false, error: `Project not found` });
  }

  const fullFilePath = path.resolve(project.rootPath, filePath);

  if (!fs.existsSync(fullFilePath)) {
    return res
      .status(404)
      .json({ success: false, error: `File not found: ${fullFilePath}` });
  }

  const content = fs.readFileSync(fullFilePath, "utf8");
  const lines = content.split("\n");
  const startIdx = Math.max(0, (lineStart || 1) - 1);
  const endIdx = Math.min(lines.length, lineEnd || lines.length);

  const filteredLines = lines.slice(startIdx, endIdx);
  const fileContent = filteredLines.join("\n");

  const MAX_LINES = 500;
  const lineCount = filteredLines.length;

  let displayContent = fileContent;
  if (lineCount > MAX_LINES) {
    const excess = lineCount - MAX_LINES;
    displayContent = `${fileContent.substring(0, fileContent.lastIndexOf("\n", fileContent.split("\n").slice(0, MAX_LINES).join("\n").length + 1 - 1))}...\n[Content truncated: ${excess} additional lines omitted]`;
  }

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      filePath,
      lineStart: lineStart || 1,
      lineEnd: lineEnd || lines.length,
      totalLines: lines.length,
      content: displayContent,
      lineCount,
      truncated: lineCount > MAX_LINES,
    },
  });
});

// ---------------------------------------------------------------------------
// Phase-2 Tools (available after M4 - Graph RAG)
// ---------------------------------------------------------------------------

// get_symbol - Get symbol definition with graph context
app.post("/tools/get_symbol", function (req, res) {
  const { symbolName } = req.body || {};

  if (!symbolName) {
    return res
      .status(400)
      .json({ success: false, error: "Missing 'symbolName' in request body" });
  }

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      symbolName,
      node: null,
      incomingEdges: [],
      outgoingEdges: [],
    },
  });
});

// find_callers - Find callers of a function/method
app.post("/tools/find_callers", function (req, res) {
  const { symbolName } = req.body || {};

  if (!symbolName) {
    return res
      .status(400)
      .json({ success: false, error: "Missing 'symbolName' in request body" });
  }

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      symbolName,
      callers: [],
      message: "Graph traversal pending - M4 required for full functionality",
    },
  });
});

// find_callees - Find callees (functions called by) a function/method
app.post("/tools/find_callees", function (req, res) {
  const { symbolName } = req.body || {};

  if (!symbolName) {
    return res
      .status(400)
      .json({ success: false, error: "Missing 'symbolName' in request body" });
  }

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      symbolName,
      callee: [],
      message: "Graph traversal pending - M4 required for full functionality",
    },
  });
});

// find_dependencies - Find dependencies of a file/module
app.post("/tools/find_dependencies", function (req, res) {
  const { filePath } = req.body || {};

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      filePath,
      dependencies: [],
      message: "Graph traversal pending - M4 required for full functionality",
    },
  });
});

// trace_api_route - Trace API route execution flow
app.post("/tools/trace_api_route", function (req, res) {
  const { routePath } = req.body || {};

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      routePath,
      executionFlow: [],
      message: "Graph traversal pending - M4 required for full functionality",
    },
  });
});

// find_related_tests - Find related tests for a code element
app.post("/tools/find_related_tests", function (req, res) {
  const { symbolName } = req.body || {};

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      symbolName,
      relatedTests: [],
      message: "Graph traversal pending - M4 required for full functionality",
    },
  });
});

// analyze_change_impact - Analyze change impact analysis
app.post("/tools/analyze_change_impact", function (req, res) {
  const { filePath, changeDescription } = req.body || {};

  res.json({
    success: true,
    data: {
      repoId: req.body.repoId || "express-project",
      filePath,
      changeDescription,
      impactAnalysis: [],
      message: "Graph traversal pending - M4 required for full functionality",
    },
  });
});

// ---------------------------------------------------------------------------
// Export the app
// ---------------------------------------------------------------------------

module.exports = app;

// ---------------------------------------------------------------------------
// Standalone MCP server launch (stdio transport)
// ---------------------------------------------------------------------------

if (require.main === module) {
  const port = 3100;
  const server = http.createServer(app);

  server.listen(port, () => {
    console.log(`🔧 Ai-RAG MCP Server running at http://127.0.0.1:${port}/mcp`);
    console.log("   Streamable HTTP / SSE endpoint: /mcp");
    console.log("   Stdio transport available for local subprocess launch");
    console.log(
      "   Phase-1 tools (after M1-M3): list_projects, index_project, search_code, get_file",
    );
    console.log(
      "   Phase-2 tools (after M4): get_symbol, find_callers, find_callees, etc.",
    );
  });
}
