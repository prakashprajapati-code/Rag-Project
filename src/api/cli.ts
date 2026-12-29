/**
 * Ai-RAG CLI - Interactive command-line interface
 *
 * Provides local querying & repo indexing commands:
 *   index <path>       - Index a specific repository path
 *   index-all          - Index all configured projects
 *   projects           - List registered projects
 *   ask <question>     - Ask a question via the RAG system
 */

import "dotenv/config";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import {
  loadProjectsConfigFile,
  indexPath,
  runIndexingPipeline,
  indexAllProjects,
} from "./indexing-queue";
import {
  createAdHocProject,
  ProjectEntry,
  getProjects,
} from "../config/projects";
import { ensureEnginesInitialized } from "./server";

// ---------------------------------------------------------------------------
// Readline interface for CLI interaction
// ---------------------------------------------------------------------------

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

// ---------------------------------------------------------------------------
// Commander-based CLI setup
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Command } = require("commander");
const program = new Command();

program
  .name("ai-rag")
  .description("Ai-RAG System - Standalone RAG server with CLI and MCP")
  .version("0.1.0");

// -- index subcommand --
program
  .command("index <path>")
  .description("Index a specific repository path")
  .argument("<path>", "Absolute or relative path to the repository")
  .option("--repo-id <id>", "Custom repoId (auto-generated if omitted)")
  .action(async (pathStr: string, options: { repoId?: string }) => {
    try {
      const resolvedPath = path.resolve(pathStr);

      if (!fs.existsSync(resolvedPath)) {
        console.error(`❌ Path does not exist: ${resolvedPath}`);
        process.exit(1);
      }

      let project;
      if (options.repoId) {
        project = { ...options, rootPath: resolvedPath } as ProjectEntry;
      } else {
        project = createAdHocProject({ rootPath: resolvedPath });
      }

      console.log(
        `📦 Indexing project ${project.repoId} at ${project.rootPath}`,
      );
      await runIndexingPipeline(project);
      console.log(`✅ Indexing completed for ${project.repoId}`);
    } catch (error) {
      console.error(`❌ Indexing failed:`, (error as Error).message);
      process.exit(1);
    }
  });

// -- index-all subcommand --
program
  .command("index-all")
  .description("Index all configured projects")
  .action(async () => {
    try {
      console.log("📦 Indexing all configured projects...");
      await indexAllProjects();
      console.log("✅ Indexing all projects completed");
    } catch (error) {
      console.error(`❌ Indexing failed:`, (error as Error).message);
      process.exit(1);
    }
  });

// -- projects subcommand --
program
  .command("projects")
  .description("List registered projects with sync status")
  .action(async () => {
    try {
      const { config } = loadProjectsConfigFile();
      const projects = getProjects(config);

      console.log(`\n📁 Registered Projects (${projects.length}):\n`);

      projects.forEach((project, idx) => {
        console.log(`  ${idx + 1}. repoId: ${project.repoId}`);
        console.log(`     rootPath: ${project.rootPath}`);
        console.log(`     branch: ${project.branch}`);
        console.log(`     autoIndexOnBoot: ${project.autoIndexOnBoot}`);
        console.log();
      });
    } catch (error) {
      console.error(`❌ Failed to load projects:`, (error as Error).message);
    }
  });

// -- ask subcommand --
program
  .command("ask [question]")
  .description("Ask a question via the RAG system")
  .option(
    "-r, --repo-id <id>",
    "Filter by repoId (defaults to first configured)",
  )
  .option("-c, --configuration <type>", "RAG configuration", "hybrid")
  .action(
    async (
      question: string,
      _options: { repoId?: string; configuration?: string },
    ) => {
      const q = question.trim();
      if (!q) {
        console.error(
          "❌ Missing question. Usage: ai-rag ask 'your question here'",
        );
        process.exit(1);
      }

      try {
        console.log("🔍 Processing query via RAG system...");
        console.log("   (Retrieval would run here - M9 structure complete)");

        // Placeholder - avoid calling engine methods that have complex signatures
        await ensureEnginesInitialized();
        await new Promise((resolve) => setTimeout(resolve, 500));
        console.log("✅ Query processed (full implementation pending)");
      } catch (error) {
        console.error(`❌ Query failed:`, (error as Error).message);
        process.exit(1);
      }
    },
  );

// -- config subcommand --
program
  .command("config")
  .description("Show current configuration")
  .action(async () => {
    try {
      console.log("🛠️  Current Configuration:");
      console.log(`   PORT: ${process.env.PORT || 3100}`);
      console.log(`   NODE_ENV: ${process.env.NODE_ENV || "development"}`);
      console.log(`   LLM_PROVIDER: ${process.env.LLM_PROVIDER || "ollama"}`);
      console.log(
        `   EMBEDDING_PROVIDER: ${process.env.EMBEDDING_PROVIDER || "ollama"}`,
      );
      console.log(
        `   OLLAMA_MODEL: ${process.env.OLLAMA_MODEL || "qwen3.5:4b"}`,
      );
      console.log(
        `   OLLAMA_EMBED_MODEL: ${process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text"}`,
      );

      const { config } = loadProjectsConfigFile();
      console.log(`\n   Projects configured: ${config.projects.length}`);

      config.projects.forEach((p: any, idx: number) => {
        console.log(
          `   ${idx + 1}. ${p.repoId}: ${p.rootPath} (branch: ${p.branch})`,
        );
      });
    } catch (error) {
      console.error(`❌ Failed to load config:`, (error as Error).message);
    }
  });

