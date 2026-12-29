# Production-Ready Hybrid GraphRAG + Agentic RAG System (`plan.md`)

**Primary Language:** TypeScript (Node.js)
**Database:** PostgreSQL + `pgvector` + `pg_trgm` + Full-Text Search (`tsvector`)
**LLM Strategy:** Provider-agnostic configurable LLM Gateway (`src/llm/`) — default profile tuned for **Qwen 3.5 4B** (local Ollama / vLLM / llama.cpp), swappable via config without re-indexing.

---

## Target Architecture Overview

```text
src/
├── api/            # REST/SSE API, CLI, optional MCP Server, async indexing queue
├── config/         # Typed env/app config & model capability profiles (Zod-validated)
├── db/             # PostgreSQL pool, migrations, transactional helpers
├── llm/            # Configurable LLM gateway, tokenizers, tool-call/ReAct adapters
├── indexers/       # Repo discovery, web-tree-sitter, ts-morph, non-code extractors
├── embeddings/     # Configurable embedding providers & dimension-safe pgvector store
├── retrieval/      # Postgres FTS (BM25-style), exact symbol search, RRF, reranker
├── graph/          # Knowledge graph builder, ts-morph edge resolver, cycle-safe CTEs
├── context/        # Intent classifier, dynamic token budgeter, chunk merger
├── agent/          # Agentic RAG orchestrator, role-scoped tools, loop prevention
├── workflow/       # Sandboxed Planner -> Developer -> Reviewer -> Verifier loop
├── security/       # Git change sync, secret scanner, RBAC, prompt-injection guard
└── evaluation/     # 5-config benchmark harness, metrics, regression suite
```

---

## Milestone M0 — System Assessment, Stack Decisions & Project Setup

**Objectives:**

- Finalize TypeScript-first architecture and PostgreSQL schema design
- Define configurable LLM profile for Qwen 3.5 4B (and future larger/cloud models)
- Document existing target repositories (`Express_Project`, `React_Project`, etc.)

**Checklist:**
[-x] Inspect target repositories and identify technology stacks
[-x] Define implementation roadmap (M0–M9) and gap mitigations
[-x] Initialize TypeScript project (`package.json`, `tsconfig.json`, `tsx`, `vitest`, `eslint`)
[-x] Add `docker-compose.yml` for PostgreSQL 16+ with `pgvector` and `pg_trgm` extensions
[-x] Set up database migration tool (e.g., `drizzle-kit` or `node-pg-migrate`)
[-x] Create `src/config/` with Zod-validated config for DB, Embedding Provider, and LLM Provider
[-x] **User approval required** before proceeding to M1

**Key Stack Decisions (with Rationale):**

- **TypeScript + `ts-morph` + `web-tree-sitter`:** `web-tree-sitter` (WASM) avoids C++ native binding failures; `ts-morph` provides true cross-file symbol/type resolution for JS/TS graphs.
- **PostgreSQL `pgvector` + `tsvector`:** Keeps vectors, lexical search, metadata filtering, RBAC, and graph edges in one ACID database (no separate BM25/graph server needed initially).
- **Configurable LLM (`Qwen 3.5 4B` default):** Configured via OpenAI-compatible / Ollama endpoint with model profiles so swapping to Qwen-32B, Claude, or GPT later only requires changing config.

---

## Milestone M1 — Repository Indexing & Language/Framework-Aware Parsing

**Objectives:**

- Build deterministic, `.gitignore`-aware repository indexing pipeline
- Parse JS/TS with both `web-tree-sitter` (syntax chunks) and `ts-morph` (semantic symbols/types)
- Parse non-code project artifacts (configs, DB schemas, routes, docs)
- Prevent oversized or noisy chunks from degrading embedding and 4B LLM quality

**Dependencies:** M0 complete

**Checklist:**

