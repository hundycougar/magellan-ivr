/**
 * Menu option tree helpers: attach options to nodes, compute frontier paths,
 * outline/coverage views, and replay step lists for branch crawl.
 */
import type {
  DestinationMenuTree,
  FrontierTarget,
  GraphEdge,
  GraphNode,
  MenuOptionRecord,
  MenuTreeCoverage,
  ProposedBranch,
  StepRecord,
} from "@magellan/core";
import { newId, normalizePromptText, nowIso } from "@magellan/core";
import { promptsNearDuplicate } from "../planner/prompt-similarity.js";

export function emptyOptions(): MenuOptionRecord[] {
  return [];
}

export function optionKey(o: {
  digit: string;
  type?: string | null;
  phrase?: string | null;
}): string {
  if (o.type === "speech") {
    return o.digit.startsWith("say:")
      ? o.digit
      : `say:${(o.phrase ?? o.digit).toLowerCase()}`;
  }
  return o.digit;
}

export function optionsFromAnalysis(
  options: Array<{ digit: string; label: string }>,
  exploredDigits: ReadonlySet<string>,
  edgesFromNode: GraphEdge[],
  speechOptions: Array<{ key: string; phrase: string; label: string }> = [],
): MenuOptionRecord[] {
  const dtmf = options.map((o) => {
    const edge = edgesFromNode.find(
      (e) => e.action === "DTMF" && e.value === o.digit,
    );
    const explored = exploredDigits.has(o.digit) || Boolean(edge);
    return {
      digit: o.digit,
      label: o.label,
      status: explored ? ("explored" as const) : ("untried" as const),
      childNodeId: edge?.toNodeId ?? null,
      type: "dtmf" as const,
      phrase: null,
    };
  });
  const speech = speechOptions.map((o) => {
    const edge = edgesFromNode.find(
      (e) =>
        e.action === "SPEECH" &&
        (e.value === o.phrase || e.value === o.key),
    );
    const explored = exploredDigits.has(o.key) || Boolean(edge);
    return {
      digit: o.key,
      label: o.label,
      status: explored ? ("explored" as const) : ("untried" as const),
      childNodeId: edge?.toNodeId ?? null,
      type: "speech" as const,
      phrase: o.phrase,
    };
  });
  return [...dtmf, ...speech];
}

/** Merge newly heard options into an existing node option list. */
export function mergeNodeOptions(
  existing: MenuOptionRecord[] | undefined,
  incoming: MenuOptionRecord[],
): MenuOptionRecord[] {
  const byKey = new Map<string, MenuOptionRecord>();
  for (const o of existing ?? []) byKey.set(optionKey(o), { ...o });
  for (const o of incoming) {
    const key = optionKey(o);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...o });
      continue;
    }
    byKey.set(key, {
      digit: o.digit || prev.digit,
      label:
        o.label.length >= prev.label.length ? o.label : prev.label || o.label,
      status:
        prev.status === "explored" || o.status === "explored"
          ? "explored"
          : "untried",
      childNodeId: o.childNodeId ?? prev.childNodeId,
      type: o.type ?? prev.type ?? "dtmf",
      phrase: o.phrase ?? prev.phrase ?? null,
    });
  }
  return [...byKey.values()].sort((a, b) =>
    optionKey(a).localeCompare(optionKey(b), undefined, { numeric: true }),
  );
}

/** Mark a digit/speech option explored and link the child node. */
export function markOptionExplored(
  node: GraphNode,
  digit: string,
  childNodeId: string,
): GraphNode {
  const options = [...(node.options ?? [])];
  const idx = options.findIndex(
    (o) => o.digit === digit || optionKey(o) === digit,
  );
  if (idx >= 0) {
    options[idx] = {
      ...options[idx]!,
      status: "explored",
      childNodeId,
    };
  } else {
    const speech = digit.startsWith("say:");
    options.push({
      digit,
      label: speech ? digit.replace(/^say:/, "") : `option ${digit}`,
      status: "explored",
      childNodeId,
      type: speech ? "speech" : "dtmf",
      phrase: speech ? digit.replace(/^say:/, "") : null,
    });
  }
  return { ...node, options };
}

export function computeCoverage(
  nodes: GraphNode[],
): MenuTreeCoverage {
  let total = 0;
  let explored = 0;
  for (const n of nodes) {
    for (const o of n.options ?? []) {
      total += 1;
      if (o.status === "explored") explored += 1;
    }
  }
  return { exploredOptions: explored, totalOptions: total };
}

