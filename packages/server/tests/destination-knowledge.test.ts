import { describe, expect, it } from "vitest";
import { FileRunStore } from "../src/store/file-run-store.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  backfillDestinationKnowledge,
  mergeRunIntoDestinationKnowledge,
} from "../src/knowledge/destination-knowledge.js";

describe("destination knowledge merge", () => {
  it("merges prompts with variants and writes a learning log", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "magellan-know-"));
    const store = new FileRunStore(dir);
    const run = await store.createRun({
      runId: "11111111-1111-4111-8111-111111111111",
      destinationId: "plus15551212",
      destinationE164: "+15551212",
      mode: "recon",
      phase: "recon",
    });
    await store.updateRun(run.runId, {
      status: "completed",
      startedAt: "2026-12-12T10:00:00.000Z",
      endedAt: "2026-12-12T10:01:00.000Z",
    });
    await store.upsertPrompt({
      promptId: "p1",
      runId: run.runId,
      nodeId: null,
      text: "Thank you for calling. Press one for sales.",
      normalizedText: "thank you for calling press one for sales",
      startMs: 0,
      endMs: 4000,
      promptType: "dtmf",
      embeddingRef: null,
    });
    await store.upsertNode({
      nodeId: "n1",
      runId: run.runId,
      promptId: "p1",
      label: "Thank you for calling. Press one for sales.",
      promptType: "dtmf",
      depth: 0,
      isTerminal: false,
      options: [
        {
          digit: "1",
          label: "sales",
          status: "untried",
          childNodeId: null,
          type: "dtmf",
        },
      ],
    });

    const k1 = await mergeRunIntoDestinationKnowledge(store, run.runId);
    expect(k1?.runCount).toBe(1);
    expect(k1?.prompts.length).toBeGreaterThan(0);
    expect(k1?.learningLog[0]?.runOrdinal).toBe(1);

    const run2 = await store.createRun({
      runId: "22222222-2222-4222-8222-222222222222",
      destinationId: "plus15551212",
      destinationE164: "+15551212",
      mode: "adaptive",
      phase: "dtmf",
    });
    await store.saveStepList(
      {
        stepListId: "sl1",
        runId: run2.runId,
        label: "adaptive",
        createdAt: "2026-12-12T11:00:00.000Z",
      },
      [
        {
          stepId: "s1",
          stepListId: "sl1",
          index: 0,
          action: "send_digits",
          value: "1",
          expectedPromptHint: null,
          observedPromptId: null,
          status: "matched",
          startedAt: null,
          endedAt: null,
          rationale: "try sales",
        },
      ],
    );
    await store.updateRun(run2.runId, {
      status: "completed",
      startedAt: "2026-12-12T11:00:00.000Z",
      endedAt: "2026-12-12T11:02:00.000Z",
      stepListId: "sl1",
    });
    await store.upsertPrompt({
      promptId: "p2",
      runId: run2.runId,
      nodeId: null,
      text: "Thank you for calling Acme. Press one for sales or two for support.",
      normalizedText:
        "thank you for calling acme press one for sales or two for support",
      startMs: 0,
      endMs: 5000,
      promptType: "dtmf",
      embeddingRef: null,
    });

    const k2 = await mergeRunIntoDestinationKnowledge(store, run2.runId);
    expect(k2?.runCount).toBe(2);
    expect(k2?.learningLog.length).toBe(2);
    expect(k2?.intents.some((i) => i.value === "1")).toBe(true);
    const cluster = k2?.prompts.find((p) =>
      /thank you for calling/i.test(p.canonicalText),
    );
    expect(cluster?.variants.length).toBeGreaterThanOrEqual(1);
    expect(cluster?.changed || (cluster?.variants.length ?? 0) > 1).toBe(true);

    const rebuilt = await backfillDestinationKnowledge(store, "plus15551212");
    expect(rebuilt?.runCount).toBe(2);
  });
});
