/** Queue envelope shared by commands and events (plan section 5). */

export type MessageDirection = "command" | "event";

export interface QueueEnvelope<TPayload = Record<string, unknown>> {
  schemaVersion: 1;
  messageId: string;
  runId: string;
  sessionId: string;
  contactId: string | null;
  ts: string;
  direction: MessageDirection;
  name: string;
  payload: TPayload;
}

export type CallState =
  | "idle"
  | "dialing"
  | "early_media"
  | "connected"
  | "ended"
  | "error";

export interface DialCommandPayload {
  destinationE164: string;
  queueArn?: string;
}

export interface WaitCommandPayload {
  ms: number;
  reason?: string;
}

export interface WaitForPromptEndPayload {
  timeoutMs: number;
  silenceMs?: number;
  minMs?: number;
  waitId?: string;
  stepId?: string;
}

export interface SendDigitsPayload {
  digits: string;
  stepId: string;
  gapAfterMs?: number;
}

export interface HangupPayload {
  reason?: string;
}

export interface PausePayload {
  reason?: string;
}

export interface CallStateEventPayload {
  state: CallState;
  contactId?: string;
  connectionId?: string;
  detail?: string;
}

export interface TranscriptSegmentPayload {
  text: string;
  isPartial: boolean;
  startMs: number;
  endMs: number;
  track: "from_customer" | "to_customer";
}

export interface PromptEndPayload {
  promptId: string;
  text: string;
  startMs: number;
  endMs: number;
  confidence?: number;
}

export interface DigitSentPayload {
  digits: string;
  stepId: string;
  clientTs: string;
}

export interface ErrorEventPayload {
  code: string;
  message: string;
  retryable: boolean;
}

export interface DesktopReadyPayload {
  sessionId: string;
  agentUser: string;
}

export type CommandName =
  | "dial"
  | "wait"
  | "wait_for_prompt_end"
  | "send_digits"
  | "say"
  | "mute"
  | "unmute"
  | "pause"
  | "resume"
  | "hangup"
  | "cancel_wait";

export type EventName =
  | "call_state"
  | "transcript_segment"
  | "prompt_end"
  | "digit_sent"
  | "say_started"
  | "say_finished"
  | "run_paused"
  | "run_resumed"
  | "desktop_ready"
  | "error";
