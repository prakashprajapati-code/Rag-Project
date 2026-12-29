/**
 * Ai-RAG MCP Server - Model Context Protocol
 *
 * Exposes RAG tools to IDEs and agents (like OpenCode) over Streamable HTTP
 * at /mcp. Mounted by src/api/server.ts on the main API server.
 *
 * Tools:
 *   - list_projects
 *   - index_project
 *   - search_code
 *   - get_file
 *   - get_symbol
 *   - find_callers
 *   - find_callees
 *   - find_dependencies
 *   - find_dependents
 *   - trace_api_route
 *   - find_related_tests
 *   - analyze_change_impact
 */

import express from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  loadProjectsConfig,
  getProjects,
  createAdHocProject,
} from "../config/projects";
import { ProjectResolver } from "../services/project-resolver.service";
import { FileReaderService } from "../services/file-reader.service";

export interface McpDependencies {
  ensureEnginesInitialized: () => Promise<void>;
  getRetrievalEngine: () => any;
  runIndexingPipeline: (project: any) => Promise<void>;
  getGraphTraversal?: () => any;
}

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function toolError(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

export function createMcpServer(deps: McpDependencies): McpServer {
  const server = new McpServer({ name: "ai-rag", version: "0.1.0" });

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description: "List all projects registered in projects.config.json",
      inputSchema: {},
    },
    async () => {
      const { config } = loadProjectsConfig();
      const projects = getProjects(config).map((p) => ({
        repoId: p.repoId,
        rootPath: p.rootPath,
        branch: p.branch,
      }));
      return jsonResult({
        success: true,
        data: { projects, total: projects.length },
      });
    },
  );

  server.registerTool(
    "index_project",
    {
      title: "Index project",
      description: "Run the indexing pipeline for a project",
      inputSchema: {
        repoId: z.string().optional().describe("Registered repoId to index"),
        path: z
          .string()
          .optional()
          .describe("Explicit filesystem path to index"),
      },
    },
    async ({ repoId, path: explicitPath }) => {
      try {
        const project = explicitPath
          ? createAdHocProject({ rootPath: explicitPath, repoId })
          : new ProjectResolver().resolve(repoId);

        void deps.runIndexingPipeline(project).catch((error) => {
          console.error(
            `Indexing pipeline failed for ${project.repoId}:`,
            error,
          );
        });

        return jsonResult({
          success: true,
          data: { repoId: project.repoId, status: "indexing_started" },
        });
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  );

  server.registerTool(
    "search_code",
    {
      title: "Search code",
      description: "Search indexed code using hybrid retrieval",
      inputSchema: {
        query: z.string().describe("Search query"),
        repoId: z.string().optional().describe("Registered repoId to search"),
        topK: z.number().int().positive().optional().describe("Max results"),
      },
    },
    async ({ query, repoId, topK }) => {
      if (!query) {
        return toolError("Missing 'query' in request");
      }
      try {
        const project = new ProjectResolver().resolve(repoId);
        await deps.ensureEnginesInitialized();
        const results =
          (await deps
            .getRetrievalEngine()
            ?.hybridSearch(query, project.repoId, topK ?? 10)) || [];
        return jsonResult({
          success: true,
          data: {
            query,
            results,
            total: results.length,
            configuration: "hybrid",
          },
        });
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  );

  server.registerTool(
    "get_file",
    {
      title: "Get file",
      description: "Read a file from an indexed project with line ranges",
      inputSchema: {
        repoId: z
          .string()
          .optional()
          .describe(
            "Registered repoId (defaults to the configured project when unambiguous)",
          ),
        filePath: z.string().describe("Path relative to project root"),
        lineStart: z.number().int().positive().optional(),
        lineEnd: z.number().int().positive().optional(),
      },
    },
    async ({ repoId, filePath, lineStart, lineEnd }) => {
      if (!filePath) {
        return toolError("Missing 'filePath' in request");
      }
      try {
        const data = new FileReaderService().read({
          repoId,
          filePath,
          lineStart,
          lineEnd,
        });
        return jsonResult({ success: true, data });
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase-2 Graph tools (require M4 graph data)
  // -------------------------------------------------------------------------

  const getGraphTraversal = () => deps.getGraphTraversal?.();

  const requireGraphTarget = async (
    target: string | undefined,
    repoId?: string,
  ) => {
    if (!target) throw new Error("Missing target identifier");
    const project = new ProjectResolver().resolve(repoId);
    const traversal = getGraphTraversal();
    if (!traversal) throw new Error("Graph traversal engine not initialized");
    const ids = await traversal.resolveNodeIds(
      project.repoId,
      project.branch,
      target,
    );
    if (ids.length === 0) {
      throw new Error(`No graph node found for: ${target}`);
    }
    return { traversal, project, targetIds: ids };
  };

  server.registerTool(
    "get_symbol",
    {
      title: "Get symbol",
      description:
        "Find graph nodes by symbol, file path, or node id and return their details",
      inputSchema: {
        symbolName: z.string().describe("Symbol name, file path, or node id"),
        repoId: z.string().optional().describe("Registered repoId to search"),
      },
    },
    async ({ symbolName, repoId }) => {
      try {
        if (!symbolName) return toolError("Missing 'symbolName'");
        const project = new ProjectResolver().resolve(repoId);
        const traversal = getGraphTraversal();
        if (!traversal)
          return toolError("Graph traversal engine not initialized");
        const { ids, nodes } = await traversal.findSymbol(
          symbolName,
          project.repoId,
          project.branch,
        );
        if (ids.length === 0) {
          return toolError(`No graph node found for: ${symbolName}`);
        }
        return jsonResult({
          success: true,
          data: { symbolName, ids, nodes },
        });
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  );

  const registerSymbolTraversalTool = (
    name: string,
    description: string,
    methodName:
      "findCallers" | "findCallees" | "findDependencies" | "findDependents",
  ) => {
    server.registerTool(
      name,
      {
        title: name.replace(/_/g, " "),
        description,
        inputSchema: {
          target: z.string().describe("Symbol name, file path, or node id"),
          repoId: z.string().optional().describe("Registered repoId"),
          maxHops: z.number().int().positive().optional().describe("Max hops"),
        },
      },
      async ({ target, repoId, maxHops }) => {
        try {
          const { traversal, project, targetIds } = await requireGraphTarget(
            target,
            repoId,
          );
          const result =
            methodName === "findCallers"
              ? await traversal.findCallers(
                  targetIds[0],
                  project.repoId,
                  project.branch,
                  maxHops ?? 3,
                )
              : methodName === "findCallees"
                ? await traversal.findCallees(
                    targetIds[0],
                    project.repoId,
                    project.branch,
                    maxHops ?? 3,
                  )
                : methodName === "findDependencies"
                  ? await traversal.findDependencies(
                      targetIds[0],
                      project.repoId,
                      project.branch,
                      maxHops ?? 3,
                    )
                  : await traversal.findDependents(
                      targetIds[0],
                      project.repoId,
                      project.branch,
                      maxHops ?? 3,
                    );
          return jsonResult({
            success: true,
            data: {
              tool: name,
              target,
              maxHops: maxHops ?? 3,
              result,
            },
          });
        } catch (error) {
          return toolError((error as Error).message);
        }
      },
    );
  };

  registerSymbolTraversalTool(
    "find_callers",
    "Find callers of a symbol/node using reverse traversal",
    "findCallers",
  );
  registerSymbolTraversalTool(
    "find_callees",
    "Find callees of a symbol/node using forward traversal",
    "findCallees",
  );
  registerSymbolTraversalTool(
    "find_dependencies",
    "Find dependencies (n-hop, imports/calls) of a symbol/node",
    "findDependencies",
  );
  registerSymbolTraversalTool(
    "find_dependents",
    "Find dependents (reverse n-hop traversal)",
    "findDependents",
  );

  server.registerTool(
    "trace_api_route",
    {
      title: "Trace API route",
      description:
        "Trace an Express/FastAPI-style route through handlers and DB access",
      inputSchema: {
        route: z.string().describe("Route path, e.g. /api/users/:id"),
        repoId: z.string().optional().describe("Registered repoId"),
        maxHops: z.number().int().positive().optional().describe("Max hops"),
      },
    },
    async ({ route, repoId, maxHops }) => {
      try {
        if (!route) return toolError("Missing 'route'");
        const project = new ProjectResolver().resolve(repoId);
        const traversal = getGraphTraversal();
        if (!traversal)
          return toolError("Graph traversal engine not initialized");
        const result = await traversal.traceApiRoute(
          route,
          project.repoId,
          project.branch,
          maxHops ?? 5,
        );
        return jsonResult({ success: true, data: { route, result } });
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  );

  server.registerTool(
    "find_related_tests",
    {
      title: "Find related tests",
      description: "Find tests related to a symbol or file",
      inputSchema: {
        target: z.string().describe("Symbol name or file path"),
        repoId: z.string().optional().describe("Registered repoId"),
      },
    },
    async ({ target, repoId }) => {
      try {
        if (!target) return toolError("Missing 'target'");
        const project = new ProjectResolver().resolve(repoId);
        const traversal = getGraphTraversal();
        if (!traversal)
          return toolError("Graph traversal engine not initialized");
        const { ids } = await traversal.resolveNodeIds(
          project.repoId,
          project.branch,
          target,
        );
        if (ids.length === 0) {
          return toolError(`No graph node found for: ${target}`);
        }
        const result = await traversal.findRelatedTests(
          target,
          project.repoId,
          project.branch,
        );
        return jsonResult({ success: true, data: { target, result } });
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  );

  server.registerTool(
    "analyze_change_impact",
    {
      title: "Analyze change impact",
      description: "Find nodes/edges affected by a file or symbol change",
      inputSchema: {
        target: z.string().describe("File path, symbol, or node id"),
        repoId: z.string().optional().describe("Registered repoId"),
      },
    },
    async ({ target, repoId }) => {
      try {
        if (!target) return toolError("Missing 'target'");
        const project = new ProjectResolver().resolve(repoId);
        const traversal = getGraphTraversal();
        if (!traversal)
          return toolError("Graph traversal engine not initialized");
        const result = await traversal.analyzeChangeImpact(
          target,
          project.repoId,
          project.branch,
        );
        return jsonResult({ success: true, data: { target, result } });
      } catch (error) {
        return toolError((error as Error).message);
      }
    },
  );

  return server;
}

/**
 * Express handler for the MCP Streamable HTTP endpoint (POST /mcp).
 * Stateless: a fresh MCP server + transport is created per request.
 * GET/DELETE return 405 so MCP clients know no standalone SSE stream exists.
 */
export function createMcpHandler(
  deps: McpDependencies,
): express.RequestHandler {
  return async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed. Use POST for MCP Streamable HTTP.",
        },
        id: null,
      });
      return;
    }

    const mcpServer = createMcpServer(deps);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP request error:", error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  };
}
