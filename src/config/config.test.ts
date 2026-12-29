import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAdHocProject,
  getAutoIndexProjects,
  loadProjectsConfig,
  parseProjectsConfig,
  projectEntrySchema,
} from "./projects";
import {
  DEFAULT_MODEL_PROFILE_ID,
  MODEL_PROFILES,
  QWEN_35_4B_PROFILE,
  resolveModelProfile,
} from "./model-profiles";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-rag-config-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M1 Project Path Registry", () => {
  it("validates required fields and applies defaults", () => {
    const parsed = projectEntrySchema.parse({
      repoId: "express-project",
      rootPath: "/tmp/express",
    });
    expect(parsed).toEqual({
      repoId: "express-project",
      rootPath: "/tmp/express",
      branch: "main",
      autoIndexOnBoot: false,
      excludePatterns: [],
    });

    expect(() =>
      projectEntrySchema.parse({ repoId: "", rootPath: "/tmp/x" }),
    ).toThrow();
    expect(() =>
      projectEntrySchema.parse({ repoId: "bad id", rootPath: "/tmp/x" }),
    ).toThrow();
  });

  it("loads projects config and resolves relative paths", () => {
    const dir = makeTempDir();
    const configPath = path.join(dir, "projects.config.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        projects: [
          {
            repoId: "app",
            rootPath: "./app",
            autoIndexOnBoot: true,
          },
          {
            repoId: "other",
            rootPath: "/absolute/other",
            branch: "dev",
            excludePatterns: ["*.generated.ts"],
          },
        ],
      }),
    );

    const { config } = loadProjectsConfig(configPath);
    expect(config.projects).toHaveLength(2);
    expect(config.projects[0].rootPath).toBe(path.join(dir, "app"));
    expect(config.projects[0].branch).toBe("main");
    expect(getAutoIndexProjects(config).map((p) => p.repoId)).toEqual(["app"]);
    expect(config.projects[1].excludePatterns).toEqual(["*.generated.ts"]);
  });

  it("rejects duplicate repoIds and invalid JSON", () => {
    expect(() =>
      parseProjectsConfig(
        JSON.stringify({
          projects: [
            { repoId: "dup", rootPath: "/a" },
            { repoId: "dup", rootPath: "/b" },
          ],
        }),
      ),
    ).not.toThrow(); // duplicate check happens at load time

    const dir = makeTempDir();
    const configPath = path.join(dir, "projects.config.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        projects: [
          { repoId: "dup", rootPath: "/a" },
          { repoId: "dup", rootPath: "/b" },
        ],
      }),
    );
    expect(() => loadProjectsConfig(configPath)).toThrow(/Duplicate repoId/);

    const badPath = path.join(dir, "bad.json");
    fs.writeFileSync(badPath, "{not json");
    expect(() => loadProjectsConfig(badPath)).toThrow(
      /Invalid projects config/,
    );
  });

  it("loads the repository projects.config.json with three projects", () => {
    const { config } = loadProjectsConfig(
      path.resolve(process.cwd(), "projects.config.json"),
    );
    expect(config.projects.map((p) => p.repoId)).toEqual([
      "express-project",
      "react-project",
      "nextjs-portfolio",
    ]);
    for (const project of config.projects) {
      expect(project.rootPath.startsWith("/")).toBe(true);
      expect(project.branch).toBe("main");
    }
  });

  it("creates an ad-hoc project entry for --path usage", () => {
    const entry = createAdHocProject({ rootPath: "/tmp/My Project" });
    expect(entry.repoId).toBe("my-project");
    expect(entry.branch).toBe("main");
    expect(entry.rootPath).toBe(path.resolve("/tmp/My Project"));
  });
});

describe("M0 configurable LLM model profile", () => {
  it("defines the Qwen 3.5 4B default profile", () => {
    expect(DEFAULT_MODEL_PROFILE_ID).toBe("qwen3.5-4b");
    expect(QWEN_35_4B_PROFILE.model).toBe("qwen3.5:4b");
    expect(QWEN_35_4B_PROFILE.recommendedRagContextTokens).toBeLessThan(
      QWEN_35_4B_PROFILE.maxContextTokens,
    );
    expect(QWEN_35_4B_PROFILE.supportsNativeTools).toBe(true);
    expect(MODEL_PROFILES["qwen3.5-4b"]).toBe(QWEN_35_4B_PROFILE);
  });

  it("resolves profiles by id, model name and provider fallback", () => {
    expect(resolveModelProfile("gpt-4o").provider).toBe("openai");
    expect(resolveModelProfile("qwen3.5:4b").id).toBe("qwen3.5-4b");
    const fallback = resolveModelProfile("custom-local-model", "ollama");
    expect(fallback.model).toBe("custom-local-model");
    expect(fallback.maxContextTokens).toBeGreaterThan(0);
  });
});
