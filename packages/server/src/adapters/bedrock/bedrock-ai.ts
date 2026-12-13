import type { BedrockConfig } from "@magellan/core";
import {
  createAwsBedrockClient,
  type MagellanBedrockClient,
} from "./client.js";
import { BedrockEmbeddings } from "./embeddings.js";
import { BedrockPlannerAI } from "./planner.js";
import { BedrockSemanticJudge } from "./judge.js";

export type { MagellanBedrockClient } from "./client.js";
export { createAwsBedrockClient } from "./client.js";
export { BedrockPlannerAI } from "./planner.js";
export { BedrockEmbeddings } from "./embeddings.js";
export { BedrockSemanticJudge } from "./judge.js";
export { withRetryTimeout, BedrockTimeoutError } from "./retry.js";

/** @deprecated Prefer BedrockConfig from @magellan/core */
export interface BedrockModels {
  region: string;
  plannerModelId: string;
  embeddingModelId: string;
  judgeModelId: string;
}

export function createBedrockAdapters(
  config: BedrockConfig,
  client: MagellanBedrockClient = createAwsBedrockClient(config.region),
): {
  plannerAI: BedrockPlannerAI;
  embeddings: BedrockEmbeddings;
  judge: BedrockSemanticJudge;
  client: MagellanBedrockClient;
} {
  return {
    client,
    plannerAI: new BedrockPlannerAI(client, config),
    embeddings: new BedrockEmbeddings(client, config),
    judge: new BedrockSemanticJudge(client, config),
  };
}
