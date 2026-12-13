/**
 * Map Connect Streams contact lifecycle to Magellan call_state values.
 * Outbound early media is the window after dial starts while a remote IVR
 * may already be playing; sendDigits is valid there per Streams docs.
 */

export type MagellanCallState =
  | "idle"
  | "dialing"
  | "early_media"
  | "connected"
  | "ended"
  | "error";

export function mapOutboundContactPhase(input: {
  phase: "dial_requested" | "connecting" | "connected" | "ended" | "error";
  isOutbound: boolean;
}): MagellanCallState {
  switch (input.phase) {
    case "dial_requested":
      return "dialing";
    case "connecting":
      // Outbound connecting ≈ early media (remote prompt may already play).
      return input.isOutbound ? "early_media" : "dialing";
    case "connected":
      return "connected";
    case "ended":
      return "ended";
    case "error":
      return "error";
  }
}

export function resolveGapAfterMs(
  payloadGap: unknown,
  configuredGapMs: number,
): number {
  if (typeof payloadGap === "number" && Number.isFinite(payloadGap) && payloadGap >= 0) {
    return payloadGap;
  }
  if (typeof payloadGap === "string" && payloadGap.trim() !== "") {
    const n = Number(payloadGap);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return configuredGapMs;
}
