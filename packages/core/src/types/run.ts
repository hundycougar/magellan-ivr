export type RunMode = "adaptive" | "replay" | "recon";
export type RunPhase = "dtmf" | "speech" | "mixed" | "recon";
export type RunStatus =
  | "queued"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

/** Set when a replay hit a mismatch and continued adaptively. */
export type RunTag =
  | "replay_with_replan"
  | "exclude_from_baseline"
  | "destination_baseline"
  /** Start-tab Speech discovery: recon → classify → plan → explore-all. */
  | "speech-discovery";

export type StepAction =
  | "wait_for_prompt_end"
  | "send_digits"
  | "say"
  | "hangup"
  | "wait";

export type StepStatus =
  | "pending"
  | "active"
  | "matched"
  | "mismatch"
  | "skipped"
  | "failed";

export type PromptType = "dtmf" | "speech" | "mixed" | "unknown" | "terminal";

export type EdgeAction = "DTMF" | "SPEECH";

export type PlanStatus =
  | "draft"
  | "approved"
  | "queued"
  | "consumed"
  | "discarded";

/** Post-recon LLM classification of the destination IVR. */
export interface IvrClassification {
  interactionModel: "dtmf" | "speech" | "open_intent" | "hybrid" | "unknown";
  businessType: string;
  companyName: string | null;
  languages: string[];
  behaviors: {
    hasRepeatCue: boolean;
    hasTimeoutCue: boolean;
    hasAgentEscape: boolean;
    notes: string;
  };
  rationale: string;
  classifiedAt: string;
}

export type TestingPlanItemStatus =
  | "pending"
  | "in_progress"
  | "succeeded"
  | "failed"
  | "skipped"
  | "dead_end";

/**
 * Why this plan item exists — listed from the prompt, a core customer task,
 * or an edge probe (agent, hours, cancel, unsupported, silence, …).
 */
export type TestingPlanItemKind =
  | "listed"
  | "core"
  | "edge_agent"
  | "edge_hours"
  | "edge_cancel"
  | "edge_lost"
  | "edge_complaint"
  | "edge_unsupported"
  | "edge_gibberish"
  | "edge_silence"
  | "follow_up"
  | "other";

/** Ordered branch/phrase/digit to try after recon. */
export interface TestingPlanItem {
  itemId: string;
  action: EdgeAction;
  value: string;
  rationale: string;
  status: TestingPlanItemStatus;
  priority: number;
  /** Intent category for UI + diversity checks. */
  kind?: TestingPlanItemKind | null;
  pathSteps?: PathStep[];
  notes?: string | null;
}

/** Destination testing plan (recon output; drives crawl). */
export interface TestingPlan {
  planId: string;
  destinationId: string;
  basedOnRunId: string;
  classification: IvrClassification;
  items: TestingPlanItem[];
  updatedAt: string;
}

export interface RunRecord {
  runId: string;
  destinationId: string;
  destinationE164: string;
  mode: RunMode;
  phase: RunPhase;
  status: RunStatus;
  tags: RunTag[];
  contactId: string | null;
  sessionId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  stepListId: string | null;
  sourcePlanId: string | null;
  replayOfRunId: string | null;
  baselineRunId: string | null;
  error: string | null;
  currentStepIndex: number;
  maxDepth: number;
  maxRuntimeMs: number;
  /** Set after a recon run completes classification. */
  ivrClassification?: IvrClassification | null;
  /** Exploration/testing plan id produced from recon (also on destination tree). */
  testingPlanId?: string | null;
}

export interface StepRecord {
  stepId: string;
  stepListId: string;
  index: number;
  action: StepAction;
  value: string | null;
  expectedPromptHint: string | null;
  observedPromptId: string | null;
  status: StepStatus;
  startedAt: string | null;
  endedAt: string | null;
  rationale: string | null;
}

export interface StepListRecord {
  stepListId: string;
  runId: string | null;
  label: string;
  createdAt: string;
}

export interface PromptRecord {
  promptId: string;
  runId: string;
  nodeId: string | null;
  text: string;
  normalizedText: string;
  promptType: PromptType;
  startMs: number;
  endMs: number;
  embeddingRef: string | null;
}

/** Heard DTMF option on a menu node (not only the digit taken). */
export type MenuOptionStatus = "untried" | "explored";

/** How the caller answers this menu option. */
export type MenuOptionType = "dtmf" | "speech";

export interface MenuOptionRecord {
  /**
   * DTMF digit, or a stable speech key (`say:<phrase>`) for merge/frontier.
   */
  digit: string;
  label: string;
  status: MenuOptionStatus;
  /** Child node once this option was taken; null while untried. */
  childNodeId: string | null;
  /** Defaults to dtmf when omitted (older stored graphs). */
  type?: MenuOptionType;
  /** Phrase to speak for speech options. */
  phrase?: string | null;
}

export interface GraphNode {
  nodeId: string;
  runId: string;
  promptId: string | null;
  label: string;
  promptType: PromptType;
  depth: number;
  isTerminal: boolean;
  /** Full option list heard at this menu (empty for leaf/narrative). */
  options?: MenuOptionRecord[];
  repeatDigit?: string | null;
  timeoutCue?: boolean;
}

export interface GraphEdge {
  edgeId: string;
  runId: string;
  fromNodeId: string;
  toNodeId: string;
  action: EdgeAction;
  value: string;
}

export interface ProposedBranch {
  fromNodeId: string;
  action: EdgeAction;
  value: string;
  rationale: string;
  /** Digits from root to the parent menu, then the untried target digit. */
  pathDigits?: string[];
  optionLabel?: string;
}

