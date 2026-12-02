import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useId, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  clientSessionIdentityMatches,
  getClientSession,
  getClientSessionIdentitySnapshot,
  onClientSessionIdentityChanged,
  type ClientSessionIdentitySnapshot,
} from "@/lib/client-session";
import {
  getActiveServerConnection,
  onServerConnectionIdentityChanged,
} from "@/lib/server-connections";
import {
  loadInferenceEndpointKey,
  useServerInferenceEndpointStatus,
} from "./server-inference-endpoint-settings";
import { SubscriptionInferenceSettings } from "./subscription-inference-settings";

import {
  externalToolConfig,
  inferenceKeyEnv,
  piLiveExtension,
  type Catalog,
  type ExternalTool,
} from "./external-tool-config";

type LocalEndpoint = "desktop" | "worker";
type Endpoints = Record<LocalEndpoint, string | null>;
type Endpoint = LocalEndpoint | "server";

type CatalogDocument = "cantrip" | "codex";
const catalogPaths: Record<CatalogDocument, string> = {
  cantrip: "/cantrip/models",
  codex: "/cantrip/codex-models",
};
const endpointLabels: Record<Endpoint, string> = {
  desktop: "This desktop app",
  worker: "Local worker",
  server: "Server HTTPS endpoint",
};

function useLocalEndpoints() {
  const [endpoints, setEndpoints] = useState<Endpoints | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let mounted = true;
    const refresh = () =>
      void invoke<Endpoints | null>("desktop_inference_urls").then(
        (next) => {
          if (mounted) setEndpoints(next);
        },
        () => {
          if (mounted) setEndpoints(null);
        },
      );
    refresh();
    const interval = window.setInterval(refresh, 3000);
    return () => {
      mounted = false;
      window.clearInterval(interval);
    };
  }, []);
  return endpoints;
}

