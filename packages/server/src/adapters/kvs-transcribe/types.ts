import type { TimingConfig } from "@magellan/core";

export interface KvsHearingConfig {
  region: string;
  /**
   * Connect instance id (for GetContactAttributes / DescribeContact).
   * Live media streams are *assigned* from a pool; Magellan must read
   * MediaStreams.Customer.Audio.StreamARN rather than assuming
   * prefix+StreamsContactId.
   */
  connectInstanceId: string;
  /** Connect live-media stream name prefix for this instance (fallback only). */
  streamPrefix: string;
  languageCode: string;
  sampleRateHz: number;
  /** How long to retry until the contact's KVS stream appears (ms). */
  resolveTimeoutMs: number;
  /** Delay between resolve attempts (ms). */
  resolveRetryMs: number;
  /** Silence ticker for PromptEndDetector when ASR is quiet (ms). */
  silenceTickMs: number;
}

/** Override via CONNECT_INSTANCE_ID (required in real mode). */
export const DEFAULT_CONNECT_INSTANCE_ID = "";

export const DEFAULT_KVS_HEARING_CONFIG: Omit<
  KvsHearingConfig,
  "region" | "connectInstanceId"
> = {
  streamPrefix: "voicemail-connect-your-alias-contact-",
  languageCode: "en-US",
  sampleRateHz: 8000,
  resolveTimeoutMs: 45_000,
  /** Poll GetContactAttributes quickly so early_media hearing attaches ASAP. */
  resolveRetryMs: 250,
  silenceTickMs: 200,
};

export function loadKvsHearingConfig(
  region: string,
  overrides: Partial<KvsHearingConfig> = {},
): KvsHearingConfig {
  return {
    region: overrides.region ?? region,
    connectInstanceId:
      process.env.CONNECT_INSTANCE_ID ??
      overrides.connectInstanceId ??
      DEFAULT_CONNECT_INSTANCE_ID,
    streamPrefix:
      process.env.MAGELLAN_KVS_STREAM_PREFIX ??
      overrides.streamPrefix ??
      DEFAULT_KVS_HEARING_CONFIG.streamPrefix,
    languageCode:
      process.env.MAGELLAN_TRANSCRIBE_LANGUAGE ??
      overrides.languageCode ??
      DEFAULT_KVS_HEARING_CONFIG.languageCode,
    sampleRateHz: envInt(
      "MAGELLAN_TRANSCRIBE_SAMPLE_RATE",
      overrides.sampleRateHz ?? DEFAULT_KVS_HEARING_CONFIG.sampleRateHz,
    ),
    resolveTimeoutMs: envInt(
      "MAGELLAN_KVS_RESOLVE_TIMEOUT_MS",
      overrides.resolveTimeoutMs ?? DEFAULT_KVS_HEARING_CONFIG.resolveTimeoutMs,
    ),
    resolveRetryMs: envInt(
      "MAGELLAN_KVS_RESOLVE_RETRY_MS",
      overrides.resolveRetryMs ?? DEFAULT_KVS_HEARING_CONFIG.resolveRetryMs,
    ),
    silenceTickMs: envInt(
      "MAGELLAN_HEARING_SILENCE_TICK_MS",
      overrides.silenceTickMs ?? DEFAULT_KVS_HEARING_CONFIG.silenceTickMs,
    ),
  };
}

export interface ResolvedKvsStream {
  streamName: string;
  streamArn: string;
  startFragmentNumber?: string;
}

export interface TranscriptChunk {
  text: string;
  isPartial: boolean;
  startMs: number;
  endMs: number;
}

export interface MagellanKvsClient {
  resolveStream(
    contactId: string,
    signal?: AbortSignal,
    sinceMs?: number,
  ): Promise<ResolvedKvsStream>;
  /** Yields raw GetMedia chunk bytes (MKV fragments). */
  getMediaChunks(
    stream: ResolvedKvsStream,
    signal: AbortSignal,
    options?: { sinceMs?: number; preferLiveTip?: boolean },
  ): AsyncIterable<Uint8Array>;
}

export interface MagellanTranscribeClient {
  /**
   * Consume PCM (s16le mono) and yield transcript chunks until the audio
   * iterable ends or signal aborts.
   */
  streamTranscript(
    pcm: AsyncIterable<Uint8Array>,
    signal: AbortSignal,
  ): AsyncIterable<TranscriptChunk>;
}

export type { TimingConfig };

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
