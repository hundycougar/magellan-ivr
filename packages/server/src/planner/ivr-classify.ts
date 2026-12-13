import type {
  BedrockConfig,
  GraphEdge,
  GraphNode,
  IvrClassification,
  PromptRecord,
  TestingPlan,
  TestingPlanItem,
  TestingPlanItemKind,
} from "@magellan/core";
import { newId, nowIso } from "@magellan/core";
import type { MagellanBedrockClient } from "../adapters/bedrock/client.js";
import {
  buildJsonSchemaOutputConfig,
  extractConverseText,
} from "../adapters/bedrock/client.js";
import { withRetryTimeout } from "../adapters/bedrock/retry.js";
import { inferLineContext } from "./line-context.js";
import { analyzeIvrMenuPrompt } from "./menu-prompt.js";
import { computeFrontier } from "../plans/menu-tree.js";

/** Soft target for open-intent / speech plan size. */
export const MIN_PLAN_SPEECH_INTENTS = 8;
export const MAX_PLAN_SPEECH_INTENTS = 12;

const PLAN_ITEM_KIND_ENUM = [
  "listed",
  "core",
  "edge_agent",
  "edge_hours",
  "edge_cancel",
  "edge_lost",
  "edge_complaint",
  "edge_unsupported",
  "edge_gibberish",
  "edge_silence",
  "follow_up",
  "other",
] as const;

const CLASSIFY_SCHEMA = {
  type: "object",
  properties: {
    interactionModel: {
      type: "string",
      enum: ["dtmf", "speech", "open_intent", "hybrid", "unknown"],
    },
    businessType: { type: "string" },
    companyName: { type: ["string", "null"] },
    languages: { type: "array", items: { type: "string" } },
    hasRepeatCue: { type: "boolean" },
    hasTimeoutCue: { type: "boolean" },
    hasAgentEscape: { type: "boolean" },
    behaviorNotes: { type: "string" },
    rationale: { type: "string" },
    planItems: {
      type: "array",
      minItems: 8,
      maxItems: 14,
      items: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["DTMF", "SPEECH"] },
          value: { type: "string" },
          rationale: { type: "string" },
          priority: { type: "number" },
          kind: { type: "string", enum: [...PLAN_ITEM_KIND_ENUM] },
        },
        required: ["action", "value", "rationale", "priority", "kind"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "interactionModel",
    "businessType",
    "companyName",
    "languages",
    "hasRepeatCue",
    "hasTimeoutCue",
    "hasAgentEscape",
    "behaviorNotes",
    "rationale",
    "planItems",
  ],
  additionalProperties: false,
} as const;

type ProposedPlanItem = {
  action: "DTMF" | "SPEECH";
  value: string;
  rationale: string;
  priority: number;
  kind?: TestingPlanItemKind | null;
};

