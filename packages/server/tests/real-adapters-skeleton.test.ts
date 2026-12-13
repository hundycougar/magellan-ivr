import { describe, expect, it } from "vitest";
import { createRuntime } from "../src/runtime/create-runtime.js";
import { KvsTranscribeHearingAdapter } from "../src/adapters/kvs-transcribe/kvs-transcribe-hearing.js";
import { DEFAULT_TIMING } from "@magellan/core";
import { BedrockPlannerAI } from "../src/adapters/bedrock/bedrock-ai.js";

describe("real adapter skeletons", () => {
  it("createRuntime(real) wires Streams bridge + Bedrock defaults", async () => {
    const runtime = await createRuntime({
      mode: "real",
      dataDir: "./data/real-test",
    });
    expect(runtime.desktopBridge).toBeTruthy();
    expect(runtime.config.connect.ccpUrl).toContain("ccp-v2");
    expect(runtime.config.bedrock.plannerModelId).toBe("us.amazon.ergo-1.0");
    expect(runtime.config.bedrock.embeddingModelId).toBe(
      "amazon.titan-embed-text-v2:0",
    );
    expect(runtime.hearing).toBeInstanceOf(KvsTranscribeHearingAdapter);
    expect(runtime.plannerAI).toBeInstanceOf(BedrockPlannerAI);
    expect(runtime.backendNotes.some((n) => n.includes("Streams"))).toBe(true);
    expect(runtime.backendNotes.some((n) => n.includes("Bedrock"))).toBe(true);
  });

  it("honors BEDROCK_* env overrides", async () => {
    process.env.BEDROCK_PLANNER_MODEL_ID = "global.amazon.ergo-1.0";
    process.env.BEDROCK_JUDGE_MODEL_ID = "global.amazon.ergo-1.0";
    const runtime = await createRuntime({
      mode: "real",
      dataDir: "./data/real-test-bedrock",
    });
    expect(runtime.config.bedrock.plannerModelId).toBe("global.amazon.ergo-1.0");
    delete process.env.BEDROCK_PLANNER_MODEL_ID;
    delete process.env.BEDROCK_JUDGE_MODEL_ID;
  });

  it("KVS adapter exposes expected stream name for your-alias prefix", () => {
    const hearing = new KvsTranscribeHearingAdapter(DEFAULT_TIMING, "us-east-1");
    expect(hearing.expectedStreamName("abc-123")).toBe(
      "voicemail-connect-your-alias-contact-abc-123",
    );
  });
});
