import { ProjectAlertTile } from "@/components/alerts/project-alert-discovery";
import { ProjectSidebarPages } from "@/components/sidebar/project-sidebar-pages";
import { ProjectConversationList } from "@/components/sidebar/project-conversation-list";
import { CouncilRoster } from "@/components/council/council-roster";
import { focusWorkspaceNativeWindow } from "@/lib/desktop-popout";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Check,
  ChevronDown,
  Code2,
  MessageSquare,
  PanelLeftClose,
  Settings,
  UsersRound,
  WandSparkles,
} from "lucide-react";
import type { ProjectWorktreeSummary } from "@cantrip/protocol";
import { StatusDot } from "@/components/app/status-dot";
import { explorerRepositoryGraphAvailable } from "@/components/explorer/explorer-graph-routing";
import { ProjectChatList } from "@/components/sidebar/project-chat-list";
import { StandaloneChatSidebar } from "@/components/sidebar/standalone-chat-sidebar";
import { ProjectSwitcher } from "@/components/projects/project-switcher";
import { ServerSwitcher } from "@/components/servers/server-switcher";
import { errorMessage as errorText } from "@/lib/error-message";
import { Button } from "@/components/ui/button";
import { TooltipButton, TooltipTarget } from "@/components/ui/tooltip";
import {
  StyledDropdownMenuContent,
  StyledDropdownMenuItem,
} from "@/components/ui/styled-menu";
import { revealProjectInNativeFileManager } from "@/lib/desktop-project-share";
import { MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from "@/lib/sidebar-resize";
import { cn } from "@/lib/utils";
import type { ShellAppMode } from "@/lib/app-mode";
type ShellSidebarBindings = Readonly<Record<string, any>>;

export function DesktopAppModeMenu({
  appMode,
  onSwitchChat,
  onSwitchCouncil,
  onSwitchIde,
  overlayTitlebar,
}: {
  appMode: ShellAppMode;
  onSwitchChat(): void;
  onSwitchCouncil?(): void;
  onSwitchIde(): void;
  overlayTitlebar: boolean;
}) {
  const label =
    appMode === "ide" ? "IDE" : appMode === "council" ? "Council" : "Chat";

  return (
    <DropdownMenu.Root>
      <TooltipTarget
        tooltip={appMode === "council" ? "Switch Cantrip mode" : undefined}
      >
        <DropdownMenu.Trigger asChild>
          <button
            aria-label={`${label}. Switch Cantrip mode`}
            className={cn(
              "-ml-1 inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 font-semibold tracking-tight outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
              overlayTitlebar && "text-xs leading-none",
            )}
            type="button"
          >
            <span className="truncate">{label}</span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
          </button>
        </DropdownMenu.Trigger>
      </TooltipTarget>
      <DropdownMenu.Portal>
        <StyledDropdownMenuContent align="start" className="min-w-44">
          <StyledDropdownMenuItem
            aria-current={appMode === "ide" ? "page" : undefined}
            className="justify-between"
            onSelect={onSwitchIde}
          >
            <span className="flex items-center gap-2">
              <Code2 className="size-4" />
              Cantrip IDE
            </span>
            {appMode === "ide" ? <Check className="size-3.5" /> : null}
          </StyledDropdownMenuItem>
          <StyledDropdownMenuItem
            aria-current={appMode === "chat" ? "page" : undefined}
            className="justify-between"
            onSelect={onSwitchChat}
          >
            <span className="flex items-center gap-2">
              <MessageSquare className="size-4" />
              Cantrip Chat
            </span>
            {appMode === "chat" ? <Check className="size-3.5" /> : null}
          </StyledDropdownMenuItem>
          {onSwitchCouncil ? (
            <StyledDropdownMenuItem
              aria-current={appMode === "council" ? "page" : undefined}
              className="justify-between"
              onSelect={onSwitchCouncil}
            >
              <span className="flex items-center gap-2">
                <UsersRound className="size-4" />
                Cantrip Council
              </span>
              {appMode === "council" ? <Check className="size-3.5" /> : null}
            </StyledDropdownMenuItem>
          ) : null}
        </StyledDropdownMenuContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function ShellSidebar({ bindings }: { bindings: ShellSidebarBindings }) {
  const {
    projectSidebarPage,
    setProjectSidebarPage,
    workspaceConnection,
    selectedChat,
    activeProjectWorkspace,
    appMode,
    archiveStandaloneChat,
    archivedStandaloneChats,
    beginSidebarResize,
    bootstrap,
    councilWorkspace,
    createSidebarExplorerMutation,
    createSidebarFolder,
    createSidebarFile,
    importSidebarFiles,
    deleteSidebarFileEntry,
    desktopSidebarDrawer,
    desktopSidebarDrawerOpen,
    explorers,
    finishSidebarResize,
    folderSetupJobs,
    forkStandaloneChat,
    isPopout,
    moveSidebarResize,
    newStandaloneChat,
    onlineWorker,
    openProjectCreateSource,
    openProjectSettings,
    openServerAdmin,
    openSidebarFilePreview,
    openSidebarFileAs,
    openSidebarFolderGraph,
    openSidebarFolderNative,
    openSidebarRootNative,
    openSidebarFolderTerminal,
    overlayTitlebar,
    permanentlyDeleteStandaloneChat,
    pinSidebarFile,
    pinSidebarFileMutation,
    projectOverviewSelected,
    projectRevealButtonLabel,
    projectRevealLabel,
    projectSetupJobs,
    projectWorkspaces,
    projects,
    removeProjectMutation,
    renameSidebarFileEntry,
    renameStandaloneChat,
    resizeSidebarWithKeyboard,
    restoreStandaloneChat,
    retrySidebarFileTree,
    selectProjectFromSidebar,
    selectProjectWorkspace,
    selectStandaloneChat,
    selectedExplorer,
    selectedProject,
    selectedProjectId,
    selectedStandaloneChatId,
    setDesktopSidebarDrawerOpen,
    setSettingsSection,
    setShowArchivedStandaloneChats,
    setShowImporter,
    setShowProjectSettings,
    setShowServerAdmin,
    setShowSettings,
    setSidebarCollapsed,
    showArchivedStandaloneChats,
    showSettings,
    showProjectSettings,
    returnToCompactProjectOverview,
    sidebarCollapsed,
    sidebarExpanded,
    sidebarExplorer,
    sidebarFileDestinationError,
    sidebarFileWorkerId,
    sidebarFileWorkerOnline,
    sidebarRef,
    sidebarResizing,
    sidebarWidth,
    standaloneChatCreationAvailable,
    standaloneChatCreationUnavailableReason,
    standaloneChats,
    switchToChat,
    switchToCouncil,
    switchToIde,
    workers,
    worktrees,
  } = bindings;
  const projectNavigationLoading = Boolean(
    appMode === null ||
    (!selectedProject &&
      (bootstrap.isPending ||
        projects?.isPending ||
        projectWorkspaces?.isPending)),
  );
  return (
    <>
      {!isPopout ? (
        <div
          data-slot="app-sidebar-shell"
          role={desktopSidebarDrawer ? "dialog" : undefined}
          aria-label={desktopSidebarDrawer ? "Cantrip sidebar" : undefined}
          aria-modal={desktopSidebarDrawer ? true : undefined}
          className={cn(
            "group/sidebar-shell shrink-0",
            desktopSidebarDrawer
              ? desktopSidebarDrawerOpen
                ? "fixed inset-0 z-[80] block"
                : "hidden"
              : "relative hidden md:block",
            sidebarResizing
              ? "transition-none"
              : "transition-[width] duration-150 ease-out motion-reduce:transition-none",
          )}
          style={{
            display: showSettings || showProjectSettings ? "none" : undefined,
            width: desktopSidebarDrawer
              ? undefined
              : sidebarCollapsed
                ? 0
                : sidebarWidth,
          }}
        >
          {desktopSidebarDrawer ? (
            <button
              type="button"
              aria-label="Close sidebar"
              className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
              onClick={() => setDesktopSidebarDrawerOpen(false)}
              tabIndex={-1}
            />
          ) : null}
          <aside
            ref={sidebarRef}
            data-slot="app-sidebar"
            data-state={sidebarExpanded ? "expanded" : "collapsed"}
            aria-hidden={!sidebarExpanded}
            inert={!sidebarExpanded}
            tabIndex={desktopSidebarDrawer ? -1 : undefined}
            className={cn(
              "group/sidebar absolute inset-y-0 left-0 z-10 flex flex-col bg-background transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
              desktopSidebarDrawer &&
                "max-w-[calc(100vw-3rem)] border-r shadow-2xl",
              sidebarExpanded
                ? "translate-x-0 opacity-100"
                : "pointer-events-none -translate-x-2 opacity-0",
            )}
            style={{ width: sidebarWidth }}
          >
            <div
              className={
                overlayTitlebar
                  ? "flex h-8 items-center gap-1.5 pl-20 pr-2"
                  : "flex h-16 items-center gap-3 px-4"
              }
              data-slot="sidebar-titlebar"
              data-tauri-drag-region={overlayTitlebar ? "" : undefined}
            >
              <div
                className={
                  overlayTitlebar
                    ? "grid size-5 place-items-center"
                    : "grid size-9 place-items-center"
                }
                data-tauri-drag-region={overlayTitlebar ? "" : undefined}
              >
                <WandSparkles
                  className={overlayTitlebar ? "size-3" : "size-4"}
                  data-tauri-drag-region={overlayTitlebar ? "" : undefined}
                />
              </div>
              <div
                className="min-w-0 flex-1"
                data-tauri-drag-region={overlayTitlebar ? "" : undefined}
              >
                {desktopSidebarDrawer && !switchToCouncil ? (
                  <p
                    className={cn(
                      "font-semibold tracking-tight",
                      overlayTitlebar && "text-xs leading-none",
                    )}
                    data-tauri-drag-region={overlayTitlebar ? "" : undefined}
                  >
                    Cantrip
                  </p>
                ) : (
                  <DesktopAppModeMenu
                    appMode={appMode}
                    onSwitchChat={switchToChat}
                    onSwitchCouncil={switchToCouncil}
                    onSwitchIde={switchToIde}
                    overlayTitlebar={overlayTitlebar}
                  />
                )}
              </div>
              {!overlayTitlebar ? (
                <StatusDot online={Boolean(onlineWorker)} />
              ) : null}
              <TooltipButton
                tooltip={
                  appMode === "council"
                    ? desktopSidebarDrawer
                      ? "Close sidebar"
                      : "Collapse sidebar"
                    : undefined
                }
                size="icon"
                variant="ghost"
                className={overlayTitlebar ? "size-6" : "size-8"}
                onClick={() =>
                  desktopSidebarDrawer
                    ? setDesktopSidebarDrawerOpen(false)
                    : setSidebarCollapsed(true)
                }
                title={
                  desktopSidebarDrawer ? "Close sidebar" : "Collapse sidebar"
                }
              >
                <PanelLeftClose
                  className={overlayTitlebar ? "size-3" : "size-4"}
                />
                <span className="sr-only">
                  {desktopSidebarDrawer ? "Close sidebar" : "Collapse sidebar"}
                </span>
              </TooltipButton>
            </div>

            {appMode === "council" && switchToCouncil ? (
              <CouncilRoster controller={councilWorkspace} />
            ) : appMode === "chat" ? (
              <StandaloneChatSidebar
                archivedCount={archivedStandaloneChats.data?.length ?? 0}
                archivedSelected={showArchivedStandaloneChats}
                chats={standaloneChats.data ?? []}
                creationDisabled={!standaloneChatCreationAvailable}
                creationUnavailableReason={
                  standaloneChatCreationUnavailableReason
                }
                creating={newStandaloneChat.isPending}
                error={
                  standaloneChats.error ??
                  newStandaloneChat.error ??
                  renameStandaloneChat.error ??
                  forkStandaloneChat.error ??
                  archiveStandaloneChat.error ??
                  restoreStandaloneChat.error ??
                  permanentlyDeleteStandaloneChat.error
                }
                selectedChatId={
                  showArchivedStandaloneChats ? null : selectedStandaloneChatId
                }
                workers={workers.data ?? []}
                onArchive={(chat) => archiveStandaloneChat.mutate(chat)}
                onFork={(chat) => forkStandaloneChat.mutate(chat)}
                onNewChat={() => newStandaloneChat.mutate()}
                onOpenArchived={() => {
                  setDesktopSidebarDrawerOpen(false);
                  setShowArchivedStandaloneChats(true);
                  setShowSettings(false);
                  setShowServerAdmin(false);
                }}
                onRename={(chat, title) =>
                  renameStandaloneChat.mutate({ chatId: chat.id, title })
                }
                onSelect={selectStandaloneChat}
                showModeSwitch={desktopSidebarDrawer}
                onSwitchIde={switchToIde}
              />
            ) : (
              <>
                {desktopSidebarDrawer ? (
                  <div className="px-3 pb-0 pt-4">
                    <Button
                      className="w-full justify-start"
                      variant="ghost"
                      onClick={switchToChat}
                    >
                      <MessageSquare className="size-4" /> Chats
                    </Button>
                  </div>
                ) : null}
                {!projectNavigationLoading ? (
                  <div className="px-3 pb-2 pt-2">
                    <ProjectSwitcher
                      activeWorkspaceId={activeProjectWorkspace?.id ?? null}
                      alertCounts={bindings.projectAlertCounts}
                      projects={
                        projects.data ??
                        (selectedProject ? [selectedProject] : [])
                      }
                      selectedProjectId={selectedProjectId}
                      workspaces={projectWorkspaces.data ?? []}
                      onSelectWorkspace={selectProjectWorkspace}
                      onSelectProject={selectProjectFromSidebar}
                      onAddProject={openProjectCreateSource}
                      onManageWorkspaces={() => {
                        setDesktopSidebarDrawerOpen(false);
                        setSettingsSection("workspaces");
                        setShowSettings(true);
                        setShowServerAdmin(false);
                        setShowImporter(false);
                        setShowProjectSettings(false);
                      }}
                      onOpenProjectSettings={openProjectSettings}
                      onOpenOverview={returnToCompactProjectOverview}
                      onRemoveProject={(projectId, deleteLocalFiles) =>
                        removeProjectMutation
                          .mutateAsync({ projectId, deleteLocalFiles })
                          .then(() => undefined)
                      }
                      onRevealProject={(project, localFolder) =>
                        revealProjectInNativeFileManager(
                          project,
                          localFolder,
                          "",
                          worktrees.data?.find(
                            (worktree: ProjectWorktreeSummary) =>
                              worktree.projectSourceId === project.source?.id &&
                              worktree.isPrimary,
                          ),
                        )
                      }
                      projectRevealLabel={projectRevealLabel ?? undefined}
                    />
                  </div>
                ) : null}

                <nav
                  className="flex min-h-0 flex-1 flex-col px-2 pb-4"
                  data-slot="sidebar-scroll-region"
                >
                  {selectedProjectId ? (
                    <ProjectAlertTile
                      key={`alerts:${selectedProjectId}`}
                      count={bindings.projectAlertCounts?.get(
                        selectedProjectId,
                      )}
                      selected={
                        bindings.selectedBuiltInSurface?.entity.definitionId ===
                        "project.alerts"
                      }
                      onOpen={() =>
                        bindings.openProjectNavigatorSurface(
                          selectedProjectId,
                          { kind: "builtin", definitionId: "project.alerts" },
                        )
                      }
                    />
                  ) : null}
                  <ProjectSidebarPages
                    key={selectedProjectId ?? "none"}
                    tabsVisible={
                      !projectNavigationLoading && Boolean(selectedProject)
                    }
                    page={projectSidebarPage ?? "files"}
                    onChange={setProjectSidebarPage}
                    conversations={(actionsHost) =>
                      selectedProjectId ? (
                        <ProjectConversationList
                          key={selectedProjectId}
                          projectId={selectedProjectId}
                          actionsHost={actionsHost}
                          repositorySetup={
                            selectedProject?.originKind === "github"
                              ? selectedProject
                              : undefined
                          }
                          repositorySetupJob={projectSetupJobs?.get(
                            selectedProjectId,
                          )}
                          placementPending={bindings.placeConversation?.pending}
                          onPlace={(chatId, region) =>
                            bindings.placeConversation(
                              selectedProjectId,
                              chatId,
                              { region },
                            )
                          }
                          archiveFocusRequest={
                            bindings.conversationArchiveRequest?.projectId ===
                            selectedProjectId
                              ? bindings.conversationArchiveRequest.id
                              : null
                          }
                          onArchiveFocusHandled={() =>
                            bindings.setConversationArchiveRequest(null)
                          }
                          randomAgentNames={
                            bindings.settings?.data?.preferences
                              .randomAgentNames ?? false
                          }
                          existingTitles={[
                            ...(bindings.chats?.data ?? []),
                            ...(bindings.terminals?.data ?? []),
                            ...(bindings.explorers?.data ?? []),
                            ...(bindings.browsers?.data ?? []),
                            ...(bindings.codeTabs?.data ?? []),
                            ...(bindings.projectViews?.data ?? []),
                          ]
                            .filter(
                              (surface) =>
                                surface.projectId === selectedProjectId,
                            )
                            .map((surface) => surface.title)}
                          visible={
                            projectSidebarPage === "conversations" &&
                            sidebarExpanded
                          }
                          controller={
                            workspaceConnection?.connection?.controller ?? null
                          }
                          connectionError={workspaceConnection?.error}
                          selectedChatId={selectedChat?.id ?? null}
                          workers={workers.data ?? []}
                          onOpened={() => setDesktopSidebarDrawerOpen(false)}
                          focusWindow={(id) =>
                            focusWorkspaceNativeWindow(
                              id ===
                                workspaceConnection?.connection?.mainWindowId
                                ? "main"
                                : id,
                            )
                          }
                        />
                      ) : (
                        <p className="p-3 text-xs text-muted-foreground">
                          Select a project to view conversations.
                        </p>
                      )
                    }
                    files={
                      <ProjectChatList
                        filesVisible={
                          projectSidebarPage !== "conversations" &&
                          sidebarExpanded
                        }
                        folderSetupJobs={folderSetupJobs}
                        projects={selectedProject ? [selectedProject] : []}
                        projectSetupJobs={projectSetupJobs}
                        overviewSelected={projectOverviewSelected}
                        selectedProjectId={selectedProjectId}
                        fileExplorer={sidebarExplorer}
                        fileDirectoryTarget={bindings.sidebarDirectoryTarget}
                        resumedDirectory={bindings.resumeDirectoryData}
                        onDirectoryObserved={
                          bindings.setObservedResumeDirectory
                        }
                        getFileExplorer={bindings.getSidebarFileExplorer}
                        onFileActionError={(error) =>
                          bindings.showAppToast({
                            title: "File action failed",
                            message: errorText(error),
                            tone: "error",
                          })
                        }
                        fileGraphAvailable={explorerRepositoryGraphAvailable(
                          selectedProject?.capabilities,
                        )}
                        filePreviewPath={
                          bindings.sidebarFileReveal?.path ??
                          selectedExplorer?.selectedPath ??
                          null
                        }
                        fileTreeError={
                          sidebarFileDestinationError ??
                          (!sidebarExplorer &&
                          !bindings.sidebarDirectoryTarget &&
                          createSidebarExplorerMutation.isError
                            ? errorText(createSidebarExplorerMutation.error)
                            : null)
                        }
                        fileTreeLoading={
                          (bindings.directDirectoryReads
                            ? !bindings.sidebarDirectoryTarget &&
                              bindings.worktreePlacements?.isLoading
                            : explorers.isLoading) ||
                          (!sidebarExplorer &&
                            !bindings.sidebarDirectoryTarget &&
                            (createSidebarExplorerMutation.isPending ||
                              selectedProject?.setupStatus === "cloning" ||
                              selectedProject?.setupStatus === "preparing"))
                        }
                        fileTreePinningPath={
                          pinSidebarFileMutation.isPending
                            ? (pinSidebarFileMutation.variables?.path ?? null)
                            : null
                        }
                        fileTreeWorkerId={sidebarFileWorkerId}
                        fileTreeWorkerOnline={sidebarFileWorkerOnline}
                        fileRevealLabel={projectRevealButtonLabel ?? undefined}
                        onFilePin={pinSidebarFile}
                        onFileCreateFolder={createSidebarFolder}
                        onFileCreateFile={createSidebarFile}
                        onFileImport={importSidebarFiles}
                        onFileDelete={deleteSidebarFileEntry}
                        onFileOpenGraph={openSidebarFolderGraph}
                        onFileOpenNative={openSidebarFolderNative}
                        onFileOpenNativeRoot={openSidebarRootNative}
                        onFileOpenTerminal={openSidebarFolderTerminal}
                        onFilePreview={openSidebarFilePreview}
                        onFileOpenAs={openSidebarFileAs}
                        onFileRename={renameSidebarFileEntry}
                        onFileTreeRetry={retrySidebarFileTree}
                        onRemoveProject={(projectId, deleteLocalFiles) =>
                          removeProjectMutation
                            .mutateAsync({ projectId, deleteLocalFiles })
                            .then(() => undefined)
                        }
                        onOpenProjectSettings={openProjectSettings}
                        projectRevealLabel={projectRevealLabel ?? undefined}
                        onRevealProject={(project, localFolder) =>
                          revealProjectInNativeFileManager(
                            project,
                            localFolder,
                            "",
                            worktrees.data?.find(
                              (worktree: ProjectWorktreeSummary) =>
                                worktree.projectSourceId ===
                                  project.source?.id && worktree.isPrimary,
                            ),
                          )
                        }
                        onSelectProject={selectProjectFromSidebar}
                      />
                    }
                  />
                </nav>
              </>
            )}

            <div className="shrink-0 p-3">
              <div className="flex items-center gap-1">
                <ServerSwitcher
                  buttonTooltips={appMode === "council"}
                  currentUserName={
                    bootstrap.data?.auth.currentUser?.displayName ??
                    "Cantrip User"
                  }
                  onOpenAdmin={openServerAdmin}
                  workerName={onlineWorker?.name ?? "Worker offline"}
                />
                <TooltipButton
                  aria-label={showSettings ? "Close settings" : "Open settings"}
                  aria-pressed={Boolean(showSettings)}
                  tooltip={showSettings ? "Close settings" : "Open settings"}
                  tooltipSide="top"
                  size="icon"
                  variant="ghost"
                  className={cn(
                    "size-8",
                    showSettings && "bg-muted text-foreground",
                  )}
                  onClick={() => {
                    setDesktopSidebarDrawerOpen(false);
                    if (showSettings) {
                      setShowSettings(false);
                      return;
                    }
                    setSettingsSection("general");
                    setShowSettings(true);
                    setShowArchivedStandaloneChats(false);
                    setShowServerAdmin(false);
                    setShowImporter(false);
                    setShowProjectSettings(false);
                  }}
                >
                  <Settings className="size-4" />
                </TooltipButton>
              </div>
            </div>
          </aside>
          {!desktopSidebarDrawer ? (
            <div
              data-slot="sidebar-resize-handle"
              role="separator"
              aria-label="Resize sidebar"
              aria-orientation="vertical"
              aria-valuemin={MIN_SIDEBAR_WIDTH}
              aria-valuemax={MAX_SIDEBAR_WIDTH}
              aria-valuenow={sidebarWidth}
              tabIndex={sidebarCollapsed ? -1 : 0}
              title="Drag to resize sidebar"
              className={cn(
                "absolute inset-y-0 -right-1 z-40 w-2 cursor-col-resize touch-none outline-none",
                "after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-border after:opacity-0 after:transition-opacity after:duration-150",
                "group-hover/sidebar-shell:after:opacity-100 hover:after:opacity-100 focus-visible:after:opacity-100",
                sidebarCollapsed && "pointer-events-none opacity-0",
                sidebarResizing && "after:opacity-100",
              )}
              onKeyDown={resizeSidebarWithKeyboard}
              onPointerDown={beginSidebarResize}
              onPointerMove={moveSidebarResize}
              onPointerUp={(event) => finishSidebarResize(event, true)}
              onPointerCancel={(event) => finishSidebarResize(event, false)}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
