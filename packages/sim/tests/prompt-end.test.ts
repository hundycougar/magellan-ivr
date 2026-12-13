import { describe, expect, it } from "vitest";
import { DEFAULT_TIMING } from "@magellan/core";
import { PromptEndDetector } from "../src/hearing/prompt-end-detector.js";

describe("PromptEndDetector", () => {
  it("emits prompt_end after configurable silence and min duration", () => {
    const timing = { ...DEFAULT_TIMING, promptSilenceMs: 200, promptMinMs: 50 };
    const d = new PromptEndDetector(timing);
    expect(
      d.push({ text: "Press 1 for sales", isPartial: false, startMs: 0, endMs: 100 }, 100),
    ).toBeNull();
    const prompt = d.push(
      { text: "", isPartial: false, startMs: 300, endMs: 300 },
      350,
    );
    expect(prompt?.text).toContain("Press 1");
  });

  it("flush returns buffered prompt from finals only", () => {
    const d = new PromptEndDetector(DEFAULT_TIMING);
    d.push({ text: "Hello", isPartial: true, startMs: 0, endMs: 40 }, 40);
    expect(d.flush(80)).toBeNull();
    d.push({ text: "Hello world", isPartial: false, startMs: 0, endMs: 50 }, 50);
    const prompt = d.flush(80);
    expect(prompt?.text).toBe("Hello world");
  });

  it("ignores partials and merges growing finals until silence", () => {
    const timing = { ...DEFAULT_TIMING, promptSilenceMs: 200, promptMinMs: 20 };
    const d = new PromptEndDetector(timing);
    d.push({ text: "Thank", isPartial: true, startMs: 0, endMs: 10 }, 10);
    d.push(
      { text: "Thank you for calling", isPartial: false, startMs: 0, endMs: 50 },
      50,
    );
    d.push(
      {
        text: "Thank you for calling Covered California",
        isPartial: false,
        startMs: 0,
        endMs: 80,
      },
      80,
    );
    expect(d.push({ text: "", isPartial: false, startMs: 100, endMs: 100 }, 150)).toBeNull();
    const prompt = d.push(
      { text: "", isPartial: false, startMs: 300, endMs: 300 },
      300,
    );
    expect(prompt?.text).toBe("Thank you for calling Covered California");
  });
});
