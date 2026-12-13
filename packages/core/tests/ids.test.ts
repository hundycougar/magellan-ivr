import { describe, expect, it } from "vitest";
import { destinationIdFromE164, normalizePromptText } from "../src/util/ids.js";

describe("destinationIdFromE164", () => {
  it("derives stable key", () => {
    expect(destinationIdFromE164("+1 (555) 123-4567")).toBe("plus15551234567");
  });

  it("rejects non E.164", () => {
    expect(() => destinationIdFromE164("555")).toThrow(/Invalid E.164/);
  });
});

describe("normalizePromptText", () => {
  it("lowercases and strips punctuation", () => {
    expect(normalizePromptText("Press 1 for Sales!")).toBe("press 1 for sales");
  });
});
