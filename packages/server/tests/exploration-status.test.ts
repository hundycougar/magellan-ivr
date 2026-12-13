import { describe, expect, it } from "vitest";
import type { DestinationMenuTree, TestingPlan } from "@magellan/core";
import { computeExplorationStatus } from "../src/plans/exploration-status.js";

function treeWithPlan(items: TestingPlan["items"]): DestinationMenuTree {
  return {
    destinationId: "plus15555550100",
    updatedAt: new Date().toISOString(),
    sourceRunIds: [],
    nodes: [],
    edges: [],
    coverage: { exploredOptions: 0, totalOptions: 0 },
    testingPlan: {
      planId: "plan-1",
      destinationId: "plus15555550100",
      basedOnRunId: "run-1",
      classification: {
        interactionModel: "open_intent",
        businessType: "airline",
        companyName: "American Airlines",
        languages: ["en"],
        behaviors: {
          hasRepeatCue: false,
          hasTimeoutCue: true,
          hasAgentEscape: false,
          notes: "",
        },
        rationale: "test",
        classifiedAt: new Date().toISOString(),
      },
      items,
      updatedAt: new Date().toISOString(),
    },
  };
}

describe("computeExplorationStatus", () => {
  it("marks incomplete when a plan intent is still pending", () => {
    const status = computeExplorationStatus({
      destinationId: "plus15555550100",
      tree: treeWithPlan([
        {
          itemId: "a",
          action: "SPEECH",
          value: "flight status",
          rationale: "listed",
          status: "succeeded",
          priority: 1,
          kind: "listed",
        },
        {
          itemId: "b",
          action: "SPEECH",
          value: "one two three",
          rationale: "follow-up",
          status: "pending",
          priority: 50,
          kind: "follow_up",
        },
      ]),
      plans: [],
    });
    expect(status.complete).toBe(false);
    expect(status.banner).toBe("incomplete");
    expect(status.remaining).toBe(1);
    expect(status.nextSteps[0]?.value).toBe("one two three");
  });

  it("marks complete when all plan intents are terminal", () => {
    const status = computeExplorationStatus({
      destinationId: "plus15555550100",
      tree: treeWithPlan([
        {
          itemId: "a",
          action: "SPEECH",
          value: "flight status",
          rationale: "ok",
          status: "succeeded",
          priority: 1,
        },
        {
          itemId: "b",
          action: "SPEECH",
          value: "change flight",
          rationale: "failed once",
          status: "failed",
          priority: 2,
        },
        {
          itemId: "c",
          action: "SPEECH",
          value: "billing",
          rationale: "dead",
          status: "dead_end",
          priority: 3,
        },
      ]),
      plans: [
        {
          planId: "p1",
          destinationId: "plus15555550100",
          basedOnRunId: "r1",
          proposedBranches: [],
          stepList: [],
          status: "queued",
          queuedRunId: "r2",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    expect(status.complete).toBe(true);
    expect(status.banner).toBe("complete");
    expect(status.remaining).toBe(0);
    expect(status.deadEnds).toBe(1);
    expect(status.failed).toBe(1);
    expect(status.staleQueuedPlans).toBe(1);
  });
});
