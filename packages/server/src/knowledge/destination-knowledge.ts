import type {
  DestinationKnowledge,
  DestinationMenuTree,
  GraphEdge,
  GraphNode,
  KnowledgeIntent,
  KnowledgeLearningEntry,
  KnowledgePrompt,
  KnowledgePromptVariant,
  PromptRecord,
  RunRecord,
  RunStore,
  StepRecord,
  TestingPlanItem,
} from "@magellan/core";
import { newId, normalizePromptText, nowIso } from "@magellan/core";
import {
  preferRicherPromptText,
  promptsNearDuplicate,
} from "../planner/prompt-similarity.js";
import { computeExplorationStatus } from "../plans/exploration-status.js";
import { formatMenuTreeOutline } from "../plans/menu-tree.js";

function e164FromDestinationId(destinationId: string): string {
  return destinationId.startsWith("plus")
    ? `+${destinationId.slice(4)}`
    : destinationId;
}

function emptyKnowledge(
  destinationId: string,
  destinationE164?: string,
): DestinationKnowledge {
  return {
    destinationId,
    destinationE164: destinationE164 ?? e164FromDestinationId(destinationId),
    updatedAt: nowIso(),
    runCount: 0,
    sourceRunIds: [],
    companyName: null,
    classification: null,
    testingPlan: null,
    tree: {
      nodes: [],
      edges: [],
      coverage: { exploredOptions: 0, totalOptions: 0 },
    },
    prompts: [],
    intents: [],
    learningLog: [],
  };
}

function findPromptCluster(
  prompts: KnowledgePrompt[],
  text: string,
): KnowledgePrompt | undefined {
  const norm = normalizePromptText(text);
  if (!norm) return undefined;
  return prompts.find(
    (p) =>
      p.promptKey === norm ||
      promptsNearDuplicate(p.canonicalText, text) ||
      p.variants.some((v) => promptsNearDuplicate(v.text, text)),
  );
}

function upsertPromptVariant(
  prompt: KnowledgePrompt,
  text: string,
  runId: string,
  at: string,
  durationMs: number | null,
): string[] {
  const learned: string[] = [];
  const norm = normalizePromptText(text);
  const existing = prompt.variants.find(
    (v) =>
      v.normalizedText === norm || promptsNearDuplicate(v.text, text),
  );
  const prevCanonical = prompt.canonicalText;
  if (existing) {
    existing.seenCount += 1;
    existing.lastSeenAt = at;
    existing.lastRunId = runId;
    if (text.trim().length > existing.text.trim().length) {
      existing.text = text;
    }
  } else {
    prompt.variants.push({
      text,
      normalizedText: norm,
      seenCount: 1,
      firstSeenAt: at,
      lastSeenAt: at,
      firstRunId: runId,
      lastRunId: runId,
    });
    learned.push(`New prompt wording: “${trunc(text, 80)}”`);
  }
  prompt.timesSeen += 1;
  prompt.lastSeenAt = at;
  prompt.canonicalText = preferRicherPromptText(prompt.canonicalText, text);
  if (
    normalizePromptText(prevCanonical) !==
    normalizePromptText(prompt.canonicalText)
  ) {
    prompt.changed = true;
    learned.push(`Prompt updated: “${trunc(prompt.canonicalText, 80)}”`);
  }
  prompt.changed = prompt.variants.length > 1 || prompt.changed;
  prompt.confidence = Math.min(
    1,
    0.35 + prompt.timesSeen * 0.08 + (prompt.variants.length > 1 ? 0.1 : 0),
  );
  if (durationMs != null && Number.isFinite(durationMs) && durationMs >= 0) {
    prompt.durationMsMin =
      prompt.durationMsMin == null
        ? durationMs
        : Math.min(prompt.durationMsMin, durationMs);
    prompt.durationMsMax =
      prompt.durationMsMax == null
        ? durationMs
        : Math.max(prompt.durationMsMax, durationMs);
    const prevAvg = prompt.durationMsAvg ?? durationMs;
    const n = prompt.timesSeen;
    prompt.durationMsAvg = Math.round(prevAvg + (durationMs - prevAvg) / n);
  }
  return learned;
}

