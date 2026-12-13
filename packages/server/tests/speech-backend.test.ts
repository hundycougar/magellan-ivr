import { describe, expect, it } from "vitest";
import {
  AcxdConferenceSpeechBackend,
  AcxdDirectSpeechBackend,
  createSpeechBackend,
  MicSpeechBackend,
  parseSpeechBackendKind,
} from "../src/adapters/tts/speech-backend.js";
import { StubTtsAdapter } from "../src/adapters/tts/polly-tts.js";
import { loadAppConfig } from "@magellan/core";

describe("speech backend selection", () => {
  it("parses mic, acxd-conference, acxd-direct (legacy acxd→conference)", () => {
    expect(parseSpeechBackendKind(undefined)).toBe("mic");
    expect(parseSpeechBackendKind("mic")).toBe("mic");
    expect(parseSpeechBackendKind("acxd")).toBe("acxd-conference");
    expect(parseSpeechBackendKind("acxd-conference")).toBe("acxd-conference");
    expect(parseSpeechBackendKind("acxd-direct")).toBe("acxd-direct");
    expect(() => parseSpeechBackendKind("fax")).toThrow(/Invalid/);
  });

  it("createSpeechBackend returns mic by default", async () => {
    const backend = createSpeechBackend({
      kind: "mic",
      tts: new StubTtsAdapter(),
    });
    expect(backend).toBeInstanceOf(MicSpeechBackend);
    const result = await backend.speak({
      runId: "r1",
      contactId: null,
      text: "billing",
      stepId: "s1",
    });
    expect(result.backend).toBe("mic");
    expect(result.durationHintMs).toBeGreaterThan(0);
  });

  it("acxd-conference stub refuses speak until wired", async () => {
    const backend = createSpeechBackend({
      kind: "acxd-conference",
      tts: new StubTtsAdapter(),
      acxd: { wired: false },
    });
    expect(backend).toBeInstanceOf(AcxdConferenceSpeechBackend);
    await expect(
      backend.speak({
        runId: "r1",
        contactId: "c1",
        text: "billing",
        stepId: "s1",
      }),
    ).rejects.toThrow(/acxd-conference|not wired|the operator must approve/i);
  });

  it("acxd-conference wired needs Streams conference handler", async () => {
    const backend = createSpeechBackend({
      kind: "acxd-conference",
      tts: new StubTtsAdapter(),
      acxd: {
        wired: true,
        speakEndpointE164: "+15555550122",
      },
    });
    expect(backend).toBeInstanceOf(AcxdConferenceSpeechBackend);
    await expect(
      backend.speak({
        runId: "r1",
        contactId: "c1",
        text: "billing",
        stepId: "s1",
      }),
    ).rejects.toThrow(/conference_speak handler/i);
  });

  it("acxd-conference wired calls conference handler", async () => {
    const backend = createSpeechBackend({
      kind: "acxd-conference",
      tts: new StubTtsAdapter(),
      acxd: {
        wired: true,
        speakEndpointE164: "+15555550122",
      },
    }) as AcxdConferenceSpeechBackend;
    let seen = "";
    backend.setConferenceSpeak(async (input) => {
      seen = input.text;
    });
    const result = await backend.speak({
      runId: "r1",
      contactId: "c1",
      text: "billing",
      stepId: "s1",
    });
    expect(seen).toBe("billing");
    expect(result.backend).toBe("acxd-conference");
    expect(result.durationHintMs).toBeGreaterThan(0);
  });

  it("acxd-direct stub refuses speak until wired", async () => {
    const backend = createSpeechBackend({
      kind: "acxd-direct",
      tts: new StubTtsAdapter(),
      acxd: { wired: false },
    });
    expect(backend).toBeInstanceOf(AcxdDirectSpeechBackend);
    await expect(
      backend.speak({
        runId: "r1",
        contactId: null,
        text: "support",
        stepId: "s2",
      }),
    ).rejects.toThrow(/acxd-direct|not wired|the operator must approve/i);
  });

  it("loadAppConfig exposes conference/direct speech backends", () => {
    expect(loadAppConfig({ speechBackend: "acxd-conference" }).speechBackend).toBe(
      "acxd-conference",
    );
    expect(loadAppConfig({ speechBackend: "acxd-direct" }).speechBackend).toBe(
      "acxd-direct",
    );
    const prevWired = process.env.MAGELLAN_ACXD_SPEECH_WIRED;
    const prevEndpoint = process.env.MAGELLAN_ACXD_SPEAK_ENDPOINT_E164;
    delete process.env.MAGELLAN_ACXD_SPEECH_WIRED;
    delete process.env.MAGELLAN_ACXD_SPEAK_ENDPOINT_E164;
    try {
      const cfg = loadAppConfig({ speechBackend: "acxd-direct" });
      expect(cfg.acxdSpeech.wired).toBe(false);
      expect(cfg.acxdSpeech.speakEndpointE164).toBe("");
    } finally {
      if (prevWired === undefined) delete process.env.MAGELLAN_ACXD_SPEECH_WIRED;
      else process.env.MAGELLAN_ACXD_SPEECH_WIRED = prevWired;
      if (prevEndpoint === undefined) delete process.env.MAGELLAN_ACXD_SPEAK_ENDPOINT_E164;
      else process.env.MAGELLAN_ACXD_SPEAK_ENDPOINT_E164 = prevEndpoint;
    }
  });
});
