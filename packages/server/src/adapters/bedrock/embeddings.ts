import type { BedrockConfig, EmbeddingsProvider } from "@magellan/core";
import type { MagellanBedrockClient } from "./client.js";
import { withRetryTimeout } from "./retry.js";

interface TitanEmbedResponse {
  embedding?: number[];
  embeddingsByType?: { float?: number[] };
}

/**
 * Titan Text Embeddings V2 via InvokeModel (default 1024 dims).
 */
export class BedrockEmbeddings implements EmbeddingsProvider {
  constructor(
    private readonly client: MagellanBedrockClient,
    private readonly config: Pick<
      BedrockConfig,
      | "embeddingModelId"
      | "embeddingDimensions"
      | "timeoutMs"
      | "maxRetries"
    >,
  ) {}

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (const text of texts) {
      out.push(await this.embedOne(text));
    }
    return out;
  }

  cosineSimilarity(a: number[], b: number[]): number {
    let dot = 0;
    let na = 0;
    let nb = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const x = a[i] ?? 0;
      const y = b[i] ?? 0;
      dot += x * y;
      na += x * x;
      nb += y * y;
    }
    if (na === 0 || nb === 0) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  private async embedOne(text: string): Promise<number[]> {
    return withRetryTimeout(
      async () => {
        const body = {
          inputText: text,
          dimensions: this.config.embeddingDimensions,
          normalize: true,
        };
        const response = await this.client.invokeModel({
          modelId: this.config.embeddingModelId,
          contentType: "application/json",
          accept: "application/json",
          body: new TextEncoder().encode(JSON.stringify(body)),
        });
        const json = JSON.parse(
          new TextDecoder().decode(response.body),
        ) as TitanEmbedResponse;
        const embedding = json.embedding ?? json.embeddingsByType?.float;
        if (!embedding || embedding.length === 0) {
          throw new Error("Titan embedding response missing embedding vector");
        }
        return embedding;
      },
      {
        maxRetries: this.config.maxRetries,
        timeoutMs: this.config.timeoutMs,
      },
    );
  }
}
