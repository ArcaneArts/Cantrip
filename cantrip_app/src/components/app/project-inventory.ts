import type {
  ProjectFolderSetupJobSummary,
  ProjectReplicaJobSummary,
} from "@cantrip/protocol";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ShellAppMode } from "@/lib/app-mode";
import {
  cleanupArchivedChats,
  getArchivedStandaloneChats,
  getProjectFolderSetupJob,
  getProjectReplicaJobs,
  getServerBootstrap,
  getSettings,
  getStandaloneChats,
} from "@/lib/api";
import { clientLogger, operationalErrorMetadata } from "@/lib/client-log-relay";
import {
  latestProjectProvisionJob,
  projectListRefreshInterval,
  projectSetupJobRefreshInterval,
} from "@/lib/project-setup-progress";
import {
  getProjectCatalog,
  getProjectCatalogEntry,
  getProjectDetails,
} from "@/lib/project-encryption";
import { getProjectWorkspaces } from "@/lib/workspace-encryption";
import { useAlertWorkerEncryption } from "@/lib/alert-worker-encryption";
import { activeConversationCatalogOptions } from "@/lib/active-conversation-catalog";
import { getMessagePage, getProjectChat } from "@/lib/api/chats";
import {
  chatMessagePagesQueryKey,
  scheduleWhenIdle,
} from "@/lib/chat-message-history";
import { readStartupProjectChat } from "@/lib/startup-destination";
import { getWorkerDisplayInventory } from "@/lib/api/worker-wire";
import {
  clearProjectResumeSnapshot,
  readProjectResumeSnapshot,
} from "@/lib/project-resume-snapshot";
import { getClientSessionIdentitySnapshot } from "@/lib/client-session";
import { CantripApiError } from "@/lib/api-client";
import { clientEncryption } from "@/lib/client-encryption";

export function useApplicationInventory({
  isPopout,
  projectResourcesLive,
}: {
  isPopout: boolean;
  projectResourcesLive: boolean;
}) {
  const queryClient = useQueryClient();
  const archiveCleanupRequestedRef = useRef(false);
  const appResourcesLoggedRef = useRef(false);
  const bootstrap = useQuery({
    queryFn: getServerBootstrap,
    queryKey: ["server-bootstrap"],
    // Authentication just verified this bootstrap. Live invalidations still
    // refresh capabilities when the server changes.
    staleTime: 10_000,
  });
  useEffect(() => {
    if (
      isPopout ||
      !bootstrap.isSuccess ||
      archiveCleanupRequestedRef.current
    ) {
      return;
    }
    return scheduleWhenIdle(() => {
      archiveCleanupRequestedRef.current = true;
      const startedAt = performance.now();
      void cleanupArchivedChats()
        .then(({ deleted }) => {
          clientLogger.info("Archived chat cleanup completed", {
            counts: { deleted },
            durationMs: Math.round(performance.now() - startedAt),
            event: "archive.cleanup.completed",
            operation: "cleanup",
            status: "completed",
            subsystem: "archive",
          });
          if (deleted > 0) {
            void queryClient.invalidateQueries({
              queryKey: ["archived-chats"],
            });
          }
        })
        .catch((error) => {
          clientLogger.warn("Archived chat cleanup failed", {
            durationMs: Math.round(performance.now() - startedAt),
            ...operationalErrorMetadata(error),
            event: "archive.cleanup.failed",
            operation: "cleanup",
            reasonCode: "request-failed",
            status: "failed",
            subsystem: "archive",
          });
        });
    });
  }, [bootstrap.isSuccess, isPopout, queryClient]);
  const workers = useQuery({
    queryFn: getWorkerDisplayInventory,
    queryKey: ["workers"],
    refetchInterval: projectResourcesLive ? false : 10_000,
  });
  useAlertWorkerEncryption(workers.data);
  const settings = useQuery({ queryFn: getSettings, queryKey: ["settings"] });
  return {
    appResourcesLoggedRef,
    bootstrap,
    settings,
    workers,
  } as const;
}

export type ApplicationInventory = ReturnType<typeof useApplicationInventory>;

