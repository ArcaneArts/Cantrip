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
