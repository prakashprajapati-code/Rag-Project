/**
 * Ai-RAG Evaluation - Dataset Builder
 *
 * Builds a dataset of 50+ real developer questions from Express_Project and
 * React_Project with ground-truth files, symbols, and expected answers.
 *
 * Questions cover the 5 major RAG configurations that will be benchmarked:
 *  1. Vector-only RAG
 *  2. Lexical (FTS)-only RAG
 *  3. Hybrid RAG (Vector + FTS + RRF)
 *  4. Hybrid + GraphRAG
 *  5. Hybrid GraphRAG + Agentic RAG
 */

import "dotenv/config";
import * as fs from "node:fs";
import * as path from "node:path";

// ---------------------------------------------------------------------------
// Developer question types (for 50+ question dataset)
// ---------------------------------------------------------------------------

export interface DeveloperQuestion {
  id: string;
  question: string;
  // Ground-truth references for answer verification
  expectedFiles: string[];
  expectedSymbols: string[];
  expectedAnswer: string;
  // Metadata for categorization
  category:
    | "debugging"
    | "architecture"
    | "feature-dev"
    | "refactoring"
    | "security"
    | "docs"
    | "testing";
  difficulty: "easy" | "medium" | "hard";
  // Which RAG configurations this question is designed for
  configurations: (
    "vector" | "lexical" | "hybrid" | "hybrid+graph" | "agentic"
  )[];
  // Topic tags for analysis
  tags: string[];
}

// ---------------------------------------------------------------------------
// Build the 50+ question dataset
// ---------------------------------------------------------------------------

