import piExtension from "../../../../cantrip_cli/src/inference/pi-provider.ts?raw";

export type CatalogModel = {
  id: string;
  display_name: string;
  protocols: Array<"chat_completions" | "responses">;
  context_window: number | null;
  max_output_tokens: number | null;
  supports_tools: boolean | null;
  supports_vision: boolean | null;
  supports_reasoning: boolean | null;
};

export type Catalog = { version: 1; models: CatalogModel[] };
export type ExternalTool =
  "opencode" | "opencode-v1" | "pi" | "deepseek-harness";

export const inferenceKeyEnv = "CANTRIP_INFERENCE_API_KEY";
const localPlaceholder = "cantrip-local";

export function externalToolConfig(
  tool: ExternalTool,
  catalog: Catalog,
  baseUrl: string,
  hosted: boolean,
) {
  const models = catalog.models.filter((model) => model.protocols.length > 0);
  if (tool === "deepseek-harness") {
    const providers = Object.fromEntries(
      [
        {
          id: "cantrip-chat",
          displayName: "Cantrip Chat",
          api: "openai-completions",
          models: models.filter((model) => !needsResponses(model)),
        },
        {
          id: "cantrip-responses",
          displayName: "Cantrip Responses",
          api: "openai-responses",
          models: models.filter(needsResponses),
        },
      ]
        .filter((item) => item.models.length > 0)
        .map((item) => [
          item.id,
          {
            displayName: item.displayName,
            api: item.api,
            baseURL: baseUrl,
            apiKeyEnv: hosted ? inferenceKeyEnv : "CANTRIP_LOCAL_INFERENCE_KEY",
            models: item.models.map((model) => ({
              id: model.id,
              name: model.display_name,
              input: inputModalities(model),
              contextWindow: model.context_window ?? undefined,
              maxTokens: model.max_output_tokens ?? undefined,
            })),
          },
        ]),
    );
    return [{ id: "llm-pi-ai", config: { providers } }];
  }
  if (tool === "pi") {
    return {
      providers: {
        cantrip: {
          baseUrl,
          api: "openai-completions",
          apiKey: hosted ? `$${inferenceKeyEnv}` : localPlaceholder,
          compat: { supportsStore: false },
          models: models.map((model) => ({
            id: model.id,
            name: model.display_name,
            api: needsResponses(model)
              ? "openai-responses"
              : "openai-completions",
            reasoning: model.supports_reasoning === true,
            input: inputModalities(model),
            contextWindow: model.context_window ?? undefined,
            maxTokens: model.max_output_tokens ?? undefined,
          })),
        },
      },
    };
  }
  const legacy = tool === "opencode-v1";
  const provider = {
    name: "Cantrip",
    ...(legacy
      ? {
          npm: "@ai-sdk/openai-compatible",
          options: {
            baseURL: baseUrl,
            apiKey: hosted ? `{env:${inferenceKeyEnv}}` : localPlaceholder,
          },
        }
      : {
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: baseUrl },
          ...(hosted ? { env: [inferenceKeyEnv] } : {}),
        }),
    models: Object.fromEntries(
      models.map((model) => {
        const reasoning = model.supports_reasoning === true;
        const input = inputModalities(model);
        const tools = model.supports_tools === true;
        const capability = legacy
          ? {
              tool_call: tools,
              reasoning,
              modalities: { input, output: ["text"] },
              ...(needsResponses(model)
                ? { provider: { npm: "@ai-sdk/openai" } }
                : {}),
            }
          : {
              modelID: model.id,
              capabilities: {
                tools,
                reasoning: { supported: reasoning },
                input,
                output: ["text"],
              },
              ...(needsResponses(model)
                ? {
                    package:
                      "@opencode/ai/providers/openai-compatible/responses",
                  }
                : {}),
            };
        return [
          model.id,
          {
            ...capability,
            name: model.display_name,
            limit:
              model.context_window && model.max_output_tokens
                ? {
                    context: model.context_window,
                    output: model.max_output_tokens,
                  }
                : undefined,
          },
        ];
      }),
    ),
  };
  return {
    $schema: "https://opencode.ai/config.json",
    [legacy ? "provider" : "providers"]: { cantrip: provider },
  };
}

export function piLiveExtension(baseUrl: string, hosted: boolean): string {
  return piExtension.replace(
    '/* CANTRIP_SETTINGS */ { baseUrl: "", hosted: false }',
    JSON.stringify({ baseUrl, hosted }),
  );
}

function needsResponses(model: CatalogModel): boolean {
  return !model.protocols.includes("chat_completions");
}

function inputModalities(model: CatalogModel): string[] {
  return model.supports_vision === true ? ["text", "image"] : ["text"];
}
