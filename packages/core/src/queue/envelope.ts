import type { MessageDirection, QueueEnvelope } from "../types/messages.js";
import { newId, nowIso } from "../util/ids.js";

export function makeEnvelope<TPayload extends object>(input: {
  runId: string;
  sessionId: string;
  direction: MessageDirection;
  name: string;
  payload: TPayload;
  contactId?: string | null;
}): QueueEnvelope<TPayload> {
  return {
    schemaVersion: 1,
    messageId: newId(),
    runId: input.runId,
    sessionId: input.sessionId,
    contactId: input.contactId ?? null,
    ts: nowIso(),
    direction: input.direction,
    name: input.name,
    payload: input.payload,
  };
}
