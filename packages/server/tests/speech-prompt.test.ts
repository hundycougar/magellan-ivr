import { describe, expect, it } from "vitest";
import {
  analyzeIvrMenuPrompt,
  decideMenuAction,
  extractSpeechOptions,
  looksLikeSpeechPrompt,
} from "../src/planner/menu-prompt.js";

describe("directed speech prompt parsing", () => {
  it("extracts say billing / say support keywords", () => {
    const text =
      "Please say billing or say support. You can also say cancel to hang up.";
    const opts = extractSpeechOptions(text);
    expect(opts.map((o) => o.phrase)).toEqual(
      expect.arrayContaining(["billing", "support", "cancel"]),
    );
    const analysis = analyzeIvrMenuPrompt(text);
    expect(analysis.speechPrompt).toBe(true);
    expect(analysis.speechOptions.length).toBeGreaterThanOrEqual(2);
    const action = decideMenuAction(analysis, "en", new Set());
    expect(action.kind).toBe("say");
    if (action.kind === "say") {
      expect(action.phrase).toMatch(/billing|support|cancel/);
    }
  });

  it("treats open-ended 'in a few words' as speech and defers to LLM (no hard-coded say)", () => {
    const text =
      "In a few words, tell me why you're calling today.";
    expect(looksLikeSpeechPrompt(text)).toBe(true);
    const analysis = analyzeIvrMenuPrompt(text);
    expect(analysis.speechPrompt).toBe(true);
    expect(analysis.options).toEqual([]);
    const action = decideMenuAction(analysis, "en", new Set());
    // Open speech is planned by Bedrock/sim with line context — not keyword "billing".
    expect(action.kind).toBe("wait");
  });

  it("does not treat 'press 0 to speak to an agent' as a speech menu", () => {
    const text =
      "Welcome. Press 1 for balance. Press 0 to speak to an agent.";
    const analysis = analyzeIvrMenuPrompt(text);
    expect(analysis.speechPrompt).toBe(false);
    expect(analysis.options.map((o) => o.digit)).toEqual(
      expect.arrayContaining(["1", "0"]),
    );
    const action = decideMenuAction(analysis, "en", new Set());
    expect(action.kind).toBe("choose");
  });

  it("parses AA-style 'say things like A, B, or C' examples", () => {
    const text =
      "In a few words, tell me what you're calling about. You can also say things like change flight, book a new reservation, or flight status.";
    const opts = extractSpeechOptions(text);
    expect(opts.map((o) => o.phrase)).toEqual(
      expect.arrayContaining([
        "change flight",
        "book a new reservation",
        "flight status",
      ]),
    );
    const action = decideMenuAction(analyzeIvrMenuPrompt(text), "en", new Set());
    expect(action.kind).toBe("say");
    if (action.kind === "say") {
      expect(action.phrase).not.toBe("billing");
    }
  });
});
