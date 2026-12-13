import { z } from "zod";

/** JSON Schema for Converse structured output (schema field must be stringified). */
export const PLANNER_DECISION_JSON_SCHEMA = {
  type: "object",
  properties: {
    classification: {
      type: "string",
      enum: ["dtmf", "speech", "mixed", "unknown", "terminal"],
    },
    promptKind: {
      type: "string",
      enum: [
        "preamble",
        "open_intent",
        "spoken_menu",
        "confirmation",
        "collect_id",
        "collect_name",
        "yes_no",
        "dtmf_menu",
        "hold_transfer",
        "retry_after_miss",
        "unknown",
        "terminal",
      ],
      description: "What the current IVR prompt is asking for",
    },
    nextDigits: {
      type: ["string", "null"],
      description: "Next DTMF digit(s), or null if speaking/waiting/hangup",
    },
    nextSay: {
      type: ["string", "null"],
      description:
        "Short phrase to speak into the IVR, or null if using DTMF/hangup/wait",
    },
    hangup: { type: "boolean" },
    rationale: { type: "string" },
    terminal: { type: "boolean" },
  },
  required: [
    "classification",
    "promptKind",
    "nextDigits",
    "nextSay",
    "hangup",
    "rationale",
    "terminal",
  ],
  additionalProperties: false,
} as const;

export const JUDGE_VERDICT_JSON_SCHEMA = {
  type: "object",
  properties: {
    radicallyDifferent: {
      type: "boolean",
      description:
        "True only when menu meaning is radically different, not a paraphrase",
    },
    rationale: { type: "string" },
  },
  required: ["radicallyDifferent", "rationale"],
  additionalProperties: false,
} as const;

export const BRANCH_PROPOSALS_JSON_SCHEMA = {
  type: "object",
  properties: {
    branches: {
      type: "array",
      items: {
        type: "object",
        properties: {
          fromNodeId: { type: "string" },
          action: { type: "string", enum: ["DTMF", "SPEECH"] },
          value: { type: "string" },
          rationale: { type: "string" },
        },
        required: ["fromNodeId", "action", "value", "rationale"],
        additionalProperties: false,
      },
    },
  },
  required: ["branches"],
  additionalProperties: false,
} as const;

export const plannerDecisionZod = z.object({
  classification: z.enum(["dtmf", "speech", "mixed", "unknown", "terminal"]),
  promptKind: z
    .enum([
      "preamble",
      "open_intent",
      "spoken_menu",
      "confirmation",
      "collect_id",
      "collect_name",
      "yes_no",
      "dtmf_menu",
      "hold_transfer",
      "retry_after_miss",
      "unknown",
      "terminal",
    ])
    .optional()
    .default("unknown"),
  nextDigits: z.string().nullable(),
  nextSay: z.string().nullable().optional().default(null),
  hangup: z.boolean(),
  rationale: z.string(),
  terminal: z.boolean(),
});

export const judgeVerdictZod = z.object({
  radicallyDifferent: z.boolean(),
  rationale: z.string(),
});

export const branchProposalsZod = z.object({
  branches: z.array(
    z.object({
      fromNodeId: z.string(),
      action: z.enum(["DTMF", "SPEECH"]),
      value: z.string(),
      rationale: z.string(),
    }),
  ),
});
