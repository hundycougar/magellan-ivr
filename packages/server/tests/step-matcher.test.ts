import { describe, expect, it } from "vitest";
import { matchExpectedPrompt } from "../src/planner/step-matcher.js";

describe("matchExpectedPrompt", () => {
  it("matches normalized equality", () => {
    expect(
      matchExpectedPrompt({
        expectedHint: "Press 1 for Sales!",
        observedText: "press 1 for sales",
      }),
    ).toBe("matched");
  });

  it("mismatches when text and embedding diverge", () => {
    expect(
      matchExpectedPrompt({
        expectedHint: "Press 1 for sales",
        observedText: "All circuits are busy",
        cosineSimilarity: 0.1,
      }),
    ).toBe("mismatch");
  });
});
