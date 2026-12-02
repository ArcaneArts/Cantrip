import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  clearOwnedDevtopState,
  createDevtopState,
  forceKillDevelopmentPortListeners,
  forceKillLegacyDevtop,
  forceKillRecordedDevtop,
  forceKillSpawnedProcessGroup,
  resolveRepositoryCommonDirectory,
  setDevtopStateChild,
  writeDevtopState,
} from "./devtop-processes.mjs";
import {
  developmentProfileStateDirectory,
  ensureDevtopTauriConfig,
  parseDevtopProfileArguments,
} from "./devtop-tauri-config.mjs";
import { pnpmCommand } from "./pnpm-command.mjs";
import { cantripCliBinaryPath } from "./cantrip-cli/build.mjs";
import { developmentWorkerEnvironment } from "./cantrip-cua/development-launch.mjs";

const startupTimings = process.env.CANTRIP_DEV_STARTUP_TIMINGS === "1";
const startedAt = performance.now();
function reportStartup(stage, start = startedAt) {
  if (startupTimings)
    console.log(
      "CANTRIP_STARTUP " +
        JSON.stringify({
          stage,
          elapsedMs: Math.round(performance.now() - startedAt),
          durationMs: Math.round(performance.now() - start),
        }),
    );
}
reportStartup("devtop.entry");

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const repositoryCommonDirectory =
  resolveRepositoryCommonDirectory(repositoryRoot);
const developmentProfile = parseDevtopProfileArguments();
// Project the selected named profile into preparation and worker children.
// Native helper installation must not accidentally use default for --profile.
process.env.CANTRIP_DEV_PROFILE = developmentProfile;
Object.assign(
  process.env,
  developmentWorkerEnvironment({ profileName: developmentProfile }),
);
const stateDirectory = developmentProfileStateDirectory(
  repositoryRoot,
  developmentProfile,
);
const relativeStateDirectory =
  developmentProfile === "default"
    ? ".cantrip/dev"
    : `.cantrip/dev-profiles/${developmentProfile}`;
const packageStateDirectory = `../${relativeStateDirectory}`;
const tauriTargetDirectory = `../../${relativeStateDirectory}/tauri/target`;
const tauriConfigPath = `../${relativeStateDirectory}/tauri-dev.conf.json`;
// All Cantrip worktrees contend for the same development ports and local
// worker identity. Keep the owner record in shared Git metadata so a launch
// from one worktree can stop the complete process tree started by another.
const stateFile = path.join(
  repositoryCommonDirectory,
  "cantrip",
  "devtop-process.json",
);

let activeChild = null;
let shuttingDown = false;
let state;
const workerReadyFile = path.join(
  stateDirectory,
  `worker-ready-${randomUUID()}.json`,
);

const serverStateFile = path.join(
  stateDirectory,
  `server-startup-${randomUUID()}.json`,
);

function hardStopActiveChild() {
  if (activeChild?.pid) {
    forceKillSpawnedProcessGroup(activeChild.pid);
  }
}

function handleSignal(signal) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  hardStopActiveChild();
  void cleanup().finally(() => {
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => handleSignal(signal));
}

async function runStage(command, args) {
  if (shuttingDown) {
    return 1;
  }
  const child = spawn(command, args, {
    cwd: repositoryRoot,
    detached: process.platform !== "win32",
    env: process.env,
    stdio: "inherit",
    windowsHide: false,
  });
  activeChild = child;
  setDevtopStateChild(state, child.pid);
  await writeDevtopState(stateFile, state);

  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      resolve(code ?? (signal ? 1 : 0));
    });
  });
  if (activeChild === child) {
    activeChild = null;
    setDevtopStateChild(state, null);
    await writeDevtopState(stateFile, state);
  }
  return exitCode;
}

function runPnpm(args) {
  const invocation = pnpmCommand(args);
  return runStage(invocation.command, invocation.arguments);
}

await Promise.all([
  mkdir(stateDirectory, { recursive: true }),
  mkdir(path.dirname(stateFile), { recursive: true }),
]);

// The canonical named identity lives in shared Git metadata. The local config
// is only a launch projection, so branch/build/worktree replacement cannot
// rotate native storage or strand the installation key.
const developmentIdentity = await ensureDevtopTauriConfig({
  profileName: developmentProfile,
  repositoryCommonDirectory,
  repositoryRoot,
});
console.log(
  `Using Cantrip development profile ${developmentProfile} (${developmentIdentity.config.identifier}).`,
);

// A new devtop owns the fixed development ports. Remove the previous tree
// immediately instead of requesting graceful shutdown and waiting for it.
await forceKillRecordedDevtop(stateFile, repositoryCommonDirectory);
forceKillLegacyDevtop(repositoryRoot);
forceKillDevelopmentPortListeners(undefined, undefined, repositoryRoot);

state = createDevtopState(repositoryRoot, repositoryCommonDirectory);
await writeDevtopState(stateFile, state);

async function cleanup() {
  await Promise.all([
    clearOwnedDevtopState(stateFile, state),
    rm(workerReadyFile, { force: true }),
    rm(`${workerReadyFile}.tmp`, { force: true }),
    rm(serverStateFile, { force: true }),
    rm(`${serverStateFile}.tmp`, { force: true }),
  ]);
}

try {
  await Promise.all(
    ["client", "server", "worker"].map((component) =>
      mkdir(path.join(stateDirectory, "logs", component), { recursive: true }),
    ),
  );
  process.env.CANTRIP_DEVTOP_WORKER_READY_FILE = workerReadyFile;
  process.env.CANTRIP_DEVTOP_SERVER_STATE_FILE = serverStateFile;
  process.env.CANTRIP_CLI_BIN ??= cantripCliBinaryPath(repositoryRoot);
  // Tauri starts Vite while server and worker preparation proceeds. Its linked
  // workers use the executable that this launch passes through workerReadyFile.
  reportStartup("devtop.launch-services");
  process.exitCode = await runPnpm([
    "exec",
    "concurrently",
    "--kill-others",
    "--kill-signal",
    "SIGKILL",
    "--names",
    "server,worker,desktop",
    "--prefix-colors",
    "blue,magenta,green",
    `cross-env FORCE_COLOR=1 CANTRIP_DATA_DIR=${relativeStateDirectory} CANTRIP_SERVICE_LOG_DIR=${relativeStateDirectory}/logs/server pnpm server:dev`,
    `cross-env FORCE_COLOR=1 CANTRIP_WORKER_DATA_DIR=${packageStateDirectory}/worker CANTRIP_SERVICE_LOG_DIR=${packageStateDirectory}/logs/worker CANTRIP_WORKER_DEVELOPMENT_BOOTSTRAP=true pnpm worker:dev --devtop`,
    `cross-env CARGO_TARGET_DIR=${tauriTargetDirectory} CANTRIP_DEVELOPMENT_KEY_VAULT=1 VITE_CANTRIP_DISABLE_LEGACY_WEBCRYPTO=true VITE_CANTRIP_DEVTOP=true pnpm --filter @cantrip/app exec tauri dev --config ${tauriConfigPath}`,
  ]);
} finally {
  hardStopActiveChild();
  await cleanup();
}
