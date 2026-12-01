import {
  ChevronRight,
  FileAudio,
  FileImage,
  FileText,
  Loader2,
  Paperclip,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  formatAttachmentBytes,
  pastedTextAttachmentLabel,
} from "@/components/chat/attachment-utils";
import { TooltipButton, TooltipTarget } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { loadChatAttachmentContent } from "@/lib/api";

export interface AttachmentPresentation {
  chatId?: string;
  createdAt?: string;
  fileName: string;
  id: string;
  kind: "audio" | "file" | "image" | "text";
  mimeType: string;
  previewText: string | null;
  sizeBytes: number;
  source: "file" | "paste";
  status?: "failed" | "ready";
}

function useAttachmentContentUrl(
  attachment: AttachmentPresentation | null,
  contentUrl: string | null,
  enabled: boolean,
): string | null {
  const [resolved, setResolved] = useState<string | null>(null);
  useEffect(() => {
    setResolved(null);
    if (!enabled || !attachment || !contentUrl) return;
    if (/^(?:blob:|data:)/u.test(contentUrl)) {
      setResolved(contentUrl);
      return;
    }
    if (!attachment.chatId || !attachment.createdAt || !attachment.status) {
      return;
    }
    let objectUrl: string | null = null;
    let cancelled = false;
    void loadChatAttachmentContent({
      ...attachment,
      chatId: attachment.chatId,
      status: attachment.status,
      createdAt: attachment.createdAt,
    })
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setResolved(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setResolved(null);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment, contentUrl, enabled]);
  return resolved;
}

function AttachmentIcon({ kind }: Pick<AttachmentPresentation, "kind">) {
  const Icon =
    kind === "image"
      ? FileImage
      : kind === "audio"
        ? FileAudio
        : kind === "text"
          ? FileText
          : Paperclip;
  return <Icon className="size-4" />;
}

export function AttachmentPreview({
  attachment,
  buttonTooltips,
  contentUrl,
  error,
  onOpen,
  onRemove,
  onRestoreText,
  uploading = false,
}: {
  attachment: AttachmentPresentation;
  buttonTooltips?: boolean;
  contentUrl: string;
  error?: string | null;
  onOpen?(): void;
  onRemove?(): void;
  onRestoreText?(): Promise<void> | void;
  uploading?: boolean;
}) {
  const [restoring, setRestoring] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    const element = card.current;
    if (!element || attachment.kind !== "image" || nearViewport) return;
    if (typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNearViewport(true);
      },
      { rootMargin: "160px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [attachment.kind, nearViewport]);
  const resolvedContentUrl = useAttachmentContentUrl(
    attachment,
    contentUrl,
    attachment.kind === "image" && !uploading && nearViewport,
  );

  if (attachment.source === "paste" && onRestoreText) {
    const label = pastedTextAttachmentLabel(
      attachment.previewText,
      attachment.fileName,
    );
    return (
      <div
        className={cn(
          "group/attachment relative w-64 min-w-0 rounded-xl border bg-muted/30 px-2.5 py-2",
          error && "border-destructive/40",
        )}
      >
        <TooltipTarget
          tooltip={
            buttonTooltips ? `Preview ${attachment.fileName}` : undefined
          }
        >
          <button
            type="button"
            className="flex w-full min-w-0 items-center gap-2 pr-7 text-left"
            disabled={uploading || !onOpen}
            onClick={onOpen}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background/60 text-muted-foreground">
              {uploading ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <FileText className="size-3.5" />
              )}
            </span>
            <span
              className="min-w-0 flex-1 truncate text-xs font-medium"
              title={label}
            >
              {label}
            </span>
          </button>
        </TooltipTarget>
        <TooltipTarget
          tooltip={buttonTooltips ? (error ?? "Show in text field") : undefined}
        >
          <button
            type="button"
            className={cn(
              "ml-10 mt-0.5 inline-flex items-center gap-0.5 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-60",
              error && "text-destructive",
            )}
            disabled={uploading || restoring}
            title={error ?? undefined}
            onClick={() => {
              setRestoring(true);
              void Promise.resolve()
                .then(onRestoreText)
                .catch(() => undefined)
                .finally(() => setRestoring(false));
            }}
          >
            {restoring
              ? "Restoring…"
              : uploading
                ? "Uploading…"
                : "Show in text field"}
            {!restoring && !uploading ? (
              <ChevronRight className="size-3" />
            ) : null}
          </button>
        </TooltipTarget>
        {onRemove ? (
          <TooltipButton
            tooltip={
              buttonTooltips ? `Remove ${attachment.fileName}` : undefined
            }
            aria-label={buttonTooltips ? "Remove attachment" : undefined}
            type="button"
            size="icon"
            variant="ghost"
            className="absolute right-1.5 top-1.5 size-6 rounded-full opacity-0 transition-opacity group-hover/attachment:opacity-100 focus-visible:opacity-100"
            title={`Remove ${attachment.fileName}`}
            onClick={onRemove}
          >
            <X className="size-3" />
            <span className="sr-only">Remove attachment</span>
          </TooltipButton>
        ) : null}
      </div>
    );
  }

  return (
    <div
      ref={card}
      className={cn(
        "group/attachment relative min-w-0 overflow-hidden rounded-xl border bg-muted/30",
        attachment.kind === "image" ? "w-40" : "w-56",
        error && "border-destructive/40",
      )}
    >
      <TooltipTarget
        tooltip={buttonTooltips ? `Preview ${attachment.fileName}` : undefined}
      >
        <button
          type="button"
          className="block w-full text-left"
          disabled={uploading}
          onClick={onOpen}
        >
          {attachment.kind === "image" && !uploading && resolvedContentUrl ? (
            <img
              alt={attachment.fileName}
              className="h-24 w-full object-cover"
              loading="lazy"
              src={resolvedContentUrl}
            />
          ) : attachment.kind === "text" && attachment.previewText ? (
            <pre className="h-20 overflow-hidden px-3 pt-2 font-mono text-[10px] leading-4 whitespace-pre-wrap text-muted-foreground [mask-image:linear-gradient(to_bottom,black_55%,transparent)]">
              {attachment.previewText}
            </pre>
          ) : (
            <div className="grid h-16 place-items-center text-muted-foreground">
              {uploading ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <AttachmentIcon kind={attachment.kind} />
              )}
            </div>
          )}
          <div className="flex min-w-0 items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium">
                {attachment.fileName}
              </span>
              <span
                className={cn(
                  "block truncate text-[10px] text-muted-foreground",
                  error && "text-destructive",
                )}
              >
                {error ??
                  (uploading
                    ? "Uploading…"
                    : `${attachment.source === "paste" ? "Pasted text · " : ""}${formatAttachmentBytes(attachment.sizeBytes)}`)}
              </span>
            </span>
          </div>
        </button>
      </TooltipTarget>
      {onRemove ? (
        <TooltipButton
          tooltip={buttonTooltips ? `Remove ${attachment.fileName}` : undefined}
          aria-label={buttonTooltips ? "Remove attachment" : undefined}
          type="button"
          size="icon"
          variant="outline"
          className="absolute right-1.5 top-1.5 size-6 rounded-full opacity-0 shadow-sm transition-opacity group-hover/attachment:opacity-100 focus-visible:opacity-100"
          title={`Remove ${attachment.fileName}`}
          onClick={onRemove}
        >
          <X className="size-3" />
          <span className="sr-only">Remove attachment</span>
        </TooltipButton>
      ) : null}
    </div>
  );
}

