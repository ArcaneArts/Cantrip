// Exercise the three inference entry points against disposable local processes.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { fixtureEnvironment, startServer } from "./process.mjs";
import { verifyCodexClient } from "./codex-inference-client.mjs";
import { verifyClaudeCode } from "./claude-inference-client.mjs";
import { verifyDeepSeekHarness } from "./deepseek-harness-client.mjs";
import { verifyRemoteOpenCode } from "./remote-inference-client.mjs";
import { verifyTerminalClients } from "./terminal-inference-clients.mjs";
import {
  generateAccountMasterKey,
  generateHpkeKeyPair,
  publicKeyForPair,
  wrapAccountMasterKeyForClient,
} from "../../packages/crypto/dist/index.js";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    worker: { type: "string" },
    codex: { type: "string" },
    cli: { type: "string" },
    "desktop-test": { type: "string" },
    "stock-codex": { type: "string" },
    "opencode-v1": { type: "string" },
    "opencode-v2": { type: "string" },
    pi: { type: "string" },
    "deepseek-harness": { type: "string" },
    "claude-code": { type: "string" },
    "remote-opencode": { type: "string" },
  },
});
assert.ok(
  values.server &&
    values.worker &&
    values.codex &&
    values.cli &&
    values["desktop-test"],
  "Pass --server, --worker, --codex, --cli, and --desktop-test.",
);
const executables = Object.fromEntries(
  Object.entries(values).map(([key, value]) => [key, path.resolve(value)]),
);
const dir = await realpath(
  await mkdtemp(path.join(tmpdir(), "cantrip-inference-routing-")),
);
const env = fixtureEnvironment(path.join(dir, "server"));
env.CANTRIP_BOOTSTRAP_MODE = "standalone";
env.CANTRIP_TRUSTED_PROXIES = "loopback";
delete env.CANTRIP_WORKER_TOKEN;
const children = [];
const endpoints = [];

