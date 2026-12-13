import { describe, expect, it } from "vitest";
import type { RunRecord } from "@magellan/core";
import {
  durationMs,
  formatDuration,
  recentDistinctDestinations,
} from "../src/reports/run-history.js";

function run(
  partial: Partial<RunRecord> & Pick<RunRecord, "runId" | "destinationE164">,
): RunRecord {
  return {
    destinationId: "plus1",
    mode: "adaptive",
    phase: "dtmf",
    status: "completed",
    tags: [],
    contactId: null,
    sessionId: null,
    startedAt: "2026-12-12T20:00:00.000Z",
    endedAt: "2026-12-12T20:01:30.000Z",
    stepListId: null,
    sourcePlanId: null,
    replayOfRunId: null,
    baselineRunId: null,
    error: null,
    currentStepIndex: 0,
    maxDepth: 6,
    maxRuntimeMs: 300000,
    ...partial,
  };
}

describe("run-history helpers", () => {
  it("computes duration and formats it", () => {
    expect(
      durationMs("2026-12-12T20:00:00.000Z", "2026-12-12T20:01:30.000Z"),
    ).toBe(90_000);
    expect(formatDuration(90_000)).toBe("1m 30s");
    expect(formatDuration(12_000)).toBe("12s");
    expect(formatDuration(null)).toBe("—");
  });

  it("returns last 3 distinct destinations newest-first", () => {
    const runs = [
      run({
        runId: "a",
        destinationE164: "+11111111111",
        startedAt: "2026-12-12T21:00:00.000Z",
      }),
      run({
        runId: "b",
        destinationE164: "+12222222222",
        startedAt: "2026-12-12T20:50:00.000Z",
      }),
      run({
        runId: "c",
        destinationE164: "+11111111111",
        startedAt: "2026-12-12T20:40:00.000Z",
      }),
      run({
        runId: "d",
        destinationE164: "+13333333333",
        startedAt: "2026-12-12T20:30:00.000Z",
      }),
      run({
        runId: "e",
        destinationE164: "+14444444444",
        startedAt: "2026-12-12T20:20:00.000Z",
      }),
    ];
    expect(recentDistinctDestinations(runs, 3)).toEqual([
      "+11111111111",
      "+12222222222",
      "+13333333333",
    ]);
  });
});
