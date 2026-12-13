/**
 * Turn-taking gate: only speak when the IVR has finished a full prompt and
 * is asking for input — never over preambles, privacy, greetings, or mid-list.
 */

import type { BedrockConfig, SpeechPromptKind } from "@magellan/core";
import type { MagellanBedrockClient } from "../adapters/bedrock/client.js";
import {
  buildJsonSchemaOutputConfig,
  extractConverseText,
} from "../adapters/bedrock/client.js";
import { withRetryTimeout } from "../adapters/bedrock/retry.js";
import { analyzeIvrMenuPrompt } from "./menu-prompt.js";
import { looksLikeDidntCatchThat } from "./line-context.js";

export type ReadyToSpeakVerdict = "yes" | "no" | "wait";

export interface ReadyToSpeakInput {
  promptText: string;
  recentTranscript: string[];
  /** Ms of silence since last final transcript / prompt_end. */
  silenceMs: number;
  /** Promote wait→yes when silence exceeds this and heuristic leans ask. */
  silenceThresholdMs: number;
  /** We already spoke once for this prompt fingerprint. */
  alreadySpokeForThisPrompt: boolean;
  /** Waiting for IVR to finish "didn't catch that" + full re-ask. */
  awaitingReprompt: boolean;
}

export interface ReadyToSpeakResult {
  ready: ReadyToSpeakVerdict;
  rationale: string;
  promptKindHint: SpeechPromptKind;
  source: "heuristic" | "llm" | "silence_fallback";
}

const READY_SCHEMA = {
  type: "object",
  properties: {
    ready: { type: "string", enum: ["yes", "no", "wait"] },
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
    },
    rationale: { type: "string" },
  },
  required: ["ready", "promptKind", "rationale"],
  additionalProperties: false,
} as const;

/** Clear ask for spoken/DTMF input (question or imperative after options). */
const INPUT_ASK_RE =
  /\b(how\s+can\s+i\s+help|why\s+are\s+you\s+calling|what\s+are\s+you\s+calling\s+about|in\s+a\s+few\s+words|tell\s+me\s+what|say\s+things\s+like|say\s+or\s+press|press\s+\d|press\s+(?:the\s+)?(?:one|two|three|four|five|zero)|please\s+(?:make\s+a\s+)?selection|make\s+your\s+selection|what\s+is\s+it|do\s+you\s+copy)\b/i;

