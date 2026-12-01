import {
  surfaceOsFilePlacement,
  sameOsFilePlacement,
  type OsFilePlacement,
} from "@/lib/os-file-placement";
import type {
  ChatSummary,
  ExplorerSummary,
  ProjectSummary,
  ProjectTabLayoutSummary,
  ProjectWorktreeSummary,
  RemoteDesktopSummary,
  WorkerSummary,
} from "@cantrip/protocol";
import { useMutation, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ShellEnvironment } from "@/components/app/shell-environment";
import { resolveChatFileReferenceTarget } from "@/components/app/chat-file-reference-target";
import type {
  ExplorerGraphRequest,
  ExplorerLifecycleActions,
} from "@/components/explorer/explorer-view";
import type { AppToastInput } from "@/components/ui/app-toast";
import { createExplorer, getExplorers, getProjectWorktrees } from "@/lib/api";
import type { WorktreeDirectoryTarget } from "@/lib/api/files";
import {
  clientSessionIdentityMatches,
  getClientSessionIdentitySnapshot,
} from "@/lib/client-session";
import { getCantripOsBindings } from "@/lib/api/cantrip-os";
import { projectFilePath } from "@/components/chat/markdown-file-link";
import { errorMessage as errorText } from "@/lib/error-message";
import type { ProjectSurface } from "@/lib/project-surface";
import {
  preferredSidebarExplorer,
  primaryWorktreeId,
  surfaceWorktreeId,
  tabbedExplorerIds,
} from "@/lib/sidebar-file-tabs";

type OpenCreatedTab = (
  projectId: string,
  kind: "explorer",
  tabId: string,
) => void;

export function useSidebarFileState() {
  const [explorerGraphRequest, setExplorerGraphRequest] =
    useState<ExplorerGraphRequest | null>(null);
  return {
    explorerGraphRequest,
    setExplorerGraphRequest,
  } as const;
}

export type SidebarFileState = ReturnType<typeof useSidebarFileState>;

export function useExplorerLifecycleRefs() {
  const explorerLifecycleRef = useRef(
    new Map<string, ExplorerLifecycleActions>(),
  );
  const sidebarExplorerCreationKeyRef = useRef<string | null>(null);
  return {
    explorerLifecycleRef,
    sidebarExplorerCreationKeyRef,
  } as const;
}

export type ExplorerLifecycleRefs = ReturnType<typeof useExplorerLifecycleRefs>;

export function useExplorerLifecycleRegistration({
  lifecycle,
  queryClient,
  onDirtyFile,
  onRegistered,
}: {
  lifecycle: ExplorerLifecycleRefs;
  queryClient: QueryClient;
  onDirtyFile?: (explorerId: string) => void;
  onRegistered?: () => void;
}) {
  const { explorerLifecycleRef } = lifecycle;
  const handleExplorerLifecycleChange = useCallback(
    (explorerId: string, actions: ExplorerLifecycleActions | null) => {
      const wasRegistered = explorerLifecycleRef.current.has(explorerId);
      if (actions) explorerLifecycleRef.current.set(explorerId, actions);
      else explorerLifecycleRef.current.delete(explorerId);
      if (actions?.dirty) onDirtyFile?.(explorerId);
      if (wasRegistered !== Boolean(actions)) onRegistered?.();
    },
    [explorerLifecycleRef, onDirtyFile, onRegistered],
  );
  const handleExplorerChanged = useCallback(
    (updated: ExplorerSummary) => {
      queryClient.setQueryData<ExplorerSummary[]>(
        ["explorers", updated.projectId],
        (current = []) =>
          current.map((explorer) =>
            explorer.id === updated.id ? updated : explorer,
          ),
      );
    },
    [queryClient],
  );
  return {
    handleExplorerChanged,
    handleExplorerLifecycleChange,
  } as const;
}

export function useSidebarExplorerMutations({
  queryClient,
}: {
  queryClient: QueryClient;
}) {
  const createSidebarExplorerMutation = useMutation({
    mutationFn: ({
      projectId,
      worktreeId,
      cantripOsBindingId,
      cantripOsRuntimeGeneration,
    }: {
      projectId: string;
      worktreeId?: string;
      cantripOsBindingId?: string;
      cantripOsRuntimeGeneration?: string;
    }) =>
      createExplorer(
        projectId,
        "Project files",
        worktreeId,
        undefined,
        undefined,
        {
          attachToTabLayout: false,
          cantripOsBindingId,
          cantripOsRuntimeGeneration,
        },
      ),
    onSuccess: (explorer) => {
      queryClient.setQueryData<ExplorerSummary[]>(
        ["explorers", explorer.projectId],
        (current = []) =>
          [...current.filter((item) => item.id !== explorer.id), explorer].sort(
            (left, right) => left.position - right.position,
          ),
      );
      void queryClient.invalidateQueries({
        queryKey: ["explorers", explorer.projectId],
      });
    },
  });
  return { createSidebarExplorerMutation } as const;
}

