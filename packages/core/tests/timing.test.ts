import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_TIMING, loadTimingConfig } from "../src/config/timing.js";

describe("loadTimingConfig", () => {
  afterEach(() => {
    delete process.env.MAGELLAN_TONE_GAP_AFTER_MS;
    delete process.env.MAGELLAN_PROMPT_SILENCE_MS;
  });

  it("returns defaults when env unset", () => {
    const cfg = loadTimingConfig();
    expect(cfg.toneGapAfterMs).toBe(DEFAULT_TIMING.toneGapAfterMs);
    expect(cfg.promptSilenceMs).toBe(DEFAULT_TIMING.promptSilenceMs);
  });

  it("reads env overrides", () => {
    process.env.MAGELLAN_TONE_GAP_AFTER_MS = "550";
    process.env.MAGELLAN_PROMPT_SILENCE_MS = "1100";
    const cfg = loadTimingConfig();
    expect(cfg.toneGapAfterMs).toBe(550);
    expect(cfg.promptSilenceMs).toBe(1100);
  });

  it("prefers explicit overrides over defaults", () => {
    const cfg = loadTimingConfig({ maxDepth: 3 });
    expect(cfg.maxDepth).toBe(3);
  });
});
