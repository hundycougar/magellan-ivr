import type { RunRecord, RunStore } from "@magellan/core";
import {
  computeExplorationStatus,
  type ExplorationStatus,
} from "../plans/exploration-status.js";
import { computeCoverage } from "../plans/menu-tree.js";

export interface HistoryRunSummary {
  runId: string;
  destinationId: string;
  destinationE164: string;
  mode: string;
  status: string;
  tags: string[];
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  nodeCount: number;
  optionCount: number;
  exploredOptions: number;
  totalOptions: number;
  stepCount: number;
  promptCount: number;
  error: string | null;
  baselineRunId: string | null;
  interactionModel?: string | null;
  companyName?: string | null;
  testingPlanPending?: number | null;
  testingPlanTotal?: number | null;
  explorationComplete?: boolean | null;
  explorationSummary?: string | null;
  explorationRemaining?: number | null;
  explorationDeadEnds?: number | null;
}

export function durationMs(
  startedAt: string | null,
  endedAt: string | null,
): number | null {
  if (!startedAt || !endedAt) return null;
  const a = Date.parse(startedAt);
  const b = Date.parse(endedAt);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return b - a;
}

export async function enrichRunHistory(
  store: RunStore,
  runs: RunRecord[],
): Promise<HistoryRunSummary[]> {
  const out: HistoryRunSummary[] = [];
  const destTreeCache = new Map<
    string,
    Awaited<ReturnType<NonNullable<RunStore["getDestinationMenuTree"]>>>
  >();
  const explorationCache = new Map<string, ExplorationStatus>();
  for (const run of runs) {
    const [graph, steps, prompts] = await Promise.all([
      store.getGraph(run.runId),
      store.getStepsForRun(run.runId),
      store.listPromptsForRun(run.runId),
    ]);
    const coverage = computeCoverage(graph.nodes);
    const optionCount = graph.nodes.reduce(
      (n, node) => n + (node.options?.length ?? 0),
      0,
    );
    let destTree = destTreeCache.get(run.destinationId);
    if (destTree === undefined && store.getDestinationMenuTree) {
      destTree = await store.getDestinationMenuTree(run.destinationId);
      destTreeCache.set(run.destinationId, destTree);
    }
    destTree = destTree ?? null;
    let exploration = explorationCache.get(run.destinationId);
    if (!exploration) {
      const plans = await store.listPlans({ destinationId: run.destinationId });
      exploration = computeExplorationStatus({
        destinationId: run.destinationId,
        tree: destTree,
        plans,
      });
      explorationCache.set(run.destinationId, exploration);
    }
    const classification =
      run.ivrClassification ?? destTree?.ivrClassification ?? null;
    const plan = destTree?.testingPlan ?? null;
    const planItems = plan?.items ?? [];
    out.push({
      runId: run.runId,
      destinationId: run.destinationId,
      destinationE164: run.destinationE164,
      mode: run.mode,
      status: run.status,
      tags: run.tags,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      durationMs: durationMs(run.startedAt, run.endedAt),
      nodeCount: graph.nodes.length,
      optionCount,
      exploredOptions: coverage.exploredOptions,
      totalOptions: coverage.totalOptions,
      stepCount: steps.length,
      promptCount: prompts.length,
      error: run.error,
      baselineRunId: run.baselineRunId,
      interactionModel: classification?.interactionModel ?? null,
      companyName: classification?.companyName ?? null,
      testingPlanPending: planItems.length
        ? planItems.filter((i) => i.status === "pending" || i.status === "in_progress")
            .length
        : null,
      testingPlanTotal: planItems.length ? planItems.length : null,
      explorationComplete: planItems.length ? exploration.complete : null,
      explorationSummary: planItems.length ? exploration.summary : null,
      explorationRemaining: planItems.length ? exploration.remaining : null,
      explorationDeadEnds: planItems.length ? exploration.deadEnds : null,
    });
  }
  return out;
}

/** Most recent distinct destination E.164 values (newest first). */
export function recentDistinctDestinations(
  runs: RunRecord[],
  limit = 3,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const sorted = [...runs].sort((a, b) =>
    (b.startedAt ?? "").localeCompare(a.startedAt ?? ""),
  );
  for (const r of sorted) {
    const e164 = r.destinationE164?.trim();
    if (!e164 || seen.has(e164)) continue;
    seen.add(e164);
    out.push(e164);
    if (out.length >= limit) break;
  }
  return out;
}

export function formatDuration(ms: number | null): string {
  if (ms == null) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}
