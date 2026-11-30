# Connect an external inference client

Open **Settings → Models → General → Connect external tools**. Pick an endpoint,
test the connection, and copy its base URL. The connection test reads the
current model catalog without running inference.

- **This desktop app** serves models from the Cantrip servers linked to this
  desktop client. Keep the desktop app running while using this URL.
- **Local worker** serves the models that the worker's Cantrip server can route.
  The worker can serve requests while the desktop app is closed.
- **Server HTTPS endpoint** serves models from the selected Cantrip server.
  Enable it under **Server inference endpoint** and copy the API key into your
  external tool's credential settings. Replace the key there after regenerating
  it in Cantrip.

The first two URLs use loopback and require no key. Use them from the same
machine as the listener. Use the server HTTPS URL and its key from a different
machine. If the port has changed, copy the new base URL and update the tool.
Use **Refresh models** after adding or removing models in Cantrip.

## Headless setup

Test the current listener for the worker profile, including a fallback port,
or supply a base URL directly.

```sh
cantrip inference connect --worker-data-dir /path/to/worker-profile
cantrip inference connect --base-url https://cantrip.example/v1
```

In a worker-managed terminal the command can find the worker profile without an
argument. For HTTPS, provide the key as `CANTRIP_INFERENCE_API_KEY` through your
shell or secret manager. Use `--json` to export the same catalog and endpoint data
as the **Export catalog** button in Settings.

## Gateway model IDs and protocols

Generic OpenAI-compatible clients can read `GET /v1/models`. Pass the exact ID
returned by the endpoint for inference. Two linked servers can have the same
model ID, and the desktop listener adds a stable server suffix to disambiguate
them. Clients can refresh `GET /v1/cantrip/models` for the versioned catalog with
display names, known protocols, limits, and capabilities.

The protocol list contains affirmative information. An empty list means
protocol support is unknown. Optional capability and limit fields are
`null` when the gateway lacks common information across eligible routes.
Account selection and failover remain with Cantrip. The exported catalog
contains the base URL, the credential environment variable name for HTTPS,
and model metadata.

## Codex desktop

Expand **Codex desktop** under the connection setup to copy the catalog URL or
export the model list. In Codex, open **Settings → Model Providers & Gateways**
and add a gateway or custom provider with the Cantrip base URL. Add the full
catalog URL as `model_catalog_url` in that provider's configuration. Enable
`api_key_model_discovery` if your Codex version requires it. If the local
provider asks for an API key value, use the placeholder `cantrip-local`.
For HTTPS, use Codex's supported gateway credential configuration with your
Cantrip server key. A desktop app launched by the operating system may have
a different environment from your terminal. Use a credential command for the
Cantrip provider if that app does not inherit the API key variable. On macOS,
you can create a generic password named `Cantrip inference` in Keychain Access
and use this configuration in place of the provider's `env_key` line.

```toml
[model_providers.cantrip.auth]
command = "/usr/bin/security"
args = ["find-generic-password", "-w", "-s", "Cantrip inference"]
```

For terminal setup, generate a provider fragment or a Codex catalog file.

```sh
cantrip inference codex --worker-data-dir /path/to/worker-profile
cantrip inference codex --worker-data-dir /path/to/worker-profile --catalog
```

The fragment defines a named Cantrip provider and profile. Select it with
`codex --profile cantrip`. Merge the fragment into an existing config once,
updating only the Cantrip provider definition when the endpoint changes. If
Codex needs a static catalog, save the catalog output and pass its absolute
path as `model_catalog_json` when launching that Codex profile. An effective
static catalog takes precedence over live discovery. For older desktop versions
that require the static setting globally, save its previous value before
switching providers so it can be restored from the same settings.

Codex uses the gateway's HTTP Responses route. When a documented Chat
Completions provider explicitly lacks Responses, Cantrip can translate text,
images where supported, and client function-tool history, including named tool namespaces. The gateway uses
local Codex compaction and caller-executed tools. The native catalog shows
models where Cantrip has protocol information and identifies any missing
function-tool metadata.

[Codex model provider and catalog setup](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway)
