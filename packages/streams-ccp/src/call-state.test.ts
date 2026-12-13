import { describe, expect, it } from "vitest";
import { mapOutboundContactPhase, resolveGapAfterMs } from "./call-state";

describe("mapOutboundContactPhase", () => {
  it("maps outbound connecting to early_media", () => {
    expect(
      mapOutboundContactPhase({ phase: "connecting", isOutbound: true }),
    ).toBe("early_media");
  });

  it("maps inbound connecting to dialing", () => {
    expect(
      mapOutboundContactPhase({ phase: "connecting", isOutbound: false }),
    ).toBe("dialing");
  });

  it("maps dial_requested to dialing", () => {
    expect(
      mapOutboundContactPhase({ phase: "dial_requested", isOutbound: true }),
    ).toBe("dialing");
  });
});

describe("resolveGapAfterMs", () => {
  it("prefers payload over config", () => {
    expect(resolveGapAfterMs(750, 400)).toBe(750);
  });

  it("falls back to config", () => {
    expect(resolveGapAfterMs(undefined, 400)).toBe(400);
  });
});
