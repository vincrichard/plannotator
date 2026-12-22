import type { PRContext } from "@plannotator/shared/pr-types";
import { getMRLabel } from "@plannotator/shared/pr-types";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import React, { useEffect, useMemo, useState } from "react";

import { PRChecksTab } from "../../components/pr-checks-tab";
import { PRCommentsTab } from "../../components/pr-comments-tab";
import { PRSummaryTab } from "../../components/pr-summary-tab";
import { hasText } from "../../utils/values";
import { useReviewState } from "../review-state-context";
import { getPRDiscussionCount } from "./pr-discussion";

/**
 * Combined PR overview — one dock panel that shows the PR summary, checks, and
 * comments together instead of three separate tabs. The left column is the PR
 * summary (description) with the checks embedded at the bottom as a collapsed
 * disclosure; the right column is the full-height comments timeline.
 *
 * Reuses the existing PRSummaryTab / PRChecksTab / PRCommentsTab components and
 * the single shared live PR context state from ReviewStateContext.
 */

/** Region label header shared by the panel's regions, with an optional right-aligned action. */
const RegionHeader = ({
  children,
  action,
}: {
  children: React.ReactNode;
  action?: React.ReactNode;
}) => (
  <div className="border-border/30 text-muted-foreground flex flex-shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[10px] font-semibold tracking-wider uppercase">
    <span>{children}</span>
    {action}
  </div>
);

/**
 * Collapsed-by-default checks summary embedded at the bottom of the description.
 * The header carries a colored progress label (red failing / amber pending /
 * green passing) so status is visible without expanding; clicking reveals the
 * full checks + merge-status breakdown.
 */
const ChecksDisclosure = ({ context }: { context: PRContext }) => {
  const [open, setOpen] = useState(false);

  const s = useMemo(() => {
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
    return { total, passed, failed, pending };
  }, [context.checks]);

  const resolveTone = () => {
    if (s.failed > 0) {
      return { dot: "bg-destructive", text: "text-destructive" };
    }

    if (s.pending > 0) {
      return { dot: "bg-warning", text: "text-warning" };
    }

    if (s.total > 0) {
      return { dot: "bg-success", text: "text-success" };
    }

    return { dot: "bg-muted-foreground/40", text: "text-muted-foreground" };
  };
  const tone = resolveTone();

  const resolveLabel = () => {
    if (s.total === 0) {
      return "No checks";
    }

    if (s.failed > 0) {
      return `${s.failed} failing · ${s.passed}/${s.total} passed`;
    }

    if (s.pending > 0) {
      return `${s.pending} pending · ${s.passed}/${s.total} passed`;
    }

    return `${s.passed}/${s.total} passed`;
  };
  const label = resolveLabel();

  return (
    <div className="border-border/30 mt-4 border-t pt-3">
      <button
        data-pn-touch-target
        type="button"
        onClick={() => {
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left transition-opacity hover:opacity-80"
      >
        <svg
          className={`text-muted-foreground/50 h-3 w-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot}`} />
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
          Checks
        </span>
        <span className={`font-mono text-[10px] ${tone.text}`}>{label}</span>
      </button>
      {open && (
        <div className="mt-2">
          <PRChecksTab context={context} bare />
        </div>
      )}
    </div>
  );
};

export const ReviewPROverviewPanel: React.FC = () => {
  const {
    prMetadata,
    prContext,
    isPRContextLoading,
    prContextError,
    fetchPRContext,
    platformUser,
    isCompactTouchLayout,
  } = useReviewState();
  const [compactSection, setCompactSection] = useState<"summary" | "comments">(
    "summary"
  );

  useEffect(() => {
    if (!prContext && !hasText(prContextError) && !isPRContextLoading) {
      fetchPRContext();
    }
  }, [prContext, prContextError, isPRContextLoading, fetchPRContext]);

  if (!prMetadata) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
        No PR metadata
      </div>
    );
  }

  if (isPRContextLoading && !prContext) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
        Loading PR…
      </div>
    );
  }

  if (hasText(prContextError) && !prContext) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="text-destructive text-sm">{prContextError}</div>
        <button
          type="button"
          onClick={fetchPRContext}
          className="bg-muted hover:bg-muted/80 rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!prContext) {
    return null;
  }

  const discussionCount = getPRDiscussionCount(prContext);
  const summaryRegion = (
    <section className="border-border/30 bg-surface-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
      <RegionHeader
        action={
          <a
            href={prMetadata.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 font-medium tracking-normal normal-case transition-colors"
          >
            Open {getMRLabel(prMetadata)}
            <svg
              className="h-3 w-3"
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
        }
      >
        {isCompactTouchLayout ? "PR details" : "Summary"}
      </RegionHeader>
      <OverlayScrollArea className="scroll-fade min-h-0 flex-1">
        <PRSummaryTab
          context={prContext}
          metadata={prMetadata}
          compact={isCompactTouchLayout}
        />
        <div
          className={`${isCompactTouchLayout ? "px-4" : "px-8"} max-w-2xl pb-4`}
        >
          <ChecksDisclosure context={prContext} />
        </div>
      </OverlayScrollArea>
    </section>
  );

  const commentsRegion =
    discussionCount > 0 ? (
      <section className="border-border/30 bg-surface-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
        {!isCompactTouchLayout && <RegionHeader>Comments</RegionHeader>}
        <div className="min-h-0 flex-1">
          <PRCommentsTab context={prContext} platformUser={platformUser} />
        </div>
      </section>
    ) : null;

  return (
    <div
      className={`flex h-full flex-col gap-2 ${isCompactTouchLayout ? "p-2" : "p-3"} bg-background`}
    >
      {hasText(prContextError) && (
        <div className="border-warning/30 bg-warning/10 text-warning-foreground shrink-0 rounded-md border px-3 py-2 text-xs">
          PR context may be stale: {prContextError}
        </div>
      )}
      {isCompactTouchLayout ? (
        <>
          {commentsRegion && (
            <div
              className="bg-muted grid shrink-0 grid-cols-2 rounded-lg p-0.5"
              aria-label="PR overview section"
            >
              <button
                data-pn-touch-target
                type="button"
                onClick={() => {
                  setCompactSection("summary");
                }}
                aria-pressed={compactSection === "summary"}
                className={`rounded-md px-3 py-1.5 text-sm font-medium ${compactSection === "summary" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}
              >
                Summary
              </button>
              <button
                data-pn-touch-target
                type="button"
                onClick={() => {
                  setCompactSection("comments");
                }}
                aria-pressed={compactSection === "comments"}
                className={`rounded-md px-3 py-1.5 text-sm font-medium ${compactSection === "comments" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}
              >
                Comments · {discussionCount}
              </button>
            </div>
          )}
          <div className="flex min-h-0 flex-1">
            {compactSection === "comments" && commentsRegion
              ? commentsRegion
              : summaryRegion}
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
          {summaryRegion}
          {commentsRegion}
        </div>
      )}
    </div>
  );
};
