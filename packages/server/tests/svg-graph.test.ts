import { describe, expect, it } from "vitest";
import { graphToSvg } from "../src/graph/svg.js";
import type { GraphEdge, GraphNode } from "@magellan/core";

describe("graphToSvg", () => {
  it("marks real nodes with data-node-id and dashes unexplored speech options", () => {
    const nodes: GraphNode[] = [
      {
        nodeId: "n1",
        runId: "r1",
        promptId: null,
        label: "Thank you for calling American Airlines",
        promptType: "menu",
        depth: 0,
        isTerminal: false,
        options: [
          {
            digit: "say:reservations",
            label: "reservations",
            status: "explored",
            childNodeId: "n2",
            type: "speech",
            phrase: "reservations",
          },
          {
            digit: "say:change flight",
            label: "change flight",
            status: "untried",
            childNodeId: null,
            type: "speech",
            phrase: "change flight",
          },
        ],
      },
      {
        nodeId: "n2",
        runId: "r1",
        promptId: null,
        label: "In a few words tell us why you are calling",
        promptType: "open",
        depth: 1,
        isTerminal: false,
        options: [],
      },
    ];
    const edges: GraphEdge[] = [
      {
        edgeId: "e1",
        runId: "r1",
        fromNodeId: "n1",
        toNodeId: "n2",
        action: "SPEECH",
        value: "reservations",
      },
    ];
    const svg = graphToSvg(nodes, edges);
    expect(svg).toContain('data-node-id="n1"');
    expect(svg).toContain('data-node-id="n2"');
    expect(svg).toContain("unexplored");
    expect(svg).toContain("stroke-dasharray");
    expect(svg).toContain("SPEECH:change flight");
  });
});
