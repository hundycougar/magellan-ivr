import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  InMemoryMessageQueue,
  loadAppConfig,
  type AppConfig,
  type DesktopAdapter,
  type EmbeddingsProvider,
  type HearingAdapter,
  type MessageQueue,
  type PlannerAI,
  type RunStore,
  type SemanticJudge,
} from "@magellan/core";
import {
  loadIvrMenuTree,
  SimulatedDesktopAdapter,
  SimulatedEmbeddings,
  SimulatedHearingAdapter,
  SimulatedPlannerAI,
  SimulatedSemanticJudge,
} from "@magellan/sim";
import { FileRunStore } from "../store/file-run-store.js";
import { WsDesktopBridgeAdapter } from "../adapters/streams/ws-desktop-bridge.js";
import { KvsTranscribeHearingAdapter } from "../adapters/kvs-transcribe/kvs-transcribe-hearing.js";
import { createBedrockAdapters } from "../adapters/bedrock/bedrock-ai.js";
import { PollyTtsAdapter } from "../adapters/tts/polly-tts.js";
import { createSpeechBackend } from "../adapters/tts/speech-backend.js";
import {
  AcxdDirectDesktopAdapter,
  resolveDefaultDesktopRoute,
  RoutingDesktopAdapter,
} from "../adapters/tts/acxd-direct-desktop.js";
import { ensureMagellanVirtualMic } from "../adapters/tts/virtual-mic.js";

export interface MagellanRuntime {
  config: AppConfig;
  queue: MessageQueue;
  store: RunStore;
  desktop: DesktopAdapter;
  hearing: HearingAdapter;
  plannerAI: PlannerAI;
  embeddings: EmbeddingsProvider;
  judge: SemanticJudge;
  /** Present in real mode so main can attach the Streams WebSocket bridge. */
  desktopBridge?: WsDesktopBridgeAdapter;
  /** Which AI/hearing backends are live vs still simulated. */
  backendNotes: string[];
  /** Bedrock client for recon classification (real mode only). */
  bedrockClient?: ReturnType<
    typeof createBedrockAdapters
  >["client"];
}

async function resolveIvrTreePath(configured: string): Promise<string> {
  const candidates = [
    path.resolve(configured),
    path.resolve(process.cwd(), configured),
    path.resolve(process.cwd(), "../sim/fixtures/sample-ivr-tree.json"),
    path.resolve(process.cwd(), "../../packages/sim/fixtures/sample-ivr-tree.json"),
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../sim/fixtures/sample-ivr-tree.json",
    ),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  throw new Error(
    `Could not find IVR tree. Tried: ${candidates.join(", ")}. Set MAGELLAN_SIM_IVR_TREE.`,
  );
}

function defaultCcpUrl(config: AppConfig): string {
  return (
    config.connect.ccpUrl ||
    `https://${config.connect.instanceAlias}.my.connect.aws/ccp-v2/`
  );
}

/**
 * Wire simulation (default) or real adapters.
 * Real mode prioritizes Streams desktop; Bedrock/KVS stay optional until
 * credentials and wiring exist (fall back to simulated AI / stub hearing).
 */
