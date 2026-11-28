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

export function invalidatePendingWorkerInventory(): void {
  pendingInventory = null;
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
