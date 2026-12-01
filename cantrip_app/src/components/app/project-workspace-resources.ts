import {
  appLiveFallbackIntervalMs,
  type AppLiveClientStatus,
} from "@/lib/app-live-client";
import type {
  ProjectSummary,
  WorkerSummary,
  ProjectTabLayoutSummary,
} from "@cantrip/protocol";
import type { QueryClient } from "@tanstack/react-query";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import type { WorktreeStatusMap } from "@/components/worktrees/worktree-control";
import {
  getBrowsers,
  getChats,
  getCodeTabs,
  getExplorers,
  getProjectRepositoryStats,
  getProjectTabLayout,
  getProjectTokenUsage,
  getProjectViews,
  getProjectWorktrees,
  getProjectWorktreeStatus,
  getRemoteDesktop,
  getTerminals,
} from "@/lib/api";
import { clientLogger } from "@/lib/client-log-relay";
import { getFileDocuments } from "@/lib/api/file-documents";
import { getProjectWorktreeWireList } from "@/lib/api/projects";
import {
  listRunConfigurationRuntimes,
  listRunConfigurations,
} from "@/lib/run-configuration-api";
import { installRunConfigurationFocusRecovery } from "@/lib/run-configuration-focus-recovery";
import type { ProjectOverviewSection } from "@/lib/project-overview-section";

const DISPLAY_INVENTORY_REFRESH_MS = 10_000;

export function useProjectWorkspaceLayout(
  selectedProjectId: string | null,
  projectResourcesLive: boolean,
) {
  return useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => getProjectTabLayout(selectedProjectId!),
    queryKey: ["project-tab-layout", selectedProjectId],
    refetchInterval: projectResourcesLive ? false : 10_000,
  });
}

