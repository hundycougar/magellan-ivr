import Fastify from "fastify";
import cors from "@fastify/cors";
import { createRuntime } from "./runtime/create-runtime.js";
import { RunOrchestrator } from "./planner/orchestrator.js";
import { registerRoutes } from "./api/routes.js";
import { backfillAllDestinationKnowledge } from "./knowledge/destination-knowledge.js";
import { reapStaleRuns } from "./runtime/reap-stale-runs.js";

async function main(): Promise<void> {
  const runtime = await createRuntime();
  const orchestrator = new RunOrchestrator({
    store: runtime.store,
    queue: runtime.queue,
    desktop: runtime.desktop,
    hearing: runtime.hearing,
    plannerAI: runtime.plannerAI,
    embeddings: runtime.embeddings,
    judge: runtime.judge,
    timing: runtime.config.timing,
    bedrockClient: runtime.bedrockClient ?? null,
    bedrockConfig: runtime.config.bedrock,
  });
  orchestrator.wireAdapters();

  const app = Fastify({ logger: true });
  await app.register(cors, {
    origin: true,
  });
  await registerRoutes(app, runtime, orchestrator);

  await app.listen({ port: runtime.config.port, host: "0.0.0.0" });

  // Boot reaper: maxRuntime timers die with the process; store can stay "running".
  void reapStaleRuns(runtime.store)
    .then((r) => {
      if (r.reaped > 0) {
        app.log.warn(
          { reaped: r.reaped, runIds: r.runIds.map((id) => id.slice(0, 8)) },
          "reaped stale running runs on boot",
        );
      }
    })
    .catch((err) => app.log.warn({ err }, "stale-run reaper failed"));

  // Periodic staleness pass (every 60s) for zombies that outlive maxRuntime.
  setInterval(() => {
    void reapStaleRuns(runtime.store)
      .then((r) => {
        if (r.reaped > 0) {
          app.log.warn(
            { reaped: r.reaped, runIds: r.runIds.map((id) => id.slice(0, 8)) },
            "reaped stale running runs (interval)",
          );
        }
      })
      .catch((err) => app.log.warn({ err }, "stale-run reaper interval failed"));
  }, 60_000).unref();

  // Best-effort: rebuild per-number knowledge from existing runs (idempotent).
  void backfillAllDestinationKnowledge(runtime.store)
    .then((r) =>
      app.log.info(
        { destinations: r.count },
        "destination knowledge backfill complete",
      ),
    )
    .catch((err) =>
      app.log.warn({ err }, "destination knowledge backfill failed"),
    );

  if (runtime.desktopBridge) {
    runtime.desktopBridge.attachToHttpServer(app.server, "/ws/desktop");
    app.log.info(
      {
        ccpUrl: runtime.config.connect.ccpUrl,
        approvedOrigin: runtime.config.connect.approvedOrigin,
        backends: runtime.backendNotes,
      },
      "Streams desktop bridge on /ws/desktop (open @magellan/streams-ccp)",
    );
  } else {
    await runtime.desktop.start();
    app.log.info({ backends: runtime.backendNotes }, "simulation desktop ready");
  }

  app.log.info(
    `Magellan API on :${runtime.config.port} mode=${runtime.config.mode}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