function trunc(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

function mergePromptsFromRun(
  knowledge: DestinationKnowledge,
  prompts: PromptRecord[],
  nodes: GraphNode[],
  runId: string,
  at: string,
): string[] {
  const learned: string[] = [];
  for (const pr of prompts) {
    if (!pr.text?.trim()) continue;
    const duration =
      pr.endMs >= pr.startMs ? pr.endMs - pr.startMs : null;
    let cluster = findPromptCluster(knowledge.prompts, pr.text);
    if (!cluster) {
      const key = normalizePromptText(pr.text) || newId();
      cluster = {
        promptKey: key,
        canonicalText: pr.text,
        variants: [],
        timesSeen: 0,
        firstSeenAt: at,
        lastSeenAt: at,
        changed: false,
        promptType: pr.promptType,
        confidence: 0.4,
        durationMsMin: null,
        durationMsMax: null,
        durationMsAvg: null,
        nodeIds: [],
      };
      knowledge.prompts.push(cluster);
      learned.push(`Heard new prompt: “${trunc(pr.text, 80)}”`);
    }
    learned.push(
      ...upsertPromptVariant(cluster, pr.text, runId, at, duration),
    );
    if (pr.nodeId && !cluster.nodeIds.includes(pr.nodeId)) {
      cluster.nodeIds.push(pr.nodeId);
    }
  }
  for (const node of nodes) {
    if (!node.label?.trim()) continue;
    let cluster = findPromptCluster(knowledge.prompts, node.label);
    if (!cluster) {
      cluster = {
        promptKey: normalizePromptText(node.label) || node.nodeId,
        canonicalText: node.label,
        variants: [],
        timesSeen: 0,
        firstSeenAt: at,
        lastSeenAt: at,
        changed: false,
        promptType: node.promptType,
        confidence: 0.4,
        durationMsMin: null,
        durationMsMax: null,
        durationMsAvg: null,
        nodeIds: [node.nodeId],
      };
      knowledge.prompts.push(cluster);
      learned.push(`Mapped menu node: “${trunc(node.label, 80)}”`);
    }
    learned.push(
      ...upsertPromptVariant(cluster, node.label, runId, at, null),
    );
    if (!cluster.nodeIds.includes(node.nodeId)) {
      cluster.nodeIds.push(node.nodeId);
    }
  }
  return [...new Set(learned)];
}

function intentKey(action: string, value: string): string {
  return `${action}:${value.trim().toLowerCase()}`;
}

function mergeIntentsFromRun(
  knowledge: DestinationKnowledge,
  steps: StepRecord[],
  planItems: TestingPlanItem[] | undefined,
  runId: string,
  at: string,
): string[] {
  const learned: string[] = [];
  const ensure = (
    action: "DTMF" | "SPEECH",
    value: string,
    kind: string | null,
  ): KnowledgeIntent => {
    const key = intentKey(action, value);
    let intent = knowledge.intents.find(
      (i) => intentKey(i.action, i.value) === key,
    );
    if (!intent) {
      intent = {
        action,
        value,
        kind,
        timesTried: 0,
        lastStatus: "pending",
        lastRunId: null,
        lastAt: null,
        trials: [],
      };
      knowledge.intents.push(intent);
      learned.push(`Tracked intent ${action}:${value}`);
    } else if (kind && !intent.kind) {
      intent.kind = kind;
    }
    return intent;
  };

  for (const item of planItems ?? []) {
    ensure(item.action, item.value, item.kind ?? null);
  }

  for (const step of steps) {
    if (step.action === "say" && step.value) {
      const intent = ensure("SPEECH", step.value.replace(/^say:/i, ""), null);
      intent.timesTried += 1;
      intent.lastStatus = step.status;
      intent.lastRunId = runId;
      intent.lastAt = at;
      intent.trials.push({
        runId,
        at,
        status: step.status,
        notes: step.rationale,
      });
      learned.push(`Tried SPEECH “${step.value}” → ${step.status}`);
    }
    if (step.action === "send_digits" && step.value) {
      const intent = ensure("DTMF", step.value, "listed");
      intent.timesTried += 1;
      intent.lastStatus = step.status;
      intent.lastRunId = runId;
      intent.lastAt = at;
      intent.trials.push({
        runId,
        at,
        status: step.status,
        notes: step.rationale,
      });
      learned.push(`Tried DTMF ${step.value} → ${step.status}`);
    }
  }

  for (const item of planItems ?? []) {
    if (
      item.status === "succeeded" ||
      item.status === "failed" ||
      item.status === "dead_end" ||
      item.status === "skipped"
    ) {
      const intent = ensure(item.action, item.value, item.kind ?? null);
      if (intent.lastRunId !== runId) {
        intent.lastStatus = item.status;
        intent.lastRunId = runId;
        intent.lastAt = at;
      } else {
        intent.lastStatus = item.status;
      }
    }
  }

  return [...new Set(learned)];
}

function treeDelta(
  prior: DestinationKnowledge,
  tree: DestinationMenuTree | null,
): string[] {
  if (!tree) return [];
  const learned: string[] = [];
  const priorNodes = new Set(prior.tree.nodes.map((n) => n.nodeId));
  const priorEdges = new Set(
    prior.tree.edges.map(
      (e) => `${e.fromNodeId}>${e.action}:${e.value}>${e.toNodeId}`,
    ),
  );
  for (const n of tree.nodes) {
    if (!priorNodes.has(n.nodeId)) {
      // May be remapped — also check label novelty
      const known = prior.tree.nodes.some((p) =>
        promptsNearDuplicate(p.label, n.label),
      );
      if (!known) {
        learned.push(`New menu leg: “${trunc(n.label, 70)}”`);
      }
    }
  }
  for (const e of tree.edges) {
    const key = `${e.fromNodeId}>${e.action}:${e.value}>${e.toNodeId}`;
    if (!priorEdges.has(key)) {
      learned.push(`New edge ${e.action}:${e.value}`);
    }
  }
  const priorOpt = prior.tree.coverage.totalOptions;
  if (tree.coverage.totalOptions > priorOpt) {
    learned.push(
      `Options ${priorOpt} → ${tree.coverage.totalOptions} (${tree.coverage.exploredOptions} explored)`,
    );
  }
  return learned;
}

/**
 * Merge one finished run into destination knowledge (additive).
 * Call after destination menu tree / testing plan have been updated.
 */
export async function mergeRunIntoDestinationKnowledge(
  store: RunStore,
  runId: string,
): Promise<DestinationKnowledge | null> {
  if (!store.getDestinationKnowledge || !store.saveDestinationKnowledge) {
    return null;
  }
  const run = await store.getRun(runId);
  if (!run) return null;
  if (
    run.status !== "completed" &&
    run.status !== "failed" &&
    run.status !== "cancelled"
  ) {
    return null;
  }

  const [graph, prompts, steps, prior, tree] = await Promise.all([
    store.getGraph(runId),
    store.listPromptsForRun(runId),
    store.getStepsForRun(runId),
    store.getDestinationKnowledge(run.destinationId),
    store.getDestinationMenuTree
      ? store.getDestinationMenuTree(run.destinationId)
      : Promise.resolve(null),
  ]);

  const knowledge = prior
    ? structuredClone(prior)
    : emptyKnowledge(run.destinationId, run.destinationE164);

  if (knowledge.sourceRunIds.includes(runId)) {
    // Already merged this run — refresh tree/plan snapshot only.
    if (tree) {
      knowledge.tree = {
        nodes: tree.nodes,
        edges: tree.edges,
        coverage: tree.coverage,
      };
      knowledge.classification =
        tree.ivrClassification ?? knowledge.classification;
      knowledge.testingPlan = tree.testingPlan ?? knowledge.testingPlan;
      knowledge.companyName =
        knowledge.classification?.companyName ?? knowledge.companyName;
    }
    knowledge.updatedAt = nowIso();
    await store.saveDestinationKnowledge(knowledge);
    return knowledge;
  }

  const at = run.endedAt ?? run.startedAt ?? nowIso();
  const ordinal = knowledge.sourceRunIds.length + 1;
  const learned: string[] = [];

  learned.push(...treeDelta(knowledge, tree));
  learned.push(
    ...mergePromptsFromRun(knowledge, prompts, graph.nodes, runId, at),
  );
  learned.push(
    ...mergeIntentsFromRun(
      knowledge,
      steps,
      tree?.testingPlan?.items,
      runId,
      at,
    ),
  );

  if (tree) {
    knowledge.tree = {
      nodes: tree.nodes,
      edges: tree.edges,
      coverage: tree.coverage,
    };
    if (tree.ivrClassification) {
      const prevModel = knowledge.classification?.interactionModel;
      knowledge.classification = tree.ivrClassification;
      knowledge.companyName =
        tree.ivrClassification.companyName ?? knowledge.companyName;
      if (
        prevModel &&
        prevModel !== tree.ivrClassification.interactionModel
      ) {
        learned.push(
          `Classification ${prevModel} → ${tree.ivrClassification.interactionModel}`,
        );
      } else if (!prevModel) {
        learned.push(
          `Classified as ${tree.ivrClassification.interactionModel}` +
            (tree.ivrClassification.companyName
              ? ` (${tree.ivrClassification.companyName})`
              : ""),
        );
      }
    }
    if (tree.testingPlan) {
      const prevCount = knowledge.testingPlan?.items.length ?? 0;
      knowledge.testingPlan = tree.testingPlan;
      if (tree.testingPlan.items.length > prevCount) {
        learned.push(
          `Testing plan now ${tree.testingPlan.items.length} intents`,
        );
      }
    }
  } else if (run.ivrClassification) {
    knowledge.classification = run.ivrClassification;
    knowledge.companyName =
      run.ivrClassification.companyName ?? knowledge.companyName;
  }

  // Also fold this run's graph if no destination tree yet.
  if (!tree && graph.nodes.length) {
    knowledge.tree = {
      nodes: graph.nodes,
      edges: graph.edges,
      coverage: {
        exploredOptions: graph.nodes.reduce(
          (n, node) =>
            n +
            (node.options?.filter((o) => o.status === "explored").length ?? 0),
          0,
        ),
        totalOptions: graph.nodes.reduce(
          (n, node) => n + (node.options?.length ?? 0),
          0,
        ),
      },
    };
  }

  const excerpt = prompts
    .map((p) => p.text)
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => trunc(t, 100))
    .join(" · ");

  const uniqueLearned = [...new Set(learned)].filter(Boolean);
  if (uniqueLearned.length === 0) {
    uniqueLearned.push(
      run.mode === "recon"
        ? "Recon listen (no new branches beyond prior knowledge)"
        : "Run finished (no new structural discoveries)",
    );
  }

  const entry: KnowledgeLearningEntry = {
    entryId: newId(),
    runId,
    runOrdinal: ordinal,
    at,
    mode: run.mode,
    status: run.status,
    summary: `Run ${ordinal} (${run.mode}, ${run.status}) learned: ${uniqueLearned.slice(0, 3).join("; ")}`,
    learned: uniqueLearned,
    recordingHint: `artifacts/destinations/${run.destinationId}/runs/${runId}/`,
    transcriptExcerpt: excerpt || null,
  };
  knowledge.learningLog.push(entry);
  knowledge.sourceRunIds.push(runId);
  knowledge.runCount = knowledge.sourceRunIds.length;
  knowledge.destinationE164 = run.destinationE164;
  knowledge.updatedAt = nowIso();

  await store.saveDestinationKnowledge(knowledge);
  return knowledge;
}

