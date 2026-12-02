import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { waitForDevelopmentServer } from "./wait-for-server.mjs";

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "cantrip-server-wait-"));
  let requests = 0;
  let available = false;
  const server = http.createServer((request, response) => {
    assert.equal(request.url, "/api/health");
    requests++;
    response.writeHead(available ? 204 : 503).end();
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const startupFile = path.join(directory, "startup.json");
  return {
    environment: {
      CANTRIP_SERVER_URL: `http://127.0.0.1:${server.address().port}`,
      CANTRIP_DEV_STARTUP_TIMEOUT_MS: "12000",
      CANTRIP_DEVTOP_SERVER_STATE_FILE: startupFile,
    },
    get requests() {
      return requests;
    },
    enableServer() {
      available = true;
    },
    async publishReady() {
      await writeFile(`${startupFile}.tmp`, JSON.stringify({ phase: "ready" }));
      await rename(`${startupFile}.tmp`, startupFile);
    },
  };
}

test("devtop backs off during startup and wakes on the launcher event", async (t) => {
  const server = await fixture(t);
  const ready = waitForDevelopmentServer(undefined, {
    environment: server.environment,
  });
  await delay(4_100);
  const probes = server.requests;
  server.enableServer();
  const released = performance.now();
  await server.publishReady();
  await ready;
  assert.ok(probes > 0 && probes <= 6, `${probes} probes`);
  assert.ok(
    performance.now() - released < 1_500,
    "no need to wait for backoff",
  );
});

test("the launcher event still requires a successful service request", async (t) => {
  const server = await fixture(t);
  const controller = new AbortController();
  const wait = waitForDevelopmentServer(controller.signal, {
    environment: server.environment,
  });
  const aborted = assert.rejects(wait, { name: "AbortError" });
  await server.publishReady();
  await delay(500);
  assert.ok(server.requests > 1);
  controller.abort();
  await aborted;
});

test("the HTTP fallback works without the launcher signal", async (t) => {
  const server = await fixture(t);
  const ready = waitForDevelopmentServer(undefined, {
    environment: server.environment,
  });
  await delay(500);
  server.enableServer();
  await ready;
  assert.ok(server.requests >= 2);
});
