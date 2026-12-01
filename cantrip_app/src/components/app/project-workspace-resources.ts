import {
  appLiveFallbackIntervalMs,
  type AppLiveClientStatus,
} from "@/lib/app-live-client";
import type {
  ProjectSummary,
  ProjectWorktreeSummary,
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
  getRemoteDesktop,
  getTerminals,
} from "@/lib/api";
import { clientLogger } from "@/lib/client-log-relay";
import { getFileDocuments } from "@/lib/api/file-documents";
import { getProtectedWorktreeStatus } from "@/lib/api/repository-operations";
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
  needsExplorer,
  needsProjectViews,
  needsTerminal,
  runControlsReady,
  projectOverviewSelected,
  liveStatus,
  projects,
  queryClient,
  selectedProject,
  selectedProjectId,
  selectedProjectViewId,
}: {
  tabLayout: { data: ProjectTabLayoutSummary | undefined; isSuccess: boolean };
  activeProjectOverviewSection: ProjectOverviewSection;
  needsExplorer: boolean;
  needsProjectViews: boolean;
  needsTerminal: boolean;
  runControlsReady: boolean;
  projectOverviewSelected: boolean;
  liveStatus: AppLiveClientStatus;
  projects: ProjectSummary[] | undefined;
  queryClient: QueryClient;
  selectedProject: ProjectSummary | undefined;
  selectedProjectId: string | null;
  selectedProjectViewId: string | null;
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
        displayOnly: true,
      }),
    queryKey: ["worktrees", selectedProjectId],
    refetchInterval: refreshInterval(15_000),
  });
  const chats = useQuery({
    enabled: Boolean(selectedProjectId && tabLayout.isSuccess),
    queryFn: () => getChats(selectedProjectId!),
    queryKey: ["chats", selectedProjectId],
    ...displayInventory,
  });
  const tabKinds = new Set(
    tabLayout.data?.panes.flatMap(({ members }) =>
      members.map(({ tabKind }) => tabKind),
    ),
  );
  const terminalsNeeded = needsTerminal || tabKinds.has("terminal");
  const explorersNeeded = needsExplorer || tabKinds.has("explorer");
  const viewsNeeded =
    needsProjectViews ||
    [...tabKinds].some((kind) =>
      [
        "history",
        "graph",
        "issues",
        "prs",
        "actions",
        "remote-desktop",
      ].includes(kind),
    );
  const browsersNeeded = tabKinds.has("browser");
  const codeNeeded = tabKinds.has("code");
  const terminals = useQuery({
    enabled: Boolean(selectedProjectId) && terminalsNeeded,
    queryFn: () => getTerminals(selectedProjectId!),
    queryKey: ["terminals", selectedProjectId],
    ...displayInventory,
  });
  const runConfigurations = useQuery({
    enabled: Boolean(selectedProjectId) && runControlsReady,
    queryFn: () => listRunConfigurations(selectedProjectId!),
    queryKey: ["run-configurations", selectedProjectId],
    refetchInterval: refreshInterval(10_000),
    retry: false,
  });
  const runConfigurationRuntimes = useQuery({
    enabled:
      Boolean(selectedProjectId) && (runControlsReady || terminalsNeeded),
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
    if (!selectedProjectId || !runControlsReady) return;
    return installRunConfigurationFocusRecovery(
      queryClient,
      selectedProjectId,
      { document, window },
    );
  }, [queryClient, runControlsReady, selectedProjectId]);
  const explorers = useQuery({
    enabled: Boolean(selectedProjectId) && explorersNeeded,
    queryFn: () => getExplorers(selectedProjectId!),
    queryKey: ["explorers", selectedProjectId],
    refetchInterval: refreshInterval(10_000),
  });
  const fileDocuments = useQuery({
    enabled: Boolean(selectedProjectId) && tabKinds.has("explorer"),
    queryFn: () => getFileDocuments(selectedProjectId!),
    queryKey: ["file-documents", selectedProjectId],
    ...displayInventory,
  });
  const browsers = useQuery({
    enabled: Boolean(selectedProjectId) && browsersNeeded,
    queryFn: () => getBrowsers(selectedProjectId!),
    queryKey: ["browsers", selectedProjectId],
    ...displayInventory,
  });
  const codeTabs = useQuery({
    enabled: Boolean(selectedProjectId) && codeNeeded,
    queryFn: () => getCodeTabs(selectedProjectId!),
    queryKey: ["code-tabs", selectedProjectId],
    ...displayInventory,
  });
  const projectViews = useQuery({
    enabled: Boolean(selectedProjectId) && viewsNeeded,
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
      (terminalsNeeded && !terminals.isSuccess) ||
      (explorersNeeded && !explorers.isSuccess) ||
      (browsersNeeded && !browsers.isSuccess) ||
      (codeNeeded && !codeTabs.isSuccess) ||
      (viewsNeeded && !projectViews.isSuccess)
    ) {
      return;
    }
    projectResourcesLoggedRef.current = selectedProjectId;
    clientLogger.info("Project surfaces loaded", {
      counts: {
        ...(browsers.data && { browsers: browsers.data.length }),
        chats: chats.data.length,
        ...(codeTabs.data && { codeTabs: codeTabs.data.length }),
        ...(explorers.data && { explorers: explorers.data.length }),
        panes: tabLayout.data.panes.length,
        ...(terminals.data && { terminals: terminals.data.length }),
        ...(projectViews.data && { views: projectViews.data.length }),
        worktrees: (worktrees.data ?? []).length,
      },
      event: "project.resources.loaded",
      operation: "load-project",
      projectId: selectedProjectId,
      status: "ready",
      subsystem: "projects",
    });
  }, [
    browsersNeeded,
    codeNeeded,
    explorersNeeded,
    terminalsNeeded,
    viewsNeeded,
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
    worktrees,
  } as const;
}

export type ProjectWorkspaceResources = ReturnType<
  typeof useProjectWorkspaceResources
>;

export function useSelectedWorktreeStatuses({
  detailsVisible,
  liveStatus,
  worktrees,
  selectedWorktreeId,
  workers,
}: {
  detailsVisible: boolean;
  liveStatus: AppLiveClientStatus;
  worktrees: ProjectWorktreeSummary[] | undefined;
  selectedWorktreeId: string | null;
  workers: WorkerSummary[] | undefined;
}): WorktreeStatusMap {
  const queries = useQueries({
    queries: (worktrees ?? []).map((worktree) => {
      const worker = workers?.find(
        ({ workerId }) => workerId === worktree.workerId,
      );
      return {
        enabled:
          detailsVisible &&
          worktree.id === selectedWorktreeId &&
          worktree.rootKind === "git-worktree" &&
          worktree.lifecycleState === "ready",
        queryFn: () =>
          getProtectedWorktreeStatus({
            projectId: worktree.projectId,
            worktreeId: worktree.id,
            target: worker?.online ? { worktree, worker } : undefined,
          }).then(({ status }) => status),
        queryKey: ["worktree-status", worktree.projectId, worktree.id],
        refetchInterval: worker?.online
          ? appLiveFallbackIntervalMs(liveStatus, 15_000)
          : false,
        retry: false,
        staleTime: 15_000,
      };
    }),
  });
  return useMemo(
    () =>
      Object.fromEntries(
        (worktrees ?? []).map((worktree, index) => [
          worktree.id,
          queries[index]?.data,
        ]),
      ),
    [worktrees, queries],
  );
}
