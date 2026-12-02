import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { chromium } from "playwright-core";
import {
  forceKillRecordedDevtop,
  processStartMarker,
  resolveRepositoryCommonDirectory,
} from "../devtop-processes.mjs";
import { developmentProfileStateDirectory } from "../devtop-tauri-config.mjs";
import { pnpmCommand } from "../pnpm-command.mjs";

const { values } = parseArgs({
  options: {
    "server-target": { type: "string" },
    "desktop-target": { type: "string" },
    codex: { type: "string" },
    cli: { type: "string" },
    output: { type: "string" },
    "hold-ms": { type: "string", default: "125000" },
    "timeout-ms": { type: "string", default: "300000" },
    "reuse-profile": { type: "string" },
  },
});
assert.equal(process.platform, "darwin");
for (const key of ["server-target", "desktop-target", "codex", "cli", "output"])
  assert.ok(values[key], "Pass --" + key);
const holdMs = Number(values["hold-ms"]);
assert.ok(Number.isSafeInteger(holdMs) && holdMs >= 0);
const stageTimeoutMs = Number(values["timeout-ms"]);
assert.ok(Number.isSafeInteger(stageTimeoutMs) && stageTimeoutMs > 0);

const root = path.resolve(import.meta.dirname, "../..");
const reportPath = path.resolve(values.output);
await mkdir(path.dirname(reportPath), { recursive: true });
const prior = values["reuse-profile"]
  ? JSON.parse(await readFile(values["reuse-profile"], "utf8"))
  : null;
const profile =
  prior?.profile ?? "qa-" + randomUUID().replaceAll("-", "").slice(0, 16);
assert.match(profile, /^qa-[a-f0-9]{16}$/);
const stateDirectory = developmentProfileStateDirectory(root, profile);
const statePath = path.join(stateDirectory, "devtop-process.json");
const repositoryKey = resolveRepositoryCommonDirectory(root);
const shim = await mkdtemp(path.join(tmpdir(), "cantrip-qa-cargo-"));
const exec = promisify(execFile);
const { stdout: cargo } = await exec("which", ["cargo"]);
await writeFile(
  path.join(shim, "cargo"),
  `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
async function run() {
  const args = process.argv.slice(2);
  const serverBuild = args[0] === "build" && args.includes("cantrip_server/Cargo.toml");
  if (serverBuild) {
    console.error("QA_DEVTOP cargo-hold-start");
    await delay(${holdMs});
    console.error("QA_DEVTOP cargo-build-start");
  }
  const child = spawn(${JSON.stringify(cargo.trim())}, args, { stdio: "inherit" });
  child.once("error", (error) => { console.error(error); process.exitCode = 1; });
  child.once("exit", (code) => {
    if (serverBuild && code === 0) console.error("QA_DEVTOP cargo-build-completed");
    process.exitCode = code ?? 1;
  });
}
void run();
`,
  { mode: 0o700 },
);

async function allocatePorts() {
  const sockets = [createServer(), createServer()];
  await Promise.all(
    sockets.map(
      (socket) =>
        new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve)),
    ),
  );
  const ports = sockets.map((socket) => socket.address().port);
  await Promise.all(
    sockets.map((socket) => new Promise((resolve) => socket.close(resolve))),
  );
  return ports;
}

const [serverPort, appPort] = prior
  ? [prior.serverPort, prior.appPort]
  : await allocatePorts();
const appOrigin = "http://127.0.0.1:" + appPort;
const report = { profile, holdMs, serverPort, appPort, stages: {} };
const started = performance.now();
const mark = (name) => {
  report.stages[name] ??= Math.round(performance.now() - started);
};
const invocation = pnpmCommand(["devtop", "--profile", profile]);
const log = createWriteStream(reportPath + ".log");
const child = spawn(invocation.command, invocation.arguments, {
  cwd: root,
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    PATH: shim + path.delimiter + process.env.PATH,
    CANTRIP_DEVTOP_QA_PORTS: `${serverPort},${appPort}`,
    CANTRIP_DEVTOP_QA_TAURI_TARGET: path.resolve(values["desktop-target"]),
    CANTRIP_DEV_STARTUP_TIMINGS: "1",
    CANTRIP_LOCAL_ONLY: "true",
    VITE_CANTRIP_LOCAL_ONLY: "true",
    CANTRIP_CODEX_BIN: path.resolve(values.codex),
    CANTRIP_CLI_BIN: path.resolve(values.cli),
    CARGO_TARGET_DIR: path.resolve(values["server-target"]),
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "2",
    CARGO_INCREMENTAL: "0",
    CARGO_PROFILE_DEV_DEBUG: "0",
  },
});
let browser;
let nativePid;
let exited;
const ended = new Promise((resolve) =>
  child.once("exit", (code, signal) => {
    exited = { code, signal };
    resolve();
  }),
);
for (const stream of [child.stdout, child.stderr]) {
  stream.pipe(log, { end: false });
  createInterface({ input: stream }).on("line", (line) => {
    if (line.includes("QA_DEVTOP cargo-hold-start")) mark("cargoHoldStarted");
    if (line.includes("QA_DEVTOP cargo-build-start")) mark("cargoBuildStarted");
    if (line.includes("QA_DEVTOP cargo-build-completed"))
      mark("cargoBuildComplete");
    if (line.includes("server.startup.started")) mark("serverRuntimeStarted");
    if (line.includes('"event":"server.listening"')) mark("serverListening");
    if (line.includes('"event":"native.workspace.process"')) {
      nativePid = Number(line.match(/"pid":(\d+)/)?.[1]);
      mark("nativeProcess");
    }
    if (line.includes("desktop.runtime.ready")) mark("nativeRuntimeReady");
    if (
      line.includes("session.load.completed") &&
      line.includes("[client:main:")
    ) {
      mark("nativeSessionLoaded");
    }
    if (line.includes("devtop.worker-artifact")) mark("workerArtifactReady");
    if (line.includes("worker.connection.connected")) mark("workerConnected");
  });
}

