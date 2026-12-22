import { RenderedMarkdown } from "@plannotator/ui/components/rendered-markdown";
import type { Block } from "@plannotator/ui/types";
import React, { lazy, Suspense } from "react";

import { CopyButton } from "./copy-button";

const MermaidBlock = lazy(async () => {
  const { MermaidBlock: Component } =
    await import("@plannotator/ui/components/mermaid-block");
  return { default: Component };
});

const renderCodeBlock = (block: Block) => {
  if (block.language === "mermaid") {
    return (
      <Suspense
        fallback={<pre className="overflow-x-auto">{block.content}</pre>}
      >
        <MermaidBlock block={block} readOnly />
      </Suspense>
    );
  }
  if (block.language === "draft") {
    return (
      <div className="border-border my-2 min-w-0 rounded border p-2">
        <div className="text-muted-foreground mb-2 flex items-center justify-between gap-2 text-xs">
          <span>Draft</span>
          <CopyButton
            text={block.content}
            variant="inline"
            label="Copy draft"
          />
        </div>
        <pre className="m-0 font-sans text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">
          {block.content}
        </pre>
      </div>
    );
  }
  return null;
};

export const DiscussionMarkdown = ({ text }: { text: string }) => (
  <RenderedMarkdown
    markdown={text}
    renderCodeBlock={renderCodeBlock}
    className="review-comment-body ai-markdown md-compact min-w-0"
  />
);

/** Draft fences copy their contents; the response button copies the original Markdown. */
export const DiscussionResponse = ({ text }: { text: string }) => (
  <>
    <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
      <span>Agent</span>
      <CopyButton text={text} variant="inline" label="Copy response" />
    </div>
    <DiscussionMarkdown text={text} />
  </>
);