export async function createRuntime(
  overrides: Partial<AppConfig> = {},
): Promise<MagellanRuntime> {
  const config = loadAppConfig(overrides);
  const queue = new InMemoryMessageQueue();
  const store = new FileRunStore(path.resolve(config.dataDir));
  const backendNotes: string[] = [];

  if (config.mode === "real") {
    const ccpUrl = defaultCcpUrl(config);
    const tts = new PollyTtsAdapter({ region: config.connect.region });
    const speech = createSpeechBackend({
      kind: config.speechBackend,
      tts,
      acxd: {
        ...config.acxdSpeech,
        instanceId: process.env.CONNECT_INSTANCE_ID ?? "",
        region: config.connect.region,
        queueId: process.env.MAGELLAN_ACXD_SOVC_QUEUE_ID ?? "",
        outboundCallerIdNumber:
          process.env.MAGELLAN_ACXD_OUTBOUND_CALLER_ID ?? "",
      },
    });
    if (config.speechBackend === "mic") {
      try {
        await ensureMagellanVirtualMic();
        backendNotes.push("tts-mic=PipeWire MagellanTTS null sink");
      } catch (err) {
        backendNotes.push(
          `tts-mic=unavailable (${err instanceof Error ? err.message : String(err)})`,
        );
      }
      backendNotes.push("speech=mic Amazon Polly (Joanna) → MagellanTTS");
    } else if (config.speechBackend === "acxd-conference") {
      const armed =
        config.acxdSpeech.wired &&
        Boolean(
          config.acxdSpeech.speakEndpointE164 ||
            config.acxdSpeech.speakQuickConnectArn,
        );
      backendNotes.push(
        armed
          ? `speech=acxd-conference wired endpoint=${config.acxdSpeech.speakEndpointE164 || "(qc)"}`
          : "speech=acxd-conference skeleton (not wired; set MAGELLAN_ACXD_SPEECH_WIRED=1 + Speak DID/QC)",
      );
    } else {
      const armed =
        config.acxdSpeech.wired && Boolean(config.acxdSpeech.speakFlowId);
      backendNotes.push(
        armed
          ? `speech=acxd-direct wired flow=${config.acxdSpeech.speakFlowId}`
          : "speech=acxd-direct skeleton (not wired; set MAGELLAN_ACXD_SPEECH_WIRED=1 + SPEAK_FLOW_ID)",
      );
    }
    const acxdCfg = {
      ...config.acxdSpeech,
      instanceId: process.env.CONNECT_INSTANCE_ID ?? "",
      region: config.connect.region,
      queueId: process.env.MAGELLAN_ACXD_SOVC_QUEUE_ID ?? "",
      outboundCallerIdNumber:
        process.env.MAGELLAN_ACXD_OUTBOUND_CALLER_ID ?? "",
    };

    const desktopBridge = new WsDesktopBridgeAdapter({
      timing: config.timing,
      connect: {
        ccpUrl,
        region: config.connect.region,
        instanceAlias: config.connect.instanceAlias,
        approvedOrigin: config.connect.approvedOrigin,
      },
      speech,
    });
    const acxdDirectDesktop = new AcxdDirectDesktopAdapter({ acxd: acxdCfg });
    const desktopRoute = resolveDefaultDesktopRoute(config.speechBackend);
    const desktop = new RoutingDesktopAdapter(
      desktopBridge,
      acxdDirectDesktop,
      desktopRoute,
    );
    backendNotes.push(
      desktopRoute === "direct"
        ? "desktop=RoutingDesktop default acxd-direct (SOVC; CCP optional)"
        : "desktop=RoutingDesktop default Streams CCP (acxd-direct selectable per run)",
    );

    const hearing = new KvsTranscribeHearingAdapter(
      config.timing,
      config.connect.region,
    );
    backendNotes.push(
      "hearing=KvsTranscribeHearingAdapter (Connect-assigned MediaStreams.Customer.Audio → KVS → Transcribe; needs Start media streaming on outbound path)",
    );

    // Start/stop hearing from call_state (Streams CCP or acxd-direct SOVC).
    const hearingStarted = new Set<string>();
    desktop.onEvent(async (event) => {
      if (event.name !== "call_state") return;
      const payload = event.payload as {
        state?: string;
        contactId?: string;
      };
      const contactId =
        event.contactId ?? payload.contactId ?? undefined;
      const state = payload.state ?? "";
      if (
        (state === "early_media" || state === "connected") &&
        contactId &&
        !hearingStarted.has(event.runId)
      ) {
        hearingStarted.add(event.runId);
        await hearing.startForContact({
          runId: event.runId,
          contactId,
          sessionId: desktop.sessionId,
        });
      }
      if (state === "ended" || state === "error") {
        hearingStarted.delete(event.runId);
        await hearing.stopForContact(event.runId);
      }
    });

    // Defaults: Ergo us.amazon.ergo-1.0 (planner/judge) + Titan v2 embeddings.
    // Override via BEDROCK_*_MODEL_ID. Live invokes need AWS creds (not required for unit tests).
    const bedrock = createBedrockAdapters(config.bedrock);
    const plannerAI: PlannerAI = bedrock.plannerAI;
    const embeddings: EmbeddingsProvider = bedrock.embeddings;
    const judge: SemanticJudge = bedrock.judge;
    backendNotes.push(
      `ai=Bedrock planner/judge=${config.bedrock.plannerModelId}/${config.bedrock.judgeModelId} embed=${config.bedrock.embeddingModelId} (live validation pending without credentials in CI)`,
    );
    backendNotes.push(
      `speechBackendDefault=${config.speechBackend} (override per run via Start tab / CreateRunRequest.speechBackend)`,
    );

    return {
      config: {
        ...config,
        connect: { ...config.connect, ccpUrl },
      },
      queue,
      store,
      desktop,
      hearing,
      plannerAI,
      embeddings,
      judge,
      desktopBridge,
      backendNotes,
      bedrockClient: bedrock.client,
    };
  }

  const tree = await loadIvrMenuTree(
    await resolveIvrTreePath(config.simIvrTreePath),
  );
  const desktop = new SimulatedDesktopAdapter(config.timing);
  const hearing = new SimulatedHearingAdapter(tree, config.timing);

  desktop.wire({
    onDialed: async (runId, contactId) => {
      await hearing.startForContact({
        runId,
        contactId,
        sessionId: desktop.sessionId,
      });
    },
    onDigits: async (runId, digits) => {
      await hearing.notifyDigits?.(runId, digits);
    },
    onSpeech: async (runId, text) => {
      await hearing.notifySpeech?.(runId, text);
    },
    onHungup: async (runId) => {
      await hearing.stopForContact(runId);
    },
  });

  backendNotes.push(
    "desktop=sim",
    "hearing=sim IVR",
    "ai=sim",
  );

  return {
    config,
    queue,
    store,
    desktop,
    hearing,
    plannerAI: new SimulatedPlannerAI(),
    embeddings: new SimulatedEmbeddings(),
    judge: new SimulatedSemanticJudge(),
    backendNotes,
  };
}