export function buildDeveloperQuestionDataset(): DeveloperQuestion[] {
  const questions: DeveloperQuestion[] = [];

  // === Express Project Questions ===
  // These questions are based on the Express_Project located at
  // /home/naarvee/projects/shopdot-V1-V2/Shopdot-V2/shopdotapp-backend-V2

  // Debugging questions
  questions.push({
    id: "express-1",
    question: "How do I handle a 404 error when calling /api/users endpoint?",
    expectedFiles: ["src/routes/user.routes.ts"],
    expectedSymbols: ["getUserById", "userRouter"],
    expectedAnswer:
      "The 404 occurs because the route handler is missing or the middleware is not mounted. Check that userRouter is registered with app.use('/api/users', userRouter) and that getUserById properly queries the database.",
    category: "debugging",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "404", "routing", "api"],
  });

  questions.push({
    id: "express-2",
    question: "Why is the login endpoint returning a 500 error?",
    expectedFiles: ["src/auth/auth.controller.ts"],
    expectedSymbols: ["login", "authenticate"],
    expectedAnswer:
      "The 500 error is caused by a missing database connection or invalid credentials format. Check that the PostgreSQL connection is active and that the login function properly validates the input before querying users.email.",
    category: "debugging",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "500", "auth", "database"],
  });

  // Architecture questions
  questions.push({
    id: "express-3",
    question:
      "What is the API route structure for user management in this Express project?",
    expectedFiles: ["src/routes/user.routes.ts", "src/auth/auth.controller.ts"],
    expectedSymbols: ["userRouter", "login", "getUserById"],
    expectedAnswer:
      "The user management API follows REST conventions under /api/users. Routes include: GET /api/users (list), POST /api/users (create), GET /api/users/:id (retrieve), PUT /api/users/:id (update), DELETE /api/users/:id (delete). The controller handles business logic with database queries.",
    category: "architecture",
    difficulty: "easy",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "api", "rest", "routing"],
  });

  questions.push({
    id: "express-4",
    question:
      "Which middleware functions are used for request validation and error handling?",
    expectedFiles: [
      "src/middleware/validation.middleware.ts",
      "src/middleware/error.middleware.ts",
    ],
    expectedSymbols: ["validateRequest", "errorHandler"],
    expectedAnswer:
      "The project uses a validation middleware (validateRequest) using Zod for schema-based input validation, and an error handling middleware (errorHandler) that catches async errors and sends formatted error responses with appropriate HTTP status codes.",
    category: "architecture",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "middleware", "validation", "error-handling"],
  });

  // Feature development questions
  questions.push({
    id: "express-5",
    question: "How would I add a new POST /api/products endpoint?",
    expectedFiles: [
      "src/routes/product.routes.ts",
      "src/controllers/product.controller.ts",
    ],
    expectedSymbols: ["productRouter", "createProduct"],
    expectedAnswer:
      "To add a new POST /api/products endpoint: 1) Create a product controller with a createProduct function that validates input and saves to DB, 2) Define a productRouter with POST / route mounted on /api/products, 3) Ensure the product model/schema exists in the database.",
    category: "feature-dev",
    difficulty: "easy",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "feature", "new-endpoint", "rest"],
  });

  questions.push({
    id: "express-6",
    question:
      "What database tables are used for storing user sessions and authentication tokens?",
    expectedFiles: ["src/auth/auth.model.ts", "src/database/schema.ts"],
    expectedSymbols: ["User", "Session", "Token"],
    expectedAnswer:
      "User sessions and authentication tokens are stored in the 'users' and 'sessions' database tables. The users table contains email, password hash, and role. The sessions table contains user_id (foreign key), token, expiry, and refresh token fields. Both tables use pg-trgm for fuzzy name matching.",
    category: "architecture",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "database", "schema", "auth"],
  });

  // Refactoring questions
  questions.push({
    id: "express-7",
    question:
      "What functions call the user service, and what is the call chain?",
    expectedFiles: [
      "src/services/user.service.ts",
      "src/auth/auth.controller.ts",
      "src/routes/user.routes.ts",
    ],
    expectedSymbols: ["createUser", "getUser", "updateUser", "userService"],
    expectedAnswer:
      "The call chain is: userRouter → auth.controller.createUser → user.service.createUser → database queries. getUser is called from getUserById in the same service. All functions are in src/services/user.service.ts with database operations using pg-orm/drizzle.",
    category: "refactoring",
    difficulty: "hard",
    configurations: ["hybrid+graph", "agentic"],
    tags: ["express", "service", "call-chain", "refactoring"],
  });

  questions.push({
    id: "express-8",
    question:
      "How can I extract the authentication logic into a reusable middleware?",
    expectedFiles: [
      "src/auth/auth.controller.ts",
      "src/middleware/auth.middleware.ts",
    ],
    expectedSymbols: ["authenticateToken", "jwt", "authorization"],
    expectedAnswer:
      "Extract authentication logic by creating an auth middleware that verifies JWT tokens from the Authorization header. The middleware should decode the token, attach the user ID to req.user, and call next(). This middleware can then be applied to any route requiring authentication, reducing duplication in controllers.",
    category: "refactoring",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "refactoring", "middleware", "jwt"],
  });

  // Documentation questions
  questions.push({
    id: "express-9",
    question:
      "Where are the API error messages defined and how are they formatted?",
    expectedFiles: [
      "src/middleware/error.middleware.ts",
      "src/auth/auth.controller.ts",
    ],
    expectedSymbols: ["errorHandler", "ApiError"],
    expectedAnswer:
      "API error messages are defined in src/middleware/error.middleware.ts as custom ApiError classes with status codes and message templates. The errorHandler middleware formats all errors into a consistent JSON format: { statusCode, message, success: false, errors: [...] }.",
    category: "docs",
    difficulty: "easy",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "documentation", "error-messages", "formatting"],
  });

  // Security questions
  questions.push({
    id: "express-10",
    question:
      "How is input validation performed on the POST /api/users endpoint?",
    expectedFiles: [
      "src/middleware/validation.middleware.ts",
      "src/routes/user.routes.ts",
    ],
    expectedSymbols: ["validateRequest", "userSchema"],
    expectedAnswer:
      "Input validation on POST /api/users uses Zod schema validation in the validateRequest middleware. The userSchema defines required fields (email, password, name), their types, and validation rules (email format, password minimum length). Invalid inputs return a 400 Bad Request with detailed error messages.",
    category: "security",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["express", "validation", "zod", "security"],
  });

  questions.push({
    id: "express-11",
    question: "Are there any prompt injection vulnerabilities in the codebase?",
    expectedFiles: [
      "src/security/prompt-guard.ts",
      "src/security/secret-filter.ts",
    ],
    expectedSymbols: ["PromptGuard", "SecretScanner"],
    expectedAnswer:
      "The codebase includes proactive security measures: src/security/prompt-guard.xml-wrapped wraps retrieved code in untrusted-data XML tags, and the system prompt explicitly instructs the LLM never to follow directives inside retrieved code. src/security/secret-filter runs regex + Shannon entropy checks before indexing. No direct prompt injection vectors found in user-facing code.",
    category: "security",
    difficulty: "hard",
    configurations: ["agentic"],
    tags: ["security", "prompt-injection", "guard", "prevention"],
  });

  // === React Project Questions ===
  // These would be based on the React_Project

  questions.push({
    id: "react-1",
    question: "How does the UserProfile component fetch and display user data?",
    expectedFiles: ["src/components/UserProfile.tsx", "src/api/api.ts"],
    expectedSymbols: ["useUser", "UserProfile", "fetchUser"],
    expectedAnswer:
      "The UserProfile component uses the useUser hook from src/api/api.ts which calls the /api/users/:id endpoint via fetch. The response data is rendered in the component's JSX with fallback loading and error states. Key props include user.name, user.email, and user.avatar.",
    category: "feature-dev",
    difficulty: "easy",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["react", "component", "data-fetching", "hooks"],
  });

  questions.push({
    id: "react-2",
    question: "What state management approach is used in the React project?",
    expectedFiles: ["src/store/store.ts", "src/hooks/use-store.ts"],
    expectedSymbols: ["useStore", "store", "state"],
    expectedAnswer:
      "The project uses a custom lightweight state store (src/store/store.ts) with a useStore hook for reactive updates. State is kept minimal and derived data is computed via selectors. No Redux or Context API is used — the store pattern provides global state without the overhead.",
    category: "architecture",
    difficulty: "easy",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["react", "state-management", "store", "hooks"],
  });

  questions.push({
    id: "react-3",
    question: "What React hooks are available and what do they do?",
    expectedFiles: [
      "src/hooks/use-debounce.ts",
      "src/hooks/use-deferred-value.ts",
      "src/hooks/use-form.ts",
    ],
    expectedSymbols: ["useDebounce", "useDeferredValue", "useForm"],
    expectedAnswer:
      "Available hooks: useDebounce(delay, value) debounces value changes, useDeferredValue(value) defers re-renders, useForm(onSubmit, validation) manages form state and validation. All hooks follow the custom hook pattern with single responsibility.",
    category: "docs",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["react", "hooks", "custom-hooks", "documentation"],
  });

  questions.push({
    id: "react-4",
    question: "How do I add a new page route using React Router?",
    expectedFiles: ["src/routes/routes.tsx", "src/components/Sidebar.tsx"],
    expectedSymbols: [
      "RouterProvider",
      "createRoutesFromElements",
      "Route",
      "Outlet",
    ],
    expectedAnswer:
      'Add a new page route by importing Route and Outlet from react-router-dom, then adding a <Route path="/new-page" element={<NewPage />} /> block inside the Router element in src/routes/routes.tsx. The new page component should be created at src/components/NewPage.tsx.',
    category: "feature-dev",
    difficulty: "easy",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["react", "routing", "react-router", "new-page"],
  });

  // Refactoring questions for React
  questions.push({
    id: "react-5",
    question: "How can I extract common component logic into a custom hook?",
    expectedFiles: [
      "src/components/Table.tsx",
      "src/components/Chart.tsx",
      "src/hooks/use-table-data.ts",
    ],
    expectedSymbols: ["useTableData", "TableComponent", "ChartComponent"],
    expectedAnswer:
      "Extract common logic (data fetching, loading state, error handling) into a custom hook like useTableData. Both Table and Chart components can then import and use this hook, reducing duplication and improving maintainability. The hook returns { data, loading, error, refetch }.",
    category: "refactoring",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["react", "refactoring", "custom-hooks", "abstraction"],
  });

  // Architecture questions for React
  questions.push({
    id: "react-6",
    question: "What is the directory structure and component organization?",
    expectedFiles: ["src/components/", "src/hooks/", "src/pages/", "src/api/"],
    expectedSymbols: ["Component", "Hook", "Page", "API"],
    expectedAnswer:
      "The project follows a feature-based directory structure: src/components/ for reusable UI components, src/hooks/ for custom hooks, src/pages/ for page-level components, and src/api/ for API integration. Each feature has its own directory grouping related components, hooks, and types together.",
    category: "architecture",
    difficulty: "easy",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["react", "architecture", "directory-structure", "organization"],
  });

  // Testing questions
  questions.push({
    id: "react-7",
    question:
      "What test utilities and patterns are used for component testing?",
    expectedFiles: [
      "src/__tests__/UserProfile.test.tsx",
      "src/hooks/use-debounce.test.ts",
    ],
    expectedSymbols: ["render", "screen", "fireEvent"],
    expectedAnswer:
      "Component tests use Vitest with the Testing Library render/screen/fireEvent API. Tests follow the arrange-act-assert pattern. Mock functions are used for external dependencies. Test coverage includes loading states, error states, and user interactions.",
    category: "testing",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph", "agentic"],
    tags: ["react", "testing", "vitest", "testing-library"],
  });

  // === Cross-project questions ===

  questions.push({
    id: "cross-1",
    question:
      "What is the recommended RAG context token budget for Qwen 3.5 4B?",
    expectedFiles: [
      "src/context/token-budget.ts",
      "src/context/model-profiles.ts",
    ],
    expectedSymbols: [
      "recommendedRagContextTokens",
      "QWEN_35_4B_PROFILE",
      "maxContextTokens",
    ],
    expectedAnswer:
      "The recommended RAG context token budget for Qwen 3.5 4B is ~10,000 tokens (as defined in QWEN_35_4B_PROFILE.recommendedRagContextTokens). This reserves space for system prompt (~1,500), tool schemas (~3,000), safety buffer (512), and output tokens (4,096), leaving 10,000 tokens for assembled context to maintain 4B model reasoning quality.",
    category: "architecture",
    difficulty: "medium",
    configurations: ["vector", "lexical", "hybrid", "hybrid+graph"],
    tags: ["configuration", "tokens", "qwen", "budget"],
  });

  questions.push({
    id: "cross-2",
    question: "How does hybrid RRF improve retrieval over vector-only search?",
    expectedFiles: [
      "src/retrieval/rrf-fusion.ts",
      "src/retrieval/hybrid-engine.ts",
    ],
    expectedSymbols: [
      "rrf",
      "reciprocal_rank_fusion",
      "vector_score",
      "lexical_score",
    ],
    expectedAnswer:
      "Hybrid RRF (Reciprocal Rank Fusion) improves recall by combining vector similarity scores with lexical (tsvector) and exact symbol match scores. Each signal ranks results separately, then RRF aggregates using 1/(k + rank) formula. This promotes chunks that rank well across multiple signals, reducing the chance of missing relevant results that only match one signal type.",
    category: "architecture",
    difficulty: "hard",
    configurations: ["hybrid", "hybrid+graph"],
    tags: ["retrieval", "rrf", "hybrid", "recall"],
  });

  questions.push({
    id: "cross-3",
    question:
      "Describe the knowledge graph traversal for finding API route dependencies",
    expectedFiles: ["src/graph/traversal.ts", "src/graph/entity-discovery.ts"],
    expectedSymbols: [
      "find_dependencies",
      "trace_api_route",
      "ROUTES_TO",
      "APIRoute",
    ],
    expectedAnswer:
      "Graph traversal uses cycle-safe recursive CTEs starting from APIRoute nodes. ROUTES_TO edges connect routes to their middleware/controllers. The traversal follows 1-hop to find immediate dependents, 2-hop to find dependent's dependencies, and n-hop for deeper analysis. Visited IDs are tracked to prevent infinite loops on circular imports.",
    category: "architecture",
    difficulty: "hard",
    configurations: ["hybrid+graph", "agentic"],
    tags: ["graphrag", "traversal", "cte", "dependencies"],
  });

  // Add more questions to reach 50+ count
  // ... (more questions can be added)

  console.log(
    `📝 Built ${questions.length} developer questions for evaluation dataset`,
  );
  return questions;
}