/** Rebuild knowledge for one destination from all finished runs (chronological). */
export async function backfillDestinationKnowledge(
  store: RunStore,
  destinationId: string,
): Promise<DestinationKnowledge | null> {
  if (!store.saveDestinationKnowledge || !store.getDestinationKnowledge) {
    return null;
  }
  const runs = (await store.listRuns({ destinationId })).sort((a, b) =>
    (a.startedAt ?? a.endedAt ?? "").localeCompare(
      b.startedAt ?? b.endedAt ?? "",
    ),
  );
  // Reset then replay.
  const seed = runs[0];
  await store.saveDestinationKnowledge(
    emptyKnowledge(destinationId, seed?.destinationE164),
  );
  let last: DestinationKnowledge | null = null;
  for (const run of runs) {
    if (
      run.status === "completed" ||
      run.status === "failed" ||
      run.status === "cancelled"
    ) {
      last = await mergeRunIntoDestinationKnowledge(store, run.runId);
    }
  }
  return (
    last ??
    (await store.getDestinationKnowledge(destinationId)) ??
    emptyKnowledge(destinationId)
  );
}

/** Backfill every destination that has runs. */
export async function backfillAllDestinationKnowledge(
  store: RunStore,
): Promise<{ destinations: string[]; count: number }> {
  const runs = await store.listRuns();
  const ids = [...new Set(runs.map((r) => r.destinationId))];
  for (const id of ids) {
    await backfillDestinationKnowledge(store, id);
  }
  return { destinations: ids, count: ids.length };
}

