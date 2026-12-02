import { uniqueChatCommunicationMessages } from "@cantrip/protocol";
import {
  isPreviewActivity,
  previewActivityGroupKey,
  splitPreviewMessages,
} from "./computer-use-activity";
import type { AgentActivity, ChatMessage } from "@cantrip/protocol";
import {
  formatTokenRate,
  turnTokenRates,
  type TurnTokenPerformance,
} from "@/lib/native-turn-token-performance";

export interface ChatTurnMetadata {
  durationMs: number | null;
  totalTokens: number | null;
  tokenPerformance?: TurnTokenPerformance;
}

export interface ChatTurnIdentity {
  turnId: string | null;
  turnKey: string;
}

interface ChatTimelineActivityGroupBase {
  type: "activityGroup";
  key: string;
  messages: ChatMessage[];
  startedAt: string;
  turnId: string | null;
  turnKey: string;
}

type ChatTimelineActivityGroup =
  | (ChatTimelineActivityGroupBase & {
      kind: "turn";
      endedAt: string;
      // A group built from late work sorts immediately before its answer.
      anchorSequence?: number;
    })
  | (ChatTimelineActivityGroupBase & {
      kind: "compaction" | "tool";
      endedAt: string | null;
    });

export type ChatTimelineEntry =
  | {
      type: "message";
      message: ChatMessage;
      turnMetadata: ChatTurnMetadata | null;
    }
  | ChatTimelineActivityGroup;

export function chatTimelineEntrySequence(entry: ChatTimelineEntry): number {
  if (entry.type === "message") return entry.message.sequence;
  if (entry.kind === "turn" && entry.anchorSequence !== undefined)
    return entry.anchorSequence;
  return Math.min(...entry.messages.map((message) => message.sequence));
}

export function findLatestLiveActivityGroupKey(
  entries: readonly ChatTimelineEntry[],
): string | null {
  let latestTurnId: string | null = null;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.type === "message") {
      latestTurnId ??= messageTurnId(entry.message);
      if (entry.message.role === "user" || terminalMessage(entry.message))
        return null;
      continue;
    }
    if (!entry) continue;
    if (latestTurnId && entry.turnId && entry.turnId !== latestTurnId)
      return null;
    latestTurnId ??= entry.turnId;
    if (entry.kind === "turn") return null;
    if (entry.endedAt !== null) continue;
    const groupActivities = entry.messages.flatMap(messageActivities);
    const latestActivity = groupActivities.at(-1);
    const hasRunningActivity = groupActivities.some(
      (activity) => activity.status === "running",
    );
    const latestActivityNamesTool =
      latestActivity?.type === "mcpToolCall" ||
      latestActivity?.type === "dynamicToolCall";
    if (hasRunningActivity || latestActivityNamesTool) {
      return entry.key;
    }
  }
  return null;
}

function precedingTurnStart(
  messages: ChatMessage[],
  index: number,
  turnId: string | null,
  trailingAnswer?: ChatMessage,
): string {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const message = messages[cursor];
    if (!message || message === trailingAnswer) continue;
    const earlierTurnId = messageTurnId(message);
    if (turnId && earlierTurnId && earlierTurnId !== turnId) break;
    if (terminalMessage(message)) break;
    if (message.role === "user") return message.createdAt;
  }
  return messages[index]?.createdAt ?? new Date(0).toISOString();
}

export function isWorkspaceSnapshot(
  content: ChatMessage["content"][number],
): boolean {
  return (
    content.type === "activity" &&
    content.activity.correlation?.sourceMethod === "cantrip/workspaceSnapshot"
  );
}

function messageTurnId(message: ChatMessage | null | undefined): string | null {
  if (!message) return null;
  for (const content of message.content) {
    if (isWorkspaceSnapshot(content)) continue;
    const turnId =
      content.type === "activity"
        ? content.activity.correlation?.turnId
        : content.type === "text"
          ? content.correlation?.turnId
          : null;
    if (turnId) return turnId;
  }
  return null;
}

