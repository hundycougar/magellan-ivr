import {
  BedrockRuntimeClient,
  ConverseCommand,
  InvokeModelCommand,
  type ConverseCommandInput,
  type ConverseCommandOutput,
  type InvokeModelCommandInput,
  type InvokeModelCommandOutput,
} from "@aws-sdk/client-bedrock-runtime";

/**
 * Narrow client surface so unit tests can inject mocks without AWS credentials.
 */
export interface MagellanBedrockClient {
  converse(input: ConverseCommandInput): Promise<ConverseCommandOutput>;
  invokeModel(input: InvokeModelCommandInput): Promise<InvokeModelCommandOutput>;
}

export function createAwsBedrockClient(region: string): MagellanBedrockClient {
  const client = new BedrockRuntimeClient({ region });
  return {
    converse: (input) => client.send(new ConverseCommand(input)),
    invokeModel: (input) => client.send(new InvokeModelCommand(input)),
  };
}

export function extractConverseText(output: ConverseCommandOutput): string {
  const blocks = output.output?.message?.content ?? [];
  for (const block of blocks) {
    if (typeof block.text === "string" && block.text.length > 0) {
      return block.text;
    }
  }
  throw new Error("Bedrock Converse response had no text content block");
}

export function buildJsonSchemaOutputConfig(
  name: string,
  schema: object,
  description?: string,
): NonNullable<ConverseCommandInput["outputConfig"]> {
  return {
    textFormat: {
      type: "json_schema",
      structure: {
        jsonSchema: {
          name,
          description,
          // Bedrock requires schema as a JSON string, not an object.
          schema: JSON.stringify(schema),
        },
      },
    },
  };
}
