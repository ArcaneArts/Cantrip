// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { markdownCodeLanguage } from "./markdown-code";
import { handleMarkdownLinkClick, Markdown } from "./markdown";
import { markdownColorDetails } from "./markdown-color";

describe("Markdown", () => {
  it.each([
    "```rust\nfn main() {}\n```",
    "```\nplain text\n```",
    "```unknown-language\nraw code\n```",
    "    indented code",
    "```\n```",
  ])("adds a copy control to every block, including %s", (content) => {
    const markup = renderToStaticMarkup(<Markdown>{content}</Markdown>);
    expect(markup.match(/aria-label="Copy code"/g)).toHaveLength(1);
    expect(markup).toContain("data-markdown-code-block");
    expect(markup).toContain("<pre");
  });

  it("keeps inline code inline and gives separate blocks independent controls", () => {
    const markup = renderToStaticMarkup(
      <Markdown>
        {"`inline`\n\n```js\nfirst()\n```\n\n```\nsecond\n```"}
      </Markdown>,
    );
    expect(markup.match(/aria-label="Copy code"/g)).toHaveLength(2);
    expect(
      renderToStaticMarkup(<Markdown>{"`inline` only"}</Markdown>),
    ).not.toContain("Copy code");
  });

  it("includes copy controls in inverse message bubbles", () => {
    const markup = renderToStaticMarkup(
      <Markdown inverse>{"```\ncopy me\n```"}</Markdown>,
    );
    expect(markup).toContain('aria-label="Copy code"');
    expect(markup).toContain("markdown-code-inverse");
  });

  it("marks rendered prose as selectable application content", () => {
    const markup = renderToStaticMarkup(
      <Markdown>{"Copy **this** text."}</Markdown>,
    );

    expect(markup).toContain('data-selectable-text="true"');
  });

  it("preserves a text selection when the link handler changes", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const selection = window.getSelection()!;
    const content = "Select this text. [Link](https://example.com)";
    const firstHandler = vi.fn();
    const nextHandler = vi.fn();

    try {
      flushSync(() =>
        root.render(<Markdown onOpenLink={firstHandler}>{content}</Markdown>),
      );
      const anchor = host.querySelector("p")!.firstChild!;
      selection.setBaseAndExtent(anchor, 7, anchor, 16);

      flushSync(() =>
        root.render(<Markdown onOpenLink={nextHandler}>{content}</Markdown>),
      );

      expect(selection.anchorNode).toBe(anchor);
      expect(selection.anchorOffset).toBe(7);
      expect(selection.toString()).toBe("this text");
      host.querySelector("a")!.click();
      expect(nextHandler).toHaveBeenCalledWith("https://example.com");
      expect(firstHandler).not.toHaveBeenCalled();
    } finally {
      selection.removeAllRanges();
      root.unmount();
      host.remove();
    }
  });

  it("adds unique heading anchors only when requested by a file preview", () => {
    const content =
      "## **Unicode Ü** heading\n\n## Unicode Ü heading\n\n## Unicode Ü heading-1";
    const markup = renderToStaticMarkup(
      <Markdown headingAnchors>{content}</Markdown>,
    );
    expect(markup).toContain('id="unicode-ü-heading"');
    expect(markup).toContain('id="unicode-ü-heading-1"');
    expect(markup).toContain('id="unicode-ü-heading-1-1"');
    expect(renderToStaticMarkup(<Markdown>{content}</Markdown>)).not.toContain(
      'id="unicode',
    );
  });
  it("adds color previews to plain and inline-code hexadecimal colors", () => {
    const markup = renderToStaticMarkup(
      <Markdown onOpenFile={vi.fn()}>
        {"Use #339dff here and `#006EFE` there."}
      </Markdown>,
    );

    expect(markup).toContain('data-markdown-color-preview="#339DFF"');
    expect(markup).toContain('data-markdown-color-preview="#006EFE"');
    expect(markup).toContain("<code");
  });

  it("does not colorize fenced code or non-six-digit values", () => {
    const markup = renderToStaticMarkup(
      <Markdown>{"#12345 #1234567\n\n```css\ncolor: #339DFF;\n```"}</Markdown>,
    );

    expect(markup).not.toContain("data-markdown-color-preview");
    expect(markup).toContain("#339DFF");
  });

  it("derives copyable RGB and HSV values", () => {
    expect(markdownColorDetails("#339DFF")).toEqual({
      hex: "#339DFF",
      hsv: { h: 209, s: 80, v: 100 },
      hsvText: "hsv(209°, 80%, 100%)",
      rgb: { b: 255, g: 157, r: 51 },
      rgbText: "rgb(51, 157, 255)",
    });
  });

  it("syntax highlights fenced code using its declared language", () => {
    const markup = renderToStaticMarkup(
      <Markdown>
        {"```java\npublic class Example {\n  return;\n}\n```"}
      </Markdown>,
    );

    expect(markup).toContain("language-java");
    expect(markup).toContain("token keyword");
    expect(markup).toContain("token class-name");
  });

  it("syntax highlights fenced diffs", () => {
    const markup = renderToStaticMarkup(
      <Markdown>{"```diff\n-before\n+after\n unchanged\n```"}</Markdown>,
    );

    expect(markup).toContain("language-diff");
    expect(markup).toContain("deleted-sign");
    expect(markup).toContain("inserted-sign");
  });

  it("keeps unsupported fenced languages as readable plain code", () => {
    const markup = renderToStaticMarkup(
      <Markdown>{"```not-a-language\ncall something\n```"}</Markdown>,
    );

    expect(markup).toContain("language-not-a-language");
    expect(markup).not.toContain("token keyword");
    expect(markup).toContain("call something");
  });

  it("normalizes common fenced language aliases", () => {
    expect(markdownCodeLanguage("language-js")).toBe("javascript");
    expect(markdownCodeLanguage("language-shell")).toBe("bash");
    expect(markdownCodeLanguage("language-c++")).toBe("cpp");
  });

  it("renders a release-note link for delegated external opening", () => {
    const openLink = vi.fn();
    const markup = renderToStaticMarkup(
      <Markdown onOpenLink={openLink}>
        {"[Full changelog](https://example.com/changelog)"}
      </Markdown>,
    );

    expect(markup).toContain('href="https://example.com/changelog"');
    expect(markup).toContain('target="_blank"');
    expect(openLink).not.toHaveBeenCalled();
  });

  it("prevents webview navigation when delegating a Markdown link", () => {
    const preventDefault = vi.fn();
    const openLink = vi.fn();

    expect(
      handleMarkdownLinkClick(
        { preventDefault },
        "https://example.com/changelog",
        openLink,
      ),
    ).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(openLink).toHaveBeenCalledWith("https://example.com/changelog");
  });

  it("preserves and delegates agent file links without a browser target", () => {
    const openFile = vi.fn();
    const markup = renderToStaticMarkup(
      <Markdown onOpenFile={openFile}>
        {"[Fabric JAR](E:\\workspace\\Fabric\\fabric.jar)"}
      </Markdown>,
    );

    expect(markup).toContain('href="#cantrip-file=');
    expect(markup).not.toContain('target="_blank"');
    expect(openFile).not.toHaveBeenCalled();
  });

  it("always prevents native navigation for an internal file link", () => {
    const preventDefault = vi.fn();
    const openFile = vi.fn();

    expect(
      handleMarkdownLinkClick(
        { preventDefault },
        `#cantrip-file=${encodeURIComponent("E:\\workspace\\app.jar")}`,
        undefined,
        openFile,
      ),
    ).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(openFile).toHaveBeenCalledWith("E:\\workspace\\app.jar");
  });
});
