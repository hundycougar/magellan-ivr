import type { RunRecord, RunStore } from "@magellan/core";
import { nowIso } from "@magellan/core";

export interface ReapStaleRunsResult {
  scanned: number;
  reaped: number;
  runIds: string[];
}

/**
 * Mark store runs stuck in `running`/`paused` as failed after process restart
 * or lost timers. Criteria (any):
 * - age > maxRuntimeMs + grace (default 60s)
 * - no contactId and age > noContactGraceMs (default 5 min)
 *
 * Does not delete history. Skips runs that still look fresh.
 */
export async function reapStaleRuns(
  store: RunStore,
  opts?: {
    nowMs?: number;
    /** Extra ms beyond maxRuntimeMs before reap. */
    runtimeGraceMs?: number;
    /** Running with no Connect contactId older than this → zombie. */
    noContactGraceMs?: number;
    /** Only these statuses are candidates. */
    statuses?: Array<RunRecord["status"]>;
  },
): Promise<ReapStaleRunsResult> {
  const now = opts?.nowMs ?? Date.now();
  const runtimeGrace = opts?.runtimeGraceMs ?? 60_000;
  const noContactGrace = opts?.noContactGraceMs ?? 5 * 60_000;
  const statuses = new Set(opts?.statuses ?? ["running", "paused"]);

  const runs = await store.listRuns();
  const runIds: string[] = [];

  for (const run of runs) {
    if (!statuses.has(run.status)) continue;
    const started = run.startedAt ? Date.parse(run.startedAt) : NaN;
    if (!Number.isFinite(started)) {
      await store.updateRun(run.runId, {
        status: "failed",
        endedAt: nowIso(),
        error:
          run.error ??
          "Reaped: stuck running with no startedAt (process restart).",
      });
      runIds.push(run.runId);
      continue;
    }
    const age = now - started;
    const maxRt = Math.max(1, run.maxRuntimeMs ?? 300_000);
    const overRuntime = age > maxRt + runtimeGrace;
    const noContactZombie = !run.contactId && age > noContactGrace;

    if (!overRuntime && !noContactZombie) continue;

    const reason = overRuntime
      ? `Reaped stale run: exceeded maxRuntimeMs=${maxRt} (age ${Math.round(age / 1000)}s; likely lost after process restart).`
      : `Reaped zombie run: no Connect contactId after ${Math.round(age / 1000)}s.`;

    await store.updateRun(run.runId, {
      status: "failed",
      endedAt: nowIso(),
      error: run.error ?? reason,
    });
    runIds.push(run.runId);
  }

  return { scanned: runs.length, reaped: runIds.length, runIds };
}
