import type {
  CreateRunRequest,
  CrawlJob,
  DestinationKnowledge,
  DestinationMenuTree,
  ExplorationPlan,
  GraphEdge,
  GraphNode,
  PromptRecord,
  RunDiff,
  RunRecord,
  StepListRecord,
  StepRecord,
} from "../types/run.js";

export interface RunStore {
  createRun(req: CreateRunRequest & { runId: string; destinationId: string }): Promise<RunRecord>;
  getRun(runId: string): Promise<RunRecord | null>;
  listRuns(filter?: { destinationId?: string }): Promise<RunRecord[]>;
  updateRun(runId: string, patch: Partial<RunRecord>): Promise<RunRecord>;
  getLastRunForDestination(
    destinationId: string,
    beforeRunId?: string,
  ): Promise<RunRecord | null>;
  /** Exclude prior destination runs from automatic baseline selection. */
  clearBaselineForDestination?(destinationId: string): Promise<number>;
  /** Pin this run as the destination baseline for future diffs. */
  markRunAsDestinationBaseline?(runId: string): Promise<RunRecord>;

  saveStepList(list: StepListRecord, steps: StepRecord[]): Promise<void>;
  getStepList(stepListId: string): Promise<{ list: StepListRecord; steps: StepRecord[] } | null>;
  getStepsForRun(runId: string): Promise<StepRecord[]>;
  upsertStep(step: StepRecord): Promise<void>;

  upsertPrompt(prompt: PromptRecord): Promise<void>;
  getPrompt(promptId: string): Promise<PromptRecord | null>;
  listPromptsForRun(runId: string): Promise<PromptRecord[]>;

  upsertNode(node: GraphNode): Promise<void>;
  upsertEdge(edge: GraphEdge): Promise<void>;
  getGraph(runId: string): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }>;

  saveDiff(diff: RunDiff): Promise<void>;
  getDiff(runId: string): Promise<RunDiff | null>;

  savePlan(plan: ExplorationPlan): Promise<void>;
  getPlan(planId: string): Promise<ExplorationPlan | null>;
  listPlans(filter?: { destinationId?: string }): Promise<ExplorationPlan[]>;
  updatePlan(planId: string, patch: Partial<ExplorationPlan>): Promise<ExplorationPlan>;

  /** Merged menu tree for a destination (options + edges across runs). */
  getDestinationMenuTree?(
    destinationId: string,
  ): Promise<DestinationMenuTree | null>;
  saveDestinationMenuTree?(tree: DestinationMenuTree): Promise<void>;

  /** Additive per-number knowledge model (prompts, intents, learning log). */
  getDestinationKnowledge?(
    destinationId: string,
  ): Promise<DestinationKnowledge | null>;
  saveDestinationKnowledge?(knowledge: DestinationKnowledge): Promise<void>;
  listDestinationKnowledge?(): Promise<DestinationKnowledge[]>;

  getCrawlJob?(crawlId: string): Promise<CrawlJob | null>;
  saveCrawlJob?(job: CrawlJob): Promise<void>;
  getActiveCrawlForDestination?(
    destinationId: string,
  ): Promise<CrawlJob | null>;

  writeArtifact(
    runId: string,
    destinationId: string,
    name: string,
    content: string | Buffer,
  ): Promise<string>;
  readArtifact(path: string): Promise<string | null>;
}
