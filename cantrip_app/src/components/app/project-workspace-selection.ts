import { useQuery } from "@tanstack/react-query";
import { projectPaneViews } from "@cantrip/protocol";
import type { ChatSummary, ProjectTabLayoutSummary } from "@cantrip/protocol";
import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { PendingSurfaceSelection } from "@/components/app/shell-navigation";
import type { ShellEnvironment } from "@/components/app/shell-environment";
import type { ProjectInventory } from "@/components/app/project-inventory";
import type { ProjectWorkspaceResources } from "@/components/app/project-workspace-resources";
import { useAppLiveScope } from "@/lib/app-live-react";
import type { ShellAppMode } from "@/lib/app-mode";
import {
  buildProjectSurfaceIndex,
  omitProjectSurfaceTabs,
} from "@/lib/project-surface";
import {
  projectsInWorkspace,
  resolveProjectWorkspace,
} from "@/lib/project-workspaces";
import { decorateRunConfigurationTerminals } from "@/lib/run-terminal-model";
import {
  emptyWorkspaceSelection,
  reconcileWorkspaceSelection,
  selectedWorkspaceTabKey,
  selectWorkspaceTab,
  type WorkspaceSelection,
} from "@/lib/workspace-selection";

export function useProjectWorkspaceSelectionState({
  popoutProjectId,
  popoutTarget,
}: Pick<ShellEnvironment, "popoutProjectId" | "popoutTarget">) {
  const [workspaceSelection, setWorkspaceSelection] = useState(() =>
    emptyWorkspaceSelection(popoutProjectId),
  );
  const [pendingSurfaceSelection, setPendingSurfaceSelection] =
    useState<PendingSurfaceSelection | null>(
      popoutTarget
        ? {
            paneId: popoutTarget.paneId,
            projectId: popoutTarget.projectId,
            tabKey: popoutTarget.activeTabKey,
          }
        : null,
    );
  return {
    pendingSurfaceSelection,
    setPendingSurfaceSelection,
    setWorkspaceSelection,
    workspaceSelection,
  } as const;
}

export function projectWorkspaceSurfaceSelection(
  workspaceSelection: WorkspaceSelection,
  layout: ProjectTabLayoutSummary | undefined,
) {
  const selectedTabKey = selectedWorkspaceTabKey(workspaceSelection);
  const pane =
    layout?.projectId === workspaceSelection.projectId
      ? layout.panes.find(({ id }) => id === workspaceSelection.focusedPaneId)
      : undefined;
  const member = pane
    ? projectPaneViews(pane).find(({ tabKey }) => tabKey === selectedTabKey)
    : undefined;
  const resourceId = (kind: string) =>
    member?.tabKind === kind ? member.tabId : null;
  const isProjectView =
    member &&
    ["history", "graph", "issues", "prs", "actions", "remote-desktop"].includes(
      member.tabKind,
    );
  return {
    selectedBuiltInDefinitionId:
      member?.tabKind === "builtin"
        ? (member.builtInState?.definitionId ?? null)
        : null,
    selectedBrowserId: resourceId("browser"),
    selectedChatId: resourceId("chat"),
    selectedCodeTabId: resourceId("code"),
    selectedExplorerId: resourceId("explorer"),
    selectedProjectViewId: isProjectView ? member.tabId : null,
    selectedTabKey,
    selectedTerminalId: resourceId("terminal"),
  } as const;
}

export function useWorkspaceLiveScopes({
  appMode,
  selectedChatId,
  selectedProjectId,
  selectedStandaloneChatId,
}: {
  appMode: ShellAppMode | null;
  selectedChatId: string | null;
  selectedProjectId: string | null;
  selectedStandaloneChatId: string | null;
}) {
  useAppLiveScope(
    selectedProjectId
      ? { kind: "project", projectId: selectedProjectId }
      : null,
  );
  useAppLiveScope(
    selectedChatId ? { kind: "chat", chatId: selectedChatId } : null,
  );
  useAppLiveScope(
    appMode === "chat" && selectedStandaloneChatId
      ? { kind: "chat", chatId: selectedStandaloneChatId }
      : null,
  );
}

export function useWorkspaceSelectionReconciliation({
  openCenterTab = false,
  layout,
  pendingSurfaceSelection,
  selectedProjectId,
  setPendingSurfaceSelection,
  setWorkspaceSelection,
}: {
  openCenterTab?: boolean;
  layout: ProjectTabLayoutSummary | undefined;
  pendingSurfaceSelection: PendingSurfaceSelection | null;
  selectedProjectId: string | null;
  setPendingSurfaceSelection: Dispatch<
    SetStateAction<PendingSurfaceSelection | null>
  >;
  setWorkspaceSelection: Dispatch<SetStateAction<WorkspaceSelection>>;
}) {
  useEffect(() => {
    if (!selectedProjectId) {
      setWorkspaceSelection(emptyWorkspaceSelection());
      return;
    }
    if (!layout || layout.projectId !== selectedProjectId) return;
    const pendingPane = pendingSurfaceSelection?.paneId
      ? layout.panes.find(({ id }) => id === pendingSurfaceSelection.paneId)
      : undefined;
    const pendingTabKey =
      pendingSurfaceSelection?.projectId === selectedProjectId &&
      layout.panes.some(({ members }) =>
        members.some(({ tabKey }) => tabKey === pendingSurfaceSelection.tabKey),
      )
        ? pendingSurfaceSelection.tabKey
        : (pendingPane?.anchorTabKey ?? null);
    setWorkspaceSelection((current) => {
      const reconciled = reconcileWorkspaceSelection(
        current,
        layout,
        pendingTabKey,
        openCenterTab,
      );
      return pendingTabKey
        ? selectWorkspaceTab(reconciled, layout, pendingTabKey)
        : reconciled;
    });
    if (pendingTabKey) setPendingSurfaceSelection(null);
  }, [
    openCenterTab,
    layout,
    pendingSurfaceSelection,
    selectedProjectId,
    setPendingSurfaceSelection,
    setWorkspaceSelection,
  ]);
}