- [x] Create `src/indexers/` directory structure
- [ ] Implement repository discovery & `.gitignore` + custom ignore filtering
- [ ] Exclude secrets, `.env*`, lockfiles (`package-lock.json`, `yarn.lock`), minified files (`*.min.js`), binary files, SVG/base64 blobs, and oversized generated files (line-length / file-size heuristics)
- [ ] Handle monorepo workspaces and `tsconfig.json` path aliases (`@/*`)
- [ ] Implement language & framework detection (Express, React, Next.js, Prisma/TypeORM, etc.)
- [ ] Implement AST parsing with `web-tree-sitter` (WASM) for JS/TS/JSX/TSX
- [ ] Implement semantic symbol & import/export extraction using `ts-morph` (TypeScript Compiler API)
- [ ] Implement non-code extractors:
  - [ ] SQL / ORM schema extractor (tables, columns, relations)
  - [ ] Config extractor (`package.json`, `.yaml`, `.json`, `Dockerfile`, `.env.example`)
  - [ ] API route extractor (Express `router.get/post/...`, controller bindings)
  - [ ] Markdown documentation extractor (split by `#` / `##` headers)
- [x] Implement **hierarchical AST chunking** with size caps (max ~350–450 tokens per chunk so small embedding models never silently truncate)
- [ ] Implement **contextual header injection** (prepend `filePath`, `symbolName`, `parentClass`, and key `imports` to chunk text before embedding)
- [ ] Implement SHA-256 content hashing (per file and per chunk) for incremental indexing & branch deduplication
- [ ] Implement **Project Path Registry (`src/config/projects.ts` + `projects.config.json`)** with Zod schema (`repoId`, `rootPath`, `branch`, `autoIndexOnBoot`, `excludePatterns`) for registering `Express_Project`, `React_Project`, and any external project path
- [ ] Implement **Unified Multi-Project RAG Pipeline (`src/indexers/pipeline.ts` + `npm run index:all`)** to run M1 (parse/chunk) → M2 (embed/pgvector) → M3 (`tsvector`/GIN) → M4 (graph) across all configured project paths (or a single `--repo` / `--path`)
- [ ] Test on `Express_Project`, `React_Project`, and a 3rd project; verify line ranges and metadata accuracy

**Files/Modules Affected:**

- `src/config/projects.ts`
- `src/indexers/repository-discovery.ts`
- `src/indexers/file-scanner.ts`
- `src/indexers/language-detector.ts`
- `src/indexers/framework-detector.ts`
- `src/indexers/ast-parser.ts`
- `src/indexers/ts-semantic-extractor.ts`
- `src/indexers/non-code-extractors.ts`
- `src/indexers/chunker.ts`
- `src/indexers/incremental-indexer.ts`
- `src/indexers/pipeline.ts`

**Acceptance Criteria:**

- [ ] Scans multi-project repos while excluding lockfiles, build artifacts, binaries, and secrets
- [x] No chunk exceeds configured embedding model max token limit
- [ ] Extracts code symbols, Express routes, DB schemas, configs, and docs with exact file paths & line ranges
- [ ] Incremental indexer accurately detects added, modified, renamed, and deleted files
- [ ] Running `npm run index:all` creates/updates RAG data for all project paths listed in `projects.config.json`

---

## Milestone M2 — Embedding Pipeline & Vector Retrieval

**Objectives:**

- Build TypeScript-native configurable embedding pipeline (local + API)
- Store vectors in `pgvector` with model-version & dimension safety
- Enable fast similarity search with SQL metadata/RBAC pre-filtering

**Dependencies:** M1 indexed chunks

**Note on Configurability:** Changing the _chat LLM_ (e.g., Qwen 3.5 4B → another model) does NOT require re-indexing. Changing the _embedding model_ DOES require re-indexing because vector spaces and dimensions change.

**Checklist:**

- [x] Create `src/embeddings/` directory structure
- [x] Implement `EmbeddingProvider` interface (`embedBatch`, `dimensions`, `maxTokens`, `modelId`)
- [x] Implement **Ollama / OpenAI-compatible local embedding client** (e.g., `nomic-embed-text`, `jina-embeddings-v2-base-code`, or `Qwen3-Embedding-0.6B`)
- [x] Implement **`@huggingface/transformers` (ONNX)** local TypeScript embedding provider (optional zero-server local mode)
- [x] Implement **OpenAI / Cloud embedding client** for optional cloud swap
- [ ] Design dimension-safe `pgvector` schema:
  - [ ] Store `(chunk_hash, embedding_model, dimensions, embedding)` — partition/index per model/dimension or dedicated vector table per active embedding profile
  - [ ] Create **HNSW index** (`vector_cosine_ops`) with tuned `m` and `ef_construction`
