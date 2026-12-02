// Development build/watch controller. The native child owns profile preparation
// and serving. This controller builds compatibility tools on demand.
import { spawn } from "node:child_process";
import { renameSync, watch, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { buildRustServer, repositoryRoot } from "./build.mjs";

const { values } = parseArgs({
  options: {
    watch: { type: "boolean", default: false },
    binary: { type: "string" },
  },
});
const environment = {
  ...process.env,
  CANTRIP_DATA_DIR:
    process.env.CANTRIP_DATA_DIR ?? path.join(repositoryRoot, ".cantrip/dev"),
};
const startupStateFile = environment.CANTRIP_DEVTOP_SERVER_STATE_FILE;
const legacyPostgres = environment.CANTRIP_LEGACY_POSTGRES_BIN_DIR;
const legacyPostgresRequiredExit = 78;
const watchers = [];
let active,
  serving,
  stopping = false,
  restarting = false,
  building = false,
  dirty = false,
  timer;
const controller = new AbortController();

function publishStartup(phase, failure) {
  if (!startupStateFile || stopping) return;
  try {
    const temporaryPath = `${startupStateFile}.tmp`;
    writeFileSync(temporaryPath, JSON.stringify({ phase, failure }), {
      mode: 0o600,
    });
    renameSync(temporaryPath, startupStateFile);
  } catch (error) {
    console.warn(
      "Could not publish development server startup status.",
      error.code,
    );
  }
}

function launch(command, args, observeServer = false) {
  const observe = observeServer && Boolean(startupStateFile);
  const child = spawn(command, args, {
    cwd: repositoryRoot,
    env: environment,
    stdio: observe ? ["pipe", "pipe", "pipe"] : ["pipe", "inherit", "inherit"],
  });
  const completion = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  active = { child, completion };
  return active;
}

async function stop() {
  const current = active;
  if (!current) return;
  current.child.stdin?.end();
  const deadline = setTimeout(() => current.child.kill("SIGKILL"), 10_000);
  try {
    await current.completion;
  } finally {
    clearTimeout(deadline);
    if (active === current) active = undefined;
  }
}

async function waitFor(command, args) {
  const operation = launch(command, args);
  try {
    return await operation.completion;
  } finally {
    if (active === operation) active = undefined;
  }
}

async function prepare(binary) {
  const run = (tools) =>
    waitFor(binary, [
      "--shutdown-on-stdin-close",
      "--migrate-only",
      "--upgrade-profile",
      ...(tools
        ? ["--legacy-postgres-bin-dir", path.resolve(repositoryRoot, tools)]
        : []),
    ]);
  let prepared = await run(legacyPostgres);
  if (
    !stopping &&
    !legacyPostgres &&
    prepared.code === legacyPostgresRequiredExit
  ) {
    const staging = await mkdtemp(path.join(tmpdir(), "cantrip-dev-legacy-"));
    try {
      if (stopping) return;
      console.log(
        "Building compatibility tools for the legacy PGlite profile.",
      );
      const output = path.join(staging, "legacy-postgres");
      const build = await waitFor(process.execPath, [
        "scripts/database-transfer/build-legacy-postgres.mjs",
        output,
        "--shutdown-on-stdin-close",
      ]);
      if (stopping) return;
      if (build.code !== 0)
        throw new Error(
          `Legacy PostgreSQL build failed (${build.code ?? build.signal}). Supply CANTRIP_LEGACY_POSTGRES_BIN_DIR from a matching desktop package.`,
        );
      prepared = await run(path.join(output, "bin"));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  if (!stopping && prepared.code !== 0)
    throw new Error(
      `Native profile preparation failed (${prepared.code ?? prepared.signal}).`,
    );
}

async function start(binary) {
  restarting = true;
  try {
    // Profile upgrades and serving use the same database. Release the old
    // process only after Cargo has produced the replacement executable.
    serving = undefined;
    publishStartup("preparing");
    await stop();
    if (stopping) return;
    try {
      await prepare(binary);
    } catch (error) {
      publishStartup("failed", "profile");
      throw error;
    }
    if (stopping) return;
    publishStartup("starting");
    const server = launch(binary, ["--shutdown-on-stdin-close"], true);
    serving = server;
    let portInUse = false;
    if (server.child.stdout) {
      server.child.stdout.pipe(process.stdout, { end: false });
      createInterface({ input: server.child.stdout }).on("line", (line) => {
        if (
          serving === server &&
          line.startsWith('{"event":"server.listening",')
        ) {
          publishStartup("ready");
        }
      });
    }
    if (server.child.stderr) {
      server.child.stderr.pipe(process.stderr, { end: false });
      createInterface({ input: server.child.stderr }).on("line", (line) => {
        if (/^Error: Address already in use\b/i.test(line)) portInUse = true;
      });
    }
    const ended = (failure) => {
      if (serving !== server) return false;
      serving = undefined;
      if (active === server) active = undefined;
      if (stopping || restarting) return false;
      publishStartup("failed", failure);
      return true;
    };
    void server.completion
      .then(({ code, signal }) => {
        if (ended(portInUse ? "port" : "process") && !values.watch) {
          process.exitCode = code ?? (signal ? 1 : 0);
        }
      })
      .catch((error) => {
        if (ended("process")) fail(error);
      });
  } finally {
    restarting = false;
  }
}

function fail(error) {
  if (!stopping) {
    console.error(error);
    process.exitCode = 1;
  }
}

async function rebuild() {
  dirty = true;
  if (building || stopping) return;
  building = true;
  try {
    while (dirty && !stopping) {
      dirty = false;
      let binary;
      if (!serving && !values.binary) publishStartup("building");
      try {
        binary = values.binary
          ? path.resolve(values.binary)
          : await buildRustServer({ signal: controller.signal });
      } catch (error) {
        if (!serving && !dirty) publishStartup("failed", "build");
        fail(error);
        continue;
      }
      if (!dirty && !stopping) {
        try {
          await start(binary);
        } catch (error) {
          fail(error);
        }
      }
    }
  } finally {
    building = false;
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    publishStartup("failed", "process");
    stopping = true;
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    controller.abort();
    void stop().catch(fail);
  });
}

if (!stopping && values.watch) {
  for (const [relative, recursive, selected] of [
    ["cantrip_server/src", true],
    ["crates", true],
    [".", false, new Set(["Cargo.toml", "Cargo.lock"])],
    ["cantrip_server/third-party", true],
    ["cantrip_server/drizzle", true],
    ["cantrip_server", false, new Set(["Cargo.toml", "build.rs"])],
  ]) {
    watchers.push(
      watch(
        path.join(repositoryRoot, relative),
        { recursive },
        (_event, filename) => {
          if (selected && !selected.has(filename)) return;
          clearTimeout(timer);
          if (building) {
            dirty = true;
            return;
          }
          timer = setTimeout(() => void rebuild(), 150);
        },
      ),
    );
  }
}
if (!stopping) await rebuild();
