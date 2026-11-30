// Exercise the exported provider through DeepSeek Harness's real headless profile.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function verifyDeepSeekHarness({
  cli,
  harness,
  base,
  directory,
  model,
}) {
  await mkdir(directory);
  await writeFile(
    path.join(directory, "fixture.txt"),
    "Cantrip fixture read result\n",
  );
  const home = path.join(directory, "dsh");
  const profile = path.join(home, "profiles", "headless");

  const config = await execute(
    cli,
    ["inference", "deepseek-harness", "--base-url", base],
    { timeout: 20_000 },
  );
  const [patch] = JSON.parse(config.stdout);
  assert.equal(patch.id, "llm-pi-ai");
  const expected = patch.config.providers["cantrip-chat"];
  assert.ok(expected.models.some(({ id }) => id === model));
  assert.equal(expected.api, "openai-completions");

  await mkdir(profile, { recursive: true });
  await writeFile(
    path.join(profile, "cordis.patch.yml"),
    JSON.stringify([
      patch,
      {
        id: "agent-default-model",
        config: { provider: "cantrip-chat", model },
      },
    ]),
  );
  const env = {
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    LANG: "en_US.UTF-8",
    HOME: directory,
    DSH_HOME: home,
    CANTRIP_LOCAL_INFERENCE_KEY: "cantrip-local",
  };
  async function run(args) {
    const result = execute(harness, ["headless", ...args], {
      cwd: directory,
      env,
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    result.child.stdin?.end();
    return result;
  }
  const composed = await run(["--dump-config"]);
  assert.ok(composed.stdout.includes("cantrip-chat"));
  assert.ok(composed.stdout.includes(model));
  const result = await run([
    "--json",
    "--permission-mode",
    "read-only",
    "--approval-policy",
    "never",
    "Use the read tool to read fixture.txt and report its text.",
  ]);
  assert.match(result.stdout, /fixture turn complete/);
  await verifyDiscovery(harness, base, model);
}

async function verifyDiscovery(harness, baseURL, model) {
  // This is the same service and adapter used by Settings → Fetch available models.
  const resolve = createRequire(await realpath(harness)).resolve;
  const load = (name) => import(pathToFileURL(resolve(name)).href);
  const [{ Context }, { LlmRuntime }, piAi] = await Promise.all([
    load("@deepseek-ai/cordis"),
    load("@deepseek-ai/dsh-llm"),
    load("@deepseek-ai/dsh-llm-pi-ai"),
  ]);
  const context = new Context();
  const llm = context.plugin(LlmRuntime);
  const adapter = context.plugin(piAi, { providers: {} });
  try {
    await llm.await();
    await adapter.await();
    const models = await context.llm.discoverModels(
      "llm-pi-ai",
      {
        baseURL,
        api: "openai-completions",
      },
      AbortSignal.timeout(15_000),
    );
    assert.ok(models.some((entry) => entry.id === model));
  } finally {
    await adapter.dispose();
    await llm.dispose();
  }
}