async function request(origin, route, body, expected = 200) {
  const response = await fetch(origin + route, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(origin === server?.origin ? { origin: "http://127.0.0.1:5173" } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(
    response.status,
    expected,
    route + " " + (response.ok ? "" : await response.text()),
  );
  return response;
}

async function endpointSettings(method = "GET", suffix = "", body) {
  const response = await fetch(
    server.origin + "/api/settings/inference-endpoint" + suffix,
    {
      method,
      headers: {
        origin: "http://127.0.0.1:5173",
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    },
  );
  assert.equal(
    response.status,
    200,
    "Inference endpoint settings request failed",
  );
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

async function subscriptionSettings(change, expected = 200) {
  const response = await fetch(
    server.origin + "/api/settings/inference-subscriptions",
    {
      method: change ? "PATCH" : "GET",
      headers: {
        origin: "http://127.0.0.1:5173",
        "content-type": "application/json",
      },
      body: change && JSON.stringify(change),
      signal: AbortSignal.timeout(10_000),
    },
  );
  assert.equal(response.status, expected);
  if (response.ok)
    assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

async function bearer(route, key, expected, options = {}) {
  const response = await fetch(server.origin + "/v1/" + route, {
    ...options,
    headers: {
      ...(key ? { authorization: "Bearer " + key } : {}),
      ...options.headers,
    },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, expected, "Bearer inference endpoint status");
  return response;
}

async function provider(label, remaining, model = "fixture") {
  let requests = 0;
  let cancelled;
  const cancellation = new Promise((resolve) => {
    cancelled = resolve;
  });
  const listener = createServer(async (request, response) => {
    if (request.method === "GET") {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          object: "list",
          data: [
            { id: model, object: "model", created: 0, owned_by: "fixture" },
          ],
        }),
      );
      return;
    }
    const parts = [];
    for await (const piece of request) parts.push(piece);
    const input = JSON.parse(Buffer.concat(parts));
    assert.equal(input.model, model);
    requests++;
    response.setHeader("x-ratelimit-limit-requests", "1000");
    response.setHeader("x-ratelimit-remaining-requests", String(remaining));
    response.setHeader("x-ratelimit-reset-requests", "2m");
    if (input.stream) {
      response.setHeader("content-type", "text/event-stream");
      response.write(
        'event: response.created\ndata: {"type":"response.created","response":{"model":"fixture"}}\n\n',
      );
      response.on("close", cancelled);
      return;
    }
    response.setHeader("content-type", "application/json");
    if (request.url.endsWith("/responses")) {
      response.end(
        JSON.stringify({
          id: "resp_fixture",
          object: "response",
          model,
          output: [
            {
              id: "msg_fixture",
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: label, annotations: [] }],
            },
          ],
          usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
        }),
      );
      return;
    }
    response.end(
      JSON.stringify({
        id: "chatcmpl_fixture",
        object: "chat.completion",
        model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: label },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
    );
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  endpoints.push(listener);
  return {
    url: "http://127.0.0.1:" + listener.address().port + "/v1",
    count: () => requests,
    cancellation,
  };
}

async function stockCodexProvider() {
  const native = "cantrip-codex-fixture";
  let toolCalls = 0;
  let toolOutputs = 0;
  let responsesAttempts = 0;
  let selectedTool;
  let cancelled;
  const upstreamClosed = new Promise((resolve) => {
    cancelled = resolve;
  });
  const listener = createServer(async (request, response) => {
    const content = {
      id: native,
      key: native,
      type: "llm",
      display_name: "Cantrip Codex Fixture",
      supports_tool_calling: true,
      context_length: 16_384,
      capabilities: { trained_for_tool_use: true },
    };
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [content], models: [content] }));
      return;
    }
    if (request.url === "/v1/responses") {
      responsesAttempts++;
      response.writeHead(404);
      response.end();
      return;
    }
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404);
      response.end();
      return;
    }
    const parts = [];
    for await (const chunk of request) parts.push(chunk);
    const input = JSON.parse(Buffer.concat(parts));
    assert.equal(input.model, native);
    const payload = (content, tool) => ({
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content,
            ...(tool ? { tool_calls: [tool] } : {}),
          },
          finish_reason: tool ? "tool_calls" : "stop",
        },
      ],
      usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 },
    });
    let result;
    if (JSON.stringify(input.messages.at(-1)).includes("fixture-cancel")) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "waiting" } }] })}\n\n`,
      );
      response.on("close", cancelled);
      return;
    }
    const tool = input.tools?.find((tool) =>
      tool.function?.name.startsWith("ctns_lookup_fixture_"),
    );
    if (input.messages.at(-1).role === "tool") {
      assert.match(input.messages.at(-1).content, /fixture tool output/);
      assert.equal(input.messages.at(-1).tool_call_id, "call_fixture");
      assert.ok(
        input.messages.some((message) =>
          message.tool_calls?.some(
            (call) =>
              call.function.name === selectedTool && call.id === "call_fixture",
          ),
        ),
      );
      toolOutputs++;
      result = payload("fixture done");
    } else if (!toolCalls && tool) {
      toolCalls++;
      selectedTool = tool.function.name;
      result = payload(null, {
        id: "call_fixture",
        type: "function",
        function: { name: selectedTool, arguments: "{}" },
      });
    } else {
      result = payload("fixture compaction summary");
    }
    if (!input.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(result));
      return;
    }
    const choice = result.choices[0];
    const delta = { ...choice.message };
    if (delta.tool_calls)
      delta.tool_calls = delta.tool_calls.map((tool, index) => ({
        ...tool,
        index,
      }));
    const events = [
      { choices: [{ index: 0, delta, finish_reason: choice.finish_reason }] },
      { choices: [], usage: result.usage },
    ];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") +
        "data: [DONE]\n\n",
    );
  });
  endpoints.push(listener);
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  return {
    native,
    url: `http://127.0.0.1:${listener.address().port}/v1`,
    upstreamClosed,
    assertUsed() {
      assert.ok(responsesAttempts >= 4);
      assert.equal(toolCalls, 1);
      assert.equal(toolOutputs, 1);
    },
  };
}

