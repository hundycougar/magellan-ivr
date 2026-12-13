import type { PromptType, RunMode, RunPhase } from "../types/run.js";

/** Finer prompt taxonomy for speech / mixed IVR turns (LLM classification). */
export type SpeechPromptKind =
  | "preamble"
  | "open_intent"
  | "spoken_menu"
  | "confirmation"
  | "collect_id"
  | "collect_name"
  | "yes_no"
  | "dtmf_menu"
  | "hold_transfer"
  | "retry_after_miss"
  | "unknown"
  | "terminal";

export interface PlannerContext {
  runId: string;
  mode: RunMode;
  phase: RunPhase;
  promptText: string;
  recentTranscript: string[];
  depth: number;
  visitedNodeIds: string[];
  allowedDigits: string[];
  maxDepth: number;
  /** Destination under test (E.164). */
  destinationE164?: string;
  /** Inferred or known company / line label (e.g. American Airlines). */
  companyName?: string | null;
  /** Industry / domain hints for open-ended speech (e.g. airline). */
  domainHints?: string[];
  /** Spoken options listed in the prompt (choose verbatim when non-empty). */
  listedSpeechOptions?: string[];
  /** Say phrases already tried this run / on this menu fingerprint. */
  triedSayPhrases?: string[];
  /** Last phrase Magellan spoke (for rephrase after "I didn't catch that"). */
  lastSayPhrase?: string | null;
  /** IVR indicated it did not understand the last utterance. */
  didntCatchThat?: boolean;
}

export interface PlannerDecision {
  classification: PromptType;
  /** Finer kind when the model classifies the ask (optional for DTMF-only). */
  promptKind?: SpeechPromptKind;
  nextDigits: string | null;
  /** Phrase to speak (acxd / mic say). Prefer listed options verbatim. */
  nextSay: string | null;
  hangup: boolean;
  rationale: string;
  terminal: boolean;
}

export interface PlannerAI {
  decide(context: PlannerContext): Promise<PlannerDecision>;
  proposeUnexploredBranches(input: {
    runId: string;
    nodes: Array<{ nodeId: string; label: string; promptType: PromptType; isTerminal: boolean }>;
    edges: Array<{ fromNodeId: string; action: string; value: string; toNodeId: string }>;
  }): Promise<
    Array<{
      fromNodeId: string;
      action: "DTMF" | "SPEECH";
      value: string;
      rationale: string;
    }>
  >;
}

export interface EmbeddingsProvider {
  embed(texts: string[]): Promise<number[][]>;
  cosineSimilarity(a: number[], b: number[]): number;
}

export interface SemanticJudgeInput {
  baselineText: string;
  currentText: string;
  cosineSimilarity: number | null;
}

export interface SemanticJudgeResult {
  radicallyDifferent: boolean;
  rationale: string;
}

export interface SemanticJudge {
  judge(input: SemanticJudgeInput): Promise<SemanticJudgeResult>;
}
