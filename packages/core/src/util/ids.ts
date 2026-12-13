import { randomUUID } from "node:crypto";

export function newId(): string {
  return randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Stable destination key from E.164 (digits only, keep leading + as plus). */
export function destinationIdFromE164(e164: string): string {
  const trimmed = e164.trim();
  if (!trimmed) throw new Error("destinationE164 is required");
  const normalized = trimmed.replace(/[^\d+]/g, "");
  if (!normalized.startsWith("+") || normalized.length < 8) {
    throw new Error(`Invalid E.164 destination: ${e164}`);
  }
  return normalized.replace("+", "plus");
}

export function normalizePromptText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
