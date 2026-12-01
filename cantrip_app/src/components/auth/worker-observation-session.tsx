import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { getWorkerDisplayInventory } from "@/lib/api/worker-wire";
import { useAppLiveStatus } from "@/lib/app-live-react";
import { liveResourceRefreshInterval } from "@/lib/live-resource-refresh";
import type { WorkerObservationClient } from "@/lib/worker-observation-client";

const WORKER_LIST_FALLBACK_INTERVAL_MS = 30_000;

export function WorkerObservationSession({
  client,
}: {
  client: WorkerObservationClient;
}) {
  const workerResourcesLive = useAppLiveStatus() === "live";
  const workers = useQuery({
    queryFn: getWorkerDisplayInventory,
    queryKey: ["workers"],
    refetchInterval: liveResourceRefreshInterval(
      workerResourcesLive,
      WORKER_LIST_FALLBACK_INTERVAL_MS,
    ),
  });
  useEffect(() => {
    let mounted = true;
    let started = false;
    queueMicrotask(() => {
      if (!mounted) return;
      client.start();
      started = true;
    });
    return () => {
      mounted = false;
      if (started) client.stop();
    };
  }, [client]);
  useEffect(() => {
    if (!workers.data) return;
    client.updateAvailableWorkers(
      workers.data
        .filter((worker) => worker.online)
        .map((worker) => worker.workerId),
    );
  }, [client, workers.data]);
  return null;
}
