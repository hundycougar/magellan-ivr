import type {
  DestinationMenuTree,
  ExplorationPlan,
  RunRecord,
  RunStore,
  TestingPlan,
  TestingPlanItem,
} from "@magellan/core";
import { nowIso } from "@magellan/core";
import { mergeTestingPlanWithFrontier } from "./testing-plan.js";

const TERMINAL: ReadonlySet<TestingPlanItem["status"]> = new Set([
  "succeeded",
  "failed",
  "dead_end",
  "skipped",
]);

export interface ExplorationNextStep {
  action: "DTMF" | "SPEECH";
  value: string;
  kind: string | null;
  rationale: string;
  priority: number;
}

export interface ExplorationStatus {
  destinationId: string;
  complete: boolean;
  explored: number;
  total: number;
  remaining: number;
  succeeded: number;
  failed: number;
  deadEnds: number;
  skipped: number;
  pending: number;
  frontierRemaining: number;
  staleQueuedPlans: number;
  nextSteps: ExplorationNextStep[];
  definition: string;
  summary: string;
  banner: "complete" | "incomplete";
  incompleteReason: string | null;
}

export const EXPLORATION_COMPLETION_DEFINITION =
  "Complete when every testing-plan intent is resolved (succeeded, failed, dead_end, or skipped) and no pending/in-progress plan items remain. Unique first-level frontier leftovers from the plan also block completion. Depth/runtime caps stop a single call but do not by themselves mark the destination complete.";

function countByStatus(items: TestingPlanItem[]) {
  const succeeded = items.filter((i) => i.status === "succeeded").length;
  const failed = items.filter((i) => i.status === "failed").length;
  const deadEnds = items.filter((i) => i.status === "dead_end").length;
  const skipped = items.filter((i) => i.status === "skipped").length;
  const pending = items.filter(
    (i) => i.status === "pending" || i.status === "in_progress",
  ).length;
  return { succeeded, failed, deadEnds, skipped, pending };
}

/** Summarize exploration progress for a destination menu tree. */
export function computeExplorationStatus(input: {
  destinationId: string;
  tree: DestinationMenuTree | null | undefined;
  plans?: ExplorationPlan[];
}): ExplorationStatus {
  const plan: TestingPlan | null = input.tree?.testingPlan ?? null;
  const items = plan?.items ?? [];
  const counts = countByStatus(items);
  const explored =
    counts.succeeded + counts.failed + counts.deadEnds + counts.skipped;
  const total = items.length;

  const frontier = input.tree
    ? mergeTestingPlanWithFrontier(
        plan,
        input.tree.nodes,
        input.tree.edges,
      )
    : [];
  // Only count frontier leaves that are still pending in the testing plan
  // (or have no plan yet). Avoid treating open-intent re-prompt duplicates
  // as unfinished first-level work once the plan item is terminal.
  const terminalKeys = new Set(
    items
      .filter((i) => TERMINAL.has(i.status))
      .map((i) =>
        i.action === "SPEECH"
          ? `say:${i.value.toLowerCase()}`
          : i.value.toLowerCase(),
      ),
  );
  const frontierRemaining = frontier.filter((t) => {
    const key = t.digit.toLowerCase();
    return !terminalKeys.has(key);
  }).length;

  const staleQueuedPlans = (input.plans ?? []).filter(
    (p) =>
      p.destinationId === input.destinationId &&
      (p.status === "queued" || p.status === "approved" || p.status === "draft"),
  ).length;

  const nextItems = [...items]
    .filter((i) => i.status === "pending" || i.status === "in_progress")
    .sort((a, b) => a.priority - b.priority)
    .slice(0, 5);

  const nextSteps: ExplorationNextStep[] = nextItems.map((i) => ({
    action: i.action,
    value: i.value,
    kind: i.kind ?? null,
    rationale: i.rationale,
    priority: i.priority,
  }));

  const remaining = counts.pending;
  const complete =
    total > 0 && remaining === 0 && frontierRemaining === 0;

  let incompleteReason: string | null = null;
  if (!complete) {
    if (total === 0) {
      incompleteReason =
        "No testing plan yet — run Speech discovery (recon) first.";
    } else if (remaining > 0) {
      incompleteReason = `${remaining} plan intent(s) still pending or in progress.`;
    } else if (frontierRemaining > 0) {
      incompleteReason = `${frontierRemaining} unique frontier branch(es) still untried.`;
    }
  }

  const summary = complete
    ? `Exploration complete: ${explored}/${total} plan intents resolved` +
      (counts.deadEnds ? ` · ${counts.deadEnds} dead end(s)` : "") +
      (counts.failed ? ` · ${counts.failed} failed` : "")
    : `Not complete: ${explored}/${total || "?"} explored · ${remaining} remaining` +
      (counts.deadEnds ? ` · ${counts.deadEnds} dead end(s)` : "") +
      (frontierRemaining ? ` · ${frontierRemaining} frontier` : "");

  return {
    destinationId: input.destinationId,
    complete,
    explored,
    total,
    remaining,
    succeeded: counts.succeeded,
    failed: counts.failed,
    deadEnds: counts.deadEnds,
    skipped: counts.skipped,
    pending: remaining,
    frontierRemaining,
    staleQueuedPlans,
    nextSteps,
    definition: EXPLORATION_COMPLETION_DEFINITION,
    summary,
    banner: complete ? "complete" : "incomplete",
    incompleteReason,
  };
}

export interface CleanupExplorationResult {
  destinationId: string;
  status: ExplorationStatus;
  plansDiscarded: number;
  plansConsumed: number;
  runsCancelled: number;
  crawlsAborted: number;
}

