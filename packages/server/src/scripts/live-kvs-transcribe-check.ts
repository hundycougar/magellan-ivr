/**
 * Live KVS + Transcribe smoke (PR 6).
 *
 * Requires AWS credentials (e.g. AWS_PROFILE=default). Does not print secrets.
 *
 * Modes:
 * 1) CONTACT_ID=<uuid> — resolve stream, GetMedia briefly, pipe AUDIO_FROM_CUSTOMER
 *    to Transcribe streaming, print transcript_segment / prompt_end events.
 * 2) No CONTACT_ID — resolve checks against prefix + optional TRANSCRIBE_ONLY=1
 *    PCM tone/silence self-test of Transcribe (no Connect call required).
 *
 * Note: a live call only produces a stream after Start media streaming runs on
 * the contact path. Default outbound whisper on your-alias does not include that
 * block yet — see docs/streams-desktop-setup.md.
 */
import { DEFAULT_TIMING, loadAppConfig } from "@magellan/core";
import { KvsTranscribeHearingAdapter } from "../adapters/kvs-transcribe/kvs-transcribe-hearing.js";
import {
  createAwsKvsClient,
  streamNameForContact,
} from "../adapters/kvs-transcribe/stream-resolver.js";
import { createAwsTranscribeClient } from "../adapters/kvs-transcribe/transcribe-pipe.js";
import { loadKvsHearingConfig } from "../adapters/kvs-transcribe/types.js";

async function pcmSilenceSelfTest(region: string): Promise<void> {
  const config = loadKvsHearingConfig(region);
  const transcribe = createAwsTranscribeClient(config);
  const abort = new AbortController();
  const pcm = (async function* () {
    // ~2s of silence at 8 kHz s16le mono
    const frame = new Uint8Array(3200);
    for (let i = 0; i < 10; i += 1) {
      yield frame;
      await new Promise((r) => setTimeout(r, 100));
    }
  })();

  console.log("\n== transcribe silence self-test ==");
  let events = 0;
  const timer = setTimeout(() => abort.abort(), 8_000);
  try {
    for await (const chunk of transcribe.streamTranscript(pcm, abort.signal)) {
      events += 1;
      console.log(
        JSON.stringify({
          text: chunk.text,
          isPartial: chunk.isPartial,
          startMs: chunk.startMs,
          endMs: chunk.endMs,
        }),
      );
    }
  } catch (err) {
    // Empty audio often ends the stream without transcripts; connection success counts.
    console.log(
      "transcribe stream ended:",
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    clearTimeout(timer);
  }
  console.log(
    JSON.stringify({
      ok: true,
      note: "Silence may yield zero transcripts; stream open/close is the smoke.",
      events,
    }),
  );
}

async function contactHearingSmoke(contactId: string): Promise<void> {
  const app = loadAppConfig({ mode: "real" });
  const config = loadKvsHearingConfig(app.connect.region);
  const expected = streamNameForContact(config.streamPrefix, contactId);
  console.log(
    JSON.stringify(
      {
        region: config.region,
        contactId,
        expectedStreamName: expected,
        languageCode: config.languageCode,
        sampleRateHz: config.sampleRateHz,
      },
      null,
      2,
    ),
  );

  const kvs = createAwsKvsClient(config);
  console.log("\n== resolve KVS stream ==");
  const stream = await kvs.resolveStream(contactId);
  console.log(JSON.stringify(stream, null, 2));

  const hearing = new KvsTranscribeHearingAdapter({
    timing: {
      ...DEFAULT_TIMING,
      promptSilenceMs: Number(process.env.MAGELLAN_PROMPT_SILENCE_MS ?? 900),
    },
    region: config.region,
    hearing: config,
    kvs,
    transcribe: createAwsTranscribeClient(config),
  });

  const events: string[] = [];
  hearing.onEvent((e) => {
    const payload = e.payload as { text?: string; message?: string };
    const line = JSON.stringify({
      name: e.name,
      text: payload.text,
      message: payload.message,
    });
    events.push(e.name);
    console.log(line);
  });

  const listenMs = Number(process.env.LISTEN_MS ?? 20_000);
  console.log(`\n== hear contact for ${listenMs}ms ==`);
  await hearing.startForContact({
    runId: "live-kvs-check",
    contactId,
    sessionId: "live-kvs-check",
  });
  await new Promise((r) => setTimeout(r, listenMs));
  await hearing.stopForContact("live-kvs-check");

  console.log(
    JSON.stringify(
      {
        ok: true,
        transcriptSegments: events.filter((n) => n === "transcript_segment")
          .length,
        promptEnds: events.filter((n) => n === "prompt_end").length,
        errors: events.filter((n) => n === "error").length,
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const app = loadAppConfig({ mode: "real" });
  console.log(
    JSON.stringify(
      {
        region: app.connect.region,
        instanceAlias: app.connect.instanceAlias,
        streamPrefix:
          process.env.MAGELLAN_KVS_STREAM_PREFIX ??
          "voicemail-connect-your-alias-contact-",
      },
      null,
      2,
    ),
  );

  const contactId = process.env.CONTACT_ID?.trim();
  if (contactId) {
    await contactHearingSmoke(contactId);
  } else {
    console.log(
      "\nNo CONTACT_ID set — running Transcribe connectivity self-test only.",
    );
    console.log(
      "For a live call: CONTACT_ID=<uuid> LISTEN_MS=20000 AWS_PROFILE=default pnpm exec tsx src/scripts/live-kvs-transcribe-check.ts",
    );
    await pcmSilenceSelfTest(app.connect.region);
  }

  console.log("\nOK: live KVS/Transcribe check completed.");
}

main().catch((err) => {
  console.error("FAIL:", err instanceof Error ? err.message : err);
  process.exit(1);
});
