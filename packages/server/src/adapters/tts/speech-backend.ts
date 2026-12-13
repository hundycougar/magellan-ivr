import {
  ConnectClient,
  StartOutboundVoiceContactCommand,
  UpdateContactAttributesCommand,
} from "@aws-sdk/client-connect";
import type { TtsAdapter } from "./polly-tts.js";
import { ensureMagellanVirtualMic, playWavToMagellanSink } from "./virtual-mic.js";

export type SpeechBackendKind = "mic" | "acxd-conference" | "acxd-direct";

export interface SpeakInput {
  runId: string;
  contactId: string | null;
  text: string;
  stepId: string;
}

export interface SpeakResult {
  durationHintMs: number;
  backend: SpeechBackendKind;
  /** Set by acxd-direct after StartOutboundVoiceContact. */
  contactId?: string;
}

/**
 * Pluggable speech send path for DesktopAdapter.speak / say steps.
 * - mic: Polly → MagellanTTS virtual mic (default, PR 9)
 * - acxd-conference: Streams addConnection + conference Speak leg
 * - acxd-direct: StartOutboundVoiceContact → Speak outbound flow
 */
export interface SpeechBackend {
  readonly kind: SpeechBackendKind;
  speak(input: SpeakInput): Promise<SpeakResult>;
}

/** Default: synthesize with Polly (or stub) and play into MagellanTTS sink. */
export class MicSpeechBackend implements SpeechBackend {
  readonly kind = "mic" as const;

  constructor(private readonly tts: TtsAdapter) {}

  async speak(input: SpeakInput): Promise<SpeakResult> {
    const cleaned = input.text.replace(/\s+/g, " ").trim();
    if (!cleaned) throw new Error("mic speech: empty text");
    try {
      await ensureMagellanVirtualMic();
    } catch (err) {
      console.warn("[speech:mic] virtual mic setup failed", err);
    }
    const result = await this.tts.speak(cleaned);
    return { durationHintMs: result.durationHintMs, backend: "mic" };
  }
}

export interface AcxdSpeechConfig {
  workspaceId: string;
  applicationId: string;
  alias: string;
  speakFlowId: string;
  /** E.164 DID for conference addConnection (shape A). */
  speakEndpointE164: string;
  /** Optional quick-connect ARN alternative for shape A. */
  speakQuickConnectArn: string;
  /**
   * Explicit arming flag — even with IDs set, Magellan will not call Connect
   * speak APIs until MAGELLAN_ACXD_SPEECH_WIRED=1 after operator approvals.
   */
  wired: boolean;
  instanceId?: string;
  region?: string;
  /** Source phone for SOVC (optional; Connect uses queue default). */
  outboundCallerIdNumber?: string;
  /** Queue for SOVC / conference context. */
  queueId?: string;
}

export type ConferenceSpeakFn = (input: {
  runId: string;
  contactId: string;
  text: string;
  stepId: string;
  speakEndpointE164: string;
  speakQuickConnectArn: string;
}) => Promise<void>;

function notWiredMessage(
  kind: "acxd-conference" | "acxd-direct",
  text: string,
  input: SpeakInput,
): string {
  const approvals =
    kind === "acxd-conference"
      ? "(1) Magellan Speak ACXD app, (2) Speak DID/QC + inbound flow with Agentic CX, " +
        "(3) multiparty conference enabled, (4) smoke that remote IVR hears conference TTS"
      : "(1) Magellan Explorer/Speak ACXD app, (2) SOVC outbound flow Set voice→Agentic CX, " +
        "(3) smoke on owned speech IVR (no mid-call DTMF)";
  return (
    `${kind} speech backend is selected but not wired. ` +
    `the operator must approve: ${approvals}. ` +
    `See docs/acxd-speech-backend-design.md. ` +
    `Would have spoken "${text}" for run=${input.runId} step=${input.stepId}.`
  );
}

function estimateSpeakMs(text: string): number {
  // Conference setup overhead + rough TTS timing.
  return Math.min(45_000, 6_000 + Math.ceil(text.length * 70));
}

/**
 * Shape A: conference Magellan Speak as third party (DID or QC).
 * Play-prompt TTS until Magellan-Speak ACXD app exists; same conference path.
 */
