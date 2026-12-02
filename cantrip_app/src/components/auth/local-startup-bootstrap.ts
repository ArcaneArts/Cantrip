import { getServerBootstrap } from "@/lib/api/account";
import { CantripApiError } from "@/lib/api-client";

const startupTimeoutMs = 120_000;

function isTransient(error: unknown): boolean {
  if (error instanceof CantripApiError) {
    return [502, 503, 504].includes(error.status);
  }
  if (error instanceof TypeError) {
    return !/certificate|ssl|tls/i.test(error.message);
  }
  return error instanceof DOMException && error.name === "TimeoutError";
}

function waitToRetry(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, milliseconds);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

/** devtop starts the local server build and the desktop in parallel. */
export async function loadStartingLocalServer(signal: AbortSignal) {
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(), startupTimeoutMs);
  const attemptSignal = AbortSignal.any([signal, deadline.signal]);
  let backoff = 250;
  try {
    for (;;) {
      attemptSignal.throwIfAborted();
      try {
        return await getServerBootstrap({ signal: attemptSignal });
      } catch (error) {
        attemptSignal.throwIfAborted();
        if (!isTransient(error)) throw error;
      }
      await waitToRetry(backoff, attemptSignal);
      backoff = Math.min(backoff * 2, 2_000);
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.signal.aborted) {
      throw new Error("The local server did not respond within 2 minutes.", {
        cause: error,
      });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