function childrenByDigit(
  nodeId: string,
  edges: GraphEdge[],
): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of edges) {
    if (e.fromNodeId !== nodeId) continue;
    if (e.action === "DTMF") m.set(e.value, e.toNodeId);
    if (e.action === "SPEECH") {
      const key = e.value.startsWith("say:") ? e.value : `say:${e.value}`;
      m.set(key, e.toNodeId);
      m.set(e.value, e.toNodeId);
    }
  }
  return m;
}

function pathStepForOption(opt: MenuOptionRecord): {
  action: "DTMF" | "SPEECH";
  value: string;
} {
  if (opt.type === "speech") {
    return { action: "SPEECH", value: opt.phrase ?? opt.digit.replace(/^say:/, "") };
  }
  return { action: "DTMF", value: opt.digit };
}

function rootNodes(nodes: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  const targets = new Set(edges.map((e) => e.toNodeId));
  const roots = nodes.filter((n) => !targets.has(n.nodeId));
  if (roots.length > 0) return roots.sort((a, b) => a.depth - b.depth);
  return [...nodes].sort((a, b) => a.depth - b.depth).slice(0, 1);
}

/**
 * Depth-first frontier of untried options with the digit path to each menu.
 */
export function computeFrontier(
  nodes: GraphNode[],
  edges: GraphEdge[],
): FrontierTarget[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const out: FrontierTarget[] = [];

  function walk(nodeId: string, pathToMenu: string[]): void {
    const node = byId.get(nodeId);
    if (!node) return;
    const childMap = childrenByDigit(nodeId, edges);
    for (const opt of node.options ?? []) {
      const key = optionKey(opt);
      const childId =
        opt.childNodeId ??
        childMap.get(key) ??
        childMap.get(opt.digit) ??
        null;
      if (opt.status === "untried" || !childId) {
        if (opt.status === "untried") {
          const step = pathStepForOption(opt);
          const pathDigits = [...pathToMenu, key];
          out.push({
            fromNodeId: node.nodeId,
            digit: key,
            optionLabel: opt.label,
            optionType: opt.type ?? "dtmf",
            phrase: opt.phrase ?? null,
            pathToMenu: [...pathToMenu],
            pathDigits,
            pathSteps: pathDigits.map((v) =>
              v.startsWith("say:")
                ? { action: "SPEECH" as const, value: v.replace(/^say:/, "") }
                : { action: "DTMF" as const, value: v },
            ),
            menuHint: node.label,
          });
          void step;
        }
      }
      if (childId) {
        walk(childId, [...pathToMenu, key]);
      }
    }
    // Also walk edges that may not be listed in options yet.
    for (const [digit, childId] of childMap) {
      const listed = (node.options ?? []).some(
        (o) => o.digit === digit || optionKey(o) === digit,
      );
      if (!listed) walk(childId, [...pathToMenu, digit]);
    }
  }

  for (const root of rootNodes(nodes, edges)) {
    walk(root.nodeId, []);
  }
  return out;
}

export function frontierToProposedBranches(
  frontier: FrontierTarget[],
): ProposedBranch[] {
  return frontier.map((t) => {
    const action = t.optionType === "speech" ? ("SPEECH" as const) : ("DTMF" as const);
    return {
      fromNodeId: t.fromNodeId,
      action,
      value:
        t.optionType === "speech"
          ? (t.phrase ?? t.digit.replace(/^say:/, ""))
          : t.digit,
      rationale: `Untried option ${t.digit} (${t.optionLabel}) via path [${t.pathDigits.join(" → ")}]`,
      pathDigits: t.pathDigits,
      optionLabel: t.optionLabel,
    };
  });
}