export function useProjectWorkspaceResources({
  tabLayout,
  activeProjectOverviewSection,
  projectOverviewSelected,
  liveStatus,
  projects,
  queryClient,
  selectedProject,
  selectedProjectId,
  selectedProjectViewId,
  workers,
}: {
  tabLayout: { data: ProjectTabLayoutSummary | undefined; isSuccess: boolean };
  activeProjectOverviewSection: ProjectOverviewSection;
  projectOverviewSelected: boolean;
  liveStatus: AppLiveClientStatus;
  projects: ProjectSummary[] | undefined;
  queryClient: QueryClient;
  selectedProject: ProjectSummary | undefined;
  selectedProjectId: string | null;
  selectedProjectViewId: string | null;
  workers: WorkerSummary[] | undefined;
}) {
  const refreshInterval = (fallbackMs: number) =>
    appLiveFallbackIntervalMs(liveStatus, fallbackMs);
  const projectResourcesLoggedRef = useRef<string | null>(null);
  // Let a recent display snapshot render until the project scope's live
  // recovery read. An automatic read on return would race that refresh.
  const displayInventory = {
    staleTime: liveStatus === "live" ? DISPLAY_INVENTORY_REFRESH_MS : 0,
    refetchInterval: refreshInterval(DISPLAY_INVENTORY_REFRESH_MS),
  } as const;
  const placementOptions = {
    queryKey: ["worktrees", selectedProjectId, "placements"],
    queryFn: () => getProjectWorktreeWireList(selectedProjectId!),
    staleTime: 10_000,
  };
  const worktreePlacements = useQuery({
    ...placementOptions,
    enabled: Boolean(selectedProjectId),
  });
  const worktrees = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: async () =>
      getProjectWorktrees(selectedProjectId!, {
        placements: await queryClient.fetchQuery(placementOptions),
        onStatus: (worktreeId, result) => {
          queryClient.setQueryData(
            ["worktree-status", selectedProjectId!, worktreeId],
            result.status,
          );
        },
      }),
    queryKey: ["worktrees", selectedProjectId],
    refetchInterval: refreshInterval(15_000),
  });
  const worktreeStatusQueries = useQueries({
    queries: (worktrees.data ?? []).map((worktree) => ({
      enabled:
        worktree.rootKind === "git-worktree" &&
        worktree.lifecycleState === "ready",
      queryFn: () =>
        getProjectWorktreeStatus(worktree.projectId, worktree.id).then(
          ({ status }) => status,
        ),
      queryKey: ["worktree-status", worktree.projectId, worktree.id],
      refetchInterval: !workers?.find(
        ({ workerId }) => workerId === worktree.workerId,
      )?.online
        ? false
        : refreshInterval(15_000),
      retry: false,
      staleTime: 15_000,
    })),
  });
  const worktreeStatuses = useMemo<WorktreeStatusMap>(
    () =>
      Object.fromEntries(
        (worktrees.data ?? []).map((worktree, index) => [
          worktree.id,
          worktreeStatusQueries[index]?.data,
        ]),
      ),
    [worktreeStatusQueries, worktrees.data],
  );
  const chats = useQuery({
    enabled: Boolean(selectedProjectId && tabLayout.isSuccess),
    queryFn: () => getChats(selectedProjectId!),
    queryKey: ["chats", selectedProjectId],
    ...displayInventory,
  });
  const terminals = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => getTerminals(selectedProjectId!),
    queryKey: ["terminals", selectedProjectId],
    ...displayInventory,
  });
  const runConfigurations = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => listRunConfigurations(selectedProjectId!),
    queryKey: ["run-configurations", selectedProjectId],
    refetchInterval: refreshInterval(10_000),
    retry: false,
  });
  const runConfigurationRuntimes = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => listRunConfigurationRuntimes(selectedProjectId!),
    queryKey: ["run-configuration-runtimes", selectedProjectId],
    refetchInterval: (query) =>
      refreshInterval(
        query.state.data?.some((runtime) =>
          ["starting", "running", "restarting", "stopping"].includes(
            runtime.state,
          ),
        )
          ? 1_000
          : 10_000,
      ),
    retry: false,
  });
  useEffect(() => {
    if (!selectedProjectId) return;
    return installRunConfigurationFocusRecovery(
      queryClient,
      selectedProjectId,
      { document, window },
    );
  }, [queryClient, selectedProjectId]);
  const explorers = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => getExplorers(selectedProjectId!),
    queryKey: ["explorers", selectedProjectId],
    refetchInterval: refreshInterval(10_000),
  });
  const fileDocuments = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => getFileDocuments(selectedProjectId!),
    queryKey: ["file-documents", selectedProjectId],
    ...displayInventory,
  });
  const browsers = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => getBrowsers(selectedProjectId!),
    queryKey: ["browsers", selectedProjectId],
    ...displayInventory,
  });
  const codeTabs = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => getCodeTabs(selectedProjectId!),
    queryKey: ["code-tabs", selectedProjectId],
    ...displayInventory,
  });
  const projectViews = useQuery({
    enabled: Boolean(selectedProjectId),
    queryFn: () => getProjectViews(selectedProjectId!),
    queryKey: ["project-views", selectedProjectId],
    ...displayInventory,
  });
  useEffect(() => {
    if (!selectedProjectId) {
      projectResourcesLoggedRef.current = null;
      return;
    }
    if (
      projectResourcesLoggedRef.current === selectedProjectId ||
      !tabLayout.isSuccess ||
      !tabLayout.data ||
      (selectedProject?.capabilities.worktrees && !worktrees.isSuccess) ||
      !chats.isSuccess ||
      !terminals.isSuccess ||
      !explorers.isSuccess ||
      !browsers.isSuccess ||
      !codeTabs.isSuccess ||
      !projectViews.isSuccess
    ) {
      return;
    }
    projectResourcesLoggedRef.current = selectedProjectId;
    clientLogger.info("Project surfaces loaded", {
      counts: {
        browsers: browsers.data.length,
        chats: chats.data.length,
        codeTabs: codeTabs.data.length,
        explorers: explorers.data.length,
        panes: tabLayout.data.panes.length,
        terminals: terminals.data.length,
        views: projectViews.data.length,
        worktrees: (worktrees.data ?? []).length,
      },
      event: "project.resources.loaded",
      operation: "load-project",
      projectId: selectedProjectId,
      status: "ready",
      subsystem: "projects",
    });
  }, [
    browsers.data,
    browsers.isSuccess,
    chats.data,
    chats.isSuccess,
    codeTabs.data,
    codeTabs.isSuccess,
    explorers.data,
    explorers.isSuccess,
    projectViews.data,
    projectViews.isSuccess,
    selectedProjectId,
    selectedProject?.capabilities.worktrees,
    tabLayout.data,
    tabLayout.isSuccess,
    terminals.data,
    terminals.isSuccess,
    worktrees.data,
    worktrees.isSuccess,
  ]);
  const repositoryStats = useQuery({
    enabled:
      Boolean(selectedProjectId) &&
      projectOverviewSelected &&
      activeProjectOverviewSection === "overview" &&
      Boolean(
        projects?.some(
          (project) =>
            project.id === selectedProjectId &&
            project.setupStatus === "ready" &&
            project.source,
        ),
      ),
    queryFn: () => getProjectRepositoryStats(selectedProjectId!),
    queryKey: ["project-repository-stats", selectedProjectId],
    retry: false,
    staleTime: 30_000,
  });
  const projectTokenUsage = useQuery({
    enabled:
      Boolean(selectedProjectId) &&
      projectOverviewSelected &&
      activeProjectOverviewSection === "overview",
    queryFn: () => getProjectTokenUsage(selectedProjectId!),
    queryKey: ["project-token-usage", selectedProjectId],
    refetchInterval: refreshInterval(15_000),
    staleTime: 10_000,
  });
  const selectedProjectViewForQuery = projectViews.data?.find(
    (view) => view.id === selectedProjectViewId,
  );
  const remoteDesktop = useQuery({
    enabled: selectedProjectViewForQuery?.kind === "remote-desktop",
    queryFn: () => getRemoteDesktop(selectedProjectViewId!),
    queryKey: ["remote-desktop", selectedProjectViewId],
    refetchInterval: refreshInterval(10_000),
  });

  return {
    browsers,
    chats,
    codeTabs,
    explorers,
    fileDocuments,
    projectTokenUsage,
    projectViews,
    remoteDesktop,
    repositoryStats,
    runConfigurationRuntimes,
    runConfigurations,
    tabLayout,
    terminals,
    worktreePlacements,
    worktreeStatuses,
    worktrees,
  } as const;
}

export type ProjectWorkspaceResources = ReturnType<
  typeof useProjectWorkspaceResources
>;