export class AcxdConferenceSpeechBackend implements SpeechBackend {
  readonly kind = "acxd-conference" as const;
  private conferenceSpeak: ConferenceSpeakFn | null = null;
  private connect: ConnectClient | null = null;

  constructor(private readonly config: AcxdSpeechConfig) {}

  private getConnect(): ConnectClient {
    if (!this.connect) {
      const region =
        this.config.region ||
        process.env.AWS_REGION ||
        process.env.CONNECT_REGION ||
        "us-east-1";
      this.connect = new ConnectClient({ region });
    }
    return this.connect;
  }

  setConferenceSpeak(fn: ConferenceSpeakFn): void {
    this.conferenceSpeak = fn;
  }

  async speak(input: SpeakInput): Promise<SpeakResult> {
    const cleaned = input.text.replace(/\s+/g, " ").trim().slice(0, 500);
    if (!cleaned) throw new Error("acxd-conference speech: empty text");

    if (!this.config.wired) {
      throw new Error(notWiredMessage("acxd-conference", cleaned, input));
    }
    if (!input.contactId) {
      throw new Error("acxd-conference speech requires an active contactId");
    }
    if (!this.config.speakEndpointE164 && !this.config.speakQuickConnectArn) {
      throw new Error(
        "acxd-conference needs MAGELLAN_ACXD_SPEAK_ENDPOINT_E164 or QUICK_CONNECT_ARN",
      );
    }
    if (!this.conferenceSpeak) {
      throw new Error(
        "acxd-conference wired but Streams conference_speak handler is not attached",
      );
    }

    const instanceId =
      this.config.instanceId?.trim() ||
      process.env.CONNECT_INSTANCE_ID?.trim() ||
      "";
    if (instanceId) {
      try {
        await this.getConnect().send(
          new UpdateContactAttributesCommand({
            InstanceId: instanceId,
            InitialContactId: input.contactId,
            Attributes: {
              magellanSayPhrase: cleaned,
              magellanSayStepId: input.stepId,
              magellanSayRunId: input.runId,
            },
          }),
        );
      } catch (err) {
        console.warn(
          "[speech:acxd-conference] UpdateContactAttributes failed",
          err,
        );
      }
    }

    await this.conferenceSpeak({
      runId: input.runId,
      contactId: input.contactId,
      text: cleaned,
      stepId: input.stepId,
      speakEndpointE164: this.config.speakEndpointE164,
      speakQuickConnectArn: this.config.speakQuickConnectArn,
    });

    return {
      durationHintMs: estimateSpeakMs(cleaned),
      backend: "acxd-conference",
    };
  }
}

/**
 * Shape B: no agent desktop — StartOutboundVoiceContact → Magellan-Speak-Outbound
 * (recording/Contact Lens → media streaming → MessageParticipant Polly TTS of
 * magellanSayPhrase → disconnect / pending-say loop). Same SOVC call can also
 * be kicked from CLI/Lambda via scripts/acxd-direct-sovc.mjs.
 */
export class AcxdDirectSpeechBackend implements SpeechBackend {
  readonly kind = "acxd-direct" as const;
  private connect: ConnectClient | null = null;

  constructor(private readonly config: AcxdSpeechConfig) {}

  private getConnect(): ConnectClient {
    if (!this.connect) {
      const region =
        this.config.region ||
        process.env.AWS_REGION ||
        process.env.CONNECT_REGION ||
        "us-east-1";
      this.connect = new ConnectClient({ region });
    }
    return this.connect;
  }

