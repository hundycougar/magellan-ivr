import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/runtime/create-runtime.js";
import { RunOrchestrator } from "../src/planner/orchestrator.js";

describe("RunOrchestrator simulation e2e", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("runs adaptive explore against fake IVR and builds a graph", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "magellan-orch-"));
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

    // Wait for completion
    const deadline = Date.now() + 20_000;
    let final = await runtime.store.getRun(run.runId);
    while (
      final &&
      (final.status === "running" || final.status === "queued" || final.status === "paused") &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 100));
      final = await runtime.store.getRun(run.runId);
    }

    expect(final?.status).toBe("completed");
    const graph = await runtime.store.getGraph(run.runId);
    expect(graph.nodes.length).toBeGreaterThan(0);
    const steps = await runtime.store.getStepsForRun(run.runId);
    expect(steps.some((s) => s.action === "send_digits")).toBe(true);
  }, 30_000);
});