function precedingTurnAnchor(
  messages: readonly ChatMessage[],
  index: number,
): ChatMessage | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const message = messages[cursor];
    if (message?.role === "user") return message;
  }
  return null;
}

export function resolveChatTurnIdentity(input: {
  messages: readonly ChatMessage[];
  startIndex: number;
  terminalMessage?: ChatMessage;
  turnMessages: readonly ChatMessage[];
}): ChatTurnIdentity {
  const previewActivities = input.turnMessages.flatMap(messageActivities);
  if (previewActivities.length && previewActivities.every(isPreviewActivity)) {
    return {
      turnId: null,
      turnKey: previewActivityGroupKey(previewActivities[0]!),
    };
  }
  const openingMessage = precedingTurnAnchor(input.messages, input.startIndex);
  const turnId =
    input.turnMessages.map(messageTurnId).find(Boolean) ??
    messageTurnId(input.terminalMessage) ??
    messageTurnId(openingMessage);
  if (turnId) return { turnId, turnKey: `runtime:${turnId}` };

  const anchorId =
    openingMessage?.id ??
    input.turnMessages[0]?.id ??
    input.terminalMessage?.id ??
    "empty";
  return { turnId: null, turnKey: `legacy:${anchorId}` };
}

function nativeTurnFailure(message: ChatMessage | undefined): boolean {
  return (
    message?.content.some(
      (item) =>
        item.type === "activity" &&
        item.activity.type === "notice" &&
        item.activity.status === "failed" &&
        item.activity.correlation?.sourceMethod === "native-turn-failure",
    ) ?? false
  );
}

function terminalMessage(message: ChatMessage | undefined): boolean {
  if (!message) return false;
  if (
    message.content.some(
      (item) => item.type === "text" && item.chatCommunication,
    )
  )
    return false;
  if (message.role === "system") return true;
  if (message.role !== "assistant") return false;
  if (nativeTurnFailure(message)) return true;
  return message.content.some(
    (item) =>
      item.type === "text" &&
      item.phase !== "commentary" &&
      item.streaming !== true,
  );
}

function workMessage(message: ChatMessage | undefined): boolean {
  return Boolean(
    message &&
    message.role === "assistant" &&
    !message.content.some(
      (item) => item.type === "text" && item.chatCommunication,
    ) &&
    !terminalMessage(message),
  );
}

function messageActivities(message: ChatMessage): AgentActivity[] {
  return message.content.flatMap((item) =>
    item.type === "activity" ? [item.activity] : [],
  );
}

function trailingTurnMetadata(message: ChatMessage): boolean {
  return message.content.every(
    (item) =>
      item.type === "activity" &&
      (item.activity.type === "usage" ||
        item.activity.type === "rateLimit" ||
        item.activity.type === "turnSummary"),
  );
}

function activityTurnMetadata(
  activities: AgentActivity[],
): ChatTurnMetadata | null {
  const usage = [...activities]
    .reverse()
    .find(
      (activity) =>
        activity.type === "usage" && (activity.agentScope?.isRoot ?? true),
    );
  const summary = [...activities]
    .reverse()
    .find(
      (activity) =>
        activity.type === "turnSummary" &&
        activity.status !== "running" &&
        (activity.agentScope?.isRoot ?? true),
    );
  const tokenPerformance =
    summary?.type === "turnSummary" ? summary.tokenPerformance : undefined;
  const metadata = {
    durationMs:
      tokenPerformance?.durationMs ??
      (summary?.type === "turnSummary" ? summary.durationMs : null),
    totalTokens:
      tokenPerformance?.totalTokens ??
      (usage?.type === "usage" ? usage.last.totalTokens : null),
    ...(tokenPerformance ? { tokenPerformance } : {}),
  };
  return metadata.durationMs !== null || metadata.totalTokens !== null
    ? metadata
    : null;
}

