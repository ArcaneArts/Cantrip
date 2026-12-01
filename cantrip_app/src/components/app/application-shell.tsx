import {
  useProjectResumeRecorder,
  type ObservedResumeDirectory,
} from "./use-project-resume-recorder";
import { sameResumeDirectory } from "@/lib/project-resume-snapshot";
import {
  surfaceOsFilePlacement,
  type SidebarFileLocation,
} from "@/lib/os-file-placement";
import { surfaceWorktreeId } from "@/lib/sidebar-file-tabs";
import { useProjectAlertCounts } from "@/lib/project-alert-counts";
import {
  readAlertNavigation,
  subscribeAlertNavigation,
} from "@/lib/alert-navigation";
import { useConversationPlacement } from "./use-conversation-placement";
import { useSidebarFileReveal } from "@/components/sidebar/use-sidebar-file-reveal";
import { useProjectSidebarPage } from "@/components/sidebar/use-project-sidebar-page";
import { useProjectToolNavigationBridge } from "./project-tool-navigation-bridge";
import { useWorkspaceConnection } from "./use-workspace-connection";
import { useWorkspaceEditorTransfer } from "./use-workspace-editor-transfer";
import { detachWorkspaceEditors } from "./detach-workspace-editors";
import { useWorkspaceWindowReturn } from "./use-workspace-window-return";
import { useWorkspaceWindowRecovery } from "./use-workspace-window-recovery";
import { openOwnedFile } from "@/lib/open-owned-file";
import { focusWorkspaceNativeWindow } from "@/lib/desktop-popout";
import {
  type ExplorerSummary,
  type ProjectBuiltInSurfaceDefinitionId,
  type ProjectPaneRegion,
  ChatSummary,
  ScriptCommand,
  TerminalSummary,
} from "@cantrip/protocol";
import type { RunConfigurationRuntime } from "@cantrip/protocol/run-configuration-runtime";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  preferredProjectCenterPaneId,
  type WorktreeBindingTarget,
} from "@/components/app/application-shell-model";
import { ApplicationShellRender } from "@/components/app/application-shell-render";
import { useCouncilWorkspace } from "@/components/council/use-council-workspace";
import { useCouncilHistoryLink } from "@/components/council/use-council-history-link";
import { useCouncilProjectSourceLink } from "@/components/council/use-council-project-source-link";
import type { ShellAppMode } from "@/lib/app-mode";
import {
  createDesktopPaneSelectionCommands,
  useDesktopPopoutEffects,
  useDesktopPopoutModel,
  useDesktopPopoutStatusState,
  useDetachedDesktopPaneState,
  useOrphanedDesktopPopoutEffect,
} from "@/components/app/desktop-popout-lifecycle";
import {
  mobileProjectSurfaces,
  mobileProjectShellModel,
} from "@/components/app/mobile-project-navigation";
import {
  useBrowserCodeViewCreationOperations,
  useChatConsoleOperation,
  useExplorerCreationOperations,
  useProjectChatCreationOperation,
  useProjectTaskCreationOperation,
  useProjectToolSurfaceCreationOperation,
  useRemoteDesktopCreationOperation,
  useStandaloneChatCompletionOperation,
  useStandaloneChatOperations,
  useTerminalCreationOperation,
} from "@/components/app/surface-creation-operations";
import {
  useBrowserSurfaceOperations,
  useChatDeleteOperation,
  useChatRenameAndForkOperations,
  useCodeSurfaceOperations,
  useExplorerSurfaceOperations,
  useProjectViewSurfaceOperations,
  useTerminalSurfaceOperations,
} from "@/components/app/surface-crud-operations";
import { createSurfaceCommandController } from "@/components/app/surface-commands";
import { createSidebarExplorerCommands } from "@/components/app/sidebar-explorer-commands";
import {
  createProjectExplorerFileOpening,
  useExplorerLifecycleRefs,
  useExplorerLifecycleRegistration,
  useSidebarExplorerModel,
  useSidebarExplorerMutations,
  useSidebarExplorerProvisioning,
  useSidebarFileState,
} from "@/components/app/sidebar-explorer-controller";
import {
  useApplicationInventory,
  useProjectInventory,
} from "@/components/app/project-inventory";
import {
  useProjectListOperations,
  useProjectSetupOperations,
} from "@/components/app/project-operations";
import {
  useProjectWorkspaceResources,
  useSelectedWorktreeStatuses,
} from "@/components/app/project-workspace-resources";
import {
  useProjectSurfaceCloseCoordinator,
  useProjectSurfaceViewOperations,
} from "@/components/app/project-surface-close";
import { useProjectSurfacePin } from "@/components/app/project-surface-pin";
import {
  projectWorkspaceSurfaceSelection,
  useActiveProjectWorkspace,
  useProjectSurfaceSelection,
  useProjectWorkspaceSelectionState,
  useWorkspaceLiveScopes,
  workspacePaneSelection,
} from "@/components/app/project-workspace-selection";
import { useShellEnvironment } from "@/components/app/shell-environment";
import {
  useShellAppearanceEffects,
  useShellAppearanceState,
} from "@/components/app/shell-appearance";
import {
  useShellChromeState,
  useSidebarResizeController,
  useSidebarWidthPersistence,
} from "@/components/app/shell-chrome";
import {
  createWorkspaceDropHandler,
  useTabLayoutOperations,
} from "@/components/app/tab-layout-operations";
import { useWorktreeOperations } from "@/components/app/worktree-operations";
import {
  createShellNavigationCommands,
  createShellProjectNavigationCommands,
  useAppDestinationPersistence,
  useProjectSelectionReconciliation,
  useShellClientControlNavigation,
  useShellNavigationState,
  useShellStartupNavigation,
} from "@/components/app/shell-navigation";
import { updateAgentInspectOpenChats } from "@/components/chat/agent-inspect-panel";
import {
  chatConsoleTerminal,
  updateChatConsoleOpenChats,
} from "@/components/chat/chat-console-state";
import {
  activeChatRelocationJob,
  isChatRelocationActive,
  latestChatRelocationJob,
} from "@/components/chat/chat-relocation-dialog";
import type { CodeHeaderState } from "@/components/code/code-view";
import type {
  GitHistoryHeaderState,
  GitViewSection,
} from "@/components/git/git-history";
import { GitFileHistoryHost } from "@/components/git/git-file-history-host";
import type { ExplorerHeaderState } from "@/components/explorer/explorer-view";
import type { ProjectSurfacePlacementContext } from "@/components/workspace/project-surface-create-menu";
import { type FolderSourceMode } from "@/components/projects/folder-project-dialog";
import { terminalLinkBrowserTitle } from "@/components/terminal/terminal-links";
import { terminalCommandInput } from "@/components/terminal/terminal-command-palette";
import { errorMessage as errorText } from "@/lib/error-message";
import { openExternalUrl } from "@/lib/external-url";
import {
  APP_ACTION_IDS,
  projectIdForAppActionView,
  type AppActionContext,
  type AppActionId,
} from "@/lib/app-actions";
import { githubRepositoryOnboardingAction } from "@/lib/github-repository-onboarding";
import { useAppLiveScope, useAppLiveStatus } from "@/lib/app-live-react";
import { useWorkerObservationDemands } from "@/lib/worker-observation-react";
import { type AppToastInput } from "@/components/ui/app-toast";
import { useLegacyDocumentMigration } from "./use-legacy-document-migration";
import { getChatRelocations, getTerminals } from "@/lib/api";
import { scheduleWhenIdle } from "@/lib/chat-message-history";
import {
  projectBuiltInDefinitionForSection,
  projectBuiltInSurfaceAvailable,
  projectBuiltInSurfaceResourceRef,
  projectOverviewSectionForBuiltInDefinition,
} from "@/lib/project-tool-surfaces";
import { runConfigurationTargetControlForIdentity } from "@/lib/run-configuration-control-model";
import { isMacosDesktopRuntime } from "@/lib/desktop-popout";
import { scopedClientStorageKey } from "@/lib/client-session";
import { useDesktopDirectTransportTelemetry } from "@/lib/direct-transport-telemetry";
import { useAppActions } from "@/lib/use-app-actions";
import {
  runningRunConfigurations,
  runtimeForRunTerminal,
  runTerminalTargetLabel,
} from "@/lib/run-terminal-model";
import { projectScriptCommandDestination } from "@/lib/project-script-command";
import type { ProjectSurface } from "@/lib/project-surface";
import {
  isWindowsLongPathSetupFailure,
  projectOwningWorkerId,
  projectSetupFailureKey,
} from "@/lib/project-setup-progress";
import {
  emptyWorkspaceSelection,
  selectWorkspaceTab,
} from "@/lib/workspace-selection";
import {
  pushGitHistoryRoute,
  type GitHistoryRouteState,
} from "@/lib/git-history-navigation";
import { useGitHistoryNavigation } from "@/lib/use-git-history-navigation";
import { workspaceWorkerObservationDemands } from "@/lib/workspace-worker-observation";
import { ChatTranscript } from "@/components/chat/chat-transcript";
import { useCouncilNotifications } from "@/components/council/use-council-notifications";
import {
  readStartupDestination,
  rememberStartupProjectChat,
} from "@/lib/startup-destination";
export { ChatTranscript };
export function App() {
  useDesktopDirectTransportTelemetry();
  const queryClient = useQueryClient();
  const activeProjectWorkspaceStorageKey = useMemo(
    () => scopedClientStorageKey("cantrip:active-project-workspace"),
    [],
  );
  const liveStatus = useAppLiveStatus();
  const projectResourcesLive = liveStatus === "live";
  const {
    compactLayout,
    compactShell,
    desktopRuntime,
    desktopSidebarDrawer,
    explorerFileTarget,
    folderRevealLabel,
    gitHistoryTarget,
    isPopout,
    narrowViewport,
    overlayTitlebar,
    popoutProjectId,
    popoutTarget,
    projectOverviewPopoutTarget,
    projectRevealButtonLabel,
    projectRevealLabel,
    showContentTitlebar,
  } = useShellEnvironment();
  const [startupDestination] = useState(readStartupDestination);
  const applicationInventory = useApplicationInventory({
    isPopout,
    projectResourcesLive,
  });
  const { bootstrap, settings, workers } = applicationInventory;
  const {
    appMode,
    destinationWriteRef,
    projectOverviewSection,
    projectOverviewWorktreeId,
    projectSettingsSection,
    selectedProjectId,
    selectedStandaloneChatId,
    setAppMode,
    setProjectOverviewSection,
    setProjectOverviewWorktreeId,
    setProjectSettingsSection,
    setSelectedProjectId,
    setSelectedStandaloneChatId,
    setSettingsPolicyId,
    setSettingsSection,
    setShowArchivedStandaloneChats,
    setShowImporter,
    setShowProjectSettings,
    setShowServerAdmin,
    setShowSettings,
    setStandaloneFilePath,
    setStandaloneFilesOpen,
    settingsPolicyId,
    settingsSection,
    showArchivedStandaloneChats,
    showImporter,
    showProjectSettings,
    showServerAdmin,
    showSettings,
    standaloneFilePath,
    standaloneFilesOpen,
    startupNavigationResolvedRef,
  } = useShellNavigationState({
    gitHistoryTarget,
    isPopout,
    popoutProjectId,
    projectOverviewPopoutTarget,
  });
  const [createdRepositoryOnboarding, setCreatedRepositoryOnboarding] =
    useState<{ openInitialChat: boolean; projectId: string } | null>(null);
  const [dismissedLongPathFailure, setDismissedLongPathFailure] = useState<
    string | null
  >(null);
  const {
    pendingSurfaceSelection,
    setPendingSurfaceSelection,
    setWorkspaceSelection: setSeedWorkspaceSelection,
    workspaceSelection: seedWorkspaceSelection,
  } = useProjectWorkspaceSelectionState({ popoutProjectId, popoutTarget });
  const workspaceConnection = useWorkspaceConnection(
    // Legacy native hosts checkpoint/import their files before attaching to
    // ownership. Absence before that import does not mean a retired window.
    explorerFileTarget ? null : selectedProjectId,
    seedWorkspaceSelection,
    {
      supportsLiveUpdates: bootstrap.data?.capabilities.workspaceOwnershipLive,
    },
  );
  const workspaceSelection = workspaceConnection.workspaceSelection;
  const [accountBackgroundReady, setAccountBackgroundReady] = useState(false);
  useEffect(() => {
    if (appMode) return scheduleWhenIdle(() => setAccountBackgroundReady(true));
  }, [appMode]);
  const projectAlertCounts = useProjectAlertCounts(
    accountBackgroundReady,
    liveStatus,
  );
  const [conversationArchiveRequest, setConversationArchiveRequest] = useState<{
    projectId: string;
    id: string;
  } | null>(null);
  const { page: preferredSidebarPage, setPage: setProjectSidebarPage } =
    useProjectSidebarPage();
  const projectSidebarPage = selectedProjectId ? preferredSidebarPage : "files";
  const [workspaceConnectionError, setWorkspaceConnectionError] =
    useState<unknown>(null);
  const setWorkspaceSelection = useCallback<typeof setSeedWorkspaceSelection>(
    (update) => {
      // Project navigation may seed a different connection; it is not a layout
      // command against the old project. Current-project focus is controller-owned.
      if (
        typeof update !== "function" &&
        update.projectId !== selectedProjectId
      ) {
        setSeedWorkspaceSelection(update);
        return;
      }
      if (!workspaceConnection.connection) {
        setSeedWorkspaceSelection(update);
        return;
      }
      void workspaceConnection
        .setSelection(update)
        .catch(setWorkspaceConnectionError);
    },
    [
      selectedProjectId,
      setSeedWorkspaceSelection,
      workspaceConnection.connection,
      workspaceConnection.setSelection,
    ],
  );
  const ownedWorkspace = workspaceConnection.connection
    ? {
        controller: workspaceConnection.connection.controller,
        windowId: workspaceConnection.connection.windowId,
        focusWindow: (id: string) =>
          focusWorkspaceNativeWindow(
            id === workspaceConnection.connection!.mainWindowId ? "main" : id,
          ),
      }
    : null;
  const gitHistoryNavigation = useGitHistoryNavigation();
  const surfaceOpenRequestRef = useRef(0);
  const setPendingSurfaceSelectionWithOpenCancellation = useCallback<
    typeof setPendingSurfaceSelection
  >(
    (update) => {
      if (update === null) surfaceOpenRequestRef.current += 1;
      setPendingSurfaceSelection(update);
    },
    [setPendingSurfaceSelection],
  );
  const projectSurfaceClose = useProjectSurfaceCloseCoordinator({
    queryClient,
    setWorkspaceSelection,
    workspace: ownedWorkspace?.controller ?? null,
  });
  // Only explicit History/Graph actions navigate; opening file history is an overlay.
  const openGitHistory = useCallback(
    (
      route: GitHistoryRouteState & { projectId: string; worktreeId: string },
      section: GitViewSection = "history",
    ) => {
      pushGitHistoryRoute(route);
      setAppMode("ide");
      setSelectedProjectId(route.projectId);
      setProjectOverviewSection(section);
      setProjectOverviewWorktreeId(route.worktreeId);
      setWorkspaceSelection(emptyWorkspaceSelection(route.projectId));
      setShowArchivedStandaloneChats(false);
      setShowImporter(false);
      setShowProjectSettings(false);
      setShowServerAdmin(false);
      setShowSettings(false);
      window.dispatchEvent(new PopStateEvent("popstate"));
    },
    [
      setAppMode,
      setProjectOverviewSection,
      setProjectOverviewWorktreeId,
      setSelectedProjectId,
      setShowArchivedStandaloneChats,
      setShowImporter,
      setShowProjectSettings,
      setShowServerAdmin,
      setShowSettings,
      setWorkspaceSelection,
    ],
  );
  const sidebarFileState = useSidebarFileState();
  const { explorerGraphRequest, setExplorerGraphRequest } = sidebarFileState;
  const [chatConsoleOpenChats, setChatConsoleOpenChats] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const setChatConsoleOpen = useCallback((chatId: string, open: boolean) => {
    setChatConsoleOpenChats((current) =>
      updateChatConsoleOpenChats(current, chatId, open),
    );
  }, []);
  const [agentInspectOpenChats, setAgentInspectOpenChats] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [projectTaskChatIds, setProjectTaskChatIds] = useState<
    ReadonlyMap<string, string>
  >(() => new Map());
  const setAgentInspectOpen = useCallback((chatId: string, open: boolean) => {
    setAgentInspectOpenChats((current) =>
      updateAgentInspectOpenChats(current, chatId, open),
    );
  }, []);
  const [workspaceDragError, setWorkspaceDragError] = useState<string | null>(
    null,
  );
  const [appToast, setAppToast] = useState<
    (AppToastInput & { id: string }) | null
  >(null);
  const showAppToast = useCallback((toast: AppToastInput) => {
    setAppToast({ ...toast, id: crypto.randomUUID() });
  }, []);
  const detachedDesktopPane = useDetachedDesktopPaneState();
  const selectedWorkspacePaneOwnedElsewhere = false;
  const tabLayout = {
    data: workspaceConnection.presentation.presentation?.layout,
    isSuccess: Boolean(workspaceConnection.presentation.presentation),
  };
  useEffect(() => {
    const error = workspaceConnectionError;
    if (error)
      showAppToast({
        title: "Workspace action failed",
        tone: "error",
        message: error instanceof Error ? error.message : String(error),
      });
  }, [workspaceConnectionError, showAppToast]);
  const {
    selectedBuiltInDefinitionId,
    selectedBrowserId,
    selectedChatId,
    selectedCodeTabId,
    selectedExplorerId,
    selectedProjectViewId,
    selectedTabKey,
    selectedTerminalId,
  } = projectWorkspaceSurfaceSelection(workspaceSelection, tabLayout.data);
  useWorkspaceLiveScopes({
    appMode,
    selectedChatId: selectedWorkspacePaneOwnedElsewhere ? null : selectedChatId,
    selectedProjectId,
    selectedStandaloneChatId,
  });
  const [folderProjectDialogOpen, setFolderProjectDialogOpen] = useState(false);
  const [folderProjectDialogMode, setFolderProjectDialogMode] =
    useState<FolderSourceMode>("create");
  const [commandBarOpen, setCommandBarOpen] = useState(false);
  const [runConfigurationEditorId, setRunConfigurationEditorId] = useState<
    string | "new" | null
  >(null);
  useEffect(() => setRunConfigurationEditorId(null), [selectedProjectId]);
  const [runPickerProject, setRunPickerProject] = useState<string | null>(null);
  const [backgroundProject, setBackgroundProject] = useState<string | null>(null);
  useEffect(() => {
    if (!selectedProjectId || !tabLayout.isSuccess) return;
    return scheduleWhenIdle(() => setBackgroundProject(selectedProjectId));
  }, [selectedProjectId, tabLayout.isSuccess]);
  const runControlsReady =
    Boolean(runConfigurationEditorId || selectedTerminalId) ||
    (selectedProjectId !== null &&
      (runPickerProject === selectedProjectId ||
        backgroundProject === selectedProjectId));
  const [showProjectOverview, setShowProjectOverview] = useState(false);
  useEffect(
    () => setShowProjectOverview(false),
    [selectedProjectId, selectedTabKey, showSettings, showProjectSettings],
  );
  const projectOverviewSelected =
    !showImporter &&
    !showSettings &&
    !showArchivedStandaloneChats &&
    !showServerAdmin &&
    !showProjectSettings &&
    (projectOverviewPopoutTarget !== null ||
      selectedBuiltInDefinitionId !== null);
  const activeProjectOverviewSection =
    projectOverviewPopoutTarget?.section ??
    (selectedBuiltInDefinitionId
      ? projectOverviewSectionForBuiltInDefinition(selectedBuiltInDefinitionId)
      : projectOverviewSection);
  useEffect(() => {
    if (
      !selectedProjectId ||
      !projectOverviewSelected ||
      activeProjectOverviewSection !== "tasks"
    )
      return;
    const receive = () => {
      const request = readAlertNavigation(selectedProjectId);
      if (!request?.task || !request.target.chatId) return;
      const chatId = request.target.chatId;
      setProjectTaskChatIds((current) => {
        if (current.get(selectedProjectId) === request.target.chatId)
          return current;
        const next = new Map(current);
        next.set(selectedProjectId, chatId);
        return next;
      });
    };
    const unsubscribe = subscribeAlertNavigation(receive);
    receive();
    return unsubscribe;
  }, [
    selectedProjectId,
    projectOverviewSelected,
    activeProjectOverviewSection,
  ]);
  const activeProjectTaskChatId =
    projectOverviewSelected &&
    activeProjectOverviewSection === "tasks" &&
    selectedProjectId
      ? (projectTaskChatIds.get(selectedProjectId) ?? null)
      : null;
  useAppLiveScope(
    activeProjectTaskChatId
      ? { kind: "chat", chatId: activeProjectTaskChatId }
      : null,
  );
  const [activeProjectWorkspaceId, setActiveProjectWorkspaceId] = useState<
    string | null
  >(() => window.localStorage.getItem(activeProjectWorkspaceStorageKey));
  const [showCustomizations, setShowCustomizations] = useState(false);
  const [chatRelocationOpen, setChatRelocationOpen] = useState(false);
  const {
    desktopSidebarDrawerOpen,
    setDesktopSidebarDrawerOpen,
    setSidebarCollapsed,
    setSidebarResizing,
    setSidebarWidth,
    sidebarCollapsed,
    sidebarRef,
    sidebarResizeBodyStyleRef,
    sidebarResizeLeftRef,
    sidebarResizePointerIdRef,
    sidebarResizeStartWidthRef,
    sidebarResizing,
    sidebarWidth,
    sidebarWidthRef,
  } = useShellChromeState({ desktopSidebarDrawer });
  const [gitHistoryHeader, setGitHistoryHeader] =
    useState<GitHistoryHeaderState | null>(null);
  const [explorerHeader, setExplorerHeader] =
    useState<ExplorerHeaderState | null>(null);
  const [codeHeader, setCodeHeader] = useState<CodeHeaderState | null>(null);
  const desktopPopoutStatus = useDesktopPopoutStatusState();
  const { popoutError, popoutPending, setPopoutError } = desktopPopoutStatus;
  useWorkspaceWindowRecovery(workspaceConnection.connection, (error) =>
    setPopoutError(errorText(error)),
  );
  const {
    stagedExplorerTransfers,
    stagedCodeTransfers,
    stagedTerminalTransfers,
    incomingTerminalViews,
    incomingExplorerViews,
    incomingFileDocumentViews,
    incomingCodeViews,
    incomingBrowserViews,
    incomingChatViews,
    incomingRemoteDesktopViews,
  } = useWorkspaceEditorTransfer({
    connection: workspaceConnection.connection,
    target: popoutTarget,
    onError: (error) => setPopoutError(errorText(error)),
  });
  const [
    terminalCommandPaletteTerminalId,
    setTerminalCommandPaletteTerminalId,
  ] = useState<string | null>(null);
  const [terminalServiceTerminalId, setTerminalServiceTerminalId] = useState<
    string | null
  >(null);
  const [pendingTerminalInputs, setPendingTerminalInputs] = useState<
    Array<{
      data: string;
      id: string;
      terminalId: string;
    }>
  >([]);
  const explorerLifecycle = useExplorerLifecycleRefs();
  const { explorerLifecycleRef, sidebarExplorerCreationKeyRef } =
    explorerLifecycle;
  const pinSurfaceViewMutation = useProjectSurfacePin(ownedWorkspace, (error) =>
    setPopoutError(errorText(error)),
  );
  const { closeSurfaceViewMutation } = useProjectSurfaceViewOperations({
    workspace: ownedWorkspace,
    beforeClose: async (surface) => {
      const actions =
        surface.kind === "explorer"
          ? explorerLifecycleRef.current.get(surface.tabId)
          : surface.kind === "file"
            ? explorerLifecycleRef.current.get(surface.tabKey)
            : undefined;
      await actions?.prepareClose();
      return actions?.closeCommitted
        ? () => actions.closeCommitted!()
        : undefined;
    },
    onCloseCleanupError: (error) => setPopoutError(errorText(error)),
    onCloseError: (surface) => {
      if (surface.kind === "explorer") {
        explorerLifecycleRef.current.get(surface.tabId)?.cancelClose();
      } else if (surface.kind === "file") {
        explorerLifecycleRef.current.get(surface.tabKey)?.cancelClose();
      }
    },
    queryClient,
    surfaceClose: projectSurfaceClose,
  });
  const [worktreeCreateTarget, setWorktreeCreateTarget] =
    useState<WorktreeBindingTarget | null>(null);
  const [worktreeActionError, setWorktreeActionError] = useState<string | null>(
    null,
  );
  const { codeAppearance, proModeActive, setCodeAppearance, setProModeActive } =
    useShellAppearanceState();
  const pinDirtyOwnedFile = useCallback(
    (viewOrResourceId: string) => {
      const controller = workspaceConnection.connection?.controller;
      if (!controller) return;
      const view = controller
        .getSnapshot()
        .projected.windows.flatMap((window) => window.panes)
        .flatMap((pane) => pane.tabs)
        .find((tab) => tab.id === viewOrResourceId);
      const resourceId =
        view?.resource.kind === "entity" &&
        view.resource.definitionId === "project.file"
          ? view.resource.resourceId
          : viewOrResourceId;
      void controller
        .pinFilePreviews(resourceId)
        .catch(setWorkspaceConnectionError);
    },
    [workspaceConnection.connection],
  );
  const [fileLifecycleRevision, setFileLifecycleRevision] = useState(0);
  const fileLifecycleRegistered = useCallback(() => {
    setFileLifecycleRevision((revision) => revision + 1);
  }, []);
  const { handleExplorerChanged, handleExplorerLifecycleChange } =
    useExplorerLifecycleRegistration({
      lifecycle: explorerLifecycle,
      queryClient,
      onDirtyFile: pinDirtyOwnedFile,
      onRegistered: fileLifecycleRegistered,
    });

  const {
    closeProjectTask,
    openCreatedProject,
    openCreatedTab,
    openOrFocusSurface,
    openProjectCreateSource,
    openProjectSettings,
    openProjectTask,
    openTunnelOwner,
  } = createShellProjectNavigationCommands({
    workspace: ownedWorkspace,
    compactShell,
    getActiveProjectWorkspaceId: () => activeProjectWorkspace?.id ?? null,
    navigation: {
      setAppMode,
      setProjectOverviewSection,
      setProjectSettingsSection,
      setSelectedProjectId,
      setShowImporter,
      setShowProjectSettings,
      setShowServerAdmin,
      setShowSettings,
    },
    persistAppDestination: (patch) => persistAppDestination(patch),
    queryClient,
    setCreatedRepositoryOnboarding,
    setDesktopSidebarDrawerOpen,
    setFolderProjectDialogMode,
    setFolderProjectDialogOpen,
    setPendingSurfaceSelection: setPendingSurfaceSelectionWithOpenCancellation,
    setProjectTaskChatIds,
    surfaceOpenRequestRef,
    setWorkspaceSelection,
  });
  const newProjectToolSurface = useProjectToolSurfaceCreationOperation({
    ownedPlacement: true,
    openCreatedTab,
    queryClient,
  });
  const councilAvailable = bootstrap.data?.capabilities.council === true;
  const councilWorkspace = useCouncilWorkspace(
    councilAvailable && appMode === "council",
    workers.data,
  );
  useCouncilHistoryLink(
    councilAvailable && !isPopout,
    councilWorkspace.openHistory,
    councilWorkspace.openPeer,
    councilWorkspace.closePeer,
    councilWorkspace.select,
    setAppMode,
  );
  useCouncilProjectSourceLink({
    enabled: councilAvailable && !isPopout,
    workspaceProjectId:
      ownedWorkspace?.controller.getSnapshot().authoritative.projectId ?? null,
    selectProject: setSelectedProjectId,
    openCreatedTab,
    openProjectTask,
  });
  useEffect(() => {
    if (appMode === "council" && bootstrap.isSuccess && !councilAvailable) {
      setAppMode("chat");
    }
  }, [appMode, bootstrap.isSuccess, councilAvailable, setAppMode]);
  const persistAppDestination = useAppDestinationPersistence({
    destinationWriteRef,
    queryClient,
  });
  const saveSidebarWidth = useSidebarWidthPersistence(queryClient);
  const projectInventory = useProjectInventory({
    appMode,
    archiveVisible: showArchivedStandaloneChats,
    backgroundReady: accountBackgroundReady,
    detailNeeded:
      showProjectSettings ||
      showProjectOverview ||
      projectOverviewSelected ||
      Boolean(selectedProjectViewId || explorerFileTarget) ||
      (selectedProjectId !== null && backgroundProject === selectedProjectId),
    foundation: applicationInventory,
    isPopout,
    projectResourcesLive,
    selectedProjectId,
    selectedStandaloneChatId,
    startupProjectId:
      !isPopout &&
      !gitHistoryTarget &&
      startupDestination?.lastAppMode === "ide" &&
      (appMode === null ||
        selectedProjectId === startupDestination.lastIdeProjectId)
        ? startupDestination.lastIdeProjectId
        : null,
  });
  const {
    archivedStandaloneChats,
    catalogProject,
    folderSetupJobs,
    projectSetupJobs,
    projects,
    projectWorkspaces,
    selectedProject,
    selectedStandaloneChat,
    standaloneChatCreationAvailable,
    standaloneChatCreationUnavailableReason,
    standaloneChatWorkerAvailable,
    standaloneChats,
    startupChat,
    startupProject,
    resumedDirectory,
  } = projectInventory;
  const { createWorkspaceMutation, retryLongPathSetupMutation } =
    useProjectSetupOperations({
      activeProjectWorkspaceStorageKey,
      queryClient,
      setActiveProjectWorkspaceId,
      setDismissedLongPathFailure,
      setSelectedProjectId,
      setShowArchivedStandaloneChats,
      setShowImporter,
      setShowProjectSettings,
      setShowServerAdmin,
      setShowSettings,
      setWorkspaceSelection,
    });
  const projectWorkspaceResources = useProjectWorkspaceResources({
    tabLayout,
    activeProjectOverviewSection: showProjectOverview
      ? "overview"
      : activeProjectOverviewSection,
    projectOverviewSelected: projectOverviewSelected || showProjectOverview,
    needsExplorer:
      Boolean(explorerFileTarget) ||
      (bootstrap.isSuccess &&
        bootstrap.data.capabilities.projectDirectoryReads !== true &&
        projectSidebarPage === "files"),
    needsProjectViews:
      Boolean(selectedProjectViewId) ||
      (workspaceSelection.destination === "overview" &&
        !["overview", "tasks", "alerts"].includes(projectOverviewSection)),
    needsTerminal: chatConsoleOpenChats.size > 0,
    runControlsReady,
    liveStatus,
    projects: projects.data,
    queryClient,
    selectedProject,
    selectedProjectId,
    selectedProjectViewId,
  });
  const {
    browsers,
    chats,
    codeTabs,
    explorers,
    projectTokenUsage,
    projectViews,
    remoteDesktop,
    repositoryStats,
    runConfigurationRuntimes,
    runConfigurations,
    terminals,
    worktreePlacements,
    worktrees,
  } = projectWorkspaceResources;
  const unavailableDetachedPaneIds = useMemo(
    () =>
      new Set(
        (tabLayout.data?.panes ?? [])
          .filter(
            ({ id }) =>
              !ownedWorkspace &&
              desktopRuntime &&
              !isPopout &&
              (detachedDesktopPane.claims.has(id) ||
                !detachedDesktopPane.inspectedPaneIds.has(id)),
          )
          .map(({ id }) => id),
      ),
    [
      desktopRuntime,
      detachedDesktopPane.claims,
      detachedDesktopPane.inspectedPaneIds,
      isPopout,
      ownedWorkspace?.controller,
      tabLayout.data?.panes,
    ],
  );
  const newChat = useProjectChatCreationOperation({
    ownedPlacement: true,
    openCreatedTab,
    queryClient,
    randomAgentNames: settings.data?.preferences.randomAgentNames ?? false,
    resources: projectWorkspaceResources,
  });
  const {
    archiveStandaloneChat,
    forkStandaloneChat,
    newStandaloneChat,
    permanentlyDeleteStandaloneChat,
    renameStandaloneChat,
    restoreStandaloneChat,
  } = useStandaloneChatOperations({
    bootstrap,
    persistAppDestination,
    queryClient,
    randomAgentNames: settings.data?.preferences.randomAgentNames ?? false,
    selectedStandaloneChatId,
    setSelectedStandaloneChatId,
    setShowArchivedStandaloneChats,
    standaloneChats,
    standaloneChatWorkerAvailable,
  });
  const newTask = useProjectTaskCreationOperation({
    openProjectTask,
    queryClient,
  });
  const newTerminal = useTerminalCreationOperation({
    ownedPlacement: true,
    defaultPlacement: () => {
      const placement = surfaceOsFilePlacement(
        selectedSurface,
        remoteDesktop.data,
      );
      if (placement === null)
        throw new Error(
          "The selected surface's file destination is unavailable.",
        );
      return {
        ...placement,
        projectId: selectedSurface?.projectId,
        worktreeId:
          surfaceWorktreeId(selectedSurface, remoteDesktop.data) ?? undefined,
      };
    },
    openCreatedTab,
    queryClient,
    setPendingTerminalInputs,
  });
  const appActionView = isPopout
    ? "popout"
    : showSettings || showServerAdmin
      ? "global"
      : showImporter || folderProjectDialogOpen
        ? "project-creation"
        : showProjectSettings
          ? "project-settings"
          : "project";
  const projectActionProjectId = projectIdForAppActionView(
    selectedProject?.id ?? null,
    appActionView,
  );
  const appActionContext = useMemo<AppActionContext>(
    () => ({
      pendingActionIds: new Set<AppActionId>([
        ...(newChat.isPending ? [APP_ACTION_IDS.newAgentChat] : []),
        ...(newTask.isPending ? [APP_ACTION_IDS.newTask] : []),
        ...(newTerminal.isPending ? [APP_ACTION_IDS.newTerminal] : []),
      ]),
      projectId: projectActionProjectId,
    }),
    [
      newChat.isPending,
      newTask.isPending,
      newTerminal.isPending,
      projectActionProjectId,
    ],
  );
  const executeAppAction = (actionId: AppActionId) => {
    const projectId = appActionContext.projectId;
    if (!projectId) return;
    if (actionId === APP_ACTION_IDS.newAgentChat) {
      newChat.mutate({ projectId });
    } else if (actionId === APP_ACTION_IDS.newTask) {
      newTask.mutate(
        { projectId },
        {
          onError: (error) =>
            showAppToast({
              title: "Could not create task",
              tone: "error",
              message: errorText(error),
            }),
        },
      );
    } else if (actionId === APP_ACTION_IDS.newTerminal) {
      newTerminal.mutate({ projectId });
    }
  };
  useAppActions({
    context: appActionContext,
    runtime: isPopout
      ? "disabled"
      : desktopRuntime && isMacosDesktopRuntime()
        ? "desktop"
        : "browser",
    onAction: executeAppAction,
  });
  const openChatConsole = useChatConsoleOperation({
    queryClient,
    setChatConsoleOpen,
  });
  const { newExplorer, newGraphExplorer } = useExplorerCreationOperations({
    ownedPlacement: true,
    openCreatedTab,
    queryClient,
    setExplorerGraphRequest,
    setPopoutError,
  });
  const { createSidebarExplorerMutation } = useSidebarExplorerMutations({
    queryClient,
  });
  const openSidebarOwnedFile = async (
    explorer: SidebarFileLocation,
    path: string,
    preview: boolean,
    viewer?: string | null,
  ) => {
    if (!ownedWorkspace) throw new Error("Workspace connection is not ready.");
    await openOwnedFile({
      ...ownedWorkspace,
      queryClient,
      projectId: explorer.projectId,
      worktreeId: explorer.worktreeId,
      ...(explorer.cantripOsBindingId
        ? {
            cantripOsBindingId: explorer.cantripOsBindingId,
            cantripOsRuntimeGeneration: explorer.cantripOsRuntimeGeneration,
            workerId: explorer.activeWorkerId,
          }
        : {}),
      path,
      preview,
      viewer,
      reservePreview: (resourceId) =>
        explorerLifecycleRef.current
          .get(resourceId)
          ?.reservePreviewReplacement?.() ?? null,
    });
  };
  const pinSidebarFileMutation = useMutation({
    mutationFn: ({
      explorer,
      path,
    }: {
      explorer: SidebarFileLocation;
      path: string;
    }) => openSidebarOwnedFile(explorer, path, false),
  });
  const { newBrowser, newCodeTab } = useBrowserCodeViewCreationOperations({
    ownedPlacement: true,
    openCreatedTab,
    queryClient,
  });
  const {
    bindWorktreeMutation,
    createWorktreeMutation,
    prepareExplorerRebind,
    requestBindWorktree,
  } = useWorktreeOperations({
    explorerLifecycleRef,
    queryClient,
    setWorktreeActionError,
  });
  const openProjectNavigatorSurface = useCallback(
    (projectId: string, surfaceRef: Parameters<typeof openOrFocusSurface>[1]) =>
      openOrFocusSurface(
        projectId,
        surfaceRef,
        preferredProjectCenterPaneId(
          tabLayout.data?.projectId === projectId ? tabLayout.data : null,
          workspaceSelection.focusedPaneId,
        ),
      ),
    [openOrFocusSurface, tabLayout.data, workspaceSelection.focusedPaneId],
  );
  const openProjectBuiltinSurface = useCallback(
    (projectId: string, section: "overview" | "tasks" | "alerts") =>
      openProjectNavigatorSurface(
        projectId,
        projectBuiltInSurfaceResourceRef(
          projectBuiltInDefinitionForSection(section),
        ),
      ),
    [openProjectNavigatorSurface],
  );
  const openProjectToolSection = useCallback(
    (section: GitViewSection, worktreeId?: string) => {
      if (!selectedProjectId) return;
      newProjectToolSurface.mutate({
        kind: section,
        projectId: selectedProjectId,
        worktreeId,
      });
    },
    [newProjectToolSurface, selectedProjectId],
  );
  const newTasksSurface = useMutation({
    mutationFn: async ({
      projectId,
      paneId,
      targetRegion,
    }: {
      projectId: string;
      paneId?: string;
      targetRegion?: ProjectPaneRegion;
    }) => {
      closeProjectTask(projectId);
      const opened = await openOrFocusSurface(
        projectId,
        projectBuiltInSurfaceResourceRef("project.tasks"),
        paneId,
        targetRegion,
      );
      if (opened === false) throw new Error("Could not open the Tasks tab.");
    },
  });
  useProjectToolNavigationBridge({
    isPopout,
    selectedProjectId,
    selectedBuiltInDefinitionId,
    destination: workspaceSelection.destination,
    section: projectOverviewSection,
    worktreeId: projectOverviewWorktreeId,
    layout: tabLayout.data,
    layoutReady: tabLayout.isSuccess,
    views: projectViews.data,
    viewsReady: projectViews.isSuccess,
    openBuiltInSurface: openProjectBuiltinSurface,
    openSurface: (projectId, surfaceRef) =>
      openOrFocusSurface(projectId, surfaceRef, undefined, undefined, {
        revealDock: true,
      }),
    createSurface: newProjectToolSurface.mutate,
  });
  const newRemoteDesktop = useRemoteDesktopCreationOperation({
    ownedPlacement: true,
    openCreatedTab,
    queryClient,
  });
  const {
    acknowledgeSelectedChatCompletion,
    forkChatMutation,
    renameChatMutation,
  } = useChatRenameAndForkOperations({
    openCreatedTab,
    queryClient,
    selectedProjectId,
  });
  const acknowledgeSelectedStandaloneChatCompletion =
    useStandaloneChatCompletionOperation(queryClient);
  const deleteChatMutation = useChatDeleteOperation({
    queryClient,
    selectedProjectId,
    setChatConsoleOpen,
    setProjectTaskChatIds,
    surfaceClose: projectSurfaceClose,
  });
  const {
    deleteTerminalMutation,
    renameTerminalMutation,
    stopAndDeleteRunTerminalMutation,
  } = useTerminalSurfaceOperations({
    queryClient,
    selectedProjectId,
    setPendingTerminalInputs,
    setTerminalServiceTerminalId,
    surfaceClose: projectSurfaceClose,
    terminalServiceTerminalId,
  });
  const {
    deleteExplorerMutation,
    renameExplorerMutation,
    requestDeleteExplorer,
  } = useExplorerSurfaceOperations({
    explorerLifecycleRef,
    queryClient,
    selectedProjectId,
    surfaceClose: projectSurfaceClose,
  });
  const { deleteBrowserMutation, updateBrowserMutation } =
    useBrowserSurfaceOperations({
      queryClient,
      selectedProjectId,
      surfaceClose: projectSurfaceClose,
    });
  const { deleteCodeTabMutation, updateCodeTabMutation } =
    useCodeSurfaceOperations({
      queryClient,
      selectedProjectId,
      surfaceClose: projectSurfaceClose,
    });
  const { deleteProjectViewMutation, renameProjectViewMutation } =
    useProjectViewSurfaceOperations({
      queryClient,
      selectedProjectId,
      surfaceClose: projectSurfaceClose,
    });
  const {
    removeProjectMutation,
    reorderProjectsMutation,
    retryFolderSetupMutation,
  } = useProjectListOperations({
    pendingSurfaceSelection,
    queryClient,
    selectedProjectId,
    setPendingSurfaceSelection: setPendingSurfaceSelectionWithOpenCancellation,
    setSelectedProjectId,
    setShowProjectSettings,
    setWorkspaceSelection,
    showProjectSettings,
    workspaceSelection,
  });
  const { dockPresentationMutation, renamePaneMutation, tabLayoutMutation } =
    useTabLayoutOperations({
      workspace: ownedWorkspace,
      queryClient,
      setWorkspaceDragError,
    });

  const onlineWorker = workers.data?.find((worker) => worker.online) ?? null;
  const { activeProjectWorkspace, visibleProjects } = useActiveProjectWorkspace(
    {
      activeProjectWorkspaceId,
      inventory: { projects, projectWorkspaces },
    },
  );
  const selectedProjectSetupJob = selectedProject
    ? projectSetupJobs.get(selectedProject.id)
    : undefined;
  const selectedLongPathSetupJob = isWindowsLongPathSetupFailure(
    selectedProjectSetupJob,
  )
    ? selectedProjectSetupJob
    : undefined;
  const selectedLongPathFailure = selectedLongPathSetupJob
    ? projectSetupFailureKey(selectedLongPathSetupJob)
    : null;
  const selectedProjectWorkerId = projectOwningWorkerId(
    selectedProject,
    selectedProjectSetupJob,
  );
  const selectedFolderSetupJob = selectedProject
    ? folderSetupJobs.get(selectedProject.id)
    : undefined;
  const selectedFolderSetupNeedsAttention = Boolean(
    selectedProject?.originKind === "managed-folder" &&
    (selectedProject.setupStatus === "failed" ||
      selectedFolderSetupJob?.state === "blocked" ||
      selectedFolderSetupJob?.state === "failed"),
  );
  const { compactManagedHeader, mobileProjectSelectorOpen } =
    mobileProjectShellModel({
      appMode,
      compactShell,
      projectOverviewSelected,
      selectedProject: Boolean(selectedProject),
      selectedProjectId,
      showArchivedStandaloneChats,
      showImporter,
      showProjectSettings,
      showServerAdmin,
      showSettings,
    });
  const { displayTerminals, projectSurfaceIndex, selectedSurface } =
    useProjectSurfaceSelection({
      ownership:
        workspaceConnection.controllerState && ownedWorkspace
          ? {
              layout: workspaceConnection.controllerState.projected,
              windowId: ownedWorkspace.windowId,
            }
          : undefined,
      omittedTabKeys: projectSurfaceClose.pendingTabKeys,
      resources: projectWorkspaceResources,
      startupChat,
      selectedTabKey,
    });
  const legacyDocumentMigration = useLegacyDocumentMigration({
    workspace: ownedWorkspace,
    explorers: explorers.data,
    lifecycles: explorerLifecycleRef.current,
    lifecycleRevision: fileLifecycleRevision,
    queryClient,
  });
  const sidebarFileReveal = useSidebarFileReveal(
    selectedProjectId,
    selectedSurface?.tabKey,
    () => {
      setProjectSidebarPage("files");
      setSidebarCollapsed(false);
      setDesktopSidebarDrawerOpen(true);
    },
  );
  const directDirectoryReads =
    bootstrap.data?.capabilities.projectDirectoryReads === true;
  const sidebarExplorerModel = useSidebarExplorerModel({
    directDirectoryReads,
    directoryPlacements: directDirectoryReads
      ? worktreePlacements.data
      : undefined,
    remoteDesktop: remoteDesktop.data,
    revealedWorktreeId: sidebarFileReveal?.worktreeId,
    unavailablePaneIds: unavailableDetachedPaneIds,
    environment: {
      explorerFileTarget,
      popoutTarget,
      projectOverviewPopoutTarget,
    },
    explorers: explorers.data,
    openCreatedTab,
    selectedProjectId,
    selectedSurface,
    startupChat: workspaceConnection.loading ? startupChat : null,
    tabLayout: tabLayout.data,
    worktrees: worktrees.data,
  });
  const {
    directoryTarget: sidebarDirectoryTarget,
    openCreatedTabRef,
    openExplorerIds,
    openExplorers,
    selectedProjectIdRef,
    sidebarDesiredWorktreeId,
    sidebarExplorer,
    sidebarFileDestinationError,
  } = sidebarExplorerModel;
  const worktreeStatuses = useSelectedWorktreeStatuses({
    detailsVisible: Boolean(
      gitHistoryTarget ||
      chatRelocationOpen ||
      selectedSurface?.kind === "history" ||
      selectedSurface?.kind === "graph" ||
      selectedSurface?.kind === "explorer" ||
      (projectOverviewSelected &&
        (activeProjectOverviewSection === "history" ||
          activeProjectOverviewSection === "graph")),
    ),
    liveStatus,
    worktrees: worktreePlacements.data ?? worktrees.data,
    selectedWorktreeId: sidebarDesiredWorktreeId ?? null,
    workers: workers.data,
  });

  const {
    getSidebarFileExplorer,
    onlineWorkerIds,
    sidebarExplorerCreationInput,
    sidebarExplorerCreationKey,
    sidebarFileWorkerId,
    sidebarFileWorkerOnline,
  } = useSidebarExplorerProvisioning({
    directDirectoryReads,
    visible: projectSidebarPage === "files",
    explorers: explorers.data,
    explorersIsSuccess: explorers.isSuccess,
    isPopout,
    lifecycle: explorerLifecycle,
    model: sidebarExplorerModel,
    mutations: { createSidebarExplorerMutation },
    queryClient,
    selectedProject,
    selectedProjectId,
    selectedProjectWorkerId,
    tabLayoutIsSuccess: tabLayout.isSuccess,
    workers: workers.data,
  });
  const projectSurfaces = useMemo(
    () => [...projectSurfaceIndex.byTabKey.values()],
    [projectSurfaceIndex],
  );
  const mobileNavigationSurfaces = useMemo(
    () => mobileProjectSurfaces(projectSurfaces),
    [projectSurfaces],
  );
  const {
    orderedProjectSurfaces: projectInventorySurfaces,
    selectedPaneSurfaces,
    selectedPane,
  } = workspacePaneSelection({
    projectSurfaceIndex,
    tabLayout: tabLayout.data,
    workspaceSelection,
  });
  const selectedProjectView =
    selectedSurface?.kind === "history" ||
    selectedSurface?.kind === "graph" ||
    selectedSurface?.kind === "issues" ||
    selectedSurface?.kind === "prs" ||
    selectedSurface?.kind === "actions" ||
    selectedSurface?.kind === "remote-desktop"
      ? selectedSurface.entity
      : undefined;
  const selectedBuiltInSurface =
    selectedSurface?.kind === "builtin" ? selectedSurface : undefined;
  const gitHistoryProject =
    selectedProject?.capabilities.git &&
    selectedProjectView &&
    selectedProjectView.kind !== "remote-desktop"
      ? selectedProject
      : undefined;
  const projectOverviewGitSection: GitViewSection | null =
    activeProjectOverviewSection === "overview" ||
    activeProjectOverviewSection === "tasks" ||
    activeProjectOverviewSection === "alerts"
      ? null
      : activeProjectOverviewSection;
  const projectOverviewGitProject =
    projectOverviewSelected &&
    projectOverviewGitSection &&
    selectedProject?.capabilities.git
      ? selectedProject
      : undefined;
  const displayedGitProject = gitHistoryProject ?? projectOverviewGitProject;
  const selectedProjectToolUnavailable = Boolean(
    selectedBuiltInSurface &&
    selectedProject &&
    !projectBuiltInSurfaceAvailable(
      selectedBuiltInSurface.entity.definitionId,
      selectedProject.capabilities,
    ),
  );
  const preferredProjectToolWorktreeId =
    selectedBuiltInSurface?.entity.worktreeId ?? projectOverviewWorktreeId;
  const resolvedProjectOverviewWorktreeId = (worktrees.data ?? []).some(
    ({ id }) => id === preferredProjectToolWorktreeId,
  )
    ? preferredProjectToolWorktreeId
    : (worktrees.data?.find(({ isPrimary }) => isPrimary)?.id ??
      worktrees.data?.[0]?.id ??
      null);
  const selectedChat =
    selectedSurface?.kind === "chat" ? selectedSurface.entity : undefined;
  const [observedResumeDirectory, setObservedResumeDirectory] =
    useState<ObservedResumeDirectory | null>(null);
  const resumeDirectoryData =
    sidebarDirectoryTarget &&
    resumedDirectory &&
    sameResumeDirectory(sidebarDirectoryTarget, resumedDirectory.target)
      ? resumedDirectory.data
      : undefined;
  const currentObservedDirectory =
    sidebarDirectoryTarget &&
    observedResumeDirectory &&
    sameResumeDirectory(sidebarDirectoryTarget, observedResumeDirectory.target)
      ? observedResumeDirectory
      : null;
  useProjectResumeRecorder({
    project: appMode === "ide" && !isPopout ? catalogProject : undefined,
    chatId:
      selectedChat && !selectedWorkspacePaneOwnedElsewhere ? selectedChat.id : null,
    directory:
      currentObservedDirectory ?? (resumeDirectoryData ? resumedDirectory : null),
  });
  useEffect(() => {
    if (
      selectedProjectId &&
      appMode === "ide" &&
      !isPopout &&
      !selectedWorkspacePaneOwnedElsewhere &&
      selectedChat &&
      selectedChat.projectId === selectedProjectId
    )
      rememberStartupProjectChat(selectedProjectId, selectedChat.id);
  }, [
    appMode,
    isPopout,
    selectedChat,
    selectedProjectId,
    selectedWorkspacePaneOwnedElsewhere,
  ]);
  const activeProjectTaskChat = activeProjectTaskChatId
    ? chats.data?.find(({ id }) => id === activeProjectTaskChatId)
    : undefined;
  const activeChat = activeProjectTaskChat ?? selectedChat;
  const completionAcknowledgementAttemptRef = useRef<string | null>(null);
  useEffect(() => {
    completionAcknowledgementAttemptRef.current = null;
  }, [selectedChat?.id]);
  useEffect(() => {
    if (!selectedChat?.hasUnreadCompletion) {
      completionAcknowledgementAttemptRef.current = null;
      return;
    }
    const acknowledgeIfActive = () => {
      if (
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        completionAcknowledgementAttemptRef.current === selectedChat.id
      ) {
        return;
      }
      completionAcknowledgementAttemptRef.current = selectedChat.id;
      acknowledgeSelectedChatCompletion({
        chatId: selectedChat.id,
        projectId: selectedChat.projectId,
      });
    };
    acknowledgeIfActive();
    window.addEventListener("focus", acknowledgeIfActive);
    document.addEventListener("visibilitychange", acknowledgeIfActive);
    return () => {
      window.removeEventListener("focus", acknowledgeIfActive);
      document.removeEventListener("visibilitychange", acknowledgeIfActive);
    };
  }, [
    acknowledgeSelectedChatCompletion,
    selectedChat?.hasUnreadCompletion,
    selectedChat?.id,
    selectedChat?.projectId,
  ]);
  const standaloneCompletionAcknowledgementAttemptRef = useRef<string | null>(
    null,
  );
  useEffect(() => {
    standaloneCompletionAcknowledgementAttemptRef.current = null;
  }, [selectedStandaloneChat?.id]);
  useEffect(() => {
    if (appMode !== "chat" || !selectedStandaloneChat?.hasUnreadCompletion) {
      standaloneCompletionAcknowledgementAttemptRef.current = null;
      return;
    }
    const acknowledgeIfActive = () => {
      if (
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        standaloneCompletionAcknowledgementAttemptRef.current ===
          selectedStandaloneChat.id
      ) {
        return;
      }
      standaloneCompletionAcknowledgementAttemptRef.current =
        selectedStandaloneChat.id;
      acknowledgeSelectedStandaloneChatCompletion(selectedStandaloneChat.id);
    };
    acknowledgeIfActive();
    window.addEventListener("focus", acknowledgeIfActive);
    document.addEventListener("visibilitychange", acknowledgeIfActive);
    return () => {
      window.removeEventListener("focus", acknowledgeIfActive);
      document.removeEventListener("visibilitychange", acknowledgeIfActive);
    };
  }, [
    acknowledgeSelectedStandaloneChatCompletion,
    appMode,
    selectedStandaloneChat?.hasUnreadCompletion,
    selectedStandaloneChat?.id,
  ]);
  const selectedStandaloneTerminal =
    selectedSurface?.kind === "terminal" ? selectedSurface.entity : undefined;
  const linkedConsoleTerminal = chatConsoleTerminal(
    activeChat?.id,
    chatConsoleOpenChats,
    terminals.data,
  );
  const selectedTerminal = selectedStandaloneTerminal ?? linkedConsoleTerminal;
  const linkedConsoleChat = linkedConsoleTerminal ? activeChat : undefined;
  const ownedTerminals = useMemo(() => {
    const owned = new Map<string, TerminalSummary>();
    for (const surface of projectSurfaces) {
      if (
        surface.kind === "terminal" &&
        surface.entity.kind !== "run-configuration"
      ) {
        owned.set(surface.entity.id, surface.entity);
      }
    }
    for (const terminal of terminals.data ?? []) {
      if (
        terminal.linkedChatId &&
        chatConsoleOpenChats.has(terminal.linkedChatId)
      ) {
        owned.set(terminal.id, terminal);
      }
    }
    return [...owned.values()];
  }, [chatConsoleOpenChats, projectSurfaces, terminals.data]);
  const selectedRunRuntime: RunConfigurationRuntime | null = selectedTerminal
    ? runtimeForRunTerminal(
        selectedTerminal,
        runConfigurationRuntimes.data ?? [],
      )
    : null;
  const selectedRunDefinitionAvailable =
    selectedTerminal?.kind === "run-configuration" &&
    runConfigurations.isSuccess
      ? Boolean(
          runConfigurations.data.entries.some(
            (entry) =>
              entry.status === "ready" &&
              entry.id === selectedTerminal.runConfigurationId,
          ),
        )
      : null;
  const selectedRunTargetControl =
    selectedTerminal?.kind === "run-configuration" &&
    selectedTerminal.runConfigurationId &&
    workers.isSuccess &&
    worktrees.isSuccess
      ? runConfigurationTargetControlForIdentity({
          configurationId: selectedTerminal.runConfigurationId,
          inventory: runConfigurations.data,
          runtimes: runConfigurationRuntimes.data ?? [],
          workers: workers.data,
          worktreeId: selectedTerminal.worktreeId,
          worktrees: worktrees.data,
        })
      : null;
  const selectedRunTargetAvailabilityProblem =
    selectedTerminal?.kind !== "run-configuration"
      ? null
      : workers.isError
        ? `Could not load the target worker: ${errorText(workers.error)}`
        : worktrees.isError
          ? `Could not load the target worktree: ${errorText(worktrees.error)}`
          : workers.isSuccess &&
              worktrees.isSuccess &&
              !selectedRunTargetControl
            ? "The target worktree is unavailable."
            : null;
  const selectedRunLaunchAvailable =
    selectedTerminal?.kind !== "run-configuration"
      ? null
      : selectedRunDefinitionAvailable !== true
        ? selectedRunDefinitionAvailable
        : selectedRunTargetAvailabilityProblem
          ? false
          : !workers.isSuccess || !worktrees.isSuccess
            ? null
            : (selectedRunTargetControl?.available ?? false);
  const selectedRunLaunchProblem =
    selectedRunDefinitionAvailable === true
      ? (selectedRunTargetAvailabilityProblem ??
        selectedRunTargetControl?.reason ??
        null)
      : null;
  const selectedRunStopAvailable =
    selectedTerminal?.kind !== "run-configuration"
      ? null
      : selectedRunTargetAvailabilityProblem
        ? false
        : !workers.isSuccess || !worktrees.isSuccess
          ? null
          : (selectedRunTargetControl?.stopAvailable ?? false);
  const selectedRunStopProblem =
    selectedRunTargetAvailabilityProblem ??
    selectedRunTargetControl?.stopReason ??
    null;
  const selectedRunTargetLabel = selectedTerminal
    ? runTerminalTargetLabel(selectedTerminal, worktrees.data ?? [])
    : "Unavailable worktree";
  const openTerminalLink = (url: string) => {
    if (!selectedTerminal || !selectedPane) return;
    newBrowser.mutate({
      projectId: selectedTerminal.projectId,
      paneId: selectedPane.id,
      target: {
        kind: "worker",
        projectId: selectedTerminal.projectId,
        workerId: selectedTerminal.activeWorkerId,
      },
      title: terminalLinkBrowserTitle(url),
      url,
    });
  };
  const openTerminalLinkExternally = (url: string) => {
    void openExternalUrl(url).catch((error: unknown) =>
      setPopoutError(errorText(error)),
    );
  };
  const chatRelocations = useQuery({
    enabled: Boolean(
      activeChat &&
      selectedProject?.capabilities.relocation &&
      bootstrap.data?.capabilities.workerSwitching,
    ),
    queryFn: () => getChatRelocations(activeChat!.id),
    queryKey: ["chat-relocation-jobs", activeChat?.id],
    refetchInterval: (query) =>
      projectResourcesLive
        ? false
        : query.state.data?.some((job) => isChatRelocationActive(job))
          ? 2_000
          : 10_000,
    retry: false,
  });
  const activeRelocation = activeChatRelocationJob(chatRelocations.data ?? []);
  const latestRelocation = latestChatRelocationJob(chatRelocations.data ?? []);
  const currentRelocation = activeRelocation ?? latestRelocation;
  const selectedExplorer =
    selectedSurface?.kind === "explorer" ? selectedSurface.entity : undefined;
  const selectedFileDocument =
    selectedSurface?.kind === "file" ? selectedSurface.entity : undefined;
  const selectedBrowser =
    selectedSurface?.kind === "browser" ? selectedSurface.entity : undefined;
  const selectedCodeTab =
    selectedSurface?.kind === "code" ? selectedSurface.entity : undefined;
  const visibleWorkerObservationDemands = useMemo(() => {
    const visibleWorktreeIds = new Set(
      [
        sidebarExplorer?.worktreeId,
        selectedExplorer?.worktreeId,
        selectedFileDocument?.worktreeId,
        selectedTerminal?.worktreeId,
        selectedCodeTab?.worktreeId,
        selectedProjectView?.worktreeId,
        projectOverviewSelected ? resolvedProjectOverviewWorktreeId : null,
      ].filter((worktreeId): worktreeId is string => Boolean(worktreeId)),
    );
    return workspaceWorkerObservationDemands({
      projectBroadWorkerIds: [
        selectedProjectWorkerId,
        selectedTerminal?.activeWorkerId,
        selectedCodeTab?.activeWorkerId,
        ...ownedTerminals.map((terminal) => terminal.activeWorkerId),
        ...(worktrees.data ?? [])
          .filter((worktree) => visibleWorktreeIds.has(worktree.id))
          .map((worktree) => worktree.workerId),
      ],
      projectChatWorkerId: activeChat?.activeWorkerId,
      projectFilesystemWorkerIds: [
        sidebarExplorer?.activeWorkerId,
        sidebarFileWorkerId,
        selectedExplorer?.activeWorkerId,
        selectedFileDocument?.workerId,
      ],
      projectVisible:
        appMode === "ide" &&
        (appActionView === "project" || appActionView === "popout"),
      standaloneChatWorkerId:
        appMode === "chat" ? selectedStandaloneChat?.activeWorkerId : null,
    });
  }, [
    activeChat?.activeWorkerId,
    appActionView,
    appMode,
    projectOverviewSelected,
    ownedTerminals,
    resolvedProjectOverviewWorktreeId,
    selectedCodeTab?.activeWorkerId,
    selectedCodeTab?.worktreeId,
    selectedExplorer?.activeWorkerId,
    selectedExplorer?.worktreeId,
    selectedFileDocument?.workerId,
    selectedFileDocument?.worktreeId,
    selectedProjectView?.worktreeId,
    selectedProjectWorkerId,
    selectedStandaloneChat?.activeWorkerId,
    selectedTerminal?.activeWorkerId,
    selectedTerminal?.worktreeId,
    sidebarExplorer?.activeWorkerId,
    sidebarExplorer?.worktreeId,
    sidebarFileWorkerId,
    worktrees.data,
  ]);
  useWorkerObservationDemands(visibleWorkerObservationDemands);
  const activeWorktreeTarget: WorktreeBindingTarget | null = activeChat
    ? {
        kind: "chat",
        projectId: activeChat.projectId,
        tabId: activeChat.id,
        mode: activeChat.worktreeMode,
      }
    : selectedTerminal && selectedTerminal.kind !== "run-configuration"
      ? {
          kind: "terminal",
          projectId: selectedTerminal.projectId,
          tabId: selectedTerminal.id,
        }
      : selectedExplorer
        ? {
            kind: "explorer",
            projectId: selectedExplorer.projectId,
            tabId: selectedExplorer.id,
          }
        : selectedCodeTab
          ? {
              kind: "code",
              projectId: selectedCodeTab.projectId,
              tabId: selectedCodeTab.id,
            }
          : selectedProjectView && selectedProjectView.kind !== "remote-desktop"
            ? {
                kind: "history",
                projectId: selectedProjectView.projectId,
                tabId: selectedProjectView.id,
              }
            : selectedBuiltInSurface &&
                selectedBuiltInSurface.entity.definitionId !==
                  "project.overview" &&
                selectedBuiltInSurface.entity.definitionId !==
                  "project.tasks" &&
                selectedBuiltInSurface.entity.definitionId !== "project.alerts"
              ? {
                  kind: "builtin",
                  projectId: selectedBuiltInSurface.projectId,
                  definitionId: selectedBuiltInSurface.entity.definitionId,
                }
              : null;
  const activeWorktreeId = selectedFileDocument
    ? selectedFileDocument.worktreeId
    : activeChat
      ? activeChat.activeWorktreeId
      : selectedTerminal
        ? selectedTerminal.worktreeId
        : selectedExplorer
          ? selectedExplorer.worktreeId
          : selectedCodeTab
            ? selectedCodeTab.worktreeId
            : selectedBuiltInSurface
              ? selectedBuiltInSurface.entity.worktreeId
              : selectedProjectView &&
                  selectedProjectView.kind !== "remote-desktop"
                ? selectedProjectView.worktreeId
                : null;
  const activeWorktree = worktrees.data?.find(
    (worktree) => worktree.id === activeWorktreeId,
  );
  const scriptCommandWorktreeId =
    appActionView === "project" ? activeWorktreeId : null;
  const runProjectScriptCommand = async (command: ScriptCommand) => {
    if (!selectedProject) {
      throw new Error("Select a project before running a project script.");
    }
    const currentSurface =
      appActionView === "project" ? (selectedSurface ?? null) : null;
    const destination = projectScriptCommandDestination({
      activeWorktreeId: scriptCommandWorktreeId,
      currentSurface,
      selectedTerminal:
        currentSurface?.kind === "terminal"
          ? selectedStandaloneTerminal?.kind === "run-configuration"
            ? null
            : (selectedStandaloneTerminal ?? null)
          : null,
    });
    const input = terminalCommandInput(command);
    if (destination.kind === "current-terminal") {
      setPendingTerminalInputs((current) => [
        ...current,
        {
          data: input,
          id: crypto.randomUUID(),
          terminalId: destination.terminalId,
        },
      ]);
      return;
    }
    await newTerminal.mutateAsync({
      initialInput: input,
      projectId: selectedProject.id,
      paneId: destination.paneId,
      worktreeId: destination.worktreeId,
    });
  };
  const selectedWorkerId =
    selectedProjectView?.kind === "remote-desktop"
      ? remoteDesktop.data?.workerId
      : (activeChat?.activeWorkerId ??
        selectedFileDocument?.workerId ??
        selectedCodeTab?.activeWorkerId ??
        selectedBrowser?.workerId ??
        activeWorktree?.workerId ??
        selectedProjectWorkerId);
  const selectedWorker = workers.data?.find(
    (worker) => worker.workerId === selectedWorkerId,
  );
  const activeExplorerHeader = explorerHeader;
  const explorerDisplayPath = selectedFileDocument
    ? `${activeWorktree?.displayPath ? `${activeWorktree.displayPath}/` : ""}${selectedFileDocument.path}`
    : selectedExplorer
      ? `${activeWorktree?.displayPath ?? selectedProject?.source?.displayPath ?? "Explorer"}${activeExplorerHeader?.directoryPath ? `/${activeExplorerHeader.directoryPath}` : ""}`
      : null;
  const bindChatWorktree = (
    chat: ChatSummary,
    worktreeId: string,
    mode = chat.worktreeMode,
  ) =>
    bindWorktreeMutation.mutate({
      target: {
        kind: "chat",
        projectId: chat.projectId,
        tabId: chat.id,
        mode: chat.worktreeMode,
      },
      worktreeId,
      mode,
    });
  const openChatTerminalHere = (chat: ChatSummary) =>
    newTerminal.mutate({
      projectId: chat.projectId,
      worktreeId: chat.activeWorktreeId,
    });
  const openChatExplorerHere = (chat: ChatSummary) =>
    newExplorer.mutate({
      projectId: chat.projectId,
      worktreeId: chat.activeWorktreeId,
    });
  const openChatHistoryHere = (chat: ChatSummary) =>
    newProjectToolSurface.mutate({
      kind: "history",
      projectId: chat.projectId,
      worktreeId: chat.activeWorktreeId,
    });
  const currentSurface = useMemo<{
    tabKey: string;
    title: string;
  } | null>(() => {
    if (
      showImporter ||
      showSettings ||
      showServerAdmin ||
      showProjectSettings
    ) {
      return null;
    }
    if (!selectedSurface) return null;
    return {
      tabKey: selectedSurface.tabKey,
      title:
        selectedSurface.kind === "chat" && linkedConsoleTerminal
          ? `${selectedSurface.title} · Codex console`
          : selectedSurface.title,
    };
  }, [
    linkedConsoleTerminal,
    selectedSurface,
    showImporter,
    showProjectSettings,
    showServerAdmin,
    showSettings,
  ]);
  const desktopPopout = useDesktopPopoutModel({
    detachOwnedPane: ownedWorkspace
      ? (paneId, title, tabId) =>
          detachWorkspaceEditors({
            ...ownedWorkspace,
            paneId,
            title,
            tabId,
            surfaces: projectSurfaceIndex.byTabKey,
            explorers: explorerLifecycleRef.current,
          })
      : undefined,
    activeProjectOverviewSection,
    currentSurface,
    desktopRuntime,
    detached: detachedDesktopPane,
    explorerLifecycleRef,
    isPopout,
    projectOverviewSelected,
    queryClient,
    resolvedProjectOverviewWorktreeId,
    selectedProject,
    selectedProjectId,
    selectedPaneId: selectedPane?.id ?? null,
    status: desktopPopoutStatus,
  });
  useWorkspaceWindowReturn({
    enabled: desktopRuntime && isPopout,
    source: ownedWorkspace
      ? {
          ...ownedWorkspace,
          surfaces: projectSurfaceIndex.byTabKey,
          explorers: explorerLifecycleRef.current,
        }
      : null,
    onError: (error) => setPopoutError(errorText(error)),
  });
  const {
    activePopout,
    activeProjectOverviewPopout,
    selectedPaneOwnedElsewhere,
    paneOwnedElsewhere,
    popOutActiveView,
    popOutTab,
    popOutPane,
    popOutProjectOverviewView,
  } = desktopPopout;
  useEffect(() => {
    setChatRelocationOpen(false);
  }, [activeChat?.id]);
  useDesktopPopoutEffects({
    currentSurface,
    desktopRuntime,
    detached: detachedDesktopPane,
    isPopout,
    layoutPaneIds: tabLayout.data?.panes.map(({ id }) => id),
    model: desktopPopout,
    projectOverviewPopoutTarget,
    selectedProject,
  });
  const {
    beginSidebarResize,
    finishSidebarResize,
    moveSidebarResize,
    resizeSidebarWithKeyboard,
  } = useSidebarResizeController({
    configuredWidth: settings.data?.preferences.sidebarWidth,
    saveSidebarWidth,
    setSidebarResizing,
    setSidebarWidth,
    sidebarRef,
    sidebarResizeBodyStyleRef,
    sidebarResizeLeftRef,
    sidebarResizePointerIdRef,
    sidebarResizeStartWidthRef,
    sidebarWidthRef,
  });

  const showChatConsole = async (chat: ChatSummary) => {
    const inventory = await queryClient.fetchQuery({
      queryKey: ["terminals", chat.projectId],
      queryFn: () => getTerminals(chat.projectId),
      staleTime: 3_000,
    }).catch(() => undefined);
    const existing = inventory?.find(
      (terminal) => terminal.linkedChatId === chat.id,
    );
    if (existing) {
      setChatConsoleOpen(chat.id, true);
    } else {
      openChatConsole.mutate(chat.id);
    }
  };
  useShellAppearanceEffects({
    preferences: settings.data?.preferences,
    proModeActive,
    setCodeAppearance,
    setProModeActive,
  });

  useEffect(() => {
    if (!projectWorkspaces.data?.length) return;
    const resolved =
      projectWorkspaces.data.find(
        ({ id }) => id === activeProjectWorkspaceId,
      ) ??
      projectWorkspaces.data.find(({ isDefault }) => isDefault) ??
      projectWorkspaces.data[0]!;
    if (resolved.id === activeProjectWorkspaceId) return;
    setActiveProjectWorkspaceId(resolved.id);
    window.localStorage.setItem(activeProjectWorkspaceStorageKey, resolved.id);
  }, [
    activeProjectWorkspaceId,
    activeProjectWorkspaceStorageKey,
    projectWorkspaces.data,
  ]);

  useShellStartupNavigation({
    activeProjectWorkspaceStorageKey,
    isPopout,
    navigation: {
      setAppMode,
      setSelectedProjectId,
      setSelectedStandaloneChatId,
      startupNavigationResolvedRef,
    },
    popoutProjectId,
    projectWorkspaces,
    projects,
    selectedProjectId,
    setActiveProjectWorkspaceId,
    setPendingSurfaceSelection,
    setWorkspaceSelection,
    settings,
    standaloneChats,
    startupDestination,
    startupProject: startupProject.data,
  });

  useProjectSelectionReconciliation({
    compactShell,
    explorerFileTarget,
    navigation: {
      appMode,
      selectedProjectId,
      setSelectedProjectId,
      setShowImporter,
      setShowProjectSettings,
      setShowSettings,
      showServerAdmin,
      showSettings,
      startupNavigationResolvedRef,
    },
    projects: projects.data,
    setPendingSurfaceSelection,
    setWorkspaceSelection,
    visibleProjects,
  });

  useEffect(() => {
    if (!createdRepositoryOnboarding) return;
    const action = githubRepositoryOnboardingAction(
      createdRepositoryOnboarding.projectId,
      projects.data,
    );
    if (action === "wait") return;
    const { openInitialChat, projectId } = createdRepositoryOnboarding;
    setCreatedRepositoryOnboarding(null);
    if (action === "create-chat") {
      newChat.mutate({ open: openInitialChat, projectId });
    }
  }, [createdRepositoryOnboarding, projects.data]);

  useOrphanedDesktopPopoutEffect({
    isLayoutMutationPending: tabLayoutMutation.isPending,
    layout: tabLayout.data,
    layoutIsSuccess: tabLayout.isSuccess,
    popoutTarget,
    ownership:
      workspaceConnection.controllerState &&
      ownedWorkspace &&
      !workspaceConnection.controllerState.disposed
        ? {
            layout: workspaceConnection.controllerState.authoritative,
            windowId: ownedWorkspace.windowId,
          }
        : null,
  });

  const {
    closeCompactProject,
    openRootSettings,
    openServerAdmin,
    returnToCompactProjectOverview: returnToLegacyCompactProjectOverview,
    revealWorkspace,
    selectProjectFromCommandBar,
    selectProjectFromSidebar,
    selectProjectWorkspace,
    selectStandaloneChat,
    switchToChat,
    switchToIde,
  } = createShellNavigationCommands({
    activeProjectWorkspace,
    activeProjectWorkspaceStorageKey,
    compactShell,
    isPopout,
    navigation: {
      selectedProjectId,
      selectedStandaloneChatId,
      setAppMode,
      setProjectOverviewSection,
      setProjectOverviewWorktreeId,
      setSelectedProjectId,
      setSelectedStandaloneChatId,
      setSettingsSection,
      setShowArchivedStandaloneChats,
      setShowImporter,
      setShowProjectSettings,
      setShowServerAdmin,
      setShowSettings,
    },
    persistAppDestination,
    projects: projects.data,
    projectWorkspaces: projectWorkspaces.data,
    setActiveProjectWorkspaceId,
    setCommandBarOpen,
    setDesktopSidebarDrawerOpen,
    setFolderProjectDialogOpen,
    setPendingSurfaceSelection: setPendingSurfaceSelectionWithOpenCancellation,
    setWorkspaceSelection,
    settings: settings.data,
    visibleProjects,
  });
  const switchToCouncil =
    councilAvailable && !isPopout
      ? () => {
          revealWorkspace();
          setShowArchivedStandaloneChats(false);
          setCommandBarOpen(false);
          setFolderProjectDialogOpen(false);
          setAppMode("council");
        }
      : undefined;
  const chooseAppMode = switchToCouncil
    ? (mode: ShellAppMode) => {
        if (mode === "council") switchToCouncil();
        else if (mode === "ide") switchToIde();
        else switchToChat();
      }
    : undefined;
  const returnToCompactProjectOverview = () => {
    if (!selectedProjectId) {
      returnToLegacyCompactProjectOverview();
      return;
    }
    setDesktopSidebarDrawerOpen(false);
    setShowProjectOverview(true);
  };
  useShellClientControlNavigation({
    activeProjectWorkspace,
    activeProjectWorkspaceStorageKey,
    chats: chats.data,
    openCreatedTab,
    openOrFocusSurface,
    openProjectTask,
    projectWorkspaces: projectWorkspaces.data,
    projects: projects.data,
    queryClient,
    selectProjectFromCommandBar,
    showAppToast,
  });
  useCouncilNotifications({
    enabled:
      councilAvailable &&
      !isPopout &&
      (appMode === "council" || accountBackgroundReady),
    live: liveStatus === "live",
    onToast: showAppToast,
  });
  const selectTopTab = (tabKey: string) => {
    const layout = tabLayout.data;
    if (layout) {
      setWorkspaceSelection((current) =>
        selectWorkspaceTab(current, layout, tabKey),
      );
    } else if (selectedProjectId) {
      setPendingSurfaceSelection({ projectId: selectedProjectId, tabKey });
    }
    revealWorkspace();
  };
  const openRunTerminal = (
    terminalId: string,
    targetPaneId?: string,
    targetRegion: ProjectPaneRegion = "bottom",
    moveToBottom = false,
  ) => {
    const projectId = selectedProjectId;
    if (!projectId) return;
    return openOrFocusSurface(
      projectId,
      {
        kind: "entity",
        definitionId: "project.terminal",
        resourceId: terminalId,
      },
      targetPaneId,
      targetRegion,
      { revealDock: true, moveToTargetRegion: moveToBottom },
    );
  };
  const moveSurfaceToRegion = (
    surface: ProjectSurface,
    region: Extract<ProjectPaneRegion, "center" | "right" | "bottom">,
  ) => {
    const layout = tabLayout.data;
    if (!layout || tabLayoutMutation.isPending) return;
    const sourcePane = layout.panes.find(({ id }) => id === surface.paneId);
    if (!sourcePane || sourcePane.region === region) {
      selectTopTab(surface.tabKey);
      return;
    }
    const focusedPane = layout.panes.find(
      ({ id }) => id === workspaceSelection.focusedPaneId,
    );
    const targetPane =
      (region === "center" && focusedPane?.region === "center"
        ? focusedPane
        : undefined) ?? layout.panes.find((pane) => pane.region === region);
    setPendingSurfaceSelection({
      projectId: surface.projectId,
      tabKey: surface.tabKey,
    });
    tabLayoutMutation.mutate({
      command: {
        type: "move-member",
        tabKey: surface.tabKey,
        targetMemberPosition: targetPane?.members.length ?? 0,
        targetPaneId: targetPane?.id ?? null,
        ...(targetPane ? {} : { targetRegion: region }),
        ...(targetPane || region !== "center" ? {} : { targetPanePosition: 0 }),
      },
      projectId: surface.projectId,
    });
  };
  const { focusDetachedPane, selectPaneFromSidebar } =
    createDesktopPaneSelectionCommands({
      desktopRuntime,
      detached: detachedDesktopPane,
      isPopout,
      layout: tabLayout.data,
      model: desktopPopout,
      revealWorkspace,
      setPopoutError,
      setWorkspaceSelection,
    });
  const {
    createSidebarFolder,
    createSidebarFile,
    importSidebarFiles,
    deleteSidebarFileEntry,
    openSidebarFilePreview,
    openSidebarFileAs,
    openSidebarFilePreviewPath,
    openSidebarFolderGraph,
    openSidebarFolderNative,
    openSidebarRootNative,
    openSidebarFolderTerminal,
    pinSidebarFile,
    pinSidebarFilePath,
    renameSidebarFileEntry,
    retrySidebarFileTree,
  } = createSidebarExplorerCommands({
    openOwnedFile: (explorer, path, preview, viewer) =>
      viewer !== undefined
        ? openSidebarOwnedFile(explorer, path, false, viewer)
        : preview
          ? openSidebarOwnedFile(explorer, path, true)
          : pinSidebarFileMutation.mutateAsync({ explorer, path }),
    createSidebarExplorerMutation,
    explorers: explorers.data,
    lifecycle: explorerLifecycle,
    newGraphExplorer,
    newTerminal,
    projects: projects.data,
    queryClient,
    revealWorkspace,
    selectedPane,
    setDesktopSidebarDrawerOpen,
    setPopoutError,
    sidebarExplorerCreationInput,
    sidebarExplorerCreationKey,
    tabLayout: tabLayout.data,
    worktrees: worktrees.data,
  });
  const { openChatFileLink, openProjectExplorerFile } =
    createProjectExplorerFileOpening({
      openOwnedFile: async (projectId, worktreeId, path, placement) => {
        if (!ownedWorkspace)
          throw new Error("Workspace connection is not ready.");
        await openOwnedFile({
          ...ownedWorkspace,
          ...placement,
          queryClient,
          projectId,
          worktreeId,
          path,
        });
        revealWorkspace();
      },
      queryClient,
      selectedProject,
      showAppToast,
      worktrees: worktrees.data,
    });
  const {
    closeSurfaceView,
    keepSurfaceOpen,
    createProjectSurface,
    creatingSurfaceKinds,
    deleteSurfaceResource,
    renameSurface,
    surfaceCreationFailure,
  } = createSurfaceCommandController({
    creation: {
      browser: newBrowser,
      chat: newChat,
      code: newCodeTab,
      explorer: newExplorer,
      projectView: newProjectToolSurface,
      remoteDesktop: newRemoteDesktop,
      tasks: newTasksSurface,
      terminal: newTerminal,
    },
    crud: {
      browser: {
        delete: deleteBrowserMutation,
        rename: updateBrowserMutation,
      },
      chat: { delete: deleteChatMutation, rename: renameChatMutation },
      code: { delete: deleteCodeTabMutation, rename: updateCodeTabMutation },
      explorer: {
        delete: deleteExplorerMutation,
        rename: renameExplorerMutation,
        requestDelete: requestDeleteExplorer,
      },
      projectView: {
        delete: deleteProjectViewMutation,
        rename: renameProjectViewMutation,
      },
      terminal: {
        delete: deleteTerminalMutation,
        rename: renameTerminalMutation,
      },
    },
    views: { close: closeSurfaceViewMutation, pin: pinSurfaceViewMutation },
  });

  const selectedPlacementContext: ProjectSurfacePlacementContext | undefined =
    selectedProject
      ? {
          capabilities: selectedProject.capabilities,
          projectId: selectedProject.id,
          replicas: selectedProject.replicas,
          runningConfigurations: runningRunConfigurations(
            runConfigurationRuntimes.data ?? [],
            runConfigurations.data,
            worktrees.data ?? [],
            workers.data ?? [],
          ),
          workers: workers.data ?? [],
          worktrees: worktrees.data ?? [],
        }
      : undefined;

  const placeConversation = useConversationPlacement(
    ownedWorkspace
      ? {
          ...ownedWorkspace,
          surfaces: projectSurfaceIndex.byTabKey,
          explorers: explorerLifecycleRef.current,
        }
      : null,
    () => {
      revealWorkspace();
      setDesktopSidebarDrawerOpen(false);
    },
  );
  const handleWorkspaceDrop = createWorkspaceDropHandler({
    placeConversation: (operation) =>
      placeConversation(
        operation.projectId,
        operation.chatId,
        operation.destination,
        operation.identity,
      ),
    projects: projects.data ?? [],
    reorderProjectsMutation,
    setWorkspaceDragError,
    tabLayoutMutation,
  });
  // Prettier keeps this mechanical boundary compact; the renderer divides it
  // into sidebar, header, persistent-surface, content-host, and overlay views.
  // prettier-ignore
  const renderBindings = {
    migratedCodeTabIds: new Set(workspaceConnection.controllerState?.authoritative.legacyCodeImports?.map((entry) => entry.tabId) ?? []),
    persistFileViewMode: async (tabId: string, mode: import("@cantrip/protocol").ExplorerFileMode) => {
      if (!ownedWorkspace) throw new Error("File view ownership is unavailable.");
      await ownedWorkspace.controller.dispatch({ type: "file-mode", tabId, mode });
    },
    activeChat, activeExplorerHeader,
    activePopout, activeProjectOverviewPopout, activeProjectOverviewSection, activeProjectTaskChat, activeProjectTaskChatId,
    activeProjectWorkspace, activeRelocation, activeWorktree, activeWorktreeId,
    activeWorktreeTarget, agentInspectOpenChats, appActionContext, appMode,
    appToast, archiveStandaloneChat, archivedStandaloneChats, beginSidebarResize, bindChatWorktree,
    bindWorktreeMutation, bootstrap, browsers, chatRelocationOpen, chatRelocations,
    chatConsoleOpenChats, chats, chooseAppMode, closeCompactProject, closeProjectTask, codeAppearance,
    codeHeader, codeTabs, stagedExplorerTransfers, stagedCodeTransfers, stagedTerminalTransfers, incomingTerminalViews, incomingExplorerViews, incomingFileDocumentViews, incomingCodeViews, incomingBrowserViews, incomingChatViews, incomingRemoteDesktopViews, commandBarOpen, compactManagedHeader, compactShell,
    councilWorkspace, createProjectSurface, createSidebarExplorerMutation, createSidebarFolder, createSidebarFile, importSidebarFiles,
    createWorkspaceMutation, createWorktreeMutation, creatingSurfaceKinds, currentRelocation, deleteBrowserMutation, dockPresentationMutation,
    deleteChatMutation, deleteCodeTabMutation, deleteExplorerMutation, deleteProjectViewMutation, deleteSidebarFileEntry,
    closeSurfaceView, keepSurfaceOpen, deleteSurfaceResource, deleteTerminalMutation, desktopRuntime, desktopSidebarDrawer,
    desktopSidebarDrawerOpen, dismissedLongPathFailure, displayTerminals, displayedGitProject, executeAppAction,
    explorerDisplayPath, explorerFileTarget, explorerGraphRequest, explorers, finishSidebarResize,
    focusDetachedPane, folderProjectDialogMode, folderProjectDialogOpen, folderRevealLabel, folderSetupJobs,
    forkChatMutation, forkStandaloneChat, gitHistoryNavigation, gitHistoryHeader, gitHistoryProject, selectedPaneOwnedElsewhere, paneOwnedElsewhere,
    handleExplorerChanged, handleExplorerLifecycleChange, handleWorkspaceDrop, isPopout,
    linkedConsoleChat, mobileNavigationSurfaces, mobileProjectSelectorOpen, moveSidebarResize, moveSurfaceToRegion,
    narrowViewport, newBrowser, newChat, newCodeTab, newExplorer,
    newRemoteDesktop, newStandaloneChat, newTask, newTerminal,
    onlineWorker, onlineWorkerIds, openChatConsole, openChatExplorerHere, openChatFileLink,
    openChatHistoryHere, openChatTerminalHere, openRootSettings, openCreatedProject, openCreatedTab,
    openExplorers, openOrFocusSurface, openProjectCreateSource, openProjectExplorerFile, openProjectNavigatorSurface, openProjectToolSection, openRunTerminal, ownedTerminals,
    openProjectSettings, openProjectTask, openServerAdmin, openSidebarFilePreview, openSidebarFileAs, openSidebarFolderGraph,
    openSidebarFolderNative, openSidebarRootNative, openSidebarFolderTerminal, openTerminalLink, openTerminalLinkExternally, openTunnelOwner,
    overlayTitlebar, pendingTerminalInputs, permanentlyDeleteStandaloneChat, pinSidebarFile, pinSidebarFileMutation,
    pinSidebarFilePath, popOutActiveView, popOutTab, popOutPane, popOutProjectOverviewView, popoutError, popoutPending,
    prepareExplorerRebind, projectOverviewGitProject, projectOverviewGitSection, projectOverviewPopoutTarget, projectOverviewSelected,
    projectInventorySurfaces, projectRevealButtonLabel, projectRevealLabel, projectSettingsSection, projectSetupJobs, projectSurfaceIndex, projectSurfaces,
    projectAlertCounts, projectTaskChatIds, projectTokenUsage, projectViews, projectWorkspaces,
    projects, queryClient, remoteDesktop,
    removeProjectMutation, renameChatMutation, renameExplorerMutation, renameProjectViewMutation, renameSidebarFileEntry,
    renamePaneMutation, renameStandaloneChat, renameSurface, renameTerminalMutation, repositoryStats,
    requestBindWorktree, requestDeleteExplorer, resizeSidebarWithKeyboard, resolvedProjectOverviewWorktreeId, restoreStandaloneChat,
    retryFolderSetupMutation, retryLongPathSetupMutation, retrySidebarFileTree, returnToCompactProjectOverview, revealWorkspace,
    showProjectOverview, setShowProjectOverview,
    runConfigurationEditorId, runConfigurationRuntimes, runConfigurations, runControlsReady, setRunPickerProject, runProjectScriptCommand, scriptCommandWorktreeId,
    selectPaneFromSidebar, selectProjectFromCommandBar,
    selectProjectFromSidebar, selectProjectWorkspace, selectStandaloneChat, selectTopTab, selectedBrowser,
    selectedBuiltInSurface, selectedChat, selectedCodeTab, selectedExplorer, selectedFileDocument, selectedFolderSetupJob, selectedFolderSetupNeedsAttention,
    selectedLongPathFailure, selectedLongPathSetupJob, selectedPaneSurfaces, selectedPlacementContext, selectedProject,
    selectedProjectId, selectedProjectSetupJob, selectedProjectView, selectedProjectWorkerId, selectedRunDefinitionAvailable,
    selectedRunLaunchAvailable, selectedRunLaunchProblem, selectedRunRuntime, selectedRunStopAvailable, selectedRunStopProblem,
    selectedProjectToolUnavailable, selectedRunTargetLabel, selectedStandaloneChat, selectedStandaloneChatId, selectedStandaloneTerminal, selectedSurface,
    selectedPane, selectedTabKey, selectedTerminal, selectedWorker,
    setAgentInspectOpen, setAppToast, setChatConsoleOpen, setChatRelocationOpen,
    setCodeHeader, setCommandBarOpen, setDesktopSidebarDrawerOpen, setDismissedLongPathFailure, setExplorerHeader,
    setFolderProjectDialogMode, setFolderProjectDialogOpen, setGitHistoryHeader, setPendingSurfaceSelection,
    setPendingTerminalInputs, setProjectOverviewSection, setProjectOverviewWorktreeId, setRunConfigurationEditorId, setSettingsPolicyId,
    setSettingsSection, setShowArchivedStandaloneChats, setShowCustomizations, setShowImporter, setShowProjectSettings,
    setShowServerAdmin, setShowSettings, setSidebarCollapsed, setStandaloneFilePath,
    setStandaloneFilesOpen, setTerminalCommandPaletteTerminalId, setTerminalServiceTerminalId, setWorkspaceDragError, setWorktreeCreateTarget,
    settings, settingsPolicyId, settingsSection, showAppToast, showArchivedStandaloneChats,
    showChatConsole, showContentTitlebar, showCustomizations, showImporter, showProjectSettings,
    showServerAdmin, showSettings, sidebarCollapsed, sidebarExplorer, sidebarFileDestinationError,
    directDirectoryReads, getSidebarFileExplorer, sidebarDirectoryTarget, worktreePlacements, resumeDirectoryData, setObservedResumeDirectory,
    sidebarFileWorkerId, sidebarFileWorkerOnline,
    sidebarRef, sidebarResizing, sidebarWidth,
    standaloneChatCreationAvailable, standaloneChatCreationUnavailableReason, standaloneChatWorkerAvailable, standaloneChats, standaloneFilePath,
    standaloneFilesOpen, stopAndDeleteRunTerminalMutation, surfaceCreationFailure, switchToChat, switchToCouncil, switchToIde,
    tabLayout, tabLayoutMutation, terminals, terminalCommandPaletteTerminalId, terminalServiceTerminalId, updateBrowserMutation, updateCodeTabMutation,
    placeConversation, conversationArchiveRequest, setConversationArchiveRequest, sidebarFileReveal, projectSidebarPage, setProjectSidebarPage,
    visibleProjects, workers, workspaceConnection, legacyDocumentMigration, workspaceDragError, workspaceSelection, worktreeActionError, startupChat,
    worktreeCreateTarget, worktreeStatuses, worktrees,
  };
  return (
    <>
      <ApplicationShellRender bindings={renderBindings} />
      <GitFileHistoryHost
        onOpenFile={openProjectExplorerFile}
        onOpenHistory={openGitHistory}
        projects={projects.data ?? []}
        statuses={worktreeStatuses}
        worktrees={worktrees.data ?? []}
      />
    </>
  );
}
