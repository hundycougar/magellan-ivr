import type { TimingConfig } from "@magellan/core";
import { newId } from "@magellan/core";

export interface DetectorSegment {
  text: string;
  isPartial: boolean;
  startMs: number;
  endMs: number;
}

export interface DetectedPrompt {
  promptId: string;
  text: string;
  startMs: number;
  endMs: number;
  confidence: number;
}

/**
 * Heuristic prompt-end detector using configurable silence and min duration.
 * Used by both simulated hearing and (later) real Transcribe segments.
 */
export class PromptEndDetector {
  private buffer = "";
  private startMs: number | null = null;
  private lastSpeechEndMs: number | null = null;
  private emittedForWindow = false;

  constructor(private readonly timing: TimingConfig) {}

  reset(): void {
    this.buffer = "";
    this.startMs = null;
    this.lastSpeechEndMs = null;
    this.emittedForWindow = false;
  }

  push(segment: DetectorSegment, nowMs: number): DetectedPrompt | null {
    // Partials are for live UI only — never advance silence / prompt windows.
    if (segment.isPartial && segment.text.trim()) {
      return null;
    }

    if (segment.text.trim()) {
      if (this.startMs === null) this.startMs = segment.startMs;
      this.buffer = this.mergeText(this.buffer, segment.text);
      this.lastSpeechEndMs = segment.endMs;
      this.emittedForWindow = false;
      return null;
    }

    if (
      this.startMs === null ||
      this.lastSpeechEndMs === null ||
      this.emittedForWindow ||
      !this.buffer.trim()
    ) {
      return null;
    }

    const silence = nowMs - this.lastSpeechEndMs;
    const duration = this.lastSpeechEndMs - this.startMs;
    if (
      silence >= this.timing.promptSilenceMs &&
      duration >= this.timing.promptMinMs
    ) {
      this.emittedForWindow = true;
      const prompt: DetectedPrompt = {
        promptId: newId(),
        text: this.buffer.trim(),
        startMs: this.startMs,
        endMs: this.lastSpeechEndMs,
        confidence: 0.9,
      };
      this.buffer = "";
      this.startMs = null;
      this.lastSpeechEndMs = null;
      return prompt;
    }
    return null;
  }

  /** Force-flush current buffer as a prompt (e.g. end of scripted prompt playback). */
  flush(endMs: number): DetectedPrompt | null {
    if (!this.buffer.trim() || this.startMs === null) return null;
    const prompt: DetectedPrompt = {
      promptId: newId(),
      text: this.buffer.trim(),
      startMs: this.startMs,
      endMs,
      confidence: 0.95,
    };
    this.buffer = "";
    this.startMs = null;
    this.lastSpeechEndMs = null;
    this.emittedForWindow = true;
    return prompt;
  }

  private mergeText(a: string, b: string): string {
    const left = a.trim();
    const right = b.trim();
    if (!left) return right;
    if (!right) return left;
    const l = left.toLowerCase();
    const r = right.toLowerCase();
    // Growing ASR finals: keep the richer (usually longer) text.
    if (r.startsWith(l) || r.includes(l)) {
      return right.length >= left.length ? right : left;
    }
    if (l.startsWith(r) || l.includes(r)) {
      return left.length >= right.length ? left : right;
    }
    return `${left} ${right}`.replace(/\s+/g, " ");
  }
}
