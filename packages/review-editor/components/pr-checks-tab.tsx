import type { PRContext, PRCheck } from "@plannotator/shared/pr-types";
import React, { useMemo } from "react";

interface PRChecksTabProps {
  context: PRContext;
  /** Drop the standalone outer padding/max-width when embedded inside another padded container. */
  bare?: boolean;
}

const DECISION_STYLES: Record<
  string,
  { bg: string; text: string; label: string }
> = {
  APPROVED: { bg: "bg-success/15", text: "text-success", label: "Approved" },
  CHANGES_REQUESTED: {
    bg: "bg-destructive/15",
    text: "text-destructive",
    label: "Changes Requested",
  },
  REVIEW_REQUIRED: {
    bg: "bg-yellow-500/15",
    text: "text-yellow-500",
    label: "Review Required",
  },
};

const MERGE_STATUS_STYLES: Record<
  string,
  { bg: string; text: string; label: string }
> = {
  CLEAN: { bg: "bg-success/15", text: "text-success", label: "Ready to merge" },
  BLOCKED: {
    bg: "bg-yellow-500/15",
    text: "text-yellow-500",
    label: "Blocked",
  },
  BEHIND: {
    bg: "bg-yellow-500/15",
    text: "text-yellow-500",
    label: "Behind base branch",
  },
  DIRTY: {
    bg: "bg-destructive/15",
    text: "text-destructive",
    label: "Has conflicts",
  },
  UNKNOWN: { bg: "bg-muted", text: "text-muted-foreground", label: "Unknown" },
};

const CheckIcon = ({ check }: { check: PRCheck }) => {
  if (check.status !== "COMPLETED") {
    // In progress or queued
    return (
      <svg
        className="h-3.5 w-3.5 animate-spin text-yellow-500"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
        />
      </svg>
    );
  }

  if (check.conclusion === "SUCCESS") {
    return (
      <svg
        className="text-success h-3.5 w-3.5"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
      </svg>
    );
  }

  if (check.conclusion === "FAILURE" || check.conclusion === "TIMED_OUT") {
    return (
      <svg
        className="text-destructive h-3.5 w-3.5"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M6 18L18 6M6 6l12 12"
        />
      </svg>
    );
  }

  if (check.conclusion === "SKIPPED" || check.conclusion === "NEUTRAL") {
    return (
      <svg
        className="text-muted-foreground h-3.5 w-3.5"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M20 12H4" />
      </svg>
    );
  }

  // Fallback
  return (
    <svg
      className="text-muted-foreground h-3.5 w-3.5"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <circle cx="12" cy="12" r="10" />
    </svg>
  );
};

export const PRChecksTab: React.FC<PRChecksTabProps> = ({
  context,
  bare = false,
}) => {
  // Group checks by workflow
  const groupedChecks = useMemo(() => {
    const groups = new Map<string, PRCheck[]>();
    for (const check of context.checks) {
      const workflow = check.workflowName || "Other";
      const existing = groups.get(workflow) ?? [];
      existing.push(check);
      groups.set(workflow, existing);
    }
    return groups;
  }, [context.checks]);

  const checkSummary = useMemo(() => {
    const total = context.checks.length;
    const passed = context.checks.filter(
      (c) => c.conclusion === "SUCCESS"
    ).length;
    const failed = context.checks.filter(
      (c) => c.conclusion === "FAILURE" || c.conclusion === "TIMED_OUT"
    ).length;
    const pending = context.checks.filter(
      (c) => c.status !== "COMPLETED"
    ).length;
    const skipped = context.checks.filter(
      (c) => c.conclusion === "SKIPPED" || c.conclusion === "NEUTRAL"
    ).length;
    return { total, passed, failed, pending, skipped };
  }, [context.checks]);

  const isMerged = context.state === "MERGED";
  const isClosed = context.state === "CLOSED";
  const decisionStyle = DECISION_STYLES[context.reviewDecision];
  const unknownMergeStyle = MERGE_STATUS_STYLES.UNKNOWN ?? {
    bg: "bg-muted",
    text: "text-muted-foreground",
    label: "Unknown",
  };
  const resolveMergeStyle = () => {
    if (isMerged) {
      return {
        bg: "bg-violet-500/15",
        text: "text-violet-400",
        label: "Merged",
      };
    }

    if (isClosed) {
      return {
        bg: "bg-destructive/15",
        text: "text-destructive",
        label: "Closed",
      };
    }

    return MERGE_STATUS_STYLES[context.mergeStateStatus] ?? unknownMergeStyle;
  };
  const mergeStyle = resolveMergeStyle();
  const mergeableConflict =
    !isMerged && !isClosed && context.mergeable === "CONFLICTING";

  return (
    <div className={bare ? "space-y-4" : "max-w-2xl space-y-4 px-8 py-4"}>
      {/* Merge readiness */}
      <div className="space-y-2">
        <h3 className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
          Merge Status
        </h3>

        <div className="space-y-1.5">
          {/* Review decision */}
          {decisionStyle && (
            <div
              className={`flex items-center gap-2 rounded px-2 py-1.5 ${decisionStyle.bg}`}
            >
              <span className={`text-xs font-medium ${decisionStyle.text}`}>
                {decisionStyle.label}
              </span>
            </div>
          )}

          {/* Merge state */}
          <div
            className={`flex items-center gap-2 rounded px-2 py-1.5 ${mergeStyle.bg}`}
          >
            <span className={`text-xs font-medium ${mergeStyle.text}`}>
              {mergeableConflict ? "Has merge conflicts" : mergeStyle.label}
            </span>
          </div>
        </div>
      </div>

      {/* Check runs */}
      {context.checks.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
              Checks
            </h3>
            <span className="text-muted-foreground font-mono text-[10px]">
              {checkSummary.passed}/{checkSummary.total} passed
              {checkSummary.failed > 0 && (
                <span className="text-destructive ml-1">
                  {checkSummary.failed} failed
                </span>
              )}
              {checkSummary.pending > 0 && (
                <span className="ml-1 text-yellow-500">
                  {checkSummary.pending} pending
                </span>
              )}
            </span>
          </div>

          <div className="space-y-4">
            {[...groupedChecks.entries()].map(([workflow, checks]) => (
              <div key={workflow}>
                <div className="text-muted-foreground mb-1.5 text-[10px] font-semibold tracking-wider uppercase">
                  {workflow}
                </div>
                <div className="space-y-1">
                  {checks.map((check, i) => (
                    <a
                      key={`${check.name}-${i}`}
                      href={check.detailsUrl || undefined}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:bg-muted/30 group flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 transition-colors"
                    >
                      <CheckIcon check={check} />
                      <span className="text-primary/70 group-hover:text-primary truncate text-xs group-hover:underline">
                        {check.name}
                      </span>
                      <svg
                        className="text-muted-foreground/30 ml-auto h-3 w-3 flex-shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                        />
                      </svg>
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {context.checks.length === 0 && !decisionStyle && (
        <div className="flex h-24 flex-col items-center justify-center text-center">
          <p className="text-muted-foreground text-xs">No checks configured.</p>
        </div>
      )}
    </div>
  );
};
