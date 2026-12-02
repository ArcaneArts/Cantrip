import type { ChatMessage, ChatNativeSuspension } from "@cantrip/protocol";

const EPOCH_MILLISECONDS_THRESHOLD = 100_000_000_000;

function epochMilliseconds(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return value < EPOCH_MILLISECONDS_THRESHOLD ? value * 1_000 : value;
}

function timestampMilliseconds(
  value: string | null | undefined,
): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolveRunningAgentStartedAtMs(
  messages: readonly ChatMessage[],
  fallbackStartedAt: string,
  suspension?: ChatNativeSuspension,
): number | null {
  const active =
    suspension &&
    !["idle", "completed", "stopped", "failed"].includes(suspension.phase)
      ? suspension.active
      : null;
  if (active) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!;
      for (let item = message.content.length - 1; item >= 0; item -= 1) {
        const content = message.content[item];
        if (
          content?.type !== "activity" ||
          content.activity.type !== "turnSummary"
        )
          continue;
        const summary = content.activity;
        if (
          summary.correlation?.threadId === active.threadId &&
          summary.correlation.turnId === active.turnId
        ) {
          if (summary.status !== "running") return null;
          return (
            epochMilliseconds(summary.startedAtMs) ??
            epochMilliseconds(summary.startedAt) ??
            timestampMilliseconds(message.createdAt)
          );
        }
      }
    }
    const original = messages.find(
      (message) =>
        message.role === "user" &&
        message.content.some(
          (content) =>
            content.type === "text" &&
            content.correlation?.threadId === active.threadId &&
            content.correlation.turnId === active.turnId,
        ),
    );
    return original ? timestampMilliseconds(original.createdAt) : null;
  }
  let latestTurnAnchorIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const role = messages[index]?.role;
    if (role === "user" || role === "system") {
      latestTurnAnchorIndex = index;
      break;
    }
  }

  for (
    let messageIndex = messages.length - 1;
    messageIndex >= Math.max(0, latestTurnAnchorIndex);
    messageIndex -= 1
  ) {
    const message = messages[messageIndex];
    if (!message) continue;
    for (
      let contentIndex = message.content.length - 1;
      contentIndex >= 0;
      contentIndex -= 1
    ) {
      const content = message.content[contentIndex];
      if (
        content?.type !== "activity" ||
        content.activity.type !== "turnSummary"
      ) {
        continue;
      }
      // A goal continuation can start without a new user prompt. A completed
      // turn ends the search for its successor's start time.
      if (content.activity.status !== "running") return null;
      return (
        epochMilliseconds(content.activity.startedAtMs) ??
        epochMilliseconds(content.activity.startedAt) ??
        timestampMilliseconds(message.createdAt) ??
        timestampMilliseconds(fallbackStartedAt)
      );
    }
  }

  const latestTurnAnchor = messages[latestTurnAnchorIndex];
  if (latestTurnAnchor) {
    return (
      timestampMilliseconds(latestTurnAnchor.createdAt) ??
      timestampMilliseconds(fallbackStartedAt)
    );
  }

  return timestampMilliseconds(fallbackStartedAt);
}

export function formatRunningAgentDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}
