import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/runtime/create-runtime.js";
import { RunOrchestrator } from "../src/planner/orchestrator.js";
import { buildRunPdfReport } from "../src/reports/run-pdf.js";

describe("run PDF report", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("builds a PDF buffer for a completed sim run", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "magellan-pdf-"));
    const runtime = await createRuntime({
      dataDir: dir,
      timing: {
        toneGapAfterMs: 50,
        promptSilenceMs: 50,
        promptMinMs: 10,
        promptEndTimeoutMs: 10_000,
        maxDepth: 3,
        maxRuntimeMs: 30_000,
        simTranscriptChunkMs: 20,
        simDialConnectMs: 40,
      },
    });
    const orch = new RunOrchestrator({
      store: runtime.store,
      queue: runtime.queue,
      desktop: runtime.desktop,
      hearing: runtime.hearing,
      plannerAI: runtime.plannerAI,
      embeddings: runtime.embeddings,
      judge: runtime.judge,
      timing: runtime.config.timing,
    });
    const run = await orch.startRun({
      destinationE164: "+15555550100",
      mode: "adaptive",
      maxDepth: 3,
    });
    const deadline = Date.now() + 15_000;
    let final = await runtime.store.getRun(run.runId);
    while (
      final &&
      (final.status === "running" ||
        final.status === "queued" ||
        final.status === "paused") &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 100));
      final = await runtime.store.getRun(run.runId);
    }
    expect(final?.status).toBe("completed");

    const pdf = await buildRunPdfReport(runtime.store, run.runId);
    expect(pdf.byteLength).toBeGreaterThan(500);
    expect(pdf.subarray(0, 5).toString("utf8")).toBe("%PDF-");
  }, 25_000);
});