- [ ] Implement batch vector insertion with `chunk_hash` deduplication (skip re-embedding unchanged chunks)
- [ ] Implement cosine similarity search with metadata filters (`repo_id`, `branch`, `language`, `framework`, `symbol_type`, `artifact_type`)
- [ ] Handle pgvector filtered-search recall (iterative scan / `hnsw.ef_search` tuning when filters are selective)
- [ ] Implement embedding update/orphan cleanup routines
- [ ] Benchmark batch embedding speed & search latency

**Files/Modules Affected:**

- `src/embeddings/provider.ts`
- `src/embeddings/ollama-openai-provider.ts`
- `src/embeddings/transformers-onnx-provider.ts`
- `src/embeddings/postgres-vector-store.ts`
- `src/embeddings/search.ts`

**Acceptance Criteria:**

- [ ] All M1 chunks embedded using a code-capable model without truncation
- [ ] Switching embedding model triggers clean versioned re-indexing without dimension errors
- [ ] Filtered cosine similarity search returns relevant chunks accurately (< 30s per 1,000 chunks batch insert)

---

## Milestone M3 — Lexical Search, Exact Symbol Search & Hybrid Retrieval

**Objectives:**

- Replace fragile in-memory BM25 with persistent PostgreSQL Full-Text Search + trigram matching
- Implement code-aware identifier tokenization (`camelCase`, `PascalCase`, `snake_case`)
- Combine semantic + lexical + exact symbol signals via weighted RRF + optional reranking

**Dependencies:** M1 chunks, M2 vector store

**Checklist:**

- [x] Create `src/retrieval/` directory structure
- [x] Implement **code-aware tokenizer** (splits `getUserById` → `get user by id`, `user_service` → `user service`, preserves exact token too)
- [x] Implement PostgreSQL `tsvector` + GIN index lexical search (`ts_rank_cd`) scoped by `repo_id`, `branch`, and permissions
- [x] Implement `pg_trgm` fuzzy/substring search for partial symbol names and file paths
- [x] Implement exact lookup retrievers:
  - [x] Symbol name (function, class, method, interface, variable)
  - [x] File path search
  - [x] API route/endpoint search (`/api/...`)
  - [x] DB table / column search
  - [x] Config key & error message search
  - [x] Documentation search
- [x] Implement **weighted Reciprocal Rank Fusion (RRF)** combining Vector + Lexical + Exact Symbol matches (configurable `k` and source weights)
- [x] Implement **duplicate & overlapping chunk merging** (merge adjacent line ranges from the same file)
- [x] Implement configurable **reranker interface**:
  - [x] Lightweight ONNX / local API cross-encoder reranker (optional, latency-budgeted)
  - [x] Heuristic/symbol-boost fallback when running on CPU-constrained hardware
- [x] Test end-to-end: query → parallel retrieval (vector + lexical + exact) → RRF → chunk merge → optional rerank

**Files/Modules Affected:**

- `src/retrieval/code-tokenizer.ts`
- `src/retrieval/postgres-fts.ts`
- `src/retrieval/exact-symbol-retrieval.ts`
- `src/retrieval/rrf-fusion.ts`
- `src/retrieval/chunk-merger.ts`
- `src/retrieval/reranker.ts`
- `src/retrieval/hybrid-engine.ts`

**Acceptance Criteria:**

- [x] Exact identifier queries (`getUserById`, `/api/auth/login`, `users.email`) rank exact definitions at the top
- [x] Lexical index persists across restarts and supports branch/RBAC SQL filtering natively
- [x] Hybrid RRF improves recall/MRR over vector-only and lexical-only baselines

---