async function until(predicate, label) {
  const deadline = Date.now() + stageTimeoutMs;
  for (;;) {
    assert.ok(
      !exited,
      `devtop exited while waiting for ${label}: ${JSON.stringify(exited)}`,
    );
    if (await predicate()) return;
    assert.ok(Date.now() < deadline, "Timed out waiting for " + label);
    await delay(250);
  }
}

try {
  await until(async () => {
    try {
      return (await fetch(appOrigin, { signal: AbortSignal.timeout(1500) })).ok;
    } catch {
      return false;
    }
  }, "Vite");
  mark("viteResponded");
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.__qaDevtopUnavailableShown = false;
    const observer = new MutationObserver(() => {
      if (
        [...document.querySelectorAll("h1")].some(
          (heading) => heading.textContent.trim() === "Server unavailable",
        )
      ) {
        window.__qaDevtopUnavailableShown = true;
        observer.disconnect();
      }
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  report.bootstrapResponses = { success: 0, failed: 0 };
  page.on("response", (response) => {
    if (new URL(response.url()).pathname !== "/api/bootstrap") return;
    if (response.ok()) {
      report.bootstrapResponses.success++;
      mark("chromiumBootstrapReady");
    } else {
      report.bootstrapResponses.failed++;
      mark("chromiumFirstFailedBootstrap");
    }
  });
  await page.goto(appOrigin, { waitUntil: "commit" });
  const building = page.getByRole("status", {
    name: "Building the local server…",
  });
  if (holdMs >= 120_000) {
    await building.waitFor({ timeout: 30_000 });
    mark("chromiumBuildingVisible");
  }
  await until(
    () => nativePid && report.stages.nativeRuntimeReady,
    "hidden desktop",
  );
  const foreground = await exec("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;',
  ]);
  const foregroundPid = Number(foreground.stdout.trim());
  assert.ok(foregroundPid > 0);
  assert.notEqual(foregroundPid, nativePid);
  report.nativeStayedInBackground = true;
  if (holdMs >= 120_000) {
    assert.ok(
      report.stages.nativeProcess < (report.stages.serverListening ?? Infinity),
      "The desktop must open during the controlled server build",
    );
  }
  await until(
    () => report.stages.cargoBuildStarted,
    "controlled Cargo release",
  );
  if (holdMs >= 120_000 && !report.stages.serverListening) {
    assert.ok(await building.isVisible());
    assert.equal(
      await page.getByText("Server unavailable", { exact: true }).count(),
      0,
    );
  }
  await until(() => report.stages.chromiumBootstrapReady, "Chromium bootstrap");
  report.chromiumUnavailableShown = await page.evaluate(
    () => window.__qaDevtopUnavailableShown,
  );
  assert.equal(report.chromiumUnavailableShown, false);
  await until(() => report.stages.nativeSessionLoaded, "native session");
  await until(() => report.stages.workerConnected, "worker connection");
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  await browser?.close();
  const owner = await readFile(statePath, "utf8").then(JSON.parse, () => null);
  if (
    owner?.repositoryKey === repositoryKey &&
    Number.isSafeInteger(owner.wrapper?.pid) &&
    owner.wrapper.start === processStartMarker(owner.wrapper.pid)
  ) {
    try {
      process.kill(owner.wrapper.pid, "SIGINT");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  const waiting = new AbortController();
  try {
    await Promise.race([
      ended,
      delay(15_000, undefined, { signal: waiting.signal }),
    ]);
  } finally {
    waiting.abort();
  }
  await forceKillRecordedDevtop(statePath, repositoryKey);
  if (!exited) child.kill("SIGTERM");
  log.end();
  await rm(shim, { recursive: true, force: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
}
