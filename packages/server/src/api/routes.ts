import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { MagellanRuntime } from "../runtime/create-runtime.js";
import type { RunOrchestrator } from "../planner/orchestrator.js";
import {
  advanceCrawlJob,
  generateExplorationPlan,
  startExploreAll,
  startExploreNext,
} from "../plans/generate-plan.js";
import {
  computeCoverage,
  computeFrontier,
  formatMenuTreeOutline,
} from "../plans/menu-tree.js";
import {
  cleanupDestinationExploration,
  computeExplorationStatus,
} from "../plans/exploration-status.js";
import {
  backfillAllDestinationKnowledge,
  backfillDestinationKnowledge,
  enrichKnowledgeForApi,
  listKnowledgeSummaries,
  mergeRunIntoDestinationKnowledge,
} from "../knowledge/destination-knowledge.js";
import { graphToMermaid } from "../graph/mermaid.js";
import { graphToSvg } from "../graph/svg.js";
import {
  enrichRunHistory,
  recentDistinctDestinations,
} from "../reports/run-history.js";
import { buildNumberPdfReport } from "../reports/number-pdf.js";
import { buildRunPdfReport } from "../reports/run-pdf.js";
import { destinationIdFromE164, nowIso } from "@magellan/core";
import { reapStaleRuns } from "../runtime/reap-stale-runs.js";

const createRunSchema = z.object({
  destinationE164: z.string().min(8),
  mode: z.enum(["adaptive", "replay", "recon"]),
  phase: z.enum(["dtmf", "speech", "mixed", "recon"]).optional(),
  replayOfRunId: z.string().uuid().optional(),
  sourcePlanId: z.string().uuid().optional(),
  maxDepth: z.number().int().positive().optional(),
  maxRuntimeMs: z.number().int().positive().optional(),
  speechBackend: z
    .enum(["mic", "acxd-conference", "acxd-direct"])
    .optional(),
  tags: z
    .array(
      z.enum([
        "replay_with_replan",
        "exclude_from_baseline",
        "destination_baseline",
        "speech-discovery",
      ]),
    )
    .optional(),
  autoExploreAfterRecon: z.boolean().optional(),
});