  async speak(input: SpeakInput): Promise<SpeakResult> {
    const cleaned = input.text.replace(/\s+/g, " ").trim().slice(0, 500);
    if (!cleaned) throw new Error("acxd-direct speech: empty text");

    if (!this.config.wired) {
      throw new Error(notWiredMessage("acxd-direct", cleaned, input));
    }
    if (!this.config.speakFlowId) {
      throw new Error("acxd-direct needs MAGELLAN_ACXD_SPEAK_FLOW_ID (outbound flow)");
    }
    const instanceId =
      this.config.instanceId?.trim() ||
      process.env.CONNECT_INSTANCE_ID?.trim() ||
      "";
    if (!instanceId) {
      throw new Error("acxd-direct needs CONNECT_INSTANCE_ID");
    }
    const destination =
      process.env.MAGELLAN_ACXD_DIRECT_DESTINATION_E164?.trim() || "";
    if (!destination.startsWith("+")) {
      throw new Error(
        "acxd-direct needs MAGELLAN_ACXD_DIRECT_DESTINATION_E164 (remote IVR under test)",
      );
    }

    const queueId =
      this.config.queueId?.trim() ||
      process.env.MAGELLAN_ACXD_SOVC_QUEUE_ID?.trim() ||
      undefined;
    if (!queueId) {
      throw new Error(
        "acxd-direct needs MAGELLAN_ACXD_SOVC_QUEUE_ID (or AcxdSpeechConfig.queueId)",
      );
    }

    const sourcePhone =
      this.config.outboundCallerIdNumber?.trim() ||
      process.env.MAGELLAN_ACXD_OUTBOUND_CALLER_ID?.trim() ||
      undefined;

    const resp = await this.getConnect().send(
      new StartOutboundVoiceContactCommand({
        InstanceId: instanceId,
        ContactFlowId: this.config.speakFlowId,
        DestinationPhoneNumber: destination,
        QueueId: queueId,
        Attributes: {
          magellanSayPhrase: cleaned,
          magellanSayStepId: input.stepId,
          magellanSayRunId: input.runId,
          magellanPendingSay: "1",
          magellanHangup: "0",
        },
        SourcePhoneNumber: sourcePhone,
      }),
    );

    const contactId = resp.ContactId?.trim() || undefined;
    console.info(
      `[speech:acxd-direct] SOVC started contactId=${contactId ?? "(none)"} dest=${destination}`,
    );

    return {
      durationHintMs: estimateSpeakMs(cleaned),
      backend: "acxd-direct",
      contactId,
    };
  }
}

/** @deprecated alias kept in parse only — prefer acxd-conference */
export type LegacyAcxdKind = "acxd";

export function parseSpeechBackendKind(
  raw: string | undefined,
): SpeechBackendKind {
  const v = (raw ?? "mic").trim().toLowerCase();
  if (v === "acxd-conference" || v === "acxd") return "acxd-conference";
  if (v === "acxd-direct") return "acxd-direct";
  if (v === "mic" || v === "" || v === "polly" || v === "virtual-mic") {
    return "mic";
  }
  throw new Error(
    `Invalid MAGELLAN_SPEECH_BACKEND="${raw}" (expected mic|acxd-conference|acxd-direct)`,
  );
}

function resolveAcxdConfig(partial?: Partial<AcxdSpeechConfig>): AcxdSpeechConfig {
  return {
    workspaceId: partial?.workspaceId?.trim() ?? "",
    applicationId: partial?.applicationId?.trim() ?? "",
    alias: partial?.alias?.trim() || "lab",
    speakFlowId: partial?.speakFlowId?.trim() ?? "",
    speakEndpointE164: partial?.speakEndpointE164?.trim() ?? "",
    speakQuickConnectArn: partial?.speakQuickConnectArn?.trim() ?? "",
    wired: Boolean(partial?.wired),
    instanceId: partial?.instanceId?.trim() ?? "",
    region: partial?.region?.trim() ?? "",
    outboundCallerIdNumber: partial?.outboundCallerIdNumber?.trim() ?? "",
    queueId: partial?.queueId?.trim() ?? "",
  };
}

function isArmed(kind: SpeechBackendKind, cfg: AcxdSpeechConfig): boolean {
  if (!cfg.wired) return false;
  if (kind === "acxd-direct") return Boolean(cfg.speakFlowId);
  // Conference: endpoint or QC is enough (Play-prompt path works without ACXD app IDs).
  return Boolean(cfg.speakEndpointE164 || cfg.speakQuickConnectArn);
}

/** Build backend from env-ish config. Never publishes Connect resources. */
export function createSpeechBackend(opts: {
  kind: SpeechBackendKind;
  tts: TtsAdapter;
  acxd?: Partial<AcxdSpeechConfig>;
}): SpeechBackend {
  if (opts.kind === "mic") return new MicSpeechBackend(opts.tts);
  const cfg = resolveAcxdConfig(opts.acxd);
  const armed = { ...cfg, wired: isArmed(opts.kind, cfg) };
  if (opts.kind === "acxd-direct") {
    return new AcxdDirectSpeechBackend(armed);
  }
  return new AcxdConferenceSpeechBackend(armed);
}

export { playWavToMagellanSink };