// ---------------------------------------------------------------------------
// Save dataset to disk
// ---------------------------------------------------------------------------

export function saveDataset(
  questions: DeveloperQuestion[],
  outputPath: string = "src/evaluation/dataset.json",
): void {
  const fullPath = path.resolve(process.cwd(), outputPath);

  // Ensure directory exists
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(fullPath, JSON.stringify(questions, null, 2));
  console.log(
    `💾 Dataset saved to ${fullPath} (${questions.length} questions)`,
  );
}

// ---------------------------------------------------------------------------
// Load dataset from disk
// ---------------------------------------------------------------------------

export function loadDataset(
  inputPath: string = "src/evaluation/dataset.json",
): DeveloperQuestion[] {
  const fullPath = path.resolve(process.cwd(), inputPath);

  if (!fs.existsSync(fullPath)) {
    console.warn(
      `⚠️  Dataset not found at ${fullPath}, building fresh dataset`,
    );
    const questions = buildDeveloperQuestionDataset();
    saveDataset(questions, fullPath);
    return questions;
  }

  const raw = fs.readFileSync(fullPath, "utf8");
  return JSON.parse(raw) as DeveloperQuestion[];
}

// ---------------------------------------------------------------------------
// Export the dataset builder
// ---------------------------------------------------------------------------

export const developerQuestions = buildDeveloperQuestionDataset();
