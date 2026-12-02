import { getServerBootstrap } from "@/lib/api/account";
import { CantripApiError } from "@/lib/api-client";

const unconfirmedStartupMs = 120_000;
const maximumBackoffMs = 5_000;
const buildRetryMs = 15_000;

const loadingLabels = {
  building: "Building the local server…",
  preparing: "Preparing the local server profile…",
  starting: "Starting the local server…",
  ready: "Connecting to the local server…",
};

const failureMessages = {
  build:
    "The local server build failed. Check the server output from pnpm devtop.",
  profile:
    "The local server could not prepare its database profile. Check the server output from pnpm devtop.",
  port: "The local server could not listen because its port is already in use. Free the port and restart pnpm devtop.",
  process:
    "The local server process exited. Check the server output and restart pnpm devtop.",
};

type LaunchState =
  | { phase: keyof typeof loadingLabels }
  | { phase: "failed"; failure: keyof typeof failureMessages };

export type LocalStartupStatus =
  { kind: "loading"; label: string } | { kind: "failed"; message: string };

function parseLaunchState(data: string): LaunchState | null {
  try {
    const state = JSON.parse(data);
    if (typeof state?.phase !== "string") return null;
    if (Object.hasOwn(loadingLabels, state.phase)) return state;
    if (
      state.phase === "failed" &&
      typeof state.failure === "string" &&
      Object.hasOwn(failureMessages, state.failure)
    )
      return state;
  } catch {
    // An unavailable launcher status stream never prevents an HTTP attempt.
  }
  return null;
}

function isTransient(error: unknown): boolean {
  if (error instanceof CantripApiError) {
    return [502, 503, 504].includes(error.status);
  }
  if (error instanceof TypeError) {
    return !/certificate|ssl|tls/i.test(error.message);
  }
  return error instanceof DOMException && error.name === "TimeoutError";
}

/** devtop starts the local server build and the desktop in parallel. */
export async function loadStartingLocalServer(
  signal: AbortSignal,
  onStatus?: (status: LocalStartupStatus) => void,
) {
  let connectingSince = performance.now();
  let backoff = 250;
  let events: EventSource | undefined;
  let launchState: LaunchState | null = null;
  let lastStatusText: string | undefined;
  let wait: AbortController | undefined;

  function reportStatus() {
    const state = launchState;
    const failed = state?.phase === "failed";
    const unconfirmed = !state || state.phase === "ready";
    const overdue =
      unconfirmed &&
      performance.now() - connectingSince >= unconfirmedStartupMs;
    const label = failed
      ? failureMessages[state.failure]
      : overdue
        ? "The local server has not responded. Cantrip will keep trying to connect."
        : loadingLabels[state?.phase ?? "ready"];
    if (lastStatusText === label || signal.aborted) return;
    lastStatusText = label;
    onStatus?.(
      failed || overdue
        ? { kind: "failed", message: label }
        : { kind: "loading", label },
    );
  }

  function onLaunchState(event: MessageEvent<string>) {
    const next = parseLaunchState(event.data);
    if (!next) return;
    const wasBuilding = launchState?.phase === "building";
    if (next.phase === "ready" && launchState?.phase !== "ready") {
      connectingSince = performance.now();
    }
    launchState = next;
    reportStatus();
    if (next.phase === "ready" || (wasBuilding && next.phase !== "building"))
      wait?.abort();
  }

  try {
    for (;;) {
      signal.throwIfAborted();
      try {
        const bootstrap = await getServerBootstrap({
          signal,
          logFailure: false,
        });
        signal.throwIfAborted();
        return bootstrap;
      } catch (error) {
        signal.throwIfAborted();
        if (!isTransient(error)) throw error;
      }
      if (!events && typeof EventSource !== "undefined") {
        events = new EventSource("/__cantrip_devtop/server-startup");
        events.addEventListener("message", onLaunchState);
        events.addEventListener("error", () => {
          const wasBuilding = launchState?.phase === "building";
          launchState = null;
          reportStatus();
          if (wasBuilding) wait?.abort();
        });
      }
      reportStatus();
      signal.throwIfAborted();
      wait = new AbortController();
      const retrySignal = AbortSignal.any([signal, wait.signal]);
      await new Promise<void>((resolve) => {
        // Even a confirmed build keeps a periodic HTTP fallback.
        const retryMs =
          launchState?.phase === "building" ? buildRetryMs : backoff;
        const timer = setTimeout(finish, retryMs);
        function finish() {
          clearTimeout(timer);
          retrySignal.removeEventListener("abort", finish);
          resolve();
        }
        retrySignal.addEventListener("abort", finish, { once: true });
      });
      wait = undefined;
      backoff = Math.min(backoff * 2, maximumBackoffMs);
    }
  } finally {
    events?.close();
  }
}
