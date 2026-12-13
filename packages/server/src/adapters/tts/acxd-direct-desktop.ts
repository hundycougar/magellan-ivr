import {
  ConnectClient,
  DescribeContactCommand,
  GetContactAttributesCommand,
  StartOutboundVoiceContactCommand,
  StopContactCommand,
  UpdateContactAttributesCommand,
} from "@aws-sdk/client-connect";
import {
  makeEnvelope,
  newId,
  type DesktopAdapter,
  type DesktopEventHandler,
} from "@magellan/core";
import type { AcxdSpeechConfig, SpeechBackend } from "./speech-backend.js";

export interface AcxdDirectDesktopOptions {
  acxd: AcxdSpeechConfig;
  /** Destination override env is still honored when dial omits nothing — dial always passes E.164. */
  defaultDestinationE164?: string;
}

/**
 * No softphone / Streams CCP: dial via StartOutboundVoiceContact into
 * Magellan-Speak-Outbound (media streaming + pending-say loop + MessageParticipant
 * Polly TTS of magellanSayPhrase). Hearing attaches from emitted call_state +
 * contactId (KVS path).
 */
export class AcxdDirectDesktopAdapter implements DesktopAdapter {
  readonly sessionId: string;
  private readonly handlers = new Set<DesktopEventHandler>();
  private readonly contactByRun = new Map<string, string>();
  /** Runs with speak() awaiting pending-say clear — hangup waits so TTS finishes. */
  private readonly speakInFlight = new Set<string>();
  private connect: ConnectClient | null = null;
  private ready = true;

  constructor(
    private readonly options: AcxdDirectDesktopOptions,
    sessionId?: string,
  ) {
    this.sessionId = sessionId ?? newId();
  }

  private getConnect(): ConnectClient {
    if (!this.connect) {
      const region =
        this.options.acxd.region ||
        process.env.AWS_REGION ||
        process.env.CONNECT_REGION ||
        "us-east-1";
      this.connect = new ConnectClient({ region });
    }
    return this.connect;
  }

  private instanceId(): string {
    return (
      this.options.acxd.instanceId?.trim() ||
      process.env.CONNECT_INSTANCE_ID?.trim() ||
      ""
    );
  }

  onEvent(handler: DesktopEventHandler): void {
    this.handlers.add(handler);
  }

  isReady(): boolean {
    return this.ready;
  }

  async start(): Promise<void> {
    this.ready = true;
    await this.emit(
      makeEnvelope({
        runId: "system",
        sessionId: this.sessionId,
        direction: "event",
        name: "desktop_ready",
        payload: {
          sessionId: this.sessionId,
          agentUser: "acxd-direct",
        },
      }),
    );
  }

  async stop(): Promise<void> {
    this.ready = false;
  }

  async dial(
    runId: string,
    destinationE164: string,
    _queueArn?: string,
  ): Promise<void> {
    const cfg = this.options.acxd;
    if (!cfg.wired) {
      throw new Error(
        "acxd-direct dial: MAGELLAN_ACXD_SPEECH_WIRED=1 required",
      );
    }
    const instanceId = this.instanceId();
    const flowId = cfg.speakFlowId?.trim() || "";
    const queueId =
      cfg.queueId?.trim() ||
      process.env.MAGELLAN_ACXD_SOVC_QUEUE_ID?.trim() ||
      "";
    if (!instanceId || !flowId || !queueId) {
      throw new Error(
        "acxd-direct dial needs CONNECT_INSTANCE_ID, MAGELLAN_ACXD_SPEAK_FLOW_ID, MAGELLAN_ACXD_SOVC_QUEUE_ID",
      );
    }
    if (!destinationE164.startsWith("+")) {
      throw new Error(`acxd-direct dial: invalid destination ${destinationE164}`);
    }

    const sourcePhone =
      cfg.outboundCallerIdNumber?.trim() ||
      process.env.MAGELLAN_ACXD_OUTBOUND_CALLER_ID?.trim() ||
      undefined;

    await this.emitCallState(runId, null, "dialing");

    const resp = await this.getConnect().send(
      new StartOutboundVoiceContactCommand({
        InstanceId: instanceId,
        ContactFlowId: flowId,
        DestinationPhoneNumber: destinationE164,
        QueueId: queueId,
        SourcePhoneNumber: sourcePhone,
        Attributes: {
          magellanPendingSay: "0",
          magellanHangup: "0",
          magellanSayPhrase: "",
          magellanSayRunId: runId,
        },
      }),
    );
    const contactId = resp.ContactId?.trim();
    if (!contactId) {
      throw new Error("acxd-direct dial: SOVC returned no ContactId");
    }
    this.contactByRun.set(runId, contactId);
    console.info(
      `[acxd-direct] dialed run=${runId} contactId=${contactId} dest=${destinationE164}`,
    );

    await this.emitCallState(runId, contactId, "early_media");
    const connected = await this.waitUntilConnected(instanceId, contactId);
    await this.emitCallState(
      runId,
      contactId,
      connected ? "connected" : "early_media",
    );
  }

