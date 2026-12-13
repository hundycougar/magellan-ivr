import type {
  BedrockConfig,
  PlannerAI,
  PlannerContext,
  PlannerDecision,
  PromptType,
  SpeechPromptKind,
} from "@magellan/core";
import type { MagellanBedrockClient } from "./client.js";
import {
  buildJsonSchemaOutputConfig,
  extractConverseText,
} from "./client.js";
import { withRetryTimeout } from "./retry.js";
import {
  BRANCH_PROPOSALS_JSON_SCHEMA,
  PLANNER_DECISION_JSON_SCHEMA,
  branchProposalsZod,
  plannerDecisionZod,
} from "./schemas.js";

/**
 * Bedrock planner via Converse + JSON-schema structured output.
 * Uses Ergo inference profile by default. Do NOT send temperature (unsupported).
 */
export class BedrockPlannerAI implements PlannerAI {
  constructor(
    private readonly client: MagellanBedrockClient,
    private readonly config: Pick<
      BedrockConfig,
      "plannerModelId" | "maxTokens" | "timeoutMs" | "maxRetries"
    >,
  ) {}

  async decide(context: PlannerContext): Promise<PlannerDecision> {
    const listed = context.listedSpeechOptions ?? [];
    const tried = context.triedSayPhrases ?? [];
    const userPrompt = [
      "You are Magellan, an IVR explorer that can press DTMF digits OR speak short phrases.",
      "Classify what the current prompt is asking (promptKind), then choose one action.",
      "",
      "Speech rules (critical):",
      "- Use the business/line context and full transcript — never invent unrelated domains",
      "  (e.g. do NOT say \"billing\" on an airline line).",
      "- If listedSpeechOptions is non-empty, set nextSay to ONE of those strings VERBATIM",
      "  (prefer one not in triedSayPhrases).",
      "- For open_intent (\"in a few words\", \"why are you calling\"): pick a short plausible",
      "  intent for this company/domain. domainHints may include suggest:phrase soft suggestions",
      "  (not mandatory verbatim). Prefer those not yet in triedSayPhrases. Never say \"billing\"",
      "  unless this is clearly a billing/finance line.",
      "- If didntCatchThat is true: rephrase lastSayPhrase OR pick a different listed/suggested",
      "  option — do not repeat the exact same failed phrase.",
      "- For yes_no: nextSay \"yes\" or \"no\", or nextDigits if press 1/2 is offered.",
      "- For preamble / hold_transfer with no ask yet: nextSay=null, nextDigits=null, hangup=false",
      "  so the runner can keep listening.",
      "- nextSay should be short (1–6 words), natural speech, no quotes.",
      "",
      "DTMF rules:",
      "- Only decide digits from a complete menu. Prefer English on language menus.",
      "- Prefer unexplored allowedDigits. Incomplete mid-menu → nextDigits=null (wait/repeat).",
      "- hangup+terminal for goodbye or max depth.",
      "",
      `runId: ${context.runId}`,
      `destinationE164: ${context.destinationE164 ?? "(unknown)"}`,
      `companyName: ${context.companyName ?? "(infer from transcript if possible)"}`,
      `domainHints: ${(context.domainHints ?? []).join(", ") || "(none)"}`,
      `mode: ${context.mode}`,
      `phase: ${context.phase}`,
      `depth: ${context.depth} / maxDepth: ${context.maxDepth}`,
      `visitedNodeIds: ${context.visitedNodeIds.join(", ") || "(none)"}`,
      `allowedDigits: ${context.allowedDigits.join(" ") || "(none)"}`,
      `listedSpeechOptions: ${listed.length ? JSON.stringify(listed) : "(none)"}`,
      `triedSayPhrases: ${tried.length ? JSON.stringify(tried) : "(none)"}`,
      `lastSayPhrase: ${context.lastSayPhrase ?? "(none)"}`,
      `didntCatchThat: ${context.didntCatchThat ? "true" : "false"}`,
      `preferredLanguage: en`,
      `promptText: ${context.promptText}`,
      `recentTranscript: ${context.recentTranscript.slice(-12).join(" | ")}`,
    ].join("\n");

    const raw = await this.converseJson(
      userPrompt,
      "planner_decision",
      PLANNER_DECISION_JSON_SCHEMA,
      "Magellan adaptive/replay planner decision",
    );
    const parsed = plannerDecisionZod.parse(JSON.parse(raw));
    let nextSay = normalizeSay(parsed.nextSay);
    // Enforce verbatim listed options when the model drifts.
    if (nextSay && listed.length > 0) {
      const hit = listed.find(
        (o) => o.toLowerCase() === nextSay!.toLowerCase(),
      );
      if (hit) nextSay = hit;
      else {
        const untried = listed.find(
          (o) => !tried.some((t) => t.toLowerCase() === o.toLowerCase()),
        );
        nextSay = untried ?? listed[0]!;
      }
    }
    // Never repeat a failed phrase on "didn't catch that" if alternatives exist.
    if (
      context.didntCatchThat &&
      nextSay &&
      context.lastSayPhrase &&
      nextSay.toLowerCase() === context.lastSayPhrase.toLowerCase()
    ) {
      const alt =
        listed.find(
          (o) => o.toLowerCase() !== context.lastSayPhrase!.toLowerCase(),
        ) ??
        (context.domainHints?.includes("airline")
          ? ["reservations", "flight status", "speak to an agent"].find(
              (p) => p.toLowerCase() !== context.lastSayPhrase!.toLowerCase(),
            )
          : undefined);
      if (alt) nextSay = alt;
    }

    return {
      classification: parsed.classification as PromptType,
      promptKind: parsed.promptKind as SpeechPromptKind,
      nextDigits: parsed.nextDigits,
      nextSay,
      hangup: parsed.hangup,
      rationale: parsed.rationale,
      terminal: parsed.terminal,
    };
  }

  async proposeUnexploredBranches(input: {
    runId: string;
    nodes: Array<{
      nodeId: string;
      label: string;
      promptType: PromptType;
      isTerminal: boolean;
    }>;
    edges: Array<{
      fromNodeId: string;
      action: string;
      value: string;
      toNodeId: string;
    }>;
  }) {
    const userPrompt = [
      "Propose unexplored DTMF (or speech) branches for Magellan plan-next-steps.",
      "Only suggest actions mentioned by prompts that have no matching edge yet.",
      "",
      `runId: ${input.runId}`,
      `nodes: ${JSON.stringify(input.nodes)}`,
      `edges: ${JSON.stringify(input.edges)}`,
    ].join("\n");

    const raw = await this.converseJson(
      userPrompt,
      "branch_proposals",
      BRANCH_PROPOSALS_JSON_SCHEMA,
      "Unexplored IVR branch proposals",
    );
    return branchProposalsZod.parse(JSON.parse(raw)).branches;
  }

  private async converseJson(
    userText: string,
    schemaName: string,
    schema: object,
    description: string,
  ): Promise<string> {
    return withRetryTimeout(
      async () => {
        const out = await this.client.converse({
          modelId: this.config.plannerModelId,
          messages: [
            {
              role: "user",
              content: [{ text: userText }],
            },
          ],
          // Ergo rejects temperature; only maxTokens.
          inferenceConfig: {
            maxTokens: this.config.maxTokens,
          },
          outputConfig: buildJsonSchemaOutputConfig(
            schemaName,
            schema,
            description,
          ),
        });
        return extractConverseText(out);
      },
      {
        maxRetries: this.config.maxRetries,
        timeoutMs: this.config.timeoutMs,
      },
    );
  }
}

function normalizeSay(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const cleaned = raw.replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 80);
}