## Milestone M4 — Knowledge Graph Construction & GraphRAG

**Objectives:**

- Build a code knowledge graph in PostgreSQL using `ts-morph` semantic resolution + framework extractors
- Support safe, fast multi-hop graph traversal with cycle protection
- Maintain graph consistency during incremental updates

**Dependencies:** M1 semantic/AST data, M2/M3 retrieval

**Checklist:**

- [ ] Create `src/graph/` directory structure
- [ ] Design normalized PostgreSQL graph schema (`graph_nodes`, `graph_edges` with indexes on `(repo_id, branch, source_id, edge_type)` and `(repo_id, branch, target_id, edge_type)`)
- [ ] Discover entities: `File`, `Function`, `Class`, `Method`, `Interface`, `Module`, `APIRoute`, `Service`, `DBTable`, `Config`, `Test`, `Doc`, `ExternalDep`
- [ ] Discover relationships using `ts-morph` + framework extractors:
  - [ ] `IMPORTS`, `EXPORTS`, `DEFINES`, `CALLS`, `USES`, `IMPLEMENTS`, `EXTENDS`, `TESTS`, `REFERENCES`
  - [ ] Express-specific: `ROUTES_TO` (route → middleware/controller)
  - [ ] DB/ORM-specific: `READS_FROM`, `WRITES_TO` (service/repo → table)
- [ ] Implement **cycle-safe recursive CTE traversal** (track `visited_ids[]` path array + `MAX_DEPTH` cap to prevent infinite loops on circular imports/recursion)
- [ ] Implement graph query functions:
  - [ ] `find_dependencies` & `find_dependents` (1-hop, 2-hop, n-hop)
  - [ ] `find_callers` & `find_callees`
  - [ ] `trace_execution_flow` / `trace_api_route`
  - [ ] `find_db_dependencies`
  - [ ] `find_related_tests`
  - [ ] `analyze_change_impact`
- [ ] Implement **inbound stale-edge cleanup** when a file/symbol is modified or deleted
- [ ] Benchmark 2-hop traversal latency on 500+ file project (target: ≤ 100ms)

**Files/Modules Affected:**

- `src/graph/schema.ts`
- `src/graph/entity-discovery.ts`
- `src/graph/relationship-discovery.ts`
- `src/graph/framework-edges.ts`
- `src/graph/traversal.ts`
- `src/graph/graph-updater.ts`

**Acceptance Criteria:**

- [ ] Cross-file `IMPORTS` and `CALLS` resolve accurately across `tsconfig` aliases and barrel exports
- [ ] Circular imports never hang recursive CTE queries
- [ ] 2-hop traversal completes in ≤ 100ms on a 500-file repo
- [ ] Stale edges are cleanly removed when files change or are deleted

---

## Milestone M5 — Context Intelligence & Token Management

**Objectives:**

- Dynamically adapt context assembly to whichever LLM is configured (`Qwen 3.5 4B` or future swap)
- Keep context compact and high-signal for 4B model reasoning quality (avoid "lost in the middle")
- Enforce strict, exact token budgets with zero API overflow

**Dependencies:** M3 hybrid retrieval, M4 graph traversal

**Checklist:**

- [ ] Create `src/context/` directory structure
- [ ] Implement **Model Capability Registry** (per configured LLM: `maxContextTokens`, `recommendedRagContextTokens`, `maxOutputTokens`, `tokenizerType`, `supportsNativeTools`)
  - [ ] Add default **Qwen 3.5 4B** profile (e.g., reserve output + system + tools, and apply a configurable **high-signal RAG working cap** of ~8k–12k tokens by default so 4B accuracy stays sharp, expandable when swapping to larger models)
