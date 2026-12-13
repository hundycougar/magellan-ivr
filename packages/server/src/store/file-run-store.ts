import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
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
  RunStore,
  StepListRecord,
  StepRecord,
} from "@magellan/core";
import { nowIso } from "@magellan/core";

interface DbShape {
  runs: Record<string, RunRecord>;
  stepLists: Record<string, StepListRecord>;
  steps: Record<string, StepRecord[]>;
  prompts: Record<string, PromptRecord>;
  nodes: Record<string, GraphNode[]>;
  edges: Record<string, GraphEdge[]>;
  diffs: Record<string, RunDiff>;
  plans: Record<string, ExplorationPlan>;
  destinationTrees: Record<string, DestinationMenuTree>;
  destinationKnowledge: Record<string, DestinationKnowledge>;
  crawlJobs: Record<string, CrawlJob>;
}

const emptyDb = (): DbShape => ({
  runs: {},
  stepLists: {},
  steps: {},
  prompts: {},
  nodes: {},
  edges: {},
  diffs: {},
  plans: {},
  destinationTrees: {},
  destinationKnowledge: {},
  crawlJobs: {},
});

/**
 * Local MVP run store (file-backed JSON). Real DynamoDB/S3 adapters plug in later
 * behind the same RunStore interface.
 */
export class FileRunStore implements RunStore {
  private db: DbShape = emptyDb();
  private loaded = false;

  constructor(private readonly rootDir: string) {}

  private dbPath(): string {
    return path.join(this.rootDir, "store.json");
  }

