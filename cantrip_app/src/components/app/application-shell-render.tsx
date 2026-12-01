import { AgentPanelActions } from "@/components/chat/agent-panel-actions";
import { StartupChat } from "@/components/chat/startup-chat";
import { WorkspaceRecoveryBanner } from "./workspace-recovery-banner";
import type { ChatSummary, TerminalSummary } from "@cantrip/protocol";
import { DEFAULT_ELITE_REVEAL_CONFIG } from "@cantrip/glitch";
import { TabColorDialogHost } from "@/components/workspace/tab-color";
import { useCallback, useEffect, useState } from "react";
import { RunSourceControl } from "@/components/run/run-source-control";
import { ExplorerFilePopout } from "@/components/explorer/explorer-file-popout";
import { WorkspaceDndProvider } from "@/components/workspace/workspace-dnd-provider";
import { EliteGlobalEffects } from "@/components/elite/elite-global-effects";
import {
  APP_TOAST_VIEWPORT_CLASS_NAME,
  AppToast,
} from "@/components/ui/app-toast";
import { errorMessage as errorText } from "@/lib/error-message";
import { GlobalContentHost } from "@/components/app/global-content-host";
import { PersistentSurfaceLayer } from "@/components/app/persistent-surface-layer";
import { ProjectWorkspaceFrame } from "@/components/app/project-workspace-frame";
import { projectFrameVisible } from "@/components/app/project-frame-visibility";
import { ShellHeader } from "@/components/app/shell-header";
import { ShellOverlays } from "@/components/app/shell-overlays";
import { ShellSidebar } from "@/components/app/shell-sidebar";
import type { useTabLayoutOperations } from "@/components/app/tab-layout-operations";

type ApplicationShellRenderBindings = Readonly<Record<string, any>> & {
  terminals: { data: TerminalSummary[] | undefined };
  chatConsoleOpenChats: ReadonlySet<string>;
  tabLayoutMutation: ReturnType<
    typeof useTabLayoutOperations
  >["tabLayoutMutation"];
};

function ShellContent({
  bindings,
}: {
  bindings: ApplicationShellRenderBindings;
}) {
  const {
    appMode,
    compactShell,
    isPopout,
    mobileProjectSelectorOpen,
    selectedProject,
    showArchivedStandaloneChats,
    showImporter,
    showProjectSettings,
    showServerAdmin,
    showSettings,
    tabLayout,
  } = bindings;
  const desktopProjectFrame = Boolean(
    appMode === "ide" &&
    !compactShell &&
    !isPopout &&
    selectedProject &&
    tabLayout.data,
  );
  const docked = projectFrameVisible({
    desktopProjectFrame,
    mobileProjectSelectorOpen,
    showArchivedStandaloneChats,
    showImporter,
    showProjectSettings,
    showServerAdmin,
    showSettings,
  });
  const startupChat: ChatSummary | null | undefined = bindings.startupChat;
  const restoreChat =
    appMode === "ide" &&
    !isPopout &&
    !mobileProjectSelectorOpen &&
    !showArchivedStandaloneChats &&
    !showImporter &&
    !showProjectSettings &&
    !showServerAdmin &&
    !showSettings &&
    bindings.workspaceConnection?.loading &&
    startupChat?.projectId === selectedProject?.id
      ? startupChat
      : null;
  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <ShellHeader bindings={bindings} />
      {bindings.legacyDocumentMigration?.dialog}
      {appMode === "ide" &&
      selectedProject &&
      bindings.workspaceConnection &&
      !showSettings &&
      !showServerAdmin ? (
        <WorkspaceRecoveryBanner
          workspace={bindings.workspaceConnection}
          migration={bindings.legacyDocumentMigration}
          transferPending={bindings.workspaceConnection.controllerState?.authoritative.pendingTransfers?.some(
            (transfer: { destinationWindowId: string }) =>
              transfer.destinationWindowId ===
              bindings.workspaceConnection.connection?.windowId,
          )}
        />
      ) : null}
      {restoreChat ? (
        <StartupChat key={restoreChat.id} chat={restoreChat} />
      ) : desktopProjectFrame ? (
        <ProjectWorkspaceFrame bindings={bindings} docked={docked} />
      ) : (
        <>
          <PersistentSurfaceLayer bindings={bindings} />
          <GlobalContentHost bindings={bindings} />
        </>
      )}
    </section>
  );
}