export function ExternalInferenceSetup() {
  useSyncExternalStore(
    onServerConnectionIdentityChanged,
    getActiveServerConnection,
    () => null,
  );
  useSyncExternalStore(
    onClientSessionIdentityChanged,
    getClientSession,
    () => null,
  );
  const identity = getClientSessionIdentitySnapshot();
  const local = useLocalEndpoints();
  const status = useServerInferenceEndpointStatus(identity);
  const endpoints = {
    desktop: local?.desktop ?? null,
    worker: local?.worker ?? null,
    server:
      status.data && identity?.serverUrl?.startsWith("https://")
        ? `${identity.serverUrl}/v1`
        : null,
  };
  const [desiredEndpoint, setDesiredEndpoint] = useState<Endpoint>("desktop");
  const [catalogRevision, setCatalogRevision] = useState(0);
  const endpoint = endpoints[desiredEndpoint]
    ? desiredEndpoint
    : (Object.keys(endpoints) as Endpoint[]).find((name) => endpoints[name]);
  const baseUrl = endpoint ? endpoints[endpoint] : null;
  const endpointSelect = useId();

  return (
    <section
      aria-label="Connect external tools"
      className="space-y-3 px-3 py-3"
    >
      <div>
        <p className="text-sm font-medium">Connect external tools</p>
        <p className="text-xs text-muted-foreground">
          Use your eligible Cantrip language models from an external inference
          client.
        </p>
      </div>
      {identity ? (
        <SubscriptionInferenceSettings
          key={identity.incarnationId}
          identity={identity}
          onChanged={() => setCatalogRevision((revision) => revision + 1)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={endpointSelect} className="text-xs font-medium">
          Endpoint
        </label>
        <NativeSelect
          id={endpointSelect}
          size="sm"
          value={endpoint ?? ""}
          disabled={!endpoint}
          onChange={(event) => {
            const name = event.target.value;
            if (name === "desktop" || name === "worker" || name === "server") {
              setDesiredEndpoint(name);
            }
          }}
        >
          {!endpoint ? <option value="">No endpoint available</option> : null}
          {(Object.keys(endpointLabels) as Endpoint[]).map((name) => (
            <option key={name} value={name} disabled={!endpoints[name]}>
              {endpointLabels[name]}
            </option>
          ))}
        </NativeSelect>
      </div>
      {endpoint && baseUrl ? (
        <EndpointSetup
          key={`${identity?.incarnationId ?? "local"}:${identity?.generation ?? 0}:${endpoint}:${baseUrl}:${catalogRevision}`}
          identity={identity}
          endpoint={endpoint}
          baseUrl={baseUrl}
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          Start Cantrip desktop or a local worker, or enable an HTTPS server
          inference endpoint below.
        </p>
      )}
    </section>
  );
}

async function fetchCatalog(
  endpoint: Endpoint,
  baseUrl: string,
  identity: ClientSessionIdentitySnapshot | null,
  document: CatalogDocument,
): Promise<unknown> {
  if (endpoint !== "server") {
    return invoke("test_local_inference_endpoint", {
      endpoint,
      baseUrl,
      document,
    });
  }
  if (!identity || baseUrl !== `${identity.serverUrl}/v1`) {
    throw new Error("Select the server again.");
  }
  const key = await loadInferenceEndpointKey(identity);
  if (!clientSessionIdentityMatches(identity)) {
    throw new Error("The server connection changed. Select it again.");
  }
  const response = await fetch(`${baseUrl}${catalogPaths[document]}`, {
    headers: { Authorization: `Bearer ${key}` },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(
      `The server inference endpoint returned HTTP ${response.status}.`,
    );
  }
  const result: unknown = await response.json();
  if (!clientSessionIdentityMatches(identity)) {
    throw new Error("The server connection changed. Select it again.");
  }
  return result;
}

function exportJson(name: string, value: unknown) {
  exportDocument(
    name,
    JSON.stringify(value, null, 2) + "\n",
    "application/json",
  );
}

function exportDocument(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function EndpointSetup({
  identity,
  endpoint,
  baseUrl,
}: {
  identity: ClientSessionIdentitySnapshot | null;
  endpoint: Endpoint;
  baseUrl: string;
}) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [tool, setTool] = useState<ExternalTool>("opencode");
  const toolSelect = useId();

  async function currentCatalog() {
    const result = (await fetchCatalog(
      endpoint,
      baseUrl,
      identity,
      "cantrip",
    )) as Catalog;
    if (result?.version !== 1 || !Array.isArray(result.models)) {
      throw new Error(
        "The endpoint did not return a current Cantrip model catalog.",
      );
    }
    return result;
  }

  async function test() {
    setPending(true);
    setFeedback("");
    setCatalog(null);
    try {
      setCatalog(await currentCatalog());
    } catch (error) {
      setFeedback(
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "The inference endpoint could not be reached.",
      );
    } finally {
      setPending(false);
    }
  }

  const codexCatalogUrl = `${baseUrl}${catalogPaths.codex}`;

  async function exportCodex() {
    setPending(true);
    setFeedback("");
    try {
      const result = (await fetchCatalog(
        endpoint,
        baseUrl,
        identity,
        "codex",
      )) as { models?: unknown[] };
      if (!Array.isArray(result?.models) || result.models.length === 0) {
        throw new Error(
          "Cantrip has no models with known Responses support at this endpoint.",
        );
      }
      exportJson("cantrip-codex-models.json", result);
    } catch (error) {
      setFeedback(
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "The Codex catalog could not be exported.",
      );
    } finally {
      setPending(false);
    }
  }

  async function exportTool() {
    setPending(true);
    setFeedback("");
    try {
      const current = await currentCatalog();
      setCatalog(current);
      if (
        !current.models.some((model) =>
          tool === "claude-code"
            ? model.protocols.includes("chat_completions")
            : model.protocols.length > 0,
        )
      ) {
        throw new Error(
          tool === "claude-code"
            ? "Cantrip has no models with known Messages compatibility at this endpoint."
            : "Cantrip has no models with a known protocol at this endpoint.",
        );
      }
      const name =
        tool === "pi"
          ? "cantrip-pi-models.json"
          : tool === "deepseek-harness"
            ? "cantrip-cordis.patch.yml"
            : tool === "claude-code"
              ? "cantrip-claude-settings.json"
              : `cantrip-${tool}.json`;
      exportJson(
        name,
        externalToolConfig(tool, current, baseUrl, endpoint === "server"),
      );
    } catch (error) {
      setFeedback(
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "The provider configuration could not be exported.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 break-all font-mono text-xs text-muted-foreground sm:mr-auto">
          {baseUrl}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(baseUrl).then(
              () => setFeedback("Base URL copied."),
              () => setFeedback("The URL could not be copied."),
            );
          }}
        >
          Copy base URL
        </Button>
        {catalog ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              exportJson("cantrip-inference.json", {
                baseUrl,
                credentialEnv:
                  endpoint === "server" ? "CANTRIP_INFERENCE_API_KEY" : null,
                catalog,
              })
            }
          >
            Export catalog
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => void test()}
        >
          {pending
            ? "Connecting…"
            : catalog
              ? "Refresh models"
              : "Test connection"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {endpoint === "server"
          ? "Use this URL from another machine. Copy the API key below into your tool’s credential settings. If you regenerate the key, replace it in the tool."
          : `Use this URL from a tool running on the same machine as ${endpoint === "desktop" ? "this desktop app" : "the local worker"}. No API key is required.`}
      </p>
      <details className="space-y-2 rounded-md border p-3 text-xs">
        <summary className="cursor-pointer font-medium">Codex desktop</summary>
        <p className="text-muted-foreground">
          In Codex, open Settings → Model Providers &amp; Gateways → Add →
          Gateway or custom provider. Use the base URL above. Set the Model
          catalog URL in the Cantrip provider’s configuration.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 break-all text-muted-foreground sm:mr-auto">
            {codexCatalogUrl}
          </code>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(codexCatalogUrl).then(
                () => setFeedback("Codex model catalog URL copied."),
                () => setFeedback("The catalog URL could not be copied."),
              );
            }}
          >
            Copy catalog URL
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => void exportCodex()}
          >
            Export Codex models
          </Button>
        </div>
        <p className="text-muted-foreground">
          {endpoint === "server"
            ? "Use your server key with Codex’s gateway authentication."
            : "The local listener requires no credential. If the Codex version requires a key value, use cantrip-local."}{" "}
          Use the exported model list if your Codex version requires a
          model_catalog_json file. Switch back to your previous provider from
          the same settings.
        </p>
        {catalog?.models.some(({ id }) => id.startsWith("chatgpt:")) ? (
          <p className="text-muted-foreground">
            For OpenAI compaction, use a separate Cantrip ChatGPT provider with
            catalog URL{" "}
            <code className="break-all">{codexCatalogUrl}?chatgpt=true</code>{" "}
            and provider capability <code>remote_compaction = "v2"</code>.
          </p>
        ) : null}
      </details>
      <details className="space-y-2 rounded-md border p-3 text-xs">
        <summary className="cursor-pointer font-medium">
          Other coding tools
        </summary>
        <div className="flex flex-wrap items-center gap-2">
          <label className="font-medium" htmlFor={toolSelect}>
            Tool
          </label>
          <NativeSelect
            id={toolSelect}
            size="sm"
            value={tool}
            onChange={(event) => {
              const next = event.target.value;
              if (
                next === "opencode" ||
                next === "opencode-v1" ||
                next === "pi" ||
                next === "deepseek-harness" ||
                next === "claude-code"
              )
                setTool(next);
            }}
          >
            <option value="opencode">OpenCode 2</option>
            <option value="opencode-v1">OpenCode 1</option>
            <option value="pi">Pi</option>
            <option value="deepseek-harness">DeepSeek Harness</option>
            <option value="claude-code">Claude Code</option>
          </NativeSelect>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => void exportTool()}
          >
            Export provider config
          </Button>
          {tool === "pi" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                exportDocument(
                  "cantrip-live.ts",
                  piLiveExtension(baseUrl, endpoint === "server"),
                  "text/plain",
                );
              }}
            >
              Export live discovery extension
            </Button>
          ) : null}
        </div>
        <p className="text-muted-foreground">
          {tool === "pi"
            ? "Add the Cantrip entry to Pi’s models.json, or load the extension for live discovery. Choose a Cantrip model in /model."
            : tool === "deepseek-harness"
              ? "In Harness, open Settings → Models → Add custom model API. Use the base URL above and choose Fetch available models. For headless use, merge the Cantrip providers into the llm-pi-ai entry in cordis.patch.yml."
              : tool === "claude-code"
                ? "Launch Claude Code with claude --settings ./cantrip-claude-settings.json and choose a Cantrip model in /model."
                : "Add the Cantrip entry to opencode.json or opencode.jsonc. Open /models and choose a Cantrip model."}{" "}
          {tool === "claude-code"
            ? "Export a fresh settings file after models or the endpoint change. Omit the settings flag to use Claude Code's usual endpoint."
            : "Export again after models or the endpoint change. Replace only the Cantrip entry when refreshing."}
        </p>
        {tool === "deepseek-harness" && endpoint !== "server" ? (
          <p className="text-muted-foreground">
            If Harness asks for a key, use <code>cantrip-local</code>. For
            headless use, set{" "}
            <code>CANTRIP_LOCAL_INFERENCE_KEY=cantrip-local</code> in Harness’s
            environment.
          </p>
        ) : null}
        {endpoint === "server" ? (
          <p className="text-muted-foreground">
            Provide the server key through{" "}
            <code>
              {tool === "claude-code"
                ? "ANTHROPIC_AUTH_TOKEN"
                : inferenceKeyEnv}
            </code>{" "}
            in the tool’s environment.
          </p>
        ) : null}
      </details>
      {feedback ? (
        <p role="status" className="text-xs text-muted-foreground">
          {feedback}
        </p>
      ) : null}
      {catalog ? (
        <details open className="space-y-2 text-xs">
          <summary>
            {catalog.models.length
              ? `Connected · ${catalog.models.length} available ${catalog.models.length === 1 ? "model" : "models"}`
              : "Connected · No models available"}
          </summary>
          <ul className="space-y-2">
            {catalog.models.map((model) => (
              <li key={model.id} className="break-words">
                <p>
                  {model.display_name}{" "}
                  <code className="text-muted-foreground">{model.id}</code>
                </p>
                <p className="text-muted-foreground">
                  {[
                    model.protocols
                      .map((protocol) =>
                        protocol === "responses"
                          ? "Responses"
                          : "Chat Completions",
                      )
                      .join(", ") || "Protocol support unknown",
                    model.supports_tools === true ? "Function tools" : null,
                    model.context_window
                      ? `${model.context_window.toLocaleString()} context tokens`
                      : null,
                    model.max_output_tokens
                      ? `${model.max_output_tokens.toLocaleString()} output tokens`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
