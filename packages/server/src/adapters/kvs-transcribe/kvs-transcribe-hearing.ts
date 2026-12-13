import {
  makeEnvelope,
  type HearingAdapter,
  type HearingEventHandler,
  type TimingConfig,
} from "@magellan/core";
import { PromptEndDetector } from "@magellan/sim";
import { extractFromCustomerPcm } from "./mkv-from-customer.js";
import {
  createAwsKvsClient,
  sleep,
  streamNameForContact,
} from "./stream-resolver.js";
import { createAwsTranscribeClient } from "./transcribe-pipe.js";
import {
  loadKvsHearingConfig,
  type KvsHearingConfig,
  type MagellanKvsClient,
  type MagellanTranscribeClient,
} from "./types.js";

interface ActiveSession {
  runId: string;
  contactId: string;
  sessionId: string;
  abort: AbortController;
  detector: PromptEndDetector;
  startedAtMs: number;
  mediaClockMs: number;
  loop: Promise<void>;
}

export interface KvsTranscribeHearingOptions {
  timing: TimingConfig;
  region: string;
  hearing?: Partial<KvsHearingConfig>;
  kvs?: MagellanKvsClient;
  transcribe?: MagellanTranscribeClient;
  /** Max pipeline retries on checksum / event-stream errors (default 3). */
  maxPipelineRetries?: number;
}

const DEFAULT_PIPELINE_RETRIES = 3;

/**
 * True for Transcribe/GetMedia failures that are worth a fresh attach
 * (event-stream checksum, premature close, transient network).
 */
export function isRetryableHearingPipelineError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  return (
    /invalid checksum/i.test(msg) ||
    /pipeline error in @aws-sdk\/eventstream-handler-node/i.test(msg) ||
    /err_stream_premature_close/i.test(lower) ||
    /premature close/i.test(lower) ||
    /econnreset/i.test(lower) ||
    /etimedout/i.test(lower) ||
    /socket hang up/i.test(lower) ||
    /throttl/i.test(lower) ||
    /timeout/i.test(lower) ||
    /network/i.test(lower)
  );
}

/**
 * Real hearing: Connect live media streaming → KVS → Amazon Transcribe streaming
 * on AUDIO_FROM_CUSTOMER. Emits transcript_segment and silence-based prompt_end.
 */
export class KvsTranscribeHearingAdapter implements HearingAdapter {
  private readonly handlers = new Set<HearingEventHandler>();
  private readonly active = new Map<string, ActiveSession>();
  private readonly config: KvsHearingConfig;
  private readonly kvs: MagellanKvsClient;
  private readonly transcribe: MagellanTranscribeClient;
  private readonly timing: TimingConfig;
  private readonly maxPipelineRetries: number;

  constructor(options: KvsTranscribeHearingOptions);
  /** Back-compat: (timing, region) as used by createRuntime. */
  constructor(timing: TimingConfig, region: string);
  constructor(
    timingOrOptions: TimingConfig | KvsTranscribeHearingOptions,
    region?: string,
  ) {
    const options = isHearingOptions(timingOrOptions)
      ? timingOrOptions
      : {
          timing: timingOrOptions,
          region: region ?? "us-east-1",
        };

    this.timing = options.timing;
    this.config = loadKvsHearingConfig(options.region, options.hearing);
    this.kvs = options.kvs ?? createAwsKvsClient(this.config);
    this.transcribe =
      options.transcribe ?? createAwsTranscribeClient(this.config);
    this.maxPipelineRetries =
      options.maxPipelineRetries ?? DEFAULT_PIPELINE_RETRIES;
  }

  onEvent(handler: HearingEventHandler): void {
    this.handlers.add(handler);
  }

  async startForContact(input: {
    runId: string;
    contactId: string;
    sessionId: string;
  }): Promise<void> {
    const existing = this.active.get(input.runId);
    if (existing) {
      if (existing.contactId === input.contactId) return;
      await this.stopForContact(input.runId);
    }

    const abort = new AbortController();
    const detector = new PromptEndDetector(this.timing);
    const session: ActiveSession = {
      runId: input.runId,
      contactId: input.contactId,
      sessionId: input.sessionId,
      abort,
      detector,
      startedAtMs: Date.now(),
      mediaClockMs: 0,
      loop: Promise.resolve(),
    };
    this.active.set(input.runId, session);
    session.loop = this.runPipelineWithRetries(session).catch(async (err) => {
      if (abort.signal.aborted) return;
      await this.emit(
        makeEnvelope({
          runId: session.runId,
          sessionId: session.sessionId,
          contactId: session.contactId,
          direction: "event",
          name: "error",
          payload: {
            code: "hearing_pipeline_failed",
            message: err instanceof Error ? err.message : String(err),
            retryable: isRetryableHearingPipelineError(err),
          },
        }),
      );
    });
  }

  async stopForContact(runId: string): Promise<void> {
    const session = this.active.get(runId);
    if (!session) return;
    session.abort.abort();
    this.active.delete(runId);
    try {
      await session.loop;
    } catch {
      // swallow; abort is expected
    }
  }

  /** Expected stream name for docs / smoke scripts. */
  expectedStreamName(contactId: string): string {
    return streamNameForContact(this.config.streamPrefix, contactId);
  }

