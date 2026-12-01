import {
  workerListSchema,
  workerEncryptionRefreshResultSchema,
  workerEncryptionRefreshRequestSchema,
} from "@cantrip/protocol";
import { request, post } from "@/lib/api-client";
import type {
  WorkerEncryptionRefreshRequest,
  WorkerSummary,
} from "@cantrip/protocol";
import {
  clientSessionIdentityMatches,
  getClientSessionIdentitySnapshot,
  type ClientSessionIdentitySnapshot,
} from "@/lib/client-session";

let pendingInventory: {
  identity: ClientSessionIdentitySnapshot;
  result: Promise<WorkerSummary[]>;
} | null = null;
let recentInventory: {
  identity: ClientSessionIdentitySnapshot;
  workers: WorkerSummary[];
  expiresAt: number;
} | null = null;

export function invalidatePendingWorkerInventory(): void {
  pendingInventory = null;
  recentInventory = null;
}

export async function getWorkerDisplayInventory(): Promise<WorkerSummary[]> {
  if (
    recentInventory &&
    recentInventory.expiresAt > Date.now() &&
    clientSessionIdentityMatches(recentInventory.identity)
  )
    return recentInventory.workers;
  return getWorkers();
}

export async function getWorkers(): Promise<WorkerSummary[]> {
  const identity = getClientSessionIdentitySnapshot();
  if (!identity) return workerListSchema.parse(await request("/api/workers"));
  if (
    pendingInventory &&
    clientSessionIdentityMatches(pendingInventory.identity)
  )
    return pendingInventory.result;

  const result = request("/api/workers", undefined, {
    expectedIdentity: identity,
  })
    .then((data) => workerListSchema.parse(data))
    .then((workers) => {
      if (
        pendingInventory?.result === result &&
        clientSessionIdentityMatches(identity)
      )
        recentInventory = { identity, workers, expiresAt: Date.now() + 1_500 };
      return workers;
    })
    .finally(() => {
      if (pendingInventory?.result === result) pendingInventory = null;
    });
  pendingInventory = { identity, result };
  return result;
}

export async function refreshWorkerEncryption(
  workerId: string,
  input: WorkerEncryptionRefreshRequest,
) {
  const result = workerEncryptionRefreshResultSchema.parse(
    await post(
      `/api/workers/${encodeURIComponent(workerId)}/encryption/refresh`,
      workerEncryptionRefreshRequestSchema.parse(input),
    ),
  );
  invalidatePendingWorkerInventory();
  return result;
}