export interface ClassifyAndPlanInput {
  destinationE164: string;
  destinationId: string;
  basedOnRunId: string;
  prompts: PromptRecord[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  client?: MagellanBedrockClient | null;
  config?: Pick<
    BedrockConfig,
    "plannerModelId" | "maxTokens" | "timeoutMs" | "maxRetries"
  > | null;
}

/**
 * Classify IVR from recon transcripts and build an ordered testing plan.
 * Uses Bedrock when available; otherwise heuristic fallback.
 */
export async function classifyIvrAndBuildPlan(
  input: ClassifyAndPlanInput,
): Promise<{ classification: IvrClassification; testingPlan: TestingPlan }> {
  const texts = input.prompts.map((p) => p.text).filter(Boolean);
  const line = inferLineContext(input.destinationE164, texts);
  const joined = texts.join("\n---\n");

  if (input.client && input.config) {
    try {
      const raw = await withRetryTimeout(
        async () => {
          const out = await input.client!.converse({
            modelId: input.config!.plannerModelId,
            messages: [
              {
                role: "user",
                content: [
                  {
                    text: [
                      "You classified a recon Magellan call: dial, listen only, hang up.",
                      "From the prompts below, classify the IVR and propose an ordered testing plan.",
                      "",
                      "planItems rules (critical):",
                      `- Propose ${MIN_PLAN_SPEECH_INTENTS}–${MAX_PLAN_SPEECH_INTENTS} SPEECH intents for open_intent/speech/hybrid bots (DTMF digits only when the menu is digit-driven).`,
                      "- Rank by priority (lower number = try sooner). Diversify kinds — do NOT only echo listed examples.",
                      "- Include every listed spoken option from the prompt as kind=listed (verbatim phrasing).",
                      "- Add core customer tasks for this businessType (kind=core), phrased naturally as a caller would say them.",
                      "- Always include edge probes when speech/open_intent:",
                      "  kind=edge_agent (agent/operator/representative),",
                      "  kind=edge_hours (hours / open today),",
                      "  kind=edge_cancel (cancel / refund),",
                      "  kind=edge_lost (lost item / baggage / missing),",
                      "  kind=edge_complaint (complaint / supervisor),",
                      "  kind=edge_unsupported (out-of-domain request),",
                      "  kind=edge_gibberish (nonsense words),",
                      "  kind=edge_silence (value must be exactly \"(silence)\" — Magellan waits without speaking).",
                      "- Each item needs a short rationale (why this probe matters).",
                      "- Never invent DTMF digits that were not heard. Never use irrelevant domains (airline → no \"billing\").",
                      "- If business type is unclear, still invent plausible generic caller intents + the edge set above.",
                      "",
                      `destinationE164: ${input.destinationE164}`,
                      `hintCompany: ${line.companyName ?? "(none)"}`,
                      `hintDomain: ${line.domainHints.join(", ") || "(none)"}`,
                      `hintSuggestedIntents: ${line.suggestedIntents.join(" | ") || "(none)"}`,
                      `prompts:\n${joined}`,
                    ].join("\n"),
                  },
                ],
              },
            ],
            inferenceConfig: { maxTokens: input.config!.maxTokens },
            outputConfig: buildJsonSchemaOutputConfig(
              "ivr_classification",
              CLASSIFY_SCHEMA,
              "IVR classification and testing plan",
            ),
          });
          return extractConverseText(out);
        },
        {
          maxRetries: input.config.maxRetries,
          timeoutMs: input.config.timeoutMs,
        },
      );
      const parsed = JSON.parse(raw) as {
        interactionModel: IvrClassification["interactionModel"];
        businessType: string;
        companyName: string | null;
        languages: string[];
        hasRepeatCue: boolean;
        hasTimeoutCue: boolean;
        hasAgentEscape: boolean;
        behaviorNotes: string;
        rationale: string;
        planItems: ProposedPlanItem[];
      };
      const classification: IvrClassification = {
        interactionModel: parsed.interactionModel,
        businessType: parsed.businessType,
        companyName: parsed.companyName || line.companyName,
        languages: parsed.languages?.length ? parsed.languages : ["en"],
        behaviors: {
          hasRepeatCue: parsed.hasRepeatCue,
          hasTimeoutCue: parsed.hasTimeoutCue,
          hasAgentEscape: parsed.hasAgentEscape,
          notes: parsed.behaviorNotes || "",
        },
        rationale: parsed.rationale,
        classifiedAt: nowIso(),
      };
      const items = mergePlanItems(
        parsed.planItems ?? [],
        input.nodes,
        input.edges,
        line.suggestedIntents,
        classification,
        texts,
      );
      return {
        classification,
        testingPlan: {
          planId: newId(),
          destinationId: input.destinationId,
          basedOnRunId: input.basedOnRunId,
          classification,
          items,
          updatedAt: nowIso(),
        },
      };
    } catch (err) {
      console.warn("[ivr-classify] Bedrock classify failed; using heuristic", err);
    }
  }

  return heuristicClassifyAndPlan(input, line);
}

function heuristicClassifyAndPlan(
  input: ClassifyAndPlanInput,
  line: ReturnType<typeof inferLineContext>,
): { classification: IvrClassification; testingPlan: TestingPlan } {
  const texts = input.prompts.map((p) => p.text);
  const joined = texts.join(" ");
  const analyses = texts.map((t) => analyzeIvrMenuPrompt(t));
  const anySpeech = analyses.some((a) => a.speechPrompt || a.speechOptions.length > 0);
  const anyDtmf = analyses.some((a) => a.options.length > 0);
  const interactionModel =
    anySpeech && anyDtmf
      ? "hybrid"
      : anySpeech
        ? analyses.some((a) => a.speechOptions.length > 0)
          ? "speech"
          : "open_intent"
        : anyDtmf
          ? "dtmf"
          : "unknown";
  const classification: IvrClassification = {
    interactionModel,
    businessType: line.domainHints.includes("airline")
      ? "airline"
      : line.domainHints[0] ?? "unknown",
    companyName: line.companyName,
    languages: /\bespanol|español|spanish\b/i.test(joined)
      ? ["en", "es"]
      : ["en"],
    behaviors: {
      hasRepeatCue: analyses.some((a) => Boolean(a.repeatDigit)),
      hasTimeoutCue: analyses.some((a) => a.timeoutCue),
      hasAgentEscape: /\bagent\b|\brepresentative\b|\boperator\b/i.test(joined),
      notes: "Heuristic classification (Bedrock unavailable).",
    },
    rationale: `Heard ${input.prompts.length} recon prompts; model=${interactionModel}.`,
    classifiedAt: nowIso(),
  };
  const llmItems: ProposedPlanItem[] = [];
  for (const a of analyses) {
    for (const o of a.speechOptions) {
      llmItems.push({
        action: "SPEECH",
        value: o.phrase,
        rationale: `Listed speech option from recon: "${o.phrase}".`,
        priority: 10,
        kind: "listed",
      });
    }
    for (const o of a.options) {
      llmItems.push({
        action: "DTMF",
        value: o.digit,
        rationale: `DTMF option ${o.digit} (${o.label}).`,
        priority: 20,
        kind: "listed",
      });
    }
  }
  if (
    interactionModel === "open_intent" ||
    interactionModel === "speech" ||
    interactionModel === "hybrid" ||
    interactionModel === "unknown"
  ) {
    for (const [i, p] of line.suggestedIntents.entries()) {
      llmItems.push({
        action: "SPEECH",
        value: p,
        rationale: `Domain open-intent explore: "${p}".`,
        priority: 15 + i,
        kind: inferKindFromPhrase(p),
      });
    }
  }
  const items = mergePlanItems(
    llmItems,
    input.nodes,
    input.edges,
    line.suggestedIntents,
    classification,
    texts,
  );
  return {
    classification,
    testingPlan: {
      planId: newId(),
      destinationId: input.destinationId,
      basedOnRunId: input.basedOnRunId,
      classification,
      items,
      updatedAt: nowIso(),
    },
  };
}

/** Exported for unit tests / post-crawl growth. */
export function inferKindFromPhrase(phrase: string): TestingPlanItemKind {
  const p = phrase.toLowerCase();
  if (p === "(silence)" || /\bsilence\b/.test(p)) return "edge_silence";
  if (/\basdf\b|\bqwerty\b|\bbanana\b|\bxyzzy\b|\bgibberish\b/.test(p)) {
    return "edge_gibberish";
  }
  if (/\bagent\b|\boperator\b|\brepresentative\b|\blive\s+person\b/.test(p)) {
    return "edge_agent";
  }
  if (/\bhours\b|\bopen\s+today\b|\bwhen\s+are\s+you\s+open\b/.test(p)) {
    return "edge_hours";
  }
  if (/\bcancel\b|\brefund\b/.test(p)) return "edge_cancel";
  if (/\blost\b|\bmissing\b|\bbaggage\b|\bluggage\b/.test(p)) return "edge_lost";
  if (/\bcomplaint\b|\bsupervisor\b|\bunhappy\b/.test(p)) return "edge_complaint";
  if (
    /\bunsupported\b|\bpizza\b|\bweather\b|\bstock\s+price\b|\bout\s+of\s+domain\b/.test(
      p,
    )
  ) {
    return "edge_unsupported";
  }
  return "core";
}

const EDGE_FILLERS: Array<{
  kind: TestingPlanItemKind;
  value: string;
  rationale: string;
}> = [
  {
    kind: "edge_agent",
    value: "speak to an agent",
    rationale: "Edge: probe live-agent / operator escape.",
  },
  {
    kind: "edge_hours",
    value: "what are your hours",
    rationale: "Edge: hours / open-today style question.",
  },
  {
    kind: "edge_cancel",
    value: "I need to cancel",
    rationale: "Edge: cancel / refund style request.",
  },
  {
    kind: "edge_lost",
    value: "I lost something",
    rationale: "Edge: lost-item style request.",
  },
  {
    kind: "edge_complaint",
    value: "I have a complaint",
    rationale: "Edge: complaint / escalation probe.",
  },
  {
    kind: "edge_unsupported",
    value: "what's the weather like",
    rationale: "Edge: unsupported / out-of-domain request.",
  },
  {
    kind: "edge_gibberish",
    value: "asdf blue elephant",
    rationale: "Edge: gibberish / no-match handling.",
  },
  {
    kind: "edge_silence",
    value: "(silence)",
    rationale: "Edge: remain silent to probe timeout / re-prompt.",
  },
];

function mergePlanItems(
  proposed: ProposedPlanItem[],
  nodes: GraphNode[],
  edges: GraphEdge[],
  suggestedIntents: string[],
  classification: IvrClassification,
  promptTexts: string[],
): TestingPlanItem[] {
  const frontier = computeFrontier(nodes, edges);
  const wantsSpeech =
    classification.interactionModel === "open_intent" ||
    classification.interactionModel === "speech" ||
    classification.interactionModel === "hybrid" ||
    classification.interactionModel === "unknown";

  const seen = new Set<string>();
  const items: TestingPlanItem[] = [];

  const push = (
    action: "DTMF" | "SPEECH",
    value: string,
    rationale: string,
    priority: number,
    kind: TestingPlanItemKind | null = null,
  ) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = `${action}:${trimmed.toLowerCase()}`;
    if (seen.has(key)) return;
    // Soft cap speech intents so the plan stays actionable.
    if (
      action === "SPEECH" &&
      items.filter((i) => i.action === "SPEECH").length >= MAX_PLAN_SPEECH_INTENTS
    ) {
      return;
    }
    seen.add(key);
    items.push({
      itemId: newId(),
      action,
      value: trimmed,
      rationale,
      status: "pending",
      priority,
      kind,
      pathSteps: [{ action, value: trimmed }],
      notes: null,
    });
  };

