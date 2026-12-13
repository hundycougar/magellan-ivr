/**
 * Live Bedrock smoke using Magellan adapters (PR 5).
 * Requires AWS credentials (e.g. AWS_PROFILE=default). Does not print secrets.
 */
import { loadAppConfig } from "@magellan/core";
import { createBedrockAdapters } from "../adapters/bedrock/bedrock-ai.js";

async function main(): Promise<void> {
  const config = loadAppConfig({ mode: "real" });
  console.log(
    JSON.stringify(
      {
        region: config.bedrock.region,
        plannerModelId: config.bedrock.plannerModelId,
        judgeModelId: config.bedrock.judgeModelId,
        embeddingModelId: config.bedrock.embeddingModelId,
        embeddingDimensions: config.bedrock.embeddingDimensions,
      },
      null,
      2,
    ),
  );

  const { plannerAI, embeddings, judge } = createBedrockAdapters(config.bedrock);

  console.log("\n== planner.decide ==");
  const decision = await plannerAI.decide({
    runId: "live-check",
    mode: "adaptive",
    phase: "dtmf",
    promptText:
      "Welcome to Magellan demo bank. Press 1 for account balance. Press 2 for transfers. Press 0 for an agent.",
    recentTranscript: [],
    depth: 0,
    visitedNodeIds: [],
    allowedDigits: ["0", "1", "2", "9", "#"],
    maxDepth: 6,
  });
  console.log(JSON.stringify(decision, null, 2));

  console.log("\n== judge.judge ==");
  const verdict = await judge.judge({
    baselineText: "Press 1 for sales. Press 2 for support.",
    currentText: "All circuits are busy. Goodbye.",
    cosineSimilarity: 0.12,
  });
  console.log(JSON.stringify(verdict, null, 2));

  console.log("\n== embeddings.embed ==");
  const [vec] = await embeddings.embed(["magellan live bedrock check"]);
  console.log(
    JSON.stringify(
      {
        length: vec?.length ?? 0,
        sample: vec?.slice(0, 3),
        cosineSelf: vec ? embeddings.cosineSimilarity(vec, vec) : null,
      },
      null,
      2,
    ),
  );

  console.log("\nOK: live Bedrock checks completed.");
}

main().catch((err) => {
  console.error("FAIL:", err instanceof Error ? err.message : err);
  process.exit(1);
});
