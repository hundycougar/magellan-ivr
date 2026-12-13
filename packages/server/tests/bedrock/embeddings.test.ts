import { describe, expect, it, vi } from "vitest";
import { BedrockEmbeddings } from "../../src/adapters/bedrock/embeddings.js";
import type { MagellanBedrockClient } from "../../src/adapters/bedrock/client.js";

describe("BedrockEmbeddings", () => {
  it("invokes Titan and returns 1024-dim vectors", async () => {
    const vector = Array.from({ length: 1024 }, (_, i) => i / 1024);
    const client: MagellanBedrockClient = {
      converse: vi.fn(),
      invokeModel: vi.fn(async () => ({
        body: new TextEncoder().encode(
          JSON.stringify({ embedding: vector }),
        ),
        contentType: "application/json",
        $metadata: {},
      })),
    };
    const embeddings = new BedrockEmbeddings(client, {
      embeddingModelId: "amazon.titan-embed-text-v2:0",
      embeddingDimensions: 1024,
      timeoutMs: 5000,
      maxRetries: 0,
    });
    const [vec] = await embeddings.embed(["hello"]);
    expect(vec).toHaveLength(1024);
    const call = vi.mocked(client.invokeModel).mock.calls[0]?.[0];
    expect(call?.modelId).toBe("amazon.titan-embed-text-v2:0");
    const body = JSON.parse(new TextDecoder().decode(call?.body as Uint8Array));
    expect(body.dimensions).toBe(1024);
    expect(body.normalize).toBe(true);
  });

  it("computes cosine similarity", () => {
    const embeddings = new BedrockEmbeddings(
      { converse: vi.fn(), invokeModel: vi.fn() },
      {
        embeddingModelId: "amazon.titan-embed-text-v2:0",
        embeddingDimensions: 1024,
        timeoutMs: 1000,
        maxRetries: 0,
      },
    );
    expect(embeddings.cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
  });
});
