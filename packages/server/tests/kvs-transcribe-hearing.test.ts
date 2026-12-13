import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TIMING } from "@magellan/core";
import { KvsTranscribeHearingAdapter } from "../src/adapters/kvs-transcribe/kvs-transcribe-hearing.js";
import { isRetryableHearingPipelineError } from "../src/adapters/kvs-transcribe/kvs-transcribe-hearing.js";
import { findEbmlMagicOffset } from "../src/adapters/kvs-transcribe/mkv-from-customer.js";
import {
  buildGetMediaStartSelector,
  resolveContactStream,
} from "../src/adapters/kvs-transcribe/stream-resolver.js";
import { chunkPcm } from "../src/adapters/kvs-transcribe/transcribe-pipe.js";
import type {
  MagellanKvsClient,
  MagellanTranscribeClient,
} from "../src/adapters/kvs-transcribe/types.js";

describe("resolveContactStream", () => {
  it("retries until DescribeStream succeeds (legacy prefix+contactId)", async () => {
    let attempts = 0;
    const send = vi.fn(async (cmd: { constructor: { name: string } }) => {
      if (cmd.constructor.name === "DescribeStreamCommand") {
        attempts += 1;
        if (attempts < 3) {
          throw new Error("ResourceNotFoundException");
        }
        return {
          StreamInfo: {
            StreamARN:
              "arn:aws:kinesisvideo:us-east-1:1:stream/voicemail-connect-your-alias-contact-c1/1",
          },
        };
      }
      return { StreamInfoList: [] };
    });

    const resolved = await resolveContactStream(
      { send },
      {
        streamPrefix: "voicemail-connect-your-alias-contact-",
        resolveTimeoutMs: 5_000,
        resolveRetryMs: 1,
        connectInstanceId: "inst",
        region: "us-east-1",
      },
      "c1",
    );
    expect(resolved.streamName).toBe("voicemail-connect-your-alias-contact-c1");
    expect(resolved.streamArn).toContain("voicemail-connect-your-alias-contact-c1");
    expect(attempts).toBe(3);
  });

  it("prefers Connect-assigned MediaStreams StreamARN over legacy name", async () => {
    const assignedArn =
      "arn:aws:kinesisvideo:us-east-1:1:stream/voicemail-connect-your-alias-contact-pooled-id/1711845717328";
    const kinesisSend = vi.fn(async () => {
      throw new Error("should not need DescribeStream when attributes hit");
    });
    const connectSend = vi.fn(async (cmd: { constructor: { name: string } }) => {
      if (cmd.constructor.name === "GetContactAttributesCommand") {
        return {
          Attributes: {
            "MediaStreams.Customer.Audio.StreamARN": assignedArn,
            "MediaStreams.Customer.Audio.StartFragmentNumber": "123",
          },
        };
      }
      return {};
    });

    const resolved = await resolveContactStream(
      { send: kinesisSend },
      {
        streamPrefix: "voicemail-connect-your-alias-contact-",
        resolveTimeoutMs: 5_000,
        resolveRetryMs: 1,
        connectInstanceId: "inst",
        region: "us-east-1",
      },
      "streams-contact-id",
      undefined,
      { send: connectSend },
    );
    expect(resolved.streamName).toBe(
      "voicemail-connect-your-alias-contact-pooled-id",
    );
    expect(resolved.streamArn).toBe(assignedArn);
    expect(resolved.startFragmentNumber).toBe("123");
    expect(kinesisSend).not.toHaveBeenCalled();
  });

  it("accepts magellanMediaStreamArn custom contact attributes", async () => {
    const assignedArn =
      "arn:aws:kinesisvideo:us-east-1:1:stream/voicemail-connect-your-alias-contact-x/1";
    const connectSend = vi.fn(async () => ({
      Attributes: {
        magellanMediaStreamArn: assignedArn,
        magellanMediaStartFragment: "9",
      },
    }));
    const resolved = await resolveContactStream(
      { send: vi.fn() },
      {
        streamPrefix: "voicemail-connect-your-alias-contact-",
        resolveTimeoutMs: 1_000,
        resolveRetryMs: 1,
        connectInstanceId: "inst",
        region: "us-east-1",
      },
      "c",
      undefined,
      { send: connectSend },
    );
    expect(resolved.streamName).toBe("voicemail-connect-your-alias-contact-x");
    expect(resolved.startFragmentNumber).toBe("9");
  });
});

