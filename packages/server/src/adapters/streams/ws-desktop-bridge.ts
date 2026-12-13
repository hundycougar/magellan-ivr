import { WebSocketServer, type WebSocket } from "ws";
import type { Server } from "node:http";
import {
  makeEnvelope,
  newId,
  type BridgeClientMessage,
  type BridgeServerMessage,
  type DesktopAdapter,
  type DesktopEventHandler,
  type TimingConfig,
} from "@magellan/core";
import type {
  AcxdConferenceSpeechBackend,
  SpeechBackend,
} from "../tts/speech-backend.js";
import { ensureMagellanVirtualMic } from "../tts/virtual-mic.js";

export interface WsDesktopBridgeOptions {
  timing: TimingConfig;
  connect: {
    ccpUrl: string;
    region: string;
    instanceAlias: string;
    approvedOrigin: string;
  };
  /** How long to wait for a command_ack from the Streams page (ms). */
  commandAckTimeoutMs?: number;
  /** Selected speech backend (mic Polly or acxd conference/direct). */
  speech?: SpeechBackend;
}

/**
 * Server-side desktop adapter that forwards commands to a headed Streams CCP
 * page over WebSocket. The browser owns Connect Streams / WebRTC.
 */
export class WsDesktopBridgeAdapter implements DesktopAdapter {
  readonly sessionId: string;
  private ready = false;
  private readonly handlers = new Set<DesktopEventHandler>();
  private socket: WebSocket | null = null;
  private wss: WebSocketServer | null = null;
  private readonly pendingAcks = new Map<
    string,
    {
      resolve: (ok: boolean) => void;
      timer: ReturnType<typeof setTimeout>;
      detail?: string;
    }
  >();
  private readonly ackTimeoutMs: number;
  /** Last failed-ack detail for a commandId (resolve(false) path). */
  private readonly ackFailDetails = new Map<string, string>();
  /** Latest known contactId per run (from Streams events). */
  private readonly contactByRun = new Map<string, string>();

  constructor(
    private readonly options: WsDesktopBridgeOptions,
    sessionId?: string,
  ) {
    this.sessionId = sessionId ?? newId();
    this.ackTimeoutMs = options.commandAckTimeoutMs ?? 30_000;
    this.wireConferenceSpeech();
  }

  private wireConferenceSpeech(): void {
    const speech = this.options.speech;
    if (!speech || speech.kind !== "acxd-conference") return;
    const conference = speech as AcxdConferenceSpeechBackend;
    conference.setConferenceSpeak(async (input) => {
      await this.sendCommand(
        input.runId,
        "conference_speak",
        {
          text: input.text,
          stepId: input.stepId,
          contactId: input.contactId,
          speakEndpointE164: input.speakEndpointE164,
          speakQuickConnectArn: input.speakQuickConnectArn,
        },
        90_000,
      );
    });
  }

  attachToHttpServer(server: Server, path = "/ws/desktop"): void {
    this.wss = new WebSocketServer({ server, path });
    this.wss.on("connection", (ws) => {
      this.socket = ws;
      this.pushConfig(ws);
      ws.on("message", (raw) => {
        void this.onClientMessage(String(raw)).catch((err) => {
          console.error("[desktop-bridge] onClientMessage failed", err);
        });
      });
      ws.on("close", () => {
        if (this.socket === ws) {
          this.socket = null;
          this.ready = false;
          this.failAllPending("Streams desktop bridge disconnected");
        }
      });
    });
  }

  onEvent(handler: DesktopEventHandler): void {
    this.handlers.add(handler);
  }

  isReady(): boolean {
    return this.ready && this.socket?.readyState === 1;
  }

  async start(): Promise<void> {
    // Ready flips when the Streams page sends hello.
  }

  async stop(): Promise<void> {
    this.failAllPending("Streams desktop bridge stopped");
    this.socket?.close();
    this.wss?.close();
    this.ready = false;
  }

  async dial(
    runId: string,
    destinationE164: string,
    queueArn?: string,
  ): Promise<void> {
    await this.sendCommand(runId, "dial", {
      destinationE164,
      queueArn,
    });
  }

