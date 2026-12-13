import type { GraphEdge, GraphNode } from "@magellan/core";

/**
 * Simple layered SVG export (no external deps). Unexplored options render as
 * dashed placeholder nodes under their parent menu. Real nodes carry
 * data-node-id for UI click handlers.
 */
export function graphToSvg(nodes: GraphNode[], edges: GraphEdge[]): string {
  type Lay = {
    id: string;
    label: string;
    depth: number;
    dashed?: boolean;
    terminal?: boolean;
    /** Real graph node (not a placeholder) — clickable in the UI. */
    real?: boolean;
  };
  const layout: Lay[] = nodes.map((n) => ({
    id: n.nodeId,
    label: n.label,
    depth: n.depth,
    terminal: n.isTerminal,
    real: true,
  }));

  const edgeKeys = new Set(
    edges.map((e) => `${e.fromNodeId}|${e.action}|${e.value}`),
  );
  const placeholderEdges: Array<{ from: string; to: string; label: string }> =
    [];

  for (const node of nodes) {
    for (const opt of node.options ?? []) {
      const action =
        opt.type === "speech" || opt.digit.startsWith("say:")
          ? "SPEECH"
          : "DTMF";
      const value =
        action === "SPEECH"
          ? (opt.phrase ?? opt.digit.replace(/^say:/, ""))
          : opt.digit;
      const key = `${node.nodeId}|${action}|${value}`;
      const digitKey = `${node.nodeId}|DTMF|${opt.digit}`;
      const speechKey = `${node.nodeId}|SPEECH|${opt.digit.replace(/^say:/, "")}`;
      if (
        opt.status === "explored" &&
        (opt.childNodeId ||
          edgeKeys.has(key) ||
          edgeKeys.has(digitKey) ||
          edgeKeys.has(speechKey))
      ) {
        continue;
      }
      if (
        opt.childNodeId &&
        (edgeKeys.has(key) ||
          edgeKeys.has(digitKey) ||
          edgeKeys.has(speechKey))
      ) {
        continue;
      }
      const phId = `${node.nodeId}__u${opt.digit.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      layout.push({
        id: phId,
        label: `${opt.label || value} (unexplored)`,
        depth: node.depth + 1,
        dashed: true,
        real: false,
      });
      placeholderEdges.push({
        from: node.nodeId,
        to: phId,
        label: `${action}:${value}`,
      });
    }
  }

  const byDepth = new Map<number, Lay[]>();
  for (const node of layout) {
    const list = byDepth.get(node.depth) ?? [];
    list.push(node);
    byDepth.set(node.depth, list);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  const nodePos = new Map<string, { x: number; y: number }>();
  const colW = 220;
  const rowH = 90;
  let maxCols = 1;
  for (const d of depths) {
    const row = byDepth.get(d) ?? [];
    maxCols = Math.max(maxCols, row.length);
    row.forEach((n, i) => {
      nodePos.set(n.id, { x: 40 + i * colW, y: 40 + d * rowH });
    });
  }
  const width = Math.max(400, 80 + maxCols * colW);
  const height = Math.max(200, 80 + (depths.length || 1) * rowH);

  const allEdges = [
    ...edges.map((e) => ({
      from: e.fromNodeId,
      to: e.toNodeId,
      label: `${e.action}:${e.value}`,
      dashed: false,
    })),
    ...placeholderEdges.map((e) => ({ ...e, dashed: true })),
  ];

  const edgeEls = allEdges
    .map((e) => {
      const a = nodePos.get(e.from);
      const b = nodePos.get(e.to);
      if (!a || !b) return "";
      const mx = (a.x + b.x) / 2 + 80;
      const my = (a.y + b.y) / 2 + 24;
      const dash = e.dashed ? ' stroke-dasharray="6 4"' : "";
      const stroke = e.dashed ? "#94a3b8" : "#334155";
      return [
        `<line x1="${a.x + 80}" y1="${a.y + 28}" x2="${b.x + 80}" y2="${b.y}" stroke="${stroke}" stroke-width="1.5"${dash} marker-end="url(#arrow)"/>`,
        `<text x="${mx}" y="${my}" font-size="11" fill="#475569" text-anchor="middle">${escapeXml(e.label)}</text>`,
      ].join("\n");
    })
    .join("\n");

  const nodeEls = layout
    .map((n) => {
      const p = nodePos.get(n.id);
      if (!p) return "";
      const label = escapeXml(truncate(n.label, 36));
      const title = escapeXml(n.label.replace(/\s+/g, " ").trim());
      const fill = n.dashed ? "#f8fafc" : n.terminal ? "#fecaca" : "#e2e8f0";
      const dash = n.dashed ? ' stroke-dasharray="5 4"' : "";
      const stroke = n.dashed ? "#94a3b8" : "#0f172a";
      const dataAttrs = n.real
        ? ` data-node-id="${escapeXml(n.id)}" class="graph-node" style="cursor:pointer"`
        : ` class="graph-node-placeholder"`;
      return [
        `<g${dataAttrs}>`,
        `<title>${title}</title>`,
        `<rect x="${p.x}" y="${p.y}" width="160" height="48" rx="6" fill="${fill}" stroke="${stroke}"${dash}/>`,
        `<text x="${p.x + 80}" y="${p.y + 28}" font-size="12" text-anchor="middle" fill="#0f172a">${label}</text>`,
        `</g>`,
      ].join("\n");
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
      <path d="M0,0 L6,3 L0,6 Z" fill="#334155"/>
    </marker>
  </defs>
  <rect width="100%" height="100%" fill="#f8fafc"/>
  ${edgeEls}
  ${nodeEls}
</svg>
`;
}

function truncate(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
