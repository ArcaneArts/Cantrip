import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { prepareDevelopmentWorker } from "./devtop-tools.mjs";

for (const reuseCli of [true, false]) {
  test(
    reuseCli
      ? "publishes the worker without building an explicitly configured CLI"
      : "continues to build the default CLI before publishing the worker",
    async (t) => {
      const directory = await mkdtemp(
        path.join(tmpdir(), "cantrip-devtop-cli-"),
      );
      t.after(() => rm(directory, { recursive: true, force: true }));
      const server = createServer((request, response) => {
        assert.equal(request.url, "/api/health");
        response.writeHead(200).end();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      t.after(() => new Promise((resolve) => server.close(resolve)));
      const invocation = path.join(directory, "invocation.json");
      const pnpm = path.join(directory, "pnpm.cjs");
      const readyFile = path.join(directory, "worker-ready.json");
      await writeFile(
        pnpm,
        `require("node:fs").writeFileSync(${JSON.stringify(invocation)}, JSON.stringify(process.argv.slice(2)))`,
      );
      const controller = new AbortController();
      t.after(() => controller.abort());
      const worker = prepareDevelopmentWorker({
        signal: controller.signal,
        reuseCli,
        environment: {
          npm_execpath: pnpm,
          CANTRIP_SERVER_URL: `http://127.0.0.1:${server.address().port}`,
          CANTRIP_DEVTOP_WORKER_READY_FILE: readyFile,
          CANTRIP_DEVTOP_QA_PORTS: "isolated",
          CANTRIP_CODEX_BIN: path.join(directory, "codex"),
          CARGO_TARGET_DIR: path.join(directory, "target"),
        },
      });

      const binary = path.join(directory, "worker");
      await worker.server;
      await worker.publish(binary);
      assert.equal(JSON.parse(await readFile(readyFile, "utf8")), binary);
      if (reuseCli)
        await assert.rejects(readFile(invocation), { code: "ENOENT" });
      else
        assert.deepEqual(JSON.parse(await readFile(invocation, "utf8")), [
          "run",
          "cli:build",
        ]);
    },
  );
}