export type SidebarExplorerMutations = ReturnType<
  typeof useSidebarExplorerMutations
>;

export function createProjectExplorerFileOpening({
  openOwnedFile,
  queryClient,
  selectedProject,
  showAppToast,
  worktrees,
}: {
  openOwnedFile: (
    projectId: string,
    worktreeId: string,
    path: string,
    placement?: OsFilePlacement & { workerId?: string },
  ) => Promise<void>;
  queryClient: QueryClient;
  selectedProject: ProjectSummary | undefined;
  showAppToast: (toast: AppToastInput) => void;
  worktrees: ProjectWorktreeSummary[] | undefined;
}) {
  const openProjectExplorerFile = (
    projectId: string,
    worktreeId: string,
    path: string,
    placement?: OsFilePlacement & { workerId?: string },
  ) => {
    void (
      placement
        ? openOwnedFile(projectId, worktreeId, path, placement)
        : openOwnedFile(projectId, worktreeId, path)
    ).catch((error: unknown) =>
      showAppToast({
        title: "Could not open file",
        message: errorText(error),
        tone: "error",
      }),
    );
  };
  const openChatFileLink = (
    chat: ChatSummary,
    reference: string,
    messageWorktreeId?: string | null,
  ) => {
    const resolvedTarget = chat.cantripOsBindingId
      ? (async () => {
          const tree = messageWorktreeId ?? chat.activeWorktreeId;
          const binding = (await getCantripOsBindings(chat.projectId)).find(
            (item) =>
              item.id === chat.cantripOsBindingId && item.worktreeId === tree,
          );
          if (!binding) return null;
          const path = projectFilePath(reference, binding.guestPath);
          return path ? { path, worktreeId: tree } : null;
        })()
      : resolveChatFileReferenceTarget({
          reference,
          projectId: chat.projectId,
          activeWorktreeId: chat.activeWorktreeId,
          messageWorktreeId,
          source:
            selectedProject?.id === chat.projectId
              ? selectedProject.source
              : null,
          worktrees:
            queryClient.getQueryData<ProjectWorktreeSummary[]>([
              "worktrees",
              chat.projectId,
            ]) ??
            worktrees ??
            [],
          refreshWorktrees: async () => {
            const refreshed = await getProjectWorktrees(chat.projectId);
            queryClient.setQueryData<ProjectWorktreeSummary[]>(
              ["worktrees", chat.projectId],
              refreshed,
            );
            return refreshed;
          },
        });
    void resolvedTarget
      .then((resolved) => {
        if (!resolved) {
          showAppToast({
            message:
              "This link could not be matched to a checkout of this project. Its original worktree may no longer be available.",
            title: "Could not open file link",
            tone: "error",
          });
          return;
        }
        return chat.cantripOsBindingId
          ? openOwnedFile(chat.projectId, resolved.worktreeId, resolved.path, {
              cantripOsBindingId: chat.cantripOsBindingId,
              cantripOsRuntimeGeneration: chat.cantripOsRuntimeGeneration,
              workerId: chat.activeWorkerId ?? undefined,
            })
          : openOwnedFile(chat.projectId, resolved.worktreeId, resolved.path);
      })
      .catch((error: unknown) =>
        showAppToast({
          title: "Could not open file link",
          message: errorText(error),
          tone: "error",
        }),
      );
  };
  return { openChatFileLink, openProjectExplorerFile } as const;
}