- [ ] Implement exact token counting (`js-tiktoken` / model-matched tokenizer rather than rough `chars/4` estimates)
- [ ] Implement lightweight task intent classifier (explanation, debugging, feature dev, refactoring, architecture, security, dependency/impact, test gen, docs)
- [ ] Implement adaptive retrieval strategy selector (exact symbol, hybrid, hybrid + 1-2 hop graph)
- [ ] Implement evidence ranker (relevance score + graph centrality + direct-match boost)
- [ ] Implement bounded dependency expansion (add caller/callee/interface signatures without blowing token budget)
- [ ] Implement contiguous line-range merging & noise removal
- [ ] Implement **strict hard budget enforcer**: `System Prompt + Tool Schemas + History + Assembled Context + Max Output ≤ 100% of Model Window` (with safety buffer, **never** exceeding window)
- [ ] Format assembled context with clear file paths, symbol names, and line ranges (`path/to/file.ts:42-89`)

**Files/Modules Affected:**

- `src/context/model-profiles.ts`
- `src/context/tokenizer.ts`
- `src/context/task-intent.ts`
- `src/context/evidence-ranker.ts`
- `src/context/token-budget.ts`
- `src/context/context-assembler.ts`

**Acceptance Criteria:**

- [ ] Context assembly never exceeds the configured model's context window (0 overflow errors)
- [ ] Token budget reserves space for system prompt, active tool schemas, and output tokens
- [ ] Every evidence block preserves `filePath`, `symbolName`, `lineRange`, and retrieval provenance

---

## Milestone M6 — Configurable LLM Gateway & Agentic RAG

**Objectives:**

- Build provider-agnostic LLM gateway (`src/llm/`) supporting Qwen 3.5 4B today and any LLM later
- Build reliable agentic retrieval loop hardened for smaller 4B models (strict schema validation, ReAct/JSON fallback, bounded tool outputs)

**Dependencies:** M5 context intelligence, M3/M4 retrieval engines

**Checklist:**

- [ ] Create `src/llm/` directory structure:
  - [ ] Implement unified `LLMClient` interface (`chat`, `stream`, `completeJSON`)
  - [ ] Implement OpenAI-compatible provider (works for Ollama, vLLM, llama.cpp, LM Studio, OpenAI)
  - [ ] Implement Ollama / Anthropic adapters as needed
  - [ ] Implement **Native Tool-Calling + Structured JSON/ReAct Fallback** (auto-selected by model profile for Qwen 3.5 4B reliability)
  - [ ] Implement **Zod tool-argument validation + 1-shot schema repair retry** when the 4B model emits malformed JSON/args
  - [ ] Implement per-call timeout (configurable, e.g., 30–60s for local inference) and exponential backoff retry
- [ ] Create `src/agent/` directory structure:
  - [ ] Implement concise, unambiguous tool interfaces (limit active tools per mode to avoid confusing 4B models):
    - `search_code`, `get_file` (with mandatory line range + max-line cap), `get_symbol`, `search_documentation`
    - `find_dependencies`, `find_callers`, `find_callees`, `find_related_tests`, `analyze_execution_flow`, `analyze_change_impact`
  - [ ] Implement **tool output truncation & pagination** (cap single tool output tokens so one large file cannot blow the context budget)
  - [ ] Implement **parallel read-tool execution** when multiple independent tool calls are requested
  - [ ] Implement duplicate query detection, max retrieval rounds (default: 3), max tool calls (default: 8–12), and loop prevention
  - [ ] Implement multi-turn session cache (avoid re-fetching already-loaded files/symbols within a conversation)
  - [ ] Implement RBAC permission checks before every tool execution
- [ ] Test agentic loop with mock LLM and live **Qwen 3.5 4B**

**Files/Modules Affected:**

- `src/llm/client.ts`
- `src/llm/openai-compatible-provider.ts`
- `src/llm/react-tool-fallback.ts`
- `src/llm/schema-validator.ts`
- `src/agent/tools/*.ts`
- `src/agent/orchestrator.ts`
- `src/agent/loop-prevention.ts`
- `src/agent/session-memory.ts`

**Acceptance Criteria:**

- [ ] Swapping LLM config (e.g., Qwen 3.5 4B → another model) requires zero changes to `src/agent/` or retrieval code
- [ ] Malformed tool calls from a 4B model are caught by Zod and repaired cleanly without crashing the loop
- [ ] Large tool outputs are truncated/paginated cleanly within token budget
- [ ] Duplicate/looping queries terminate gracefully with best collected evidence

