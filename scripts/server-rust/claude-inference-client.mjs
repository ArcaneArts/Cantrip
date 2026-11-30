// Test the real Claude Code executable with a clean home and the Cantrip settings export.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function verifyClaudeCode({
  cli,
  claude,
  base,
  directory,
  model,
  upstreamClosed,
}) {
  await mkdir(directory);
  await writeFile(
    path.join(directory, "fixture.txt"),
    "Cantrip fixture read result\n",
  );
  const exported = await execute(
    cli,
    ["inference", "claude-code", "--base-url", base],
    { timeout: 20_000 },
  );
  const configuration = JSON.parse(exported.stdout);
  assert.ok(
    configuration.modelPicker.options.some((option) => option.model === model),
  );
  const settings = path.join(directory, "cantrip-settings.json");
  await writeFile(settings, exported.stdout);
  const env = {
    HOME: directory,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    TERM: "dumb",
    CLAUDE_CONFIG_DIR: path.join(directory, "claude"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
  };
  const args = [
    "--print",
    "--verbose",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    "--tools",
    "Read",
    "--allowedTools",
    "Read",
    "--strict-mcp-config",
    "--settings",
    settings,
    "--model",
    model,
    "--",
  ];
  const run = execute(
    claude,
    [...args, "Use Read to read fixture.txt and report its text."],
    {
      cwd: directory,
      env,
      timeout: 50_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  run.child.stdin?.end();
  const result = await run;
  const events = result.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.ok(
    events.some(
      (event) =>
        event.type === "system" &&
        event.subtype === "init" &&
        event.model === model,
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.type === "result" &&
        !event.is_error &&
        event.result.includes("fixture turn complete"),
    ),
  );

  const child = spawn(claude, [...args, "fixture-cancel"], {
    cwd: directory,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  let output = "";
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors = (errors + chunk).slice(-2000);
  });
  let resolveStreaming;
  const streaming = new Promise((resolve) => {
    resolveStreaming = resolve;
  });
  child.stdout.on("data", (chunk) => {
    output = (output + chunk).slice(-16000);
    if (output.includes("fixture waiting")) resolveStreaming();
  });
  try {
    const deadline = () =>
      delay(25_000, null, { ref: false }).then(() => {
        throw new Error("Claude Code cancellation timeout. " + errors);
      });
    await Promise.race([
      streaming,
      closed.then(() => {
        throw new Error("Claude Code stopped before streaming. " + errors);
      }),
      deadline(),
    ]);
    child.kill("SIGINT");
    await Promise.race([upstreamClosed, deadline()]);
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await closed;
  }
}
