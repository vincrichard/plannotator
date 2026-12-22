import {
  MAX_QUOTE_DEPTH,
  isProseQuote,
  parseQuoteBody,
} from "@plannotator/ui/components/blocks/blockquote-block";
import { parseTableContent } from "@plannotator/ui/components/blocks/table-block";
import type { Block } from "@plannotator/ui/types";
import { parseMarkdownToBlocks } from "@plannotator/ui/utils/parser";
import { sanitizeInlineHtml } from "@plannotator/ui/utils/sanitize-html";
/**
 * Lightweight block-level markdown renderer for GitHub-sourced text
 * (PR descriptions, PR comments, commit messages). No annotation
 * infrastructure — the full document surface is Viewer/BlockRenderer.
 */
import React, { useMemo } from "react";

import { renderInlineMarkdown } from "../utils/render-inline-markdown";
import { textOr } from "../utils/values";
import { ReviewVideo } from "./review-video";

/** Check if content contains HTML tags that should be rendered natively. */
const HTML_TAG_RE = /<[a-z][a-z0-9]*[\s/>]/iu;
const containsHtml = (text: string) => HTML_TAG_RE.test(text);

/** Renders sanitized HTML and hides broken images via ref (no inline event handlers). */
const SafeHtml = ({
  html,
  as: Tag = "div",
}: {
  html: string;
  as?: "div" | "span";
}) => {
  const ref = React.useCallback(
    (element: HTMLElement | null) => {
      if (!element) {
        return;
      }
      element.innerHTML = html;
      for (const img of element.querySelectorAll("img")) {
        img.addEventListener(
          "error",
          () => {
            img.style.display = "none";
          },
          { once: true }
        );
      }
    },
    [html]
  );
  return <Tag ref={ref} />;
};

/**
 * Render inline content — if it contains HTML tags, sanitize and render.
 * Otherwise use our markdown renderer.
 */
const renderContent = (content: string): React.ReactNode => {
  if (containsHtml(content)) {
    return <SafeHtml html={sanitizeInlineHtml(content)} as="span" />;
  }
  return renderInlineMarkdown(content);
};

/** Video file links (GitHub can't inline-play these either, but we can). */
const VIDEO_EXT_RE =
  /\.(?<extension>webm|mp4|mov|m4v|ogg)(?<query>\?[^\s)]*)?$/iu;

/** A paragraph that is exactly one markdown link (or bare URL) to a video file. */
const parseLoneVideoLink = (
  content: string
): { url: string; label: string } | null => {
  const t = content.trim();
  const md = /^\[(?<label>[^\]]*)\]\((?<href>[^)\s]+)\)$/u.exec(t);
  if (md && md[2] !== undefined && VIDEO_EXT_RE.test(md[2])) {
    return { url: md[2], label: textOr(md[1], md[2]) };
  }
  if (/^https?:\/\/\S+$/u.test(t) && VIDEO_EXT_RE.test(t)) {
    return { url: t, label: t };
  }
  return null;
};

/** Render a simplified block-level markdown view (no annotation infrastructure). */
export const MarkdownBody = ({
  markdown,
  textClassName = "text-xs",
}: {
  markdown: string;
  textClassName?: string;
}) => {
  const blocks = useMemo(() => parseMarkdownToBlocks(markdown), [markdown]);

  return (
    <div
      className={`space-y-2.5 ${textClassName} text-foreground/90 leading-relaxed`}
    >
      {renderBlocks(blocks)}
    </div>
  );
};

/** A quote holding more than paragraphs (a code fence, a list, a nested
 *  quote): its content is the quote's own markdown, rendered as blocks. Past
 *  MAX_QUOTE_DEPTH nested quotes the rest is text (a PR comment can nest
 *  `>` thousands deep, and each level recurses). */
const quoteBlocks = (content: string, depth: number): Block[] | null => {
  if (depth + 1 >= MAX_QUOTE_DEPTH) {
    return null;
  }
  const inner = parseQuoteBody(content);
  return isProseQuote(inner) ? null : inner;
};

const renderParagraph = (block: Block) => {
  if (!block.content) {
    return null;
  }
  // A paragraph that is just a link to a video file → inline player
  const video = parseLoneVideoLink(block.content);
  if (video) {
    return (
      <div key={block.id} className="my-1">
        <ReviewVideo
          aria-label={video.label}
          controls
          preload="metadata"
          src={video.url}
          className="border-border max-w-full rounded-md border bg-black"
        />
        <a
          href={video.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-foreground mt-1 block truncate text-[11px]"
        >
          {video.label}
        </a>
      </div>
    );
  }
  // If the entire paragraph is HTML, sanitize and render
  if (containsHtml(block.content)) {
    return <SafeHtml key={block.id} html={sanitizeInlineHtml(block.content)} />;
  }
  return <p key={block.id}>{renderInlineMarkdown(block.content)}</p>;
};
/** `depth`: the number of quotes around these blocks. */
const renderBlocks = (blocks: Block[], depth = 0): React.ReactNode[] =>
  blocks.map((block) => {
    switch (block.type) {
      case "heading": {
        const headingTags = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;
        const level = Math.min(Math.max(block.level ?? 1, 1), 6);
        const Tag = headingTags[level - 1] ?? "h1";
        const sizes: Record<number, string> = {
          1: "text-base font-bold",
          2: "text-sm font-semibold",
          3: "text-xs font-semibold",
        };
        return (
          <Tag
            key={block.id}
            className={`${sizes[block.level ?? 1] ?? "text-xs font-medium"} text-foreground`}
          >
            {renderContent(block.content)}
          </Tag>
        );
      }
      case "code": {
        return (
          <pre
            key={block.id}
            className="bg-muted/50 overflow-x-auto rounded-md p-2 font-mono text-[11px] whitespace-pre-wrap"
          >
            <code>{block.content}</code>
          </pre>
        );
      }
      case "list-item": {
        return (
          <div
            key={block.id}
            className="flex gap-1.5"
            style={{ paddingLeft: (block.level ?? 0) * 12 }}
          >
            <span className="text-muted-foreground shrink-0">
              {(() => {
                if (block.checked === undefined) {
                  return "•";
                }

                if (block.checked) {
                  return "☑";
                }

                return "☐";
              })()}
            </span>
            <span>{renderContent(block.content)}</span>
          </div>
        );
      }
      case "blockquote": {
        const inner = block.alertKind
          ? null
          : quoteBlocks(block.content, depth);
        return (
          <blockquote
            key={block.id}
            className="border-border text-muted-foreground border-l-2 pl-2 italic"
          >
            {inner ? (
              <div className="space-y-2.5">
                {renderBlocks(inner, depth + 1)}
              </div>
            ) : (
              renderContent(block.content)
            )}
          </blockquote>
        );
      }
      case "hr": {
        return <hr key={block.id} className="border-border/50" />;
      }
      case "table": {
        const { headers, rows } = parseTableContent(block.content);
        if (!headers.length) {
          return null;
        }
        return (
          <div key={block.id} className="overflow-x-auto">
            <table className="min-w-full border-collapse">
              <thead>
                <tr className="border-border border-b">
                  {headers.map((header, i) => (
                    <th
                      key={i}
                      className="text-foreground/90 bg-muted/30 px-2 py-1 text-left font-semibold"
                    >
                      {renderContent(header)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri} className="border-border/50 border-b">
                    {row.map((cell, ci) => (
                      <td key={ci} className="px-2 py-1 align-top">
                        {renderContent(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "directive":
      case "html":
      case "math":
      case "paragraph": {
        return renderParagraph(block);
      }
      default: {
        return null;
      }
    }
  });
