import { describe, expect, it, vi } from "vitest";
import {
  BedrockTimeoutError,
  defaultIsRetryable,
  withRetryTimeout,
} from "../../src/adapters/bedrock/retry.js";

describe("withRetryTimeout", () => {
  it("returns on first success", async () => {
    const fn = vi.fn(async () => 42);
    await expect(
      withRetryTimeout(fn, { maxRetries: 2, timeoutMs: 1000 }),
    ).resolves.toBe(42);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries retryable errors then succeeds", async () => {
    const err = Object.assign(new Error("throttle"), {
      name: "ThrottlingException",
      $metadata: { httpStatusCode: 429 },
    });
    const fn = vi
      .fn()
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce("ok");
    await expect(
      withRetryTimeout(fn, {
        maxRetries: 2,
        timeoutMs: 1000,
        baseDelayMs: 1,
      }),
    ).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-retryable errors", async () => {
    const err = Object.assign(new Error("bad"), {
      name: "ValidationException",
      $metadata: { httpStatusCode: 400 },
    });
    const fn = vi.fn().mockRejectedValue(err);
    await expect(
      withRetryTimeout(fn, { maxRetries: 3, timeoutMs: 1000, baseDelayMs: 1 }),
    ).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("times out", async () => {
    await expect(
      withRetryTimeout(
        async () => new Promise((r) => setTimeout(r, 500)),
        { maxRetries: 0, timeoutMs: 20, baseDelayMs: 1 },
      ),
    ).rejects.toBeInstanceOf(BedrockTimeoutError);
  });
});

describe("defaultIsRetryable", () => {
  it("treats 429 as retryable", () => {
    expect(
      defaultIsRetryable({ $metadata: { httpStatusCode: 429 } }),
    ).toBe(true);
  });
});
