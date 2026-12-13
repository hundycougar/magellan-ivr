/**
 * Browser Streams page ↔ server desktop bridge protocol.
 * Used by the real adapter path; simulation does not need this.
 */

export type BridgeClientMessage =
  | {
      type: "hello";
      sessionId: string;
      agentUser?: string;
    }
  | {
      type: "event";
      runId: string;
      name: string;
      contactId?: string | null;
      payload: Record<string, unknown>;
    }
  | {
      type: "error";
      runId?: string;
      code: string;
      message: string;
      retryable: boolean;
    }
  | {
      type: "command_ack";
      runId: string;
      commandId: string;
      ok: boolean;
      detail?: string;
    };

export type BridgeServerMessage =
  | {
      type: "command";
      commandId: string;
      runId: string;
      name:
        | "dial"
        | "send_digits"
        | "say"
        | "conference_speak"
        | "hangup"
        | "mute"
        | "unmute";
      payload: Record<string, unknown>;
    }
  | {
      type: "config";
      timing: {
        toneGapAfterMs: number;
        promptSilenceMs: number;
        promptMinMs: number;
        promptEndTimeoutMs: number;
      };
      connect: {
        ccpUrl: string;
        region: string;
        instanceAlias: string;
        approvedOrigin: string;
      };
    }
  | {
      type: "ping";
    };
