import type { ExplorerDirectory, ProjectSummary } from "@cantrip/protocol";
import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { clientEncryption } from "@/lib/client-encryption";
import { activeConversationCatalogOptions } from "@/lib/active-conversation-catalog";
import type { ConversationCatalogPage } from "@/lib/api/conversations";
import type { WorktreeDirectoryTarget } from "@/lib/api/files";
import {
  chatMessageLiveQueryKey,
  chatMessagePagesQueryKey,
  mergeChatMessageHistory,
  type ChatMessageLiveOverlay,
  type ChatMessagePage,
} from "@/lib/chat-message-history";
import { writeProjectResumeSnapshot } from "@/lib/project-resume-snapshot";
import { scheduleWhenIdle } from "@/lib/schedule-when-idle";

export type ObservedResumeDirectory = {
  target: WorktreeDirectoryTarget;
  data: ExplorerDirectory;
};

export function useProjectResumeRecorder({
  project,
  chatId,
  directory,
}: {
  project: ProjectSummary | undefined;
  chatId: string | null;
  directory: ObservedResumeDirectory | null;
}) {
  const client = useQueryClient();
  const encryption = useSyncExternalStore(
    clientEncryption.subscribe,
    clientEncryption.getSnapshot,
    clientEncryption.getSnapshot,
  );
  useEffect(() => {
    if (!project || !chatId || encryption.status !== "ready") return;
    const projectId = project.id;
    const catalogKey = activeConversationCatalogOptions(projectId).queryKey;
    const messagesKey = chatMessagePagesQueryKey(chatId);
    const liveKey = chatMessageLiveQueryKey(chatId);
    let scheduled: (() => void) | undefined;
    let saving: AbortController | undefined;

    const record = () => {
      scheduled = undefined;
      const catalog =
        client.getQueryState<InfiniteData<ConversationCatalogPage>>(catalogKey);
      const messages = client.getQueryState<ChatMessagePage>(messagesKey);
      const active = catalog?.data?.pages[0];
      if (
        !catalog?.dataUpdatedAt ||
        !messages?.dataUpdatedAt ||
        active?.state !== "active" ||
        !messages.data
      )
        return;
      const live = client.getQueryData<ChatMessageLiveOverlay>(liveKey);
      const merged = mergeChatMessageHistory([messages.data], live);
      const oldest = merged[0];
      const head = {
        messages: merged,
        page: {
          ...messages.data.page,
          oldestSequence: oldest?.sequence ?? null,
          newestSequence: merged.at(-1)?.sequence ?? null,
          startsAtUserTurn: oldest?.role === "user",
        },
      };
      saving?.abort();
      saving = new AbortController();
      void writeProjectResumeSnapshot(
        {
          project,
          catalog: active,
          chat: { id: chatId, head },
          directory,
        },
        saving.signal,
      );
    };
    const schedule = () => {
      scheduled?.();
      scheduled = scheduleWhenIdle(record);
    };
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const key = event.query.queryKey;
      if (
        (key[0] === "messages" && key[1] === chatId && key[2] === "pages") ||
        (key[0] === "message-live" && key[1] === chatId) ||
        (key[0] === "chats" &&
          key[1] === projectId &&
          key[2] === "conversations" &&
          key[3] === "active")
      )
        schedule();
    });
    schedule();
    return () => {
      scheduled?.();
      saving?.abort();
      unsubscribe();
    };
  }, [chatId, client, directory, encryption, project]);
}
