import { describe, expect, it } from "vitest";
import { healthCheck } from "./index";

describe("healthCheck", () => {
  it("returns the service health status", async () => {
    await expect(healthCheck()).resolves.toEqual({
      status: "ok",
      service: "ai-rag",
      version: "0.1.0",
      environment: expect.any(String),
    });
  });
});
