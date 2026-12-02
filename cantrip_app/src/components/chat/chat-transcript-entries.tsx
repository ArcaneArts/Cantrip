import { AgentChatMessage, messageCommunication } from "./agent-chat-message";
import { AutomationRunLink } from "./automation-run-link";
import {
  councilProjectRequestLink,
  councilProjectResultLink,
} from "@cantrip/protocol";
import type { AgentActivity, ChatMessage } from "@cantrip/protocol";
import {
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  GitFork,
  Loader2,
  Pencil,
  User,
} from "lucide-react";
import { memo, useMemo, type FormEvent, type RefObject } from "react";

import {
  ActivityGroup,
  CompletedTurnActivityGroup,
} from "@/components/chat/activity";
import type { AgentTranscriptEntry } from "@/components/chat/agent-turn-projection";
import {
  editableMessageAttachments,
  editableMessageText,
} from "@/components/chat/latest-message-edit";
import { MessageContent } from "@/components/chat/message-content";
import { CouncilHandoffLink } from "@/components/council/council-handoff-link";
import { ChatMessageFileSummary } from "./chat-message-file-summary";
import {
  editedFilesByAssistantMessage,
  messageFileSummary,
  MessageFileSummary,
} from "@/components/chat/message-file-summary";
import { SubagentLifecycleCard } from "@/components/chat/subagent-lifecycle-card";
import { formatTurnMetadata } from "@/components/chat/timeline";
import { Badge } from "@/components/ui/badge";
import { TooltipButton } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { NativeTurnSettingsEvidence } from "@/lib/native-turn-settings-evidence";
import { transcriptModelLabels } from "./transcript-model-labels";

const noNativeTurnSettings: readonly NativeTurnSettingsEvidence[] = [];

export interface EditingSentMessage {
  error: string | null;
  id: string;
  text: string;
}

type CompletedTurnWorkSegment =
  | {
      activities: AgentActivity[];
      key: string;
      type: "activities";
    }
  | {
      key: string;
      message: ChatMessage;
      type: "thought";
    };

function completedTurnThought(
  content: ChatMessage["content"][number],
): boolean {
  return (
    content.type !== "activity" ||
    content.activity.type === "reasoning" ||
    content.activity.type === "notice" ||
    content.activity.type === "contextCompaction"
  );
}

function completedTurnSegmentMessage(
  message: ChatMessage,
  content: ChatMessage["content"][number],
  contentIndex: number,
): ChatMessage {
  return {
    ...message,
    id: `${message.id}:completed-work:${contentIndex}`,
    content: [content],
  };
}

function completedTurnWorkSegments(
  messages: readonly ChatMessage[],
): CompletedTurnWorkSegment[] {
  const segments: CompletedTurnWorkSegment[] = [];
  let activities: AgentActivity[] = [];

  const flushActivities = () => {
    const first = activities[0];
    if (!first) return;
    segments.push({
      activities,
      key: `activities:${first.id}`,
      type: "activities",
    });
    activities = [];
  };

  for (const message of messages) {
    message.content.forEach((content, contentIndex) => {
      if (!completedTurnThought(content) && content.type === "activity") {
        activities.push(content.activity);
        return;
      }
      flushActivities();
      const segmented = completedTurnSegmentMessage(
        message,
        content,
        contentIndex,
      );
      segments.push({
        key: `thought:${segmented.id}`,
        message: segmented,
        type: "thought",
      });
    });
  }
  flushActivities();
  return segments;
}

export interface ChatTranscriptEntriesProps {
  buttonTooltips?: boolean;
  chatId?: string;
  copiedMessageId: string | null;
  editedMessageRef: RefObject<HTMLTextAreaElement | null>;
  editingSentMessage: EditingSentMessage | null;
  entries: readonly AgentTranscriptEntry[];
  nativeTurnSettings?: readonly NativeTurnSettingsEvidence[];
  forkPending: boolean;
  latestEditableMessageId: string | null;
  latestLiveActivityGroupKey: string | null;
  retryPending: boolean;
  onCancelEditingMessage(): void;
  onChangeEditingMessage(messageId: string, text: string): void;
  onCopyMessage(messageId: string, text: string): Promise<void>;
  onEditMessage(message: ChatMessage): void;
  onForkMessage?(messageId: string): void;
  onOpenFile(path: string, worktreeId?: string | null): void;
  onSubmitEditedMessage(message: ChatMessage, event?: FormEvent): void;
  onViewSubagent?: (agentKey: string) => void;
  onViewTrajectory?: (turnKey: string) => void;
}

