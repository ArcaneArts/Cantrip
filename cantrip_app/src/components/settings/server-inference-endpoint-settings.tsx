import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { request } from "@/lib/api-client";
import {
  getClientSession,
  getClientSessionIdentitySnapshot,
  onClientSessionIdentityChanged,
  type ClientSessionIdentitySnapshot,
} from "@/lib/client-session";
import {
  getActiveServerConnection,
  onServerConnectionIdentityChanged,
} from "@/lib/server-connections";

const endpointRoute = "/api/settings/inference-endpoint";
const keyRoute = `${endpointRoute}/key`;

async function statusRequest(
  identity: ClientSessionIdentitySnapshot,
  path = endpointRoute,
  init?: RequestInit,
): Promise<boolean> {
  const result = await request(path, init, { expectedIdentity: identity });
  if (
    !result ||
    typeof result !== "object" ||
    !("enabled" in result) ||
    typeof result.enabled !== "boolean"
  ) {
    throw new Error("Server inference endpoint settings are unavailable.");
  }
  return result.enabled;
}

export async function loadInferenceEndpointKey(
  identity: ClientSessionIdentitySnapshot,
): Promise<string> {
  const result = await request(keyRoute, undefined, {
    expectedIdentity: identity,
  });
  if (
    !result ||
    typeof result !== "object" ||
    !("apiKey" in result) ||
    typeof result.apiKey !== "string" ||
    !/^[A-Za-z0-9_-]{64}$/.test(result.apiKey)
  ) {
    throw new Error("The server did not return an inference API key.");
  }
  return result.apiKey;
}

async function copyKey(identity: ClientSessionIdentitySnapshot): Promise<void> {
  // Start the clipboard write during the click, including on WebKit. Resolve
  // its text only after the request proves the authenticated session is current.
  const clipboard = navigator.clipboard;
  if (!clipboard) throw new Error("The clipboard is unavailable.");
  if (typeof ClipboardItem !== "undefined" && clipboard.write) {
    return clipboard.write([
      new ClipboardItem({
        "text/plain": loadInferenceEndpointKey(identity).then(
          (key) => new Blob([key], { type: "text/plain" }),
        ),
      }),
    ]);
  }
  return loadInferenceEndpointKey(identity).then((key) =>
    clipboard.writeText(key),
  );
}

function statusQueryKey(identity: ClientSessionIdentitySnapshot | null) {
  return [
    "server-inference-endpoint",
    identity?.serverId,
    identity?.userId,
    identity?.incarnationId,
  ];
}

export function useServerInferenceEndpointStatus(
  identity: ClientSessionIdentitySnapshot | null,
) {
  return useQuery({
    queryKey: statusQueryKey(identity),
    queryFn: () => (identity ? statusRequest(identity) : false),
    enabled: identity !== null,
    retry: false,
  });
}

export function ServerInferenceEndpointSettings() {
  const connection = useSyncExternalStore(
    onServerConnectionIdentityChanged,
    getActiveServerConnection,
    () => null,
  );
  const session = useSyncExternalStore(
    onClientSessionIdentityChanged,
    getClientSession,
    () => null,
  );
  const identity = getClientSessionIdentitySnapshot();
  if (!connection?.url || !session || !identity) return null;
  return <EndpointControls key={identity.incarnationId} identity={identity} />;
}

function EndpointControls({
  identity,
}: {
  identity: ClientSessionIdentitySnapshot;
}) {
  const client = useQueryClient();
  const queryKey = statusQueryKey(identity);
  const status = useServerInferenceEndpointStatus(identity);
  const [feedback, setFeedback] = useState("");

  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      statusRequest(identity, endpointRoute, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      }),
    onMutate: () => setFeedback(""),
    onSuccess: (enabled) => client.setQueryData(queryKey, enabled),
    onError: () => setFeedback("The endpoint setting could not be saved."),
  });
  const regenerate = useMutation({
    mutationFn: () => statusRequest(identity, keyRoute, { method: "POST" }),
    onMutate: () => setFeedback(""),
    onSuccess: (enabled) => {
      client.setQueryData(queryKey, enabled);
      setFeedback("API key regenerated.");
    },
    onError: () => setFeedback("The API key could not be regenerated."),
  });
  const baseUrl = `${identity.serverUrl}/v1`;
  const pending = toggle.isPending || regenerate.isPending;

  return (
    <section
      aria-label="Server inference endpoint"
      className="space-y-3 px-3 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Server inference endpoint</p>
          <p className="text-xs text-muted-foreground">
            Use your Cantrip models in OpenAI-compatible apps with this server's
            API key.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || status.data === undefined}
          onClick={() => toggle.mutate(!status.data)}
        >
          {status.data ? "Disable endpoint" : "Enable endpoint"}
        </Button>
      </div>
      {status.isError ? (
        <p role="status" className="text-xs text-muted-foreground">
          Server inference endpoint settings are unavailable.
        </p>
      ) : null}
      {status.data ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 break-all font-mono text-xs text-muted-foreground sm:mr-auto">
            {baseUrl}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => {
              void navigator.clipboard.writeText(baseUrl).then(
                () => setFeedback("Base URL copied."),
                () => setFeedback("The base URL could not be copied."),
              );
            }}
          >
            Copy base URL
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => {
              void copyKey(identity).then(
                () => setFeedback("API key copied."),
                () => setFeedback("The API key could not be copied."),
              );
            }}
          >
            Copy API key
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => regenerate.mutate()}
          >
            Regenerate API key
          </Button>
        </div>
      ) : null}
      {feedback ? (
        <p role="status" className="text-xs text-muted-foreground">
          {feedback}
        </p>
      ) : null}
    </section>
  );
}