function mergeTurnMetadata(
  current: ChatTurnMetadata | null,
  next: ChatTurnMetadata | null,
): ChatTurnMetadata | null {
  if (!next) return current;
  return {
    durationMs: next.durationMs ?? current?.durationMs ?? null,
    totalTokens: next.totalTokens ?? current?.totalTokens ?? null,
    ...((next.tokenPerformance ?? current?.tokenPerformance)
      ? { tokenPerformance: next.tokenPerformance ?? current?.tokenPerformance }
      : {}),
  };
}

export function settleRunningActivity(
  activity: AgentActivity,
  status: "completed" | "failed",
  completedAtMs: number | null = null,
): AgentActivity {
  return activity.status === "running"
    ? ({
        ...activity,
        status,
        ...(completedAtMs === null
          ? {}
          : {
              updatedAtMs: Math.max(activity.updatedAtMs ?? 0, completedAtMs),
              completedAtMs,
            }),
      } as AgentActivity)
    : activity;
}

function terminalActivityStatus(
  followingMessage: ChatMessage | undefined,
  turnSummary: AgentActivity | undefined,
): "completed" | "failed" | null {
  if (turnSummary?.type === "turnSummary") {
    return turnSummary.status === "completed" ? "completed" : "failed";
  }
  if (
    followingMessage?.role === "system" ||
    nativeTurnFailure(followingMessage)
  )
    return "failed";
  return terminalMessage(followingMessage) ? "completed" : null;
}

function visibleWorkActivity(activity: AgentActivity): boolean {
  if (
    activity.type === "usage" ||
    activity.type === "rateLimit" ||
    activity.type === "instructionContext" ||
    activity.type === "turnSummary"
  ) {
    return false;
  }
  return (
    activity.type !== "reasoning" ||
    activity.summary.some((part) => part.trim().length > 0)
  );
}

function visibleWorkMessage(
  message: ChatMessage,
  terminalStatus: "completed" | "failed" | null,
): ChatMessage | null {
  const content = message.content
    .filter(
      (item) => item.type !== "activity" || visibleWorkActivity(item.activity),
    )
    .map((item) =>
      item.type === "activity" && terminalStatus
        ? {
            ...item,
            activity: settleRunningActivity(item.activity, terminalStatus),
          }
        : item,
    );
  return content.length > 0 ? { ...message, content } : null;
}

function thoughtContent(content: ChatMessage["content"][number]): boolean {
  return (
    content.type !== "activity" ||
    content.activity.type === "reasoning" ||
    content.activity.type === "notice"
  );
}

function segmentedMessage(
  message: ChatMessage,
  content: ChatMessage["content"][number],
  contentIndex: number,
): ChatMessage {
  return {
    ...message,
    id:
      message.content.length === 1
        ? message.id
        : `${message.id}:timeline:${contentIndex}`,
    content: [content],
  };
}

