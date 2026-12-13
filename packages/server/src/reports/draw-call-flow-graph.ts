/** Shared layered call-flow drawing for run and number PDFs. */

function trunc(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

function ensureSpace(doc: PDFKit.PDFDocument, need: number): void {
  if (doc.y + need > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}

export function drawCallFlowGraph(
  doc: PDFKit.PDFDocument,
  nodes: Array<{
    nodeId: string;
    label: string;
    depth: number;
    isTerminal: boolean;
    options?: Array<{ digit: string; label: string; status: string }>;
  }>,
  edges: Array<{ fromNodeId: string; toNodeId: string; value: string; action?: string }>,
): void {
  if (nodes.length === 0) {
    doc.fontSize(10).fillColor("#102a43").text("(no graph nodes)");
    return;
  }

  // Include dashed unexplored placeholders so PDF matches the SVG view.
  type Lay = {
    nodeId: string;
    label: string;
    depth: number;
    isTerminal: boolean;
    dashed?: boolean;
  };
  const layout: Lay[] = nodes.map((n) => ({
    nodeId: n.nodeId,
    label: n.label,
    depth: n.depth,
    isTerminal: n.isTerminal,
  }));
  const edgeKeys = new Set(
    edges.map((e) => `${e.fromNodeId}|${e.action ?? "DTMF"}|${e.value}`),
  );
  const drawEdges: Array<{
    fromNodeId: string;
    toNodeId: string;
    value: string;
    dashed?: boolean;
  }> = edges.map((e) => ({
    fromNodeId: e.fromNodeId,
    toNodeId: e.toNodeId,
    value: e.action ? `${e.action}:${e.value}` : e.value,
  }));

  for (const node of nodes) {
    for (const opt of node.options ?? []) {
      const action =
        opt.digit.startsWith("say:") || /speech/i.test(opt.label)
          ? "SPEECH"
          : "DTMF";
      const value = action === "SPEECH" ? opt.digit.replace(/^say:/, "") : opt.digit;
      const key = `${node.nodeId}|${action}|${value}`;
      if (opt.status === "explored" && edgeKeys.has(key)) continue;
      if (opt.status === "explored") continue;
      const phId = `${node.nodeId}__u${opt.digit.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      layout.push({
        nodeId: phId,
        label: `${opt.label || value} (unexplored)`,
        depth: node.depth + 1,
        isTerminal: false,
        dashed: true,
      });
      drawEdges.push({
        fromNodeId: node.nodeId,
        toNodeId: phId,
        value: `${action}:${value}`,
        dashed: true,
      });
    }
  }

  const byDepth = new Map<number, Lay[]>();
  for (const n of layout) {
    const list = byDepth.get(n.depth) ?? [];
    list.push(n);
    byDepth.set(n.depth, list);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  const colW = 120;
  const rowH = 56;
  const boxW = 100;
  const boxH = 36;
  const maxCols = Math.max(
    ...depths.map((d) => (byDepth.get(d) ?? []).length),
    1,
  );
  const width = Math.min(
    doc.page.width - doc.page.margins.left - doc.page.margins.right,
    40 + maxCols * colW,
  );
  const height = 40 + depths.length * rowH;
  ensureSpace(doc, height + 20);
  const originX = doc.x;
  const originY = doc.y;
  const pos = new Map<string, { x: number; y: number }>();
  for (const d of depths) {
    const row = byDepth.get(d) ?? [];
    row.forEach((n, i) => {
      pos.set(n.nodeId, {
        x: originX + 10 + i * colW,
        y: originY + 10 + d * rowH,
      });
    });
  }
  doc.save();
  for (const e of drawEdges) {
    const a = pos.get(e.fromNodeId);
    const b = pos.get(e.toNodeId);
    if (!a || !b) continue;
    if (e.dashed) doc.dash(4, { space: 3 });
    else doc.undash();
    doc
      .strokeColor(e.dashed ? "#94a3b8" : "#64748b")
      .lineWidth(1)
      .moveTo(a.x + boxW / 2, a.y + boxH)
      .lineTo(b.x + boxW / 2, b.y)
      .stroke();
    doc.undash();
    doc
      .fontSize(7)
      .fillColor("#475569")
      .text(e.value, (a.x + b.x) / 2 + boxW / 4, (a.y + b.y) / 2 + boxH / 2, {
        width: 40,
        align: "center",
      });
  }
  for (const n of layout) {
    const p = pos.get(n.nodeId);
    if (!p) continue;
    if (n.dashed) doc.dash(3, { space: 2 });
    else doc.undash();
    doc
      .roundedRect(p.x, p.y, boxW, boxH, 4)
      .fillAndStroke(
        n.dashed ? "#f8fafc" : n.isTerminal ? "#fecaca" : "#e2e8f0",
        n.dashed ? "#94a3b8" : "#0f172a",
      );
    doc.undash();
    doc
      .fillColor("#0f172a")
      .fontSize(7)
      .text(trunc(n.label, 42), p.x + 4, p.y + 8, {
        width: boxW - 8,
        height: boxH - 12,
        align: "center",
      });
  }
  doc.restore();
  doc.y = originY + height + 8;
  doc.x = originX;
}