  async sendDigits(
    runId: string,
    digits: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void> {
    await this.sendCommand(runId, "send_digits", {
      digits,
      stepId,
      gapAfterMs: gapAfterMs ?? this.options.timing.toneGapAfterMs,
    });
  }

  async speak(
    runId: string,
    text: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void> {
    const gap = gapAfterMs ?? this.options.timing.toneGapAfterMs;
    const backend = this.options.speech;
    if (!backend) {
      throw new Error("No speech backend configured for speak()");
    }

    // Mic path: ensure sink + unmute/prefer MagellanTTS in CCP.
    // acxd-conference: UpdateContactAttributes + Streams conference_speak.
    // acxd-direct: SOVC (no softphone).
    if (backend.kind === "mic") {
      try {
        await ensureMagellanVirtualMic();
      } catch (err) {
        console.warn("[desktop-bridge] virtual mic setup failed", err);
      }
      try {
        await this.sendCommand(runId, "unmute", {});
      } catch {
        // continue — TTS may still reach the call if mic already open
      }
      try {
        await this.sendCommand(runId, "say", {
          text,
          stepId,
          preferVirtualMic: "MagellanTTS",
        });
      } catch (err) {
        console.warn("[desktop-bridge] CCP say prep failed", err);
      }
    }

    await backend.speak({
      runId,
      contactId: this.contactByRun.get(runId) ?? null,
      text,
      stepId,
    });
    if (gap > 0) {
      await new Promise((r) => setTimeout(r, gap));
    }
  }

  async hangup(runId: string, reason?: string): Promise<void> {
    await this.sendCommand(runId, "hangup", { reason });
  }

  async mute(runId: string): Promise<void> {
    await this.sendCommand(runId, "mute", {});
  }

  async unmute(runId: string): Promise<void> {
    await this.sendCommand(runId, "unmute", {});
  }

  private pushConfig(ws: WebSocket): void {
    const message: BridgeServerMessage = {
      type: "config",
      timing: {
        toneGapAfterMs: this.options.timing.toneGapAfterMs,
        promptSilenceMs: this.options.timing.promptSilenceMs,
        promptMinMs: this.options.timing.promptMinMs,
        promptEndTimeoutMs: this.options.timing.promptEndTimeoutMs,
      },
      connect: this.options.connect,
    };
    ws.send(JSON.stringify(message));
  }

  private async sendCommand(
    runId: string,
    name:
      | "dial"
      | "send_digits"
      | "say"
      | "conference_speak"
      | "hangup"
      | "mute"
      | "unmute",
    payload: Record<string, unknown>,
    ackTimeoutMs?: number,
  ): Promise<void> {
    if (!this.socket || this.socket.readyState !== 1) {
      throw new Error(
        "Streams desktop bridge is not connected. Open @magellan/streams-ccp, add approved origin, log into CCP, go Available, then Connect CCP + bridge.",
      );
    }
    const commandId = newId();
    const message: BridgeServerMessage = {
      type: "command",
      commandId,
      runId,
      name,
      payload,
    };
    const timeoutMs = ackTimeoutMs ?? this.ackTimeoutMs;

    // Resolve(false) on failure — never reject — so a late ack after abort
    // cannot become an unhandledRejection that kills the Node process.
    const ackPromise = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(commandId);
        this.ackFailDetails.set(
          commandId,
          `Timed out waiting for Streams ack of ${name} (${timeoutMs}ms)`,
        );
        resolve(false);
      }, timeoutMs);
      this.pendingAcks.set(commandId, { resolve, timer });
    });

    this.socket.send(JSON.stringify(message));
    const ok = await ackPromise;
    if (!ok) {
      const detail =
        this.ackFailDetails.get(commandId) ??
        `Streams page reported failure for ${name}`;
      this.ackFailDetails.delete(commandId);
      throw new Error(detail);
    }
    this.ackFailDetails.delete(commandId);
  }

  private failAllPending(reason: string): void {
    for (const [id, pending] of this.pendingAcks) {
      clearTimeout(pending.timer);
      this.ackFailDetails.set(id, reason);
      pending.resolve(false);
      this.pendingAcks.delete(id);
    }
  }

  private async onClientMessage(raw: string): Promise<void> {
    let msg: BridgeClientMessage;
    try {
      msg = JSON.parse(raw) as BridgeClientMessage;
    } catch {
      return;
    }

    if (msg.type === "hello") {
      this.ready = true;
      if (this.socket) this.pushConfig(this.socket);
      await this.emit(
        makeEnvelope({
          runId: "system",
          sessionId: this.sessionId,
          direction: "event",
          name: "desktop_ready",
          payload: {
            sessionId: this.sessionId,
            agentUser: msg.agentUser ?? "streams-agent",
          },
        }),
      );
      return;
    }

    if (msg.type === "command_ack") {
      const pending = this.pendingAcks.get(msg.commandId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingAcks.delete(msg.commandId);
        if (msg.ok) {
          pending.resolve(true);
        } else {
          this.ackFailDetails.set(
            msg.commandId,
            msg.detail ?? "command_ack failed",
          );
          pending.resolve(false);
        }
      }
      return;
    }

    if (msg.type === "error") {
      await this.emit(
        makeEnvelope({
          runId: msg.runId ?? "system",
          sessionId: this.sessionId,
          direction: "event",
          name: "error",
          payload: {
            code: msg.code,
            message: msg.message,
            retryable: msg.retryable,
          },
        }),
      );
      return;
    }

    if (msg.type === "event") {
      if (msg.contactId) {
        this.contactByRun.set(msg.runId, msg.contactId);
      }
      await this.emit(
        makeEnvelope({
          runId: msg.runId,
          sessionId: this.sessionId,
          contactId: msg.contactId ?? null,
          direction: "event",
          name: msg.name,
          payload: msg.payload,
        }),
      );
    }
  }

  private async emit(
    event: Parameters<DesktopEventHandler>[0],
  ): Promise<void> {
    for (const handler of this.handlers) {
      await handler(event);
    }
  }
}