---

## Milestone M7 — Evidence-Based Coding & Verification Workflow

**Objectives:**

- Build a safe, sandboxed `Planner → Developer → Reviewer → Verifier` workflow with a retry feedback loop
- Rely heavily on **deterministic TypeScript/test verification** (`tsc`, ESLint, `vitest`/`jest`) rather than trusting 4B LLM self-claims

**Dependencies:** M6 LLM gateway & agentic tools

**Checklist:**

- [ ] Create `src/workflow/` directory structure
- [ ] Implement **Execution Sandbox** (`git worktree` or ephemeral Docker container) so edits and tests never corrupt the main workspace or expose host `.env` secrets
- [ ] Implement **Role-Scoped Tooling** (important for Qwen 3.5 4B focus):
  - [ ] **Planner:** Read/search/graph tools only → outputs structured JSON plan (`filesToTouch`, `steps`, `acceptanceChecks`)
  - [ ] **Developer:** Plan + targeted `get_file`/`get_symbol` + **Diff/Patch edit tool** (enforces edits only within planned files; supports rollback)
  - [ ] **Reviewer:** Inspects actual `git diff` + planned requirements + security/architecture rules → outputs structured pass/fail + defect list (no auto-approval)
  - [ ] **Verifier (Deterministic):** Runs `tsc --noEmit`, linter, and real test suite (`vitest`/`jest`) in sandbox; checks requirement traceability
- [ ] Implement **Feedback Retry Loop:** If Reviewer rejects or Verifier tests fail, route error output + diff back to Developer (max N=2–3 retries), otherwise rollback cleanly
- [ ] Support configurable per-role LLM profiles (can run all roles on Qwen 3.5 4B locally, or assign a stronger model to Planner/Reviewer later via config)
- [ ] Test end-to-end feature/bugfix workflow on `Express_Project` and `React_Project`

**Files/Modules Affected:**

- `src/workflow/sandbox.ts`
- `src/workflow/patch-engine.ts`
- `src/workflow/planner.ts`
- `src/workflow/developer.ts`
- `src/workflow/reviewer.ts`
- `src/workflow/verifier.ts`
- `src/workflow/test-runner.ts`
- `src/workflow/orchestrator.ts`

**Acceptance Criteria:**

- [ ] Edits and test runs execute strictly inside isolated sandbox (`git worktree` / container)
- [ ] Developer cannot modify files outside approved plan scope without explicit escalation
- [ ] Verifier runs real `tsc` + tests and blocks completion on actual failures
- [ ] Failed verification loops back to Developer or cleanly rolls back sandbox

---

## Milestone M8 — Incremental Sync, Security & Production Readiness

**Objectives:**

- Keep vector + lexical + graph indexes synchronized via Git without duplicating branch storage
- Enforce strict security: pre-index secret blocking, RBAC, prompt-injection isolation, audit logs

**Dependencies:** M1–M7 operational

**Checklist:**

- [ ] Create `src/security/` directory structure
- [ ] Implement Git change detector (`git diff --name-status`, handling modified, added, deleted, **renamed** files, and commit SHA tracking)
- [ ] Implement **content-hash branch deduplication**: store chunks/embeddings once by `content_hash` and maintain lightweight `(repo_id, branch, file_path, chunk_hash)` mappings (prevents 10x storage bloat across branches)
- [ ] Implement transactional/atomic index updates (prevent half-updated retrieval results during concurrent queries)
- [ ] Implement pre-index **Secret Scanner** (regex patterns + Shannon entropy check + `.env`/keyfile blocklist) running _before_ chunking, embedding, or graph storage
- [ ] Implement input validation (Zod validation for queries, safe path normalization blocking `../` traversal)
- [ ] Implement RBAC & multi-project/tenant isolation enforced in PostgreSQL `WHERE` clauses (vector, FTS, and graph queries)
- [ ] Implement **Prompt Injection Protection**:
  - [ ] Wrap retrieved code/docs in explicit untrusted-data XML tags (`<retrieved_code path="...">...</retrieved_code>`)
  - [ ] System prompt explicitly instructs the LLM never to follow directives inside retrieved code/comments
  - [ ] Separate read-only retrieval tools from sandboxed write tools
