/** Default Bedrock model ids (override via env). */

export const DEFAULT_BEDROCK_REGION = "us-east-1";

/** Amazon Ergo 1.0 US inference profile (required; foundation id alone is rejected). */
export const DEFAULT_BEDROCK_PLANNER_MODEL_ID = "us.amazon.ergo-1.0";

/** Same Ergo profile for radical-change semantic judge. */
export const DEFAULT_BEDROCK_JUDGE_MODEL_ID = "us.amazon.ergo-1.0";

/** Titan Text Embeddings V2 (InvokeModel); Magellan uses 1024 dims. */
export const DEFAULT_BEDROCK_EMBEDDING_MODEL_ID = "amazon.titan-embed-text-v2:0";

export const DEFAULT_BEDROCK_EMBEDDING_DIMENSIONS = 1024;

/** Ergo docs recommend maxTokens >= 8192 because reasoning is always on. */
export const DEFAULT_BEDROCK_MAX_TOKENS = 8192;

export const DEFAULT_BEDROCK_TIMEOUT_MS = 60_000;
export const DEFAULT_BEDROCK_MAX_RETRIES = 3;
