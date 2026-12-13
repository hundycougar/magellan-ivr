/**
 * Tone timing, gaps, and prompt-end silence thresholds.
 * All values are configuration (env or overrides), never product constants.
 */

export interface TimingConfig {
  /** Pause after sendDigits before the next command (ms). */
  toneGapAfterMs: number;
  /** Silence after speech that ends a prompt (ms). */
  promptSilenceMs: number;
  /** Minimum prompt duration before prompt_end can fire (ms). */
  promptMinMs: number;
  /** Max wait for prompt_end before timeout (ms). */
  promptEndTimeoutMs: number;
  /** Default adaptive max menu depth. */
  maxDepth: number;
  /** Default max wall-clock runtime per run (ms). */
  maxRuntimeMs: number;
  /** Simulated IVR speak rate / segment cadence (ms per transcript chunk). */
  simTranscriptChunkMs: number;
  /** Simulated dial connect delay (ms). */
  simDialConnectMs: number;
}

export const DEFAULT_TIMING: TimingConfig = {
  toneGapAfterMs: 400,
  promptSilenceMs: 900,
  promptMinMs: 400,
  promptEndTimeoutMs: 45_000,
  maxDepth: 12,
  maxRuntimeMs: 300_000,
  simTranscriptChunkMs: 250,
  simDialConnectMs: 300,
};

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function loadTimingConfig(
  overrides: Partial<TimingConfig> = {},
): TimingConfig {
  return {
    toneGapAfterMs: envInt(
      "MAGELLAN_TONE_GAP_AFTER_MS",
      overrides.toneGapAfterMs ?? DEFAULT_TIMING.toneGapAfterMs,
    ),
    promptSilenceMs: envInt(
      "MAGELLAN_PROMPT_SILENCE_MS",
      overrides.promptSilenceMs ?? DEFAULT_TIMING.promptSilenceMs,
    ),
    promptMinMs: envInt(
      "MAGELLAN_PROMPT_MIN_MS",
      overrides.promptMinMs ?? DEFAULT_TIMING.promptMinMs,
    ),
    promptEndTimeoutMs: envInt(
      "MAGELLAN_PROMPT_END_TIMEOUT_MS",
      overrides.promptEndTimeoutMs ?? DEFAULT_TIMING.promptEndTimeoutMs,
    ),
    maxDepth: envInt(
      "MAGELLAN_MAX_DEPTH",
      overrides.maxDepth ?? DEFAULT_TIMING.maxDepth,
    ),
    maxRuntimeMs: envInt(
      "MAGELLAN_MAX_RUNTIME_MS",
      overrides.maxRuntimeMs ?? DEFAULT_TIMING.maxRuntimeMs,
    ),
    simTranscriptChunkMs: envInt(
      "MAGELLAN_SIM_TRANSCRIPT_CHUNK_MS",
      overrides.simTranscriptChunkMs ?? DEFAULT_TIMING.simTranscriptChunkMs,
    ),
    simDialConnectMs: envInt(
      "MAGELLAN_SIM_DIAL_CONNECT_MS",
      overrides.simDialConnectMs ?? DEFAULT_TIMING.simDialConnectMs,
    ),
  };
}