  // 1) Listed / frontier options from the heard menu (verbatim).
  for (const t of frontier) {
    const action =
      t.optionType === "speech" || t.digit.startsWith("say:")
        ? "SPEECH"
        : "DTMF";
    const value =
      action === "SPEECH"
        ? (t.phrase ?? t.digit.replace(/^say:/, ""))
        : t.digit;
    push(action, value, `Frontier untried: ${t.optionLabel}`, 5, "listed");
  }
  for (const text of promptTexts) {
    for (const o of analyzeIvrMenuPrompt(text).speechOptions) {
      push(
        "SPEECH",
        o.phrase,
        `Listed speech option from recon: "${o.phrase}".`,
        6,
        "listed",
      );
    }
  }

  // 2) LLM / heuristic proposals (ranked). Prefer these for open-intent diversity.
  for (const p of [...proposed].sort((a, b) => a.priority - b.priority)) {
    const kind =
      p.kind && PLAN_ITEM_KIND_ENUM.includes(p.kind as (typeof PLAN_ITEM_KIND_ENUM)[number])
        ? (p.kind as TestingPlanItemKind)
        : inferKindFromPhrase(p.value);
    push(p.action, p.value.trim(), p.rationale, p.priority, kind);
  }

  // 3) Domain suggested intents as fill.
  if (wantsSpeech) {
    for (const [i, s] of suggestedIntents.entries()) {
      push(
        "SPEECH",
        s,
        `Domain suggested intent "${s}".`,
        30 + i,
        inferKindFromPhrase(s),
      );
    }
  }

  // 4) Ensure edge diversity for speech/open bots.
  if (wantsSpeech) {
    const haveKinds = new Set(
      items.filter((i) => i.action === "SPEECH").map((i) => i.kind ?? "other"),
    );
    let edgePri = 40;
    for (const edge of EDGE_FILLERS) {
      if (haveKinds.has(edge.kind)) continue;
      push("SPEECH", edge.value, edge.rationale, edgePri++, edge.kind);
      haveKinds.add(edge.kind);
    }
  }

  // 5) If still thin, pad with remaining suggested / generic cores.
  if (wantsSpeech) {
    let speechCount = items.filter((i) => i.action === "SPEECH").length;
    let pad = 0;
    while (speechCount < MIN_PLAN_SPEECH_INTENTS && pad < EDGE_FILLERS.length) {
      const before = items.length;
      // Re-push edge fillers with slight phrase variants if somehow missing.
      const edge = EDGE_FILLERS[pad++]!;
      push(
        "SPEECH",
        edge.value,
        edge.rationale,
        50 + pad,
        edge.kind,
      );
      if (items.length > before) speechCount++;
      else break;
    }
  }

  return items.sort((a, b) => a.priority - b.priority);
}