export function useSidebarExplorerModel({
  directDirectoryReads = false,
  directoryPlacements,
  revealedWorktreeId,
  unavailablePaneIds,
  environment,
  explorers,
  openCreatedTab,
  selectedProjectId,
  selectedSurface,
  startupChat,
  remoteDesktop,
  tabLayout,
  worktrees,
}: {
  directDirectoryReads?: boolean;
  directoryPlacements?: ProjectWorktreeSummary[];
  revealedWorktreeId?: string;
  unavailablePaneIds: ReadonlySet<string>;
  environment: Pick<
    ShellEnvironment,
    "explorerFileTarget" | "popoutTarget" | "projectOverviewPopoutTarget"
  >;
  explorers: ExplorerSummary[] | undefined;
  openCreatedTab: OpenCreatedTab;
  selectedProjectId: string | null;
  selectedSurface: ProjectSurface | undefined;
  startupChat?: ChatSummary | null;
  remoteDesktop?: RemoteDesktopSummary;
  tabLayout: ProjectTabLayoutSummary | undefined;
  worktrees: ProjectWorktreeSummary[] | undefined;
}) {
  const { explorerFileTarget, popoutTarget, projectOverviewPopoutTarget } =
    environment;
  const retainedChat =
    !selectedSurface && startupChat?.projectId === selectedProjectId
      ? startupChat
      : null;
  const selectedWorktreeId =
    surfaceWorktreeId(selectedSurface, remoteDesktop) ??
    retainedChat?.activeWorktreeId;
  const sidebarDesiredWorktreeId =
    revealedWorktreeId ??
    selectedWorktreeId ??
    primaryWorktreeId(directoryPlacements ?? worktrees ?? []);
  const sidebarOsPlacement =
    revealedWorktreeId && revealedWorktreeId !== selectedWorktreeId
      ? {}
      : retainedChat?.cantripOsBindingId
        ? {
            cantripOsBindingId: retainedChat.cantripOsBindingId,
            cantripOsRuntimeGeneration: retainedChat.cantripOsRuntimeGeneration,
          }
        : surfaceOsFilePlacement(selectedSurface, remoteDesktop);
  const sidebarDesiredWorkerId = sidebarOsPlacement?.cantripOsBindingId
    ? selectedSurface?.kind === "file"
      ? selectedSurface.entity.workerId
      : selectedSurface?.kind === "chat" ||
          selectedSurface?.kind === "explorer" ||
          selectedSurface?.kind === "terminal"
        ? selectedSurface.entity.activeWorkerId
        : selectedSurface?.kind === "remote-desktop"
          ? remoteDesktop?.workerId
          : (retainedChat?.activeWorkerId ?? null)
    : null;
  const directoryPlacement = directoryPlacements?.find(
    (placement) =>
      placement.id === sidebarDesiredWorktreeId &&
      placement.projectId === selectedProjectId &&
      placement.lifecycleState === "ready",
  );
  const directoryTarget: WorktreeDirectoryTarget | null =
    directDirectoryReads &&
    sidebarOsPlacement?.cantripOsBindingId &&
    selectedProjectId &&
    sidebarDesiredWorktreeId &&
    sidebarDesiredWorkerId
      ? {
          ...sidebarOsPlacement,
          projectId: selectedProjectId,
          worktreeId: sidebarDesiredWorktreeId,
          workerId: sidebarDesiredWorkerId,
        }
      : directoryPlacement && sidebarOsPlacement
        ? {
            ...sidebarOsPlacement,
            projectId: directoryPlacement.projectId,
            worktreeId: directoryPlacement.id,
            workerId: sidebarDesiredWorkerId ?? directoryPlacement.workerId,
          }
        : null;
  const sidebarExplorer =
    sidebarOsPlacement === null
      ? null
      : preferredSidebarExplorer({
          desiredOsPlacement: sidebarOsPlacement,
          desiredWorktreeId: sidebarDesiredWorktreeId,
          explorers: explorers ?? [],
          layout: tabLayout,
        });
  const connectedExplorerPaneIds = useMemo(() => {
    if (projectOverviewPopoutTarget || explorerFileTarget) {
      return new Set<string>();
    }
    if (popoutTarget) return new Set([popoutTarget.paneId]);
    return new Set(
      tabLayout?.panes
        .filter(({ id }) => !unavailablePaneIds.has(id))
        .map(({ id }) => id) ?? [],
    );
  }, [
    explorerFileTarget,
    popoutTarget,
    projectOverviewPopoutTarget,
    tabLayout,
    unavailablePaneIds,
  ]);
  const openExplorerIds = useMemo(
    () => tabbedExplorerIds(tabLayout, connectedExplorerPaneIds),
    [connectedExplorerPaneIds, tabLayout],
  );
  const openExplorers = useMemo(
    () =>
      (explorers ?? []).filter((explorer) => openExplorerIds.has(explorer.id)),
    [explorers, openExplorerIds],
  );
  const selectedProjectIdRef = useRef(selectedProjectId);
  selectedProjectIdRef.current = selectedProjectId;
  const openCreatedTabRef = useRef(openCreatedTab);
  openCreatedTabRef.current = openCreatedTab;
  return {
    directoryTarget,
    openCreatedTabRef,
    openExplorerIds,
    openExplorers,
    selectedProjectIdRef,
    sidebarDesiredWorktreeId,
    sidebarExplorer,
    sidebarOsPlacement,
    sidebarDesiredWorkerId,
    sidebarFileDestinationError:
      sidebarOsPlacement === null
        ? "The selected surface's file destination is unavailable."
        : null,
  } as const;
}

