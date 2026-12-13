import { describe, expect, it } from "vitest";
import type { GraphEdge, GraphNode } from "@magellan/core";
import { analyzeIvrMenuPrompt } from "../src/planner/menu-prompt.js";
import {
  buildCrawlStepList,
  computeCoverage,
  computeFrontier,
  formatMenuTreeOutline,
  mergeNodeOptions,
  optionsFromAnalysis,
} from "../src/plans/menu-tree.js";

const ACCEPT =
  "Patching through now. This is the distress signal powered by Twillo, the platform for conversations. If you can hear this, you're the closest hero we've got. Press one to accept the mission. Press 0 any time to repeat. Hero, do you copy?";

const NEBULA =
  "A time traveler called Nebula, the first call nebula's on the roof. The Mind reaper is charging. You've got one move before he notices you. What is it? Press one. Find the device, no Mind reaper, no stolen memories. Press 2. Go straight to nebula, End it at the source. Press 3. Block his way out. With the portal obstructed, he's got nowhere to go. We've lost you. Press any key. We need an answer.";

function node(
  partial: Partial<GraphNode> & Pick<GraphNode, "nodeId" | "label" | "depth">,
): GraphNode {
  return {
    runId: "run-1",
    promptId: null,
    promptType: "dtmf",
    isTerminal: false,
    options: [],
    ...partial,
  };
}

describe("menu-tree", () => {
  it("records all Nebula options on a menu node and computes frontier after taking 1", () => {
    const acceptAnalysis = analyzeIvrMenuPrompt(ACCEPT);
    const acceptOpts = optionsFromAnalysis(
      acceptAnalysis.options,
      new Set(["1"]),
      [],
    );
    expect(acceptOpts).toEqual([
      expect.objectContaining({
        digit: "1",
        label: expect.stringMatching(/accept/i),
        status: "explored",
      }),
    ]);

    const nebulaAnalysis = analyzeIvrMenuPrompt(NEBULA);
    const nebulaOpts = optionsFromAnalysis(
      nebulaAnalysis.options,
      new Set(["1"]),
      [],
    );
    expect(nebulaOpts.map((o) => o.digit)).toEqual(["1", "2", "3"]);
    expect(nebulaOpts.find((o) => o.digit === "1")?.status).toBe("explored");
    expect(nebulaOpts.find((o) => o.digit === "2")?.status).toBe("untried");
    expect(nebulaOpts.find((o) => o.digit === "3")?.status).toBe("untried");
    expect(nebulaAnalysis.timeoutCue).toBe(true);

    const root = node({
      nodeId: "n-root",
      label: ACCEPT,
      depth: 0,
      options: acceptOpts.map((o) =>
        o.digit === "1" ? { ...o, childNodeId: "n-nebula" } : o,
      ),
      repeatDigit: acceptAnalysis.repeatDigit,
    });
    const nebula = node({
      nodeId: "n-nebula",
      label: NEBULA,
      depth: 1,
      options: nebulaOpts.map((o) =>
        o.digit === "1" ? { ...o, childNodeId: "n-leaf1" } : o,
      ),
      timeoutCue: true,
    });
    const leaf = node({
      nodeId: "n-leaf1",
      label: "You found the device. Signal fading.",
      depth: 2,
      isTerminal: true,
      promptType: "terminal",
    });
    const edges: GraphEdge[] = [
      {
        edgeId: "e1",
        runId: "run-1",
        fromNodeId: "n-root",
        toNodeId: "n-nebula",
        action: "DTMF",
        value: "1",
      },
      {
        edgeId: "e2",
        runId: "run-1",
        fromNodeId: "n-nebula",
        toNodeId: "n-leaf1",
        action: "DTMF",
        value: "1",
      },
    ];
    const nodes = [root, nebula, leaf];
    const coverage = computeCoverage(nodes);
    expect(coverage.totalOptions).toBe(4); // accept + 3 nebula
    expect(coverage.exploredOptions).toBe(2); // accept 1 + nebula 1

    const frontier = computeFrontier(nodes, edges);
    expect(frontier.map((f) => f.pathDigits.join(">"))).toEqual([
      "1>2",
      "1>3",
    ]);
    expect(frontier[0]?.optionLabel).toMatch(/nebula/i);

    const outline = formatMenuTreeOutline(nodes, edges);
    expect(outline).toMatch(/1 Find the device/i);
    expect(outline).toMatch(/2 .*unexplored/i);
    expect(outline).toMatch(/3 .*unexplored/i);

    const steps = buildCrawlStepList(frontier[0]!, nodes, edges);
    expect(steps.filter((s) => s.action === "send_digits").map((s) => s.value)).toEqual([
      "1",
      "2",
    ]);
    expect(steps.some((s) => s.action === "hangup")).toBe(true);
  });

  it("merges option lists without dropping untried siblings", () => {
    const a = optionsFromAnalysis(
      [
        { digit: "1", label: "Find the device" },
        { digit: "2", label: "Go to nebula" },
      ],
      new Set(["1"]),
      [],
    );
    const b = optionsFromAnalysis(
      [
        { digit: "2", label: "Go straight to nebula, End it at the source" },
        { digit: "3", label: "Block his way out" },
      ],
      new Set(),
      [],
    );
    const merged = mergeNodeOptions(a, b);
    expect(merged.map((o) => o.digit)).toEqual(["1", "2", "3"]);
    expect(merged.find((o) => o.digit === "1")?.status).toBe("explored");
    expect(merged.find((o) => o.digit === "2")?.label).toMatch(/straight/i);
    expect(merged.find((o) => o.digit === "3")?.status).toBe("untried");
  });
});