export interface ExplorationPlan {
  planId: string;
  destinationId: string;
  basedOnRunId: string;
  proposedBranches: ProposedBranch[];
  stepList: StepRecord[];
  status: PlanStatus;
  queuedRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One hop in a crawl path (DTMF digit or spoken phrase). */
export interface PathStep {
  action: EdgeAction;
  value: string;
}

/** Untried option reachable by replaying a known digit/speech path. */
export interface FrontierTarget {
  fromNodeId: string;
  digit: string;
  optionLabel: string;
  optionType?: MenuOptionType;
  phrase?: string | null;
  /** Digits/speech keys from root to the parent menu (excludes target). */
  pathToMenu: string[];
  /** Full path including the target (legacy digit/say-key list). */
  pathDigits: string[];
  /** Typed path for crawl replay (preferred). */
  pathSteps?: PathStep[];
  menuHint: string;
}

export interface MenuTreeCoverage {
  exploredOptions: number;
  totalOptions: number;
}

/** Destination-scoped merged menu tree (persists across runs). */
export interface DestinationMenuTree {
  destinationId: string;
  updatedAt: string;
  sourceRunIds: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  coverage: MenuTreeCoverage;
  /** Latest recon classification for this destination. */
  ivrClassification?: IvrClassification | null;
  /** Active testing plan (updated after each crawl call). */
  testingPlan?: TestingPlan | null;
}

/** One observed wording of a prompt at a destination. */
export interface KnowledgePromptVariant {
  text: string;
  normalizedText: string;
  seenCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  firstRunId: string;
  lastRunId: string;
}

/** Merged prompt knowledge for a destination (canonical + variants). */
export interface KnowledgePrompt {
  promptKey: string;
  canonicalText: string;
  variants: KnowledgePromptVariant[];
  timesSeen: number;
  firstSeenAt: string;
  lastSeenAt: string;
  changed: boolean;
  promptType: PromptType;
  confidence: number;
  durationMsMin: number | null;
  durationMsMax: number | null;
  durationMsAvg: number | null;
  nodeIds: string[];
}

/** Outcome of trying a DTMF digit or speech intent at this number. */
export interface KnowledgeIntentTrial {
  runId: string;
  at: string;
  status: string;
  notes: string | null;
}

export interface KnowledgeIntent {
  action: EdgeAction;
  value: string;
  kind: string | null;
  timesTried: number;
  lastStatus: string;
  lastRunId: string | null;
  lastAt: string | null;
  trials: KnowledgeIntentTrial[];
}

/** What a single run newly contributed to the number’s knowledge. */
export interface KnowledgeLearningEntry {
  entryId: string;
  runId: string;
  runOrdinal: number;
  at: string;
  mode: string;
  status: string;
  summary: string;
  learned: string[];
  recordingHint: string | null;
  transcriptExcerpt: string | null;
}

/**
 * Additive per-number knowledge view — one merged model across all runs
 * for a dialed E.164 (the operator’s number-centric UI).
 */
export interface DestinationKnowledge {
  destinationId: string;
  destinationE164: string;
  updatedAt: string;
  runCount: number;
  sourceRunIds: string[];
  companyName: string | null;
  classification: IvrClassification | null;
  testingPlan: TestingPlan | null;
  /** Snapshot of merged menu tree nodes/edges/coverage. */
  tree: {
    nodes: GraphNode[];
    edges: GraphEdge[];
    coverage: MenuTreeCoverage;
  };
  prompts: KnowledgePrompt[];
  intents: KnowledgeIntent[];
  learningLog: KnowledgeLearningEntry[];
}

export interface CrawlJob {
  crawlId: string;
  destinationId: string;
  basedOnRunId: string;
  targets: FrontierTarget[];
  nextIndex: number;
  status: "active" | "completed" | "aborted";
  activeRunId: string | null;
  activePlanId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StructuralDiffFinding {
  kind:
    | "node_added"
    | "node_removed"
    | "edge_added"
    | "edge_removed"
    | "edge_retargeted"
    | "terminal_changed"
    | "depth_changed";
  summary: string;
  details: Record<string, unknown>;
}

export interface SemanticDiffFinding {
  nodeIdBaseline: string | null;
  nodeIdCurrent: string | null;
  baselineText: string;
  currentText: string;
  cosineSimilarity: number | null;
  radicallyDifferent: boolean;
  judgeRationale: string;
}

export interface RunDiff {
  diffId: string;
  runId: string;
  baselineRunId: string;
  structural: StructuralDiffFinding[];
  semantic: SemanticDiffFinding[];
  createdAt: string;
}

export interface CreateRunRequest {
  destinationE164: string;
  mode: RunMode;
  phase?: RunPhase;
  replayOfRunId?: string;
  sourcePlanId?: string;
  maxDepth?: number;
  maxRuntimeMs?: number;
  /**
   * Override process MAGELLAN_SPEECH_BACKEND for this run.
   * mic | acxd-conference need Streams CCP; acxd-direct uses SOVC (no desktop).
   */
  speechBackend?: "mic" | "acxd-conference" | "acxd-direct";
  /** Initial run tags (e.g. speech-discovery for one-click recon→crawl). */
  tags?: RunTag[];
  /**
   * After recon classify+plan, automatically start explore-all on this run.
   * Also implied by tag `speech-discovery`.
   */
  autoExploreAfterRecon?: boolean;
}