describe("buildGetMediaStartSelector", () => {
  it("prefers SERVER_TIMESTAMP at call start over FRAGMENT_NUMBER", () => {
    const sel = buildGetMediaStartSelector({
      startFragmentNumber: "100",
      sinceMs: 1_700_000_000_000,
    });
    expect(sel.StartSelectorType).toBe("SERVER_TIMESTAMP");
    expect(sel.StartTimestamp?.getTime()).toBe(1_700_000_000_000 - 2_000);
  });

  it("uses Connect StartFragmentNumber as AfterFragmentNumber when no sinceMs", () => {
    const sel = buildGetMediaStartSelector({ startFragmentNumber: "100" });
    expect(sel.StartSelectorType).toBe("FRAGMENT_NUMBER");
    expect(sel.AfterFragmentNumber).toBe("100");
  });

  it("uses NOW on preferLiveTip retries and EARLIEST as last resort", () => {
    expect(
      buildGetMediaStartSelector({
        startFragmentNumber: "100",
        sinceMs: 1,
        preferLiveTip: true,
      }).StartSelectorType,
    ).toBe("NOW");
    expect(buildGetMediaStartSelector({}).StartSelectorType).toBe("EARLIEST");
  });
});

describe("chunkPcm", () => {
  it("splits oversized PCM into Transcribe-sized frames", async () => {
    const big = new Uint8Array(20_000);
    const out: number[] = [];
    for await (const part of chunkPcm(
      (async function* () {
        yield big;
      })(),
      8_000,
    )) {
      out.push(part.length);
    }
    expect(out).toEqual([8_000, 8_000, 4_000]);
  });

  it("keeps 16-bit sample alignment across odd network boundaries", async () => {
    const out: number[] = [];
    const parts: Uint8Array[] = [];
    for await (const part of chunkPcm(
      (async function* () {
        yield new Uint8Array([1, 2, 3]); // odd
        yield new Uint8Array([4, 5, 6, 7]); // odd total so far
        yield new Uint8Array([8]); // makes even
      })(),
      4,
    )) {
      out.push(part.length);
      parts.push(part);
    }
    expect(out.every((n) => n % 2 === 0)).toBe(true);
    expect(Buffer.concat(parts.map((p) => Buffer.from(p)))).toEqual(
      Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
    );
  });
});

describe("findEbmlMagicOffset", () => {
  it("skips preamble bytes before the EBML header", () => {
    const magic = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]);
    const padded = Buffer.concat([Buffer.from([0x00, 0xff, 0x10]), magic]);
    expect(findEbmlMagicOffset(padded)).toBe(3);
    expect(findEbmlMagicOffset(Buffer.from([1, 2, 3]))).toBe(-1);
  });
});

describe("isRetryableHearingPipelineError", () => {
  it("retries Transcribe event-stream checksum failures", () => {
    expect(
      isRetryableHearingPipelineError(
        new Error(
          "Pipeline error in @aws-sdk/eventstream-handler-node: Invalid checksum",
        ),
      ),
    ).toBe(true);
    expect(isRetryableHearingPipelineError(new Error("KVS stream not available"))).toBe(
      false,
    );
  });
});

