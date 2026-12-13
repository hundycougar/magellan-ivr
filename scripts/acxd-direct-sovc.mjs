#!/usr/bin/env node
/**
 * Kick off Magellan Speak without an agent desktop.
 *
 * CLI:
 *   node scripts/acxd-direct-sovc.mjs \
 *     --phrase reservations \
 *     --dest +15555550100
 *
 * Lambda:
 *   export { handler } from this file (or zip + set handler to
 *   acxd-direct-sovc.handler). Event body:
 *   { phrase, destinationE164?, contactFlowId?, queueId?, sourcePhoneNumber?,
 *     attributes? }
 *
 * Env (defaults match Magellan-Speak on your-alias):
 *   CONNECT_INSTANCE_ID, MAGELLAN_ACXD_SPEAK_FLOW_ID,
 *   MAGELLAN_ACXD_SOVC_QUEUE_ID, MAGELLAN_ACXD_OUTBOUND_CALLER_ID,
 *   MAGELLAN_ACXD_DIRECT_DESTINATION_E164, AWS_REGION
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Resolve AWS SDK from packages/server (repo root scripts/ has no deps).
const require = createRequire(
  join(dirname(fileURLToPath(import.meta.url)), "../packages/server/package.json"),
);
const {
  ConnectClient,
  StartOutboundVoiceContactCommand,
} = require("@aws-sdk/client-connect");

const DEFAULTS = {
  instanceId: "",
  contactFlowId: "", // Magellan-Speak-Outbound
  queueId: "", // BasicQueue
  sourcePhoneNumber: "",
  region: "us-east-1",
};

function env(name, fallback = "") {
  return (process.env[name] ?? fallback).trim();
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--phrase" || a === "-p") out.phrase = argv[++i];
    else if (a === "--dest" || a === "-d") out.destinationE164 = argv[++i];
    else if (a === "--flow") out.contactFlowId = argv[++i];
    else if (a === "--queue") out.queueId = argv[++i];
    else if (a === "--source") out.sourcePhoneNumber = argv[++i];
    else if (a === "--instance") out.instanceId = argv[++i];
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

export async function startMagellanSpeakContact(input = {}) {
  const instanceId =
    input.instanceId ||
    env("CONNECT_INSTANCE_ID", DEFAULTS.instanceId);
  const contactFlowId =
    input.contactFlowId ||
    env("MAGELLAN_ACXD_SPEAK_FLOW_ID", DEFAULTS.contactFlowId);
  const queueId =
    input.queueId || env("MAGELLAN_ACXD_SOVC_QUEUE_ID", DEFAULTS.queueId);
  const destinationE164 =
    input.destinationE164 || env("MAGELLAN_ACXD_DIRECT_DESTINATION_E164");
  const sourcePhoneNumber =
    input.sourcePhoneNumber ||
    env("MAGELLAN_ACXD_OUTBOUND_CALLER_ID", DEFAULTS.sourcePhoneNumber);
  const phrase = String(input.phrase ?? "").replace(/\s+/g, " ").trim();
  const region =
    input.region ||
    env("AWS_REGION") ||
    env("CONNECT_REGION", DEFAULTS.region);

  if (!phrase) throw new Error("phrase is required");
  if (!destinationE164?.startsWith("+")) {
    throw new Error("destinationE164 must be E.164 (e.g. +15555550100)");
  }
  if (!instanceId || !contactFlowId || !queueId) {
    throw new Error("instanceId, contactFlowId, and queueId are required");
  }

  const client = new ConnectClient({ region });
  // Outbound loop speaks only when magellanPendingSay=1. One-shot CLI/Lambda
  // smokes must release the latch here; multi-turn dial() leaves it 0 until speak().
  const attributes = {
    magellanSayPhrase: phrase.slice(0, 500),
    magellanSayStepId: String(input.stepId ?? "sovc-trigger"),
    magellanSayRunId: String(input.runId ?? `sovc-${Date.now()}`),
    magellanPendingSay: "1",
    magellanHangup: "0",
    ...(input.attributes && typeof input.attributes === "object"
      ? input.attributes
      : {}),
  };

  const resp = await client.send(
    new StartOutboundVoiceContactCommand({
      InstanceId: instanceId,
      ContactFlowId: contactFlowId,
      DestinationPhoneNumber: destinationE164,
      QueueId: queueId,
      SourcePhoneNumber: sourcePhoneNumber || undefined,
      Attributes: attributes,
    }),
  );

  return {
    contactId: resp.ContactId,
    instanceId,
    contactFlowId,
    queueId,
    destinationE164,
    sourcePhoneNumber: sourcePhoneNumber || null,
    phrase: attributes.magellanSayPhrase,
    region,
  };
}

/** AWS Lambda entry — same payload as CLI flags. */
export async function handler(event = {}) {
  const body =
    typeof event.body === "string" ? JSON.parse(event.body) : event.body || event;
  const result = await startMagellanSpeakContact(body);
  return {
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(result),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`Usage: node scripts/acxd-direct-sovc.mjs --phrase TEXT --dest +E164
Env defaults: CONNECT_INSTANCE_ID, MAGELLAN_ACXD_SPEAK_FLOW_ID,
  MAGELLAN_ACXD_SOVC_QUEUE_ID, MAGELLAN_ACXD_OUTBOUND_CALLER_ID,
  MAGELLAN_ACXD_DIRECT_DESTINATION_E164`);
    process.exit(0);
  }
  const result = await startMagellanSpeakContact(args);
  console.log(JSON.stringify(result, null, 2));
}

const isDirect =
  process.argv[1] &&
  (process.argv[1].endsWith("acxd-direct-sovc.mjs") ||
    process.argv[1].endsWith("acxd-direct-sovc.js"));
if (isDirect) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
