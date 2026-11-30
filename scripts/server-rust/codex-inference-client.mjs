// Run the stock Codex app server with the Cantrip-generated provider config.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

export async function verifyCodexClient({
  cli,
  codex,
  base,
  directory,
  model,
  upstreamClosed,
}) {
  const { stdout: configuration } = await promisify(execFile)(
    cli,
    ["inference", "codex", "--base-url", base],
    { timeout: 20_000 },
  );
  await mkdir(directory);
  await writeFile(path.join(directory, "config.toml"), configuration);
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          ![
            "OPENAI_API_KEY",
            "CODEX_API_KEY",
            "CHATGPT_ACCESS_TOKEN",
            "CANTRIP_INFERENCE_API_KEY",
          ].includes(name),
      ),
    ),
    CODEX_HOME: directory,
  };
  const child = spawn(
    codex,
    [
      "app-server",
      "--listen",
      "stdio://",
      "--enable",
      "api_key_model_discovery",
      "-c",
      'model_provider="cantrip"',
      "-c",
      'web_search="disabled"',
      "-c",
      "analytics.enabled=false",
    ],
    { env, cwd: directory, stdio: ["pipe", "pipe", "pipe"] },
  );
  const closed = once(child, "close");
  let diagnostics = "";
  child.stderr.on("data", (chunk) => {
    diagnostics = (diagnostics + chunk).slice(-8000);
  });
  const frames = [];
  const pending = new Map();
  let rpcId = 0;
  let toolCall = false;
  const send = (frame) => child.stdin.write(JSON.stringify(frame) + "\n");
  createInterface({ input: child.stdout }).on("line", (line) => {
    const frame = JSON.parse(line);
    frames.push(frame);
    if (frame.method === "item/tool/call") {
      toolCall =
        frame.params.tool === "lookup_fixture" &&
        frame.params.namespace === "cantrip_fixture";
      send({
        id: frame.id,
        result: {
          success: toolCall,
          contentItems: [{ type: "inputText", text: "fixture tool output" }],
        },
      });
    } else if (frame.id !== undefined && !frame.method) {
      pending.get(frame.id)?.(frame);
    }
  });
  const bounded = (promise, method) =>
    Promise.race([
      promise,
      closed.then(([code]) => {
        throw new Error(`Codex exited ${code} while running ${method}`);
      }),
      delay(35_000, null, { ref: false }).then(() => {
        throw new Error(`Codex timed out running ${method}`);
      }),
    ]);
  const rpc = async (method, params = {}) => {
    const id = ++rpcId;
    const response = new Promise((resolve) => pending.set(id, resolve));
    send({ id, method, params });
    const reply = await bounded(response, method);
    pending.delete(id);
    assert.ok(!reply.error, `${method} ${JSON.stringify(reply.error)}`);
    return reply.result;
  };
  const awaitFrame = (matches, label) =>
    bounded(
      (async () => {
        while (true) {
          const frame = frames.find(matches);
          if (frame) return frame;
          await delay(30, undefined, { ref: false });
        }
      })(),
      label,
    );
  const complete = (id) =>
    awaitFrame(
      (frame) =>
        frame.method === "turn/completed" && frame.params.turn.id === id,
      "turn completion",
    );

  try {
    await rpc("initialize", {
      clientInfo: {
        name: "cantrip_gateway_fixture",
        title: "Cantrip gateway fixture",
        version: "1",
      },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized" });
    const inventory = await rpc("model/list", { includeHidden: false });
    assert.ok(
      inventory.data.some((entry) => entry.model === model),
      "Stock Codex did not discover the fixture model",
    );
    const { thread } = await rpc("thread/start", {
      model,
      cwd: directory,
      approvalPolicy: "never",
      sandbox: "read-only",
      dynamicTools: [
        {
          name: "lookup_fixture",
          namespace: "cantrip_fixture",
          description: "Return the deterministic fixture value",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        },
      ],
    });
    const start = (text) =>
      rpc("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text, text_elements: [] }],
      });
    const { turn } = await start(
      "Call lookup_fixture and report what it returned.",
    );
    const completed = await complete(turn.id);
    assert.equal(
      completed.params.turn.status,
      "completed",
      JSON.stringify(completed.params.turn.error),
    );
    assert.ok(toolCall, "Stock Codex did not execute the fixture tool");
    assert.ok(
      frames.some(
        (frame) =>
          frame.method === "item/agentMessage/delta" &&
          frame.params.delta.includes("fixture done"),
      ),
    );

    const compactOffset = frames.length;
    await rpc("thread/compact/start", { threadId: thread.id });
    const compact = await awaitFrame(
      (frame) =>
        frames.indexOf(frame) >= compactOffset &&
        frame.method === "turn/completed",
      "local compaction",
    );
    assert.equal(
      compact.params.turn.status,
      "completed",
      JSON.stringify(compact.params.turn.error),
    );

    const pending = await start("fixture-cancel");
    await awaitFrame(
      (frame) =>
        frame.method === "item/agentMessage/delta" &&
        frame.params.delta.includes("waiting"),
      "cancellation fixture output",
    );
    await rpc("turn/interrupt", {
      threadId: thread.id,
      turnId: pending.turn.id,
    });
    await bounded(upstreamClosed, "upstream cancellation");
  } catch (error) {
    throw new Error(`Stock Codex gateway fixture failed\n${diagnostics}`, {
      cause: error,
    });
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 5000);
    await closed;
    clearTimeout(timer);
  }
}
