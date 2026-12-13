import { normalizePromptText } from "@magellan/core";

export type PromptMatchResult = "matched" | "mismatch";

/**
 * Replay step matching: normalized string first; optional embedding similarity gate.
 */
export function matchExpectedPrompt(input: {
  expectedHint: string | null;
  observedText: string;
  cosineSimilarity?: number | null;
  embeddingMatchThreshold?: number;
}): PromptMatchResult {
  if (!input.expectedHint) return "matched";
  const a = normalizePromptText(input.expectedHint);
  const b = normalizePromptText(input.observedText);
  if (a === b) return "matched";
  if (a.length > 0 && b.includes(a)) return "matched";
  if (a.length > 0 && a.includes(b) && b.length > 20) return "matched";
  const thr = input.embeddingMatchThreshold ?? 0.85;
  if (
    input.cosineSimilarity !== null &&
    input.cosineSimilarity !== undefined &&
    input.cosineSimilarity >= thr
  ) {
    return "matched";
  }
  return "mismatch";
}
