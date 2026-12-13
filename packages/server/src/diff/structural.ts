import type {
  GraphEdge,
  GraphNode,
  StructuralDiffFinding,
} from "@magellan/core";
import { normalizePromptText } from "@magellan/core";
import { promptsNearDuplicate } from "../planner/prompt-similarity.js";

/**
 * Structural graph diff. Near-duplicate / prefix labels (ASR growth) count as
 * the same node so truncated partials do not create node_added noise.
 */
export function computeStructuralDiff(
  baseline: { nodes: GraphNode[]; edges: GraphEdge[] },
  current: { nodes: GraphNode[]; edges: GraphEdge[] },
): StructuralDiffFinding[] {
  const findings: StructuralDiffFinding[] = [];
  const baseCanon = canonicalizeNodes(baseline.nodes);
  const curCanon = canonicalizeNodes(current.nodes);

  for (const node of curCanon) {
    if (!findNear(baseCanon, node.label)) {
      findings.push({
        kind: "node_added",
        summary: `New node: ${truncate(node.label)}`,
        details: { nodeId: node.nodeId, label: node.label },
      });
    }
  }
  for (const node of baseCanon) {
    if (!findNear(curCanon, node.label)) {
      findings.push({
        kind: "node_removed",
        summary: `Missing node: ${truncate(node.label)}`,
        details: { nodeId: node.nodeId, label: node.label },
      });
    }
  }

  const baseEdges = edgeKeyMap(baseline);
  const curEdges = edgeKeyMap(current);

  for (const [key, edge] of curEdges) {
    const base = baseEdges.get(key);
    if (!base) {
      findings.push({
        kind: "edge_added",
        summary: `New edge ${key}`,
        details: { edgeId: edge.edgeId, key },
      });
      continue;
    }
    const baseTo = labelOf(baseline.nodes, base.toNodeId);
    const curTo = labelOf(current.nodes, edge.toNodeId);
    if (
      normalizePromptText(baseTo) !== normalizePromptText(curTo) &&
      !promptsNearDuplicate(baseTo, curTo)
    ) {
      findings.push({
        kind: "edge_retargeted",
        summary: `Edge ${key} retargeted (${truncate(baseTo)} → ${truncate(curTo)})`,
        details: {
          edgeId: edge.edgeId,
          from: key,
          baselineTo: baseTo,
          currentTo: curTo,
        },
      });
    }
  }
  for (const [key, edge] of baseEdges) {
    if (!curEdges.has(key)) {
      findings.push({
        kind: "edge_removed",
        summary: `Missing edge ${key}`,
        details: { edgeId: edge.edgeId, key },
      });
    }
  }

  const baseTerminals = baseline.nodes.filter((n) => n.isTerminal).length;
  const curTerminals = current.nodes.filter((n) => n.isTerminal).length;
  if (baseTerminals !== curTerminals) {
    findings.push({
      kind: "terminal_changed",
      summary: `Terminal node count ${baseTerminals} → ${curTerminals}`,
      details: { baseline: baseTerminals, current: curTerminals },
    });
  }

  const baseDepth = maxDepth(baseline.nodes);
  const curDepth = maxDepth(current.nodes);
  if (baseDepth !== curDepth) {
    findings.push({
      kind: "depth_changed",
      summary: `Max depth ${baseDepth} → ${curDepth}`,
      details: { baseline: baseDepth, current: curDepth },
    });
  }

  return findings;
}

/** Drop prefix/paraphrase duplicates — keep the richest label per cluster. */
export function canonicalizeNodes(nodes: GraphNode[]): GraphNode[] {
  const out: GraphNode[] = [];
  for (const n of nodes) {
    const hit = out.findIndex((o) => promptsNearDuplicate(o.label, n.label));
    if (hit < 0) {
      out.push({ ...n, options: [...(n.options ?? [])] });
      continue;
    }
    const prev = out[hit]!;
    const richer =
      n.label.trim().length > prev.label.trim().length ? n.label : prev.label;
    const byDigit = new Map(
      [...(prev.options ?? []), ...(n.options ?? [])].map((o) => [o.digit, o]),
    );
    // Prefer explored status when merging option records.
    for (const o of n.options ?? []) {
      const existing = byDigit.get(o.digit);
      if (!existing) {
        byDigit.set(o.digit, o);
        continue;
      }
      byDigit.set(o.digit, {
        ...existing,
        label:
          o.label.length >= existing.label.length ? o.label : existing.label,
        status:
          existing.status === "explored" || o.status === "explored"
            ? "explored"
            : "untried",
        childNodeId: o.childNodeId ?? existing.childNodeId,
      });
    }
    out[hit] = {
      ...prev,
      label: richer,
      options: [...byDigit.values()],
      isTerminal: prev.isTerminal || n.isTerminal,
      timeoutCue: Boolean(prev.timeoutCue || n.timeoutCue),
      repeatDigit: n.repeatDigit ?? prev.repeatDigit ?? null,
    };
  }
  return out;
}

function findNear(nodes: GraphNode[], label: string): GraphNode | undefined {
  return nodes.find((n) => promptsNearDuplicate(n.label, label));
}

function edgeKeyMap(graph: {
  nodes: GraphNode[];
  edges: GraphEdge[];
}): Map<string, GraphEdge> {
  const labels = new Map(
    graph.nodes.map((n) => [n.nodeId, normalizePromptText(n.label)]),
  );
  const m = new Map<string, GraphEdge>();
  for (const e of graph.edges) {
    const from = labels.get(e.fromNodeId) ?? e.fromNodeId;
    const key = `${from}|${e.action}|${e.value}`;
    m.set(key, e);
  }
  return m;
}

function labelOf(nodes: GraphNode[], nodeId: string): string {
  return nodes.find((n) => n.nodeId === nodeId)?.label ?? nodeId;
}

function maxDepth(nodes: GraphNode[]): number {
  return nodes.reduce((m, n) => Math.max(m, n.depth), 0);
}

function truncate(s: string): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= 60 ? t : `${t.slice(0, 59)}…`;
}