  async speak(
    runId: string,
    text: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void> {
    const cleaned = text.replace(/\s+/g, " ").trim().slice(0, 500);
    if (!cleaned) throw new Error("acxd-direct speak: empty text");
    const contactId = this.contactByRun.get(runId);
    if (!contactId) {
      throw new Error("acxd-direct speak: no active contact (dial first)");
    }
    const instanceId = this.instanceId();
    this.speakInFlight.add(runId);

    try {
      await this.emit(
        makeEnvelope({
          runId,
          sessionId: this.sessionId,
          contactId,
          direction: "event",
          name: "say_started",
          payload: { text: cleaned, stepId },
        }),
      );

      // Stage phrase first with pending=0 so the Outbound loop cannot barge
      // early. Orchestrator must only call speak() after ready-to-speak.
      await this.getConnect().send(
        new UpdateContactAttributesCommand({
          InstanceId: instanceId,
          InitialContactId: contactId,
          Attributes: {
            magellanSayPhrase: cleaned,
            magellanSayStepId: stepId,
            magellanSayRunId: runId,
            magellanPendingSay: "0",
          },
        }),
      );

      // Release latch — MessageParticipant plays magellanSayPhrase on next loop cycle.
      await this.getConnect().send(
        new UpdateContactAttributesCommand({
          InstanceId: instanceId,
          InitialContactId: contactId,
          Attributes: {
            magellanPendingSay: "1",
          },
        }),
      );

      // Magellan-Speak-Outbound polls every ~2s; wait until latch clears or timeout.
      const ok = await this.waitUntilSayCleared(instanceId, contactId, 90_000);
      if (!ok) {
        console.warn(
          `[acxd-direct] speak latch not cleared for contact=${contactId}; continuing after estimate`,
        );
        await sleep(Math.min(20_000, 4_000 + cleaned.length * 60));
      }

      const gap = gapAfterMs ?? 0;
      if (gap > 0) await sleep(gap);

      await this.emit(
        makeEnvelope({
          runId,
          sessionId: this.sessionId,
          contactId,
          direction: "event",
          name: "say_finished",
          payload: { text: cleaned, stepId },
        }),
      );
    } finally {
      this.speakInFlight.delete(runId);
    }
  }

  async sendDigits(
    _runId: string,
    digits: string,
    _stepId: string,
    _gapAfterMs?: number,
  ): Promise<void> {
    throw new Error(
      `acxd-direct cannot send DTMF "${digits}" (no softphone). Use mic/conference or speech-only menus.`,
    );
  }

  async hangup(runId: string, reason?: string): Promise<void> {
    const contactId = this.contactByRun.get(runId);
    const instanceId = this.instanceId();
    // Let in-flight MessageParticipant finish so the phrase reaches the IVR
    // and IVR recording — earlier crawl contacts lost Magellan audio when
    // StopContact raced Agentic CX / TTS mid-utterance. Wait on the local
    // speakInFlight flag (not only pending) so we don't StopContact before
    // speak() has even released the latch.
    if (this.speakInFlight.has(runId)) {
      console.info(
        `[acxd-direct] hangup deferred until speak clears run=${runId} contact=${contactId}`,
      );
      const deadline = Date.now() + 25_000;
      while (this.speakInFlight.has(runId) && Date.now() < deadline) {
        await sleep(250);
      }
      // Brief pad so trailing audio flushes into the IVR recording.
      await sleep(500);
    }
    if (contactId && instanceId) {
      try {
        await this.getConnect().send(
          new UpdateContactAttributesCommand({
            InstanceId: instanceId,
            InitialContactId: contactId,
            Attributes: { magellanHangup: "1", magellanPendingSay: "0" },
          }),
        );
      } catch (err) {
        console.warn("[acxd-direct] hangup attribute update failed", err);
      }
      try {
        await this.getConnect().send(
          new StopContactCommand({
            InstanceId: instanceId,
            ContactId: contactId,
          }),
        );
      } catch (err) {
        console.warn("[acxd-direct] StopContact failed", err);
      }
    }
    await this.emitCallState(runId, contactId ?? null, "ended", {
      reason: reason ?? "hangup",
    });
    this.contactByRun.delete(runId);
    this.speakInFlight.delete(runId);
  }

  async mute(_runId: string): Promise<void> {
    // No agent mic on SOVC path.
  }

  async unmute(_runId: string): Promise<void> {}

  contactIdForRun(runId: string): string | undefined {
    return this.contactByRun.get(runId);
  }

  private async waitUntilConnected(
    instanceId: string,
    contactId: string,
    timeoutMs = 45_000,
  ): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const resp = await this.getConnect().send(
          new DescribeContactCommand({
            InstanceId: instanceId,
            ContactId: contactId,
          }),
        );
        if (resp.Contact?.DisconnectTimestamp) {
          return false;
        }
        if (resp.Contact?.ConnectedToSystemTimestamp) {
          return true;
        }
      } catch (err) {
        console.warn("[acxd-direct] DescribeContact while waiting", err);
      }
      await sleep(1_000);
    }
    return false;
  }

  private async waitUntilSayCleared(
    instanceId: string,
    contactId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    const start = Date.now();
    // Give the flow at least one Wait cycle to observe pending=1.
    await sleep(500);
    while (Date.now() - start < timeoutMs) {
      try {
        const resp = await this.getConnect().send(
          new GetContactAttributesCommand({
            InstanceId: instanceId,
            InitialContactId: contactId,
          }),
        );
        const pending = resp.Attributes?.magellanPendingSay ?? "0";
        if (pending !== "1") return true;
        if (resp.Attributes?.magellanHangup === "1") return false;
      } catch (err) {
        console.warn("[acxd-direct] GetContactAttributes while speaking", err);
      }
      // Contact may have ended
      try {
        const d = await this.getConnect().send(
          new DescribeContactCommand({
            InstanceId: instanceId,
            ContactId: contactId,
          }),
        );
        if (d.Contact?.DisconnectTimestamp) return false;
      } catch {
        // ignore
      }
      await sleep(1_000);
    }
    return false;
  }

  private async emitCallState(
    runId: string,
    contactId: string | null,
    state: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId,
        direction: "event",
        name: "call_state",
        payload: { state, contactId, ...extra },
      }),
    );
  }

  private async emit(
    event: Parameters<DesktopEventHandler>[0],
  ): Promise<void> {
    for (const handler of this.handlers) {
      await handler(event);
    }
  }
}

