import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileRunStore } from "../src/store/file-run-store.js";
import { reapStaleRuns } from "../src/runtime/reap-stale-runs.js";

describe("reapStaleRuns", () => {
  it("fails zombies with no contact past grace, leaves fresh runs alone", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "magellan-reap-"));
    const store = new FileRunStore(dir);
    const now = Date.parse("2026-12-13T04:00:00.000Z");

    const zombie = await store.createRun({
      runId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      destinationId: "plus15550001",
      destinationE164: "+15550001",
      mode: "adaptive",
      phase: "dtmf",
      maxRuntimeMs: 300_000,
    });
    await store.updateRun(zombie.runId, {
      status: "running",
      startedAt: "2026-12-13T03:00:00.000Z", // 1h ago
      contactId: null,
    });

    const fresh = await store.createRun({
      runId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      destinationId: "plus15550002",
      destinationE164: "+15550002",
      mode: "adaptive",
      phase: "speech",
      maxRuntimeMs: 300_000,
    });
    await store.updateRun(fresh.runId, {
      status: "running",
      startedAt: "2026-12-13T03:59:30.000Z", // 30s ago
      contactId: "contact-live",
    });

    const result = await reapStaleRuns(store, { nowMs: now });
    expect(result.reaped).toBe(1);
    expect(result.runIds).toEqual([zombie.runId]);

    const z = await store.getRun(zombie.runId);
    const f = await store.getRun(fresh.runId);
    expect(z?.status).toBe("failed");
    expect(z?.error).toMatch(/Reaped/);
    expect(f?.status).toBe("running");
  });
});
