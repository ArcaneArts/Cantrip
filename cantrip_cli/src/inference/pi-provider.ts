import type { ExtensionAPI, ProviderChatModelConfig } from "@earendil-works/pi-coding-agent";

type CatalogModel = {
  id: string;
  display_name: string;
  protocols: string[];
  context_window: number | null;
  max_output_tokens: number | null;
  supports_vision: boolean | null;
  supports_reasoning: boolean | null;
};

const settings = /* CANTRIP_SETTINGS */ { baseUrl: "", hosted: false };

async function refreshModels({ signal }: { signal: AbortSignal }): Promise<ProviderChatModelConfig[]> {
  const key = settings.hosted ? process.env.CANTRIP_INFERENCE_API_KEY : null;
  if (settings.hosted && !key) {
    throw new Error("Set CANTRIP_INFERENCE_API_KEY to refresh the Cantrip provider.");
  }
  const response = await fetch(`${settings.baseUrl}/cantrip/models`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    throw new Error(`Cantrip model discovery returned HTTP ${response.status}.`);
  }
  const result = (await response.json()) as { version: number; models: CatalogModel[] };
  if (result?.version !== 1 || !Array.isArray(result.models)) {
    throw new Error("Cantrip did not return a supported model catalog.");
  }
  return result.models.flatMap((entry) => {
    const api = entry.protocols.includes("chat_completions")
      ? "openai-completions"
      : entry.protocols.includes("responses")
        ? "openai-responses"
        : null;
    if (!api) return [];
    return [{
      api,
      id: entry.id,
      name: entry.display_name,
      reasoning: entry.supports_reasoning === true,
      input: entry.supports_vision === true ? ["text", "image"] : ["text"],
      contextWindow: entry.context_window ?? 128_000,
      maxTokens: entry.max_output_tokens ?? 16_384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false },
    } satisfies ProviderChatModelConfig];
  });
}

export default async function cantrip(pi: ExtensionAPI) {
  const models = await refreshModels({ signal: AbortSignal.timeout(15_000) });
  pi.registerProvider("cantrip", {
    name: "Cantrip",
    baseUrl: settings.baseUrl,
    api: "openai-completions",
    apiKey: settings.hosted ? "$CANTRIP_INFERENCE_API_KEY" : "cantrip-local",
    models,
    refreshModels,
  });
}
