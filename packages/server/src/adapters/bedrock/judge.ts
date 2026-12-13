import type {
  BedrockConfig,
  SemanticJudge,
  SemanticJudgeInput,
  SemanticJudgeResult,
} from "@magellan/core";
import { normalizePromptText } from "@magellan/core";
import type { MagellanBedrockClient } from "./client.js";
import {
  buildJsonSchemaOutputConfig,
  extractConverseText,
} from "./client.js";
import { withRetryTimeout } from "./retry.js";
import { JUDGE_VERDICT_JSON_SCHEMA, judgeVerdictZod } from "./schemas.js";

/**
 * Bedrock radical-change judge via Converse + JSON-schema structured output.
 * Flag only when menu meaning is radically different (not paraphrases).
 * Do NOT send temperature (Ergo unsupported).
 */
export class BedrockSemanticJudge implements SemanticJudge {
  constructor(
    private readonly client: MagellanBedrockClient,
    private readonly config: Pick<
      BedrockConfig,
      "judgeModelId" | "maxTokens" | "timeoutMs" | "maxRetries"
    >,
  ) {}

  async judge(input: SemanticJudgeInput): Promise<SemanticJudgeResult> {
    if (
      normalizePromptText(input.baselineText) ===
      normalizePromptText(input.currentText)
    ) {
      return {
        radicallyDifferent: false,
        rationale: "Exact normalized match.",
      };
    }

    const userPrompt = [
      "You judge whether two IVR prompts are semantically radically different.",
      "Paraphrases, minor wording, or same menu options must NOT be flagged.",
      "Flag only when the menu meaning or offered paths change radically.",
      "",
      `baselineText: ${input.baselineText}`,
      `currentText: ${input.currentText}`,
      `cosineSimilarity: ${input.cosineSimilarity ?? "null"}`,
    ].join("\n");

    const raw = await withRetryTimeout(
      async () => {
        const out = await this.client.converse({
          modelId: this.config.judgeModelId,
          messages: [
            {
              role: "user",
              content: [{ text: userPrompt }],
            },
          ],
          inferenceConfig: {
            maxTokens: this.config.maxTokens,
          },
          outputConfig: buildJsonSchemaOutputConfig(
            "judge_verdict",
            JUDGE_VERDICT_JSON_SCHEMA,
            "Radical semantic change verdict",
          ),
        });
        return extractConverseText(out);
      },
      {
        maxRetries: this.config.maxRetries,
        timeoutMs: this.config.timeoutMs,
      },
    );

    return judgeVerdictZod.parse(JSON.parse(raw));
  }
}