export function useActiveProjectWorkspace({
  activeProjectWorkspaceId,
  inventory,
}: {
  activeProjectWorkspaceId: string | null;
  inventory: Pick<ProjectInventory, "projects" | "projectWorkspaces">;
}) {
  const activeProjectWorkspace = resolveProjectWorkspace(
    inventory.projectWorkspaces.data ?? [],
    activeProjectWorkspaceId,
  );
  const visibleProjects = useMemo(
    () =>
      projectsInWorkspace(
        inventory.projects.data ?? [],
        activeProjectWorkspace,
      ),
    [activeProjectWorkspace, inventory.projects.data],
  );
  return { activeProjectWorkspace, visibleProjects } as const;
}

const noOmittedTabKeys: ReadonlySet<string> = new Set();

export function useProjectSurfaceSelection({
  omittedTabKeys = noOmittedTabKeys,
  ownership,
  resources,
  selectedTabKey,
  startupChat,
}: {
  omittedTabKeys?: ReadonlySet<string>;
  ownership?: Parameters<typeof buildProjectSurfaceIndex>[2];
  resources: Pick<
    ProjectWorkspaceResources,
    | "browsers"
    | "chats"
    | "codeTabs"
    | "explorers"
    | "fileDocuments"
    | "projectViews"
    | "runConfigurations"
    | "tabLayout"
    | "terminals"
    | "worktrees"
  >;
  selectedTabKey: string | null;
  startupChat?: ChatSummary | null;
}) {
  const capturedRunTitles = useQuery({
    queryKey: [
      "run-terminal-titles",
      resources.tabLayout.data?.projectId ??
        resources.terminals.data?.[0]?.projectId ??
        null,
    ],
    queryFn: async () => ({}) as Record<string, string>,
    initialData: {} as Record<string, string>,
    enabled: false,
  });
  const displayTerminals = useMemo(
    () =>
      decorateRunConfigurationTerminals(
        resources.terminals.data ?? [],
        resources.runConfigurations.data,
        resources.worktrees.data ?? [],
        capturedRunTitles.data,
      ),
    [
      capturedRunTitles.data,
      resources.runConfigurations.data,
      resources.terminals.data,
      resources.worktrees.data,
    ],
  );
  const projectSurfaceIndex = useMemo(() => {
    const listedChats = resources.chats.data ?? [];
    const chats =
      startupChat &&
      resources.tabLayout.data?.projectId === startupChat.projectId &&
      resources.chats.data === undefined
        ? [startupChat]
        : listedChats;
    const index = buildProjectSurfaceIndex(
      resources.tabLayout.data,
      {
        browsers: resources.browsers.data ?? [],
        chats,
        codeTabs: resources.codeTabs.data ?? [],
        explorers: resources.explorers.data ?? [],
        fileDocuments: resources.fileDocuments.data ?? [],
        projectViews: resources.projectViews.data ?? [],
        terminals: displayTerminals,
      },
      ownership,
    );
    return omitProjectSurfaceTabs(index, omittedTabKeys);
  }, [
    omittedTabKeys,
    ownership?.layout,
    ownership?.windowId,
    resources.browsers.data,
    resources.chats.data,
    resources.codeTabs.data,
    resources.explorers.data,
    resources.fileDocuments.data,
    resources.projectViews.data,
    resources.tabLayout.data,
    displayTerminals,
    startupChat,
  ]);
  return {
    displayTerminals,
    projectSurfaceIndex,
    selectedSurface: selectedTabKey
      ? projectSurfaceIndex.byTabKey.get(selectedTabKey)
      : undefined,
  } as const;
}

export function workspacePaneSelection({
  projectSurfaceIndex,
  tabLayout,
  workspaceSelection,
}: {
  projectSurfaceIndex: ReturnType<typeof buildProjectSurfaceIndex>;
  tabLayout: ProjectTabLayoutSummary | undefined;
  workspaceSelection: WorkspaceSelection;
}) {
  const orderedProjectSurfaces =
    tabLayout?.panes.flatMap(
      ({ id }) => projectSurfaceIndex.byPaneId.get(id) ?? [],
    ) ?? [];
  const selectedPane = tabLayout?.panes.find(
    (pane) => pane.id === workspaceSelection.focusedPaneId,
  );
  const selectedPaneSurfaces = workspaceSelection.focusedPaneId
    ? (projectSurfaceIndex.byPaneId.get(workspaceSelection.focusedPaneId) ?? [])
    : [];
  return {
    orderedProjectSurfaces,
    selectedPaneSurfaces,
    selectedPane,
  } as const;
}
