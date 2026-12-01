import type {
  ProjectFolderSetupJobSummary,
  ProjectReplicaJobSummary,
} from "@cantrip/protocol";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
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
    queryFn: async () => {
      if (!startupEntryId || !startupChatId) return null;
      const catalog = await queryClient
        .fetchInfiniteQuery(activeConversationCatalogOptions(startupEntryId))
        .catch(() => undefined);
      for (const page of catalog?.pages ?? []) {
        if (page.state !== "active") continue;
        const chat = page.items.find(({ id }) => id === startupChatId);
        if (chat) return chat;
      }
      return getProjectChat(startupEntryId, startupChatId);
    },
    retry: false,
  });
  useEffect(() => {
    if (startupEntryId && !startupChatId)
      void queryClient.prefetchInfiniteQuery(
        activeConversationCatalogOptions(startupEntryId),
      );
  }, [queryClient, startupChatId, startupEntryId]);
  const verifiedChatId = startupChat.data?.id;
  useEffect(() => {
    if (verifiedChatId)
      void queryClient.prefetchQuery({
        queryKey: chatMessagePagesQueryKey(verifiedChatId),
        queryFn: ({ signal }) => getMessagePage(verifiedChatId, { signal }),
        staleTime: 3_000,
      });
  }, [queryClient, verifiedChatId]);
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
    folderSetupJobs,
    projectSetupJobs,
    projects,
    projectWorkspaces,
    selectedProject,
    startupChat: startupChat.data,
    startupProject,
    selectedStandaloneChat,
    standaloneChatCreationAvailable:
      standaloneChatCreationUnavailableReason === null,
    standaloneChatCreationUnavailableReason,
    standaloneChatWorkerAvailable,
    standaloneChats,
  } as const;
}

export type ProjectInventory = ReturnType<typeof useProjectInventory>;
