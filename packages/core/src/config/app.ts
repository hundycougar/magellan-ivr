import { loadTimingConfig, type TimingConfig } from "./timing.js";
import {
  DEFAULT_BEDROCK_EMBEDDING_DIMENSIONS,
  DEFAULT_BEDROCK_EMBEDDING_MODEL_ID,
  DEFAULT_BEDROCK_JUDGE_MODEL_ID,
  DEFAULT_BEDROCK_MAX_RETRIES,
  DEFAULT_BEDROCK_MAX_TOKENS,
  DEFAULT_BEDROCK_PLANNER_MODEL_ID,
  DEFAULT_BEDROCK_REGION,
  DEFAULT_BEDROCK_TIMEOUT_MS,
} from "./bedrock-defaults.js";

export type MagellanMode = "simulation" | "real";

/** How Magellan delivers spoken phrases into the call. */
export type SpeechBackendKind = "mic" | "acxd-conference" | "acxd-direct";

export interface ConnectConfig {
  instanceAlias: string;
  region: string;
  ccpUrl: string;
  approvedOrigin: string;
}

/** ACXD Speak app / flow / conference endpoint IDs (after operator approvals). */
export interface AcxdSpeechConfig {
  workspaceId: string;
  applicationId: string;
  alias: string;
  /** Outbound SOVC flow (acxd-direct) and/or inbound speak flow id. */
  speakFlowId: string;
  /** DID for Streams addConnection conference leg (acxd-conference). */
  speakEndpointE164: string;
  /** Optional quick-connect ARN instead of DID (acxd-conference). */
  speakQuickConnectArn: string;
  /**
   * Explicit arming flag — even with IDs set, Magellan will not call Connect
   * speak APIs until MAGELLAN_ACXD_SPEECH_WIRED=1 after flow/app approval.
   */
  wired: boolean;
}

export interface BedrockConfig {
  region: string;
  plannerModelId: string;
  embeddingModelId: string;
  judgeModelId: string;
  embeddingDimensions: number;
  maxTokens: number;
  timeoutMs: number;
  maxRetries: number;
}

export interface AppConfig {
  mode: MagellanMode;
  dataDir: string;
  port: number;
  webOrigin: string;
  timing: TimingConfig;
  connect: ConnectConfig;
  bedrock: BedrockConfig;
  simIvrTreePath: string;
  /** Default mic. acxd-conference / acxd-direct are skeletons until approved. */
  speechBackend: SpeechBackendKind;
  acxdSpeech: AcxdSpeechConfig;
}

