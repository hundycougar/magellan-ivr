/**
 * Smoke the simulation wiring: boot runtime, dial fake IVR, send one digit, hang up.
 * Full planner loop lands in a follow-up PR.
 */
import { makeEnvelope } from "@magellan/core";
import { createRuntime } from "../runtime/create-runtime.js";

async function main(): Promise<void> {
  const runtime = await createRuntime({
    dataDir: "./data/demo-run",
  });

  const events: string[] = [];
  runtime.desktop.onEvent((e) => {
    events.push(`${e.direction}:${e.name}`);
  });
  runtime.hearing.onEvent((e) => {
    events.push(`${e.direction}:${e.name}`);
  });

  await runtime.desktop.start();
  const runId = "demo-run";
  await runtime.queue.publish(
    makeEnvelope({
      runId,
      sessionId: runtime.desktop.sessionId,
      direction: "command",
      name: "dial",
      payload: { destinationE164: "+15555550100" },
    }),
  );
  await runtime.desktop.dial(runId, "+15555550100");
  // Allow first prompt to finish
  await new Promise((r) => setTimeout(r, 2000));
  await runtime.desktop.sendDigits(runId, "1", "step-demo-1");
  await new Promise((r) => setTimeout(r, 2000));
  await runtime.desktop.hangup(runId, "demo complete");

  console.log("Simulation demo events:");
  for (const e of events) console.log(" -", e);
  console.log("OK: simulation desktop + hearing wired without AWS credentials.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
