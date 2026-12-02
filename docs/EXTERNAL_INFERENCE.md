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

## Subscription models

In **Connect external tools**, enable **Include models from ChatGPT
subscriptions** or **Include models from Claude subscriptions** and confirm the
provider terms notice. These settings apply to the selected Cantrip server,
including its models offered by local endpoints and its optional HTTPS
endpoint. Anyone with access to an enabled endpoint can use its model
allowance. Turn either setting off to revoke access for new external requests.

ChatGPT uses a signed-in Cantrip account with portable credentials. Claude
uses the signed-in Claude Code profile on its connected worker. Both expose
the Responses API to external clients. Select the qualified model ID shown
in the catalog after refreshing. Claude Code tools run in the external client
when that client receives a function call.

[OpenAI Terms of Use](https://openai.com/policies/terms-of-use/) · [Anthropic Consumer Terms of Service](https://www.anthropic.com/legal/consumer-terms)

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
images where supported, and client function-tool history, including named tool
namespaces. The general Cantrip profile uses local Codex compaction and
caller-executed tools. The native catalog shows
models where Cantrip has protocol information and identifies any missing
function-tool metadata.

For native OpenAI compaction on an opted-in ChatGPT subscription, use a
separate Cantrip ChatGPT provider. It uses the same base URL, the catalog URL
with `?chatgpt=true`, and provider capability `remote_compaction = "v2"`.
Export the full provider and profile configuration with:

```sh
cantrip inference codex --chatgpt --worker-data-dir /path/to/worker-profile
```

Codex sends a native compaction request on that profile. When it supplies a
conversation cache key, Cantrip keeps the selected ChatGPT account for that
conversation and passes encrypted history items through. Restore that account
or start a new conversation if it becomes unavailable.

[Codex model provider and catalog setup](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway)

## OpenCode

In the connection setup, expand **Other coding tools**, select **OpenCode 2** or
**OpenCode 1** to match your installation, and export the provider config.
Add the `cantrip` entry to the corresponding `providers` or `provider` section
in your existing `opencode.json` or `opencode.jsonc`. Use **/models** to choose
a Cantrip model. OpenCode uses an explicit model list for this custom provider.
Export again after the gateway URL or model list changes, and replace just
the Cantrip provider entry to remove models that no longer exist.

```sh
cantrip inference opencode --worker-data-dir /path/to/worker-profile
cantrip inference opencode --format v1 --base-url https://cantrip.example/v1
```

For a server HTTPS endpoint, provide `CANTRIP_INFERENCE_API_KEY` to the
OpenCode process. OpenCode 1 reads it through the generated environment
reference. OpenCode 2 reads it through the provider's `env` list.

[OpenCode providers](https://opencode.ai/docs/providers/#gateways) · [OpenCode 1 custom providers](https://opencode.ai/v1/docs/providers/#custom-provider)

## Pi

Export the Pi provider config and add its `providers.cantrip` entry to
`~/.pi/agent/models.json`. Use **/model** to select a Cantrip model. The export
sets the supported API and the known capabilities for each model. Replace
only `providers.cantrip` when refreshing a static list.

For live discovery, export `cantrip-live.ts` and load it with
`pi -e /path/to/cantrip-live.ts`. You can also place it in the Pi agent
directory’s `extensions` folder. Use the extension with the Cantrip
`models.json` entry removed so the live list controls additions and removals.
Run **/reload** to reload the configuration and refresh models in a running
session. Set `CANTRIP_INFERENCE_API_KEY` in Pi’s environment for HTTPS.
Re-export the extension if the endpoint URL changes.

```sh
cantrip inference pi --worker-data-dir /path/to/worker-profile
cantrip inference pi --worker-data-dir /path/to/worker-profile --live
```

Remove the Cantrip provider entry or extension to undo setup. Prior entries
and the default selection stay in the tool’s existing configuration.

[Pi models configuration](https://docs.pi.dev/latest/models-configuration) · [Pi provider refresh](https://docs.pi.dev/latest/custom-provider#supply-and-refresh-models)

## DeepSeek Harness

In DeepSeek Harness, open **Settings → Models → Add custom model API**.
Enter Cantrip’s base URL, choose **OpenAI Chat Completions** for Chat models
or **OpenAI Responses** for Responses models, then select **Fetch available
models**. Choose the model IDs that support the selected API and save the
provider. Cantrip’s model list shows each model’s known protocols.

Supply the Cantrip server key for HTTPS. For a loopback connection, use
`cantrip-local` if Harness requires a credential value.

For headless use, export the profile patch in Cantrip Settings or run:

```sh
cantrip inference deepseek-harness --worker-data-dir /path/to/worker-profile
```

The export uses JSON syntax accepted by the Cordis YAML loader. Merge the
`cantrip-chat` and `cantrip-responses` provider entries into the existing
`llm-pi-ai` entry under `config.providers` in
`$DSH_HOME/profiles/<profile>/cordis.patch.yml`. Each Cantrip provider has
one protocol. Keep the other fields and providers in that entry because
Cordis replaces the entire config of an overridden entry. If your patch
has no `llm-pi-ai` entry, add the exported entry to the patch list.

For the generated loopback profile, start Harness with the placeholder
`CANTRIP_LOCAL_INFERENCE_KEY=cantrip-local`. For the generated HTTPS
profile, provide the server key in `CANTRIP_INFERENCE_API_KEY`. Select the
Cantrip model in Harness or set the headless profile’s
`agent-default-model` provider and model explicitly. Use the full Cantrip
model ID displayed in the export.

Replace only the Cantrip entries to refresh the model list. Remove those
entries to undo setup and restore your prior model selection.

[DeepSeek Harness provider configuration](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md)

## Claude Code

Choose **Claude Code** in the connection setup and export its settings file.
For a worker profile without a desktop app, generate the same file with the
Cantrip CLI.

```sh
cantrip inference claude-code --worker-data-dir /path/to/worker-profile > cantrip-claude-settings.json
claude --settings ./cantrip-claude-settings.json
```

Use **/model** to select a Cantrip model. The export adds eligible models with
their exact IDs, including IDs from providers outside the Claude family.
Export a fresh file after the endpoint or model list changes. Launch Claude Code
without the settings flag to use its usual endpoint again.

For a server HTTPS endpoint, supply the Cantrip server key as
`ANTHROPIC_AUTH_TOKEN` in Claude Code’s environment. Other Messages clients can
send the same key as a bearer token or in `x-api-key`. Replace the key after
regenerating it in Cantrip. Local listeners require no key.

The Messages base URL ends in `/anthropic`. It provides streaming, text,
caller-executed function tools, and user images on compatible Chat Completions
routes. Claude Code can estimate context usage locally when exact token
counting is unavailable. Anthropic-native thinking, managed tools, and context
management require an endpoint that implements those capabilities.

[Claude Code model configuration](https://code.claude.com/docs/en/model-config) · [Claude Code gateway protocol](https://code.claude.com/docs/en/llm-gateway-protocol)

## Verified clients

| Client tested | Cantrip model discovery |
| --- | --- |
| Codex desktop (ChatGPT 26.1120.41243) | Live Codex catalog or exported catalog file |
| OpenCode 2.4.3 and 1.19.6 | Exported provider entries |
| Pi 1.7.0 | Exported model list or live discovery extension |
| DeepSeek Harness 0.2.2-rc.5 | **Fetch available models** or exported profile entries |
| Claude Code 2.1.332 | Exported picker entries alongside native gateway discovery |