function projectWorkEntries(input: {
  anchorSequence?: number;
  displayedMessages: ChatMessage[];
  endedAt: string | null;
  identity: ChatTurnIdentity;
  startedAt: string;
}): ChatTimelineEntry[] {
  if (input.endedAt !== null && input.displayedMessages.length > 0) {
    const firstMessage = input.displayedMessages[0]!;
    return [
      {
        type: "activityGroup",
        kind: "turn",
        key: `turn:${firstMessage.id}`,
        ...(input.anchorSequence !== undefined
          ? { anchorSequence: input.anchorSequence }
          : {}),
        messages: input.displayedMessages,
        startedAt: input.startedAt,
        endedAt: input.endedAt,
        turnId: input.identity.turnId,
        turnKey: input.identity.turnKey,
      },
    ];
  }

  const projected: ChatTimelineEntry[] = [];
  let activityMessages: ChatMessage[] = [];
  let groupIndex = 0;
  let groupStartedAt = input.startedAt;

  const flushActivities = (groupEndedAt: string | null) => {
    if (activityMessages.length === 0) return;
    const firstActivityMessage = activityMessages[0]!;
    projected.push({
      type: "activityGroup",
      kind: "tool",
      key: `activities:${firstActivityMessage.id}:${groupIndex}`,
      messages: activityMessages,
      startedAt: groupStartedAt,
      endedAt: groupEndedAt,
      turnId: input.identity.turnId,
      turnKey: input.identity.turnKey,
    });
    activityMessages = [];
    groupIndex += 1;
  };

  for (const message of input.displayedMessages) {
    message.content.forEach((content, contentIndex) => {
      const segment = segmentedMessage(message, content, contentIndex);
      if (
        content.type === "activity" &&
        content.activity.type === "contextCompaction"
      ) {
        flushActivities(message.createdAt);
        projected.push({
          type: "activityGroup",
          kind: "compaction",
          key: `compaction:${segment.id}`,
          messages: [segment],
          startedAt: message.createdAt,
          endedAt:
            content.activity.status === "running" ? null : message.createdAt,
          turnId: input.identity.turnId,
          turnKey: input.identity.turnKey,
        });
        groupStartedAt = message.createdAt;
        return;
      }
      if (!thoughtContent(content)) {
        activityMessages.push(segment);
        return;
      }

      // Prose, reasoning, and standalone notices bound each compact tool run.
      flushActivities(message.createdAt);
      projected.push({
        type: "message",
        message: segment,
        turnMetadata: null,
      });
      groupStartedAt = message.createdAt;
    });
  }

  flushActivities(input.endedAt);
  return projected;
}

function precedingActivityGroup(
  entries: readonly ChatTimelineEntry[],
  terminalTurnId: string | null,
): ChatTimelineActivityGroup | undefined {
  for (let cursor = entries.length - 2; cursor >= 0; cursor -= 1) {
    const entry = entries[cursor]!;
    if (entry.type === "activityGroup") {
      return terminalTurnId && entry.turnId && terminalTurnId !== entry.turnId
        ? undefined
        : entry;
    }
    if (entry.message.role === "user" || terminalMessage(entry.message)) break;
  }
  return undefined;
}

