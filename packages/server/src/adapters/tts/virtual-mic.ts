import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const MAGELLAN_SINK = "magellan_tts";
export const MAGELLAN_SINK_DESC = "MagellanTTS";

let ensured = false;

async function run(
  cmd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: 15_000,
      maxBuffer: 2_000_000,
    });
    return { stdout: String(stdout), stderr: String(stderr), code: 0 };
  } catch (err) {
    const e = err as {
      code?: number;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    return {
      stdout: String(e.stdout ?? ""),
      stderr: String(e.stderr ?? e.message ?? ""),
      code: typeof e.code === "number" ? e.code : 1,
    };
  }
}

/** Create PipeWire/Pulse null sink once (idempotent). Returns monitor source name. */
export async function ensureMagellanVirtualMic(): Promise<{
  sink: string;
  monitor: string;
  created: boolean;
}> {
  if (ensured) {
    return {
      sink: MAGELLAN_SINK,
      monitor: `${MAGELLAN_SINK}.monitor`,
      created: false,
    };
  }
  const sinks = await run("pactl", ["list", "short", "sinks"]);
  if (sinks.stdout.includes(MAGELLAN_SINK)) {
    ensured = true;
    return {
      sink: MAGELLAN_SINK,
      monitor: `${MAGELLAN_SINK}.monitor`,
      created: false,
    };
  }
  const load = await run("pactl", [
    "load-module",
    "module-null-sink",
    `sink_name=${MAGELLAN_SINK}`,
    `sink_properties=device.description=${MAGELLAN_SINK_DESC}`,
  ]);
  if (load.code !== 0) {
    throw new Error(
      `Failed to create virtual mic sink ${MAGELLAN_SINK}: ${load.stderr || load.stdout}`,
    );
  }
  ensured = true;
  return {
    sink: MAGELLAN_SINK,
    monitor: `${MAGELLAN_SINK}.monitor`,
    created: true,
  };
}

/** Play a PCM/WAV file into the Magellan TTS sink (appears on .monitor as mic). */
export async function playWavToMagellanSink(wavPath: string): Promise<void> {
  await ensureMagellanVirtualMic();
  const r = await run("paplay", [`--device=${MAGELLAN_SINK}`, wavPath]);
  if (r.code !== 0) {
    // Fallback: pw-play if paplay missing
    const pw = await run("pw-play", ["--target", MAGELLAN_SINK, wavPath]);
    if (pw.code !== 0) {
      throw new Error(
        `Failed to play TTS into ${MAGELLAN_SINK}: ${r.stderr || pw.stderr}`,
      );
    }
  }
}
