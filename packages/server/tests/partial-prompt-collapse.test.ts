import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_TIMING, normalizePromptText } from "@magellan/core";
import { PromptEndDetector } from "@magellan/sim";
import { computeStructuralDiff } from "../src/diff/structural.js";
import {
  preferRicherPromptText,
  promptsNearDuplicate,
} from "../src/planner/prompt-similarity.js";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("partial-heavy Covered California fixture", () => {
  const fixture = JSON.parse(
    readFileSync(
      path.join(here, "fixtures/covered-california-partials.json"),
      "utf8",
    ),
  ) as {
    promptSilenceMs: number;
    promptMinMs: number;
    segments: Array<{ text: string; isPartial: boolean; atMs: number }>;
    silenceTicksMs: number[];
  };

  it("collapses word-by-word growth into a single prompt_end", () => {
    const detector = new PromptEndDetector({
      ...DEFAULT_TIMING,
      promptSilenceMs: fixture.promptSilenceMs,
      promptMinMs: fixture.promptMinMs,
    });

    const promptEnds: string[] = [];
    for (const seg of fixture.segments) {
      const hit = detector.push(
        {
          text: seg.text,
          isPartial: seg.isPartial,
          startMs: seg.atMs,
          endMs: seg.atMs,
        },
        seg.atMs,
      );
      if (hit) promptEnds.push(hit.text);
    }
    for (const t of fixture.silenceTicksMs) {
      const hit = detector.push(
        { text: "", isPartial: false, startMs: t, endMs: t },
        t,
      );
      if (hit) promptEnds.push(hit.text);
    }

    expect(promptEnds).toHaveLength(1);
    expect(promptEnds[0]).toMatch(/Covered California/i);
    expect(promptEnds[0]).toMatch(/Press 1 for English/i);
    expect(promptEnds[0]).toMatch(/medical emergency/i);
  });

  it("treats truncated ASR prefixes as one graph node in structural diff", () => {
    const short =
      "Thank you for calling Covered California. If this is a medical emergency";
    const full =
      "Thank you for calling Covered California. If this is a medical emergency please hang up and dial 911. Press 1 for English. Press 2 for Spanish.";
    expect(promptsNearDuplicate(short, full)).toBe(true);
    expect(preferRicherPromptText(short, full)).toBe(full);

    const baseline = {
      nodes: [
        {
          nodeId: "b1",
          runId: "b",
          promptId: "p",
          label: full,
          promptType: "dtmf" as const,
          depth: 0,
          isTerminal: false,
        },
      ],
      edges: [],
    };
    const current = {
      nodes: [
        {
          nodeId: "c1",
          runId: "c",
          promptId: "p2",
          label: short,
          promptType: "dtmf" as const,
          depth: 0,
          isTerminal: false,
        },
        {
          nodeId: "c2",
          runId: "c",
          promptId: "p3",
          label: full,
          promptType: "dtmf" as const,
          depth: 0,
          isTerminal: false,
        },
      ],
      edges: [],
    };

    const findings = computeStructuralDiff(baseline, current);
    expect(findings.some((f) => f.kind === "node_added")).toBe(false);
    expect(normalizePromptText(full)).toContain("press 1 for english");
  });
});
