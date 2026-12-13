import PDFDocument from "pdfkit";
import type { RunStore } from "@magellan/core";
import {
  enrichKnowledgeForApi,
} from "../knowledge/destination-knowledge.js";
import { drawCallFlowGraph } from "./draw-call-flow-graph.js";

function ensureSpace(doc: PDFKit.PDFDocument, need: number): void {
  if (doc.y + need > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}

function h1(doc: PDFKit.PDFDocument, text: string): void {
  ensureSpace(doc, 36);
  doc.fontSize(18).fillColor("#102a43").text(text);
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

function kv(doc: PDFKit.PDFDocument, key: string, value: string): void {
  ensureSpace(doc, 14);
  doc
    .fontSize(10)
    .fillColor("#486581")
    .text(`${key}: `, { continued: true })
    .fillColor("#102a43")
    .text(value);
}

function trunc(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

/** PDF report for a dialed number’s merged knowledge. */
export async function buildNumberPdfReport(
  store: RunStore,
  destinationId: string,
): Promise<Buffer> {
  if (!store.getDestinationKnowledge) {
    throw new Error("Destination knowledge not supported");
  }
  let knowledge = await store.getDestinationKnowledge(destinationId);
  if (!knowledge) {
    throw new Error(`No knowledge for ${destinationId}`);
  }
  const enriched = await enrichKnowledgeForApi(store, knowledge);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(c as Buffer));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    h1(doc, `Magellan · ${enriched.destinationE164}`);
    body(
      doc,
      enriched.companyName
        ? `${enriched.companyName} · number knowledge`
        : "Number knowledge (merged across runs)",
    );
    doc.moveDown(0.4);
    kv(doc, "Runs", String(enriched.runCount));
    kv(doc, "Updated", enriched.updatedAt);
    kv(
      doc,
      "Classification",
      enriched.classification
        ? `${enriched.classification.interactionModel}` +
            (enriched.classification.businessType
              ? ` · ${enriched.classification.businessType}`
              : "")
        : "(none)",
    );
    kv(doc, "Exploration", enriched.exploration.summary);
    kv(
      doc,
      "Coverage",
      `${enriched.tree.coverage.exploredOptions}/${enriched.tree.coverage.totalOptions} options`,
    );

    h2(doc, "Call flow graph");
    drawCallFlowGraph(doc, enriched.tree.nodes, enriched.tree.edges);

    h2(doc, "Call flow outline");
    body(doc, enriched.outline || "(empty tree)");

    h2(doc, "Prompts library");
    for (const p of enriched.prompts.slice(0, 40)) {
      ensureSpace(doc, 36);
      body(
        doc,
        `• ${trunc(p.canonicalText, 160)}${p.changed ? " [changed]" : ""} (seen ${p.timesSeen}, confidence ${p.confidence.toFixed(2)})`,
      );
      if (p.variants.length > 1) {
        for (const v of p.variants.slice(0, 4)) {
          body(doc, `    variant ×${v.seenCount}: ${trunc(v.text, 120)}`);
        }
      }
    }

    h2(doc, "Intents tried");
    for (const i of enriched.intents.slice(0, 40)) {
      ensureSpace(doc, 20);
      body(
        doc,
        `• ${i.action}:${i.value} · tried ${i.timesTried} · last ${i.lastStatus}` +
          (i.kind ? ` · ${i.kind}` : ""),
      );
    }

    if (enriched.testingPlan?.items.length) {
      h2(doc, "Testing plan");
      for (const item of enriched.testingPlan.items) {
        ensureSpace(doc, 18);
        body(
          doc,
          `• [${item.status}] ${item.action}:${item.value} — ${trunc(item.rationale, 100)}`,
        );
      }
    }

    h2(doc, "Learning log");
    for (const e of [...enriched.learningLog].reverse().slice(0, 30)) {
      ensureSpace(doc, 40);
      body(doc, e.summary);
      for (const line of e.learned.slice(0, 5)) {
        body(doc, `  – ${trunc(line, 120)}`);
      }
      kv(doc, "Run", e.runId);
      doc.moveDown(0.2);
    }

    doc.end();
  });
}
