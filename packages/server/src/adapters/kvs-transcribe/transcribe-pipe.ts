import {
  StartStreamTranscriptionCommand,
  TranscribeStreamingClient,
  type LanguageCode,
  type TranscriptResultStream,
} from "@aws-sdk/client-transcribe-streaming";
import type {
  KvsHearingConfig,
  MagellanTranscribeClient,
  TranscriptChunk,
} from "./types.js";

/** ~100ms at 8kHz s16le mono — within Transcribe's 50–200ms guidance. */
export const PCM_CHUNK_TARGET = 1_600;

/**
 * Yield PCM frames sized for Transcribe streaming.
 * Always emits an even byte length (16-bit sample aligned); carries a stray
 * odd byte into the next frame so event-stream framing stays valid.
 */
export async function* chunkPcm(
  pcm: AsyncIterable<Uint8Array>,
  maxBytes = PCM_CHUNK_TARGET,
): AsyncGenerator<Uint8Array> {
  const frameSize = Math.max(2, maxBytes - (maxBytes % 2));
  let pending = new Uint8Array(0);
  for await (const part of pcm) {
    if (!part.byteLength) continue;
    const merged = new Uint8Array(pending.length + part.length);
    merged.set(pending, 0);
    merged.set(part, pending.length);
    pending = merged;
    while (pending.length >= frameSize) {
      yield pending.slice(0, frameSize);
      pending = pending.slice(frameSize);
    }
  }
  // Flush only whole samples; drop a trailing odd byte rather than mis-frame.
  const usable = pending.length - (pending.length % 2);
  if (usable > 0) yield pending.slice(0, usable);
}

export function createAwsTranscribeClient(
  config: KvsHearingConfig,
): MagellanTranscribeClient {
  const client = new TranscribeStreamingClient({ region: config.region });

  return {
    async *streamTranscript(
      pcm: AsyncIterable<Uint8Array>,
      signal: AbortSignal,
    ): AsyncIterable<TranscriptChunk> {
      const audioStream = (async function* () {
        for await (const chunk of chunkPcm(pcm)) {
          if (signal.aborted) break;
          if (!chunk.byteLength || chunk.byteLength % 2 !== 0) continue;
          // SDK event-stream encoder expects a Buffer/Uint8Array payload.
          yield {
            AudioEvent: {
              AudioChunk: Buffer.from(
                chunk.buffer,
                chunk.byteOffset,
                chunk.byteLength,
              ),
            },
          };
        }
      })();

      const response = await client.send(
        new StartStreamTranscriptionCommand({
          LanguageCode: config.languageCode as LanguageCode,
          MediaEncoding: "pcm",
          MediaSampleRateHertz: config.sampleRateHz,
          // Stabilize partials so live UI is less jumpy; finals still drive prompts.
          EnablePartialResultsStabilization: true,
          PartialResultsStability: "high",
          AudioStream: audioStream,
        }),
        { abortSignal: signal },
      );

      const results = response.TranscriptResultStream;
      if (!results) return;

      // Track latest text per ResultId so we don't re-emit identical finals.
      const lastTextByResult = new Map<string, string>();

      for await (const event of results as AsyncIterable<TranscriptResultStream>) {
        if (signal.aborted) break;
        const transcriptEvent = event.TranscriptEvent;
        if (!transcriptEvent?.Transcript?.Results) continue;
        for (const result of transcriptEvent.Transcript.Results) {
          const alt = result.Alternatives?.[0];
          const text = (alt?.Transcript ?? "").trim();
          if (!text) continue;
          const resultId = result.ResultId ?? `anon-${result.StartTime ?? 0}`;
          const isPartial = Boolean(result.IsPartial);
          const prev = lastTextByResult.get(resultId);
          if (prev === text) continue;
          lastTextByResult.set(resultId, text);
          const startMs = Math.round((result.StartTime ?? 0) * 1000);
          const endMs = Math.round(
            (result.EndTime ?? result.StartTime ?? 0) * 1000,
          );
          yield {
            text,
            isPartial,
            startMs,
            endMs: Math.max(endMs, startMs),
          };
        }
      }
    },
  };
}
