import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/runtime/create-runtime.js";
import { RunOrchestrator } from "../src/planner/orchestrator.js";

const speechTree = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures/speech-root-ivr.json",
);

describe("sim directed speech e2e", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("says a speech keyword and records speech options", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "magellan-speech-"));
    const runtime = await createRuntime({
      dataDir: dir,
      simIvrTreePath: speechTree,
      timing: {
        toneGapAfterMs: 40,
        promptSilenceMs: 40,
        promptMinMs: 10,
        promptEndTimeoutMs: 10_000,
        maxDepth: 4,
        maxRuntimeMs: 30_000,
        simTranscriptChunkMs: 15,
        simDialConnectMs: 30,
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
      destinationE164: "+15555550999",
      mode: "adaptive",
      maxDepth: 4,
    });
    const deadline = Date.now() + 20_000;
    let final = await runtime.store.getRun(run.runId);
    while (
      final &&
      (final.status === "running" ||
        final.status === "queued" ||
        final.status === "paused") &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 80));
      final = await runtime.store.getRun(run.runId);
    }
    expect(final?.status).toBe("completed");
    const steps = await runtime.store.getStepsForRun(run.runId);
    const says = steps.filter((s) => s.action === "say");
    expect(says.length).toBeGreaterThan(0);
    expect(says[0]?.value?.toLowerCase()).toMatch(/billing|support/);
    expect(steps.some((s) => s.action === "send_digits")).toBe(false);

    const graph = await runtime.store.getGraph(run.runId);
    const root = graph.nodes.find((n) => /say billing/i.test(n.label));
    expect(root).toBeTruthy();
    expect(root?.options?.every((o) => o.type === "speech")).toBe(true);
    expect(graph.edges.some((e) => e.action === "SPEECH")).toBe(true);
  }, 30_000);
});