export function loadAppConfig(
  overrides: Partial<AppConfig> = {},
): AppConfig {
  const modeEnv = process.env.MAGELLAN_MODE?.toLowerCase();
  const mode: MagellanMode =
    overrides.mode ??
    (modeEnv === "real" ? "real" : "simulation");

  const speechEnv = process.env.MAGELLAN_SPEECH_BACKEND?.toLowerCase();
  const speechBackend: SpeechBackendKind =
    overrides.speechBackend ??
    (speechEnv === "acxd-direct"
      ? "acxd-direct"
      : speechEnv === "acxd-conference" || speechEnv === "acxd"
        ? "acxd-conference"
        : "mic");

  return {
    mode,
    dataDir: overrides.dataDir ?? process.env.MAGELLAN_DATA_DIR ?? "./data",
    port: overrides.port ?? Number(process.env.PORT ?? 8787),
    webOrigin:
      overrides.webOrigin ?? process.env.WEB_ORIGIN ?? "http://localhost:5173",
    timing: loadTimingConfig(overrides.timing),
    connect: {
      instanceAlias:
        process.env.CONNECT_INSTANCE_ALIAS ??
        overrides.connect?.instanceAlias ??
        "your-alias",
      region:
        process.env.CONNECT_REGION ?? overrides.connect?.region ?? "us-east-1",
      ccpUrl:
        process.env.CONNECT_CCP_URL ??
        overrides.connect?.ccpUrl ??
        "https://your-alias.my.connect.aws/ccp-v2/",
      approvedOrigin:
        process.env.CONNECT_APPROVED_ORIGIN ??
        overrides.connect?.approvedOrigin ??
        "http://localhost:5174",
    },
    speechBackend,
    acxdSpeech: {
      workspaceId:
        process.env.MAGELLAN_ACXD_WORKSPACE_ID ??
        overrides.acxdSpeech?.workspaceId ??
        "",
      applicationId:
        process.env.MAGELLAN_ACXD_APPLICATION_ID ??
        overrides.acxdSpeech?.applicationId ??
        "",
      alias:
        process.env.MAGELLAN_ACXD_ALIAS ??
        overrides.acxdSpeech?.alias ??
        "lab",
      speakFlowId:
        process.env.MAGELLAN_ACXD_SPEAK_FLOW_ID ??
        overrides.acxdSpeech?.speakFlowId ??
        "",
      speakEndpointE164:
        process.env.MAGELLAN_ACXD_SPEAK_ENDPOINT_E164 ??
        overrides.acxdSpeech?.speakEndpointE164 ??
        "",
      speakQuickConnectArn:
        process.env.MAGELLAN_ACXD_SPEAK_QUICK_CONNECT_ARN ??
        overrides.acxdSpeech?.speakQuickConnectArn ??
        "",
      wired:
        overrides.acxdSpeech?.wired ??
        process.env.MAGELLAN_ACXD_SPEECH_WIRED === "1",
    },
    bedrock: {
      region:
        process.env.AWS_REGION ??
        process.env.BEDROCK_REGION ??
        overrides.bedrock?.region ??
        DEFAULT_BEDROCK_REGION,
      plannerModelId:
        process.env.BEDROCK_PLANNER_MODEL_ID ??
        overrides.bedrock?.plannerModelId ??
        DEFAULT_BEDROCK_PLANNER_MODEL_ID,
      embeddingModelId:
        process.env.BEDROCK_EMBEDDING_MODEL_ID ??
        overrides.bedrock?.embeddingModelId ??
        DEFAULT_BEDROCK_EMBEDDING_MODEL_ID,
      judgeModelId:
        process.env.BEDROCK_JUDGE_MODEL_ID ??
        overrides.bedrock?.judgeModelId ??
        DEFAULT_BEDROCK_JUDGE_MODEL_ID,
      embeddingDimensions: envInt(
        "BEDROCK_EMBEDDING_DIMENSIONS",
        overrides.bedrock?.embeddingDimensions ??
          DEFAULT_BEDROCK_EMBEDDING_DIMENSIONS,
      ),
      maxTokens: envInt(
        "BEDROCK_MAX_TOKENS",
        overrides.bedrock?.maxTokens ?? DEFAULT_BEDROCK_MAX_TOKENS,
      ),
      timeoutMs: envInt(
        "BEDROCK_TIMEOUT_MS",
        overrides.bedrock?.timeoutMs ?? DEFAULT_BEDROCK_TIMEOUT_MS,
      ),
      maxRetries: envInt(
        "BEDROCK_MAX_RETRIES",
        overrides.bedrock?.maxRetries ?? DEFAULT_BEDROCK_MAX_RETRIES,
      ),
    },
    simIvrTreePath:
      overrides.simIvrTreePath ??
      process.env.MAGELLAN_SIM_IVR_TREE ??
      // Resolved from process.cwd(); prefer repo root when running via pnpm.
      defaultSimIvrTreePath(),
  };
}

function defaultSimIvrTreePath(): string {
  // When cwd is packages/server (pnpm filter), climb to monorepo root.
  const marker = "packages/sim/fixtures/sample-ivr-tree.json";
  const candidates = [
    `./${marker}`,
    `../sim/fixtures/sample-ivr-tree.json`,
    `../../packages/sim/fixtures/sample-ivr-tree.json`,
  ];
  return candidates[0]!;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
