const API_BASE = "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || res.statusText);
  }
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) return res.json() as Promise<T>;
  return res.text() as Promise<T>;
}

export interface RunSummary {
  runId: string;
  destinationE164: string;
  destinationId: string;
  mode: "adaptive" | "replay" | "recon";
  status: string;
  tags: string[];
  baselineRunId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  ivrClassification?: IvrClassification | null;
  testingPlanId?: string | null;
}

export interface IvrClassification {
  interactionModel: string;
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

export interface TestingPlanItem {
  itemId: string;
  action: "DTMF" | "SPEECH";
  value: string;
  rationale: string;
  status: string;
  priority: number;
  kind?: string | null;
  pathSteps?: Array<{ action: "DTMF" | "SPEECH"; value: string }>;
  notes?: string | null;
}

export interface TestingPlan {
  planId: string;
  destinationId: string;
  basedOnRunId: string;
  classification: IvrClassification;
  items: TestingPlanItem[];
  updatedAt: string;
}

export interface MenuOptionRecord {
  digit: string;
  label: string;
  status: "untried" | "explored";
  childNodeId: string | null;
  type?: "dtmf" | "speech";
  phrase?: string | null;
}

export interface ExplorationNextStep {
  action: "DTMF" | "SPEECH";
  value: string;
  kind: string | null;
  rationale: string;
  priority: number;
}

export interface ExplorationStatus {
  destinationId: string;
  complete: boolean;
  explored: number;
  total: number;
  remaining: number;
  succeeded: number;
  failed: number;
  deadEnds: number;
  skipped: number;
  pending: number;
  frontierRemaining: number;
  staleQueuedPlans: number;
  nextSteps: ExplorationNextStep[];
  definition: string;
  summary: string;
  banner: "complete" | "incomplete";
  incompleteReason: string | null;
}

export interface MenuTreeView {
  runId: string;
  destinationId: string;
  coverage: { exploredOptions: number; totalOptions: number };
  frontier: Array<{
    fromNodeId: string;
    digit: string;
    optionLabel: string;
    pathDigits: string[];
    pathToMenu: string[];
    menuHint: string;
  }>;
  outline: string;
  nodes: Array<{
    nodeId: string;
    label: string;
    depth: number;
    isTerminal: boolean;
    options?: MenuOptionRecord[];
    repeatDigit?: string | null;
    timeoutCue?: boolean;
  }>;
  edges: Array<{
    edgeId: string;
    fromNodeId: string;
    toNodeId: string;
    action: string;
    value: string;
  }>;
  ivrClassification?: IvrClassification | null;
  testingPlan?: TestingPlan | null;
  exploration?: ExplorationStatus | null;
}

export interface RunSnapshot {
  run: RunSummary;
  steps: Array<{
    stepId: string;
    index: number;
    action: string;
    value: string | null;
    status: string;
    rationale: string | null;
  }>;
  graph: {
    nodes: Array<{
      nodeId: string;
      label: string;
      depth: number;
      isTerminal: boolean;
      options?: MenuOptionRecord[];
      repeatDigit?: string | null;
      timeoutCue?: boolean;
    }>;
    edges: Array<{
      edgeId: string;
      fromNodeId: string;
      toNodeId: string;
      action: string;
      value: string;
    }>;
  };
  prompts: Array<{ promptId: string; text: string }>;
  diff: {
    structural: Array<{ kind: string; summary: string }>;
    semantic: Array<{
      baselineText: string;
      currentText: string;
      radicallyDifferent: boolean;
      judgeRationale: string;
    }>;
  } | null;
}

export interface ExplorationPlan {
  planId: string;
  destinationId: string;
  basedOnRunId: string;
  status: string;
  proposedBranches: Array<{
    fromNodeId: string;
    action: string;
    value: string;
    rationale: string;
    pathDigits?: string[];
    optionLabel?: string;
  }>;
  stepList: Array<{
    stepId: string;
    action: string;
    value: string | null;
    rationale: string | null;
  }>;
  queuedRunId: string | null;
}

export type SpeechBackendKind = "mic" | "acxd-conference" | "acxd-direct";

export function createRun(body: {
  destinationE164: string;
  mode: "adaptive" | "replay" | "recon";
  phase?: "dtmf" | "speech" | "mixed" | "recon";
  replayOfRunId?: string;
  sourcePlanId?: string;
  maxDepth?: number;
  maxRuntimeMs?: number;
  speechBackend?: SpeechBackendKind;
  tags?: Array<
    | "replay_with_replan"
    | "exclude_from_baseline"
    | "destination_baseline"
    | "speech-discovery"
  >;
  autoExploreAfterRecon?: boolean;
}): Promise<RunSummary> {
  return request("/api/runs", { method: "POST", body: JSON.stringify(body) });
}

export function getHealth(): Promise<{
  ok: boolean;
  mode: string;
  speechBackend?: SpeechBackendKind;
  desktopReady?: boolean;
  backends?: string[];
}> {
  return request("/api/health");
}

export function listRuns(): Promise<RunSummary[]> {
  return request("/api/runs");
}

export interface HistoryRunSummary {
  runId: string;
  destinationId: string;
  destinationE164: string;
  mode: string;
  status: string;
  tags: string[];
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  nodeCount: number;
  optionCount: number;
  exploredOptions: number;
  totalOptions: number;
  explorationComplete?: boolean | null;
  explorationSummary?: string | null;
  explorationRemaining?: number | null;
  explorationDeadEnds?: number | null;
  stepCount: number;
  promptCount: number;
  error: string | null;
  baselineRunId: string | null;
  interactionModel?: string | null;
  companyName?: string | null;
  testingPlanPending?: number | null;
  testingPlanTotal?: number | null;
}

export function listHistory(): Promise<HistoryRunSummary[]> {
  return request("/api/history");
}

export function listRecentDestinations(): Promise<{ destinations: string[] }> {
  return request("/api/recent-destinations");
}

export interface NumberKnowledgeSummary {
  destinationId: string;
  destinationE164: string;
  runCount: number;
  companyName: string | null;
  updatedAt: string;
  promptCount: number;
  intentCount: number;
  interactionModel: string | null;
}

export interface NumberKnowledge {
  destinationId: string;
  destinationE164: string;
  updatedAt: string;
  runCount: number;
  sourceRunIds: string[];
  companyName: string | null;
  classification: IvrClassification | null;
  testingPlan: TestingPlan | null;
  tree: {
    nodes: MenuTreeView["nodes"];
    edges: MenuTreeView["edges"];
    coverage: { exploredOptions: number; totalOptions: number };
  };
  prompts: Array<{
    promptKey: string;
    canonicalText: string;
    variants: Array<{
      text: string;
      seenCount: number;
      firstSeenAt: string;
      lastSeenAt: string;
    }>;
    timesSeen: number;
    changed: boolean;
    confidence: number;
    durationMsAvg: number | null;
  }>;
  intents: Array<{
    action: "DTMF" | "SPEECH";
    value: string;
    kind: string | null;
    timesTried: number;
    lastStatus: string;
    lastRunId: string | null;
  }>;
  learningLog: Array<{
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
  }>;
  exploration?: ExplorationStatus | null;
  outline?: string;
}

export function listNumbers(): Promise<{ numbers: NumberKnowledgeSummary[] }> {
  return request("/api/numbers");
}

export function listDestinationRuns(
  destinationId: string,
): Promise<RunSummary[]> {
  return request(`/api/destinations/${destinationId}/runs`);
}

/** Results URL for a dialed number (primary knowledge view). */
export function resultsNumberPath(destinationId: string): string {
  return `/results/n/${destinationId}`;
}

/** Results URL with a run drill-down open in the learning log. */
export function resultsRunPath(
  destinationId: string,
  runId: string,
): string {
  return `/results/n/${destinationId}/runs/${runId}`;
}

export function getNumberKnowledge(
  destinationId: string,
): Promise<NumberKnowledge> {
  return request(`/api/numbers/${destinationId}`);
}

export function backfillNumberKnowledge(
  destinationId?: string,
): Promise<unknown> {
  if (destinationId) {
    return request(`/api/numbers/${destinationId}/backfill`, {
      method: "POST",
      body: "{}",
    });
  }
  return request("/api/numbers/backfill", { method: "POST", body: "{}" });
}

export function downloadNumberPdf(destinationId: string): void {
  const a = document.createElement("a");
  a.href = `/api/numbers/${destinationId}/report.pdf`;
  a.download = `magellan-number-${destinationId}.pdf`;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Merged destination call-flow SVG (explored solid, unexplored dashed). */
export async function getNumberFlowSvg(
  destinationId: string,
): Promise<string> {
  const res = await fetch(`/api/numbers/${destinationId}/export/svg`);
  if (!res.ok) {
    throw new Error((await res.text()) || res.statusText);
  }
  return res.text();
}

export function destinationIdFromE164(e164: string): string {
  const normalized = e164.trim().replace(/[^\d+]/g, "");
  return normalized.replace("+", "plus");
}

export function downloadRunPdf(runId: string): void {
  const a = document.createElement("a");
  a.href = `/api/runs/${runId}/report.pdf`;
  a.download = `magellan-run-${runId.slice(0, 8)}.pdf`;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function getRun(runId: string): Promise<RunSnapshot> {
  return request(`/api/runs/${runId}`);
}

export function pauseRun(runId: string): Promise<{ ok: boolean }> {
  return request(`/api/runs/${runId}/pause`, { method: "POST", body: "{}" });
}

export function resumeRun(runId: string): Promise<{ ok: boolean }> {
  return request(`/api/runs/${runId}/resume`, { method: "POST", body: "{}" });
}

export function abortRun(runId: string): Promise<{ ok: boolean }> {
  return request(`/api/runs/${runId}/abort`, { method: "POST", body: "{}" });
}

export function clearDestinationBaseline(
  destinationId: string,
): Promise<{ ok: boolean; cleared: number }> {
  return request(`/api/destinations/${destinationId}/baseline/clear`, {
    method: "POST",
    body: "{}",
  });
}

export function markRunAsBaseline(runId: string): Promise<RunSummary> {
  return request(`/api/runs/${runId}/mark-baseline`, {
    method: "POST",
    body: "{}",
  });
}

export function exportMermaid(runId: string): Promise<string> {
  return request(`/api/runs/${runId}/export/mermaid`);
}

export function getMenuTree(runId: string): Promise<MenuTreeView> {
  return request(`/api/runs/${runId}/menu-tree`);
}

export function cleanupDestinationExploration(
  destinationId: string,
): Promise<{
  destinationId: string;
  status: ExplorationStatus;
  plansDiscarded: number;
  plansConsumed: number;
  runsCancelled: number;
  crawlsAborted: number;
}> {
  return request(`/api/destinations/${destinationId}/exploration/cleanup`, {
    method: "POST",
    body: "{}",
  });
}

export function exploreNext(
  runId: string,
): Promise<{ plan: ExplorationPlan; run: RunSummary; target: unknown }> {
  return request(`/api/runs/${runId}/explore-next`, {
    method: "POST",
    body: "{}",
  });
}

export function exploreAll(
  runId: string,
): Promise<{ crawl: { crawlId: string; targets: unknown[] }; run: RunSummary }> {
  return request(`/api/runs/${runId}/explore-all`, {
    method: "POST",
    body: "{}",
  });
}

export function abortCrawl(
  crawlId: string,
): Promise<{ ok: boolean; crawl: { crawlId: string; status: string } }> {
  return request(`/api/crawls/${crawlId}/abort`, {
    method: "POST",
    body: "{}",
  });
}

export function generatePlan(runId: string): Promise<ExplorationPlan> {
  return request("/api/plans/generate", {
    method: "POST",
    body: JSON.stringify({ runId }),
  });
}

export function listPlans(): Promise<ExplorationPlan[]> {
  return request("/api/plans");
}

export function approvePlan(planId: string): Promise<ExplorationPlan> {
  return request(`/api/plans/${planId}/approve`, {
    method: "POST",
    body: "{}",
  });
}

export function queuePlan(
  planId: string,
): Promise<{ planId: string; run: RunSummary }> {
  return request(`/api/plans/${planId}/queue`, {
    method: "POST",
    body: "{}",
  });
}

export function subscribeRunEvents(
  runId: string,
  handlers: {
    onQueue?: (msg: unknown) => void;
    onSnapshot?: (snap: unknown) => void;
    onError?: (err: Event) => void;
  },
): () => void {
  const es = new EventSource(`/api/runs/${runId}/events`);
  es.addEventListener("queue", (ev) => {
    handlers.onQueue?.(JSON.parse((ev as MessageEvent).data));
  });
  es.addEventListener("snapshot", (ev) => {
    handlers.onSnapshot?.(JSON.parse((ev as MessageEvent).data));
  });
  es.onerror = (err) => handlers.onError?.(err);
  return () => es.close();
}
