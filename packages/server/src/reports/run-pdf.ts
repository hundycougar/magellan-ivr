import PDFDocument from "pdfkit";
import type { RunStore } from "@magellan/core";
import { graphToMermaid } from "../graph/mermaid.js";
import {
  computeCoverage,
  computeFrontier,
  formatMenuTreeOutline,
} from "../plans/menu-tree.js";
import { durationMs, formatDuration } from "./run-history.js";
import { drawCallFlowGraph } from "./draw-call-flow-graph.js";

const VERSION = "magellan-report/0.1";

function trunc(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

function ensureSpace(doc: PDFKit.PDFDocument, need: number): void {
  if (doc.y + need > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}

function h1(doc: PDFKit.PDFDocument, text: string): void {
  ensureSpace(doc, 36);
  doc.fontSize(18).fillColor("#102a43").text(text, { underline: false });
  doc.moveDown(0.4);
}

function h2(doc: PDFKit.PDFDocument, text: string): void {
  ensureSpace(doc, 28);
  doc.moveDown(0.3);
  doc.fontSize(13).fillColor("#044e54").text(text);
  doc.moveDown(0.25);
  doc.fillColor("#102a43");
}

function body(doc: PDFKit.PDFDocument, text: string): void {
  doc.fontSize(10).fillColor("#102a43").text(text, { lineGap: 2 });
}

function mono(doc: PDFKit.PDFDocument, text: string): void {
  doc.font("Courier").fontSize(8).fillColor("#334155").text(text, {
    lineGap: 1,
  });
  doc.font("Helvetica");
}

function kv(doc: PDFKit.PDFDocument, key: string, value: string): void {
  ensureSpace(doc, 14);
  doc
    .fontSize(10)
    .fillColor("#486581")
    .text(`${key}: `, { continued: true })
    .fillColor("#102a43")
    .text(value);
}

export async function buildRunPdfReport(
  store: RunStore,
  runId: string,
): Promise<Buffer> {
  const run = await store.getRun(runId);
  if (!run) throw new Error(`Run not found: ${runId}`);
  const [graph, steps, prompts, diff] = await Promise.all([
    store.getGraph(runId),
    store.getStepsForRun(runId),
    store.listPromptsForRun(runId),
    store.getDiff(runId),
  ]);
  const coverage = computeCoverage(graph.nodes);
  const outline = formatMenuTreeOutline(graph.nodes, graph.edges);
  const frontier = computeFrontier(graph.nodes, graph.edges);
  const mermaid = graphToMermaid(graph.nodes, graph.edges);
  const destTree = store.getDestinationMenuTree
    ? await store.getDestinationMenuTree(run.destinationId)
    : null;
  const classification =
    run.ivrClassification ?? destTree?.ivrClassification ?? null;
  const testingPlan = destTree?.testingPlan ?? null;
  const generatedAt = new Date().toISOString();
  const dur = formatDuration(durationMs(run.startedAt, run.endedAt));

  const chunks: Buffer[] = [];
  const doc = new PDFDocument({
    margin: 48,
    size: "LETTER",
    info: {
      Title: `Magellan run ${runId.slice(0, 8)}`,
      Author: "Magellan",
      Subject: `IVR map report for ${run.destinationE164}`,
      CreationDate: new Date(),
    },
  });
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // --- Cover / summary ---
  h1(doc, "Magellan IVR run report");
  body(doc, `Generated ${generatedAt} · ${VERSION}`);
  doc.moveDown(0.5);
  kv(doc, "Run", run.runId);
  kv(doc, "Destination", `${run.destinationE164} (${run.destinationId})`);
  kv(doc, "Mode / phase", `${run.mode} / ${run.phase}`);
  kv(doc, "Status", run.status);
  kv(doc, "Started", run.startedAt ?? "—");
  kv(doc, "Ended", run.endedAt ?? "—");
  kv(doc, "Duration", dur);
  kv(doc, "Max depth / runtime", `${run.maxDepth} / ${run.maxRuntimeMs}ms`);
  kv(doc, "Baseline", run.baselineRunId ?? "none");
  kv(
    doc,
    "Coverage",
    `${coverage.exploredOptions}/${coverage.totalOptions} options explored`,
  );
  kv(doc, "Nodes / steps / prompts", `${graph.nodes.length} / ${steps.length} / ${prompts.length}`);
  if (run.error) kv(doc, "Error / notes", run.error);
  if (run.tags.length) kv(doc, "Tags", run.tags.join(", "));

  h2(doc, "Contents");
  body(
    doc,
    "1. Summary (this page)\n2. IVR classification & testing plan\n3. Digits pressed (steps)\n4. Prompts heard\n5. Call flow graph\n6. Menu tree outline & options\n7. Frontier (untried)\n8. Diff vs baseline\n9. Mermaid source",
  );

  h2(doc, "IVR classification");
  if (!classification) {
    body(doc, "No recon classification yet (run mode=recon to classify).");
  } else {
    kv(doc, "Interaction model", classification.interactionModel);
    kv(doc, "Business type", classification.businessType);
    kv(doc, "Company", classification.companyName ?? "—");
    kv(doc, "Languages", classification.languages.join(", ") || "—");
    kv(
      doc,
      "Behaviors",
      [
        classification.behaviors.hasRepeatCue ? "repeat cue" : null,
        classification.behaviors.hasTimeoutCue ? "timeout cue" : null,
        classification.behaviors.hasAgentEscape ? "agent escape" : null,
      ]
        .filter(Boolean)
        .join(", ") || "—",
    );
    if (classification.behaviors.notes) {
      body(doc, classification.behaviors.notes);
    }
    body(doc, classification.rationale);
  }

  h2(doc, "Testing plan");
  if (!testingPlan?.items.length) {
    body(doc, "No testing plan stored for this destination yet.");
  } else {
    kv(doc, "Plan id", testingPlan.planId);
    kv(doc, "Based on run", testingPlan.basedOnRunId);
    kv(doc, "Updated", testingPlan.updatedAt);
    for (const [i, item] of testingPlan.items.entries()) {
      ensureSpace(doc, 28);
      body(
        doc,
        `${i + 1}. [${item.status}] p${item.priority} ${item.action}:${item.value} — ${trunc(item.rationale, 140)}`,
      );
      if (item.notes) body(doc, `   note: ${trunc(item.notes, 120)}`);
    }
  }

  // --- Steps ---
  h2(doc, "Digits pressed (steps)");
  if (steps.length === 0) body(doc, "(no steps)");
  for (const s of steps) {
    ensureSpace(doc, 18);
    const line = `[${s.index}] ${s.action}${s.value ? `:${s.value}` : ""} · ${s.status}${s.rationale ? ` — ${trunc(s.rationale, 120)}` : ""}`;
    body(doc, line);
  }

  // --- Prompts ---
  h2(doc, "Prompts heard");
  if (prompts.length === 0) body(doc, "(no prompts)");
  for (const [i, p] of prompts.entries()) {
    ensureSpace(doc, 40);
    doc
      .fontSize(10)
      .fillColor("#044e54")
      .text(`Prompt ${i + 1} · ${p.startMs}–${p.endMs}ms · ${p.promptType}`);
    body(doc, p.text || "(empty)");
    doc.moveDown(0.3);
  }

  // --- Graph ---
  h2(doc, "Call flow graph");
  drawCallFlowGraph(doc, graph.nodes, graph.edges);

  // --- Outline + options ---
  h2(doc, "Menu tree outline");
  mono(doc, outline || "(empty outline)");

  h2(doc, "Options per menu");
  for (const n of [...graph.nodes].sort((a, b) => a.depth - b.depth)) {
    const opts = n.options ?? [];
    if (opts.length === 0 && !n.repeatDigit && !n.timeoutCue) continue;
    ensureSpace(doc, 36);
    doc.fontSize(10).fillColor("#044e54").text(`Depth ${n.depth}: ${trunc(n.label, 90)}`);
    if (n.repeatDigit) body(doc, `Repeat digit: ${n.repeatDigit}`);
    if (n.timeoutCue) body(doc, "Timeout cue: yes");
    for (const o of opts) {
      const kind = o.type === "speech" ? `say "${o.phrase ?? o.label}"` : o.digit;
      body(
        doc,
        `  [${o.type ?? "dtmf"}] ${kind} · ${o.label} · ${o.status}${o.childNodeId ? ` → ${o.childNodeId.slice(0, 8)}` : ""}`,
      );
    }
    doc.moveDown(0.2);
  }

  h2(doc, "Frontier (untried paths)");
  if (frontier.length === 0) body(doc, "No untried options remaining.");
  for (const f of frontier) {
    body(doc, `${f.pathDigits.join(" → ")} · ${f.optionLabel}`);
  }

  // --- Diff ---
  h2(doc, "Diff vs baseline");
  if (!diff) {
    body(doc, "No baseline diff for this run.");
  } else {
    kv(doc, "Baseline run", diff.baselineRunId);
    if (diff.structural.length === 0 && diff.semantic.length === 0) {
      body(doc, "No structural or radical semantic changes.");
    }
    for (const f of diff.structural) {
      body(doc, `[${f.kind}] ${f.summary}`);
    }
    for (const f of diff.semantic) {
      body(
        doc,
        `[semantic] ${f.radicallyDifferent ? "RADICAL " : ""}${f.judgeRationale}`,
      );
    }
  }

  // --- Mermaid ---
  h2(doc, "Mermaid source");
  mono(doc, mermaid.slice(0, 6000) + (mermaid.length > 6000 ? "\n…(truncated)" : ""));

  doc.end();
  return done;
}