/** Indented outline for Results UI. */
export function formatMenuTreeOutline(
  nodes: GraphNode[],
  edges: GraphEdge[],
): string {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines: string[] = [];

  function walk(nodeId: string, indent: string, path: string[]): void {
    const node = byId.get(nodeId);
    if (!node) return;
    const head = truncate(node.label, 72);
    const term = node.isTerminal ? " [leaf]" : "";
    lines.push(`${indent}${head}${term}`);
    const childMap = childrenByDigit(nodeId, edges);
    const opts = node.options ?? [];
    if (opts.length === 0 && childMap.size === 0) return;
    for (const opt of opts) {
      const childId = opt.childNodeId ?? childMap.get(opt.digit) ?? null;
      const tag = opt.type === "speech" ? "say" : opt.digit;
      if (opt.status === "untried" || !childId) {
        lines.push(
          `${indent}  ${tag} ${opt.label} [${opt.type ?? "dtmf"}] (unexplored)`,
        );
      } else {
        lines.push(`${indent}  ${tag} ${opt.label} [${opt.type ?? "dtmf"}] ->`);
        walk(childId, `${indent}    `, [...path, optionKey(opt)]);
      }
    }
    for (const [digit, childId] of childMap) {
      if (opts.some((o) => o.digit === digit)) continue;
      lines.push(`${indent}  ${digit} (taken) ->`);
      walk(childId, `${indent}    `, [...path, digit]);
    }
  }

  for (const root of rootNodes(nodes, edges)) {
    walk(root.nodeId, "", []);
  }
  return lines.join("\n");
}

/**
 * Build a replay step list: wait+digit for each path digit, then hangup after
 * recording the branch (hangup appended by caller or included).
 */
export function buildCrawlStepList(
  target: FrontierTarget,
  nodes: GraphNode[],
  edges: GraphEdge[],
): StepRecord[] {
  const stepListId = newId();
  const steps: StepRecord[] = [];
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  let nodeId: string | null = rootNodes(nodes, edges)[0]?.nodeId ?? null;
  const fullPath = target.pathDigits;

  const typedPath =
    target.pathSteps && target.pathSteps.length === fullPath.length
      ? target.pathSteps
      : fullPath.map((v) =>
          v.startsWith("say:")
            ? { action: "SPEECH" as const, value: v.replace(/^say:/, "") }
            : { action: "DTMF" as const, value: v },
        );

  for (let i = 0; i < typedPath.length; i++) {
    const hop = typedPath[i]!;
    const key =
      hop.action === "SPEECH"
        ? hop.value.startsWith("say:")
          ? hop.value
          : `say:${hop.value}`
        : hop.value;
    const node = nodeId ? byId.get(nodeId) : undefined;
    // For speech hops, prefer a menu that asks for input — not privacy/preamble roots.
    const speechAskHint =
      hop.action === "SPEECH"
        ? [...byId.values()]
            .filter(
              (n) =>
                n.promptType === "speech" ||
                n.promptType === "mixed" ||
                /\b(in a few words|tell me|how can i help|say things like)\b/i.test(
                  n.label,
                ),
            )
            .sort((a, b) => b.label.length - a.label.length)[0]?.label
        : undefined;
    const waitHint =
      hop.action === "SPEECH"
        ? (speechAskHint ??
          (target.menuHint &&
          /\b(in a few words|tell me|how can i help|say)\b/i.test(target.menuHint)
            ? target.menuHint
            : null) ??
          node?.label ??
          target.menuHint)
        : (node?.label ?? target.menuHint);
    steps.push({
      stepId: newId(),
      stepListId,
      index: steps.length,
      action: "wait_for_prompt_end",
      value: null,
      expectedPromptHint: waitHint,
      observedPromptId: null,
      status: "pending",
      startedAt: null,
      endedAt: null,
      rationale:
        i < typedPath.length - 1
          ? `Replay path ${hop.action} ${hop.value} at known menu`
          : `Take untried option ${hop.value} (${target.optionLabel})`,
    });
    steps.push({
      stepId: newId(),
      stepListId,
      index: steps.length,
      action: hop.action === "SPEECH" ? "say" : "send_digits",
      value: hop.value,
      expectedPromptHint: null,
      observedPromptId: null,
      status: "pending",
      startedAt: null,
      endedAt: null,
      rationale:
        i < typedPath.length - 1
          ? `Path ${fullPath.slice(0, i + 1).join("→")}`
          : `Explore ${hop.value}: ${target.optionLabel}`,
    });
    if (node) {
      const childMap = childrenByDigit(node.nodeId, edges);
      const opt = (node.options ?? []).find(
        (o) => o.digit === key || optionKey(o) === key || o.phrase === hop.value,
      );
      nodeId = opt?.childNodeId ?? childMap.get(key) ?? childMap.get(hop.value) ?? null;
    } else {
      nodeId = null;
    }
  }

  steps.push({
    stepId: newId(),
    stepListId,
    index: steps.length,
    action: "wait_for_prompt_end",
    value: null,
    expectedPromptHint: null,
    observedPromptId: null,
    status: "pending",
    startedAt: null,
    endedAt: null,
    rationale: "Record the prompt that follows the explored branch",
  });
  steps.push({
    stepId: newId(),
    stepListId,
    index: steps.length,
    action: "hangup",
    value: null,
    expectedPromptHint: null,
    observedPromptId: null,
    status: "pending",
    startedAt: null,
    endedAt: null,
    rationale: "Hang up after recording branch (one call per frontier target)",
  });

  return steps;
}