export async function registerRoutes(
  app: FastifyInstance,
  runtime: MagellanRuntime,
  orchestrator: RunOrchestrator,
): Promise<void> {
  orchestrator.onCrawlAdvance = async ({
    crawlId,
    basedOnRunId,
    targetIndex,
  }) => {
    await advanceCrawlJob({
      store: runtime.store,
      orchestrator,
      crawlId,
      basedOnRunId,
      targetIndex,
    });
  };

  // Speech discovery (Start tab): after recon classify+plan, kick explore-all.
  orchestrator.onReconComplete = async ({ runId }) => {
    try {
      const result = await startExploreAll({
        store: runtime.store,
        orchestrator,
        runId,
      });
      console.info(
        `[speech-discovery] explore-all queued from recon=${runId.slice(0, 8)} crawl=${result.crawl.crawlId.slice(0, 8)} next=${result.run.runId.slice(0, 8)}`,
      );
    } catch (err) {
      console.error(
        `[speech-discovery] explore-all after recon=${runId.slice(0, 8)} failed`,
        err,
      );
    }
  };

  app.get("/api/health", async () => ({
    ok: true,
    mode: runtime.config.mode,
    instance: runtime.config.connect.instanceAlias,
    region: runtime.config.connect.region,
    ccpUrl: runtime.config.connect.ccpUrl,
    approvedOrigin: runtime.config.connect.approvedOrigin,
    desktopReady: runtime.desktop.isReady(),
    speechBackend: runtime.config.speechBackend,
    backends: runtime.backendNotes,
  }));

  app.post("/api/runs", async (req, reply) => {
    const body = createRunSchema.parse(req.body);
    const run = await orchestrator.startRun(body);
    return reply.code(201).send(run);
  });

  app.get("/api/runs", async (req) => {
    const q = req.query as { destinationId?: string };
    return runtime.store.listRuns(
      q.destinationId ? { destinationId: q.destinationId } : undefined,
    );
  });

  /** Mark store runs stuck in running/paused after lost timers / restarts. */
  app.post("/api/runs/reap-stale", async (_req, reply) => {
    const result = await reapStaleRuns(runtime.store);
    return reply.send(result);
  });

  app.get("/api/history", async (req) => {
    const q = req.query as { destinationId?: string };
    const runs = await runtime.store.listRuns(
      q.destinationId ? { destinationId: q.destinationId } : undefined,
    );
    return enrichRunHistory(runtime.store, runs);
  });

  app.get("/api/recent-destinations", async () => {
    const runs = await runtime.store.listRuns();
    return { destinations: recentDistinctDestinations(runs, 3) };
  });

  app.get("/api/runs/:runId/report.pdf", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    try {
      const pdf = await buildRunPdfReport(runtime.store, runId);
      return reply
        .header(
          "Content-Disposition",
          `attachment; filename="magellan-run-${runId.slice(0, 8)}.pdf"`,
        )
        .type("application/pdf")
        .send(pdf);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = message.includes("not found") ? 404 : 500;
      return reply.code(code).send({ error: message });
    }
  });

  app.get("/api/runs/:runId", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = await runtime.store.getRun(runId);
    if (!run) return reply.code(404).send({ error: "not found" });
    const [steps, graph, prompts, diff] = await Promise.all([
      runtime.store.getStepsForRun(runId),
      runtime.store.getGraph(runId),
      runtime.store.listPromptsForRun(runId),
      runtime.store.getDiff(runId),
    ]);
    return { run, steps, graph, prompts, diff };
  });

  app.post("/api/runs/:runId/pause", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    await orchestrator.pause(runId);
    return reply.send({ ok: true });
  });

  app.post("/api/runs/:runId/resume", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    await orchestrator.resume(runId);
    return reply.send({ ok: true });
  });

  app.post("/api/runs/:runId/abort", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    await orchestrator.abort(runId);
    return reply.send({ ok: true });
  });

  app.get("/api/runs/:runId/diff", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const diff = await runtime.store.getDiff(runId);
    if (!diff) return reply.code(404).send({ error: "no diff yet" });
    return diff;
  });

  app.get("/api/runs/:runId/export/mermaid", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const graph = await runtime.store.getGraph(runId);
    const text = graphToMermaid(graph.nodes, graph.edges);
    return reply.type("text/plain").send(text);
  });

  app.get("/api/runs/:runId/export/svg", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const graph = await runtime.store.getGraph(runId);
    const svg = graphToSvg(graph.nodes, graph.edges);
    return reply.type("image/svg+xml").send(svg);
  });

  app.get("/api/runs/:runId/menu-tree", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = await runtime.store.getRun(runId);
    if (!run) return reply.code(404).send({ error: "not found" });
    const graph = await runtime.store.getGraph(runId);
    const destTree = runtime.store.getDestinationMenuTree
      ? await runtime.store.getDestinationMenuTree(run.destinationId)
      : null;
    const nodes = graph.nodes;
    const edges = graph.edges;
    const coverage = computeCoverage(nodes);
    const frontier = computeFrontier(nodes, edges);
    const plans = await runtime.store.listPlans({
      destinationId: run.destinationId,
    });
    const exploration = computeExplorationStatus({
      destinationId: run.destinationId,
      tree: destTree,
      plans,
    });
    return {
      runId,
      destinationId: run.destinationId,
      coverage,
      frontier,
      outline: formatMenuTreeOutline(nodes, edges),
      nodes,
      edges,
      destinationTree: destTree,
      ivrClassification:
        run.ivrClassification ?? destTree?.ivrClassification ?? null,
      testingPlan: destTree?.testingPlan ?? null,
      exploration,
    };
  });

  app.get("/api/destinations/:destinationId/menu-tree", async (req, reply) => {
    const { destinationId } = req.params as { destinationId: string };
    const tree = runtime.store.getDestinationMenuTree
      ? await runtime.store.getDestinationMenuTree(destinationId)
      : null;
    if (!tree) return reply.code(404).send({ error: "no menu tree yet" });
    const plans = await runtime.store.listPlans({ destinationId });
    const exploration = computeExplorationStatus({
      destinationId,
      tree,
      plans,
    });
    return {
      ...tree,
      outline: formatMenuTreeOutline(tree.nodes, tree.edges),
      frontier: computeFrontier(tree.nodes, tree.edges),
      exploration,
    };
  });

  app.get(
    "/api/destinations/:destinationId/exploration",
    async (req, reply) => {
      const { destinationId } = req.params as { destinationId: string };
      const tree = runtime.store.getDestinationMenuTree
        ? await runtime.store.getDestinationMenuTree(destinationId)
        : null;
      const plans = await runtime.store.listPlans({ destinationId });
      return computeExplorationStatus({ destinationId, tree, plans });
    },
  );

  app.post(
    "/api/destinations/:destinationId/exploration/cleanup",
    async (req, reply) => {
      const { destinationId } = req.params as { destinationId: string };
      const result = await cleanupDestinationExploration(
        runtime.store,
        destinationId,
      );
      return reply.send(result);
    },
  );

  app.post("/api/runs/:runId/explore-next", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    try {
      const result = await startExploreNext({
        store: runtime.store,
        orchestrator,
        runId,
      });
      return reply.code(201).send(result);
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/runs/:runId/explore-all", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    try {
      const result = await startExploreAll({
        store: runtime.store,
        orchestrator,
        runId,
      });
      return reply.code(201).send(result);
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/crawls/:crawlId/abort", async (req, reply) => {
    const { crawlId } = req.params as { crawlId: string };
    if (!runtime.store.getCrawlJob || !runtime.store.saveCrawlJob) {
      return reply.code(501).send({ error: "crawl not supported" });
    }
    const job = await runtime.store.getCrawlJob(crawlId);
    if (!job) return reply.code(404).send({ error: "not found" });
    job.status = "aborted";
    job.updatedAt = nowIso();
    await runtime.store.saveCrawlJob(job);
    if (job.activeRunId) {
      try {
        await orchestrator.abort(job.activeRunId, "crawl aborted by operator");
      } catch {
        // run may already be finished
      }
    }
    return { ok: true, crawl: job };
  });

  app.get("/api/destinations/:destinationId/runs", async (req) => {
    const { destinationId } = req.params as { destinationId: string };
    return runtime.store.listRuns({ destinationId });
  });

  app.get("/api/numbers", async () => {
    if (!runtime.store.listDestinationKnowledge) {
      return { numbers: [] };
    }
    const all = await runtime.store.listDestinationKnowledge();
    return { numbers: listKnowledgeSummaries(all) };
  });

  app.get("/api/numbers/:destinationId", async (req, reply) => {
    const { destinationId } = req.params as { destinationId: string };
    if (!runtime.store.getDestinationKnowledge) {
      return reply.code(501).send({ error: "knowledge not supported" });
    }
    let knowledge = await runtime.store.getDestinationKnowledge(destinationId);
    if (!knowledge) {
      knowledge = await backfillDestinationKnowledge(
        runtime.store,
        destinationId,
      );
    }
    if (!knowledge || knowledge.runCount === 0) {
      // Try e164-shaped id
      try {
        const alt = destinationId.startsWith("+")
          ? destinationIdFromE164(destinationId)
          : null;
        if (alt && alt !== destinationId) {
          knowledge = await runtime.store.getDestinationKnowledge(alt);
          if (!knowledge) {
            knowledge = await backfillDestinationKnowledge(
              runtime.store,
              alt,
            );
          }
        }
      } catch {
        /* ignore */
      }
    }
    if (!knowledge) {
      return reply.code(404).send({ error: "no knowledge for number yet" });
    }
    return enrichKnowledgeForApi(runtime.store, knowledge);
  });

  app.get("/api/numbers/:destinationId/export/svg", async (req, reply) => {
    const { destinationId } = req.params as { destinationId: string };
    if (!runtime.store.getDestinationKnowledge) {
      return reply.code(501).send({ error: "knowledge not supported" });
    }
    let knowledge = await runtime.store.getDestinationKnowledge(destinationId);
    if (!knowledge) {
      knowledge = await backfillDestinationKnowledge(
        runtime.store,
        destinationId,
      );
    }
    if (!knowledge) {
      return reply.code(404).send({ error: "no knowledge for number yet" });
    }
    const enriched = await enrichKnowledgeForApi(runtime.store, knowledge);
    const svg = graphToSvg(enriched.tree.nodes, enriched.tree.edges);
    return reply.type("image/svg+xml").send(svg);
  });

  app.get("/api/numbers/:destinationId/report.pdf", async (req, reply) => {
    const { destinationId } = req.params as { destinationId: string };
    try {
      const pdf = await buildNumberPdfReport(runtime.store, destinationId);
      return reply
        .header(
          "Content-Disposition",
          `attachment; filename="magellan-number-${destinationId}.pdf"`,
        )
        .type("application/pdf")
        .send(pdf);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = message.includes("No knowledge") ? 404 : 500;
      return reply.code(code).send({ error: message });
    }
  });

  app.post("/api/numbers/backfill", async (_req, reply) => {
    const result = await backfillAllDestinationKnowledge(runtime.store);
    return reply.send(result);
  });

  app.post("/api/numbers/:destinationId/backfill", async (req, reply) => {
    const { destinationId } = req.params as { destinationId: string };
    const knowledge = await backfillDestinationKnowledge(
      runtime.store,
      destinationId,
    );
    if (!knowledge) {
      return reply.code(404).send({ error: "no runs for destination" });
    }
    return enrichKnowledgeForApi(runtime.store, knowledge);
  });

  app.post("/api/runs/:runId/merge-knowledge", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const knowledge = await mergeRunIntoDestinationKnowledge(
      runtime.store,
      runId,
    );
    if (!knowledge) {
      return reply.code(404).send({ error: "merge failed or run not found" });
    }
    return enrichKnowledgeForApi(runtime.store, knowledge);
  });

  app.post(
    "/api/destinations/:destinationId/baseline/clear",
    async (req, reply) => {
      const { destinationId } = req.params as { destinationId: string };
      const cleared =
        (await runtime.store.clearBaselineForDestination?.(destinationId)) ?? 0;
      return reply.send({ ok: true, cleared });
    },
  );

  app.post("/api/runs/:runId/mark-baseline", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    if (!runtime.store.markRunAsDestinationBaseline) {
      return reply.code(501).send({ error: "baseline pin not supported" });
    }
    const run = await runtime.store.markRunAsDestinationBaseline(runId);
    return reply.send(run);
  });

  app.get("/api/plans", async (req) => {
    const q = req.query as { destinationId?: string };
    return runtime.store.listPlans(
      q.destinationId ? { destinationId: q.destinationId } : undefined,
    );
  });

  app.post("/api/plans/generate", async (req, reply) => {
    const body = z.object({ runId: z.string().uuid() }).parse(req.body);
    const plan = await generateExplorationPlan({
      store: runtime.store,
      plannerAI: runtime.plannerAI,
      runId: body.runId,
    });
    return reply.code(201).send(plan);
  });

  app.patch("/api/plans/:planId", async (req, reply) => {
    const { planId } = req.params as { planId: string };
    const body = z
      .object({
        stepList: z.array(z.any()).optional(),
        proposedBranches: z.array(z.any()).optional(),
        status: z
          .enum(["draft", "approved", "queued", "consumed", "discarded"])
          .optional(),
      })
      .parse(req.body);
    const updated = await runtime.store.updatePlan(planId, body);
    return updated;
  });

  app.post("/api/plans/:planId/approve", async (req, reply) => {
    const { planId } = req.params as { planId: string };
    const updated = await runtime.store.updatePlan(planId, {
      status: "approved",
    });
    return updated;
  });

  app.post("/api/plans/:planId/queue", async (req, reply) => {
    const { planId } = req.params as { planId: string };
    const plan = await runtime.store.getPlan(planId);
    if (!plan) return reply.code(404).send({ error: "not found" });
    const e164 = plan.destinationId.replace(/^plus/, "+");
    const run = await orchestrator.startRun({
      destinationE164: e164,
      mode: "replay",
      sourcePlanId: plan.planId,
    });
    await runtime.store.updatePlan(planId, {
      status: "queued",
      queuedRunId: run.runId,
    });
    return { planId, run };
  });

  /** SSE live feed keyed by runId. */
  app.get("/api/runs/:runId/events", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": runtime.config.webOrigin,
    });

    const send = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    send("hello", { runId, ts: new Date().toISOString() });

    const unsub = runtime.queue.subscribeRun(runId, (message) => {
      send("queue", message);
    });

    const snapshotTimer = setInterval(async () => {
      const run = await runtime.store.getRun(runId);
      if (!run) return;
      const steps = await runtime.store.getStepsForRun(runId);
      send("snapshot", {
        run,
        currentStep: steps.find((s) => s.status === "active") ?? null,
        stepCount: steps.length,
      });
    }, 1000);

    req.raw.on("close", () => {
      unsub();
      clearInterval(snapshotTimer);
    });
  });
}
