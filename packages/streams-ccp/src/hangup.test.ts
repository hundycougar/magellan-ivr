import { describe, expect, it } from "vitest";
import {
  chooseHangupAction,
  isBenignHangupError,
} from "./hangup";

describe("chooseHangupAction", () => {
  it("noops when there is no contact", () => {
    expect(chooseHangupAction({ hasContact: false })).toEqual({
      kind: "noop",
      reason: "already_idle",
    });
  });

  it("destroys the agent connection while TALKING / CONNECTED", () => {
    expect(
      chooseHangupAction({
        hasContact: true,
        contactStatusType: "CONNECTED",
        connectionStatusType: "CONNECTED",
      }).kind,
    ).toBe("destroy_connection");

    expect(
      chooseHangupAction({
        hasContact: true,
        contactStatusType: "talking",
        connectionStatusType: "CONNECTED",
      }).kind,
    ).toBe("destroy_connection");

    expect(
      chooseHangupAction({
        hasContact: true,
        contactStatusType: "CONNECTING",
        connectionStatusType: "CONNECTING",
      }).kind,
    ).toBe("destroy_connection");
  });

  it("clears the contact in ACW / ENDED", () => {
    expect(
      chooseHangupAction({
        hasContact: true,
        contactStatusType: "ENDED",
      }).kind,
    ).toBe("clear_contact");

    expect(
      chooseHangupAction({
        hasContact: true,
        contactStatusType: "ACW",
      }).kind,
    ).toBe("clear_contact");
  });
});

describe("isBenignHangupError", () => {
  it("treats already-ended style errors as benign", () => {
    expect(isBenignHangupError(new Error("Contact already destroyed"))).toBe(
      true,
    );
    expect(
      isBenignHangupError(
        new Error("InvalidStateException: Cannot clear contact: invalid state TALKING"),
      ),
    ).toBe(false);
  });
});
