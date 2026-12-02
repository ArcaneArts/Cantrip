import { memo, useLayoutEffect, useMemo, useRef } from "react";
import MarkdownRenderer, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { SyntaxHighlightedCode } from "@/components/chat/markdown-code";
import { MarkdownCodeBlock } from "@/components/chat/markdown-code-block";
import {
  markdownColorFromHref,
  normalizeHexColor,
  remarkMarkdownColors,
} from "@/components/chat/markdown-color";
import { remarkMarkdownAnchors } from "@/components/chat/markdown-anchors";
import { MarkdownColorPreview } from "@/components/chat/markdown-color-preview";
import {
  markdownFileLinkUrlTransform,
  markdownFilePathFromHref,
} from "@/components/chat/markdown-file-link";
import { cn } from "@/lib/utils";

const MARKDOWN_REMARK_PLUGINS = [remarkGfm, remarkMarkdownColors];

export function handleMarkdownLinkClick(
  event: { preventDefault(): void },
  href: string | undefined,
  onOpenLink: ((url: string) => void) | undefined,
  onOpenFile?: (path: string) => void,
): boolean {
  const filePath = markdownFilePathFromHref(href);
  if (filePath) {
    event.preventDefault();
    onOpenFile?.(filePath);
    return true;
  }
  if (!onOpenLink || !href) return false;
  event.preventDefault();
  onOpenLink(href);
  return true;
}

export const Markdown = memo(function Markdown({
  children,
  inverse = false,
  onOpenFile,
  onOpenLink,
  onNavigateLink,
  headingAnchors = false,
}: {
  children: string;
  inverse?: boolean;
  onOpenFile?(path: string): void;
  onOpenLink?(url: string): void;
  onNavigateLink?(href: string): boolean;
  headingAnchors?: boolean;
}) {
  const linkHandlers = useRef({ onOpenFile, onOpenLink, onNavigateLink });
  useLayoutEffect(() => {
    linkHandlers.current = { onOpenFile, onOpenLink, onNavigateLink };
  }, [onOpenFile, onOpenLink, onNavigateLink]);

  // Keep the rendered nodes mounted so browser text selections survive handler updates.
  const components = useMemo<Components>(
    () => ({
      a: ({ children: linkChildren, ...props }) => {
        const color = markdownColorFromHref(props.href);
        if (color) {
          return (
            <MarkdownColorPreview hex={color} inverse={inverse}>
              {linkChildren}
            </MarkdownColorPreview>
          );
        }
        const filePath = markdownFilePathFromHref(props.href);
        return (
          <a
            {...props}
            className={cn(
              "break-all underline underline-offset-4",
              inverse
                ? "decoration-primary-foreground/60"
                : "decoration-foreground/40",
            )}
            rel="noreferrer"
            target={filePath ? undefined : "_blank"}
            onClick={(event) => {
              const { onOpenFile, onOpenLink, onNavigateLink } =
                linkHandlers.current;
              if (props.href && onNavigateLink?.(props.href)) {
                event.preventDefault();
                return;
              }
              handleMarkdownLinkClick(
                event,
                props.href,
                onOpenLink,
                onOpenFile,
              );
            }}
          >
            {linkChildren}
          </a>
        );
      },
      blockquote: ({ children: quoteChildren }) => (
        <blockquote
          className={cn(
            "my-3 border-l-2 pl-4 italic",
            inverse
              ? "border-primary-foreground/40 text-primary-foreground/80"
              : "text-muted-foreground",
          )}
        >
          {quoteChildren}
        </blockquote>
      ),
      code: ({ children: codeChildren, className, node, ...props }) => {
        const fenced =
          Boolean(className) ||
          (node?.position?.start.line !== node?.position?.end.line &&
            String(codeChildren).endsWith("\n"));
        if (fenced) {
          return (
            <SyntaxHighlightedCode {...props} className={className}>
              {codeChildren}
            </SyntaxHighlightedCode>
          );
        }
        const color = normalizeHexColor(String(codeChildren));
        const inlineCode = (
          <code
            {...props}
            className={cn(
              className,
              "whitespace-pre-wrap break-all rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground",
              inverse && "bg-white/15 text-white",
            )}
          >
            {codeChildren}
          </code>
        );
        if (color) {
          return (
            <MarkdownColorPreview hex={color} inverse={inverse}>
              {inlineCode}
            </MarkdownColorPreview>
          );
        }
        return inlineCode;
      },
      h1: ({ children: headingChildren, id }) => (
        <h1
          id={id}
          className="mb-3 mt-6 text-xl font-semibold leading-tight first:mt-0"
        >
          {headingChildren}
        </h1>
      ),
      h2: ({ children: headingChildren, id }) => (
        <h2
          id={id}
          className="mb-2 mt-5 text-lg font-semibold leading-tight first:mt-0"
        >
          {headingChildren}
        </h2>
      ),
      h3: ({ children: headingChildren, id }) => (
        <h3 id={id} className="mb-2 mt-4 font-semibold first:mt-0">
          {headingChildren}
        </h3>
      ),
      hr: () => <hr className="my-5" />,
      li: ({ children: itemChildren }) => (
        <li className="my-1 pl-1">{itemChildren}</li>
      ),
      ol: ({ children: listChildren }) => (
        <ol className="my-3 list-decimal space-y-1 pl-6">{listChildren}</ol>
      ),
      p: ({ children: paragraphChildren }) => (
        <p className="my-3 first:mt-0 last:mb-0">{paragraphChildren}</p>
      ),
      pre: ({ children: preChildren }) => (
        <MarkdownCodeBlock inverse={inverse}>{preChildren}</MarkdownCodeBlock>
      ),
      table: ({ children: tableChildren }) => (
        <div className="my-4 max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            {tableChildren}
          </table>
        </div>
      ),
      td: ({ children: cellChildren }) => (
        <td className="border px-3 py-2 align-top">{cellChildren}</td>
      ),
      th: ({ children: cellChildren }) => (
        <th className="border bg-muted/60 px-3 py-2 font-medium">
          {cellChildren}
        </th>
      ),
      ul: ({ children: listChildren }) => (
        <ul className="my-3 list-disc space-y-1 pl-6">{listChildren}</ul>
      ),
    }),
    [inverse],
  );

  return (
    <div
      data-selectable-text="true"
      className={cn(
        "min-w-0 max-w-full break-words text-sm leading-6",
        inverse && "text-primary-foreground",
      )}
    >
      <MarkdownRenderer
        remarkPlugins={
          headingAnchors
            ? [...MARKDOWN_REMARK_PLUGINS, remarkMarkdownAnchors]
            : MARKDOWN_REMARK_PLUGINS
        }
        urlTransform={onOpenFile ? markdownFileLinkUrlTransform : undefined}
        components={components}
      >
        {children}
      </MarkdownRenderer>
    </div>
  );
});