export const ChatTranscriptEntries = memo(function ChatTranscriptEntries({
  buttonTooltips,
  chatId,
  copiedMessageId,
  editedMessageRef,
  editingSentMessage,
  entries,
  nativeTurnSettings = noNativeTurnSettings,
  forkPending,
  latestEditableMessageId,
  latestLiveActivityGroupKey,
  retryPending,
  onCancelEditingMessage,
  onChangeEditingMessage,
  onCopyMessage,
  onEditMessage,
  onForkMessage,
  onOpenFile,
  onSubmitEditedMessage,
  onViewSubagent,
  onViewTrajectory,
}: ChatTranscriptEntriesProps) {
  const editedFiles = editedFilesByAssistantMessage(entries);
  const modelLabels = useMemo(
    () => transcriptModelLabels(entries, nativeTurnSettings),
    [entries, nativeTurnSettings],
  );
  return entries.map((transcriptEntry) => {
    if (transcriptEntry.type === "agent") {
      if (!onViewSubagent) return null;
      return (
        <SubagentLifecycleCard
          agent={transcriptEntry.agent}
          key={"agent:" + transcriptEntry.agent.key}
          onOpen={onViewSubagent}
        />
      );
    }
    const entry = transcriptEntry.entry;
    if (entry.type === "activityGroup") {
      if (entry.kind === "turn") {
        const workSegments = completedTurnWorkSegments(entry.messages);
        return (
          <CompletedTurnActivityGroup
            endedAt={entry.endedAt}
            key={entry.key}
            onViewTrajectory={onViewTrajectory}
            startedAt={entry.startedAt}
            turnId={entry.turnId}
            turnKey={entry.turnKey}
          >
            {workSegments.map((segment) =>
              segment.type === "activities" ? (
                <ActivityGroup
                  active={false}
                  activities={segment.activities}
                  key={segment.key}
                  turnId={entry.turnId}
                  turnKey={entry.turnKey}
                />
              ) : (
                <div data-slot="completed-turn-thought" key={segment.key}>
                  <MessageContent
                    buttonTooltips={buttonTooltips}
                    message={segment.message}
                    onOpenFile={onOpenFile}
                  />
                </div>
              ),
            )}
          </CompletedTurnActivityGroup>
        );
      }
      if (entry.kind === "compaction") {
        return (
          <div
            data-turn-id={entry.turnId ?? undefined}
            data-turn-key={entry.turnKey}
            key={entry.key}
          >
            {entry.messages.map((message) => (
              <MessageContent
                buttonTooltips={buttonTooltips}
                key={message.id}
                message={message}
                onOpenFile={onOpenFile}
              />
            ))}
          </div>
        );
      }
      const groupedActivities = entry.messages.flatMap((message) =>
        message.content.flatMap((item) =>
          item.type === "activity" ? [item.activity] : [],
        ),
      );
      return (
        <ActivityGroup
          activities={groupedActivities}
          active={entry.key === latestLiveActivityGroupKey}
          key={entry.key}
          onViewTrajectory={onViewTrajectory}
          turnId={entry.turnId}
          turnKey={entry.turnKey}
        />
      );
    }
    const message = entry.message;
    const source = message.content.find(
      (item) =>
        item.type === "text" &&
        (item.automation?.targetKind === "council" ||
          item.councilPeerMessage ||
          item.councilProjectResult ||
          item.councilProjectRequest ||
          item.councilProviderRecovery),
    );
    if (source?.type === "text") {
      if (source.automation?.targetKind === "council") {
        return (
          <AutomationRunLink key={message.id} source={source.automation} />
        );
      }
      if (source.councilProviderRecovery) {
        const messageId = source.councilProviderRecovery.messageId;
        const query = new URLSearchParams({ councilAgent: message.chatId });
        if (messageId) query.set("message", messageId);
        return (
          <a
            key={message.id}
            href={`?${query}`}
            className="inline-flex w-fit items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
          >
            Continued after provider switch
            <ArrowUpRight
              aria-label="Open original request"
              className="size-3"
            />
          </a>
        );
      }
      const {
        councilPeerMessage,
        councilProjectRequest,
        councilProjectResult,
      } = source;
      if (councilPeerMessage) {
        return (
          <CouncilHandoffLink
            key={message.id}
            agentId={message.chatId}
            source={councilPeerMessage}
          />
        );
      }
      const resultTitle =
        councilProjectResult?.targetKind === "task"
          ? "Task result"
          : "Project result";
      const requestTitle =
        councilProjectRequest?.targetKind === "task"
          ? "Task request"
          : "Project request";
      return (
        <a
          key={message.id}
          data-slot={
            councilProjectRequest
              ? "council-project-request"
              : "council-project-result"
          }
          className="inline-flex w-fit items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
          href={
            councilProjectRequest
              ? councilProjectRequestLink(councilProjectRequest)
              : councilProjectResult &&
                councilProjectResultLink(councilProjectResult)
          }
        >
          {councilProjectRequest ? requestTitle : resultTitle}
          {councilProjectResult ? (
            <span className="capitalize">· {councilProjectResult.status}</span>
          ) : null}
          <ArrowUpRight aria-label="Open project source" className="size-3" />
        </a>
      );
    }
    const communication = messageCommunication(message);
    if (communication)
      return (
        <AgentChatMessage
          key={message.id}
          message={message}
          communication={communication}
          onOpenFile={onOpenFile}
        />
      );
    const turnMetadata = formatTurnMetadata(entry.turnMetadata);
    const user = message.role === "user";
    const system = message.role === "system";
    const workThought =
      message.role === "assistant" &&
      message.content.every(
        (item) =>
          (item.type === "text" && item.phase === "commentary") ||
          (item.type === "activity" && item.activity.type === "reasoning"),
      );
    const assistantText =
      message.role === "assistant"
        ? message.content
            .flatMap((item) =>
              item.type === "text" && item.phase !== "commentary"
                ? [item.text]
                : [],
            )
            .join("\n\n")
        : "";
    const fileSummary = messageFileSummary(
      message,
      editedFiles.get(message.id) ?? [],
    );
    const editingThisMessage = user && editingSentMessage?.id === message.id;
    const canEditMessage = user && latestEditableMessageId === message.id;
    const copyText = user ? editableMessageText(message) : assistantText;
    const copyLabel = user ? "Copy message" : "Copy response";
    const messageAttachments = user ? editableMessageAttachments(message) : [];
    const MessageContainer = editingThisMessage ? "form" : "div";
    return (
      <div
        key={message.id}
        data-chat-message-id={message.id}
        data-chat-history-anchor={user ? message.id : undefined}
        className={cn("flex gap-3", user && "justify-end")}
      >
        {!user && !workThought ? (
          <div
            className={cn(
              "mt-1 grid size-7 shrink-0 place-items-center rounded-lg border bg-card",
              system && "border-destructive/30 text-destructive",
            )}
          >
            <Bot className="size-3.5" />
          </div>
        ) : null}
        <MessageContainer
          onSubmit={
            editingThisMessage
              ? (event) => onSubmitEditedMessage(message, event)
              : undefined
          }
          className={cn(
            "min-w-0",
            user && "max-w-[85%] sm:max-w-[42rem]",
            editingThisMessage && "w-full",
            !user && !system && "flex-1 py-1",
            system && "max-w-[85%]",
          )}
        >
          <div
            data-chat-message-role={user ? "user" : undefined}
            className={cn(
              user &&
                "overflow-clip rounded-2xl border border-transparent bg-muted/80 px-4 py-3 text-foreground",
              system &&
                "overflow-clip rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-destructive",
            )}
          >
            {user && message.mode !== "default" ? (
              <Badge
                variant="outline"
                className={cn(
                  "mb-2 h-5 capitalize",
                  message.mode === "goal"
                    ? "border-violet-500/30 text-violet-600 dark:text-violet-400"
                    : "border-sky-500/30 text-sky-600 dark:text-sky-400",
                )}
              >
                {message.mode} mode
              </Badge>
            ) : null}
            {editingThisMessage ? (
              <div className="space-y-3">
                <textarea
                  ref={editedMessageRef}
                  aria-label="Edit latest message"
                  className="max-h-[min(60vh,32rem)] min-h-40 w-full field-sizing-content resize-y overflow-y-auto bg-transparent text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground"
                  disabled={retryPending}
                  onChange={(event) =>
                    onChangeEditingMessage(message.id, event.target.value)
                  }
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      onSubmitEditedMessage(message);
                    }
                  }}
                  rows={1}
                  value={editingSentMessage.text}
                />
                {messageAttachments.length > 0 ? (
                  <MessageContent
                    buttonTooltips={buttonTooltips}
                    message={{
                      ...message,
                      content: messageAttachments.map((attachment) => ({
                        type: "attachment" as const,
                        attachment,
                      })),
                    }}
                    onOpenFile={onOpenFile}
                  />
                ) : null}
                {editingSentMessage.error ? (
                  <p className="text-xs text-destructive" role="alert">
                    {editingSentMessage.error}
                  </p>
                ) : null}
              </div>
            ) : (
              <MessageContent
                buttonTooltips={buttonTooltips}
                message={message}
                onOpenFile={onOpenFile}
              />
            )}
            {fileSummary ? (
              chatId ? (
                <ChatMessageFileSummary
                  chatId={chatId}
                  model={fileSummary}
                  onOpenFile={(path) => onOpenFile(path, message.worktreeId)}
                />
              ) : (
                <MessageFileSummary
                  model={fileSummary}
                  onOpenFile={(path) => onOpenFile(path, message.worktreeId)}
                />
              )
            ) : null}
            {user && modelLabels.has(message.id) ? (
              <p
                data-slot="turn-model-label"
                className="mt-1.5 truncate text-[10px] text-muted-foreground"
              >
                {modelLabels.get(message.id)}
              </p>
            ) : null}
          </div>
          {!editingThisMessage && (copyText || canEditMessage) ? (
            <div
              data-slot="message-actions"
              className={cn(
                "mt-2 flex items-center gap-1 text-muted-foreground",
                user && "justify-end",
              )}
            >
              {copyText ? (
                <TooltipButton
                  tooltip={buttonTooltips ? copyLabel : undefined}
                  aria-label={copyLabel}
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  type="button"
                  title={copyLabel}
                  onClick={() => void onCopyMessage(message.id, copyText)}
                >
                  {copiedMessageId === message.id ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                </TooltipButton>
              ) : null}
              {canEditMessage ? (
                <TooltipButton
                  tooltip={buttonTooltips ? "Edit and resend" : undefined}
                  aria-label="Edit and resend latest message"
                  className="size-7 text-muted-foreground"
                  onClick={() => onEditMessage(message)}
                  size="icon"
                  title="Edit and resend"
                  type="button"
                  variant="ghost"
                >
                  <Pencil className="size-3.5" />
                </TooltipButton>
              ) : null}
              {assistantText && onForkMessage ? (
                <TooltipButton
                  tooltip={
                    buttonTooltips ? "Fork agent from this response" : undefined
                  }
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  title="Fork agent from this response"
                  disabled={forkPending}
                  onClick={() => onForkMessage(message.id)}
                >
                  <GitFork className="size-3.5" />
                  <span className="sr-only">Fork agent from this response</span>
                </TooltipButton>
              ) : null}
              {assistantText && turnMetadata ? (
                <span className="ml-1 text-[10px] tabular-nums text-muted-foreground/70">
                  {turnMetadata}
                </span>
              ) : null}
            </div>
          ) : null}
          {editingThisMessage ? (
            <div
              data-slot="message-actions"
              className="mt-2 flex items-center gap-2"
            >
              <TooltipButton
                tooltip={buttonTooltips ? "Cancel editing" : undefined}
                aria-label={buttonTooltips ? "Cancel" : undefined}
                disabled={retryPending}
                onClick={onCancelEditingMessage}
                size="sm"
                type="button"
                variant="ghost"
              >
                Cancel
              </TooltipButton>
              <TooltipButton
                tooltip={buttonTooltips ? "Resend edited message" : undefined}
                aria-label={buttonTooltips ? "Send" : undefined}
                disabled={
                  retryPending ||
                  (!editingSentMessage.text.trim() &&
                    messageAttachments.length === 0)
                }
                size="sm"
                type="submit"
              >
                {retryPending ? <Loader2 className="animate-spin" /> : null}
                Send
              </TooltipButton>
            </div>
          ) : null}
        </MessageContainer>
        {user ? (
          <div className="mt-1 grid size-7 shrink-0 place-items-center rounded-lg bg-muted">
            <User className="size-3.5" />
          </div>
        ) : null}
      </div>
    );
  });
});
