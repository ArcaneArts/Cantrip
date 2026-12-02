import { readFileSync, watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

export async function waitForDevelopmentServer(
  signal,
  { environment = process.env } = {},
) {
  const serverUrl =
    environment.CANTRIP_SERVER_URL ??
    `http://${environment.CANTRIP_SERVER_HOST ?? "127.0.0.1"}:${environment.CANTRIP_SERVER_PORT ?? "4310"}`;
  const health = new URL("/api/health", serverUrl);
  const requestedTimeoutMs = Number(
    environment.CANTRIP_DEV_STARTUP_TIMEOUT_MS ?? 0,
  );
  const timeoutMs =
    Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0
      ? requestedTimeoutMs
      : Infinity;
  const deadline = Date.now() + timeoutMs;
  const stateFile = environment.CANTRIP_DEVTOP_SERVER_STATE_FILE;
  let backoff = stateFile ? 250 : 100;
  let revision = 0;
  let watchingReady = false;
  let wake;
  let watcher;

  if (stateFile) {
    const filename = path.basename(stateFile);
    try {
      watcher = watch(path.dirname(stateFile), (_event, changed) => {
        if (changed && changed !== filename) return;
        let ready = false;
        try {
          ready = JSON.parse(readFileSync(stateFile, "utf8")).phase === "ready";
        } catch {
          // A missing startup event leaves the HTTP fallback active.
        }
        if (ready && !watchingReady) {
          revision++;
          wake?.abort();
        }
        watchingReady = ready;
      });
      watcher.on("error", () => watcher.close());
    } catch {
      // Keep probing if the launcher state directory is unavailable.
    }
  }

  try {
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const before = revision;
      try {
        const requestTimeout = AbortSignal.timeout(1_000);
        const response = await fetch(health, {
          signal: signal
            ? AbortSignal.any([signal, requestTimeout])
            : requestTimeout,
        });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // The launcher owns startup diagnostics.
      }
      signal?.throwIfAborted();
      if (revision !== before) continue;

      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      wake = new AbortController();
      try {
        await wait(Math.min(backoff, remaining), undefined, {
          signal: signal ? AbortSignal.any([signal, wake.signal]) : wake.signal,
        });
      } catch (error) {
        signal?.throwIfAborted();
        if (!wake.signal.aborted) throw error;
      } finally {
        wake = undefined;
      }
      if (stateFile) backoff = Math.min(backoff * 2, 5_000);
    }
  } finally {
    watcher?.close();
  }

  throw new Error(
    `[cantrip_dev] Server did not become healthy at ${serverUrl} within ${Math.max(1, Math.ceil(timeoutMs / 1_000))} seconds.`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await waitForDevelopmentServer();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