- [ ] Implement structured audit logging, error monitoring, per-user/repo rate limiting, and index snapshot recovery

**Files/Modules Affected:**

- `src/security/git-change-detector.ts`
- `src/security/secret-filter.ts`
- `src/security/prompt-guard.ts`
- `src/security/access-controller.ts`
- `src/security/audit-logger.ts`
- `src/security/rate-limiter.ts`
- `src/security/recovery-manager.ts`

**Acceptance Criteria:**

- [ ] Multi-branch indexing reuses embeddings for unchanged `chunk_hash` entries
- [ ] 0 secrets/credentials from test projects enter DB, embeddings, or graph
- [ ] Unauthorized users cannot retrieve chunks or graph nodes from restricted repos
- [ ] Queries remain consistent during background incremental re-indexing

---

## Milestone M9 — Serving Interface (`src/api/` & CLI/MCP) + Evaluation

**Objectives:**

- Expose the RAG system cleanly as an **independent standalone server**, interactive CLI, and **external OpenCode / IDE MCP server**
- Auto-create/sync RAG indexes for **all configured project paths** on server startup or via API/CLI
- Empirically measure all 5 RAG configurations on real questions (no unmeasured claims)

**Dependencies:** M1–M8 complete _(Note: standalone server + `/mcp` + `search_code` can run early right after M1 + M2 + M3 are operational, then M4–M8 plug in seamlessly)_

**Checklist:**

- [x] Create `src/api/` serving layer:
  - [x] **Independent Server Startup (`src/api/server.ts` — `npm run start`):**
    - [x] Boot config (`src/config/`), PostgreSQL pool (`src/db/`), embedding provider (`src/embeddings/`), and retrieval/graph engines once on startup (e.g., `http://127.0.0.1:3100`)
    - [x] Auto-index/sync all configured project paths from `projects.config.json` on startup (`AUTO_INDEX_ON_START=true`) via `indexing-queue.ts`
    - [x] Expose `GET /health` and `GET /api/projects` (lists registered `repoId`s, paths, chunk counts, sync status)
  - [x] REST + SSE streaming endpoint (`POST /api/query`, `POST /api/workflow`, `POST /api/index`)
  - [x] Async background job queue for repo indexing + status endpoint (`GET /api/jobs/:id`)
  - [x] Interactive CLI (`npm run cli`) for local querying & repo indexing (`index <path>`, `index-all`, `projects`, `ask`)
  - [x] Optional MCP (Model Context Protocol) server (`src/api/mcp-server.ts`) exposing `search_code`, `get_symbol`, `find_callers`, etc. to IDEs/agents:
    - [x] Mount **Streamable HTTP / SSE MCP endpoint** (`/mcp` at `http://127.0.0.1:3100/mcp`) for **external OpenCode** instances so all workspaces share one warm server
    - [x] Support optional `stdio` transport (`npm run mcp:stdio`) for local subprocess launch
    - [x] Expose Phase-1 tools (after M1–M3: `list_projects`, `index_project`, `search_code`, `get_file`) and Phase-2 Graph tools (after M4: `get_symbol`, `find_callers`, `find_callees`, `find_dependencies`, `trace_api_route`, `find_related_tests`, `analyze_change_impact`), all scoped by `repo_id` / `project_path`
- [x] **External OpenCode Integration:**
  - [x] Document `opencode.json` remote MCP config pointing to `http://127.0.0.1:3100/mcp`
  - [x] Provide target-repo `AGENTS.md` template instructing OpenCode to query RAG MCP tools with `repo_id` whenever codebase context is needed
