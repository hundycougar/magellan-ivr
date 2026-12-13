import { describe, expect, it } from "vitest";
import { graphToMermaid } from "../src/graph/mermaid.js";

describe("graphToMermaid", () => {
  it("emits flowchart TD", () => {
    const mermaid = graphToMermaid(
      [
        {
          nodeId: "n1",
          runId: "r",
          promptId: null,
          label: "Welcome",
          promptType: "dtmf",
          depth: 0,
          isTerminal: false,
        },
        {
          nodeId: "n2",
          runId: "r",
          promptId: null,
          label: "Goodbye",
          promptType: "terminal",
          depth: 1,
          isTerminal: true,
        },
      ],
      [
        {
          edgeId: "e1",
          runId: "r",
          fromNodeId: "n1",
          toNodeId: "n2",
          action: "DTMF",
          value: "1",
        },
      ],
    );
    expect(mermaid).toContain("flowchart TD");
    expect(mermaid).toContain("n1");
    expect(mermaid).toContain("DTMF:1");
  });
});