type SidebarExplorerModel = ReturnType<typeof useSidebarExplorerModel>;

export function sidebarExplorerProvisioningDetails({
  sidebarOsPlacement = {},
  sidebarDesiredWorkerId,
  onlineWorkerIds,
  selectedProject,
  selectedProjectWorkerId,
  sidebarDesiredWorktreeId,
  sidebarExplorer,
}: {
  sidebarOsPlacement?: OsFilePlacement | null;
  sidebarDesiredWorkerId?: string | null;
  onlineWorkerIds: ReadonlySet<string>;
  selectedProject: ProjectSummary | undefined;
  selectedProjectWorkerId: string | null;
  sidebarDesiredWorktreeId: string | null;
  sidebarExplorer: ExplorerSummary | null;
}) {
  const sidebarFileWorkerId =
    sidebarExplorer?.activeWorkerId ??
    sidebarDesiredWorkerId ??
    selectedProjectWorkerId;
  const sidebarFileWorkerOnline = Boolean(
    sidebarFileWorkerId && onlineWorkerIds.has(sidebarFileWorkerId),
  );
  const sidebarExplorerCreationInput =
    sidebarOsPlacement !== null &&
    selectedProject?.setupStatus === "ready" &&
    selectedProject.source &&
    (!selectedProject.capabilities.worktrees || sidebarDesiredWorktreeId)
      ? {
          projectId: selectedProject.id,
          ...sidebarOsPlacement,
          ...(sidebarDesiredWorktreeId
            ? { worktreeId: sidebarDesiredWorktreeId }
            : {}),
        }
      : null;
  const sidebarExplorerCreationKey = sidebarExplorerCreationInput
    ? `${sidebarExplorerCreationInput.projectId}:${sidebarExplorerCreationInput.worktreeId ?? "default"}${sidebarOsPlacement?.cantripOsBindingId ? `:${sidebarOsPlacement.cantripOsBindingId}:${sidebarOsPlacement.cantripOsRuntimeGeneration}` : ""}`
    : null;
  const sidebarHasDesiredExplorer = Boolean(
    sidebarExplorerCreationInput &&
    sidebarExplorer &&
    sidebarOsPlacement &&
    sameOsFilePlacement(sidebarExplorer, sidebarOsPlacement) &&
    (!sidebarDesiredWorktreeId ||
      sidebarExplorer.worktreeId === sidebarDesiredWorktreeId),
  );
  return {
    sidebarExplorerCreationInput,
    sidebarExplorerCreationKey,
    sidebarFileWorkerId,
    sidebarFileWorkerOnline,
    sidebarHasDesiredExplorer,
  } as const;
}

