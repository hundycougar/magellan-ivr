import type {
  SemanticJudge,
  SemanticJudgeInput,
  SemanticJudgeResult,
} from "@magellan/core";
import { normalizePromptText } from "@magellan/core";

/**
 * Local radical-change judge: flag only when similarity is low and
 * key menu tokens diverge. Paraphrases should not alert.
 */
export class SimulatedSemanticJudge implements SemanticJudge {
  constructor(private readonly radicalThreshold = 0.55) {}

  async judge(input: SemanticJudgeInput): Promise<SemanticJudgeResult> {
    const a = normalizePromptText(input.baselineText);
    const b = normalizePromptText(input.currentText);
    if (a === b) {
      return {
        radicallyDifferent: false,
        rationale: "Exact normalized match.",
      };
    }

    const sim = input.cosineSimilarity ?? tokenJaccard(a, b);
    if (sim >= this.radicalThreshold) {
      return {
        radicallyDifferent: false,
        rationale: `Similarity ${sim.toFixed(2)} above radical threshold; treat as paraphrase.`,
      };
    }

    const menuA = menuSignature(a);
    const menuB = menuSignature(b);
    const sameMenu =
      menuA.size > 0 &&
      menuB.size > 0 &&
      [...menuA].every((d) => menuB.has(d)) &&
      [...menuB].every((d) => menuA.has(d));

    if (sameMenu && sim >= this.radicalThreshold * 0.8) {
      return {
        radicallyDifferent: false,
        rationale: "Same DTMF options mentioned; wording change only.",
      };
    }

    return {
      radicallyDifferent: true,
      rationale: `Low similarity (${sim.toFixed(2)}) and menu meaning diverges.`,
    };
  }
}

function tokenJaccard(a: string, b: string): number {
  const sa = new Set(a.split(" ").filter(Boolean));
  const sb = new Set(b.split(" ").filter(Boolean));
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function menuSignature(text: string): Set<string> {
  const out = new Set<string>();
  const re = /press\s+([0-9#*])|\b([0-9])\s+for\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const d = m[1] ?? m[2];
    if (d) out.add(d);
  }
  return out;
}