describe("KvsTranscribeHearingAdapter", () => {
  it("emits transcript_segment and prompt_end for TALKING-path audio", async () => {
    const events: Array<{ name: string; text?: string }> = [];

    const kvs: MagellanKvsClient = {
      resolveStream: async (contactId) => ({
        streamName: `voicemail-connect-your-alias-contact-${contactId}`,
        streamArn: `arn:aws:kinesisvideo:us-east-1:1:stream/x/${contactId}`,
      }),
      getMediaChunks: async function* () {
        // MKV parsing is bypassed: transcribe client consumes this iterable's
        // downstream PCM via our mocked extract path — here we feed empty MKV
        // and drive transcript via the mocked Transcribe client only.
        yield new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
      },
    };

    const transcribe: MagellanTranscribeClient = {
      streamTranscript: async function* (_pcm, signal) {
        yield {
          text: "Please pick a language",
          isPartial: true,
          startMs: 0,
          endMs: 400,
        };
        yield {
          text: "Please pick a language",
          isPartial: false,
          startMs: 0,
          endMs: 900,
        };
        // Hold briefly so silence ticker can fire prompt_end.
        const start = Date.now();
        while (!signal.aborted && Date.now() - start < 1_200) {
          await new Promise((r) => setTimeout(r, 50));
        }
      },
    };

    const hearing = new KvsTranscribeHearingAdapter({
      timing: {
        ...DEFAULT_TIMING,
        promptSilenceMs: 300,
        promptMinMs: 100,
      },
      region: "us-east-1",
      hearing: { silenceTickMs: 50, resolveRetryMs: 1, resolveTimeoutMs: 1_000 },
      kvs,
      transcribe,
    });

    hearing.onEvent((e) => {
      const payload = e.payload as { text?: string };
      events.push({ name: e.name, text: payload.text });
    });

    // Bypass MKV: stub extract by making getMedia end quickly and still having
    // transcribe yield. extractFromCustomerPcm may produce no PCM; streamTranscript
    // is still invoked and yields our mocked chunks.
    await hearing.startForContact({
      runId: "run-1",
      contactId: "contact-talking",
      sessionId: "sess-1",
    });

    const deadline = Date.now() + 4_000;
    while (
      Date.now() < deadline &&
      !events.some((e) => e.name === "prompt_end")
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }

    await hearing.stopForContact("run-1");

    expect(events.some((e) => e.name === "transcript_segment")).toBe(true);
    expect(
      events.some(
        (e) =>
          e.name === "transcript_segment" &&
          e.text?.includes("pick a language"),
      ),
    ).toBe(true);
    expect(events.some((e) => e.name === "prompt_end")).toBe(true);
    expect(
      events.find((e) => e.name === "prompt_end")?.text,
    ).toMatch(/language/i);
  });

  it("auto-retries Transcribe checksum failures then resumes", async () => {
    const events: Array<{ name: string; code?: string }> = [];
    let transcriptCalls = 0;
    const kvs: MagellanKvsClient = {
      resolveStream: async (contactId) => ({
        streamName: `voicemail-connect-your-alias-contact-${contactId}`,
        streamArn: `arn:aws:kinesisvideo:us-east-1:1:stream/x/${contactId}`,
        startFragmentNumber: "42",
      }),
      getMediaChunks: async function* () {
        yield new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
      },
    };
    const transcribe: MagellanTranscribeClient = {
      streamTranscript: async function* (_pcm, signal) {
        transcriptCalls += 1;
        if (transcriptCalls === 1) {
          throw new Error(
            "Pipeline error in @aws-sdk/eventstream-handler-node: Invalid checksum",
          );
        }
        yield {
          text: "Press 1 for English",
          isPartial: false,
          startMs: 0,
          endMs: 500,
        };
        const start = Date.now();
        while (!signal.aborted && Date.now() - start < 800) {
          await new Promise((r) => setTimeout(r, 40));
        }
      },
    };

    const hearing = new KvsTranscribeHearingAdapter({
      timing: {
        ...DEFAULT_TIMING,
        promptSilenceMs: 200,
        promptMinMs: 50,
      },
      region: "us-east-1",
      hearing: { silenceTickMs: 40, resolveRetryMs: 1, resolveTimeoutMs: 1_000 },
      kvs,
      transcribe,
      maxPipelineRetries: 3,
    });
    hearing.onEvent((e) => {
      const payload = e.payload as { code?: string };
      events.push({ name: e.name, code: payload.code });
    });

    await hearing.startForContact({
      runId: "run-retry",
      contactId: "c-retry",
      sessionId: "s",
    });

    const deadline = Date.now() + 5_000;
    while (
      Date.now() < deadline &&
      !events.some((e) => e.name === "prompt_end")
    ) {
      await new Promise((r) => setTimeout(r, 40));
    }
    await hearing.stopForContact("run-retry");

    expect(transcriptCalls).toBeGreaterThanOrEqual(2);
    expect(events.some((e) => e.code === "hearing_pipeline_retry")).toBe(true);
    expect(events.some((e) => e.name === "transcript_segment")).toBe(true);
    expect(events.some((e) => e.name === "prompt_end")).toBe(true);
    expect(events.some((e) => e.code === "hearing_pipeline_failed")).toBe(false);
  });

  it("is idempotent for the same run/contact and stops cleanly", async () => {
    let resolveCalls = 0;
    const kvs: MagellanKvsClient = {
      resolveStream: async () => {
        resolveCalls += 1;
        return {
          streamName: "voicemail-connect-your-alias-contact-c",
          streamArn: "arn:aws:kinesisvideo:us-east-1:1:stream/x/c",
        };
      },
      getMediaChunks: async function* (_s, signal) {
        while (!signal.aborted) {
          await new Promise((r) => setTimeout(r, 20));
        }
      },
    };
    const transcribe: MagellanTranscribeClient = {
      streamTranscript: async function* (_pcm, signal) {
        while (!signal.aborted) {
          await new Promise((r) => setTimeout(r, 20));
        }
      },
    };

    const hearing = new KvsTranscribeHearingAdapter({
      timing: DEFAULT_TIMING,
      region: "us-east-1",
      kvs,
      transcribe,
    });

    await hearing.startForContact({
      runId: "r",
      contactId: "c",
      sessionId: "s",
    });
    await hearing.startForContact({
      runId: "r",
      contactId: "c",
      sessionId: "s",
    });
    await hearing.stopForContact("r");
    expect(resolveCalls).toBe(1);
  });
});
