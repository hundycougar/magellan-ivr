import { createWriteStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  PollyClient,
  SynthesizeSpeechCommand,
  type VoiceId,
} from "@aws-sdk/client-polly";
import { playWavToMagellanSink } from "./virtual-mic.js";

export interface TtsAdapter {
  speak(text: string): Promise<{ durationHintMs: number; path?: string }>;
}

export class PollyTtsAdapter implements TtsAdapter {
  private readonly client: PollyClient;
  private readonly voiceId: VoiceId;

  constructor(opts?: { region?: string; voiceId?: VoiceId; profile?: string }) {
    this.client = new PollyClient({
      region: opts?.region ?? process.env.AWS_REGION ?? "us-east-1",
    });
    this.voiceId = (opts?.voiceId ?? "Joanna") as VoiceId;
  }

  async speak(text: string): Promise<{ durationHintMs: number; path?: string }> {
    const cleaned = text.replace(/\s+/g, " ").trim().slice(0, 500);
    if (!cleaned) throw new Error("Polly speak: empty text");

    const out = await this.client.send(
      new SynthesizeSpeechCommand({
        Text: cleaned,
        OutputFormat: "pcm",
        SampleRate: "16000",
        VoiceId: this.voiceId,
        Engine: "standard",
        TextType: "text",
      }),
    );
    if (!out.AudioStream) throw new Error("Polly returned no AudioStream");

    const dir = await mkdtemp(path.join(tmpdir(), "magellan-tts-"));
    const pcmPath = path.join(dir, "speech.pcm");
    const wavPath = path.join(dir, "speech.wav");
    try {
      await pipeline(out.AudioStream as NodeJS.ReadableStream, createWriteStream(pcmPath));
      const pcm = await import("node:fs/promises").then((fs) =>
        fs.readFile(pcmPath),
      );
      const wav = pcmToWav(pcm, 16_000, 1, 16);
      await writeFile(wavPath, wav);
      const durationHintMs = Math.ceil((pcm.byteLength / 2 / 16_000) * 1000) + 200;
      await playWavToMagellanSink(wavPath);
      return { durationHintMs, path: wavPath };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** Offline / sim fallback: no AWS call; just waits based on text length. */
export class StubTtsAdapter implements TtsAdapter {
  async speak(text: string): Promise<{ durationHintMs: number }> {
    const durationHintMs = Math.min(8_000, 400 + text.trim().split(/\s+/).length * 280);
    await new Promise((r) => setTimeout(r, Math.min(durationHintMs, 50)));
    return { durationHintMs };
  }
}

function pcmToWav(
  pcm: Buffer,
  sampleRate: number,
  channels: number,
  bitsPerSample: number,
): Buffer {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = pcm.byteLength;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  pcm.copy(buffer, 44);
  return buffer;
}
