import { describe, expect, it, vi } from "vitest";
import { BedrockSemanticJudge } from "../../src/adapters/bedrock/judge.js";
import type { MagellanBedrockClient } from "../../src/adapters/bedrock/client.js";

describe("BedrockSemanticJudge", () => {
  it("short-circuits exact normalized match", async () => {
    const client: MagellanBedrockClient = {
      converse: vi.fn(),
      invokeModel: vi.fn(),
    };
    const judge = new BedrockSemanticJudge(client, {
      judgeModelId: "us.amazon.ergo-1.0",
      maxTokens: 8192,
      timeoutMs: 5000,
      maxRetries: 0,
    });
    const result = await judge.judge({
      baselineText: "Press 1 for Sales!",
      currentText: "press 1 for sales",
      cosineSimilarity: 0.5,
    });
    expect(result.radicallyDifferent).toBe(false);
    expect(client.converse).not.toHaveBeenCalled();
  });

  it("parses structured verdict without temperature", async () => {
    const client: MagellanBedrockClient = {
      converse: vi.fn(async () => ({
        output: {
          message: {
            role: "assistant" as const,
            content: [
              {
                text: JSON.stringify({
                  radicallyDifferent: true,
                  rationale: "Different menu options",
                }),
              },
            ],
          },
        },
        stopReason: "end_turn" as const,
        $metadata: {},
      })),
      invokeModel: vi.fn(),
    };
    const judge = new BedrockSemanticJudge(client, {
      judgeModelId: "us.amazon.ergo-1.0",
      maxTokens: 8192,
      timeoutMs: 5000,
      maxRetries: 0,
    });
    const result = await judge.judge({
      baselineText: "Press 1 for sales",
      currentText: "All circuits are busy. Goodbye.",
      cosineSimilarity: 0.1,
    });
    expect(result.radicallyDifferent).toBe(true);
    const call = vi.mocked(client.converse).mock.calls[0]?.[0];
    expect(call?.inferenceConfig).toEqual({ maxTokens: 8192 });
    expect(
      (call?.inferenceConfig as { temperature?: number } | undefined)
        ?.temperature,
    ).toBeUndefined();
  });
});