export function useProjectInventory({
  appMode,
  archiveVisible,
  backgroundReady,
  detailNeeded,
  foundation,
  isPopout,
  projectResourcesLive,
  selectedProjectId,
  selectedStandaloneChatId,
  startupProjectId,
}: {
  appMode: ShellAppMode | null;
  archiveVisible: boolean;
  backgroundReady: boolean;
  detailNeeded: boolean;
  foundation: ApplicationInventory;
  isPopout: boolean;
  projectResourcesLive: boolean;
  selectedProjectId: string | null;
  selectedStandaloneChatId: string | null;
  startupProjectId: string | null;
}) {
  const { appResourcesLoggedRef, bootstrap, settings, workers } = foundation;
  const queryClient = useQueryClient();
  const encryption = useSyncExternalStore(
    clientEncryption.subscribe,
    clientEncryption.getSnapshot,
    clientEncryption.getSnapshot,
  );
  const resume = useQuery({
    enabled: Boolean(startupProjectId && encryption.status === "ready"),
    queryKey: [
      "project-resume-snapshot",
      startupProjectId,
      encryption.masterKeyRevision,
      getClientSessionIdentitySnapshot()?.incarnationId,
    ],
    queryFn: ({ signal }) =>
      readProjectResumeSnapshot(startupProjectId!, signal),
    staleTime: Infinity,
  });
  const startupProject = useQuery({
    enabled: Boolean(startupProjectId),
    queryKey: ["projects", "entry", startupProjectId],
    queryFn: () =>
      startupProjectId ? getProjectCatalogEntry(startupProjectId) : null,
    retry: false,
  });
  const startupEntryId = startupProject.data?.id;
  const startupChatId = startupEntryId
    ? readStartupProjectChat(startupEntryId)
    : null;
  const startupChat = useQuery({
    enabled: Boolean(startupEntryId && startupChatId),
    queryKey: ["chats", startupEntryId, "detail", startupChatId],
    queryFn: () => getProjectChat(startupEntryId!, startupChatId!),
    retry: false,
  });
  const verifiedResume =
    encryption.status === "ready" && resume.data?.project.id === startupEntryId
      ? resume.data
      : null;
  useLayoutEffect(() => {
    if (!startupEntryId || !verifiedResume) return;
    const { queryKey } = activeConversationCatalogOptions(startupEntryId);
    if (queryClient.getQueryData(queryKey) === undefined) {
      queryClient.setQueryData(
        queryKey,
        { pages: [verifiedResume.catalog], pageParams: [undefined] },
        { updatedAt: 0 },
      );
      performance.mark("cantrip.resume.chat-list");
      return () => {
        if (queryClient.getQueryState(queryKey)?.dataUpdatedAt === 0)
          void queryClient.resetQueries({ queryKey, exact: true });
      };
    }
  }, [queryClient, startupEntryId, verifiedResume]);
  useEffect(() => {
    if (startupEntryId)
      void queryClient.prefetchInfiniteQuery(
        activeConversationCatalogOptions(startupEntryId),
      );
  }, [queryClient, startupEntryId]);

  const verifiedChatId = startupChat.data?.id;
  useLayoutEffect(() => {
    if (!verifiedChatId || verifiedResume?.chat.id !== verifiedChatId) return;
    const key = chatMessagePagesQueryKey(verifiedChatId);
    if (queryClient.getQueryData(key) === undefined) {
      queryClient.setQueryData(key, verifiedResume.chat.head, { updatedAt: 0 });
      performance.mark("cantrip.resume.transcript");
      return () => {
        if (queryClient.getQueryState(key)?.dataUpdatedAt === 0)
          void queryClient.resetQueries({ queryKey: key, exact: true });
      };
    }
  }, [queryClient, verifiedChatId, verifiedResume]);
  useEffect(() => {
    if (verifiedChatId)
      void queryClient.prefetchQuery({
        queryKey: chatMessagePagesQueryKey(verifiedChatId),
        queryFn: ({ signal }) => getMessagePage(verifiedChatId, { signal }),
        staleTime: 3_000,
      });
  }, [queryClient, verifiedChatId]);

  useEffect(() => {
    if (!startupProjectId) return;
    const projectDenied =
      startupProject.data === null ||
      (startupProject.error instanceof CantripApiError &&
        [403, 404].includes(startupProject.error.status));
    const chatDenied =
      startupChat.data === null ||
      (startupChat.error instanceof CantripApiError &&
        [403, 404].includes(startupChat.error.status));
    if (projectDenied || chatDenied) {
      const identity = getClientSessionIdentitySnapshot();
      if (identity) clearProjectResumeSnapshot(identity);
    }
  }, [
    startupChat.data,
    startupChat.error,
    startupProject.data,
    startupProject.error,
    startupProjectId,
  ]);
  const projects = useQuery({
    queryFn: getProjectCatalog,
    queryKey: ["projects"],
    refetchInterval: (query) =>
      projectListRefreshInterval(projectResourcesLive, query.state.data),
  });
  const standaloneChats = useQuery({
    enabled:
      !isPopout &&
      (appMode === "chat" ||
        (appMode === null &&
          Boolean(settings.data?.preferences.lastStandaloneChatId))),
    queryFn: getStandaloneChats,
    queryKey: ["standalone-chats"],
    refetchInterval: projectResourcesLive ? false : 10_000,
  });
  const archivedStandaloneChats = useQuery({
    enabled:
      !isPopout && appMode === "chat" && (archiveVisible || backgroundReady),
    queryFn: getArchivedStandaloneChats,
    queryKey: ["archived-standalone-chats"],
    refetchInterval: projectResourcesLive ? false : 30_000,
  });
  useEffect(() => {
    if (
      appResourcesLoggedRef.current ||
      !bootstrap.isSuccess ||
      !workers.isSuccess ||
      !settings.isSuccess ||
      !projects.isSuccess
    ) {
      return;
    }
    appResourcesLoggedRef.current = true;
    clientLogger.info("Cantrip application resources loaded", {
      counts: {
        projects: projects.data.length,
        workers: workers.data.length,
      },
      event: "client.resources.loaded",
      operation: "load-resources",
      status: "ready",
      subsystem: "bootstrap",
    });
  }, [
    appResourcesLoggedRef,
    bootstrap.isSuccess,
    projects.data,
    projects.isSuccess,
    settings.isSuccess,
    workers.data,
    workers.isSuccess,
  ]);
  const repositorySetupProjects = (projects.data ?? []).filter(
    (project) =>
      project.originKind === "github" &&
      (project.setupStatus === "cloning" || project.setupStatus === "failed"),
  );
  const projectSetupJobQueries = useQueries({
    queries: repositorySetupProjects.map((project) => ({
      queryFn: () => getProjectReplicaJobs(project.id),
      queryKey: ["project-replica-jobs", project.id],
      refetchInterval: projectSetupJobRefreshInterval(project.setupStatus),
    })),
  });
  const projectSetupJobs = new Map<string, ProjectReplicaJobSummary>();
  repositorySetupProjects.forEach((project, index) => {
    const job = latestProjectProvisionJob(projectSetupJobQueries[index]?.data);
    if (job) projectSetupJobs.set(project.id, job);
  });
  const folderSetupProjects = (projects.data ?? []).filter(
    (project) =>
      project.originKind === "managed-folder" &&
      project.setupStatus !== "ready",
  );
  const folderSetupJobQueries = useQueries({
    queries: folderSetupProjects.map((project) => ({
      queryFn: () => getProjectFolderSetupJob(project.id),
      queryKey: ["project-folder-setup", project.id],
      refetchInterval: projectSetupJobRefreshInterval(project.setupStatus),
      retry: false,
    })),
  });
  const folderSetupJobs = new Map<string, ProjectFolderSetupJobSummary>();
  folderSetupProjects.forEach((project, index) => {
    const job = folderSetupJobQueries[index]?.data;
    if (job) folderSetupJobs.set(project.id, job);
  });
  const projectWorkspaces = useQuery({
    queryFn: getProjectWorkspaces,
    queryKey: ["project-workspaces"],
  });
  const catalogProject =
    projects.data?.find((project) => project.id === selectedProjectId) ??
    (startupProject.data?.id === selectedProjectId
      ? startupProject.data
      : undefined);
  const detail = useQuery({
    enabled:
      Boolean(catalogProject) &&
      detailNeeded &&
      (appMode === "ide" || isPopout),
    queryKey: ["projects", "detail", selectedProjectId],
    queryFn: () => getProjectDetails(selectedProjectId!),
    refetchInterval: projectResourcesLive ? false : 15_000,
  });
  const selectedProject = catalogProject
    ? (detail.data ?? catalogProject)
    : undefined;
  const selectedStandaloneChat = standaloneChats.data?.find(
    (chat) => chat.id === selectedStandaloneChatId,
  );
  const standaloneChatWorkerAvailable = (workers.data ?? []).some(
    (worker) =>
      worker.online &&
      worker.standaloneChat.scratch.provision &&
      worker.standaloneChat.scratch.resolve &&
      worker.standaloneChat.scratch.remove,
  );
  const standaloneChatCreationUnavailableReason = !bootstrap.isSuccess
    ? "Checking standalone Chat availability…"
    : bootstrap.data.capabilities.standaloneChat.available === false
      ? (bootstrap.data.capabilities.standaloneChat.reason ??
        "Standalone Chat is unavailable on this server.")
      : !standaloneChatWorkerAvailable
        ? "Connect an online worker with standalone Chat scratch support first."
        : null;

  return {
    archivedStandaloneChats,
    catalogProject,
    folderSetupJobs,
    projectSetupJobs,
    projects,
    projectWorkspaces,
    selectedProject,
    startupChat: startupChat.data,
    startupProject,
    resumedDirectory: verifiedResume?.directory ?? null,
    selectedStandaloneChat,
    standaloneChatCreationAvailable:
      standaloneChatCreationUnavailableReason === null,
    standaloneChatCreationUnavailableReason,
    standaloneChatWorkerAvailable,
    standaloneChats,
  } as const;
}

export type ProjectInventory = ReturnType<typeof useProjectInventory>;