/**
 * Safe cleanup: cancel zombie runs, mark finished queued plans consumed,
 * discard leftover draft/approved/queued plans when exploration is complete
 * (or when their queued run already finished). Never deletes run history.
 */
export async function cleanupDestinationExploration(
  store: RunStore,
  destinationId: string,
  opts?: { cancelZombieRuns?: boolean; zombieOlderThanMs?: number },
): Promise<CleanupExplorationResult> {
  const cancelZombies = opts?.cancelZombieRuns !== false;
  const zombieMs = opts?.zombieOlderThanMs ?? 30 * 60 * 1000;

  const tree = store.getDestinationMenuTree
    ? await store.getDestinationMenuTree(destinationId)
    : null;
  const plans = await store.listPlans({ destinationId });
  const runs = await store.listRuns({ destinationId });

  let plansConsumed = 0;
  let plansDiscarded = 0;
  let runsCancelled = 0;
  let crawlsAborted = 0;

  // Mark queued plans whose run already finished as consumed.
  for (const plan of plans) {
    if (plan.status !== "queued" || !plan.queuedRunId) continue;
    const run = runs.find((r) => r.runId === plan.queuedRunId);
    if (
      run &&
      (run.status === "completed" ||
        run.status === "failed" ||
        run.status === "cancelled")
    ) {
      await store.updatePlan(plan.planId, { status: "consumed" });
      plansConsumed++;
    }
  }

  // Cancel zombie "running" runs with no contact and old start time.
  if (cancelZombies) {
    const now = Date.now();
    for (const run of runs) {
      if (run.status !== "running") continue;
      const started = run.startedAt ? Date.parse(run.startedAt) : NaN;
      const old =
        !Number.isFinite(started) || now - started >= zombieMs;
      if (old && !run.contactId) {
        await store.updateRun(run.runId, {
          status: "cancelled",
          endedAt: nowIso(),
          error:
            run.error ??
            "Cancelled as stale zombie (no contact; exploration cleanup).",
        });
        runsCancelled++;
      }
    }
  }

  // Abort active crawls that have no live active run.
  if (store.getActiveCrawlForDestination && store.saveCrawlJob) {
    const active = await store.getActiveCrawlForDestination(destinationId);
    if (active && active.status === "active") {
      const activeRun = active.activeRunId
        ? runs.find((r) => r.runId === active.activeRunId)
        : null;
      const runGone =
        !active.activeRunId ||
        !activeRun ||
        activeRun.status === "completed" ||
        activeRun.status === "failed" ||
        activeRun.status === "cancelled";
      if (runGone && active.nextIndex >= active.targets.length) {
        active.status = "completed";
        active.activeRunId = null;
        active.updatedAt = nowIso();
        await store.saveCrawlJob(active);
      } else if (runGone) {
        // Leave active crawls that still have targets — operator may resume.
      }
    }
  }

  // Refresh plan list after mutations.
  const plansAfter = await store.listPlans({ destinationId });
  const status = computeExplorationStatus({
    destinationId,
    tree,
    plans: plansAfter,
  });

  const pendingValues = new Set(
    status.nextSteps.map((s) => s.value.trim().toLowerCase()),
  );

  // Discard open drafts that are complete leftovers OR do not cover any
  // remaining pending testing-plan intents (stale crawl drafts).
  for (const plan of plansAfter) {
    if (
      plan.status !== "draft" &&
      plan.status !== "approved" &&
      plan.status !== "queued"
    ) {
      continue;
    }
    const branches = plan.proposedBranches ?? [];
    const coversPending =
      pendingValues.size > 0 &&
      branches.some((b) =>
        pendingValues.has(String(b.value ?? "").trim().toLowerCase()),
      );
    if (status.complete || status.remaining === 0 || !coversPending) {
      await store.updatePlan(plan.planId, { status: "discarded" });
      plansDiscarded++;
    }
  }

  if (status.complete || status.remaining === 0) {
    // Abort any still-active crawl once plan work is done.
    if (store.getActiveCrawlForDestination && store.saveCrawlJob) {
      const active = await store.getActiveCrawlForDestination(destinationId);
      if (active && active.status === "active") {
        active.status = "aborted";
        active.activeRunId = null;
        active.updatedAt = nowIso();
        await store.saveCrawlJob(active);
        crawlsAborted++;
      }
    }
  }

  const plansFinal = await store.listPlans({ destinationId });
  const statusFinal = computeExplorationStatus({
    destinationId,
    tree,
    plans: plansFinal,
  });

  return {
    destinationId,
    status: statusFinal,
    plansDiscarded,
    plansConsumed,
    runsCancelled,
    crawlsAborted,
  };
}

/** Mark a plan consumed when its queued run finishes. */
export async function consumePlanForFinishedRun(
  store: RunStore,
  run: RunRecord,
): Promise<void> {
  if (!run.sourcePlanId) return;
  const plan = await store.getPlan(run.sourcePlanId);
  if (!plan) return;
  if (plan.status === "queued" || plan.status === "approved") {
    await store.updatePlan(plan.planId, { status: "consumed" });
  }
}

/**
 * After crawl/recon updates, discard open plans if destination exploration
 * is now complete.
 */
export async function discardOpenPlansIfComplete(
  store: RunStore,
  destinationId: string,
): Promise<number> {
  const tree = store.getDestinationMenuTree
    ? await store.getDestinationMenuTree(destinationId)
    : null;
  const plans = await store.listPlans({ destinationId });
  const status = computeExplorationStatus({ destinationId, tree, plans });
  if (!status.complete) return 0;
  let n = 0;
  for (const plan of plans) {
    if (
      plan.status === "draft" ||
      plan.status === "approved" ||
      plan.status === "queued"
    ) {
      await store.updatePlan(plan.planId, { status: "discarded" });
      n++;
    }
  }
  return n;
}
