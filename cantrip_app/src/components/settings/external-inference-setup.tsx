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

type LocalEndpoint = "desktop" | "worker";
type Endpoints = Record<LocalEndpoint, string | null>;
type Endpoint = LocalEndpoint | "server";

type CatalogModel = {
  id: string;
  display_name: string;
  protocols: Array<"chat_completions" | "responses">;
  context_window: number | null;
  max_output_tokens: number | null;
  supports_tools: boolean | null;
};

type Catalog = { version: 1; models: CatalogModel[] };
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
          key={`${identity?.incarnationId ?? "local"}:${identity?.generation ?? 0}:${endpoint}:${baseUrl}`}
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

async function testConnection(
  endpoint: Endpoint,
  baseUrl: string,
  identity: ClientSessionIdentitySnapshot | null,
): Promise<Catalog> {
  if (endpoint !== "server") {
    return invoke<Catalog>("test_local_inference_endpoint", {
      endpoint,
      baseUrl,
    });
  }
  if (!identity || baseUrl !== `${identity.serverUrl}/v1`) {
    throw new Error("Select the server again.");
  }
  const key = await loadInferenceEndpointKey(identity);
  if (!clientSessionIdentityMatches(identity)) {
    throw new Error("The server connection changed. Select it again.");
  }
  const response = await fetch(`${baseUrl}/cantrip/models`, {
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
  const result: Catalog = await response.json();
  if (
    !clientSessionIdentityMatches(identity) ||
    result.version !== 1 ||
    !Array.isArray(result.models)
  ) {
    throw new Error(
      "The server did not return a current Cantrip model catalog.",
    );
  }
  return result;
}

function exportCatalog(
  baseUrl: string,
  credentialEnv: string | null,
  catalog: Catalog,
) {
  const url = URL.createObjectURL(
    new Blob(
      [JSON.stringify({ baseUrl, credentialEnv, catalog }, null, 2) + "\n"],
      {
        type: "application/json",
      },
    ),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "cantrip-inference.json";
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

  async function test() {
    setPending(true);
    setFeedback("");
    setCatalog(null);
    try {
      setCatalog(await testConnection(endpoint, baseUrl, identity));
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
              exportCatalog(
                baseUrl,
                endpoint === "server" ? "CANTRIP_INFERENCE_API_KEY" : null,
                catalog,
              )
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