  private async runPipelineWithRetries(session: ActiveSession): Promise<void> {
    const { signal } = session.abort;
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.maxPipelineRetries; attempt += 1) {
      if (signal.aborted) return;
      try {
        await this.runPipeline(session, {
          preferLiveTip: attempt > 1,
          attempt,
        });
        return;
      } catch (err) {
        lastError = err;
        if (signal.aborted) return;
        const retryable = isRetryableHearingPipelineError(err);
        console.warn(
          `[hearing:kvs] contact=${session.contactId} pipeline attempt=${attempt}/${this.maxPipelineRetries} failed retryable=${retryable}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        if (!retryable || attempt >= this.maxPipelineRetries) throw err;
        await this.emit(
          makeEnvelope({
            runId: session.runId,
            sessionId: session.sessionId,
            contactId: session.contactId,
            direction: "event",
            name: "error",
            payload: {
              code: "hearing_pipeline_retry",
              message: err instanceof Error ? err.message : String(err),
              retryable: true,
              attempt,
            },
          }),
        );
        session.detector.reset();
        await sleep(250 * attempt, signal).catch(() => undefined);
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError ?? "hearing pipeline failed"));
  }

  private async runPipeline(
    session: ActiveSession,
    opts: { preferLiveTip: boolean; attempt: number },
  ): Promise<void> {
    const { signal } = session.abort;
    let gotMedia = false;
    try {
      const stream = await this.kvs.resolveStream(
        session.contactId,
        signal,
        session.startedAtMs,
      );
      if (signal.aborted) {
        throw new Error(
          `aborted before KVS media attached (contact ${session.contactId}; Connect assigns StreamARN via MediaStreams.Customer.Audio — not always prefix+contactId)`,
        );
      }

      console.info(
        `[hearing:kvs] contact=${session.contactId} pipeline attempt=${opts.attempt} preferLiveTip=${opts.preferLiveTip}`,
      );

      const mkv = this.kvs.getMediaChunks(stream, signal, {
        sinceMs: session.startedAtMs,
        preferLiveTip: opts.preferLiveTip,
      });
      const pcm = extractFromCustomerPcm(mkv, signal);
      gotMedia = true;

      const silenceTicker = this.startSilenceTicker(session);

      try {
        for await (const chunk of this.transcribe.streamTranscript(pcm, signal)) {
          if (signal.aborted || !this.active.has(session.runId)) break;
          // Use wall/elapsed clock for silence — Transcribe Start/EndTime can lag
          // far behind Date.now()-startedAt, which previously fired prompt_end
          // after every final (40+ nodes from one IVR greeting).
          const elapsedMs = Date.now() - session.startedAtMs;
          session.mediaClockMs = Math.max(session.mediaClockMs, elapsedMs);

          if (!chunk.text) continue;

          // Partials: live display only. Finals: feed detector + transcript_segment.
          await this.emit(
            makeEnvelope({
              runId: session.runId,
              sessionId: session.sessionId,
              contactId: session.contactId,
              direction: "event",
              name: "transcript_segment",
              payload: {
                text: chunk.text,
                isPartial: chunk.isPartial,
                startMs: chunk.isPartial ? chunk.startMs : elapsedMs,
                endMs: chunk.isPartial ? chunk.endMs : elapsedMs,
                track: "from_customer" as const,
              },
            }),
          );

          if (chunk.isPartial) continue;

          const prompted = session.detector.push(
            {
              text: chunk.text,
              isPartial: false,
              startMs: elapsedMs,
              endMs: elapsedMs,
            },
            elapsedMs,
          );
          if (prompted) {
            await this.emitPromptEnd(session, prompted);
          }
        }
      } finally {
        clearInterval(silenceTicker);
        if (!signal.aborted) {
          const flushed = session.detector.flush(
            Math.max(session.mediaClockMs, Date.now() - session.startedAtMs),
          );
          if (flushed) await this.emitPromptEnd(session, flushed);
        }
      }
    } catch (err) {
      // Hangup aborts an in-flight GetMedia/Transcribe loop — that is normal.
      // Failing to attach to the assigned stream before any media is not.
      if (signal.aborted && gotMedia) return;
      throw err;
    }
  }

  private startSilenceTicker(session: ActiveSession): ReturnType<typeof setInterval> {
    return setInterval(() => {
      void this.tickSilence(session);
    }, this.config.silenceTickMs);
  }

  private async tickSilence(session: ActiveSession): Promise<void> {
    if (!this.active.has(session.runId) || session.abort.signal.aborted) return;
    const nowMs = Date.now() - session.startedAtMs;
    session.mediaClockMs = Math.max(session.mediaClockMs, nowMs);
    const prompted = session.detector.push(
      { text: "", isPartial: false, startMs: nowMs, endMs: nowMs },
      nowMs,
    );
    if (prompted) await this.emitPromptEnd(session, prompted);
  }

  private async emitPromptEnd(
    session: ActiveSession,
    prompt: {
      promptId: string;
      text: string;
      startMs: number;
      endMs: number;
      confidence: number;
    },
  ): Promise<void> {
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
    // Allow the next IVR prompt window after digits / silence.
    session.detector.reset();
  }

  private async emit(
    event: Parameters<HearingEventHandler>[0],
  ): Promise<void> {
    for (const handler of this.handlers) {
      await handler(event);
    }
  }
}

export { sleep };

function isHearingOptions(
  value: TimingConfig | KvsTranscribeHearingOptions,
): value is KvsTranscribeHearingOptions {
  return (
    typeof value === "object" &&
    value !== null &&
    "timing" in value &&
    "region" in value
  );
}
