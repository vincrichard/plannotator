import { hasValue } from "@plannotator/core/project";
import React from "react";

import { renderInlineMarkdown } from "./render-inline-markdown";

const HEADING = /^#{1,6} (?<title>.*)$/u;

/**
 * Renders a block of markdown-ish prose (paragraphs, `#` to `######` headings, `- `/`* `
 * bullet lists, and `> [!NOTE|IMPORTANT|WARNING]` callouts) into React nodes,
 * with inline markdown (bold/italic/code/links) handled per-line via
 * {@link renderInlineMarkdown}.
 *
 * Originally written for Code Tour stop details; shared with Guided Review
 * section overviews since both are short agent-authored prose blocks that
 * don't warrant pulling in a full markdown renderer.
 */
export const renderMarkdownProse = (
  text: string,
  opts?: {
    /** 'muted' renders paragraph/bullet text in muted-foreground — used by
     *  Guided Review's narrow overview column; Tour keeps the default. */
    tone?: "foreground" | "muted";
  }
): React.ReactNode[] => {
  if (!text) {
    return [];
  }
  const bodyText =
    opts?.tone === "muted" ? "text-muted-foreground" : "text-foreground";
  const nodes: React.ReactNode[] = [];
  const lines = text.split("\n");
  let i = 0;
  let key = 0;
  const nextKey = () => {
    const current = key;
    key += 1;
    return current;
  };

  const appendCode = () => {
    const codeLines: string[] = [];
    let j = i + 1;
    while (j < lines.length) {
      const nextLine = lines[j];
      if (nextLine === undefined || nextLine.trimStart().startsWith("```")) {
        break;
      }
      codeLines.push(nextLine);
      j += 1;
    }
    nodes.push(
      <pre
        key={nextKey()}
        className="bg-muted/50 my-2 overflow-x-auto rounded-md p-2 font-mono text-[11px] whitespace-pre-wrap"
      >
        <code>{codeLines.join("\n")}</code>
      </pre>
    );
    // skip the closing fence (or run off the end for an unclosed one)
    i = j + 1;
  };
  const appendCallout = (line: string) => {
    const calloutOpener =
      /^>\s*\[!(?<kind>IMPORTANT|NOTE|WARNING)\]\s*(?<body>.*)$/iu.exec(line);
    if (hasValue(calloutOpener?.[1])) {
      // Type comes from the [!TAG] capture, NOT a whole-line scan — with
      // same-line message text, `> [!NOTE] this is important` would otherwise
      // scan-match "important" and mistype the callout.
      const rawType = calloutOpener[1].toLowerCase();
      const type: "important" | "note" | "warning" =
        rawType === "important" || rawType === "warning" ? rawType : "note";
      const calloutLines: string[] = [];
      // The opener's own remainder (single-line form: `> [!NOTE] message`) is
      // the mainline path — our guide prompt tells the model to emit this
      // form — so it must be captured here, not just subsequent `>` lines.
      if (hasValue(calloutOpener[2])) {
        calloutLines.push(calloutOpener[2]);
      }
      let j = i + 1;
      while (j < lines.length) {
        const nextLine = lines[j];
        if (nextLine === undefined || !nextLine.startsWith(">")) {
          break;
        }
        calloutLines.push(nextLine.replace(/^>\s?/u, ""));
        j += 1;
      }
      const calloutStyles = {
        important: "bg-primary/[0.05] dark:bg-primary/[0.12] text-foreground",
        warning: "bg-warning/[0.05] dark:bg-warning/[0.12] text-foreground",
        note: "bg-muted/20 dark:bg-muted/40 text-foreground",
      };
      const calloutLabel = {
        important: "Important",
        warning: "Warning",
        note: "Note",
      };
      nodes.push(
        <div
          key={nextKey()}
          className={`my-2 rounded px-3 py-2 text-[12px] ${calloutStyles[type]}`}
        >
          <span className="mb-0.5 block text-[10px] font-semibold tracking-wider uppercase opacity-70">
            {calloutLabel[type]}
          </span>
          <span className="leading-relaxed">
            {renderInlineMarkdown(calloutLines.join(" "))}
          </span>
        </div>
      );
      i = j;
      return true;
    }
    return false;
  };
  const appendBullets = (line: string) => {
    const bullets: string[] = [line.slice(2)];
    let j = i + 1;
    while (j < lines.length) {
      const nextLine = lines[j];
      if (nextLine === undefined || !/^[-*] /u.test(nextLine)) {
        break;
      }
      bullets.push(nextLine.slice(2));
      j += 1;
    }
    nodes.push(
      <ul key={nextKey()} className="my-1.5 space-y-0.5 pl-4">
        {bullets.map((b, bi) => (
          <li
            key={bi}
            className={`text-[13px] ${bodyText} list-disc leading-relaxed`}
          >
            {renderInlineMarkdown(b)}
          </li>
        ))}
      </ul>
    );
    i = j;
  };
  while (i < lines.length) {
    const line = lines[i];

    if (line === undefined || !line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block: ``` ... ``` — must be handled at block level, before
    // paragraph collection joins lines with spaces and destroys the newlines.
    if (line.trimStart().startsWith("```")) {
      appendCode();
      continue;
    }

    // Callout block: > [!IMPORTANT] / > [!NOTE] / > [!WARNING]
    if (appendCallout(line)) {
      continue;
    }

    // Heading — inline markdown applies here too (the guide prompt
    // encourages backticked symbols/file names, including in headings).
    // Any level from # to ###### reads as the card's one sub-heading style:
    // agents write ## as often as ###, and the card has its own title.
    const heading = HEADING.exec(line);
    if (heading?.[1] !== undefined) {
      nodes.push(
        <h3
          key={nextKey()}
          className="text-foreground mt-3 mb-1 text-[12px] font-semibold"
        >
          {renderInlineMarkdown(heading[1])}
        </h3>
      );
      i += 1;
      continue;
    }

    // Bullet list
    if (/^[-*] /u.test(line)) {
      appendBullets(line);
      continue;
    }

    // Paragraph — collect until blank line or block element
    const paraLines: string[] = [line];
    let j = i + 1;
    while (j < lines.length) {
      const nextLine = lines[j];
      if (
        nextLine === undefined ||
        !nextLine.trim() ||
        HEADING.test(nextLine) ||
        /^[-*] /u.test(nextLine) ||
        /^>\s*\[!/u.test(nextLine) ||
        nextLine.trimStart().startsWith("```")
      ) {
        break;
      }
      paraLines.push(nextLine);
      j += 1;
    }
    nodes.push(
      <p key={nextKey()} className={`text-[13px] ${bodyText} leading-relaxed`}>
        {renderInlineMarkdown(paraLines.join(" "))}
      </p>
    );
    i = j;
  }

  return nodes;
};
