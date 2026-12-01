import type { ChatSummary } from "@cantrip/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { MessageContent } from "@/components/chat/message-content";
import { CantripLoading } from "@/components/ui/cantrip-loading";
import { getChatComposerDraft } from "@/lib/api/chats";
import { useAppLiveScope } from "@/lib/app-live-react";
import {
  chatComposerDraftQueryKey,
  startupChatDraftQueryKey,
} from "@/lib/chat-composer-draft-persistence";
import { useChatMessageHistory } from "@/lib/use-chat-message-history";
import { cn } from "@/lib/utils";

/** The verified conversation can render before this window acquires a pane. */
export function StartupChat({ chat }: { chat: ChatSummary }) {
  const queryClient = useQueryClient();
  const draftKey = startupChatDraftQueryKey(chat.id);
  const [text, setText] = useState(() =>
    queryClient.getQueryData<string>(draftKey),
  );
  const draft = useQuery({
    queryKey: chatComposerDraftQueryKey(chat.id),
    queryFn: () => getChatComposerDraft(chat.id),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const history = useChatMessageHistory({ chatId: chat.id });
  const viewport = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  useAppLiveScope({ kind: "chat", chatId: chat.id });
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    if (prepend.current && !history.isFetchingOlder) {
      element.scrollTop =
        prepend.current.top + element.scrollHeight - prepend.current.height;
      prepend.current = null;
    } else if (atBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [history.data, history.isFetchingOlder]);

  return (
    <section
      aria-label={chat.title}
      className="flex min-h-0 flex-1 flex-col"
      data-slot="startup-chat"
    >
      <div
        ref={viewport}
        data-slot="startup-chat-messages"
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          atBottom.current = scrollHeight - scrollTop - clientHeight < 48;
          if (
            scrollTop < 128 &&
            !atBottom.current &&
            history.hasOlder &&
            !history.isFetchingOlder &&
            !prepend.current
          ) {
            prepend.current = { height: scrollHeight, top: scrollTop };
            void history.fetchOlder();
          }
        }}
      >
        {history.isLoading ? (
          <CantripLoading label="Loading messages…" />
        ) : null}
        {history.isError && history.data.length === 0 ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Messages could not be loaded.
          </p>
        ) : null}
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          {history.data.map((message) => (
            <article
              className={cn(
                "min-w-0 max-w-full text-sm",
                message.role === "user" &&
                  "ml-auto rounded-xl bg-muted px-4 py-2",
              )}
              key={message.id}
            >
              <MessageContent message={message} />
            </article>
          ))}
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-4">
        <textarea
          aria-label="Draft message"
          aria-autocomplete="list"
          className="min-h-16 w-full rounded-xl border bg-background p-3 text-sm"
          maxLength={100_000}
          placeholder="Write a message…"
          value={text ?? draft.data?.text ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            queryClient.setQueryData(draftKey, value);
            setText(value);
          }}
        />
        <p role="status" className="text-xs text-muted-foreground">
          Connecting workspace to send
        </p>
      </div>
    </section>
  );
}
