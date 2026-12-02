import { spawn } from "node:child_process";
import { rename, writeFile } from "node:fs/promises";
import { repositoryRoot } from "../build-rust-executable.mjs";
import { pnpmCommand } from "../pnpm-command.mjs";
import { waitForDevelopmentServer } from "../wait-for-server.mjs";

export function prepareDevelopmentWorker({ signal, environment, reuseCli }) {
  const readyFile = environment.CANTRIP_DEVTOP_WORKER_READY_FILE;
  const startedAt = performance.now();

  function runTool(script, independentTarget) {
    const invocation = pnpmCommand(["run", script], { environment });
    const env = { ...environment };
    // The service and Tauri targets have their own Cargo locks. Optional tools
    // keep their usual targets even when a service target is overridden.
    if (independentTarget) delete env.CARGO_TARGET_DIR;
    return new Promise((resolve, reject) => {
      const child = spawn(invocation.command, invocation.arguments, {
        cwd: repositoryRoot,
        env,
        signal,
        stdio: "inherit",
      });
      child.once("error", reject);
      child.once("close", (code, exitSignal) => {
        if (code === 0) resolve();
        else reject(new Error(`${script} failed (${code ?? exitSignal}).`));
      });
    });
  }

  const codex = environment.CANTRIP_CODEX_BIN
    ? Promise.resolve()
    : runTool("codex:build", true);
  // Codex can fail before the server build completes. Keep the original error
  // for publish(), and show it immediately in the development terminal.
  void codex.catch(reportFailure);
  if (!environment.CANTRIP_DEVTOP_QA_PORTS) {
    void runTool("cua:install:dev", true).catch(reportFailure);
  }
  const server = waitForDevelopmentServer(signal, { environment });
  void server.catch(() => {});
  let cli =
    !reuseCli && !environment.CARGO_TARGET_DIR
      ? runTool("cli:build").catch(reportFailure)
      : undefined;

  function reportFailure(error) {
    if (!signal.aborted) console.error(error);
  }

  return {
    server,
    async publish(binary) {
      if (!reuseCli) cli ??= runTool("cli:build").catch(reportFailure);
      await Promise.all([cli, codex]);
      if (signal.aborted || !readyFile) return;
      const temporary = `${readyFile}.tmp`;
      await writeFile(
        temporary,
        JSON.stringify(environment.CANTRIP_DEV_WORKER_BIN ?? binary),
      );
      await rename(temporary, readyFile);
      if (environment.CANTRIP_DEV_STARTUP_TIMINGS === "1") {
        console.log(
          "CANTRIP_STARTUP " +
            JSON.stringify({
              stage: "devtop.worker-artifact",
              durationMs: Math.round(performance.now() - startedAt),
            }),
        );
      }
    },
  };
}
