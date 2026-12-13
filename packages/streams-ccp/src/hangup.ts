/**
 * Choose how to hang up a Streams voice contact.
 *
 * Live/talking (CONNECTED / CONNECTING): end via agent connection.destroy().
 * contact.clear() only works once the contact is no longer actively worked
 * (ENDED / ACW / ERROR / MISSED / REJECTED). Using clear() while TALKING
 * raises InvalidStateException.
 */

export type HangupAction =
  | { kind: "noop"; reason: "already_idle" }
  | { kind: "destroy_connection"; reason: string }
  | { kind: "clear_contact"; reason: string };

const CLEARABLE = new Set([
  "ENDED",
  "ACW",
  "ERROR",
  "MISSED",
  "REJECTED",
  "DESTROYED",
]);

const LIVE = new Set([
  "CONNECTED",
  "CONNECTING",
  "INCOMING",
  "PENDING",
  "INIT",
  "TALKING",
]);

export function normalizeContactStatusType(
  raw: string | null | undefined,
): string {
  return (raw ?? "").trim().toUpperCase();
}

export function chooseHangupAction(input: {
  hasContact: boolean;
  contactStatusType?: string | null;
  connectionStatusType?: string | null;
}): HangupAction {
  if (!input.hasContact) {
    return { kind: "noop", reason: "already_idle" };
  }

  const contactStatus = normalizeContactStatusType(input.contactStatusType);
  const connectionStatus = normalizeContactStatusType(
    input.connectionStatusType,
  );

  if (CLEARABLE.has(contactStatus)) {
    return {
      kind: "clear_contact",
      reason: `contact_status=${contactStatus || "unknown"}`,
    };
  }

  if (
    LIVE.has(contactStatus) ||
    LIVE.has(connectionStatus) ||
    contactStatus === "" ||
    connectionStatus === "CONNECTED"
  ) {
    return {
      kind: "destroy_connection",
      reason: `live contact_status=${contactStatus || "unknown"} connection_status=${connectionStatus || "unknown"}`,
    };
  }

  // Unknown: prefer destroy for safety while a softphone connection exists.
  if (connectionStatus) {
    return {
      kind: "destroy_connection",
      reason: `fallback_destroy contact_status=${contactStatus || "unknown"} connection_status=${connectionStatus}`,
    };
  }

  return {
    kind: "clear_contact",
    reason: `fallback_clear contact_status=${contactStatus || "unknown"}`,
  };
}

/** Treat Streams "already ended" style failures as a successful hangup. */
export function isBenignHangupError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const upper = message.toUpperCase();
  return (
    upper.includes("ALREADY") ||
    upper.includes("DESTROYED") ||
    upper.includes("NO CONTACT") ||
    upper.includes("NOT FOUND") ||
    (upper.includes("INVALIDSTATE") && upper.includes("ENDED"))
  );
}
