import { describe, expect, it } from "vitest";
import { computeStructuralDiff } from "../src/diff/structural.js";
import type { GraphEdge, GraphNode } from "@magellan/core";

function node(
  id: string,
  label: string,
  depth: number,
  terminal = false,
): GraphNode {
  return {
    nodeId: id,
    runId: "r",
    promptId: null,
    label,
    promptType: terminal ? "terminal" : "dtmf",
    depth,
    isTerminal: terminal,
  };
}

function edge(
  id: string,
  from: string,
  to: string,
  value: string,
): GraphEdge {
  return {
    edgeId: id,
    runId: "r",
    fromNodeId: from,
    toNodeId: to,
    action: "DTMF",
    value,
  };
}

describe("computeStructuralDiff", () => {
  it("flags retargeted edges and new nodes", () => {
    const baseline = {
      nodes: [
        node("a", "Welcome menu", 0),
        node("b", "Balance", 1),
      ],
      edges: [edge("e1", "a", "b", "1")],
    };
    const current = {
      nodes: [
        node("a2", "Welcome menu", 0),
        node("c", "Transfers", 1),
        node("d", "Goodbye", 2, true),
      ],
      edges: [edge("e2", "a2", "c", "1")],
    };
    const findings = computeStructuralDiff(baseline, current);
    expect(findings.some((f) => f.kind === "edge_retargeted")).toBe(true);
    expect(findings.some((f) => f.kind === "node_added")).toBe(true);
    expect(findings.some((f) => f.kind === "node_removed")).toBe(true);
  });
});