export function useSidebarExplorerProvisioning({
  directDirectoryReads = false,
  visible = true,
  explorers,
  explorersIsSuccess,
  isPopout,
  lifecycle,
  model,
  mutations,
  queryClient,
  selectedProject,
  selectedProjectId,
  selectedProjectWorkerId,
  tabLayoutIsSuccess,
  workers,
}: {
  directDirectoryReads?: boolean;
  visible?: boolean;
  explorers: ExplorerSummary[] | undefined;
  explorersIsSuccess: boolean;
  isPopout: boolean;
  lifecycle: Pick<ExplorerLifecycleRefs, "sidebarExplorerCreationKeyRef">;
  model: Pick<
    SidebarExplorerModel,
    "sidebarDesiredWorktreeId" | "sidebarExplorer"
  > &
    Partial<
      Pick<
        SidebarExplorerModel,
        "sidebarOsPlacement" | "sidebarDesiredWorkerId" | "directoryTarget"
      >
    >;
  mutations: Pick<SidebarExplorerMutations, "createSidebarExplorerMutation">;
  queryClient: QueryClient;
  selectedProject: ProjectSummary | undefined;
  selectedProjectId: string | null;
  selectedProjectWorkerId: string | null;
  tabLayoutIsSuccess: boolean;
  workers: WorkerSummary[] | undefined;
}) {
  const { sidebarExplorerCreationKeyRef } = lifecycle;
  const {
    directoryTarget,
    sidebarDesiredWorktreeId,
    sidebarExplorer,
    sidebarOsPlacement,
    sidebarDesiredWorkerId,
  } = model;
  const { createSidebarExplorerMutation } = mutations;
  const onlineWorkerIds = useMemo(
    () =>
      new Set(
        (workers ?? [])
          .filter(({ online }) => online)
          .map(({ workerId }) => workerId),
      ),
    [workers],
  );
  const {
    sidebarExplorerCreationInput: legacyCreationInput,
    sidebarExplorerCreationKey,
    sidebarFileWorkerId: fallbackFileWorkerId,
    sidebarFileWorkerOnline,
    sidebarHasDesiredExplorer,
  } = sidebarExplorerProvisioningDetails({
    onlineWorkerIds,
    selectedProject,
    selectedProjectWorkerId,
    sidebarDesiredWorktreeId,
    sidebarExplorer,
    sidebarOsPlacement,
    sidebarDesiredWorkerId,
  });
  const sidebarFileWorkerId = directoryTarget?.workerId ?? fallbackFileWorkerId;
  const sidebarExplorerCreationInput = directoryTarget
    ? {
        projectId: directoryTarget.projectId,
        worktreeId: directoryTarget.worktreeId,
        cantripOsBindingId: directoryTarget.cantripOsBindingId,
        cantripOsRuntimeGeneration: directoryTarget.cantripOsRuntimeGeneration,
      }
    : legacyCreationInput;
  const actionScope = directoryTarget
    ? JSON.stringify(directoryTarget)
    : sidebarExplorerCreationKey;
  const directoryScope = JSON.stringify([actionScope, sidebarFileWorkerId]);
  const directoryScopeRef = useRef(directoryScope);
  directoryScopeRef.current = directoryScope;
  const pendingExplorer = useRef<{
    scope: string;
    promise: Promise<ExplorerSummary>;
  } | null>(null);
  const getSidebarFileExplorer = async () => {
    const identity = getClientSessionIdentitySnapshot();
    const assertCurrent = () => {
      if (
        !identity ||
        !clientSessionIdentityMatches(identity) ||
        directoryScopeRef.current !== directoryScope
      )
        throw new Error("The selected file checkout changed.");
    };
    assertCurrent();
    if (
      sidebarHasDesiredExplorer &&
      sidebarExplorer?.activeWorkerId === sidebarFileWorkerId
    )
      return sidebarExplorer;
    if (!sidebarExplorerCreationInput || !actionScope)
      throw new Error("The selected file checkout is unavailable.");
    const input = sidebarExplorerCreationInput;
    const scope = JSON.stringify([directoryScope, identity]);
    if (pendingExplorer.current?.scope === scope)
      return pendingExplorer.current.promise;
    const promise = (async () => {
      const available = await queryClient.fetchQuery({
        queryKey: ["explorers", input.projectId],
        queryFn: () => getExplorers(input.projectId),
        staleTime: 3_000,
      });
      assertCurrent();
      const existing = available.find(
        (candidate) =>
          candidate.projectId === input.projectId &&
          candidate.worktreeId === input.worktreeId &&
          (!sidebarFileWorkerId ||
            candidate.activeWorkerId === sidebarFileWorkerId) &&
          sameOsFilePlacement(candidate, input),
      );
      const explorer =
        existing ?? (await createSidebarExplorerMutation.mutateAsync(input));
      assertCurrent();
      return explorer;
    })();
    pendingExplorer.current = { scope, promise };
    try {
      return await promise;
    } finally {
      if (pendingExplorer.current?.promise === promise)
        pendingExplorer.current = null;
    }
  };
  useEffect(() => {
    if (
      directDirectoryReads ||
      !visible ||
      isPopout ||
      !explorersIsSuccess ||
      !tabLayoutIsSuccess ||
      !sidebarExplorerCreationInput ||
      !sidebarExplorerCreationKey ||
      sidebarHasDesiredExplorer ||
      createSidebarExplorerMutation.isPending ||
      sidebarExplorerCreationKeyRef.current === sidebarExplorerCreationKey
    ) {
      return;
    }
    sidebarExplorerCreationKeyRef.current = sidebarExplorerCreationKey;
    createSidebarExplorerMutation.mutate(sidebarExplorerCreationInput);
  }, [
    createSidebarExplorerMutation,
    directDirectoryReads,
    explorersIsSuccess,
    visible,
    isPopout,
    sidebarExplorerCreationInput,
    sidebarExplorerCreationKey,
    sidebarHasDesiredExplorer,
    sidebarExplorerCreationKeyRef,
    tabLayoutIsSuccess,
  ]);
  return {
    getSidebarFileExplorer,
    onlineWorkerIds,
    sidebarExplorerCreationInput,
    sidebarExplorerCreationKey,
    sidebarFileWorkerId,
    sidebarFileWorkerOnline: sidebarFileWorkerId
      ? onlineWorkerIds.has(sidebarFileWorkerId)
      : sidebarFileWorkerOnline,
  } as const;
}
