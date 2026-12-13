import {
  makeEnvelope,
  newId,
  type DesktopAdapter,
  type DesktopEventHandler,
  type TimingConfig,
} from "@magellan/core";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fake agent desktop that implements dial / sendDigits / hangup / call state.
 * No AWS credentials. Digits are forwarded to an optional hearing notify hook.
 */
export class SimulatedDesktopAdapter implements DesktopAdapter {
  readonly sessionId: string;
  private ready = false;
  private readonly handlers = new Set<DesktopEventHandler>();
  private contactId: string | null = null;
  private activeRunId: string | null = null;
  private onDigits?: (runId: string, digits: string) => Promise<void>;
  private onSpeech?: (runId: string, text: string) => Promise<void>;
  private onDialed?: (runId: string, contactId: string) => Promise<void>;
  private onHungup?: (runId: string) => Promise<void>;

  constructor(
    private readonly timing: TimingConfig,
    sessionId?: string,
  ) {
    this.sessionId = sessionId ?? newId();
  }

  /** Wire hearing + orchestrator callbacks without importing them. */
  wire(hooks: {
    onDialed?: (runId: string, contactId: string) => Promise<void>;
    onDigits?: (runId: string, digits: string) => Promise<void>;
    onSpeech?: (runId: string, text: string) => Promise<void>;
    onHungup?: (runId: string) => Promise<void>;
  }): void {
    this.onDialed = hooks.onDialed;
    this.onDigits = hooks.onDigits;
    this.onSpeech = hooks.onSpeech;
    this.onHungup = hooks.onHungup;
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
          agentUser: "sim-agent",
        },
      }),
    );
  }

  async stop(): Promise<void> {
    this.ready = false;
    this.contactId = null;
    this.activeRunId = null;
  }

  async dial(
    runId: string,
    destinationE164: string,
    _queueArn?: string,
  ): Promise<void> {
    this.activeRunId = runId;
    this.contactId = `sim-contact-${newId()}`;
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId: this.contactId,
        direction: "event",
        name: "call_state",
        payload: {
          state: "dialing" as const,
          contactId: this.contactId,
          detail: `dialing ${destinationE164}`,
        },
      }),
    );
    await sleep(Math.floor(this.timing.simDialConnectMs / 2));
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId: this.contactId,
        direction: "event",
        name: "call_state",
        payload: {
          state: "early_media" as const,
          contactId: this.contactId,
        },
      }),
    );
    await sleep(Math.ceil(this.timing.simDialConnectMs / 2));
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId: this.contactId,
        direction: "event",
        name: "call_state",
        payload: {
          state: "connected" as const,
          contactId: this.contactId,
          connectionId: `sim-conn-${runId}`,
        },
      }),
    );
    // Kick hearing without awaiting full prompt playback (avoids reentrancy in planner).
    if (this.onDialed && this.contactId) {
      void this.onDialed(runId, this.contactId);
    }
  }

  async sendDigits(
    runId: string,
    digits: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void> {
    const gap = gapAfterMs ?? this.timing.toneGapAfterMs;
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId: this.contactId,
        direction: "event",
        name: "digit_sent",
        payload: {
          digits,
          stepId,
          clientTs: new Date().toISOString(),
        },
      }),
    );
    // Fire-and-forget IVR advance; orchestrator must arm waitingForPrompt first.
    if (this.onDigits) {
      void this.onDigits(runId, digits);
    }
    if (gap > 0) await sleep(gap);
  }

  async hangup(runId: string, reason?: string): Promise<void> {
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId: this.contactId,
        direction: "event",
        name: "call_state",
        payload: {
          state: "ended" as const,
          contactId: this.contactId ?? undefined,
          detail: reason,
        },
      }),
    );
    if (this.onHungup) void this.onHungup(runId);
    this.contactId = null;
    this.activeRunId = null;
  }

  async speak(
    runId: string,
    text: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void> {
    const gap = gapAfterMs ?? this.timing.toneGapAfterMs;
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId: this.contactId,
        direction: "event",
        name: "say_started",
        payload: { text, stepId, clientTs: new Date().toISOString() },
      }),
    );
    // Fire-and-forget IVR advance; orchestrator must arm waitingForPrompt first.
    if (this.onSpeech) {
      void this.onSpeech(runId, text);
    }
    await this.emit(
      makeEnvelope({
        runId,
        sessionId: this.sessionId,
        contactId: this.contactId,
        direction: "event",
        name: "say_finished",
        payload: { text, stepId, clientTs: new Date().toISOString() },
      }),
    );
    if (gap > 0) await sleep(gap);
  }

  async mute(_runId: string): Promise<void> {
    // No-op in simulation; mic stays conceptually muted for DTMF.
  }

  async unmute(_runId: string): Promise<void> {
    // No-op in simulation.
  }

  private async emit(
    event: Parameters<DesktopEventHandler>[0],
  ): Promise<void> {
    for (const handler of this.handlers) {
      await handler(event);
    }
  }
}