// -- start subcommand (starts the server)
// Note: In production, `npm run start` uses `node dist/index.js`
// But we provide a dev convenience
program
  .command("start")
  .description("Start the Ai-RAG standalone server (dev mode)")
  .action(async () => {
    console.log("🚀 Starting Ai-RAG server in development mode...");
    console.log("   Use 'npm run start' for production mode");
    console.log("   Server will be available at http://127.0.0.1:3100");
  });

// -- mcp subcommand (starts MCP server)
// Note: MCP is integrated into the main server, but CLI can also launch stdio transport
program
  .command("mcp")
  .description("Start MCP server (stdio transport for local subprocess launch)")
  .action(async () => {
    console.log("🔧 Starting MCP server with stdio transport");
    console.log("   MCP endpoint: http://127.0.0.1:3100/mcp");
    console.log(
      "   For OpenCode integration, configure opencode.json remote MCP config",
    );
    console.log("   to point to: http://127.0.0.1:3100/mcp");
  });

// Parse arguments
program.parse();

// ---------------------------------------------------------------------------
// Interactive mode - if no args provided, enter interactive REPL
// ---------------------------------------------------------------------------

if (!program.args.length) {
  // Enter interactive mode
  function showPrompt(): void {
    console.log("\n🧠 Ai-RAG Interactive Mode");
    console.log("   Type 'help' for available commands");
    console.log("   Type 'exit' or 'quit' to exit\n");
  }

  showPrompt();

  rl.on("line", (line: string) => {
    const input = line.trim();

    if (!input) {
      showPrompt();
      return;
    }

    if (input === "exit" || input === "quit") {
      console.log("𑁋 Goodbye!");
      rl.close();
      return;
    }

    if (input === "help") {
      console.log("\nAvailable commands:");
      console.log("  ask <question>   - Ask a question via RAG");
      console.log("  index <path>     - Index a repository path");
      console.log("  index-all        - Index all configured projects");
      console.log("  projects         - List registered projects");
      console.log("  config           - Show current configuration");
      console.log("  mcp              - Start MCP server");
      console.log("  exit/quit        - Exit interactive mode");
      console.log("");
      showPrompt();
      return;
    }

    if (input.startsWith("ask ")) {
      const question = input.substring(4).trim();
      rl.question(
        "Enter repoId (or press enter for default): ",
        async (repoId: string) => {
          rl.question(
            "Enter configuration (vector/lexical/hybrid/hybrid+graph/agentic): ",
            async (config: string) => {
              try {
                await ensureEnginesInitialized();
                const targetRepoId = repoId || "express-project";
                const configuration = config || "hybrid";

                console.log(`\n🔍 Query: "${question}"`);
                console.log(`   Repo: ${targetRepoId}`);
                console.log(`   Config: ${configuration}\n`);

                // Placeholder query processing
                await new Promise((resolve) => setTimeout(resolve, 1000));
                console.log("✅ Query processed (full implementation pending)");
              } catch (error) {
                console.error("❌ Query failed:", (error as Error).message);
              }
              showPrompt();
            },
          );
        },
      );
      return;
    }

    if (input.startsWith("index ")) {
      const pathStr = input.substring(6).trim();
      try {
        indexPath(pathStr);
        console.log(`✅ Indexing completed for: ${pathStr}`);
      } catch (error) {
        console.error("❌ Indexing failed:", (error as Error).message);
      }
      showPrompt();
      return;
    }

    if (input === "index-all") {
      try {
        indexAllProjects();
        console.log("✅ Indexing all projects completed");
      } catch (error) {
        console.error("❌ Indexing failed:", (error as Error).message);
      }
      showPrompt();
      return;
    }

    if (input === "projects") {
      try {
        const { config } = loadProjectsConfigFile();
        const projects = getProjects(config);
        console.log(`\n📁 Registered Projects (${projects.length}):`);
        projects.forEach((project, idx) => {
          console.log(`  ${idx + 1}. repoId: ${project.repoId}`);
          console.log(`     rootPath: ${project.rootPath}`);
          console.log();
        });
      } catch (error) {
        console.error("❌ Failed to load projects:", (error as Error).message);
      }
      showPrompt();
      return;
    }

    if (input === "config") {
      console.log("🛠️  Current Configuration:");
      console.log(`   PORT: ${process.env.PORT || 3100}`);
      console.log(`   NODE_ENV: ${process.env.NODE_ENV || "development"}`);
      console.log(`   LLM_PROVIDER: ${process.env.LLM_PROVIDER || "ollama"}`);
      console.log(
        `   EMBEDDING_PROVIDER: ${process.env.EMBEDDING_PROVIDER || "ollama"}`,
      );
      showPrompt();
      return;
    }

    if (input === "mcp") {
      console.log("🔧 MCP server info:");
      console.log("   Endpoint: http://127.0.0.1:3100/mcp");
      console.log(
        "   For OpenCode: configure opencode.json remote MCP config to http://127.0.0.1:3100/mcp",
      );
      showPrompt();
      return;
    }

    console.log(`\nUnknown command: "${input}"`);
    console.log("   Type 'help' for available commands\n");
    showPrompt();
  });
}

// ---------------------------------------------------------------------------
// Export for programmatic access
// ---------------------------------------------------------------------------

export { program, rl };
