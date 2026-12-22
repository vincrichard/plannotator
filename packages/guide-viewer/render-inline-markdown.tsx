import { hasValue } from "@plannotator/core/project";
import React from "react";

/**
 * Renders simple inline markdown: `code`, **bold**, *italic*, _italic_, and
 * fenced code blocks (```...```). Enough for review comments.
 */
export const renderInlineMarkdown = (text: string): React.ReactNode[] => {
  const nodes: React.ReactNode[] = [];
  let key = 0;
  const nextKey = () => {
    const current = key;
    key += 1;
    return current;
  };

  // Split by fenced code blocks first
  const parts = text.split(/(?<block>```[\s\S]*?```)/gu);

  for (const part of parts) {
    if (part.startsWith("```") && part.endsWith("```")) {
      const inner = part.slice(3, -3);
      // Strip optional language identifier on first line
      const newlineIdx = inner.indexOf("\n");
      const code = newlineIdx === -1 ? inner : inner.slice(newlineIdx + 1);
      nodes.push(
        <pre key={nextKey()} className="inline-code-block">
          <code>{code.trim()}</code>
        </pre>
      );
    } else {
      // Process inline markdown
      nodes.push(...renderInline(part, key));
      key += 1;
    }
  }

  return nodes;
};

const renderInline = (text: string, startKey: number): React.ReactNode[] => {
  const nodes: React.ReactNode[] = [];
  let key = startKey;
  const nextKey = () => {
    const current = key;
    key += 1;
    return current;
  };

  // Match inline patterns: [text](url), `code`, **bold**, *italic*, _italic_, bare URLs
  const regex =
    /(?<token>\[(?<label>[^\]]+)\]\((?<url>https?:\/\/[^)]+)\)|`[^`]+`|\*\*[^*]+\*\*|(?<!\w)_(?<italic>[^_\s](?:[\s\S]*?[^_\s])?)_(?!\w)|\*[^*]+\*|https?:\/\/[^\s<)\]]+)/gu;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    // A `[text](url)` match preceded by `!` is a markdown image `![alt](url)`.
    const isImage =
      hasValue(match[1]) &&
      hasValue(match[2]) &&
      hasValue(match[3]) &&
      text[match.index - 1] === "!";

    // Text before match (drop the trailing '!' that marks an image).
    if (match.index > lastIndex) {
      let before = text.slice(lastIndex, match.index);
      if (isImage && before.endsWith("!")) {
        before = before.slice(0, -1);
      }
      if (before) {
        nodes.push(before);
      }
    }

    const [token] = match;
    if (hasValue(match[1]) && hasValue(match[2]) && hasValue(match[3])) {
      if (isImage) {
        // Markdown image: ![alt](url). Broken sources hide themselves.
        nodes.push(
          <img
            key={nextKey()}
            src={match[3]}
            alt={match[2]}
            loading="lazy"
            className="my-1 h-auto max-w-full rounded"
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
          />
        );
      } else {
        // Markdown link: [text](url)
        nodes.push(
          <a
            key={nextKey()}
            href={match[3]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            {match[2]}
          </a>
        );
      }
    } else if (token.startsWith("`")) {
      nodes.push(
        <code key={nextKey()} className="inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={nextKey()}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("_")) {
      const italicText = match.at(4);
      nodes.push(<em key={nextKey()}>{italicText}</em>);
    } else if (token.startsWith("*")) {
      nodes.push(<em key={nextKey()}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("http")) {
      // Bare URL
      nodes.push(
        <a
          key={nextKey()}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary break-all hover:underline"
        >
          {token}
        </a>
      );
    }

    lastIndex = match.index + token.length;
  }

  // Remaining text
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
};