/** Narrative / hold / privacy — never barge. */
const PREAMBLE_RE =
  /\b(your\s+call\s+may\s+be\s+(?:recorded|monitored)|privacy\s+policy|one\s+moment|please\s+hold|pull\s+up\s+your\s+account|account\s+details|thank\s+you\s+(?:again\s+)?for\s+calling|if\s+you\s+didn'?t\s+book\s+your\s+travel|contact\s+your\s+travel\s+agent)\b/i;

/**
 * Heuristic-only verdict. Returns null when the call should go to the LLM.
 */
export function heuristicReadyToSpeak(
  input: ReadyToSpeakInput,
): ReadyToSpeakResult | null {
  const text = input.promptText.trim();
  const analysis = analyzeIvrMenuPrompt(text);
  const didntCatch = looksLikeDidntCatchThat(text);
  const hasAsk =
    INPUT_ASK_RE.test(text) ||
    analysis.speechPrompt ||
    analysis.speechOptions.length > 0 ||
    (analysis.options.length > 0 && !analysis.looksIncomplete);
  const preambleOnly =
    PREAMBLE_RE.test(text) &&
    !hasAsk &&
    analysis.speechOptions.length === 0 &&
    analysis.options.length === 0;

  if (input.alreadySpokeForThisPrompt && !didntCatch) {
    return {
      ready: "no",
      rationale: "Already spoke once for this prompt; wait for next IVR turn.",
      promptKindHint: "unknown",
      source: "heuristic",
    };
  }

  if (analysis.looksIncomplete) {
    return {
      ready: "wait",
      rationale: "Mid-list / incomplete menu — keep listening.",
      promptKindHint: "dtmf_menu",
      source: "heuristic",
    };
  }

  if (preambleOnly) {
    return {
      ready: "no",
      rationale: "Preamble/privacy/hold/greeting — do not speak yet.",
      promptKindHint: "preamble",
      source: "heuristic",
    };
  }

  // After Magellan spoke: wait until the IVR finishes a full re-ask
  // ("didn't catch that" alone is not enough; bare mid-reprompt → wait).
  if (input.awaitingReprompt || didntCatch) {
    const askComplete =
      hasAsk &&
      !analysis.looksIncomplete &&
      text.length > 40 &&
      (!didntCatch || INPUT_ASK_RE.test(text) || analysis.speechPrompt);
    if (!askComplete) {
      return {
        ready: "wait",
        rationale:
          "Awaiting full re-prompt after Magellan spoke / didn't-catch — keep listening.",
        promptKindHint: "retry_after_miss",
        source: "heuristic",
      };
    }
    if (input.alreadySpokeForThisPrompt && !didntCatch) {
      return {
        ready: "no",
        rationale: "Re-prompt matches prior spoken turn; wait for a new ask.",
        promptKindHint: "retry_after_miss",
        source: "heuristic",
      };
    }
    return {
      ready: "yes",
      rationale: "Full re-prompt finished; ready to speak once.",
      promptKindHint: didntCatch ? "retry_after_miss" : "open_intent",
      source: "heuristic",
    };
  }

  if (hasAsk && !analysis.looksIncomplete) {
    if (input.silenceMs < Math.min(400, input.silenceThresholdMs / 2)) {
      return {
        ready: "wait",
        rationale: "Ask heard but silence still short — avoid barge-in.",
        promptKindHint: analysis.speechOptions.length
          ? "spoken_menu"
          : analysis.speechPrompt
            ? "open_intent"
            : "dtmf_menu",
        source: "heuristic",
      };
    }
    return {
      ready: "yes",
      rationale: "Complete ask for input after silence; safe to speak.",
      promptKindHint: analysis.speechOptions.length
        ? "spoken_menu"
        : analysis.speechPrompt
          ? "open_intent"
          : "dtmf_menu",
      source: "heuristic",
    };
  }

  // Ambiguous — LLM.
  return null;
}

/**
 * Judge whether Magellan may speak now.
 * Order: hard heuristics → Bedrock JSON → silence-threshold fallback.
 */
export async function judgeReadyToSpeak(
  input: ReadyToSpeakInput,
  client?: MagellanBedrockClient | null,
  config?: Pick<
    BedrockConfig,
    "plannerModelId" | "maxTokens" | "timeoutMs" | "maxRetries"
  > | null,
): Promise<ReadyToSpeakResult> {
  const heuristic = heuristicReadyToSpeak(input);
  if (heuristic && heuristic.ready !== "wait") {
    return heuristic;
  }
  // Strong wait from heuristic (incomplete / didn't-catch mid) stays wait
  // unless silence fallback later upgrades an ask-leaning wait.
  if (
    heuristic?.ready === "wait" &&
    /incomplete|re-prompt|Didn't-catch|Mid-list/i.test(heuristic.rationale)
  ) {
    if (
      input.silenceMs >= input.silenceThresholdMs * 2 &&
      INPUT_ASK_RE.test(input.promptText)
    ) {
      return {
        ready: "yes",
        rationale: `Silence fallback (${input.silenceMs}ms): ask text present after long quiet. ${heuristic.rationale}`,
        promptKindHint: heuristic.promptKindHint,
        source: "silence_fallback",
      };
    }
    return heuristic;
  }

  if (client && config) {
    try {
      const raw = await withRetryTimeout(
        async () => {
          const out = await client.converse({
            modelId: config.plannerModelId,
            messages: [
              {
                role: "user",
                content: [
                  {
                    text: [
                      "You are Magellan's turn-taking judge for IVR speech.",
                      "Decide if it is safe to SPEAK into the call now.",
                      "",
                      "ready=yes only when:",
                      "- The IVR finished a FULL prompt AND is asking for input",
                      "  (question/imperative: how can I help, tell me, in a few words,",
                      "   say things like…, say or press, press N, make a selection),",
                      "- Options listing is complete (not mid-list),",
                      "- Not over privacy/preamble/greeting/hold/account-lookup narrative.",
                      "",
                      "ready=no for preambles, privacy, thank-you-for-calling alone, hold.",
                      "ready=wait if still speaking, mid-list, or 'I didn't catch that' without",
                      "the full re-ask finished yet. Many IVRs ignore barge-in — prefer wait.",
                      "Speak at most once per completed prompt.",
                      "",
                      `silenceMs: ${input.silenceMs}`,
                      `silenceThresholdMs: ${input.silenceThresholdMs}`,
                      `alreadySpokeForThisPrompt: ${input.alreadySpokeForThisPrompt}`,
                      `awaitingReprompt: ${input.awaitingReprompt}`,
                      `promptText: ${input.promptText}`,
                      `recentTranscript: ${input.recentTranscript.slice(-8).join(" | ")}`,
                    ].join("\n"),
                  },
                ],
              },
            ],
            inferenceConfig: { maxTokens: Math.min(512, config.maxTokens) },
            outputConfig: buildJsonSchemaOutputConfig(
              "ready_to_speak",
              READY_SCHEMA,
              "Whether Magellan may speak now",
            ),
          });
          return extractConverseText(out);
        },
        {
          maxRetries: Math.min(2, config.maxRetries),
          timeoutMs: Math.min(12_000, config.timeoutMs),
        },
      );
      const parsed = JSON.parse(raw) as {
        ready: ReadyToSpeakVerdict;
        promptKind: SpeechPromptKind;
        rationale: string;
      };
      // Never override hard already-spoke / preamble heuristic with LLM yes.
      if (parsed.ready === "yes" && heuristicReadyToSpeak(input)?.ready === "no") {
        return heuristicReadyToSpeak(input)!;
      }
      return {
        ready: parsed.ready,
        rationale: parsed.rationale,
        promptKindHint: parsed.promptKind,
        source: "llm",
      };
    } catch (err) {
      console.warn("[ready-to-speak] Bedrock judge failed", err);
    }
  }

  if (heuristic) return heuristic;

  // Silence fallback: long quiet after something ask-like.
  if (
    input.silenceMs >= input.silenceThresholdMs &&
    (INPUT_ASK_RE.test(input.promptText) ||
      analyzeIvrMenuPrompt(input.promptText).speechPrompt)
  ) {
    return {
      ready: "yes",
      rationale: `Silence fallback (${input.silenceMs}ms ≥ ${input.silenceThresholdMs}ms) with ask-like text.`,
      promptKindHint: "open_intent",
      source: "silence_fallback",
    };
  }

  return {
    ready: "wait",
    rationale: "Ambiguous prompt; keep listening (no LLM verdict).",
    promptKindHint: "unknown",
    source: "heuristic",
  };
}

/** True when text looks like narrative that must not be barged. */
export function looksLikeSpeechPreamble(text: string): boolean {
  const analysis = analyzeIvrMenuPrompt(text);
  if (analysis.speechPrompt || analysis.speechOptions.length > 0) return false;
  if (INPUT_ASK_RE.test(text)) return false;
  return PREAMBLE_RE.test(text) || analysis.options.length === 0;
}
