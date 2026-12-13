import type {
  PromptEndPayload,
  QueueEnvelope,
  TranscriptSegmentPayload,
} from "../types/messages.js";

export type HearingEventHandler = (
  event: QueueEnvelope<
    TranscriptSegmentPayload | PromptEndPayload | Record<string, unknown>
  >,
) => void | Promise<void>;

/**
 * Hearing pipeline: KVS + Transcribe in real mode; scripted fake IVR in simulation.
 */
export interface HearingAdapter {
  startForContact(input: {
    runId: string;
    contactId: string;
    sessionId: string;
  }): Promise<void>;
  stopForContact(runId: string): Promise<void>;
  onEvent(handler: HearingEventHandler): void;
  /**
   * Simulation hook: notify hearing that digits were accepted so the fake IVR can advance.
   * Real adapters ignore this (IVR advances from PSTN audio).
   */
  notifyDigits?(runId: string, digits: string): Promise<void>;
}
