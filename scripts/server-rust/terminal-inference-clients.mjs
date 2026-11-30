// Exercise the model picker and a read-only tool round-trip in real clients.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function verifyTerminalClients({
  cli,
  openCodeV1,
  openCodeV2,
  pi,
  base,
  directory,
  model,
  replaceCatalogModel,
}) {
  await mkdir(directory);
  await execute("git", ["init", "--quiet", directory]);
  const fixture = path.join(directory, "fixture.txt");
  await writeFile(fixture, "Cantrip fixture read result\n");
  const prompt = "Use the read tool to read fixture.txt and report its text.";
  const exported = async (...args) =>
    (
      await execute(cli, ["inference", ...args, "--base-url", base], {
        timeout: 20_000,
      })
    ).stdout;

  function run(binary, args, environment = {}, home = directory) {
    const command = execute(binary, args, {
      cwd: directory,
      timeout: 50_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        TERM: "dumb",
        LANG: "en_US.UTF-8",
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, "config"),
        XDG_DATA_HOME: path.join(home, "data"),
        XDG_CACHE_HOME: path.join(home, "cache"),
        XDG_STATE_HOME: path.join(home, "state"),
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
        PI_OFFLINE: "1",
        ...environment,
      },
    });
    command.child.stdin?.end();
    return command;
  }

  for (const [version, binary] of [
    ["v1", openCodeV1],
    ["v2", openCodeV2],
  ]) {
    if (!binary) continue;
    const v1 = version === "v1";
    const config = JSON.parse(await exported("opencode", "--format", version));
    assert.ok(
      config[v1 ? "provider" : "providers"].cantrip.models[model],
      `The OpenCode ${version} export is missing ${model}.`,
    );
    const home = path.join(directory, `opencode-home-${version}`);
    await mkdir(home);
    const configFile = path.join(directory, `opencode-${version}.json`);
    // The fixture model can only invoke the read tool.
    await writeFile(
      configFile,
      JSON.stringify({ ...config, permission: { "*": "deny", read: "allow" } }),
    );
    const environment = { OPENCODE_CONFIG: configFile };
    const flags = v1 ? ["--pure"] : ["--standalone"];
    const listed = await run(
      binary,
      [...flags, "models", ...(v1 ? ["cantrip"] : [])],
      environment,
      home,
    );
    assert.ok(
      listed.stdout.includes(`cantrip/${model}`),
      `OpenCode ${version} did not list the Cantrip model. ` + listed.stderr,
    );
    const result = await run(
      binary,
      [
        ...flags,
        "run",
        "--format",
        "json",
        "--model",
        `cantrip/${model}`,
        prompt,
      ],
      environment,
      home,
    );
    assert.match(
      result.stdout,
      /fixture turn complete/,
      `OpenCode ${version} failed a streamed tool round-trip.`,
    );
  }

  if (!pi) return;
  const agentDir = path.join(directory, "pi-agent");
  await mkdir(agentDir);
  const piFlags = [
    "--agent-dir",
    agentDir,
    "--no-session",
    "--no-extensions",
    "--tools",
    "read",
  ];
  const modelsFile = path.join(agentDir, "models.json");
  const configuration = JSON.parse(await exported("pi"));
  const foreign = {
    baseUrl: "http://127.0.0.1:1/v1",
    api: "openai-completions",
    apiKey: "fixture",
    models: [{ id: "prior-model", name: "Prior model" }],
  };
  await writeFile(
    modelsFile,
    JSON.stringify({
      providers: { prior: foreign, cantrip: configuration.providers.cantrip },
    }),
  );
  const listed = await run(pi, [...piFlags, "--list-models"]);
  assert.match(listed.stdout, /prior-model/);
  assert.ok(
    listed.stdout.includes(model),
    "Pi did not list the Cantrip model.",
  );
  const result = await run(pi, [
    ...piFlags,
    "--mode",
    "json",
    "--provider",
    "cantrip",
    "--model",
    model,
    "-p",
    prompt,
  ]);
  assert.match(
    result.stdout,
    /fixture turn complete/,
    "Pi failed a streamed tool round-trip.",
  );

  if (replaceCatalogModel) {
    const live = path.join(directory, "cantrip-live.ts");
    await writeFile(live, await exported("pi", "--live"));
    await writeFile(
      modelsFile,
      JSON.stringify({ providers: { prior: foreign } }),
    );
    const liveFlags = [...piFlags, "-e", live, "--list-models"];
    const before = await run(pi, liveFlags);
    assert.ok(before.stdout.includes(model), before.stderr);
    const replacement = await replaceCatalogModel();
    const after = await run(pi, liveFlags);
    assert.ok(after.stdout.includes(replacement), after.stderr);
    assert.ok(
      !after.stdout.includes(model),
      "Pi retained a removed Cantrip model on refresh.",
    );
    assert.match(after.stdout, /prior-model/);
    assert.deepEqual(JSON.parse(await readFile(modelsFile, "utf8")).providers, {
      prior: foreign,
    });
  }
}
