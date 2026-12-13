import type { GraphEdge, GraphNode } from "@magellan/core";

/** Deterministic Mermaid flowchart TD from run graph JSON (incl. unexplored options). */
export function graphToMermaid(
  nodes: GraphNode[],
  edges: GraphEdge[],
): string {
  const lines = ["flowchart TD"];
  const sortedNodes = [...nodes].sort(
    (a, b) => a.depth - b.depth || a.nodeId.localeCompare(b.nodeId),
  );
  const edgeKeys = new Set(
    edges.map((e) => `${e.fromNodeId}|${e.action}|${e.value}`),
  );

  for (const node of sortedNodes) {
    const label = escapeMermaid(truncate(node.label, 48));
    const shape = node.isTerminal
      ? `${node.nodeId}([\"${label}\"])`
      : `${node.nodeId}[\"${label}\"]`;
    lines.push(`  ${shape}`);

    for (const opt of node.options ?? []) {
      const key = `${node.nodeId}|DTMF|${opt.digit}`;
      if (opt.status === "explored" && edgeKeys.has(key)) continue;
      if (opt.childNodeId && edgeKeys.has(key)) continue;
      const phId = `${node.nodeId}_u${opt.digit}`.replace(/[^a-zA-Z0-9_]/g, "_");
      const phLabel = escapeMermaid(
        truncate(`${opt.digit} ${opt.label} (unexplored)`, 40),
      );
      lines.push(`  ${phId}[\"${phLabel}\"]`);
      lines.push(
        `  ${node.nodeId} -.->|\"DTMF:${opt.digit}\"| ${phId}`,
      );
      lines.push(`  style ${phId} stroke-dasharray: 5 5,fill:#f8fafc,stroke:#94a3b8`);
    }
  }

  const sortedEdges = [...edges].sort((a, b) =>
    a.edgeId.localeCompare(b.edgeId),
  );
  for (const edge of sortedEdges) {
    const elabel = escapeMermaid(`${edge.action}:${edge.value}`);
    lines.push(`  ${edge.fromNodeId} -->|\"${elabel}\"| ${edge.toNodeId}`);
  }
  return `${lines.join("\n")}\n`;
}

function truncate(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

function escapeMermaid(s: string): string {
  return s.replace(/"/g, "'").replace(/[\[\](){}]/g, " ");
}