  private async ensure(): Promise<void> {
    if (this.loaded) return;
    await mkdir(this.rootDir, { recursive: true });
    await mkdir(path.join(this.rootDir, "artifacts"), { recursive: true });
    try {
      const raw = await readFile(this.dbPath(), "utf8");
      this.db = { ...emptyDb(), ...JSON.parse(raw) };
    } catch {
      this.db = emptyDb();
      await this.persist();
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    await writeFile(this.dbPath(), JSON.stringify(this.db, null, 2), "utf8");
  }

  async createRun(
    req: CreateRunRequest & { runId: string; destinationId: string },
  ): Promise<RunRecord> {
    await this.ensure();
    const run: RunRecord = {
      runId: req.runId,
      destinationId: req.destinationId,
      destinationE164: req.destinationE164,
      mode: req.mode,
      phase: req.phase ?? "dtmf",
      status: "queued",
      tags: [...(req.tags ?? [])],
      contactId: null,
      sessionId: null,
      startedAt: null,
      endedAt: null,
      stepListId: null,
      sourcePlanId: req.sourcePlanId ?? null,
      replayOfRunId: req.replayOfRunId ?? null,
      baselineRunId: null,
      error: null,
      currentStepIndex: 0,
      maxDepth: req.maxDepth ?? 12,
      maxRuntimeMs: req.maxRuntimeMs ?? 300_000,
    };
    this.db.runs[run.runId] = run;
    await this.persist();
    return run;
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    await this.ensure();
    return this.db.runs[runId] ?? null;
  }

  async listRuns(filter?: { destinationId?: string }): Promise<RunRecord[]> {
    await this.ensure();
    let runs = Object.values(this.db.runs);
    if (filter?.destinationId) {
      runs = runs.filter((r) => r.destinationId === filter.destinationId);
    }
    return runs.sort((a, b) =>
      (b.startedAt ?? b.runId).localeCompare(a.startedAt ?? a.runId),
    );
  }

  async updateRun(runId: string, patch: Partial<RunRecord>): Promise<RunRecord> {
    await this.ensure();
    const existing = this.db.runs[runId];
    if (!existing) throw new Error(`Run not found: ${runId}`);
    const updated = { ...existing, ...patch, runId };
    this.db.runs[runId] = updated;
    await this.persist();
    return updated;
  }

  async getLastRunForDestination(
    destinationId: string,
    beforeRunId?: string,
  ): Promise<RunRecord | null> {
    await this.ensure();
    const runs = (await this.listRuns({ destinationId })).filter(
      (r) =>
        r.runId !== beforeRunId &&
        (r.status === "completed" || r.status === "failed") &&
        !r.tags.includes("exclude_from_baseline"),
    );
    const pinned = runs.find((r) => r.tags.includes("destination_baseline"));
    return pinned ?? runs[0] ?? null;
  }

  /** Mark prior runs for a destination as excluded so the next good run is clean. */
  async clearBaselineForDestination(destinationId: string): Promise<number> {
    await this.ensure();
    let n = 0;
    for (const run of Object.values(this.db.runs)) {
      if (run.destinationId !== destinationId) continue;
      const tags = new Set(run.tags);
      tags.delete("destination_baseline");
      tags.add("exclude_from_baseline");
      run.tags = [...tags] as RunRecord["tags"];
      n += 1;
    }
    await this.persist();
    return n;
  }

  /** Pin a completed run as the destination baseline for future diffs. */
  async markRunAsDestinationBaseline(runId: string): Promise<RunRecord> {
    await this.ensure();
    const run = this.db.runs[runId];
    if (!run) throw new Error(`Run not found: ${runId}`);
    for (const other of Object.values(this.db.runs)) {
      if (other.destinationId !== run.destinationId) continue;
      const tags = new Set(other.tags);
      tags.delete("destination_baseline");
      if (other.runId === runId) {
        tags.delete("exclude_from_baseline");
        tags.add("destination_baseline");
      }
      other.tags = [...tags] as RunRecord["tags"];
    }
    await this.persist();
    return run;
  }

  async saveStepList(
    list: StepListRecord,
    steps: StepRecord[],
  ): Promise<void> {
    await this.ensure();
    this.db.stepLists[list.stepListId] = list;
    this.db.steps[list.stepListId] = steps;
    await this.persist();
  }

  async getStepList(
    stepListId: string,
  ): Promise<{ list: StepListRecord; steps: StepRecord[] } | null> {
    await this.ensure();
    const list = this.db.stepLists[stepListId];
    if (!list) return null;
    return { list, steps: this.db.steps[stepListId] ?? [] };
  }

  async getStepsForRun(runId: string): Promise<StepRecord[]> {
    await this.ensure();
    const run = this.db.runs[runId];
    if (!run?.stepListId) return [];
    return [...(this.db.steps[run.stepListId] ?? [])].sort(
      (a, b) => a.index - b.index,
    );
  }

  async upsertStep(step: StepRecord): Promise<void> {
    await this.ensure();
    const list = this.db.steps[step.stepListId] ?? [];
    const idx = list.findIndex((s) => s.stepId === step.stepId);
    if (idx >= 0) list[idx] = step;
    else list.push(step);
    this.db.steps[step.stepListId] = list;
    await this.persist();
  }

  async upsertPrompt(prompt: PromptRecord): Promise<void> {
    await this.ensure();
    this.db.prompts[prompt.promptId] = prompt;
    await this.persist();
  }

  async getPrompt(promptId: string): Promise<PromptRecord | null> {
    await this.ensure();
    return this.db.prompts[promptId] ?? null;
  }

  async listPromptsForRun(runId: string): Promise<PromptRecord[]> {
    await this.ensure();
    return Object.values(this.db.prompts)
      .filter((p) => p.runId === runId)
      .sort((a, b) => a.startMs - b.startMs);
  }

  async upsertNode(node: GraphNode): Promise<void> {
    await this.ensure();
    const list = this.db.nodes[node.runId] ?? [];
    const idx = list.findIndex((n) => n.nodeId === node.nodeId);
    if (idx >= 0) list[idx] = node;
    else list.push(node);
    this.db.nodes[node.runId] = list;
    await this.persist();
  }

  async upsertEdge(edge: GraphEdge): Promise<void> {
    await this.ensure();
    const list = this.db.edges[edge.runId] ?? [];
    const idx = list.findIndex((e) => e.edgeId === edge.edgeId);
    if (idx >= 0) list[idx] = edge;
    else list.push(edge);
    this.db.edges[edge.runId] = list;
    await this.persist();
  }

  async getGraph(
    runId: string,
  ): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
    await this.ensure();
    return {
      nodes: this.db.nodes[runId] ?? [],
      edges: this.db.edges[runId] ?? [],
    };
  }

  async saveDiff(diff: RunDiff): Promise<void> {
    await this.ensure();
    this.db.diffs[diff.runId] = diff;
    await this.persist();
  }

