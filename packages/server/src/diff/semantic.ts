import type {
  EmbeddingsProvider,
  GraphNode,
  PromptRecord,
  SemanticDiffFinding,
  SemanticJudge,
} from "@magellan/core";
import { normalizePromptText } from "@magellan/core";

/**
 * Semantic prompt diff: normalize → exact → embeddings → LLM judge.
 * Flag only when semantically radically different. Structural findings
 * are never suppressed by high semantic similarity (computed separately).
 */
export async function computeSemanticDiff(input: {
  baselineNodes: GraphNode[];
  currentNodes: GraphNode[];
  baselinePrompts: PromptRecord[];
  currentPrompts: PromptRecord[];
  embeddings: EmbeddingsProvider;
  judge: SemanticJudge;
}): Promise<SemanticDiffFinding[]> {
  const findings: SemanticDiffFinding[] = [];
  const pairs = alignByDepth(input.baselineNodes, input.currentNodes);

  for (const pair of pairs) {
    const baselineText =
      promptText(input.baselinePrompts, pair.baseline?.promptId) ??
      pair.baseline?.label ??
      "";
    const currentText =
      promptText(input.currentPrompts, pair.current?.promptId) ??
      pair.current?.label ??
      "";
    if (!baselineText || !currentText) continue;

    const na = normalizePromptText(baselineText);
    const nb = normalizePromptText(currentText);
    if (na === nb) continue;

    const [ea, eb] = await input.embeddings.embed([baselineText, currentText]);
    const sim =
      ea && eb ? input.embeddings.cosineSimilarity(ea, eb) : null;

    // Near-exact embedding match: no flag
    if (sim !== null && sim >= 0.92) continue;

    const verdict = await input.judge.judge({
      baselineText,
      currentText,
      cosineSimilarity: sim,
    });

    if (!verdict.radicallyDifferent) continue;

    findings.push({
      nodeIdBaseline: pair.baseline?.nodeId ?? null,
      nodeIdCurrent: pair.current?.nodeId ?? null,
      baselineText,
      currentText,
      cosineSimilarity: sim,
      radicallyDifferent: true,
      judgeRationale: verdict.rationale,
    });
  }

  return findings;
}

function promptText(
  prompts: PromptRecord[],
  promptId: string | null | undefined,
): string | null {
  if (!promptId) return null;
  return prompts.find((p) => p.promptId === promptId)?.text ?? null;
}

function alignByDepth(
  baseline: GraphNode[],
  current: GraphNode[],
): Array<{ baseline?: GraphNode; current?: GraphNode }> {
  const maxD = Math.max(
    ...baseline.map((n) => n.depth),
    ...current.map((n) => n.depth),
    0,
  );
  const pairs: Array<{ baseline?: GraphNode; current?: GraphNode }> = [];
  for (let d = 0; d <= maxD; d++) {
    const b = baseline.filter((n) => n.depth === d);
    const c = current.filter((n) => n.depth === d);
    const n = Math.max(b.length, c.length);
    for (let i = 0; i < n; i++) {
      pairs.push({ baseline: b[i], current: c[i] });
    }
  }
  return pairs;
}
