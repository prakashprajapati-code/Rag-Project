import { afterEach, describe, expect, it, vi } from "vitest";
import { OllamaOpenAIEmbeddingProvider } from "./ollama-openai-provider";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("OllamaOpenAIEmbeddingProvider", () => {
  it("appends /embeddings when the base URL already ends with /v1", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [{ embedding: [1, 2, 3] }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OllamaOpenAIEmbeddingProvider(
      "https://example.test/v1",
      "qwen3-embedding:0.6b",
    );
    await expect(provider.embed("hello")).resolves.toEqual([1, 2, 3]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://example.test/v1/embeddings",
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      model: "qwen3-embedding:0.6b",
      input: ["hello"],
    });
  });

  it("adds /v1/embeddings when the base URL has no /v1", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [{ embedding: [1, 2] }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OllamaOpenAIEmbeddingProvider(
      "http://localhost:11434/",
      "nomic-embed-text",
    );
    await provider.embed("hello");

    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://localhost:11434/v1/embeddings",
    );
  });

  it("sends a batch in one request and parses all vectors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [{ embedding: [1, 2] }, { embedding: [3, 4] }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OllamaOpenAIEmbeddingProvider(
      "https://example.test/v1",
      "qwen3-embedding:0.6b",
    );
    await expect(provider.embedBatch(["a", "b"])).resolves.toEqual([
      [1, 2],
      [3, 4],
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).input).toEqual(
      ["a", "b"],
    );
  });

  it("parses Ollama native embeddings responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          model: "qwen3-embedding:0.6b",
          embeddings: [[5, 6]],
        }),
      ),
    );

    const provider = new OllamaOpenAIEmbeddingProvider(
      "https://example.test/v1",
      "qwen3-embedding:0.6b",
    );
    await expect(provider.embed("hello")).resolves.toEqual([5, 6]);
  });

  it("updates dimensions from the returned vectors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          data: [{ embedding: Array.from({ length: 1024 }, () => 0.1) }],
        }),
      ),
    );

    const provider = new OllamaOpenAIEmbeddingProvider(
      "https://example.test/v1",
      "qwen3-embedding:0.6b",
    );
    expect(provider.dimensions).toBe(1024);
    await provider.embed("hello");
    expect(provider.dimensions).toBe(1024);
  });

  it("throws with status and body when the API fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("404 page not found", { status: 404 })),
    );

    const provider = new OllamaOpenAIEmbeddingProvider(
      "https://example.test/v1",
      "qwen3-embedding:0.6b",
    );
    await expect(provider.embed("hello")).rejects.toThrow(
      "Embedding API error 404: 404 page not found",
    );
  });

  it("throws on malformed response shapes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ foo: 1 })));

    const provider = new OllamaOpenAIEmbeddingProvider(
      "https://example.test/v1",
      "qwen3-embedding:0.6b",
    );
    await expect(provider.embed("hello")).rejects.toThrow(
      "Invalid embedding response format",
    );
  });
});