  async getDiff(runId: string): Promise<RunDiff | null> {
    await this.ensure();
    return this.db.diffs[runId] ?? null;
  }

  async savePlan(plan: ExplorationPlan): Promise<void> {
    await this.ensure();
    this.db.plans[plan.planId] = plan;
    await this.persist();
  }

  async getPlan(planId: string): Promise<ExplorationPlan | null> {
    await this.ensure();
    return this.db.plans[planId] ?? null;
  }

  async listPlans(filter?: {
    destinationId?: string;
  }): Promise<ExplorationPlan[]> {
    await this.ensure();
    let plans = Object.values(this.db.plans);
    if (filter?.destinationId) {
      plans = plans.filter((p) => p.destinationId === filter.destinationId);
    }
    return plans.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async updatePlan(
    planId: string,
    patch: Partial<ExplorationPlan>,
  ): Promise<ExplorationPlan> {
    await this.ensure();
    const existing = this.db.plans[planId];
    if (!existing) throw new Error(`Plan not found: ${planId}`);
    const updated = {
      ...existing,
      ...patch,
      planId,
      updatedAt: nowIso(),
    };
    this.db.plans[planId] = updated;
    await this.persist();
    return updated;
  }

  async getDestinationMenuTree(
    destinationId: string,
  ): Promise<DestinationMenuTree | null> {
    await this.ensure();
    return this.db.destinationTrees[destinationId] ?? null;
  }

  async saveDestinationMenuTree(tree: DestinationMenuTree): Promise<void> {
    await this.ensure();
    this.db.destinationTrees[tree.destinationId] = tree;
    await this.persist();
    const dir = path.join(
      this.rootDir,
      "artifacts",
      "destinations",
      tree.destinationId,
    );
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "menu-tree.json"),
      JSON.stringify(tree, null, 2),
      "utf8",
    );
  }

  async getDestinationKnowledge(
    destinationId: string,
  ): Promise<DestinationKnowledge | null> {
    await this.ensure();
    return this.db.destinationKnowledge[destinationId] ?? null;
  }

  async saveDestinationKnowledge(
    knowledge: DestinationKnowledge,
  ): Promise<void> {
    await this.ensure();
    this.db.destinationKnowledge[knowledge.destinationId] = knowledge;
    await this.persist();
    const dir = path.join(
      this.rootDir,
      "artifacts",
      "destinations",
      knowledge.destinationId,
    );
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "knowledge.json"),
      JSON.stringify(knowledge, null, 2),
      "utf8",
    );
  }

  async listDestinationKnowledge(): Promise<DestinationKnowledge[]> {
    await this.ensure();
    return Object.values(this.db.destinationKnowledge);
  }

  async getCrawlJob(crawlId: string): Promise<CrawlJob | null> {
    await this.ensure();
    return this.db.crawlJobs[crawlId] ?? null;
  }

  async saveCrawlJob(job: CrawlJob): Promise<void> {
    await this.ensure();
    this.db.crawlJobs[job.crawlId] = job;
    await this.persist();
  }

  async getActiveCrawlForDestination(
    destinationId: string,
  ): Promise<CrawlJob | null> {
    await this.ensure();
    return (
      Object.values(this.db.crawlJobs).find(
        (j) => j.destinationId === destinationId && j.status === "active",
      ) ?? null
    );
  }

  async writeArtifact(
    runId: string,
    destinationId: string,
    name: string,
    content: string | Buffer,
  ): Promise<string> {
    await this.ensure();
    const dir = path.join(
      this.rootDir,
      "artifacts",
      "destinations",
      destinationId,
      "runs",
      runId,
    );
    await mkdir(dir, { recursive: true });
    const filePath = path.join(dir, name);
    await writeFile(filePath, content);
    return filePath;
  }

  async readArtifact(artifactPath: string): Promise<string | null> {
    try {
      return await readFile(artifactPath, "utf8");
    } catch {
      return null;
    }
  }

  /** Test helper */
  async listArtifactDirs(): Promise<string[]> {
    await this.ensure();
    try {
      return await readdir(path.join(this.rootDir, "artifacts"));
    } catch {
      return [];
    }
  }
}
