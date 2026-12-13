import type {
  CallStateEventPayload,
  DigitSentPayload,
  ErrorEventPayload,
  QueueEnvelope,
} from "../types/messages.js";

export type DesktopEventHandler = (
  event: QueueEnvelope<
    CallStateEventPayload | DigitSentPayload | ErrorEventPayload | Record<string, unknown>
  >,
) => void | Promise<void>;

/**
 * Agent desktop / softphone contract.
 * SimulatedDesktop and Streams CCP page both implement this command surface.
 */
export interface DesktopAdapter {
  readonly sessionId: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  onEvent(handler: DesktopEventHandler): void;
  dial(runId: string, destinationE164: string, queueArn?: string): Promise<void>;
  sendDigits(
    runId: string,
    digits: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void>;
  /** Speak a phrase into the call (TTS → virtual mic / sim). */
  speak(
    runId: string,
    text: string,
    stepId: string,
    gapAfterMs?: number,
  ): Promise<void>;
  hangup(runId: string, reason?: string): Promise<void>;
  mute(runId: string): Promise<void>;
  unmute(runId: string): Promise<void>;
  isReady(): boolean;
  /**
   * Optional: bind mic|acxd-conference|acxd-direct for this runId before dial
   * (RoutingDesktopAdapter). Ignored by sim / single-backend adapters.
   */
  bindRun?(runId: string, speechBackend?: string): void;
}
