import { afterEach, describe, expect, it } from "vitest";
import { loadAppConfig } from "../src/config/app.js";

describe("Bedrock config defaults", () => {
  afterEach(() => {
    delete process.env.BEDROCK_PLANNER_MODEL_ID;
    delete process.env.BEDROCK_EMBEDDING_MODEL_ID;
    delete process.env.BEDROCK_JUDGE_MODEL_ID;
    delete process.env.BEDROCK_EMBEDDING_DIMENSIONS;
  });

  it("defaults to Ergo US profile and Titan v2 1024", () => {
    const cfg = loadAppConfig();
    expect(cfg.bedrock.plannerModelId).toBe("us.amazon.ergo-1.0");
    expect(cfg.bedrock.judgeModelId).toBe("us.amazon.ergo-1.0");
    expect(cfg.bedrock.embeddingModelId).toBe("amazon.titan-embed-text-v2:0");
    expect(cfg.bedrock.embeddingDimensions).toBe(1024);
    expect(cfg.bedrock.maxTokens).toBe(8192);
  });

  it("allows env overrides", () => {
    process.env.BEDROCK_PLANNER_MODEL_ID = "global.amazon.ergo-1.0";
    process.env.BEDROCK_EMBEDDING_DIMENSIONS = "512";
    const cfg = loadAppConfig();
    expect(cfg.bedrock.plannerModelId).toBe("global.amazon.ergo-1.0");
    expect(cfg.bedrock.embeddingDimensions).toBe(512);
  });
});
