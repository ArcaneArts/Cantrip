import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

export async function waitForDevelopmentServer(signal) {
  const serverUrl =
    process.env.CANTRIP_SERVER_URL ??
    `http://${process.env.CANTRIP_SERVER_HOST ?? "127.0.0.1"}:${process.env.CANTRIP_SERVER_PORT ?? "4310"}`;
  const requestedTimeoutMs = Number(
    process.env.CANTRIP_DEV_STARTUP_TIMEOUT_MS ?? 0,
  );
  const timeoutMs =
    Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0
      ? requestedTimeoutMs
      : Infinity;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const requestTimeout = AbortSignal.timeout(1_000);
      const response = await fetch(new URL("/api/health", serverUrl), {
        signal: signal
          ? AbortSignal.any([signal, requestTimeout])
          : requestTimeout,
      });
      if (response.ok) {
        return;
      }
    } catch {
      // The server process owns the actionable startup error. Keep this gate quiet.
    }

    await wait(100, undefined, { signal });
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
