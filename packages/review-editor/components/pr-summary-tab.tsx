import type { PRContext, PRMetadata } from "@plannotator/shared/pr-types";
import React from "react";

import { AnnotatableDescription } from "./annotatable-description";
import { MarkdownBody } from "./markdown-body";

interface PRSummaryTabProps {
  context: PRContext;
  metadata: PRMetadata;
  compact?: boolean;
}
export const PRSummaryTab: React.FC<PRSummaryTabProps> = React.memo(
  ({ context, metadata, compact = false }) => {
    return (
      <div className={`${compact ? "px-4" : "px-8"} max-w-2xl space-y-4 py-4`}>
        {/* PR title + state */}
        <div className="space-y-2">
          <div className="flex items-start gap-2">
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                context.state === "MERGED"
                  ? "bg-violet-500/15 text-violet-400"
                  : context.state === "CLOSED"
                    ? "bg-destructive/15 text-destructive"
                    : context.isDraft
                      ? "bg-muted text-muted-foreground"
                      : "bg-success/15 text-success"
              }`}
            >
              {context.isDraft ? "Draft" : context.state}
            </span>
            <a
              href={metadata.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground hover:text-primary text-xs font-medium transition-colors"
            >
              {metadata.title}
            </a>
          </div>

          <div className="text-muted-foreground font-mono text-[10px] break-words">
            {metadata.author} wants to merge{" "}
            <code className="bg-muted rounded px-1 break-all">
              {metadata.headBranch}
            </code>{" "}
            into{" "}
            <code className="bg-muted rounded px-1 break-all">
              {metadata.baseBranch}
            </code>
          </div>
          {metadata.defaultBranch &&
            metadata.baseBranch !== metadata.defaultBranch && (
              <div className="border-accent/20 bg-accent/10 text-accent inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[10px]">
                <span className="font-medium tracking-wide uppercase">
                  Stacked
                </span>
                <span className="text-accent/80">
                  Diffs against{" "}
                  <code className="font-mono">{metadata.baseBranch}</code>,
                  default branch is{" "}
                  <code className="font-mono">{metadata.defaultBranch}</code>
                </span>
              </div>
            )}
        </div>

        {/* Labels */}
        {context.labels.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {context.labels.map((label) => (
              <span
                key={label.name}
                className="text-foreground rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  backgroundColor: `#${label.color}18`,
                  border: `1px solid #${label.color}50`,
                }}
              >
                {label.name}
              </span>
            ))}
          </div>
        )}

        {/* Linked issues */}
        {context.linkedIssues.length > 0 && (
          <div className="space-y-1">
            <h3 className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
              Linked Issues
            </h3>
            {context.linkedIssues.map((issue) => (
              <a
                key={issue.url}
                href={issue.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary flex items-center gap-1.5 text-xs hover:underline"
              >
                <svg
                  className="h-3.5 w-3.5 shrink-0"
                  viewBox="0 0 896 1024"
                  fill="currentColor"
                >
                  <path d="M448 64C200.562 64 0 264.562 0 512c0 247.438 200.562 448 448 448 247.438 0 448-200.562 448-448C896 264.562 695.438 64 448 64zM448 832c-176.781 0-320-143.25-320-320 0-176.781 143.219-320 320-320 176.75 0 320 143.219 320 320C768 688.75 624.75 832 448 832zM384 768h128V640H384V768zM384 576h128V256H384V576z" />
                </svg>
                #{issue.number}
                {issue.repo && (
                  <span className="text-muted-foreground text-[10px]">
                    ({issue.repo})
                  </span>
                )}
              </a>
            ))}
          </div>
        )}

        {/* PR body */}
        {context.body ? (
          <div className="space-y-1">
            <h3 className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
              Description
            </h3>
            <AnnotatableDescription
              markdown={context.body}
              className="md-compact"
            />
          </div>
        ) : (
          <p className="text-muted-foreground text-xs italic">
            No description provided.
          </p>
        )}
      </div>
    );
  }
);