function buildAgentChatTimeline(messages: ChatMessage[]): ChatTimelineEntry[] {
  const entries: ChatTimelineEntry[] = [];
  const pendingTurnMetadata = new Map<string, ChatTurnMetadata>();
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) continue;
    if (!workMessage(message)) {
      entries.push({
        type: "message",
        message,
        turnMetadata: pendingTurnMetadata.get(message.id) ?? null,
      });
      pendingTurnMetadata.delete(message.id);
      continue;
    }

    const groupedMessages = [message];
    let endIndex = index;
    let groupedTurnId = messageTurnId(message);
    while (workMessage(messages[endIndex + 1])) {
      const nextTurnId = messageTurnId(messages[endIndex + 1]);
      // Goal continuations can start a new native turn without a user message.
      if (groupedTurnId && nextTurnId && groupedTurnId !== nextTurnId) break;
      groupedTurnId ??= nextTurnId;
      groupedMessages.push(messages[endIndex + 1]!);
      endIndex += 1;
    }
    const grouped = groupedMessages.flatMap(messageActivities);
    const nextMessage = messages[endIndex + 1];
    const nextTurnId = messageTurnId(nextMessage);
    const followingMessage =
      groupedTurnId && nextTurnId && groupedTurnId !== nextTurnId
        ? undefined
        : nextMessage;
    const previousEntry = entries.at(-1);
    const previousTerminal =
      previousEntry?.type === "message" &&
      terminalMessage(previousEntry.message)
        ? previousEntry
        : undefined;
    const terminalTurnId = messageTurnId(previousTerminal?.message);
    const previousActivityEntry = previousTerminal
      ? precedingActivityGroup(entries, terminalTurnId)
      : undefined;
    const previousTurnId = terminalTurnId ?? previousActivityEntry?.turnId;
    const trailingTerminal =
      previousTerminal &&
      (groupedTurnId && previousTurnId
        ? groupedTurnId === previousTurnId
        : groupedMessages.every(trailingTurnMetadata))
        ? previousTerminal
        : undefined;
    const terminal = trailingTerminal?.message ?? followingMessage;
    const metadata = activityTurnMetadata(grouped);
    const turnSummary = [...grouped]
      .reverse()
      .find(
        (
          activity,
        ): activity is Extract<AgentActivity, { type: "turnSummary" }> =>
          activity.type === "turnSummary" && activity.status !== "running",
      );
    const terminalStatus = terminalActivityStatus(terminal, turnSummary);
    const failedSummaryMessage =
      turnSummary?.status === "failed"
        ? groupedMessages.find((entry) =>
            messageActivities(entry).includes(turnSummary),
          )
        : undefined;
    const failureNotice = [...grouped]
      .reverse()
      .find(
        (activity): activity is Extract<AgentActivity, { type: "notice" }> =>
          activity.type === "notice" &&
          activity.level === "error" &&
          activity.willRetry !== true &&
          (activity.agentScope?.isRoot ?? true) &&
          Boolean(activity.message.trim()) &&
          (!turnSummary?.correlation?.turnId ||
            !activity.correlation?.turnId ||
            activity.correlation.turnId === turnSummary.correlation.turnId),
      );
    const failureEntry: ChatTimelineEntry | null =
      failedSummaryMessage && turnSummary
        ? {
            type: "message",
            turnMetadata: null,
            message: {
              ...failedSummaryMessage,
              id: `${failedSummaryMessage.id}:failure`,
              content: [
                {
                  type: "activity",
                  activity: {
                    type: "notice",
                    id: `${turnSummary.id}:failure`,
                    status: "failed",
                    correlation:
                      failureNotice?.correlation ?? turnSummary.correlation,
                    level: "error",
                    message: "Turn failed",
                    details: failureNotice
                      ? [failureNotice.message, failureNotice.details]
                          .filter(Boolean)
                          .join("\n\n")
                      : "Review this turn’s output for details. Some steps may have completed.",
                    reasonCode: failureNotice?.reasonCode,
                    willRetry: failureNotice?.willRetry ?? null,
                  },
                },
              ],
            },
          }
        : null;
    const displayedMessages = groupedMessages.flatMap((groupedMessage) => {
      const visible = visibleWorkMessage(groupedMessage, terminalStatus);
      return visible ? [visible] : [];
    });
    const nativeStartedAtMs =
      turnSummary?.startedAtMs ??
      (turnSummary?.startedAt == null ? null : turnSummary.startedAt * 1_000);
    const nativeEndedAtMs =
      turnSummary?.completedAtMs ??
      (turnSummary?.completedAt == null
        ? null
        : turnSummary.completedAt * 1_000);
    const nativeStartedAt =
      nativeStartedAtMs === null
        ? null
        : new Date(nativeStartedAtMs).toISOString();
    const nativeEndedAt =
      nativeEndedAtMs === null ? null : new Date(nativeEndedAtMs).toISOString();
    const endedAt =
      nativeEndedAt ??
      (terminalMessage(followingMessage) ? followingMessage!.createdAt : null);
    const identity = resolveChatTurnIdentity({
      messages,
      startIndex: index,
      terminalMessage: terminal,
      turnMessages: groupedMessages,
    });

    if (trailingTerminal) {
      trailingTerminal.turnMetadata = mergeTurnMetadata(
        trailingTerminal.turnMetadata,
        metadata,
      );
      if (previousActivityEntry) {
        if (previousActivityEntry.kind === "turn") {
          previousActivityEntry.startedAt =
            nativeStartedAt ?? previousActivityEntry.startedAt;
          previousActivityEntry.endedAt =
            nativeEndedAt ?? previousActivityEntry.endedAt;
        }
        const trailingIdentity = resolveChatTurnIdentity({
          messages,
          startIndex: index,
          terminalMessage: trailingTerminal.message,
          turnMessages: [...previousActivityEntry.messages, ...groupedMessages],
        });
        const previousTurnKey = previousActivityEntry.turnKey;
        for (const entry of entries) {
          if (
            entry.type === "activityGroup" &&
            entry.turnKey === previousTurnKey
          ) {
            entry.turnId = trailingIdentity.turnId;
            entry.turnKey = trailingIdentity.turnKey;
          }
        }
      }
      if (displayedMessages.length > 0) {
        if (previousActivityEntry?.kind === "turn") {
          previousActivityEntry.messages.push(...displayedMessages);
        } else {
          const trailingEntries = projectWorkEntries({
            anchorSequence: trailingTerminal.message.sequence,
            displayedMessages,
            endedAt: nativeEndedAt ?? trailingTerminal.message.createdAt,
            identity,
            startedAt:
              nativeStartedAt ??
              precedingTurnStart(
                messages,
                index,
                identity.turnId,
                trailingTerminal.message,
              ),
          });
          entries.splice(entries.length - 1, 0, ...trailingEntries);
        }
      }
      if (failureEntry) entries.push(failureEntry);
      index = endIndex;
      continue;
    }

    if (followingMessage && terminalMessage(followingMessage) && metadata) {
      pendingTurnMetadata.set(
        followingMessage.id,
        mergeTurnMetadata(
          pendingTurnMetadata.get(followingMessage.id) ?? null,
          metadata,
        )!,
      );
    }
    if (displayedMessages.length > 0) {
      entries.push(
        ...projectWorkEntries({
          displayedMessages,
          endedAt,
          identity,
          startedAt:
            nativeStartedAt ??
            precedingTurnStart(messages, index, identity.turnId),
        }),
      );
    }
    if (failureEntry) entries.push(failureEntry);
    index = endIndex;
  }
  return entries;
}

