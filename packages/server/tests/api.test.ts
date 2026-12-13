import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/runtime/create-runtime.js";
import { RunOrchestrator } from "../src/planner/orchestrator.js";
import { registerRoutes } from "../src/api/routes.js";

describe("API routes", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("health and create run", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "magellan-api-"));
    const runtime = await createRuntime({
      dataDir: dir,
      timing: {
        toneGapAfterMs: 20,
        promptSilenceMs: 20,
        promptMinMs: 5,
        promptEndTimeoutMs: 5000,
        maxDepth: 2,
        maxRuntimeMs: 15_000,
        simTranscriptChunkMs: 10,
        simDialConnectMs: 20,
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
    await runtime.desktop.start();
    const app = Fastify();
    await registerRoutes(app, runtime, orch);

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().mode).toBe("simulation");

    const created = await app.inject({
      method: "POST",
      url: "/api/runs",
      payload: {
        destinationE164: "+15555550100",
        mode: "adaptive",
        maxDepth: 2,
      },
    });
    expect(created.statusCode).toBe(201);
    const run = created.json();
    expect(run.runId).toBeTruthy();

    // Let sim finish
    await new Promise((r) => setTimeout(r, 2500));
    const snap = await app.inject({
      method: "GET",
      url: `/api/runs/${run.runId}`,
    });
    expect(snap.statusCode).toBe(200);
    await app.close();
  }, 20_000);
});
