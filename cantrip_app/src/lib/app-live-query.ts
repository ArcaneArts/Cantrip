import { workerInferenceQueryKey } from "./worker-inference";
import { publishFileChangeActivity } from "./file-change-activity";
import { invalidatePendingWorkerInventory } from "./api/worker-wire";
import { invalidateProtectedWorktreeStatus } from "./api/repository-operations";
import {
  chatMessageSchema,
  codeGraphProjectStatusSchema,
  providerAuthLiveStatusSchema,
  workerInferenceStatusSchema,
  gitConflictListSchema,
  gitManagedOperationResponseSchema,
  gitStatusSchema,
  inferenceProgressSnapshotSchema,
  workspaceRepositoryDiscoveryProgressSchema,
} from "@cantrip/protocol";
import type {
  AppLiveResyncReason,
  AppLiveScope,
  AppLiveServerMessage,
  ChatMessage,
  ChatSummary,
  CodeGraphProjectStatus,
  CodexAuthStatus,
  GitConflictList,
  GitManagedOperationResponse,
  GitStatus,
  InferenceProgressSnapshot,
  WorkerObservationEnvelope,
  WorkerObservationEventIdentity,
  WorkspaceRepositoryDiscoverySnapshot,
  WorkerInferenceStatus,
} from "@cantrip/protocol";
import type {
  InfiniteData,
  Query,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import type { ConversationCatalogPage } from "./api/conversations";
import { chatMessageOpaqueSummarySchema } from "@cantrip/protocol/communication-content";
import { taskMessageOpaqueSummarySchema } from "@cantrip/protocol/tasks";

import { openChatMessageOpaqueSummary } from "./chat-message-encryption";
import {
  completeInferenceProgressTrace,
  inferenceProgressHistoryQueryKey,
  upsertInferenceProgressTrace,
  type InferenceProgressTrace,
} from "./inference-progress-history";
import {
  EMPTY_CHAT_MESSAGE_LIVE_OVERLAY,
  chatMessageLiveQueryKey,
  chatMessagePagesQueryKey,
  chatMessageProvisionalQueryKey,
  deleteFromChatMessageLiveOverlay,
  removeFromChatMessageLiveOverlay,
  scheduleWhenIdle,
  upsertChatMessageLiveOverlay,
  type ChatMessageLiveOverlay,
} from "./chat-message-history";
import { openTaskMessageOpaqueSummary } from "./task-message-encryption";
import { TaskQueryInvalidation } from "./task-query-invalidation";

type AppLiveEvent = Extract<AppLiveServerMessage, { type: "event" }>;

export interface AppLiveQueryBridgeStats {
  coalescedInvalidationCount: number;
  directlyAppliedEventCount: number;
  invalidatedQueryCount: number;
  invalidationFlushCount: number;
  receivedEventCount: number;
}

const MAX_TRACKED_CODEGRAPH_REVISIONS = 4_096;
const MAX_TRACKED_PROVIDER_AUTH_REVISIONS = 4_096;
const DEFERRED_INVALIDATION_MS = 100;

function projectScopeId(scope: AppLiveScope): string | null {
  return scope.kind === "project" ? scope.projectId : null;
}

export function appLiveEventQueryKeys(event: AppLiveEvent): QueryKey[] {
  const projectId = projectScopeId(event.scope);
  switch (event.resource) {
    case "project-alert": {
      const alertProject = projectId ?? event.entityId;
      return [
        ["project-alert-counts"],
        alertProject ? ["project-alerts", alertProject] : ["project-alerts"],
      ];
    }
    case "server":
      return [["server-bootstrap"]];
    case "council-notification":
      return [["council-notifications"]];
    case "account-session":
      return [["account-sessions"]];
    case "account-resource-usage":
      return [["account-resource-usage"], ["account-resource-usage-history"]];
    case "settings":
      return [["settings"], ["code-settings-worker-status"]];
    case "worker-inference":
      return event.entityId
        ? [workerInferenceQueryKey(event.entityId)]
        : [["worker-inference"]];
    case "provider-auth":
      return [["codex-auth"]];
    case "policy":
      return [
        ["policies"],
        ["workspace-policy-assignments"],
        ["project-policy-assignments"],
        ["effective-policies"],
        ...(event.entityId ? [["policy", event.entityId]] : []),
      ];
    case "worker":
      return [
        ["worker-inference"],
        ["workers"],
        ["worker-management"],
        ["worker-enrollment-status"],
        ["desktop-worker-enrollment-status"],
        ["chat-sync"],
      ];
    case "worker-availability":
      return [
        ["worker-inference"],
        ["workers"],
        ["worker-management"],
        ["worker-enrollment-status"],
        ["desktop-worker-enrollment-status"],
        ["chat-sync"],
        ["project-repository-stats"],
        ["run-configurations"],
      ];
    case "project":
      return projectId
        ? [
            ["projects"],
            ["project-workspaces"],
            ["project-tab-layout", projectId],
          ]
        : [["projects"], ["project-workspaces"]];
    case "project-automation":
      if (event.scope.kind === "chat") {
        return [
          ["council-automations", event.scope.chatId],
          ["council-automation-runs", event.scope.chatId],
        ];
      }
      return projectId
        ? [["project-automations", projectId]]
        : [["project-automations"]];
    case "project-token-usage":
      return projectId
        ? [["project-token-usage", projectId]]
        : [["project-token-usage"]];
    case "project-replica-job":
      return projectId
        ? [
            ["project-replica-jobs", projectId],
            ...(event.entityId
              ? [["project-replica-job", event.entityId]]
              : []),
          ]
        : [["project-replica-jobs"]];
    case "project-folder-setup-job":
      return projectId
        ? [["project-folder-setup", projectId], ["projects"]]
        : [["project-folder-setup"], ["projects"]];
    case "workspace-repository-discovery-job":
      return event.entityId
        ? [
            ["workspace-repository-discovery", event.entityId],
            ["projects"],
            ["project-workspaces"],
          ]
        : [
            ["workspace-repository-discovery"],
            ["projects"],
            ["project-workspaces"],
          ];
    case "project-github-conversion-job":
      return projectId
        ? [
            ["project-github-conversion", projectId],
            ["projects"],
            ["worktrees", projectId],
            ["worktree-status", projectId],
            ["github-repositories"],
          ]
        : [["project-github-conversion"], ["projects"]];
    case "project-tab-layout":
      if (event.payload?.kind === "workspace-ownership") return [];
      return projectId
        ? [["project-tab-layout", projectId]]
        : event.scope.kind === "current-user"
          ? [["project-tab-layout"]]
          : [];
    case "worktree":
      return projectId
        ? [
            ["worktrees", projectId],
            ["run-configurations", projectId],
          ]
        : event.scope.kind === "current-user"
          ? [["worktrees"], ["run-configurations"]]
          : [];
    case "worktree-status":
      return projectId
        ? [
            event.entityId
              ? ["task-git-changes", projectId, event.entityId]
              : ["task-git-changes", projectId],
            event.entityId
              ? ["worktree-status", projectId, event.entityId]
              : ["worktree-status", projectId],
            event.entityId
              ? ["worktree-history", projectId, event.entityId]
              : ["worktree-history", projectId],
            event.entityId
              ? ["git-graph-snapshot", projectId, event.entityId]
              : ["git-graph-snapshot", projectId],
            event.entityId
              ? ["git-graph-metrics", projectId, event.entityId]
              : ["git-graph-metrics", projectId],
            event.entityId
              ? ["git-graph-commit-overlay", projectId, event.entityId]
              : ["git-graph-commit-overlay", projectId],
          ]
        : event.scope.kind === "current-user"
          ? [["worktree-status"]]
          : [];
    case "codegraph-status":
      return projectId
        ? [
            event.entityId
              ? ["codegraph", projectId, event.entityId]
              : ["codegraph", projectId],
          ]
        : [];
    case "git-operation":
      return projectId
        ? [
            ["git-operation", projectId],
            ["project-repository-stats", projectId],
          ]
        : event.scope.kind === "current-user"
          ? [["git-operation"]]
          : [];
    case "git-conflict":
      return projectId
        ? [
            event.entityId
              ? ["git-conflicts", projectId, event.entityId]
              : ["git-conflicts", projectId],
            event.entityId
              ? ["git-conflict", projectId, event.entityId]
              : ["git-conflict", projectId],
          ]
        : event.scope.kind === "current-user"
          ? [["git-conflicts"]]
          : [];
    case "chat-preparation": {
      const chatId =
        event.scope.kind === "chat" ? event.scope.chatId : event.entityId;
      return chatId ? [["managed-chat-preparation", chatId]] : [];
    }
    case "chat":
      return projectId
        ? [
            ["chats", projectId],
            ["archived-chats", projectId],
          ]
        : event.scope.kind === "chat"
          ? [
              ["standalone-chats"],
              ["council", "chat", event.scope.chatId],
              ["messages", event.scope.chatId],
              ["chat-runtime-selection", event.scope.chatId],
              ["native-settings", event.scope.chatId],
              ["native-runtime-handoffs", event.scope.chatId],
              ["task-dashboard", event.scope.chatId],
            ]
          : event.scope.kind === "current-user"
            ? [
                ["chats"],
                ["standalone-chats"],
                ["archived-standalone-chats"],
                ["council"],
              ]
            : [];
    case "task":
      return projectId
        ? [
            ["project-task-workload", projectId],
            ["project-task-pause", projectId],
          ]
        : event.scope.kind === "chat"
          ? [
              ["task", event.scope.chatId],
              ["task-dashboard", event.scope.chatId],
              ["project-task-workload"],
              ["native-runtime-handoffs", event.scope.chatId],
            ]
          : event.entityId
            ? [
                ["task", event.entityId],
                ["task-dashboard", event.entityId],
              ]
            : [["tasks"], ["task-dashboard"]];
    case "chat-import-job":
      return projectId
        ? [
            ["chat-import-jobs", projectId],
            ...(event.entityId ? [["chat-import-job", event.entityId]] : []),
            ["external-chat-history", projectId],
            ["chats", projectId],
            ["project-tab-layout", projectId],
          ]
        : [["chat-import-jobs"]];
    case "chat-relocation-job":
      return event.scope.kind === "chat"
        ? [
            ["chat-relocation-jobs", event.scope.chatId],
            ...(event.entityId
              ? [["chat-relocation-job", event.entityId]]
              : []),
          ]
        : [];
    case "chat-message":
      return projectId
        ? [["project-task-workload", projectId]]
        : event.scope.kind === "chat"
          ? [
              ["messages", event.scope.chatId],
              ["message-history", event.scope.chatId],
              ["project-task-workload"],
            ]
          : [];
    case "chat-files":
      return event.scope.kind === "chat"
        ? [["standalone-chat-files", event.scope.chatId]]
        : [];
    case "chat-queue":
      return event.scope.kind === "chat"
        ? [["prompt-queue", event.scope.chatId]]
        : [];
    case "chat-goal":
      return projectId
        ? [["project-task-workload", projectId]]
        : event.scope.kind === "chat"
          ? [
              ["goal", event.scope.chatId],
              ["task-dashboard", event.scope.chatId],
              ["project-task-workload"],
            ]
          : [];
    case "chat-plan":
      return projectId
        ? [["project-task-workload", projectId]]
        : event.scope.kind === "chat"
          ? [["plan", event.scope.chatId], ["project-task-workload"]]
          : [];
    case "inference-progress":
      return [];
    case "agent-interaction":
      return projectId
        ? [["project-task-workload", projectId]]
        : event.scope.kind === "chat"
          ? [["agent-requests", event.scope.chatId], ["project-task-workload"]]
          : [];
    case "terminal":
      return projectId
        ? [["terminals", projectId]]
        : event.scope.kind === "current-user"
          ? [["terminals"]]
          : [];
    case "run":
      return projectId
        ? [
            ["run-configuration-runtimes", projectId],
            ["terminals", projectId],
          ]
        : event.scope.kind === "current-user"
          ? [["run-configuration-runtimes"], ["terminals"]]
          : [];
    case "run-configuration":
      return projectId
        ? [
            ["run-configurations", projectId],
            ["run-configuration-secrets", projectId],
            ...(event.entityId
              ? [["run-configuration", projectId, event.entityId]]
              : []),
          ]
        : event.scope.kind === "current-user"
          ? [["run-configurations"], ["run-configuration-secrets"]]
          : [];
    case "file-document":
      return projectId
        ? [["file-documents", projectId]]
        : event.scope.kind === "current-user"
          ? [["file-documents"]]
          : [];
    case "explorer":
      return projectId
        ? [["explorers", projectId]]
        : event.scope.kind === "current-user"
          ? [["explorers"]]
          : [];
    case "explorer-filesystem":
      return projectId
        ? [
            event.entityId
              ? ["explorer-directory", projectId, event.entityId]
              : ["explorer-directory", projectId],
            event.entityId
              ? ["explorer-directory-commits", projectId, event.entityId]
              : ["explorer-directory-commits", projectId],
            ["project-repository-stats", projectId],
          ]
        : [];
    case "browser":
      return projectId
        ? [["browsers", projectId]]
        : event.scope.kind === "current-user"
          ? [["browsers"]]
          : [];
    case "code-tab":
      return projectId
        ? [["code-tabs", projectId]]
        : event.scope.kind === "current-user"
          ? [["code-tabs"]]
          : [];
    case "project-view":
      return projectId
        ? [["project-views", projectId]]
        : event.scope.kind === "current-user"
          ? [["project-views"]]
          : [];
    case "remote-desktop":
      return [
        ...(projectId ? [["project-views", projectId]] : []),
        ...(event.entityId
          ? [["remote-desktop", event.entityId]]
          : event.scope.kind === "current-user"
            ? [["remote-desktop"]]
            : []),
      ];
    case "tunnel":
      return [
        ["tunnels"],
        ...(projectId ? [["project-tunnels", projectId]] : []),
      ];
    case "customization":
      return event.scope.kind === "chat"
        ? [
            ["chat-customizations", event.scope.chatId, "inventory"],
            ["skills", event.scope.chatId],
          ]
        : [
            ["settings-skills"],
            ...(projectId ? [["settings-skills", projectId]] : []),
          ];
    default:
      return [];
  }
}

export function appLiveScopeQueryKeys(scope: AppLiveScope): QueryKey[] {
  switch (scope.kind) {
    case "current-user":
      return [
        ["council-notifications"],
        ["worker-inference"],
        ["project-alert-counts"],
        ["project-alerts"],
        ["server-bootstrap"],
        ["account-sessions"],
        ["account-resource-usage"],
        ["account-resource-usage-history"],
        ["settings"],
        ["code-settings-worker-status"],
        ["codex-auth"],
        ["policies"],
        ["policy-templates"],
        ["workspace-policy-assignments"],
        ["project-policy-assignments"],
        ["effective-policies"],
        ["workers"],
        ["worker-management"],
        ["worker-enrollment-status"],
        ["desktop-worker-enrollment-status"],
        ["projects"],
        ["project-workspaces"],
        ["workspace-repository-discovery"],
        ["tunnels"],
      ];
    case "project":
      return [
        ["projects", "entry", scope.projectId],
        ["project-alert-counts"],
        ["project-alerts", scope.projectId],
        ["project-policy-assignments", scope.projectId],
        ["effective-policies", scope.projectId],
        ["project-replica-jobs", scope.projectId],
        ["project-automations", scope.projectId],
        ["project-token-usage", scope.projectId],
        ["project-folder-setup", scope.projectId],
        ["project-github-conversion", scope.projectId],
        ["project-tab-layout", scope.projectId],
        ["project-task-workload", scope.projectId],
        ["project-task-pause", scope.projectId],
        ["worktrees", scope.projectId],
        ["worktree-status", scope.projectId],
        ["worktree-status-summary", scope.projectId],
        ["codegraph", scope.projectId],
        ["worktree-history", scope.projectId],
        ["git-graph-snapshot", scope.projectId],
        ["git-graph-metrics", scope.projectId],
        ["git-graph-commit-overlay", scope.projectId],
        ["git-operation", scope.projectId],
        ["git-conflicts", scope.projectId],
        ["git-conflict", scope.projectId],
        ["chat-import-jobs", scope.projectId],
        ["chats", scope.projectId],
        ["managed-chat-preparation"],
        ["terminals", scope.projectId],
        ["run-configuration-runtimes", scope.projectId],
        ["run-configurations", scope.projectId],
        ["run-configuration-secrets", scope.projectId],
        ["explorers", scope.projectId],
        ["file-documents", scope.projectId],
        ["explorer-directory", scope.projectId],
        ["explorer-directory-commits", scope.projectId],
        ["browsers", scope.projectId],
        ["code-tabs", scope.projectId],
        ["project-views", scope.projectId],
        ["project-repository-stats", scope.projectId],
        ["project-tunnels", scope.projectId],
      ];
    case "chat":
      return [
        ["standalone-chats"],
        ["council", "chat", scope.chatId],
        ["chat-sync", scope.chatId],
        ["chat-runtime-selection", scope.chatId],
        ["native-settings", scope.chatId],
        ["native-runtime-handoffs", scope.chatId],
        ["managed-chat-preparation", scope.chatId],
        ["chat-relocation-jobs", scope.chatId],
        ["messages", scope.chatId],
        ["task", scope.chatId],
        ["task-dashboard", scope.chatId],
        ["prompt-queue", scope.chatId],
        ["goal", scope.chatId],
        ["plan", scope.chatId],
        ["agent-requests", scope.chatId],
        ["permission-profiles", scope.chatId],
        ["skills", scope.chatId],
        ["chat-customizations", scope.chatId, "inventory"],
      ];
    default:
      return [];
  }
}

function uniqueQueryKeys(keys: QueryKey[]): QueryKey[] {
  const unique = new Map<string, QueryKey>();
  for (const key of keys) unique.set(JSON.stringify(key), key);
  return [...unique.values()];
}

function activeSnapshotKeys(scope: AppLiveScope): QueryKey[] {
  switch (scope.kind) {
    case "current-user":
      return [["server-bootstrap"], ["workers"]];
    case "project":
      return [
        ["projects", "entry", scope.projectId],
        ["project-tab-layout", scope.projectId],
        ["worktrees", scope.projectId, "placements"],
        ["explorer-directory", scope.projectId],
        ["chats", scope.projectId, "conversations", "active"],
        ["chats", scope.projectId, "detail"],
      ];
    case "chat":
      return [
        chatMessagePagesQueryKey(scope.chatId),
        ["chat-runtime-selection", scope.chatId],
        ["prompt-queue", scope.chatId],
        ["council", "chat", scope.chatId],
      ];
    default:
      return [];
  }
}

const MAX_DIRECT_OBSERVATION_STATE = 4_096;
const PROVISIONAL_MESSAGE_SEQUENCE_BASE =
  Number.MAX_SAFE_INTEGER - MAX_DIRECT_OBSERVATION_STATE;

// Recover every family the worker stream can affect. A gap can include events
// from projects the worker has yet to report.
const workerObservationRecoveryFamilies = new Set([
  "explorer-directory",
  "explorer-directory-commits",
  "explorer-file",
  "project-repository-stats",
  "worktrees",
  "worktree-status",
  "worktree-history",
  "task-git-changes",
  "git-graph-snapshot",
  "git-graph-metrics",
  "git-graph-commit-overlay",
  "git-operation",
  "terminals",
  "run-configuration-runtimes",
  "codegraph",
  "run-configurations",
  "run-configuration-secrets",
  "run-configuration",
  "messages",
  "message-history",
]);

interface ProvisionalMessageState {
  chatId: string;
  contentFingerprint: string;
  messageId: string;
  protectedFingerprint: string | null;
  sourceEvent: WorkerObservationEventIdentity;
  workerId: string;
}

interface ProvisionalInferenceState {
  chatId: string;
  cycle: number;
  kind: "clear" | "progress";
  requestId: string;
  sequence: number;
  workerId: string;
}

function observationIdentityKey(
  identity: WorkerObservationEventIdentity,
): string {
  return `${identity.operationId}\0${identity.turnId ?? ""}\0${identity.messageId ?? ""}\0${identity.sequence}`;
}

function observationLineageKey(
  identity: WorkerObservationEventIdentity,
): string {
  return `${identity.operationId}\0${identity.turnId ?? ""}\0${identity.messageId ?? ""}`;
}

function messageObservationIdentities(
  message: ChatMessage,
): WorkerObservationEventIdentity[] {
  return message.content.flatMap((content) =>
    (content.type === "text" || content.type === "activity") &&
    content.sourceEvent
      ? [content.sourceEvent]
      : [],
  );
}

function messageIsAuthoritativeFinal(message: ChatMessage): boolean {
  return message.content.some(
    (content) =>
      content.type === "text" &&
      content.phase === "final_answer" &&
      content.streaming !== true,
  );
}

function messageTurnIds(message: ChatMessage): Set<string> {
  const ids = new Set<string>();
  for (const content of message.content) {
    if (content.type === "text") {
      const turnId = content.sourceEvent?.turnId ?? content.correlation?.turnId;
      if (turnId) ids.add(turnId);
    } else if (content.type === "activity") {
      const turnId =
        content.sourceEvent?.turnId ?? content.activity.correlation?.turnId;
      if (turnId) ids.add(turnId);
    }
  }
  return ids;
}

function protectedContentFingerprint(value: {
  protectedContent: unknown;
}): string {
  return JSON.stringify(value.protectedContent);
}

function messageContentFingerprint(message: ChatMessage): string {
  return JSON.stringify(
    message.content.map((content) => {
      if (content.type === "text" || content.type === "activity") {
        const { sourceEvent: _sourceEvent, ...stable } = content;
        return stable;
      }
      return content;
    }),
  );
}

function provisionalMessageSequence(continuitySequence: number): number {
  return (
    PROVISIONAL_MESSAGE_SEQUENCE_BASE +
    Math.min(continuitySequence, MAX_DIRECT_OBSERVATION_STATE - 1)
  );
}

function directObservationQueryKeys(
  envelope: WorkerObservationEnvelope,
  queryClient: QueryClient,
): QueryKey[] {
  if (envelope.payload.topic === "chat-progress") return [];
  const notification = envelope.payload.notification;
  switch (notification.type) {
    case "worktree.filesystem.changed": {
      const projectScope = notification.projectId
        ? [notification.projectId]
        : [];
      const worktreeScope =
        notification.projectId && notification.worktreeId
          ? [notification.projectId, notification.worktreeId]
          : projectScope;
      const files = notification.changes?.length
        ? queryClient.getQueryCache().findAll({ queryKey: ["explorer-file"] })
        : null;
      const changedPaths =
        notification.changes?.map(({ path }) => path.replaceAll("\\", "/")) ??
        [];
      return [
        ["explorer-directory", ...worktreeScope],
        ["explorer-directory-commits", ...worktreeScope],
        ...(files
          ? files
              .filter(({ queryKey: [, , path, , projectId, worktreeId] }) => {
                if (
                  notification.projectId &&
                  typeof projectId === "string" &&
                  projectId !== notification.projectId
                )
                  return false;
                if (
                  notification.worktreeId &&
                  typeof worktreeId === "string" &&
                  worktreeId !== notification.worktreeId
                )
                  return false;
                if (typeof path !== "string") return true;
                const file = path.replaceAll("\\", "/");
                return changedPaths.some(
                  (changed) =>
                    file === changed || file.startsWith(`${changed}/`),
                );
              })
              .map(({ queryKey }) => queryKey)
          : [["explorer-file"]]),
        ["project-repository-stats", ...projectScope],
      ];
    }
    case "worktree.inventory.observed": {
      const projectScope = notification.projectId
        ? [notification.projectId]
        : [];
      return [
        ["worktrees", ...projectScope],
        ["worktree-status", ...projectScope],
      ];
    }
    case "worktree.status.observed": {
      const projectScope = notification.projectId
        ? [notification.projectId]
        : [];
      const worktreeScope =
        notification.projectId && notification.worktreeId
          ? [notification.projectId, notification.worktreeId]
          : projectScope;
      return [
        ["worktrees", ...projectScope],
        ["worktree-status", ...worktreeScope],
        ["worktree-history", ...worktreeScope],
        ["task-git-changes", ...worktreeScope],
        ["git-graph-snapshot", ...worktreeScope],
        ["git-graph-metrics", ...worktreeScope],
        ["git-graph-commit-overlay", ...worktreeScope],
      ];
    }
    case "git.operation.observed":
      return [
        ["git-operation", notification.projectId],
        ["worktree-status", notification.projectId, notification.worktreeId],
        ["project-repository-stats", notification.projectId],
      ];
    case "terminal.runtime.observed":
      return [["terminals"], ["run-configuration-runtimes"]];
    case "codegraph.status.observed":
      return [
        [
          "codegraph",
          notification.status.projectId,
          notification.status.worktreeId,
        ],
      ];
    case "project.run-configuration-runtime.observed":
      return [
        ["run-configuration-runtimes", notification.observation.projectId],
        ["terminals", notification.observation.projectId],
      ];
    case "project.run-configuration-definitions.changed":
      return [
        ["run-configurations", notification.projectId],
        ["run-configuration-secrets", notification.projectId],
        ...(notification.change.id
          ? [
              [
                "run-configuration",
                notification.projectId,
                notification.change.id,
              ],
            ]
          : []),
      ];
  }
  return [];
}

export class AppLiveQueryBridge {
  readonly #codeGraphRevisions = new Map<string, number>();
  readonly #gitConflictRevisions = new Map<string, number>();
  readonly #gitOperationRevisions = new Map<string, number>();
  readonly #inferenceProgressCursors = new Map<string, number>();
  readonly #messageCursors = new Map<string, number>();
  readonly #providerAuthRevisions = new Map<string, number>();
  readonly #provisionalInference = new Map<string, ProvisionalInferenceState>();
  readonly #provisionalMessages = new Map<string, ProvisionalMessageState>();
  readonly #pendingKeys = new Map<string, QueryKey>();
  readonly #deferredRecovery = new Set<Query>();
  readonly #queryClient: QueryClient;
  readonly #taskInvalidation: TaskQueryInvalidation;
  readonly #workerObservationKeys = new Map<
    string,
    { queryKey: QueryKey; workerId: string }
  >();
  #coalescedInvalidationCount = 0;
  #coalescedFlushTimer: ReturnType<typeof setTimeout> | null = null;
  #deferredRecoveryScheduled = false;
  #directlyAppliedEventCount = 0;
  #flushScheduled = false;
  #invalidatedQueryCount = 0;
  #invalidationFlushCount = 0;
  #receivedEventCount = 0;

  constructor(queryClient: QueryClient) {
    this.#queryClient = queryClient;
    this.#taskInvalidation = new TaskQueryInvalidation(queryClient);
  }

  async handleWorkerObservation(
    workerId: string,
    envelope: WorkerObservationEnvelope,
  ): Promise<void> {
    if (envelope.payload.topic === "chat-progress") {
      await this.#applyDirectChatObservation(workerId, envelope);
      return;
    }
    if (envelope.payload.notification.type === "codegraph.status.observed") {
      const status = envelope.payload.notification.status;
      this.#queryClient.setQueryData<CodeGraphProjectStatus>(
        ["codegraph", status.projectId, status.worktreeId],
        status,
      );
    }
    if (envelope.payload.notification.type === "worktree.filesystem.changed") {
      publishFileChangeActivity(this.#queryClient, {
        workerId,
        notification: envelope.payload.notification,
      });
    }
    const queryKeys = directObservationQueryKeys(envelope, this.#queryClient);
    this.#rememberWorkerObservationKeys(workerId, queryKeys);
    this.#enqueueInvalidations(queryKeys, true);
  }

  async recoverWorkerObservations(
    workerId: string,
    mode: "affected" | "unbounded" = "unbounded",
  ): Promise<void> {
    const queryKeys = this.#takeWorkerObservationKeys(workerId);
    for (const [key, state] of [...this.#provisionalMessages]) {
      if (state.workerId !== workerId) continue;
      queryKeys.push(chatMessagePagesQueryKey(state.chatId));
      this.#removeProvisionalMessage(state.chatId, state.messageId);
      this.#provisionalMessages.delete(key);
    }
    for (const [key, state] of [...this.#provisionalInference]) {
      if (state.workerId !== workerId) continue;
      if (state.kind === "progress") {
        this.#queryClient.setQueryData<InferenceProgressSnapshot | null>(
          ["inference-progress", state.chatId],
          (current) =>
            current?.requestId === state.requestId &&
            current.cycle === state.cycle &&
            current.sequence === state.sequence
              ? null
              : (current ?? null),
        );
        this.#queryClient.setQueryData<InferenceProgressTrace[]>(
          inferenceProgressHistoryQueryKey(state.chatId),
          (current) =>
            (current ?? []).filter(
              ({ progress }) =>
                progress.requestId !== state.requestId ||
                progress.cycle !== state.cycle ||
                progress.sequence !== state.sequence,
            ),
        );
      }
      this.#provisionalInference.delete(key);
    }
    if (mode === "unbounded") {
      for (const [id, key] of this.#pendingKeys) {
        if (workerObservationRecoveryFamilies.has(String(key[0])))
          this.#pendingKeys.delete(id);
      }
      this.#enqueueInvalidations(
        Array.from(workerObservationRecoveryFamilies, (family) => [family]),
        false,
      );
    } else {
      this.#enqueueInvalidations(uniqueQueryKeys(queryKeys), false);
    }
    if (this.#coalescedFlushTimer) {
      clearTimeout(this.#coalescedFlushTimer);
      this.#coalescedFlushTimer = null;
    }
    await this.#flush();
  }

  handleEvent(event: AppLiveEvent): void {
    this.#receivedEventCount += 1;
    if (event.resource === "worker" || event.resource === "worker-availability")
      invalidatePendingWorkerInventory();
    const worktreeStatus = this.#applyWorktreeStatusEvent(event);
    const directlyApplied =
      this.#applyChatMessageEvent(event) ||
      this.#applyChatCompletionRead(event) ||
      this.#applyInferenceProgressEvent(event) ||
      this.#applyCodeGraphStatusEvent(event) ||
      this.#applyProviderAuthEvent(event) ||
      this.#applyWorkerInferenceEvent(event) ||
      this.#applyWorkspaceRepositoryDiscoveryProgressEvent(event) ||
      this.#applyGitOperationEvent(event) ||
      this.#applyGitConflictEvent(event) ||
      worktreeStatus.applied;
    if (directlyApplied) {
      this.#directlyAppliedEventCount += 1;
      if (event.resource !== "worktree-status") return;
    }
    const queryKeys = appLiveEventQueryKeys(event).filter((key) => {
      if (directlyApplied && key[0] === "worktree-status") return false;
      return !(
        worktreeStatus.applied &&
        !worktreeStatus.revisionChanged &&
        [
          "worktree-history",
          "git-graph-snapshot",
          "git-graph-metrics",
          "git-graph-commit-overlay",
        ].includes(String(key[0]))
      );
    });
    this.#enqueueInvalidations(queryKeys, event.resource === "customization");
  }

  async #applyDirectChatObservation(
    workerId: string,
    envelope:
      | Extract<
          WorkerObservationEnvelope,
          { payload: { topic: "chat-progress" } }
        >
      | WorkerObservationEnvelope,
  ): Promise<void> {
    if (envelope.payload.topic !== "chat-progress") return;
    const payload = envelope.payload;
    const event = payload.event;
    if (event.type === "agent.inference-progress") {
      const progress = event.progress;
      const key = `${payload.chatId}\0${progress.requestId}\0${progress.cycle}`;
      if (progress.kind === "clear") {
        const current =
          this.#queryClient.getQueryData<InferenceProgressSnapshot | null>([
            "inference-progress",
            payload.chatId,
          ]);
        if (
          current?.requestId === progress.requestId &&
          current.cycle === progress.cycle &&
          current.sequence <= progress.sequence
        ) {
          this.#queryClient.setQueryData(
            ["inference-progress", payload.chatId],
            null,
          );
          this.#queryClient.setQueryData<InferenceProgressTrace[]>(
            inferenceProgressHistoryQueryKey(payload.chatId),
            (traces) =>
              completeInferenceProgressTrace(
                traces,
                current,
                progress.observedAt,
              ),
          );
        }
        this.#rememberProvisionalInference(key, {
          chatId: payload.chatId,
          cycle: progress.cycle,
          kind: "clear",
          requestId: progress.requestId,
          sequence: progress.sequence,
          workerId,
        });
        return;
      }
      const current =
        this.#queryClient.getQueryData<InferenceProgressSnapshot | null>([
          "inference-progress",
          payload.chatId,
        ]);
      if (
        current?.requestId === progress.requestId &&
        current.cycle === progress.cycle &&
        current.sequence > progress.sequence
      ) {
        return;
      }
      this.#queryClient.setQueryData<InferenceProgressSnapshot>(
        ["inference-progress", payload.chatId],
        progress,
      );
      this.#queryClient.setQueryData<InferenceProgressTrace[]>(
        inferenceProgressHistoryQueryKey(payload.chatId),
        (traces) => upsertInferenceProgressTrace(traces, progress),
      );
      this.#rememberProvisionalInference(key, {
        chatId: payload.chatId,
        cycle: progress.cycle,
        kind: "progress",
        requestId: progress.requestId,
        sequence: progress.sequence,
        workerId,
      });
      return;
    }

    const sequence = provisionalMessageSequence(envelope.continuitySequence);
    const common = {
      chatId: payload.chatId,
      contextKind: payload.contextKind,
      worktreeId: payload.worktreeId,
      scratchRootId: payload.scratchRootId,
      executionLaneId: payload.executionLaneId,
      sequence,
      modelId: null,
      modelRouteId: null,
      providerId: null,
      providerName: null,
      providerModelName: null,
      appliedReasoningEffort: null,
      reasoningAdjusted: false,
      createdAt: envelope.observedAt,
    } as const;
    let message: ChatMessage | null = null;
    let protectedFingerprint: string | null = null;
    if (event.type === "agent.message") {
      message = {
        ...common,
        id: `provisional-message:${event.message.id}`,
        role: "assistant",
        mode: "default",
        reasoningEffort: null,
        content: [
          {
            type: "text",
            text: event.message.text,
            phase: event.message.phase,
            ...(event.message.streaming ? { streaming: true } : {}),
            correlation: event.message.correlation,
            ...(event.message.agentScope
              ? { agentScope: event.message.agentScope }
              : {}),
            sourceEvent: envelope.identity,
          },
        ],
      };
    } else if (event.type === "agent.activity") {
      message = {
        ...common,
        id: `provisional-activity:${event.activity.id}`,
        role: "assistant",
        mode: "default",
        reasoningEffort: null,
        content: [
          {
            type: "activity",
            activity: event.activity,
            sourceEvent: envelope.identity,
          },
        ],
      };
    } else if (event.type === "agent.protected-message") {
      protectedFingerprint = protectedContentFingerprint(event.message);
      message = await openChatMessageOpaqueSummary({
        ...event.message.classification,
        ...common,
        id: event.message.id,
        protectedContent: event.message.protectedContent,
        reasoningEffort: event.message.reasoningEffort,
        idempotencyKey: event.message.idempotencyKey,
      }).catch(() => null);
    } else if (
      event.type === "agent.protected-task-message" &&
      payload.contextKind === "project" &&
      payload.worktreeId
    ) {
      protectedFingerprint = protectedContentFingerprint(event.message);
      message = await openTaskMessageOpaqueSummary({
        ...event.message.classification,
        id: event.message.id,
        chatId: payload.chatId,
        worktreeId: payload.worktreeId,
        executionLaneId: payload.executionLaneId,
        sequence,
        protectedContent: event.message.protectedContent,
        modelId: null,
        modelRouteId: null,
        providerId: null,
        providerName: null,
        providerModelName: null,
        reasoningEffort: event.message.reasoningEffort,
        appliedReasoningEffort: null,
        reasoningAdjusted: false,
        idempotencyKey: event.message.idempotencyKey,
        createdAt: envelope.observedAt,
      }).catch(() => null);
    }
    if (!message) return;
    const state: ProvisionalMessageState = {
      chatId: payload.chatId,
      contentFingerprint: messageContentFingerprint(message),
      messageId: message.id,
      protectedFingerprint,
      sourceEvent: envelope.identity,
      workerId,
    };
    const stateKey = `${payload.chatId}\0${message.id}`;
    this.#provisionalMessages.delete(stateKey);
    this.#provisionalMessages.set(stateKey, state);
    this.#queryClient.setQueryData<ChatMessageLiveOverlay>(
      chatMessageProvisionalQueryKey(payload.chatId),
      (current) => upsertChatMessageLiveOverlay(current, message!),
    );
    while (this.#provisionalMessages.size > MAX_DIRECT_OBSERVATION_STATE) {
      const oldest = this.#provisionalMessages.entries().next().value;
      if (!oldest) break;
      const [oldestKey, oldestState] = oldest;
      this.#provisionalMessages.delete(oldestKey);
      this.#removeProvisionalMessage(oldestState.chatId, oldestState.messageId);
    }
  }

  #rememberProvisionalInference(
    key: string,
    state: ProvisionalInferenceState,
  ): void {
    this.#provisionalInference.delete(key);
    this.#provisionalInference.set(key, state);
    while (this.#provisionalInference.size > MAX_DIRECT_OBSERVATION_STATE) {
      const oldest = this.#provisionalInference.keys().next().value;
      if (oldest === undefined) break;
      this.#provisionalInference.delete(oldest);
    }
  }

  #removeProvisionalMessage(chatId: string, messageId: string): void {
    this.#queryClient.setQueryData<ChatMessageLiveOverlay>(
      chatMessageProvisionalQueryKey(chatId),
      (current) => removeFromChatMessageLiveOverlay(current, messageId),
    );
  }

  #reconcileCanonicalMessage(
    message: ChatMessage,
    protectedFingerprint: string | null,
  ): void {
    const canonicalIdentities = messageObservationIdentities(message);
    const canonicalKeys = new Set(
      canonicalIdentities.map(observationIdentityKey),
    );
    const canonicalLineages = new Set(
      canonicalIdentities.map(observationLineageKey),
    );
    const canonicalOperationIds = new Set(
      canonicalIdentities.map(({ operationId }) => operationId),
    );
    const canonicalTurnIds = messageTurnIds(message);
    const canonicalContentFingerprint = messageContentFingerprint(message);
    const finalMessage = messageIsAuthoritativeFinal(message);
    for (const [key, state] of [...this.#provisionalMessages]) {
      if (state.chatId !== message.chatId) continue;
      const sameMessage = state.messageId === message.id;
      const sameSource = canonicalKeys.has(
        observationIdentityKey(state.sourceEvent),
      );
      const sameLineage = canonicalLineages.has(
        observationLineageKey(state.sourceEvent),
      );
      const finalLineage =
        finalMessage &&
        canonicalLineages.has(observationLineageKey(state.sourceEvent));
      const finalTurn =
        finalMessage &&
        (canonicalOperationIds.has(state.sourceEvent.operationId) ||
          (state.sourceEvent.turnId !== null &&
            canonicalTurnIds.has(state.sourceEvent.turnId)));
      const sameContentRevision =
        (sameMessage || sameLineage) &&
        state.contentFingerprint === canonicalContentFingerprint;
      const sameProtectedRevision =
        sameMessage &&
        protectedFingerprint !== null &&
        state.protectedFingerprint !== null &&
        protectedFingerprint === state.protectedFingerprint;
      if (
        !sameSource &&
        !finalLineage &&
        !finalTurn &&
        !sameContentRevision &&
        !sameProtectedRevision &&
        !(sameMessage && finalMessage)
      ) {
        continue;
      }
      this.#removeProvisionalMessage(state.chatId, state.messageId);
      this.#provisionalMessages.delete(key);
    }
  }

  #applyChatCompletionRead(event: AppLiveEvent): boolean {
    if (
      event.resource !== "chat" ||
      event.action !== "updated" ||
      event.scope.kind !== "project" ||
      !event.entityId ||
      event.payload?.kind !== "chat-completion-read" ||
      typeof event.payload.updatedAt !== "string"
    )
      return false;
    const updatedAt = Date.parse(event.payload.updatedAt);
    if (!Number.isFinite(updatedAt)) return false;
    const rootKey = ["chats", event.scope.projectId];
    const catalogKey = [...rootKey, "conversations", "active"];
    const detailKey = [...rootKey, "detail", event.entityId];
    if (
      [rootKey, catalogKey, detailKey].some((key) => {
        const state = this.#queryClient.getQueryState(key);
        return state?.isInvalidated || state?.fetchStatus === "fetching";
      })
    )
      return false;
    const acknowledge = <T extends ChatSummary>(chat: T): T =>
      chat.id === event.entityId &&
      chat.hasUnreadCompletion &&
      Date.parse(chat.updatedAt) <= updatedAt
        ? { ...chat, hasUnreadCompletion: false }
        : chat;
    this.#queryClient.setQueryData<ChatSummary[]>(rootKey, (rows) =>
      rows?.map(acknowledge),
    );
    this.#queryClient.setQueryData<ChatSummary | null>(detailKey, (chat) =>
      chat ? acknowledge(chat) : chat,
    );
    this.#queryClient.setQueryData<InfiniteData<ConversationCatalogPage>>(
      catalogKey,
      (catalog) =>
        catalog && {
          ...catalog,
          pages: catalog.pages.map((page) =>
            page.state === "active"
              ? { ...page, items: page.items.map(acknowledge) }
              : page,
          ),
        },
    );
    return true;
  }

  #applyChatMessageEvent(event: AppLiveEvent): boolean {
    if (
      event.resource !== "chat-message" ||
      event.scope.kind !== "chat" ||
      !event.entityId
    ) {
      return false;
    }
    const entityKey = `${event.scope.chatId}:${event.entityId}`;
    const latestCursor = this.#messageCursors.get(entityKey);
    if (latestCursor !== undefined && event.cursor <= latestCursor) return true;

    const liveQueryKey = chatMessageLiveQueryKey(event.scope.chatId);
    const pagesQueryKey = chatMessagePagesQueryKey(event.scope.chatId);
    if (event.action === "deleted") {
      this.#queryClient.setQueryData<ChatMessageLiveOverlay>(
        liveQueryKey,
        (current) => deleteFromChatMessageLiveOverlay(current, event.entityId!),
      );
      this.#removeProvisionalMessage(event.scope.chatId, event.entityId);
      this.#provisionalMessages.delete(
        `${event.scope.chatId}\0${event.entityId}`,
      );
      this.#messageCursors.set(entityKey, event.cursor);
      return true;
    }

    const parsed = chatMessageSchema.safeParse(event.payload);
    const encryptedChat = chatMessageOpaqueSummarySchema.safeParse(
      event.payload,
    );
    const encrypted = taskMessageOpaqueSummarySchema.safeParse(event.payload);
    if (
      encryptedChat.success &&
      encryptedChat.data.id === event.entityId &&
      encryptedChat.data.chatId === event.scope.chatId
    ) {
      const fingerprint = protectedContentFingerprint(encryptedChat.data);
      void openChatMessageOpaqueSummary(encryptedChat.data)
        .catch(() => openTaskMessageOpaqueSummary(event.payload))
        .then((message) => {
          const latest = this.#messageCursors.get(entityKey);
          if (latest !== undefined && event.cursor <= latest) return;
          this.#queryClient.setQueryData<ChatMessageLiveOverlay>(
            liveQueryKey,
            (current) => upsertChatMessageLiveOverlay(current, message),
          );
          this.#reconcileCanonicalMessage(message, fingerprint);
          this.#messageCursors.set(entityKey, event.cursor);
        })
        .catch(() => {
          void this.#queryClient.invalidateQueries({ queryKey: pagesQueryKey });
        });
      return true;
    }
    if (
      encrypted.success &&
      encrypted.data.id === event.entityId &&
      encrypted.data.chatId === event.scope.chatId
    ) {
      const fingerprint = protectedContentFingerprint(encrypted.data);
      void openTaskMessageOpaqueSummary(encrypted.data)
        .then((message) => {
          const latest = this.#messageCursors.get(entityKey);
          if (latest !== undefined && event.cursor <= latest) return;
          this.#queryClient.setQueryData<ChatMessageLiveOverlay>(
            liveQueryKey,
            (current) => upsertChatMessageLiveOverlay(current, message),
          );
          this.#reconcileCanonicalMessage(message, fingerprint);
          this.#messageCursors.set(entityKey, event.cursor);
        })
        .catch(() => {
          void this.#queryClient.invalidateQueries({ queryKey: pagesQueryKey });
        });
      return true;
    }
    if (
      !parsed.success ||
      parsed.data.id !== event.entityId ||
      parsed.data.chatId !== event.scope.chatId
    ) {
      return false;
    }
    this.#queryClient.setQueryData<ChatMessageLiveOverlay>(
      liveQueryKey,
      (current) => upsertChatMessageLiveOverlay(current, parsed.data),
    );
    this.#reconcileCanonicalMessage(parsed.data, null);
    this.#messageCursors.set(entityKey, event.cursor);
    return true;
  }

  #applyInferenceProgressEvent(event: AppLiveEvent): boolean {
    if (
      event.resource !== "inference-progress" ||
      event.scope.kind !== "chat" ||
      !event.entityId
    ) {
      return false;
    }
    const chatId = event.scope.chatId;
    const latestCursor = this.#inferenceProgressCursors.get(chatId);
    if (latestCursor !== undefined && event.cursor <= latestCursor) return true;
    const queryKey = ["inference-progress", chatId] as const;
    if (event.action === "deleted") {
      const progress =
        this.#queryClient.getQueryData<InferenceProgressSnapshot | null>(
          queryKey,
        );
      const revision = event.revision ?? Number.MAX_SAFE_INTEGER;
      if (
        progress?.requestId === event.entityId &&
        progress.sequence <= revision
      ) {
        this.#queryClient.setQueryData<InferenceProgressTrace[]>(
          inferenceProgressHistoryQueryKey(chatId),
          (current) =>
            completeInferenceProgressTrace(current, progress, event.occurredAt),
        );
      }
      this.#queryClient.setQueryData<InferenceProgressSnapshot | null>(
        queryKey,
        (current) =>
          current?.requestId === event.entityId && current.sequence <= revision
            ? null
            : (current ?? null),
      );
      for (const [key, state] of [...this.#provisionalInference]) {
        if (
          state.chatId === chatId &&
          state.requestId === event.entityId &&
          state.sequence <= revision
        ) {
          this.#provisionalInference.delete(key);
        }
      }
      this.#inferenceProgressCursors.set(chatId, event.cursor);
      return true;
    }
    const parsed = inferenceProgressSnapshotSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.requestId !== event.entityId) {
      return false;
    }
    const current =
      this.#queryClient.getQueryData<InferenceProgressSnapshot | null>(
        queryKey,
      );
    if (
      current?.requestId !== parsed.data.requestId ||
      current.cycle !== parsed.data.cycle ||
      current.sequence <= parsed.data.sequence
    ) {
      this.#queryClient.setQueryData<InferenceProgressSnapshot>(
        queryKey,
        parsed.data,
      );
      this.#queryClient.setQueryData<InferenceProgressTrace[]>(
        inferenceProgressHistoryQueryKey(chatId),
        (history) => upsertInferenceProgressTrace(history, parsed.data),
      );
    }
    const provisionalKey = `${chatId}\0${parsed.data.requestId}\0${parsed.data.cycle}`;
    const provisional = this.#provisionalInference.get(provisionalKey);
    if (provisional && provisional.sequence <= parsed.data.sequence) {
      this.#provisionalInference.delete(provisionalKey);
    }
    this.#inferenceProgressCursors.set(chatId, event.cursor);
    return true;
  }

  #applyWorktreeStatusEvent(event: AppLiveEvent): {
    applied: boolean;
    revisionChanged: boolean;
  } {
    if (
      event.resource !== "worktree-status" ||
      event.action !== "updated" ||
      event.scope.kind !== "project" ||
      !event.entityId
    ) {
      return { applied: false, revisionChanged: false };
    }
    const queryKey = [
      "worktree-status",
      event.scope.projectId,
      event.entityId,
    ] as const;
    const summaryKey = [
      "worktree-status-summary",
      event.scope.projectId,
      event.entityId,
    ] as const;
    const previous = this.#queryClient.getQueryData<GitStatus>(queryKey);
    const hint = event.payload;
    if (
      hint?.kind === "worktree-status-summary" &&
      typeof hint.changedFileCount === "number" &&
      Number.isSafeInteger(hint.changedFileCount) &&
      hint.changedFileCount >= 0 &&
      (hint.head === null || typeof hint.head === "string")
    ) {
      invalidateProtectedWorktreeStatus(event.scope.projectId, event.entityId);
      void this.#queryClient.cancelQueries(
        { queryKey: summaryKey, exact: true },
        { revert: false },
      );
      this.#queryClient.setQueryData(summaryKey, hint.changedFileCount);
      void this.#queryClient.invalidateQueries({ queryKey, exact: true });
      return {
        applied: true,
        revisionChanged: previous === undefined || previous.head !== hint.head,
      };
    }
    const parsed = gitStatusSchema.safeParse(event.payload);
    if (!parsed.success) return { applied: false, revisionChanged: false };
    invalidateProtectedWorktreeStatus(event.scope.projectId, event.entityId);
    void this.#queryClient.cancelQueries(
      { queryKey: summaryKey, exact: true },
      { revert: false },
    );
    void this.#queryClient.cancelQueries(
      { queryKey, exact: true },
      { revert: false },
    );
    this.#queryClient.setQueryData(summaryKey, parsed.data.files.length);
    this.#queryClient.setQueryData<GitStatus>(queryKey, parsed.data);
    return {
      applied: true,
      revisionChanged:
        previous === undefined || previous.head !== parsed.data.head,
    };
  }

  #applyCodeGraphStatusEvent(event: AppLiveEvent): boolean {
    if (
      event.resource !== "codegraph-status" ||
      event.action !== "updated" ||
      event.scope.kind !== "project" ||
      !event.entityId ||
      event.revision === null
    ) {
      return false;
    }
    const revisionKey = `${event.scope.projectId}:${event.entityId}`;
    const latestRevision = this.#codeGraphRevisions.get(revisionKey);
    if (latestRevision !== undefined && event.revision <= latestRevision) {
      return true;
    }
    const parsed = codeGraphProjectStatusSchema.safeParse(event.payload);
    if (
      !parsed.success ||
      parsed.data.projectId !== event.scope.projectId ||
      parsed.data.worktreeId !== event.entityId
    ) {
      return false;
    }
    const queryKey = [
      "codegraph",
      event.scope.projectId,
      event.entityId,
    ] as const;
    void this.#queryClient.cancelQueries({ queryKey, exact: true });
    this.#queryClient.setQueryData<CodeGraphProjectStatus>(
      queryKey,
      parsed.data,
    );
    this.#codeGraphRevisions.delete(revisionKey);
    this.#codeGraphRevisions.set(revisionKey, event.revision);
    if (this.#codeGraphRevisions.size > MAX_TRACKED_CODEGRAPH_REVISIONS) {
      const oldest = this.#codeGraphRevisions.keys().next().value;
      if (oldest !== undefined) this.#codeGraphRevisions.delete(oldest);
    }
    return true;
  }

  #applyGitOperationEvent(event: AppLiveEvent): boolean {
    if (
      event.resource !== "git-operation" ||
      event.action !== "updated" ||
      event.scope.kind !== "project" ||
      !event.entityId ||
      event.revision === null
    ) {
      return false;
    }
    const parsed = gitManagedOperationResponseSchema.safeParse(event.payload);
    const operation = parsed.success ? parsed.data.operation : null;
    if (
      !operation ||
      operation.id !== event.entityId ||
      operation.projectId !== event.scope.projectId
    ) {
      return false;
    }
    const revisionKey = `${operation.projectId}:${operation.worktreeId}`;
    const latestRevision = this.#gitOperationRevisions.get(revisionKey);
    if (latestRevision !== undefined && event.revision <= latestRevision) {
      return true;
    }
    const queryKey = [
      "git-operation",
      operation.projectId,
      operation.worktreeId,
    ] as const;
    void this.#queryClient.cancelQueries({ queryKey, exact: true });
    this.#queryClient.setQueryData<GitManagedOperationResponse>(
      queryKey,
      parsed.data,
    );
    this.#rememberGitRevision(
      this.#gitOperationRevisions,
      revisionKey,
      event.revision,
    );
    return true;
  }

  #applyGitConflictEvent(event: AppLiveEvent): boolean {
    if (
      event.resource !== "git-conflict" ||
      event.action !== "updated" ||
      event.scope.kind !== "project" ||
      !event.entityId ||
      event.revision === null
    ) {
      return false;
    }
    const parsed = gitConflictListSchema.safeParse(event.payload);
    if (!parsed.success) return false;
    const revisionKey = `${event.scope.projectId}:${event.entityId}`;
    const latestRevision = this.#gitConflictRevisions.get(revisionKey);
    if (latestRevision !== undefined && event.revision <= latestRevision) {
      return true;
    }
    const queryKey = [
      "git-conflicts",
      event.scope.projectId,
      event.entityId,
    ] as const;
    void this.#queryClient.cancelQueries({ queryKey, exact: true });
    this.#queryClient.setQueryData<GitConflictList>(queryKey, parsed.data);
    void this.#queryClient.invalidateQueries({
      queryKey: ["git-conflict", event.scope.projectId, event.entityId],
    });
    this.#rememberGitRevision(
      this.#gitConflictRevisions,
      revisionKey,
      event.revision,
    );
    return true;
  }

  #applyWorkerInferenceEvent(event: AppLiveEvent): boolean {
    if (
      event.resource !== "worker-inference" ||
      event.action !== "status" ||
      event.scope.kind !== "current-user" ||
      !event.entityId
    )
      return false;
    const parsed = workerInferenceStatusSchema.safeParse(event.payload);
    if (
      !parsed.success ||
      parsed.data.workerId !== event.entityId ||
      parsed.data.revision !== event.revision
    )
      return false;
    const status = parsed.data;
    const queryKey = workerInferenceQueryKey(status.workerId);
    const current =
      this.#queryClient.getQueryData<WorkerInferenceStatus>(queryKey);
    if (
      !current ||
      current.workerGeneration !== status.workerGeneration ||
      current.serverId !== status.serverId ||
      current.ownerId !== status.ownerId
    ) {
      // A delayed retired generation must never replace the current snapshot.
      // Confirm any generation change against the authenticated current worker.
      void this.#queryClient
        .cancelQueries({ queryKey, exact: true })
        .then(() => this.#queryClient.resetQueries({ queryKey, exact: true }));
      return true;
    }
    if (status.revision <= current.revision) return true;
    void this.#queryClient.cancelQueries({ queryKey, exact: true });
    this.#queryClient.setQueryData<WorkerInferenceStatus>(queryKey, status);
    return true;
  }

  #applyProviderAuthEvent(event: AppLiveEvent): boolean {
    if (
      event.resource !== "provider-auth" ||
      event.action !== "status" ||
      event.scope.kind !== "current-user" ||
      !event.entityId ||
      event.revision === null
    ) {
      return false;
    }
    const parsed = providerAuthLiveStatusSchema.safeParse(event.payload);
    if (
      !parsed.success ||
      parsed.data.providerAccountId !== event.entityId ||
      parsed.data.revision !== event.revision
    ) {
      return false;
    }
    const revisionKey = `${parsed.data.providerId}:${parsed.data.providerAccountId}`;
    const latestRevision = this.#providerAuthRevisions.get(revisionKey);
    if (latestRevision !== undefined && event.revision <= latestRevision) {
      return true;
    }
    const loginError = (() => {
      switch (parsed.data.status.failureCode) {
        case "authorization-cancelled":
          return "Provider sign-in was cancelled.";
        case "authorization-denied":
          return "Provider sign-in was denied.";
        case "authorization-expired":
          return "The provider sign-in code expired.";
        case "credential-capture-failed":
          return "The worker could not protect and save provider authentication.";
        case "status-unavailable":
          return "Provider sign-in status is temporarily unavailable.";
        case "authorization-failed":
          return "Provider sign-in failed.";
        case null:
          return null;
      }
    })();
    const status: CodexAuthStatus = {
      authenticated: parsed.data.status.state === "authenticated",
      authMode: parsed.data.status.authMode,
      email: parsed.data.status.email,
      planType: parsed.data.status.planType,
      weeklyUsage: parsed.data.status.weeklyUsage,
      loginPending: parsed.data.status.state === "pending",
      loginError,
    };
    const queryKey = [
      "codex-auth",
      parsed.data.providerId,
      parsed.data.providerAccountId,
    ] as const;
    void this.#queryClient.cancelQueries({ queryKey, exact: true });
    this.#queryClient.setQueryData<CodexAuthStatus>(queryKey, status);
    this.#providerAuthRevisions.delete(revisionKey);
    this.#providerAuthRevisions.set(revisionKey, event.revision);
    if (
      this.#providerAuthRevisions.size > MAX_TRACKED_PROVIDER_AUTH_REVISIONS
    ) {
      const oldest = this.#providerAuthRevisions.keys().next().value;
      if (oldest !== undefined) this.#providerAuthRevisions.delete(oldest);
    }
    return true;
  }

  #applyWorkspaceRepositoryDiscoveryProgressEvent(
    event: AppLiveEvent,
  ): boolean {
    if (
      event.resource !== "workspace-repository-discovery-job" ||
      event.action !== "status" ||
      event.scope.kind !== "current-user" ||
      !event.entityId
    ) {
      return false;
    }
    const payload =
      event.payload && typeof event.payload === "object"
        ? Reflect.get(event.payload, "progress")
        : null;
    const progress =
      workspaceRepositoryDiscoveryProgressSchema.safeParse(payload);
    if (!progress.success) return false;
    this.#queryClient.setQueryData<WorkspaceRepositoryDiscoverySnapshot>(
      ["workspace-repository-discovery", event.entityId],
      (current) =>
        current
          ? {
              ...current,
              progress: progress.data,
            }
          : current,
    );
    return true;
  }

  #rememberGitRevision(
    revisions: Map<string, number>,
    key: string,
    revision: number,
  ): void {
    revisions.delete(key);
    revisions.set(key, revision);
    if (revisions.size > 4_096) {
      const oldest = revisions.keys().next().value;
      if (oldest !== undefined) revisions.delete(oldest);
    }
  }

  async recoverScopes(
    scopes: AppLiveScope[],
    reason: AppLiveResyncReason,
  ): Promise<void> {
    if (this.#coalescedFlushTimer) clearTimeout(this.#coalescedFlushTimer);
    this.#coalescedFlushTimer = null;
    await this.#flush();
    for (const scope of scopes) {
      if (scope.kind !== "chat") continue;
      this.#queryClient.setQueryData(
        chatMessageLiveQueryKey(scope.chatId),
        EMPTY_CHAT_MESSAGE_LIVE_OVERLAY,
      );
      this.#queryClient.setQueryData(
        chatMessageProvisionalQueryKey(scope.chatId),
        EMPTY_CHAT_MESSAGE_LIVE_OVERLAY,
      );
      this.#queryClient.removeQueries({
        queryKey: ["message-history", scope.chatId],
      });
      this.#queryClient.setQueryData(
        ["inference-progress", scope.chatId],
        null,
      );
      this.#inferenceProgressCursors.delete(scope.chatId);
      for (const [key, state] of [...this.#provisionalMessages]) {
        if (state.chatId === scope.chatId)
          this.#provisionalMessages.delete(key);
      }
      for (const [key, state] of [...this.#provisionalInference]) {
        if (state.chatId === scope.chatId) {
          this.#provisionalInference.delete(key);
        }
      }
      const prefix = `${scope.chatId}:`;
      for (const key of this.#messageCursors.keys()) {
        if (key.startsWith(prefix)) this.#messageCursors.delete(key);
      }
    }
    for (const scope of scopes) {
      if (scope.kind !== "project") continue;
      const prefix = `${scope.projectId}:`;
      for (const key of this.#codeGraphRevisions.keys()) {
        if (key.startsWith(prefix)) this.#codeGraphRevisions.delete(key);
      }
      for (const revisions of [
        this.#gitOperationRevisions,
        this.#gitConflictRevisions,
      ]) {
        for (const key of revisions.keys()) {
          if (key.startsWith(prefix)) revisions.delete(key);
        }
      }
    }
    if (scopes.some(({ kind }) => kind === "current-user")) {
      invalidatePendingWorkerInventory();
      this.#providerAuthRevisions.clear();
    }
    const keys = uniqueQueryKeys(scopes.flatMap(appLiveScopeQueryKeys));
    const cache = this.#queryClient.getQueryCache();
    const affected = new Set(
      keys.flatMap((queryKey) => cache.findAll({ queryKey })),
    );
    const priority = new Set(
      scopes
        .flatMap(activeSnapshotKeys)
        .flatMap((queryKey) => cache.findAll({ queryKey, type: "active" })),
    );
    const lostAccountReplay =
      reason !== "scope-changed" &&
      scopes.some(({ kind }) => kind === "current-user");
    await this.#queryClient.invalidateQueries({
      predicate: (query) =>
        affected.has(query) || (lostAccountReplay && !query.isActive()),
      refetchType: "none",
    });
    await this.#queryClient.refetchQueries(
      {
        predicate: (query) => priority.has(query),
        type: "active",
      },
      { cancelRefetch: reason !== "scope-changed" },
    );
    for (const query of affected) {
      if (!priority.has(query) && query.isActive())
        this.#deferredRecovery.add(query);
    }
    if (!this.#deferredRecoveryScheduled && this.#deferredRecovery.size > 0) {
      this.#deferredRecoveryScheduled = true;
      scheduleWhenIdle(() => {
        const pending = new Set(this.#deferredRecovery);
        this.#deferredRecovery.clear();
        this.#deferredRecoveryScheduled = false;
        void this.#queryClient.refetchQueries(
          {
            predicate: (query) =>
              pending.has(query) && query.state.isInvalidated,
            type: "active",
          },
          { cancelRefetch: false },
        );
      });
    }
  }

  #enqueueInvalidations(queryKeys: QueryKey[], deferred: boolean): void {
    for (const queryKey of queryKeys) {
      const serialized = JSON.stringify(queryKey);
      if (this.#pendingKeys.has(serialized)) {
        this.#coalescedInvalidationCount += 1;
      }
      this.#pendingKeys.set(serialized, queryKey);
    }
    if (this.#pendingKeys.size === 0) return;
    if (deferred) {
      if (this.#flushScheduled || this.#coalescedFlushTimer) return;
      this.#coalescedFlushTimer = setTimeout(() => {
        this.#coalescedFlushTimer = null;
        void this.#flush();
      }, DEFERRED_INVALIDATION_MS);
      return;
    }
    if (this.#flushScheduled) return;
    this.#flushScheduled = true;
    queueMicrotask(() => {
      this.#flushScheduled = false;
      if (this.#coalescedFlushTimer) clearTimeout(this.#coalescedFlushTimer);
      this.#coalescedFlushTimer = null;
      void this.#flush();
    });
  }

  #rememberWorkerObservationKeys(
    workerId: string,
    queryKeys: QueryKey[],
  ): void {
    for (const queryKey of queryKeys) {
      const key = `${workerId}\0${JSON.stringify(queryKey)}`;
      this.#workerObservationKeys.delete(key);
      this.#workerObservationKeys.set(key, { queryKey, workerId });
    }
    while (this.#workerObservationKeys.size > MAX_DIRECT_OBSERVATION_STATE) {
      const oldest = this.#workerObservationKeys.keys().next().value;
      if (oldest === undefined) break;
      this.#workerObservationKeys.delete(oldest);
    }
  }

  #takeWorkerObservationKeys(workerId: string): QueryKey[] {
    const queryKeys: QueryKey[] = [];
    for (const [key, tracked] of this.#workerObservationKeys) {
      if (tracked.workerId !== workerId) continue;
      queryKeys.push(tracked.queryKey);
      this.#workerObservationKeys.delete(key);
    }
    return queryKeys;
  }

  stats(): AppLiveQueryBridgeStats {
    return {
      coalescedInvalidationCount: this.#coalescedInvalidationCount,
      directlyAppliedEventCount: this.#directlyAppliedEventCount,
      invalidatedQueryCount: this.#invalidatedQueryCount,
      invalidationFlushCount: this.#invalidationFlushCount,
      receivedEventCount: this.#receivedEventCount,
    };
  }

  async #flush(): Promise<void> {
    if (this.#pendingKeys.size === 0) return;
    const keys: QueryKey[] = [];
    const pending = [...this.#pendingKeys.values()].sort(
      (left, right) => left.length - right.length,
    );
    for (const key of pending) {
      if (
        keys.some((ancestor) =>
          ancestor.every((part, index) => Object.is(part, key[index])),
        )
      )
        this.#coalescedInvalidationCount += 1;
      else keys.push(key);
    }
    this.#pendingKeys.clear();
    this.#invalidationFlushCount += 1;
    this.#invalidatedQueryCount += keys.length;
    await Promise.all(
      keys.map((queryKey) => this.#taskInvalidation.invalidate(queryKey)),
    );
  }
}