export function AttachmentViewerDialog({
  attachment,
  buttonTooltips,
  contentUrl,
  onOpenChange,
  open,
}: {
  attachment: AttachmentPresentation | null;
  buttonTooltips?: boolean;
  contentUrl: string | null;
  onOpenChange(open: boolean): void;
  open: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resolvedContentUrl = useAttachmentContentUrl(
    attachment,
    contentUrl,
    open,
  );

  useEffect(() => {
    setText(null);
    setError(null);
    if (
      !open ||
      !attachment ||
      attachment.kind !== "text" ||
      !resolvedContentUrl
    ) {
      return;
    }
    const controller = new AbortController();
    void fetch(resolvedContentUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      })
      .then(setText)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    return () => controller.abort();
  }, [attachment, open, resolvedContentUrl]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeTooltip={buttonTooltips ? "Close attachment" : undefined}
        className="flex max-h-[85vh] max-w-4xl flex-col"
      >
        <DialogHeader>
          <DialogTitle className="truncate pr-8">
            {attachment?.fileName ?? "Attachment"}
          </DialogTitle>
          {attachment ? (
            <DialogDescription>
              {attachment.mimeType} ·{" "}
              {formatAttachmentBytes(attachment.sizeBytes)}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {attachment && resolvedContentUrl ? (
          <div className="min-h-0 flex-1 overflow-auto rounded-xl bg-muted/25 p-3">
            {attachment.kind === "image" ? (
              <img
                alt={attachment.fileName}
                className="mx-auto max-h-[65vh] max-w-full rounded-lg object-contain"
                src={resolvedContentUrl}
              />
            ) : attachment.kind === "audio" ? (
              <audio className="w-full" controls src={resolvedContentUrl} />
            ) : attachment.kind === "text" ? (
              error ? (
                <p className="text-sm text-destructive">
                  Could not load attachment: {error}
                </p>
              ) : text === null ? (
                <div className="grid min-h-40 place-items-center text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                </div>
              ) : (
                <pre className="overflow-auto font-mono text-xs leading-5 whitespace-pre-wrap break-words">
                  {text}
                </pre>
              )
            ) : (
              <div className="grid min-h-40 place-items-center gap-3 text-center">
                <AttachmentIcon kind={attachment.kind} />
                <a
                  className="text-sm underline underline-offset-4"
                  download={attachment.fileName}
                  href={resolvedContentUrl}
                >
                  Download {attachment.fileName}
                </a>
              </div>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
