import { describe, expect, it } from "vitest";
import {
  classifyIvrAndBuildPlan,
  MIN_PLAN_SPEECH_INTENTS,
} from "../src/planner/ivr-classify.js";

describe("classifyIvrAndBuildPlan (heuristic)", () => {
  it("classifies AA-style open intent and plans diverse domain + edge phrases", async () => {
    const { classification, testingPlan } = await classifyIvrAndBuildPlan({
      destinationE164: "+15555550100",
      destinationId: "aa",
      basedOnRunId: "run-recon",
      prompts: [
        {
          promptId: "p1",
          runId: "run-recon",
          nodeId: null,
          text: "Thank you for calling American Airlines. Your call may be monitored.",
          normalizedText: "thank you for calling american airlines",
          startMs: 0,
          endMs: 5000,
          promptType: "unknown",
          embeddingRef: null,
        },
        {
          promptId: "p2",
          runId: "run-recon",
          nodeId: null,
          text: "In a few words, please tell me why you are calling. You can say things like change flight, book a new reservation, or flight status.",
          normalizedText:
            "in a few words please tell me why you are calling you can say things like change flight book a new reservation or flight status",
          startMs: 5000,
          endMs: 12000,
          promptType: "speech",
          embeddingRef: null,
        },
      ],
      nodes: [],
      edges: [],
    });
    expect(classification.companyName).toMatch(/American Airlines/i);
    expect(["open_intent", "speech", "hybrid"]).toContain(
      classification.interactionModel,
    );
    expect(testingPlan.items.some((i) => /reservation/i.test(i.value))).toBe(
      true,
    );
    expect(
      testingPlan.items.every((i) => i.value.toLowerCase() !== "billing"),
    ).toBe(true);

    const speech = testingPlan.items.filter((i) => i.action === "SPEECH");
    expect(speech.length).toBeGreaterThanOrEqual(MIN_PLAN_SPEECH_INTENTS);
    expect(speech.some((i) => i.kind === "listed")).toBe(true);
    expect(speech.some((i) => i.kind === "edge_agent")).toBe(true);
    expect(speech.some((i) => i.kind === "edge_gibberish")).toBe(true);
    expect(speech.some((i) => i.kind === "edge_silence")).toBe(true);
    expect(speech.some((i) => i.value === "(silence)")).toBe(true);
  });

  it("still builds a diverse plan for an unknown business type", async () => {
    const { classification, testingPlan } = await classifyIvrAndBuildPlan({
      destinationE164: "+15551234567",
      destinationId: "unknown-biz",
      basedOnRunId: "run-recon-2",
      prompts: [
        {
          promptId: "p1",
          runId: "run-recon-2",
          nodeId: null,
          text: "Thanks for calling. How can I help you today?",
          normalizedText: "thanks for calling how can i help you today",
          startMs: 0,
          endMs: 4000,
          promptType: "speech",
          embeddingRef: null,
        },
      ],
      nodes: [],
      edges: [],
    });
    expect(classification.businessType).toBeTruthy();
    const speech = testingPlan.items.filter((i) => i.action === "SPEECH");
    expect(speech.length).toBeGreaterThanOrEqual(MIN_PLAN_SPEECH_INTENTS);
    expect(speech.some((i) => i.kind === "edge_agent")).toBe(true);
    expect(speech.some((i) => i.kind === "edge_unsupported")).toBe(true);
  });
});