/** Attach exploration status for API/UI responses. */
export async function enrichKnowledgeForApi(
  store: RunStore,
  knowledge: DestinationKnowledge,
): Promise<
  DestinationKnowledge & {
    exploration: ReturnType<typeof computeExplorationStatus>;
    outline: string;
  }
> {
  const tree: DestinationMenuTree = {
    destinationId: knowledge.destinationId,
    updatedAt: knowledge.updatedAt,
    sourceRunIds: knowledge.sourceRunIds,
    nodes: knowledge.tree.nodes,
    edges: knowledge.tree.edges,
    coverage: knowledge.tree.coverage,
    ivrClassification: knowledge.classification,
    testingPlan: knowledge.testingPlan,
  };
  const plans = await store.listPlans({
    destinationId: knowledge.destinationId,
  });
  const exploration = computeExplorationStatus({
    destinationId: knowledge.destinationId,
    tree,
    plans,
  });
  return {
    ...knowledge,
    exploration,
    outline: formatMenuTreeOutline(
      knowledge.tree.nodes,
      knowledge.tree.edges,
    ),
  };
}

export function listKnowledgeSummaries(
  items: DestinationKnowledge[],
): Array<{
  destinationId: string;
  destinationE164: string;
  runCount: number;
  companyName: string | null;
  updatedAt: string;
  promptCount: number;
  intentCount: number;
  interactionModel: string | null;
}> {
  return items
    .map((k) => ({
      destinationId: k.destinationId,
      destinationE164: k.destinationE164,
      runCount: k.runCount,
      companyName: k.companyName,
      updatedAt: k.updatedAt,
      promptCount: k.prompts.length,
      intentCount: k.intents.length,
      interactionModel: k.classification?.interactionModel ?? null,
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// Avoid unused import warnings when GraphEdge only used in types structurally
export type { GraphEdge, GraphNode, RunRecord };
