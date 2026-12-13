import { describe, expect, it } from "vitest";
import type { TestingPlan } from "@magellan/core";
import {
  discoverFollowUpIntents,
  isSilenceProbe,
  mergeTestingPlanWithFrontier,
  testingPlanToFrontierTargets,
  updateTestingPlanAfterRun,
} from "../src/plans/testing-plan.js";

function samplePlan(): TestingPlan {
  return {
    planId: "plan-1",
    destinationId: "dest-1",
    basedOnRunId: "run-1",
    classification: {
      interactionModel: "open_intent",
      businessType: "airline",
      companyName: "American Airlines",
      languages: ["en"],
      behaviors: {
        hasRepeatCue: false,
        hasTimeoutCue: true,
        hasAgentEscape: true,
        notes: "",
      },
      rationale: "test",
      classifiedAt: new Date().toISOString(),
    },
    items: [
      {
        itemId: "i1",
        action: "SPEECH",
        value: "reservations",
        rationale: "Try reservations",
        status: "pending",
        priority: 10,
        kind: "core",
      },
      {
        itemId: "i2",
        action: "SPEECH",
        value: "flight status",
        rationale: "Try flight status",
        status: "pending",
        priority: 20,
        kind: "listed",
      },
    ],
    updatedAt: new Date().toISOString(),
  };
}

describe("testing plan crawl helpers", () => {
  it("converts pending items to frontier targets", () => {
    const targets = testingPlanToFrontierTargets(samplePlan());
    expect(targets).toHaveLength(2);
    expect(targets[0]!.digit).toBe("say:reservations");
    expect(targets[0]!.pathSteps?.[0]).toEqual({
      action: "SPEECH",
      value: "reservations",
    });
  });

  it("prefers testing plan over empty frontier", () => {
    const merged = mergeTestingPlanWithFrontier(samplePlan(), [], []);
    expect(merged.map((t) => t.digit)).toEqual([
      "say:reservations",
      "say:flight status",
    ]);
  });

  it("marks executed speech item succeeded after crawl", () => {
    const updated = updateTestingPlanAfterRun({
      plan: samplePlan(),
      steps: [
        {
          stepId: "s1",
          stepListId: "sl",
          index: 0,
          action: "say",
          value: "reservations",
          expectedPromptHint: null,
          observedPromptId: null,
          status: "matched",
          startedAt: null,
          endedAt: null,
          rationale: null,
        },
        {
          stepId: "s2",
          stepListId: "sl",
          index: 1,
          action: "hangup",
          value: null,
          expectedPromptHint: null,
          observedPromptId: null,
          status: "matched",
          startedAt: null,
          endedAt: null,
          rationale: null,
        },
      ],
      nodes: [],
      edges: [],
      runStatus: "completed",
    });
    const res = updated.items.find((i) => i.value === "reservations");
    expect(res?.status).toBe("succeeded");
    expect(
      updated.items.find((i) => i.value === "flight status")?.status,
    ).toBe("pending");
  });

  it("grows the plan with follow-up intents from branch prompts", () => {
    const updated = updateTestingPlanAfterRun({
      plan: samplePlan(),
      steps: [
        {
          stepId: "s1",
          stepListId: "sl",
          index: 0,
          action: "say",
          value: "flight status",
          expectedPromptHint: null,
          observedPromptId: null,
          status: "matched",
          startedAt: null,
          endedAt: null,
          rationale: null,
        },
        {
          stepId: "s2",
          stepListId: "sl",
          index: 1,
          action: "hangup",
          value: null,
          expectedPromptHint: null,
          observedPromptId: null,
          status: "matched",
          startedAt: null,
          endedAt: null,
          rationale: null,
        },
      ],
      nodes: [],
      edges: [],
      runStatus: "completed",
      promptTexts: [
        "Okay. Please say your flight number.",
        "You can also say things like change flight or speak to an agent.",
      ],
    });
    expect(
      updated.items.some(
        (i) => i.kind === "follow_up" && /one two three/i.test(i.value),
      ),
    ).toBe(true);
    expect(
      updated.items.some(
        (i) =>
          i.kind === "follow_up" &&
          /change flight/i.test(i.value) &&
          (i.pathSteps?.length ?? 0) >= 2,
      ),
    ).toBe(true);
  });

  it("discovers flight-number follow-ups from prompt text", () => {
    const fus = discoverFollowUpIntents(
      ["Please say your flight number so I can look it up."],
      [{ action: "SPEECH", value: "flight status" }],
    );
    expect(fus.some((f) => /one two three/i.test(f.value))).toBe(true);
    expect(fus[0]!.pathSteps).toHaveLength(2);
  });

  it("recognizes silence probes", () => {
    expect(isSilenceProbe("(silence)")).toBe(true);
    expect(isSilenceProbe(" (Silence) ")).toBe(true);
    expect(isSilenceProbe("speak to an agent")).toBe(false);
  });
});
