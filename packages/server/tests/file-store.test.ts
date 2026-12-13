import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileRunStore } from "../src/store/file-run-store.js";

describe("FileRunStore", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("persists runs and last-run baseline lookup", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "magellan-store-"));
    const store = new FileRunStore(dir);
    const a = await store.createRun({
      runId: "run-a",
      destinationId: "plus15551234567",
      destinationE164: "+15551234567",
      mode: "adaptive",
    });
    await store.updateRun(a.runId, {
      status: "completed",
      startedAt: "2026-12-11T10:00:00.000Z",
      endedAt: "2026-12-11T10:01:00.000Z",
    });
    const b = await store.createRun({
      runId: "run-b",
      destinationId: "plus15551234567",
      destinationE164: "+15551234567",
      mode: "replay",
      replayOfRunId: "run-a",
    });
    const last = await store.getLastRunForDestination(
      "plus15551234567",
      b.runId,
    );
    expect(last?.runId).toBe("run-a");
  });
});