export function ApplicationShellRender({
  bindings,
}: {
  bindings: ApplicationShellRenderBindings;
}) {
  const {
    agentInspectOpenChats,
    appMode,
    appToast,
    bootstrap,
    codeAppearance,
    compactShell,
    desktopSidebarDrawer,
    desktopSidebarDrawerOpen,
    explorerFileTarget,
    explorers,
    selectedPaneOwnedElsewhere,
    handleWorkspaceDrop,
    isPopout,
    mobileProjectSelectorOpen,
    openChatConsole,
    openRunTerminal,
    overlayTitlebar,
    popoutError,
    projectSettingsSection,
    runConfigurationEditorId,
    runConfigurationRuntimes,
    runConfigurations,
    runControlsReady,
    setRunPickerProject,
    selectedCodeTab,
    selectedExplorer,
    selectedPlacementContext,
    selectedProject,
    selectedTerminal,
    setAgentInspectOpen,
    setAppToast,
    setChatConsoleOpen,
    setRunConfigurationEditorId,
    setWorkspaceDragError,
    settings,
    settingsSection,
    showImporter,
    showChatConsole,
    showProjectSettings,
    showServerAdmin,
    showSettings,
    sidebarCollapsed,
    surfaceCreationFailure,
    tabLayout,
    visibleProjects,
    workers,
    workspaceDragError,
    worktrees,
  } = bindings;
  useEffect(() => {
    if (popoutError)
      setAppToast({
        id: crypto.randomUUID(),
        message: popoutError,
        title: "Window action failed",
        tone: "error",
      });
  }, [popoutError, setAppToast]);
  const mobileSettingsDestination = showSettings
    ? "global"
    : showProjectSettings && selectedProject
      ? `project:${selectedProject.id}`
      : null;
  const mobileSettingsInitiallyOpen = showSettings
    ? settingsSection !== "general"
    : showProjectSettings
      ? projectSettingsSection !== "general"
      : false;
  const [mobileSettingsNavigation, setMobileSettingsNavigation] = useState<{
    destination: string | null;
    sectionOpen: boolean;
  }>(() => ({
    destination: mobileSettingsDestination,
    sectionOpen: mobileSettingsInitiallyOpen,
  }));
  const mobileSettingsSectionOpen =
    mobileSettingsDestination !== null &&
    mobileSettingsNavigation.destination === mobileSettingsDestination
      ? mobileSettingsNavigation.sectionOpen
      : mobileSettingsInitiallyOpen;
  const setMobileSettingsSectionOpen = useCallback(
    (sectionOpen: boolean) => {
      if (!mobileSettingsDestination) return;
      setMobileSettingsNavigation({
        destination: mobileSettingsDestination,
        sectionOpen,
      });
    },
    [mobileSettingsDestination],
  );
  useEffect(() => {
    if (mobileSettingsDestination !== null) return;
    setMobileSettingsNavigation((current) =>
      current.destination === null
        ? current
        : { destination: null, sectionOpen: false },
    );
  }, [mobileSettingsDestination]);
  const [mobileSurfacePickerOpen, setMobileSurfacePickerOpen] = useState(false);
  useEffect(() => {
    if (compactShell && appMode === "ide" && selectedProject) return;
    setMobileSurfacePickerOpen(false);
  }, [appMode, compactShell, selectedProject]);
  const renderAgentPanelActions = (chat: ChatSummary) => (
    <AgentPanelActions
      key={chat.id}
      chat={chat}
      consoleActive={bindings.chatConsoleOpenChats.has(chat.id)}
      consolePending={openChatConsole.isPending}
      inspectActive={agentInspectOpenChats.has(chat.id)}
      onToggleConsole={() =>
        bindings.chatConsoleOpenChats.has(chat.id)
          ? setChatConsoleOpen(chat.id, false)
          : showChatConsole(chat)
      }
      onToggleInspect={() =>
        setAgentInspectOpen(chat.id, !agentInspectOpenChats.has(chat.id))
      }
      relocation={
        selectedProject?.capabilities.relocation && selectedPlacementContext
          ? {
              available: Boolean(bootstrap.data?.capabilities.workerSwitching),
              placement: selectedPlacementContext,
              statuses: bindings.worktreeStatuses,
              synchronizationPolicy:
                settings.data?.preferences.automaticReplicaSynchronization ??
                "off",
            }
          : undefined
      }
    />
  );
  const codeSurfaceVisible = Boolean(
    appMode === "ide" &&
    selectedCodeTab &&
    !mobileProjectSelectorOpen &&
    !showImporter &&
    !showSettings &&
    !showServerAdmin &&
    !showProjectSettings &&
    !selectedPaneOwnedElsewhere,
  );
  const explorerSurfaceVisible = Boolean(
    appMode === "ide" &&
    selectedExplorer &&
    !mobileProjectSelectorOpen &&
    !showImporter &&
    !showSettings &&
    !showServerAdmin &&
    !showProjectSettings &&
    !selectedPaneOwnedElsewhere,
  );
  const terminalSurfaceVisible = Boolean(
    appMode === "ide" &&
    selectedTerminal &&
    selectedTerminal.kind !== "run-configuration" &&
    !mobileProjectSelectorOpen &&
    !showImporter &&
    !showSettings &&
    !showServerAdmin &&
    !showProjectSettings &&
    !selectedPaneOwnedElsewhere,
  );
  if (explorerFileTarget) {
    const explorer =
      explorers.data?.find(
        ({ id }: { id: string }) => id === explorerFileTarget.explorerId,
      ) ?? null;
    const explorerError = explorers.isError
      ? errorText(explorers.error)
      : explorers.isSuccess && !explorer
        ? "This Explorer is no longer available."
        : null;
    return (
      <ExplorerFilePopout
        appearance={codeAppearance}
        error={explorerError}
        explorer={explorer}
        loading={explorers.isLoading}
        overlayTitlebar={overlayTitlebar}
        path={explorerFileTarget.path}
        projectTitle={
          selectedProject?.github?.nameWithOwner ?? selectedProject?.name
        }
      />
    );
  }
  const sidebarExpanded = desktopSidebarDrawer
    ? desktopSidebarDrawerOpen
    : !sidebarCollapsed;
  const sidebarToggleVisible =
    !isPopout && (desktopSidebarDrawer || sidebarCollapsed);
  const renderProjectRunConfigurationControl = (compact: boolean) =>
    selectedProject ? (
      <RunSourceControl
        compact={compact}
        editorConfigurationId={runConfigurationEditorId}
        error={
          runConfigurations.isError ? errorText(runConfigurations.error) : null
        }
        inventory={runConfigurations.data}
        loading={runConfigurations.isPending}
        projectId={selectedProject.id}
        renderEditor
        sourcesEnabled={runControlsReady}
        onPickerOpenChange={(open) =>
          setRunPickerProject(open ? selectedProject.id : null)
        }
        runtimes={runConfigurationRuntimes.data ?? []}
        workers={workers.data ?? []}
        worktrees={worktrees.data ?? []}
        onEditorConfigurationChange={setRunConfigurationEditorId}
        onFocusTerminal={(terminalId) =>
          openRunTerminal(terminalId, undefined, "bottom", true)
        }
      />
    ) : null;
  const renderBindings = {
    ...bindings,
    codeSurfaceVisible,
    renderAgentPanelActions,
    explorerSurfaceVisible,
    mobileSettingsSectionOpen,
    mobileSurfacePickerOpen,
    renderProjectRunConfigurationControl,
    setMobileSettingsSectionOpen,
    setMobileSurfacePickerOpen,
    sidebarExpanded,
    sidebarToggleVisible,
    terminalSurfaceVisible,
  };

  return (
    <WorkspaceDndProvider
      className={`flex h-svh overflow-hidden bg-background text-foreground${
        settings.data?.preferences.contentGutters ? " content-gutters" : ""
      }`}
      layout={tabLayout.data}
      projects={visibleProjects}
      onOperation={handleWorkspaceDrop}
      tauriTitlebar={overlayTitlebar ? "overlay" : undefined}
    >
      <EliteGlobalEffects
        config={
          settings.data?.preferences.eliteRevealConfig ??
          DEFAULT_ELITE_REVEAL_CONFIG
        }
        enabled={settings.data?.preferences.eliteMode ?? false}
      />
      <div
        aria-label="Notifications"
        className={APP_TOAST_VIEWPORT_CLASS_NAME}
        data-slot="app-toast-viewport"
      >
        {appToast ? (
          <AppToast
            key={appToast.id}
            href={appToast.href}
            message={appToast.message}
            onDismiss={() => setAppToast(null)}
            title={appToast.title}
            tone={appToast.tone}
          />
        ) : null}
        {workspaceDragError ? (
          <AppToast
            dismissLabel="Dismiss workspace error"
            message={workspaceDragError}
            onDismiss={() => setWorkspaceDragError(null)}
            title="Workspace action failed"
            tone="error"
          />
        ) : null}
        {surfaceCreationFailure ? (
          <AppToast
            dismissLabel="Dismiss surface creation error"
            message={errorText(surfaceCreationFailure.error)}
            onDismiss={surfaceCreationFailure.dismiss}
            title={`Could not create ${surfaceCreationFailure.label}`}
            tone="error"
          />
        ) : null}
      </div>
      <ShellSidebar bindings={renderBindings} />
      <ShellContent bindings={renderBindings} />
      <ShellOverlays bindings={renderBindings} />
      <TabColorDialogHost />
    </WorkspaceDndProvider>
  );
}