async function terminalClientProvider(
  fixture,
  { deplete = false, namespace = "cantrip-terminal", textOnly = false } = {},
) {
  let native = `${namespace}/reader`;
  let completed = 0;
  let cancelled;
  const upstreamClosed = new Promise((resolve) => {
    cancelled = resolve;
  });
  let sawLow = false;
  const listener = createServer(async (request, response) => {
    if (request.method === "GET") {
      const entry = {
        id: native,
        key: native,
        type: "llm",
        display_name: "Cantrip terminal fixture",
        supports_tool_calling: true,
        max_context_length: 16_384,
        max_output_tokens: 4096,
        capabilities: { trained_for_tool_use: true },
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [entry], models: [entry] }));
      return;
    }
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404);
      response.end();
      return;
    }
    const parts = [];
    for await (const chunk of request) parts.push(chunk);
    const input = JSON.parse(Buffer.concat(parts));
    assert.equal(input.model, native);
    const result = input.messages.findLast(
      (message) => message.role === "tool",
    );
    const remaining = deplete && (result || completed > 0) ? 19 : 700;
    sawLow ||= remaining === 19;
    response.setHeader("x-ratelimit-limit-requests", "1000");
    response.setHeader("x-ratelimit-remaining-requests", String(remaining));
    response.setHeader("x-ratelimit-reset-requests", "2m");
    if (JSON.stringify(input.messages).includes("fixture-cancel")) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        'data: {"id":"waiting","model":"waiting","choices":[{"index":0,"delta":{"content":"fixture waiting"},"finish_reason":null}]}\n\n',
      );
      response.on("close", cancelled);
      return;
    }
    const tool = input.tools?.find((entry) =>
      /(?:^|[_.-])read(?:_file)?$/i.test(entry.function?.name ?? ""),
    );
    let delta;
    let finish;
    if (textOnly) {
      finish = "stop";
      delta = { content: "fixture HTTPS complete" };
    } else if (result) {
      assert.match(
        JSON.stringify(result.content),
        /Cantrip fixture read result/,
      );
      completed++;
      finish = "stop";
      delta = { content: "fixture turn complete" };
    } else if (tool) {
      const fields = Object.keys(tool.function.parameters.properties);
      const argument = fields.find((name) => /path/i.test(name)) ?? "path";
      finish = "tool_calls";
      delta = {
        tool_calls: [
          {
            index: 0,
            id: "call_cantrip_read",
            type: "function",
            function: {
              name: tool.function.name,
              arguments: JSON.stringify({ [argument]: fixture }),
            },
          },
        ],
      };
    } else {
      finish = "stop";
      delta = { content: "Fixture session" };
    }
    const frame = (choices, usage) =>
      `data: ${JSON.stringify({
        id: "chatcmpl-fixture",
        object: "chat.completion.chunk",
        created: 0,
        model: native,
        choices,
        ...(usage ? { usage } : {}),
      })}\n\n`;
    if (!input.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "chatcmpl_fixture",
          model: native,
          choices: [{ message: delta, finish_reason: finish }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      frame([{ index: 0, delta, finish_reason: null }]) +
        frame([{ index: 0, delta: {}, finish_reason: finish }]) +
        frame([], {
          prompt_tokens: 10,
          completion_tokens: 4,
          total_tokens: 14,
        }) +
        "data: [DONE]\n\n",
    );
  });
  endpoints.push(listener);
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  return {
    get native() {
      return native;
    },
    url: `http://127.0.0.1:${listener.address().port}/v1`,
    replace() {
      native = `${namespace}/replacement`;
    },
    completed: () => completed,
    sawLow: () => sawLow,
    upstreamClosed,
  };
}

