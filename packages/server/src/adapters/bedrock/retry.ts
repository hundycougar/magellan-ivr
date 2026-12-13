export interface RetryOptions {
  maxRetries: number;
  timeoutMs: number;
  /** Base delay for exponential backoff (ms). */
  baseDelayMs?: number;
  isRetryable?: (err: unknown) => boolean;
}

export class BedrockTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Bedrock call timed out after ${timeoutMs}ms`);
    this.name = "BedrockTimeoutError";
  }
}

export function defaultIsRetryable(err: unknown): boolean {
  if (err instanceof BedrockTimeoutError) return true;
  const e = err as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
    Code?: string;
    code?: string;
  };
  const status = e.$metadata?.httpStatusCode;
  if (status === 429 || status === 503 || status === 502 || status === 504) {
    return true;
  }
  const name = e.name ?? e.Code ?? e.code ?? "";
  return [
    "ThrottlingException",
    "ServiceUnavailableException",
    "ModelTimeoutException",
    "InternalServerException",
    "TimeoutError",
    "BedrockTimeoutError",
  ].includes(name);
}

export async function withRetryTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxRetries + 1);
  const baseDelay = options.baseDelayMs ?? 250;
  const isRetryable = options.isRetryable ?? defaultIsRetryable;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      options.timeoutMs,
    );
    try {
      const result = await Promise.race([
        fn(controller.signal),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener("abort", () => {
            reject(new BedrockTimeoutError(options.timeoutMs));
          });
        }),
      ]);
      clearTimeout(timer);
      return result;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      const retry = attempt < maxAttempts - 1 && isRetryable(err);
      if (!retry) throw err;
      const delay = baseDelay * 2 ** attempt;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError;
}