/** Merge a completed run graph into the destination menu tree. */
export function mergeIntoDestinationTree(
  prior: DestinationMenuTree | null,
  destinationId: string,
  runId: string,
  nodes: GraphNode[],
  edges: GraphEdge[],
): DestinationMenuTree {
  if (!prior) {
    return {
      destinationId,
      updatedAt: nowIso(),
      sourceRunIds: [runId],
      nodes: nodes.map((n) => ({ ...n, options: [...(n.options ?? [])] })),
      edges: [...edges],
      coverage: computeCoverage(nodes),
      ivrClassification: null,
      testingPlan: null,
    };
  }

  const mergedNodes = [...prior.nodes.map((n) => ({ ...n }))];
  const mergedEdges = [...prior.edges];
  const sourceRunIds = [...new Set([...prior.sourceRunIds, runId])];

  for (const node of nodes) {
    const match = mergedNodes.find(
      (n) =>
        n.depth === node.depth && promptsNearDuplicate(n.label, node.label),
    );
    if (match) {
      match.label =
        node.label.length >= match.label.length ? node.label : match.label;
      match.options = mergeNodeOptions(match.options, node.options ?? []);
      match.repeatDigit = node.repeatDigit ?? match.repeatDigit ?? null;
      match.timeoutCue = Boolean(node.timeoutCue || match.timeoutCue);
      match.isTerminal = match.isTerminal || node.isTerminal;
      // Remap edges that pointed at `node` in this run onto `match`.
      for (const e of edges) {
        const fromId =
          e.fromNodeId === node.nodeId
            ? match.nodeId
            : remapVia(mergedNodes, nodes, e.fromNodeId);
        const toId =
          e.toNodeId === node.nodeId
            ? match.nodeId
            : remapVia(mergedNodes, nodes, e.toNodeId);
        if (!fromId || !toId) continue;
        if (
          !mergedEdges.some(
            (x) =>
              x.fromNodeId === fromId &&
              x.toNodeId === toId &&
              x.action === e.action &&
              x.value === e.value,
          )
        ) {
          mergedEdges.push({
            ...e,
            edgeId: newId(),
            fromNodeId: fromId,
            toNodeId: toId,
          });
        }
        if (e.action === "DTMF") {
          const parent = mergedNodes.find((n) => n.nodeId === fromId);
          if (parent) {
            Object.assign(
              parent,
              markOptionExplored(parent, e.value, toId),
            );
          }
        }
      }
    } else {
      mergedNodes.push({ ...node, options: [...(node.options ?? [])] });
      for (const e of edges) {
        if (e.fromNodeId === node.nodeId || e.toNodeId === node.nodeId) {
          if (
            !mergedEdges.some(
              (x) =>
                x.fromNodeId === e.fromNodeId &&
                x.toNodeId === e.toNodeId &&
                x.value === e.value,
            )
          ) {
            mergedEdges.push({ ...e, edgeId: newId() });
          }
        }
      }
    }
  }

  // Sync option child links from edges.
  for (const e of mergedEdges) {
    if (e.action !== "DTMF") continue;
    const parent = mergedNodes.find((n) => n.nodeId === e.fromNodeId);
    if (parent) {
      Object.assign(parent, markOptionExplored(parent, e.value, e.toNodeId));
    }
  }

  return {
    destinationId,
    updatedAt: nowIso(),
    sourceRunIds,
    nodes: mergedNodes,
    edges: mergedEdges,
    coverage: computeCoverage(mergedNodes),
    ivrClassification: prior.ivrClassification ?? null,
    testingPlan: prior.testingPlan ?? null,
  };
}

function remapVia(
  merged: GraphNode[],
  runNodes: GraphNode[],
  runNodeId: string,
): string | null {
  const runNode = runNodes.find((n) => n.nodeId === runNodeId);
  if (!runNode) return null;
  const match = merged.find(
    (n) =>
      n.depth === runNode.depth &&
      promptsNearDuplicate(n.label, runNode.label),
  );
  return match?.nodeId ?? runNodeId;
}

function truncate(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

export function menuKey(label: string): string {
  return normalizePromptText(label);
}