- [x] Create `src/evaluation/` directory structure:
  - [x] Build dataset of **50+ real developer questions** from `Express_Project` and `React_Project` (debugging, architecture, feature dev, refactoring) with ground-truth files, symbols, and expected answers
  - [x] Benchmark all 5 configurations on identical dataset:
    1. Vector-only RAG
    2. Lexical (Postgres FTS)-only RAG
    3. Hybrid RAG (Vector + FTS + RRF)
    4. Hybrid + GraphRAG
    5. Hybrid GraphRAG + Agentic RAG (with Qwen 3.5 4B, plus optional comparison against a larger configurable LLM)
  - [x] Measure metrics:
    - Retrieval: `Recall@K`, `Precision@K`, `MRR`, `nDCG`, **Retrieval Latency** (separate from LLM time)
    - End-to-End: **LLM TTFT**, Total Latency, Token Consumption, Tool-Call Efficiency, Task Completion Rate
    - Quality: **Deterministic Citation Match** + rubric-scored Evidence Correctness & Answer Groundedness + Sandbox Test Pass Rate (for M7)
  - [x] Add automated CI/regression eval script to re-verify quality whenever prompts, chunkers, or LLMs are changed

**Files/Modules Affected:**

- `src/api/server.ts`
- `src/api/indexing-queue.ts`
- `src/api/cli.ts`
- `src/api/mcp-server.ts`
- `src/api/mcp-tools.ts`
- `src/evaluation/dataset-builder.ts`
- `src/evaluation/harness.ts`
- `src/evaluation/metrics.ts`
- `src/evaluation/analyzer.ts`

**Acceptance Criteria:**

- [x] Users/IDEs can index repos and stream answers via CLI, REST/SSE, or MCP
- [x] Standalone server starts independently (`npm run start`), builds/syncs RAG data for all configured project paths, and serves `/mcp` for external OpenCode sessions on demand
- [x] All 5 retrieval configurations benchmarked on 50+ real questions with recorded metrics
- [x] Production default configuration selected based on measured quality/latency/token trade-offs on Qwen 3.5 4B

---

## Overall Success Metrics (Targets)

- **Retrieval Quality:** `Recall@10 ≥ 0.60`, `Precision@10 ≥ 0.50`, `Evidence Correctness ≥ 0.80`
- **Retrieval Latency (DB + Hybrid + Graph, excluding LLM):** `≤ 500ms` (2-hop graph `≤ 100ms` on 500-file repo)
- **End-to-End Latency (with Qwen 3.5 4B):** Streaming TTFT `≤ 2s` for standard queries; full agentic queries converge within `≤ 3` rounds on average
- **Token Safety:** `0` context-window overflow errors; working RAG context kept compact for 4B accuracy
- **Security:** `0` secrets indexed; all coding/test workflows sandboxed

---

## First-Time Startup, Server Start & External OpenCode Flow

1. **Start PostgreSQL + Run Migrations:**
   - `docker compose up -d` → run DB migrations (`pgvector`, `pg_trgm`, chunk/vector/graph schemas).
2. **Set All Project Paths (`projects.config.json`):**
   ```json
   {
     "projects": [
       {
         "repoId": "express-project",
         "rootPath": "/abs/path/to/Express_Project",
         "branch": "main",
         "autoIndexOnBoot": true
       },
       {
         "repoId": "react-project",
         "rootPath": "/abs/path/to/React_Project",
         "branch": "main",
         "autoIndexOnBoot": true
       }
     ]
   }
   ```
3. **Create RAG Data for All Configured Projects:**
   - Run `npm run index:all` (or start server with `AUTO_INDEX_ON_START=true`) to execute M1 → M2 → M3 → M4 across all configured project paths.
4. **Start Independent RAG Server:**
   - Run `npm run start` → listens on `http://127.0.0.1:3100` (REST API at `/api/*`, MCP server at `/mcp`).
5. **Connect External OpenCode (`opencode.json` in target project or global OpenCode config):**
   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "mcp": {
       "codebase-rag": {
         "type": "remote",
         "url": "http://127.0.0.1:3100/mcp",
         "enabled": true
       }
     }
   }
   ```
   - OpenCode runs inside `Express_Project` or `React_Project` and queries your standalone RAG server via MCP (`search_code`, `find_callers`, `analyze_change_impact`, etc.) whenever codebase context is required.