async function launchWorker(index, proxy) {
  const { code } = await (
    await request(
      server.origin,
      "/api/workers/enrollment-codes",
      { label: "Fixture " + index },
      201,
    )
  ).json();
  const workerId = "inference-routing-fixture-" + index;
  const process = spawn(
    executables.worker,
    ["--no-env-file", "--shutdown-on-stdin-close"],
    {
      cwd: dir,
      env: {
        ...env,
        CANTRIP_LOG_LEVEL: "debug",
        CANTRIP_SERVER_URL: server.origin,
        CANTRIP_WORKER_DATA_DIR: path.join(dir, workerId),
        CANTRIP_WORKER_ID: workerId,
        CANTRIP_WORKER_ENROLLMENT_CODE: code,
        CANTRIP_CODEX_BIN: executables.codex,
        CANTRIP_CLI_BIN: executables.cli,
        HTTP_PROXY: proxy,
        http_proxy: proxy,
        NO_PROXY: "localhost,127.0.0.1",
        no_proxy: "localhost,127.0.0.1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const completion = once(process, "close");
  let output = "";
  children.push({ process, completion, diagnostics: () => output });
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("data", (chunk) => {
      output = (output + chunk).slice(-18_000);
    });
  }
  for (let attempt = 0; attempt < 240; attempt++) {
    const URL = output.match(/http:\/\/127\.0\.0\.1:\d+\/v1/);
    if (URL && output.includes("worker.connection.connected")) {
      const ready = await fetch(URL[0] + "/models", {
        signal: AbortSignal.timeout(5_000),
      });
      if (ready.ok) return URL[0].slice(0, -3);
    }
    if (process.exitCode !== null) break;
    await delay(125);
  }
  throw new Error("Fixture worker failed to start: " + output);
}

let server;
try {
  server = await startServer(
    executables.server,
    ["--database", "pglite", "--port", "0", "--shutdown-on-stdin-close"],
    { cwd: dir, env },
  );
  const ownerId = "00000000-0000-0000-0000-000000000001";
  assert.deepEqual(await subscriptionSettings(), {
    chatgpt: false,
    claudeCode: false,
  });
  await subscriptionSettings(
    { provider: "chatgpt", enabled: true, confirmed: false },
    400,
  );
  assert.deepEqual(
    await subscriptionSettings({
      provider: "chatgpt",
      enabled: true,
      confirmed: true,
    }),
    { chatgpt: true, claudeCode: false },
  );
  assert.deepEqual(
    await subscriptionSettings({
      provider: "claude-code",
      enabled: true,
      confirmed: true,
    }),
    { chatgpt: true, claudeCode: true },
  );
  const id = randomUUID();
  const publicKey = await publicKeyForPair(await generateHpkeKeyPair());
  await request(
    server.origin,
    "/api/encryption/profile/initialize",
    {
      profile: {
        formatVersion: 1,
        activeMasterKeyRevision: 1,
        passwordKdf: null,
        passwordWrappedMasterKey: null,
        payloadMigrationStatus: "pending",
      },
      initialClient: {
        id,
        label: "Inference fixture",
        publicKey,
        wrappedMasterKey: await wrapAccountMasterKeyForClient({
          ownerId,
          clientId: id,
          accountMasterKey: generateAccountMasterKey(),
          masterKeyRevision: 1,
          clientPublicKey: publicKey,
        }),
      },
    },
    201,
  );
  const primary = await provider("first", 19);
  const alternate = await provider("second", 700);
  const portable = await provider("portable", 900, "portable-fixture");
  const providers = [primary, alternate].map(({ url }, index) => ({
    id: randomUUID(),
    name: "Endpoint " + index,
    kind: "openai-compatible",
    baseUrl: url,
    initialAccount: null,
  }));
  for (const configured of providers)
    await request(server.origin, "/api/settings/providers", configured, 201);
  await request(
    server.origin,
    "/api/settings/models",
    {
      name: "Fixture",
      operation: "language",
      routes: providers.map(({ id }) => ({
        providerId: id,
        modelName: "fixture",
      })),
    },
    201,
  );
  const portableId = randomUUID();
  await request(
    server.origin,
    "/api/settings/providers",
    {
      id: portableId,
      name: "Portable endpoint",
      kind: "openai-compatible",
      baseUrl: "http://portable.cantrip.test/v1",
      initialAccount: null,
    },
    201,
  );
  await request(
    server.origin,
    "/api/settings/models",
    {
      name: "Portable fixture",
      operation: "language",
      routes: [{ providerId: portableId, modelName: "portable-fixture" }],
    },
    201,
  );
  const proxy = new URL(portable.url).origin;
  const workers = [await launchWorker(1, proxy), await launchWorker(2, proxy)];
  assert.notEqual(workers[0], workers[1]);
  const chatgptCatalog = await request(
    workers[0],
    "/v1/cantrip/codex-models?chatgpt=true",
  );
  assert.deepEqual(await chatgptCatalog.json(), { models: [] });
  for (const [index, worker] of workers.entries()) {
    const list = await (await request(worker, "/v1/models")).json();
    assert.ok(list.data.some(({ id }) => id === "compatible:fixture"));
    const discovery = await request(worker, "/v1/cantrip/models");
    assert.equal(discovery.headers.get("cache-control"), "no-store");
    const catalog = await discovery.json();
    assert.equal(catalog.version, 1);
    assert.deepEqual(
      catalog.models.map(({ id }) => id),
      list.data.map(({ id }) => id),
    );
    assert.ok(catalog.models.every(({ display_name }) => display_name));
    assert.ok(!JSON.stringify(catalog).includes(alternate.url));

    const cli = await promisify(execFile)(
      executables.cli,
      [
        "inference",
        "connect",
        "--json",
        "--worker-data-dir",
        path.join(dir, "inference-routing-fixture-" + (index + 1)),
      ],
      { timeout: 20_000 },
    );
    const setup = JSON.parse(cli.stdout);
    assert.equal(setup.baseUrl, worker + "/v1");
    assert.equal(setup.credentialEnv, null);
    assert.deepEqual(setup.catalog, catalog);
  }
  async function invoke(worker) {
    return (
      await request(worker, "/v1/chat/completions", {
        model: "compatible:fixture",
        messages: [{ role: "user", content: "Fixture ping" }],
      })
    ).json();
  }
  assert.equal((await invoke(workers[0])).choices[0].message.content, "first");
  const switched = await Promise.all(
    Array.from({ length: 6 }, (_, i) => invoke(workers[i % 2])),
  );
  assert.ok(
    switched.every(
      (item) =>
        item.model === "compatible:fixture" &&
        item.choices[0].message.content === "second",
    ),
  );
  assert.equal(primary.count(), 1);
  assert.equal(alternate.count(), 6);
  assert.equal(
    (
      await fetch(
        server.origin +
          "/api/internal/inference/worker/models?workerId=inference-routing-fixture-1",
      )
    ).status,
    401,
  );
  const desktopHeaders = {
    "x-cantrip-native-inference": "1",
    "x-cantrip-account-id": ownerId,
  };
  const desktopModels = await fetch(
    server.origin + "/api/internal/inference/client/models",
    { headers: desktopHeaders },
  );
  assert.equal(desktopModels.status, 200);
  assert.ok(
    (await desktopModels.json()).data.some(
      ({ id }) => id === "compatible:fixture",
    ),
  );
  const portableReply = await fetch(
    server.origin + "/api/internal/inference/client/chat/completions",
    {
      method: "POST",
      headers: { ...desktopHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        model: "compatible:portable-fixture",
        messages: [{ role: "user", content: "Portable fixture" }],
      }),
    },
  );
  assert.equal(portableReply.status, 200);
  assert.equal(
    (await portableReply.json()).choices[0].message.content,
    "portable",
  );
  assert.equal(portable.count(), 1);
  const wrongOwner = await fetch(
    server.origin + "/api/internal/inference/client/models",
    {
      headers: { ...desktopHeaders, "x-cantrip-account-id": "wrong-owner" },
    },
  );
  assert.equal(wrongOwner.status, 401);
  const desktopReply = await fetch(
    server.origin + "/api/internal/inference/client/chat/completions",
    {
      method: "POST",
      headers: { ...desktopHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        model: "compatible:fixture",
        messages: [{ role: "user", content: "Desktop fixture" }],
      }),
    },
  );
  assert.equal(desktopReply.status, 200);
  assert.equal(
    (await desktopReply.json()).choices[0].message.content,
    "second",
  );
  assert.equal((await endpointSettings()).enabled, false);
  await bearer("models", undefined, 401);
  await bearer("cantrip/models", undefined, 401);
  await bearer("chat/completions", undefined, 401, { method: "POST" });
  await bearer("responses", undefined, 401, { method: "POST" });
  assert.equal(
    (await endpointSettings("PATCH", "", { enabled: true })).enabled,
    true,
  );
  const firstKey = (await endpointSettings("GET", "/key")).apiKey;
  assert.ok(/^[A-Za-z0-9_-]{64}$/.test(firstKey));
  await bearer("models", firstKey, 400, {
    headers: { "cantrip-inference-hop": "1" },
  });
  const keyedModels = await bearer("models", firstKey, 200);
  assert.ok(
    (await keyedModels.json()).data.some(
      ({ id }) => id === "compatible:fixture",
    ),
  );
  const keyedCatalog = await bearer("cantrip/models", firstKey, 200);
  assert.equal(keyedCatalog.headers.get("cache-control"), "no-store");
  assert.ok(
    (await keyedCatalog.json()).models.some(
      ({ id }) => id === "compatible:fixture",
    ),
  );
  const keyedChat = await bearer("chat/completions", firstKey, 200, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "compatible:fixture",
      messages: [{ role: "user", content: "Hosted fixture" }],
    }),
  });
  assert.equal((await keyedChat.json()).choices[0].message.content, "second");
  const keyedResponse = await bearer("responses", firstKey, 200, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "compatible:fixture",
      input: "Hosted Responses fixture",
    }),
  });
  assert.equal(
    (await keyedResponse.json()).output[0].content[0].text,
    "second",
  );
  await bearer("models", firstKey, 400, {
    headers: {
      "x-forwarded-for": "192.0.2.50",
      "x-forwarded-proto": "http",
    },
  });
  await bearer("models", firstKey, 200, {
    headers: {
      "x-forwarded-for": "192.0.2.50",
      "x-forwarded-proto": "https",
    },
  });
  await endpointSettings("PATCH", "", { enabled: false });
  await bearer("models", firstKey, 401);
  await endpointSettings("PATCH", "", { enabled: true });
  assert.ok(
    firstKey === (await endpointSettings("GET", "/key")).apiKey,
    "Disable and re-enable must preserve the key",
  );
  await endpointSettings("POST", "/key");
  const newKey = (await endpointSettings("GET", "/key")).apiKey;
  assert.ok(
    /^[A-Za-z0-9_-]{64}$/.test(newKey) && newKey !== firstKey,
    "Regeneration must produce a new key",
  );
  await bearer("models", firstKey, 401);
  await bearer("models", newKey, 200);
  await bearer("cantrip/models", firstKey, 401);
  await bearer("cantrip/models", newKey, 200);
  const controller = new AbortController();
  const response = await fetch(workers[1] + "/v1/responses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "compatible:fixture",
      input: "streaming",
      stream: true,
    }),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
  });
  assert.ok(response.ok, "Responses streaming request failed");
  const reader = response.body.getReader();
  const chunk = await reader.read();
  assert.match(Buffer.from(chunk.value).toString(), /compatible:fixture/);
  controller.abort();
  await Promise.race([
    alternate.cancellation,
    delay(10_000, undefined, { ref: false }).then(() =>
      assert.fail("Upstream was still running after client disconnect"),
    ),
  ]);
  const desktopTest = spawn(
    executables["desktop-test"],
    [
      "inference_api::tests::native_desktop_serves_live_worker_bound_and_portable_routes",
      "--ignored",
      "--exact",
    ],
    {
      env: { ...process.env, CANTRIP_INFERENCE_FIXTURE_SERVER: server.origin },
      stdio: "inherit",
    },
  );
  const [desktopCode] = await once(desktopTest, "close");
  assert.equal(desktopCode, 0, "Native desktop transport fixture failed");
  assert.equal(portable.count(), 2);
  const receipts = await Promise.all(
    [...providers.map(({ id }) => id), portableId].map(async (id) => {
      const response = await request(
        server.origin,
        "/api/analytics/provider-telemetry/" + id + "/export",
      );
      return (await response.json()).tokenUsage.filter(
        (receipt) => receipt.attemptKind === "external-inference",
      );
    }),
  );
  assert.deepEqual(
    receipts.map((rows) => rows.length),
    [primary.count(), alternate.count() - 1, portable.count()],
  );
  const usageRows = receipts.flat();
  assert.ok(
    usageRows.every(
      (row) =>
        row.inputTokens === 3 &&
        row.outputTokens === 2 &&
        row.reportedTotalTokens === 5,
    ),
  );
  assert.equal(
    new Set(usageRows.map((row) => row.sourceKey)).size,
    usageRows.length,
  );
  const refreshModel = "compatible:refresh-fixture";
  const refreshedModels = async () =>
    (await (await request(workers[0], "/v1/cantrip/models")).json()).models;
  assert.ok(!(await refreshedModels()).some(({ id }) => id === refreshModel));
  const added = await (
    await request(
      server.origin,
      "/api/settings/models",
      {
        name: "Refresh fixture",
        operation: "language",
        routes: [{ providerId: portableId, modelName: "refresh-fixture" }],
      },
      201,
    )
  ).json();
  assert.ok((await refreshedModels()).some(({ id }) => id === refreshModel));
  const removed = await fetch(
    server.origin + "/api/settings/models/" + added.id,
    {
      method: "DELETE",
      headers: { origin: "http://127.0.0.1:5173" },
      signal: AbortSignal.timeout(10_000),
    },
  );
  assert.ok(removed.ok, "Could not remove the model refresh fixture");
  assert.ok(!(await refreshedModels()).some(({ id }) => id === refreshModel));

  if (executables["stock-codex"]) {
    const fixture = await stockCodexProvider();
    const id = randomUUID();
    await request(
      server.origin,
      "/api/settings/providers",
      {
        id,
        name: "Codex fixture",
        kind: "lm-studio",
        baseUrl: fixture.url,
        initialAccount: null,
      },
      201,
    );
    await request(
      server.origin,
      "/api/settings/models",
      {
        name: "Codex fixture",
        operation: "language",
        routes: [{ providerId: id, modelName: fixture.native }],
      },
      201,
    );
    await verifyCodexClient({
      cli: executables.cli,
      codex: executables["stock-codex"],
      base: workers[0] + "/v1",
      directory: path.join(dir, "stock-codex"),
      model: `lm-studio:${fixture.native}`,
      upstreamClosed: fixture.upstreamClosed,
    });
    fixture.assertUsed();
  }
  const terminalTools = [
    executables["opencode-v1"],
    executables["opencode-v2"],
    executables.pi,
  ].filter(Boolean);
  if (terminalTools.length) {
    const directory = path.join(dir, "terminal-tools");
    const file = path.join(directory, "fixture.txt");
    const fixtures = [
      await terminalClientProvider(file, { deplete: true }),
      await terminalClientProvider(file),
    ];
    const configurations = fixtures.map((fixture, index) => ({
      id: randomUUID(),
      name: `Terminal clients fixture ${index + 1}`,
      kind: "lm-studio",
      baseUrl: fixture.url,
      initialAccount: null,
    }));
    for (const configured of configurations) {
      await request(server.origin, "/api/settings/providers", configured, 201);
    }
    const [fixture, backup] = fixtures;
    const addProfile = async () =>
      (
        await (
          await request(
            server.origin,
            "/api/settings/models",
            {
              name: "Terminal clients fixture",
              operation: "language",
              routes: configurations.map(({ id }) => ({
                providerId: id,
                modelName: fixture.native,
              })),
            },
            201,
          )
        ).json()
      ).id;
    const profile = await addProfile();
    await verifyTerminalClients({
      cli: executables.cli,
      openCodeV1: executables["opencode-v1"],
      openCodeV2: executables["opencode-v2"],
      pi: executables.pi,
      base: workers[0] + "/v1",
      directory,
      model: `lm-studio:${fixture.native}`,
      replaceCatalogModel: async () => {
        fixtures.forEach((provider) => provider.replace());
        const removed = await fetch(
          server.origin + "/api/settings/models/" + profile,
          {
            method: "DELETE",
            headers: { origin: "http://127.0.0.1:5173" },
            signal: AbortSignal.timeout(10_000),
          },
        );
        assert.ok(removed.ok);
        await addProfile();
        return `lm-studio:${fixture.native}`;
      },
    });
    assert.ok(fixture.sawLow(), "The first tool must observe 1.9% remaining");
    assert.equal(fixture.completed(), 1);
    assert.equal(backup.completed(), terminalTools.length - 1);
  }
  if (executables["deepseek-harness"]) {
    const directory = path.join(dir, "deepseek-harness");
    const fixture = await terminalClientProvider(
      path.join(directory, "fixture.txt"),
      { namespace: "cantrip-dsh" },
    );
    const id = randomUUID();
    await request(
      server.origin,
      "/api/settings/providers",
      {
        id,
        name: "DeepSeek Harness fixture",
        kind: "lm-studio",
        baseUrl: fixture.url,
        initialAccount: null,
      },
      201,
    );
    await request(
      server.origin,
      "/api/settings/models",
      {
        name: "DeepSeek Harness fixture",
        operation: "language",
        routes: [{ providerId: id, modelName: fixture.native }],
      },
      201,
    );
    await verifyDeepSeekHarness({
      cli: executables.cli,
      harness: executables["deepseek-harness"],
      base: workers[0] + "/v1",
      directory,
      model: `lm-studio:${fixture.native}`,
    });
    assert.ok(fixture.completed() >= 1);
  }
  if (executables["claude-code"]) {
    const directory = path.join(dir, "claude-code");
    const fixture = await terminalClientProvider(
      path.join(directory, "fixture.txt"),
      { namespace: "cantrip-messages" },
    );
    const id = randomUUID();
    const model = `lm-studio:${fixture.native}`;
    await request(
      server.origin,
      "/api/settings/providers",
      {
        id,
        name: "Claude Code fixture",
        kind: "lm-studio",
        baseUrl: fixture.url,
        initialAccount: null,
      },
      201,
    );
    await request(
      server.origin,
      "/api/settings/models",
      {
        name: "Claude Code fixture",
        operation: "language",
        routes: [{ providerId: id, modelName: fixture.native }],
      },
      201,
    );
    const messagesCatalog = "/anthropic/v1/models";
    const catalog = await (
      await request(workers[0], messagesCatalog + "?limit=1000")
    ).json();
    assert.ok(
      catalog.data.some(
        (entry) => entry.id === model && entry.type === "model",
      ),
    );
    const mode = await (
      await request(
        workers[0],
        messagesCatalog + "/" + encodeURIComponent(model),
      )
    ).json();
    assert.equal(mode.id, model);
    const publicHeaders = (key) => ({
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    });
    const hosted = async (route, key, expected, additional = {}, body) => {
      const result = await fetch(server.origin + route, {
        method: body ? "POST" : "GET",
        headers: { ...publicHeaders(key), ...additional },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(result.status, expected, route);
      return result.json();
    };
    const hostedCatalog = await hosted(messagesCatalog, newKey, 200);
    assert.ok(hostedCatalog.data.some((entry) => entry.id === model));
    assert.equal(
      (await hosted(messagesCatalog, firstKey, 401)).error.type,
      "authentication_error",
    );
    await hosted(messagesCatalog, newKey, 401, {
      authorization: "Bearer " + firstKey,
    });
    await hosted(messagesCatalog, newKey, 200, {
      authorization: "Bearer " + newKey,
    });
    const reply = await hosted(
      "/anthropic/v1/messages",
      newKey,
      200,
      { "content-type": "application/json" },
      {
        model,
        max_tokens: 64,
        system: [{ type: "text", text: "Start" }],
        messages: [{ role: "user", content: "Fixture ping" }],
      },
    );
    assert.equal(reply.model, model);
    assert.equal(reply.stop_reason, "end_turn");
    assert.equal(reply.usage.input_tokens, 10);
    await hosted(
      "/anthropic/v1/messages/count_tokens",
      newKey,
      404,
      {},
      { model, messages: [] },
    );
    await verifyClaudeCode({
      cli: executables.cli,
      claude: executables["claude-code"],
      base: workers[0] + "/v1",
      directory,
      model,
      upstreamClosed: fixture.upstreamClosed,
    });
    assert.equal(fixture.completed(), 1);
    const response = await request(
      server.origin,
      "/api/analytics/provider-telemetry/" + id + "/export",
    );
    const usage = (await response.json()).tokenUsage.filter(
      (receipt) => receipt.attemptKind === "external-inference",
    );
    assert.equal(usage.length, 3, "Record once per completed Messages request");
    assert.ok(
      usage.every(
        (receipt) =>
          receipt.inputTokens === 10 &&
          receipt.outputTokens === 4 &&
          receipt.reportedTotalTokens === 14,
      ),
    );
    assert.equal(new Set(usage.map((receipt) => receipt.sourceKey)).size, 3);
  }
  if (executables["remote-opencode"]) {
    const fixture = await terminalClientProvider(null, {
      namespace: "cantrip-https",
      textOnly: true,
    });
    const id = randomUUID();
    await request(
      server.origin,
      "/api/settings/providers",
      {
        id,
        name: "Remote HTTPS fixture",
        kind: "lm-studio",
        baseUrl: fixture.url,
        initialAccount: null,
      },
      201,
    );
    await request(
      server.origin,
      "/api/settings/models",
      {
        name: "Remote HTTPS fixture",
        operation: "language",
        routes: [{ providerId: id, modelName: fixture.native }],
      },
      201,
    );
    await verifyRemoteOpenCode({
      cli: executables.cli,
      openCode: executables["remote-opencode"],
      workerBase: workers[0] + "/v1",
      serverOrigin: server.origin,
      directory: path.join(dir, "remote-opencode"),
      model: `lm-studio:${fixture.native}`,
      key: newKey,
    });
  }
  const port = new URL(server.origin).port;
  await server.close();
  server = await startServer(
    executables.server,
    ["--database", "pglite", "--port", port, "--shutdown-on-stdin-close"],
    { cwd: dir, env },
  );
  assert.equal((await endpointSettings()).enabled, true);
  assert.deepEqual(await subscriptionSettings(), {
    chatgpt: true,
    claudeCode: true,
  });
  assert.deepEqual(
    await subscriptionSettings({
      provider: "chatgpt",
      enabled: false,
      confirmed: false,
    }),
    { chatgpt: false, claudeCode: true },
  );
  assert.ok(
    newKey === (await endpointSettings("GET", "/key")).apiKey,
    "Server restart must preserve the key",
  );
  await bearer("models", newKey, 200);
  await bearer("cantrip/models", firstKey, 401);
  await bearer("cantrip/models", newKey, 200);
  await bearer("models", firstKey, 401);
  console.log(
    JSON.stringify({
      workers: workers.length,
      firstAccountRequests: primary.count(),
      secondAccountRequests: alternate.count(),
      portableAccountRequests: portable.count(),
      uniqueUsageRecords: usageRows.length,
      qualifiedModel: "compatible:fixture",
      unauthenticatedWorkerAccessRejected: true,
      cancellationReachedUpstream: true,
      desktopDispatch: true,
      modelCatalogRefresh: true,
      workerCliDiscovery: true,
      stockCodexTransport: Boolean(executables["stock-codex"]),
      terminalToolRoundTrips: terminalTools.length,
      accountFailoverAcrossTools: terminalTools.length > 1,
      deepSeekHarness: Boolean(executables["deepseek-harness"]),
      claudeCode: Boolean(executables["claude-code"]),
      hostedKeyLifecycle: true,
      subscriptionConsentLifecycle: true,
      remoteTlsEnforced: true,
      remoteOpenCode: Boolean(executables["remote-opencode"]),
    }),
  );
} catch (error) {
  const relevant = (output) =>
    output
      .split("\n")
      .filter((line) =>
        /inference\.api\.(run|cancel)|command.*(reject|error|failed)|inference.*available|admission.*error/.test(
          line,
        ),
      )
      .slice(-18)
      .map((line) => line.replace(/Bearer [\w-]+/g, "Bearer [redacted]"));
  console.log(
    JSON.stringify(
      {
        fixtureEndpoints: endpoints.length,
        server: relevant(server?.diagnostics() ?? ""),
        workers: children.map((child) => relevant(child.diagnostics())),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await Promise.allSettled(
    children.map(async ({ process, completion }) => {
      process.stdin.end();
      const timeout = setTimeout(() => process.kill("SIGTERM"), 5000);
      try {
        await completion;
      } finally {
        clearTimeout(timeout);
      }
    }),
  );
  try {
    await server?.close();
  } finally {
    await Promise.all(
      endpoints.map(
        (endpoint) =>
          new Promise((resolve) => {
            endpoint.close(resolve);
            endpoint.closeAllConnections();
          }),
      ),
    );
    await rm(dir, { recursive: true, force: true });
  }
}
