import type {
  EmbeddingsProvider,
  RunDiff,
  RunStore,
  SemanticJudge,
} from "@magellan/core";
import { newId, nowIso } from "@magellan/core";
import { computeStructuralDiff } from "./structural.js";
import { computeSemanticDiff } from "./semantic.js";

export async function diffAgainstBaseline(input: {
  store: RunStore;
  runId: string;
  baselineRunId: string;
  embeddings: EmbeddingsProvider;
  judge: SemanticJudge;
}): Promise<RunDiff> {
  const [currentGraph, baselineGraph, currentPrompts, baselinePrompts] =
    await Promise.all([
      input.store.getGraph(input.runId),
      input.store.getGraph(input.baselineRunId),
      input.store.listPromptsForRun(input.runId),
      input.store.listPromptsForRun(input.baselineRunId),
    ]);

  const structural = computeStructuralDiff(baselineGraph, currentGraph);
  const semantic = await computeSemanticDiff({
    baselineNodes: baselineGraph.nodes,
    currentNodes: currentGraph.nodes,
    baselinePrompts,
    currentPrompts,
    embeddings: input.embeddings,
    judge: input.judge,
  });

  const diff: RunDiff = {
    diffId: newId(),
    runId: input.runId,
    baselineRunId: input.baselineRunId,
    structural,
    semantic,
    createdAt: nowIso(),
  };
  await input.store.saveDiff(diff);
  return diff;
}
