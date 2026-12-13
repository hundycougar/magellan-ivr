import type {
  CrawlJob,
  ExplorationPlan,
  FrontierTarget,
  PlannerAI,
  RunStore,
} from "@magellan/core";
import { newId, nowIso } from "@magellan/core";
import {
  buildCrawlStepList,
  computeFrontier,
  frontierToProposedBranches,
} from "./menu-tree.js";
import {
  markTestingPlanItemInProgress,
  mergeTestingPlanWithFrontier,
} from "./testing-plan.js";

export async function generateExplorationPlan(input: {
  store: RunStore;
  plannerAI: PlannerAI;
  runId: string;
}): Promise<ExplorationPlan> {
  const run = await input.store.getRun(input.runId);
  if (!run) throw new Error(`Run not found: ${input.runId}`);
  const graph = await input.store.getGraph(input.runId);

  // Prefer option-aware frontier; fall back to planner AI proposals.
  let frontier = computeFrontier(graph.nodes, graph.edges);
  let branches = frontierToProposedBranches(frontier);

  if (branches.length === 0) {
    const aiBranches = await input.plannerAI.proposeUnexploredBranches({
      runId: input.runId,
      nodes: graph.nodes,
      edges: graph.edges,
    });
    frontier = aiBranches.map((b) => ({
      fromNodeId: b.fromNodeId,
      digit: b.value,
      optionLabel: `option ${b.value}`,
      pathToMenu: [] as string[],
      pathDigits: [b.value],
      menuHint:
        graph.nodes.find((n) => n.nodeId === b.fromNodeId)?.label ?? "",
    }));
    branches = frontierToProposedBranches(frontier);
  }

  const first = frontier[0];
  const stepList = first
    ? buildCrawlStepList(first, graph.nodes, graph.edges)
    : [];

  const plan: ExplorationPlan = {
    planId: newId(),
    destinationId: run.destinationId,
    basedOnRunId: input.runId,
    proposedBranches: branches,
    stepList,
    status: "draft",
    queuedRunId: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  await input.store.savePlan(plan);
  return plan;
}

export async function planForFrontierTarget(input: {
  store: RunStore;
  runId: string;
  target: FrontierTarget;
}): Promise<ExplorationPlan> {
  const run = await input.store.getRun(input.runId);
  if (!run) throw new Error(`Run not found: ${input.runId}`);
  const graph = await input.store.getGraph(input.runId);
  const stepList = buildCrawlStepList(input.target, graph.nodes, graph.edges);
  const plan: ExplorationPlan = {
    planId: newId(),
    destinationId: run.destinationId,
    basedOnRunId: input.runId,
    proposedBranches: frontierToProposedBranches([input.target]),
    stepList,
    status: "draft",
    queuedRunId: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  await input.store.savePlan(plan);
  return plan;
}

export async function startExploreNext(input: {
  store: RunStore;
  orchestrator: {
    startRun: (req: {
      destinationE164: string;
      mode: "replay";
      sourcePlanId: string;
    }) => Promise<{ runId: string }>;
  };
  runId: string;
}): Promise<{ plan: ExplorationPlan; run: { runId: string }; target: FrontierTarget }> {
  const run = await input.store.getRun(input.runId);
  if (!run) throw new Error(`Run not found: ${input.runId}`);
  const graph = await input.store.getGraph(input.runId);
  const destTree = input.store.getDestinationMenuTree
    ? await input.store.getDestinationMenuTree(run.destinationId)
    : null;
  const nodes = destTree?.nodes?.length ? destTree.nodes : graph.nodes;
  const edges = destTree?.edges?.length ? destTree.edges : graph.edges;
  const frontier = mergeTestingPlanWithFrontier(
    destTree?.testingPlan,
    nodes,
    edges,
  );
  const target = frontier[0];
  if (!target) throw new Error("No untried options remain");

  if (destTree?.testingPlan && input.store.saveDestinationMenuTree) {
    const updated = {
      ...destTree,
      testingPlan: markTestingPlanItemInProgress(destTree.testingPlan, target),
      updatedAt: nowIso(),
    };
    await input.store.saveDestinationMenuTree(updated);
  }

  const plan = await planForFrontierTarget({
    store: input.store,
    runId: input.runId,
    target,
  });
  await input.store.updatePlan(plan.planId, { status: "approved" });
  const queued = await input.orchestrator.startRun({
    destinationE164: run.destinationE164,
    mode: "replay",
    sourcePlanId: plan.planId,
  });
  await input.store.updatePlan(plan.planId, {
    status: "queued",
    queuedRunId: queued.runId,
  });
  return { plan, run: queued, target };
}

export async function startExploreAll(input: {
  store: RunStore;
  orchestrator: {
    startRun: (req: {
      destinationE164: string;
      mode: "replay";
      sourcePlanId: string;
    }) => Promise<{ runId: string }>;
  };
  runId: string;
}): Promise<{ crawl: CrawlJob; plan: ExplorationPlan; run: { runId: string } }> {
  if (!input.store.saveCrawlJob) {
    throw new Error("Crawl jobs not supported by this store");
  }
  const run = await input.store.getRun(input.runId);
  if (!run) throw new Error(`Run not found: ${input.runId}`);
  const existing = input.store.getActiveCrawlForDestination
    ? await input.store.getActiveCrawlForDestination(run.destinationId)
    : null;
  if (existing) {
    throw new Error(
      `Crawl already active (${existing.crawlId.slice(0, 8)}). Abort it first.`,
    );
  }

  const graph = await input.store.getGraph(input.runId);
  const destTree = input.store.getDestinationMenuTree
    ? await input.store.getDestinationMenuTree(run.destinationId)
    : null;
  const nodes = destTree?.nodes?.length ? destTree.nodes : graph.nodes;
  const edges = destTree?.edges?.length ? destTree.edges : graph.edges;
  const frontier = mergeTestingPlanWithFrontier(
    destTree?.testingPlan,
    nodes,
    edges,
  );
  if (frontier.length === 0) throw new Error("No untried options remain");

  if (destTree?.testingPlan && input.store.saveDestinationMenuTree) {
    const updated = {
      ...destTree,
      testingPlan: markTestingPlanItemInProgress(
        destTree.testingPlan,
        frontier[0]!,
      ),
      updatedAt: nowIso(),
    };
    await input.store.saveDestinationMenuTree(updated);
  }

  const crawl: CrawlJob = {
    crawlId: newId(),
    destinationId: run.destinationId,
    basedOnRunId: input.runId,
    targets: frontier,
    nextIndex: 0,
    status: "active",
    activeRunId: null,
    activePlanId: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  const plan = await planForFrontierTarget({
    store: input.store,
    runId: input.runId,
    target: frontier[0]!,
  });
  await input.store.updatePlan(plan.planId, { status: "approved" });
  const queued = await input.orchestrator.startRun({
    destinationE164: run.destinationE164,
    mode: "replay",
    sourcePlanId: plan.planId,
  });
  await input.store.updatePlan(plan.planId, {
    status: "queued",
    queuedRunId: queued.runId,
  });

  crawl.activeRunId = queued.runId;
  crawl.activePlanId = plan.planId;
  crawl.updatedAt = nowIso();
  await input.store.saveCrawlJob(crawl);

  return { crawl, plan, run: queued };
}

export async function advanceCrawlJob(input: {
  store: RunStore;
  orchestrator: {
    startRun: (req: {
      destinationE164: string;
      mode: "replay";
      sourcePlanId: string;
    }) => Promise<{ runId: string }>;
  };
  crawlId: string;
  basedOnRunId: string;
  targetIndex: number;
}): Promise<void> {
  if (!input.store.getCrawlJob || !input.store.saveCrawlJob) return;
  const job = await input.store.getCrawlJob(input.crawlId);
  if (!job || job.status !== "active") return;
  const target = job.targets[input.targetIndex];
  if (!target) {
    job.status = "completed";
    job.updatedAt = nowIso();
    await input.store.saveCrawlJob(job);
    return;
  }
  const baseRun = await input.store.getRun(input.basedOnRunId);
  if (!baseRun) return;

  // Pace between crawl calls (~2s) so Streams softphone can settle.
  await new Promise((r) => setTimeout(r, 2000));

  const destTree = input.store.getDestinationMenuTree
    ? await input.store.getDestinationMenuTree(job.destinationId)
    : null;
  if (destTree?.testingPlan && input.store.saveDestinationMenuTree) {
    await input.store.saveDestinationMenuTree({
      ...destTree,
      testingPlan: markTestingPlanItemInProgress(destTree.testingPlan, target),
      updatedAt: nowIso(),
    });
  }

  const plan = await planForFrontierTarget({
    store: input.store,
    runId: input.basedOnRunId,
    target,
  });
  await input.store.updatePlan(plan.planId, { status: "approved" });
  const queued = await input.orchestrator.startRun({
    destinationE164: baseRun.destinationE164,
    mode: "replay",
    sourcePlanId: plan.planId,
  });
  await input.store.updatePlan(plan.planId, {
    status: "queued",
    queuedRunId: queued.runId,
  });
  job.nextIndex = input.targetIndex;
  job.activeRunId = queued.runId;
  job.activePlanId = plan.planId;
  job.basedOnRunId = input.basedOnRunId;
  job.updatedAt = nowIso();
  await input.store.saveCrawlJob(job);
}
