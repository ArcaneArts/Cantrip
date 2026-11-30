// Exercise an actual Linux client over HTTPS from Docker's network.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function verifyRemoteOpenCode({
  cli,
  openCode,
  workerBase,
  serverOrigin,
  directory,
  model,
  key,
}) {
  await mkdir(directory);
  const name = "cantrip-inference-" + randomUUID();
  const certificate = path.join(directory, "fixture.crt");
  // Keep the TLS private key outside the directory mounted by the client.
  const privateKey = directory + ".key";
  await execute(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-days",
      "1",
      "-subj",
      "/CN=host.docker.internal",
      "-addext",
      "subjectAltName=DNS:host.docker.internal",
      "-keyout",
      privateKey,
      "-out",
      certificate,
    ],
    { timeout: 10_000 },
  );
  const edge = createServer(
    { cert: await readFile(certificate), key: await readFile(privateKey) },
    (incoming, outgoing) => {
      if (!incoming.url.startsWith("/v1/") || incoming.url.startsWith("//")) {
        outgoing.writeHead(404).end();
        return;
      }
      const upstream = request(
        new URL(incoming.url, serverOrigin),
        {
          method: incoming.method,
          headers: {
            ...incoming.headers,
            "x-forwarded-for": incoming.socket.remoteAddress,
            "x-forwarded-proto": "https",
          },
        },
        (response) => {
          outgoing.writeHead(response.statusCode, response.headers);
          response.pipe(outgoing);
        },
      );
      upstream.on("error", () => {
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end();
      });
      outgoing.on("close", () => upstream.destroy());
      incoming.pipe(upstream);
    },
  );
  edge.listen(0, "0.0.0.0");
  await once(edge, "listening");
  try {
    const { stdout } = await execute(
      cli,
      ["inference", "opencode", "--base-url", workerBase],
      { timeout: 20_000 },
    );
    const config = JSON.parse(stdout);
    const provider = config.providers.cantrip;
    assert.ok(provider.models[model], "The fixture model must be exportable");
    provider.settings.baseURL = `https://host.docker.internal:${edge.address().port}/v1`;
    provider.env = ["CANTRIP_INFERENCE_API_KEY"];
    await writeFile(
      path.join(directory, "opencode.json"),
      JSON.stringify({ ...config, permission: { "*": "deny" } }),
    );
    const run = execute(
      "docker",
      [
        "run",
        "--rm",
        "-i",
        "--pull=never",
        "--name",
        name,
        "--mount",
        `type=bind,source=${directory},target=/fixture,readonly`,
        "--mount",
        `type=bind,source=${openCode},target=/usr/local/bin/opencode,readonly`,
        "eclipse-temurin:21-jdk-noble",
        "sh",
        "-ec",
        [
          "cp /fixture/fixture.crt /usr/local/share/ca-certificates/cantrip-fixture.crt",
          "update-ca-certificates >/dev/null",
          "IFS= read -r CANTRIP_INFERENCE_API_KEY",
          "export CANTRIP_INFERENCE_API_KEY",
          "export NODE_EXTRA_CA_CERTS=/fixture/fixture.crt",
          "export HOME=/tmp/cantrip OPENCODE_CONFIG=/fixture/opencode.json",
          "export OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_AUTOUPDATE=1",
          'mkdir -p "$HOME"',
          'cd "$HOME"',
          'exec opencode --standalone run --format json --model "$1" "Fixture HTTPS request" </dev/null',
        ].join("\n"),
        "sh",
        `cantrip/${model}`,
      ],
      { timeout: 55_000 },
    );
    run.child.stdin.end(key + "\n");
    assert.match((await run).stdout, /fixture HTTPS complete/);
  } finally {
    await new Promise((resolve) => {
      edge.close(resolve);
      edge.closeAllConnections();
    });
    await execute("docker", ["rm", "-f", name], { timeout: 8_000 }).catch(
      () => {},
    );
  }
}
