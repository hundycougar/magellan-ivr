import {
  makeEnvelope,
  type HearingAdapter,
  type HearingEventHandler,
  type TimingConfig,
} from "@magellan/core";
import {
  ScriptedIvrSession,
  type IvrMenuTree,
  type IvrNode,
} from "../ivr/menu-tree.js";
import { PromptEndDetector } from "./prompt-end-detector.js";

interface ActiveHearing {
  runId: string;
  contactId: string;
  sessionId: string;
  ivr: ScriptedIvrSession;
  detector: PromptEndDetector;
  mediaClockMs: number;
  playing: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fake transcript stream driven by a configurable IVR menu tree.
 * Digits from the desktop advance the tree; prompts are emitted as
 * transcript_segment + prompt_end events with configurable cadence.
 */
export class SimulatedHearingAdapter implements HearingAdapter {
  private readonly handlers = new Set<HearingEventHandler>();
  private readonly active = new Map<string, ActiveHearing>();

  constructor(
    private readonly tree: IvrMenuTree,
    private readonly timing: TimingConfig,
  ) {}

  onEvent(handler: HearingEventHandler): void {
    this.handlers.add(handler);
  }

  async startForContact(input: {
    runId: string;
    contactId: string;
    sessionId: string;
  }): Promise<void> {
    const session: ActiveHearing = {
      runId: input.runId,
      contactId: input.contactId,
      sessionId: input.sessionId,
      ivr: new ScriptedIvrSession(this.tree),
      detector: new PromptEndDetector(this.timing),
      mediaClockMs: 0,
      playing: false,
    };
    this.active.set(input.runId, session);
    await this.playCurrentPrompt(session);
  }

  async stopForContact(runId: string): Promise<void> {
    this.active.delete(runId);
  }

  async notifyDigits(runId: string, digits: string): Promise<void> {
    const session = this.active.get(runId);
    if (!session || session.playing) {
      // Wait briefly if prompt still playing
      if (session?.playing) {
        await sleep(this.timing.toneGapAfterMs);
      }
    }
    const live = this.active.get(runId);
    if (!live) return;
    live.ivr.applyDigits(digits);
    await this.playCurrentPrompt(live);
  }

  async notifySpeech(runId: string, text: string): Promise<void> {
    const session = this.active.get(runId);
    if (!session || session.playing) {
      if (session?.playing) {
        await sleep(this.timing.toneGapAfterMs);
      }
    }
    const live = this.active.get(runId);
    if (!live) return;
    live.ivr.applySpeech(text);
    await this.playCurrentPrompt(live);
  }

  private async playCurrentPrompt(session: ActiveHearing): Promise<void> {
    if (!this.active.has(session.runId)) return;
    session.playing = true;
    session.detector.reset();
    const node = session.ivr.current();
    await this.emitPromptAudio(session, node);
    session.playing = false;
  }

  private async emitPromptAudio(
    session: ActiveHearing,
    node: IvrNode,
  ): Promise<void> {
    const words = node.prompt.split(/\s+/).filter(Boolean);
    const chunkSize = Math.max(3, Math.ceil(words.length / 4));
    const startMs = session.mediaClockMs;

    for (let i = 0; i < words.length; i += chunkSize) {
      if (!this.active.has(session.runId)) return;
      const chunk = words.slice(i, i + chunkSize).join(" ");
      const segStart = session.mediaClockMs;
      session.mediaClockMs += this.timing.simTranscriptChunkMs;
      const segEnd = session.mediaClockMs;
      const isPartial = i + chunkSize < words.length;

      await this.emit(
        makeEnvelope({
          runId: session.runId,
          sessionId: session.sessionId,
          contactId: session.contactId,
          direction: "event",
          name: "transcript_segment",
          payload: {
            text: chunk,
            isPartial,
            startMs: segStart,
            endMs: segEnd,
            track: "from_customer" as const,
          },
        }),
      );

      session.detector.push(
        { text: chunk, isPartial, startMs: segStart, endMs: segEnd },
        session.mediaClockMs,
      );
      await sleep(this.timing.simTranscriptChunkMs);
    }

    // Configurable silence after speech → prompt_end.
    // Always use the scripted node prompt: chunked sim audio marks all but the
    // last slice as partial, so the detector buffer would otherwise be only the
    // final few words (no "Press N" options) and the planner would wait forever.
    session.mediaClockMs += this.timing.promptSilenceMs;
    session.detector.flush(
      startMs + words.length * 50 + this.timing.promptSilenceMs,
    );
    const prompt = {
      promptId: `prompt-${node.id}-${session.mediaClockMs}`,
      text: node.prompt,
      startMs,
      endMs: session.mediaClockMs,
      confidence: 0.99,
    };

    await this.emit(
      makeEnvelope({
        runId: session.runId,
        sessionId: session.sessionId,
        contactId: session.contactId,
        direction: "event",
        name: "prompt_end",
        payload: prompt,
      }),
    );
  }

  private async emit(
    event: Parameters<HearingEventHandler>[0],
  ): Promise<void> {
    for (const handler of this.handlers) {
      await handler(event);
    }
  }
}