/**
 * Routes dial/speak/hangup to Streams bridge (mic/conference) or SOVC direct
 * based on per-run binding (Start tab) or the process default.
 */
export class RoutingDesktopAdapter implements DesktopAdapter {
  readonly sessionId: string;
  private readonly runKind = new Map<string, "bridge" | "direct">();
  private readonly handlers = new Set<DesktopEventHandler>();

  constructor(
    private readonly bridge: DesktopAdapter,
    private readonly direct: AcxdDirectDesktopAdapter,
    private readonly defaultKind: "bridge" | "direct",
    sessionId?: string,
  ) {
    this.sessionId = sessionId ?? newId();
    // Fan-in events from both backends so hearing/orchestrator see call_state.
    this.bridge.onEvent((e) => this.fanIn(e));
    this.direct.onEvent((e) => this.fanIn(e));
  }

  bindRun(runId: string, speechBackend?: string): void {
    const v = (speechBackend ?? "").trim().toLowerCase();
    if (v === "acxd-direct") this.runKind.set(runId, "direct");
    else if (v === "mic" || v === "acxd-conference" || v === "acxd") {
      this.runKind.set(runId, "bridge");
    } else {
      this.runKind.set(runId, this.defaultKind);
    }
  }

  private pick(runId: string): DesktopAdapter {
    const kind = this.runKind.get(runId) ?? this.defaultKind;
    return kind === "direct" ? this.direct : this.bridge;
  }

  onEvent(handler: DesktopEventHandler): void {
    this.handlers.add(handler);
  }

  isReady(): boolean {
    if (this.defaultKind === "direct") return this.direct.isReady();
    // Mic/conference need CCP; still allow starting a direct run when bridge is down.
    return this.bridge.isReady() || this.direct.isReady();
  }

  async start(): Promise<void> {
    await this.direct.start();
    try {
      await this.bridge.start();
    } catch {
      // bridge may wait for CCP hello
    }
  }

  async stop(): Promise<void> {
    await this.direct.stop();
    await this.bridge.stop();
  }

  async dial(
    runId: string,
    destinationE164: string,
    queueArn?: string,
  ): Promise<void> {
    await this.pick(runId).dial(runId, destinationE164, queueArn);
  }

  async sendDigits(
    runId: string,
    digits: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void> {
    await this.pick(runId).sendDigits(runId, digits, stepId, gapAfterMs);
  }

  async speak(
    runId: string,
    text: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void> {
    await this.pick(runId).speak(runId, text, stepId, gapAfterMs);
  }

  async hangup(runId: string, reason?: string): Promise<void> {
    await this.pick(runId).hangup(runId, reason);
    this.runKind.delete(runId);
  }

  async mute(runId: string): Promise<void> {
    await this.pick(runId).mute(runId);
  }

  async unmute(runId: string): Promise<void> {
    await this.pick(runId).unmute(runId);
  }

  private async fanIn(
    event: Parameters<DesktopEventHandler>[0],
  ): Promise<void> {
    for (const handler of this.handlers) {
      await handler(event);
    }
  }
}

/** Prefer RoutingDesktop when speech backend is available as SpeechBackend for bridge path. */
export function resolveDefaultDesktopRoute(
  speechBackend: string | undefined,
): "bridge" | "direct" {
  return speechBackend === "acxd-direct" ? "direct" : "bridge";
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// Keep SpeechBackend import used for typing docs / future.
export type { SpeechBackend };
