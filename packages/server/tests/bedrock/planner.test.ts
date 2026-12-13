import { describe, expect, it, vi } from "vitest";
import { BedrockPlannerAI } from "../../src/adapters/bedrock/planner.js";
import type { MagellanBedrockClient } from "../../src/adapters/bedrock/client.js";

function mockClient(
  text: string,
): MagellanBedrockClient {
  return {
    converse: vi.fn(async () => ({
      output: {
        message: {
          role: "assistant" as const,
          content: [{ text }],
        },
      },
      stopReason: "end_turn" as const,
      $metadata: {},
    })),
    invokeModel: vi.fn(),
  };
}

describe("BedrockPlannerAI", () => {
  it("parses structured planner decision and does not send temperature", async () => {
    const decision = {
      classification: "dtmf",
      promptKind: "dtmf_menu",
      nextDigits: "1",
      nextSay: null,
      hangup: false,
      rationale: "Press 1 for balance",
      terminal: false,
    };
    const client = mockClient(JSON.stringify(decision));
    const planner = new BedrockPlannerAI(client, {
      plannerModelId: "us.amazon.ergo-1.0",
      maxTokens: 8192,
      timeoutMs: 5000,
      maxRetries: 1,
    });

    const result = await planner.decide({
      runId: "r1",
      mode: "adaptive",
      phase: "dtmf",
      promptText: "Press 1 for balance. Press 2 for transfers.",
      recentTranscript: [],
      depth: 0,
      visitedNodeIds: [],
      allowedDigits: ["1", "2"],
      maxDepth: 6,
    });

    expect(result.nextDigits).toBe("1");
    expect(result.classification).toBe("dtmf");
    const call = vi.mocked(client.converse).mock.calls[0]?.[0];
    expect(call?.modelId).toBe("us.amazon.ergo-1.0");
    expect(call?.inferenceConfig).toEqual({ maxTokens: 8192 });
    expect(
      (call?.inferenceConfig as { temperature?: number } | undefined)
        ?.temperature,
    ).toBeUndefined();
    expect(call?.outputConfig?.textFormat?.type).toBe("json_schema");
    const schema = call?.outputConfig?.textFormat?.structure?.jsonSchema?.schema;
    expect(typeof schema).toBe("string");
  });

  it("parses branch proposals", async () => {
    const client = mockClient(
      JSON.stringify({
        branches: [
          {
            fromNodeId: "n1",
            action: "DTMF",
            value: "2",
            rationale: "Unexplored",
          },
        ],
      }),
    );
    const planner = new BedrockPlannerAI(client, {
      plannerModelId: "us.amazon.ergo-1.0",
      maxTokens: 8192,
      timeoutMs: 5000,
      maxRetries: 0,
    });
    const branches = await planner.proposeUnexploredBranches({
      runId: "r1",
      nodes: [
        {
          nodeId: "n1",
          label: "Press 2",
          promptType: "dtmf",
          isTerminal: false,
        },
      ],
      edges: [],
    });
    expect(branches).toHaveLength(1);
    expect(branches[0]?.value).toBe("2");
  });
});