/** Preview activities remain durable chat content, but never inherit an agent
 * prompt, terminal response, runtime turn or elapsed-time group. */
export function buildChatTimeline(
  messages: ChatMessage[],
): ChatTimelineEntry[] {
  const { agentMessages, previewGroups } = splitPreviewMessages(
    uniqueChatCommunicationMessages(messages),
  );
  const entries = buildAgentChatTimeline(agentMessages);
  if (!previewGroups.size) return entries;
  for (const [turnKey, group] of previewGroups) {
    const events = group.flatMap(messageActivities);
    const startedAtMs = Math.min(
      ...events.map(
        (event, index) =>
          event.startedAtMs ?? Date.parse(group[index]!.createdAt),
      ),
    );
    const endedAtMs = Math.max(
      ...events.map(
        (event, index) =>
          event.completedAtMs ??
          event.updatedAtMs ??
          Date.parse(group[index]!.createdAt),
      ),
    );
    entries.push({
      type: "activityGroup",
      kind: "tool",
      key: turnKey,
      turnKey,
      turnId: null,
      messages: group,
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: events.some((event) => event.status === "running")
        ? null
        : new Date(endedAtMs).toISOString(),
    });
  }
  return entries.sort(
    (a, b) => chatTimelineEntrySequence(a) - chatTimelineEntrySequence(b),
  );
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) return `${durationMs}ms`;
  if (durationMs < 60_000) {
    return `${Math.round(durationMs / 100) / 10}s`;
  }
  return `${Math.floor(durationMs / 60_000)}m ${Math.round((durationMs % 60_000) / 1_000)}s`;
}

export function formatTurnMetadata(
  metadata: ChatTurnMetadata | null,
): string | null {
  if (!metadata) return null;
  const realRate = turnTokenRates(
    metadata.tokenPerformance,
    metadata.durationMs,
  ).real;
  const parts = [
    metadata.totalTokens === null
      ? null
      : `${metadata.totalTokens.toLocaleString()}tok`,
    metadata.durationMs === null ? null : formatDuration(metadata.durationMs),
    realRate !== null ? `${formatTokenRate(realRate)} real` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function formatElapsedTime(startedAt: string, endedAt: string): string {
  const seconds = Math.max(
    1,
    Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1_000),
  );
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainder = seconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${remainder}s`;
  if (minutes > 0) return `${minutes}m ${remainder}s`;
  return `${remainder}s`;
}
