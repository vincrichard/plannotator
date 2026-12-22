import { Popover } from "@base-ui/react/popover";
import type {
  PRContext,
  PRComment,
  PRReview,
  PRReviewThread,
} from "@plannotator/shared/pr-types";
import { CommentPopover } from "@plannotator/ui/components/comment-popover";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { getItem, setItem } from "@plannotator/ui/utils/storage";
import React, {
  useMemo,
  useState,
  useEffect,
  useRef,
  useCallback,
} from "react";

import { useReviewState } from "../dock/review-state-context";
import { useOnChange } from "../hooks/use-on-change";
import { focusCommentHunk } from "../utils/comment-hunk-focus";
import { requireInstance, hasNumber, hasText, textOr } from "../utils/values";
import { Avatar } from "./avatar";
import { CopyButton } from "./copy-button";
import { DiffHunkPreview } from "./diff-hunk-preview";
import { MarkdownBody } from "./markdown-body";
import { SelectableCard } from "./selectable-card";

type AnnotateFn = (
  commentId: string,
  author: string,
  body: string,
  anchorEl: HTMLElement
) => void;

const HIDE_BOTS_KEY = "plannotator-pr-hide-bots";

/** Small muted "bot" tag shown next to automation-account authors. */
const BotTag = () => (
  <span className="bg-muted text-muted-foreground/70 shrink-0 rounded px-1 py-px text-[9px] font-semibold tracking-wide uppercase">
    bot
  </span>
);

/** Labeled on/off switch row for the Filters popover (checked = shown). */
const FilterSwitch = ({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={onChange}
    className="group flex w-full items-center justify-between gap-2 px-1 py-1"
  >
    <span className="text-foreground/90 group-hover:text-foreground min-w-0 truncate text-xs transition-colors">
      {label}
    </span>
    <span
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${checked ? "bg-primary" : "bg-muted-foreground/25"}`}
    >
      <span
        className={`inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform ${checked ? "translate-x-3.5" : "translate-x-0.5"}`}
      />
    </span>
  </button>
);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PRCommentsTabProps {
  context: PRContext;
  platformUser?: string | null;
}

type TimelineEntry =
  | { kind: "comment"; data: PRComment }
  | { kind: "review"; data: PRReview }
  | { kind: "thread"; data: PRReviewThread };

const REVIEW_STATE_STYLES: Record<
  string,
  { bg: string; text: string; label: string }
> = {
  APPROVED: { bg: "bg-success/15", text: "text-success", label: "Approved" },
  CHANGES_REQUESTED: {
    bg: "bg-destructive/15",
    text: "text-destructive",
    label: "Changes Requested",
  },
  COMMENTED: {
    bg: "bg-muted",
    text: "text-muted-foreground",
    label: "Commented",
  },
  DISMISSED: {
    bg: "bg-muted",
    text: "text-muted-foreground/60",
    label: "Dismissed",
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const formatRelativeTime = (iso: string): string => {
  if (!iso) {
    return "";
  }
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) {
    return "";
  }
  const diff = Date.now() - then;
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  if (hours < 24) {
    return `${hours}h ago`;
  }
  if (days < 30) {
    return `${days}d ago`;
  }
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
};

const getEntryTime = (entry: TimelineEntry): string => {
  if (entry.kind === "comment") {
    return entry.data.createdAt;
  }
  if (entry.kind === "review") {
    return entry.data.submittedAt;
  }
  return entry.data.comments[0]?.createdAt ?? "";
};

const getEntryAuthor = (entry: TimelineEntry): string => {
  if (entry.kind === "thread") {
    return entry.data.comments[0]?.author ?? "";
  }
  return entry.data.author;
};

const getEntryBody = (entry: TimelineEntry): string => {
  if (entry.kind === "thread") {
    return entry.data.comments.map((c) => c.body).join(" ");
  }
  return entry.data.body;
};

/** True when the entry's author is a bot (threads key off the first comment). */
const entryIsBot = (entry: TimelineEntry): boolean => {
  if (entry.kind === "thread") {
    return entry.data.comments[0]?.isBot === true;
  }
  return entry.data.isBot === true;
};

/** Author avatar URL for the entry (threads key off the first comment). */
const getEntryAvatar = (entry: TimelineEntry): string | undefined => {
  if (entry.kind === "thread") {
    return entry.data.comments[0]?.avatarUrl;
  }
  return entry.data.avatarUrl;
};

const matchesSearch = (entry: TimelineEntry, query: string): boolean => {
  const q = query.toLowerCase();
  const author = getEntryAuthor(entry).toLowerCase();
  const body = getEntryBody(entry).toLowerCase();
  if (entry.kind === "thread") {
    return (
      author.includes(q) ||
      body.includes(q) ||
      entry.data.path.toLowerCase().includes(q)
    );
  }
  return author.includes(q) || body.includes(q);
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const PRCommentsTab: React.FC<PRCommentsTabProps> = React.memo(
  ({ context, platformUser }) => {
    // --- State ---
    const [searchQuery, setSearchQuery] = useState("");
    const [sortNewestFirst, setSortNewestFirst] = useState(false);
    const [hideResolved, setHideResolved] = useState(false);
    const [hideOutdated, setHideOutdated] = useState(false);
    const [hideBots, setHideBots] = useState(
      () => getItem(HIDE_BOTS_KEY) !== "false"
      // default on
    );
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
    const [excludedAuthors, setExcludedAuthors] = useState<Set<string>>(
      new Set()
    );

    // Comment annotation: the "Annotate" button on a card opens one comment box.
    const { onAddCommentAnnotation, onAskAIForComment, commentScrollTarget } =
      useReviewState();
    const [annotating, setAnnotating] = useState<{
      commentId: string;
      author: string;
      body: string;
      anchorEl: HTMLElement;
    } | null>(null);
    const handleAnnotate = useCallback<AnnotateFn>(
      (commentId, author, body, anchorEl) => {
        setAnnotating({ commentId, author, body, anchorEl });
      },
      []
    );

    const containerRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);

    // --- Data pipeline ---
    const baseTimeline = useMemo<TimelineEntry[]>(() => {
      const entries: TimelineEntry[] = [
        ...context.comments.map((c): TimelineEntry => ({
          kind: "comment",
          data: c,
        })),
        ...context.reviews
          .filter((r) => r.state !== "COMMENTED" || r.body.length > 0)
          .map((r): TimelineEntry => ({ kind: "review", data: r })),
        ...(context.reviewThreads ?? [])
          .filter((t) => t.comments.length > 0)
          .map((t): TimelineEntry => ({ kind: "thread", data: t })),
      ];
      entries.sort(
        (a, b) =>
          new Date(getEntryTime(a)).getTime() -
          new Date(getEntryTime(b)).getTime()
      );
      return entries;
    }, [context.comments, context.reviews, context.reviewThreads]);

    const hasBots = useMemo(
      () => baseTimeline.some(entryIsBot),
      [baseTimeline]
    );

    // Per-author filtering covers humans only; bots are toggled wholesale via the
    // "Bot comments" switch, so they don't clutter the author list.
    const humanAuthors = useMemo(
      () =>
        [
          ...new Set(
            baseTimeline
              .filter((e) => !entryIsBot(e))
              .map((e) => getEntryAuthor(e))
              .filter(Boolean)
          ),
        ].toSorted(),
      [baseTimeline]
    );

    const filteredTimeline = useMemo(() => {
      let result = baseTimeline;
      if (hideBots) {
        result = result.filter((e) => !entryIsBot(e));
      }
      if (hideResolved) {
        result = result.filter(
          (e) => e.kind !== "thread" || !e.data.isResolved
        );
      }
      if (hideOutdated) {
        result = result.filter(
          (e) => e.kind !== "thread" || !e.data.isOutdated
        );
      }
      if (excludedAuthors.size > 0) {
        result = result.filter((e) => !excludedAuthors.has(getEntryAuthor(e)));
      }
      if (searchQuery.trim()) {
        result = result.filter((e) => matchesSearch(e, searchQuery.trim()));
      }
      return result;
    }, [
      baseTimeline,
      searchQuery,
      excludedAuthors,
      hideResolved,
      hideOutdated,
      hideBots,
    ]);

    const displayTimeline = useMemo(
      () =>
        sortNewestFirst ? [...filteredTimeline].toReversed() : filteredTimeline,
      [filteredTimeline, sortNewestFirst]
    );

    // --- Scroll to selected ---
    useEffect(() => {
      if (!hasText(selectedId) || !containerRef.current) {
        return;
      }
      const el = containerRef.current.querySelector(
        `[data-comment-id="${CSS.escape(selectedId)}"]`
      );
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, [selectedId]);

    // --- Reveal a comment from the sidebar (clicking a "PR comment" annotation) ---
    // Select + un-collapse + scroll. The token bumps per click, so re-selecting the
    // same comment re-scrolls even though selectedId doesn't change.
    useOnChange(commentScrollTarget, () => {
      if (!commentScrollTarget) {
        return;
      }
      const { commentId } = commentScrollTarget;
      setSelectedId(commentId);
      setCollapsedIds((prev) => {
        if (!prev.has(commentId)) {
          return prev;
        }
        const next = new Set(prev);
        next.delete(commentId);
        return next;
      });
      requestAnimationFrame(() => {
        const el = containerRef.current?.querySelector(
          `[data-comment-id="${CSS.escape(commentId)}"]`
        );
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });

    // --- Keyboard ---
    useEffect(() => {
      const handler = (e: KeyboardEvent) => {
        // Cmd+Shift+F → focus search
        if (
          (e.metaKey || e.ctrlKey) &&
          e.shiftKey &&
          e.key.toLowerCase() === "f"
        ) {
          e.preventDefault();
          searchInputRef.current?.focus();
        }
      };

      window.addEventListener("keydown", handler);
      return () => {
        window.removeEventListener("keydown", handler);
      };
    }, []);

    // --- Collapse helpers ---
    const toggleCollapsed = useCallback((id: string) => {
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
    }, []);

    const collapseAll = useCallback(() => {
      setCollapsedIds(new Set(displayTimeline.map((e) => e.data.id)));
    }, [displayTimeline]);

    const expandAll = useCallback(() => {
      setCollapsedIds(new Set());
    }, []);

    // --- Search input keyboard ---
    const handleSearchKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        if (e.key === "Escape") {
          if (searchQuery) {
            setSearchQuery("");
          } else {
            requireInstance(e.target, HTMLInputElement).blur();
          }
          e.stopPropagation();
        }
      },
      [searchQuery]
    );

    const toggleHideBots = useCallback(() => {
      setHideBots((v) => {
        const next = !v;
        setItem(HIDE_BOTS_KEY, String(next));
        return next;
      });
    }, []);

    // --- Clear all filters ---
    // Resets the view transiently; does NOT persist hideBots (only the explicit
    // toggle changes the saved default), so a one-off "clear" can't permanently
    // disable bot-hiding for future PRs.
    const clearFilters = useCallback(() => {
      setSearchQuery("");
      setExcludedAuthors(new Set());
      setHideResolved(false);
      setHideOutdated(false);
      setHideBots(false);
    }, []);

    // --- Empty state (no comments at all) ---
    if (baseTimeline.length === 0) {
      return (
        <div className="flex h-full flex-col items-center justify-center px-8 text-center">
          <div className="bg-muted/50 mb-3 flex h-10 w-10 items-center justify-center rounded-full">
            <svg
              className="text-muted-foreground h-5 w-5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
              />
            </svg>
          </div>
          <p className="text-muted-foreground text-xs">
            No comments on this PR.
          </p>
        </div>
      );
    }

    // hideBots only counts as an active filter when the PR actually has bots —
    // otherwise the (default-on) bot filter is invisible (its toggle is hidden)
    // and effect-less, so it shouldn't show in the badge/count.

    const activeFilterCount =
      excludedAuthors.size +
      (hasBots && hideBots ? 1 : 0) +
      (hideResolved ? 1 : 0) +
      (hideOutdated ? 1 : 0);
    const allCollapsed =
      displayTimeline.length > 0 &&
      displayTimeline.every((e) => collapsedIds.has(e.data.id));

    const renderPopoverRoot = () => (
      <div ref={containerRef} className="flex h-full flex-col">
        {/* ── Toolbar ── search | filters | toggles on one row ── */}
        <div className="bg-background border-border/30 flex-shrink-0 border-b px-8 py-2">
          <div className="flex items-center gap-2">
            {/* Search */}
            <div className="relative min-w-0 flex-1">
              <svg
                className="text-muted-foreground/40 absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search comments..."
                className="bg-muted text-foreground placeholder:text-muted-foreground/40 focus:ring-primary/50 h-7 w-full rounded-md pr-20 pl-8 text-xs focus:ring-1 focus:outline-none"
              />
              <div className="absolute top-1/2 right-2.5 flex -translate-y-1/2 items-center gap-1.5">
                {searchQuery.trim() && (
                  <span className="text-muted-foreground text-[10px] tabular-nums">
                    {filteredTimeline.length} of {baseTimeline.length}
                  </span>
                )}
                {searchQuery && (
                  <button
                    aria-label="Clear search"
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                    }}
                    className="text-muted-foreground hover:text-foreground rounded p-0.5 transition-colors"
                  >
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
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            {/* Filters popover — show/hide categories + per-author toggles */}
            <Popover.Root>
              <Popover.Trigger
                aria-label="Filter comments"
                render={
                  <button
                    aria-label="Filter comments"
                    type="button"
                    className="bg-muted text-muted-foreground hover:text-foreground data-popup-open:bg-background data-popup-open:text-foreground inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors data-popup-open:shadow-sm"
                    title="Filter comments"
                  />
                }
              >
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
                    d="M3 5h18M6 12h12M10 19h4"
                  />
                </svg>
                Filters
                {activeFilterCount > 0 && (
                  <span className="bg-primary/20 text-primary ml-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[9px] font-semibold tabular-nums">
                    {activeFilterCount}
                  </span>
                )}
                <svg
                  className="h-2.5 w-2.5 opacity-60"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner
                  align="start"
                  sideOffset={6}
                  className="z-50"
                >
                  <Popover.Popup className="bg-popover text-popover-foreground border-border w-56 origin-[var(--transform-origin)] rounded-lg border shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0">
                    <div className="space-y-1 p-2">
                      <div className="text-muted-foreground/70 px-1 text-[10px] tracking-wide uppercase">
                        Show
                      </div>
                      {hasBots && (
                        <FilterSwitch
                          label="Bot comments"
                          checked={!hideBots}
                          onChange={toggleHideBots}
                        />
                      )}
                      <FilterSwitch
                        label="Resolved threads"
                        checked={!hideResolved}
                        onChange={() => {
                          setHideResolved((v) => !v);
                        }}
                      />
                      <FilterSwitch
                        label="Outdated threads"
                        checked={!hideOutdated}
                        onChange={() => {
                          setHideOutdated((v) => !v);
                        }}
                      />

                      {humanAuthors.length > 0 && (
                        <>
                          <div className="border-border/50 my-1 border-t" />
                          <div className="flex items-center justify-between px-1">
                            <span className="text-muted-foreground/70 text-[10px] tracking-wide uppercase">
                              Authors
                            </span>
                            <div className="flex items-center gap-1.5 text-[10px]">
                              <button
                                type="button"
                                onClick={() => {
                                  setExcludedAuthors(new Set());
                                }}
                                className="text-primary hover:underline"
                              >
                                All
                              </button>
                              <span className="text-muted-foreground/30">
                                ·
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setExcludedAuthors(new Set(humanAuthors));
                                }}
                                className="text-primary hover:underline"
                              >
                                None
                              </button>
                            </div>
                          </div>
                          <div className="max-h-44 overflow-y-auto pr-0.5">
                            {humanAuthors.map((author) => (
                              <FilterSwitch
                                key={author}
                                label={
                                  author === platformUser
                                    ? `${author} (you)`
                                    : author
                                }
                                checked={!excludedAuthors.has(author)}
                                onChange={() => {
                                  setExcludedAuthors((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(author)) {
                                      next.delete(author);
                                    } else {
                                      next.add(author);
                                    }
                                    return next;
                                  });
                                }}
                              />
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>

            {/* Sort + collapse */}
            <div className="flex flex-shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setSortNewestFirst((v) => !v);
                }}
                className="bg-muted text-muted-foreground hover:text-foreground inline-flex h-7 items-center rounded-md px-2 text-xs transition-colors"
              >
                {sortNewestFirst ? "Newest" : "Oldest"}
              </button>
              <button
                aria-label={allCollapsed ? "Expand all" : "Collapse all"}
                type="button"
                onClick={() => {
                  if (allCollapsed) {
                    expandAll();
                  } else {
                    collapseAll();
                  }
                }}
                className="bg-muted text-muted-foreground hover:text-foreground inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors"
                title={allCollapsed ? "Expand all" : "Collapse all"}
              >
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
                    d={
                      allCollapsed
                        ? "M4 6h16M4 12h16M4 18h16"
                        : "M4 14h16M4 10h16"
                    }
                  />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* ── Timeline ── */}
        <OverlayScrollArea className="scroll-fade min-h-0 flex-1">
          <div className="px-8 py-4">
            <div className="max-w-2xl space-y-3">
              {displayTimeline.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="text-muted-foreground mb-2 text-xs">
                    No comments match your filters.
                  </p>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="text-primary text-[10px] hover:underline"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                displayTimeline.map((entry) => {
                  const { id } = entry.data;
                  const isSelected = selectedId === id;
                  const isCollapsed = collapsedIds.has(id);

                  if (entry.kind === "thread") {
                    return (
                      <ThreadCard
                        key={id}
                        thread={entry.data}
                        isSelected={isSelected}
                        isCollapsed={isCollapsed}
                        onSelect={() => {
                          setSelectedId(isSelected ? null : id);
                        }}
                        onToggleCollapse={() => {
                          toggleCollapsed(id);
                        }}
                        onAnnotate={handleAnnotate}
                      />
                    );
                  }

                  const isReview = entry.kind === "review";
                  const review = isReview ? entry.data : null;
                  const style =
                    review && review.state !== "COMMENTED"
                      ? (REVIEW_STATE_STYLES[review.state] ?? null)
                      : null;

                  return (
                    <SelectableCard
                      actionLabel="Select comment"
                      key={id}
                      data-comment-id={id}
                      onClick={() => {
                        setSelectedId(isSelected ? null : id);
                      }}
                      className={`group/card bg-card cursor-pointer rounded-lg border px-3 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors ${
                        isSelected
                          ? "border-primary/30 bg-primary/5 ring-primary/10 ring-1"
                          : "border-border/40 hover:border-border/70"
                      }`}
                    >
                      <div
                        role="presentation"
                        className="flex items-center gap-2.5"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleCollapsed(id);
                        }}
                      >
                        <Avatar
                          src={getEntryAvatar(entry)}
                          name={entry.data.author}
                        />
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="text-foreground truncate text-[13px] font-semibold">
                            {entry.data.author || "unknown"}
                          </span>
                          {entry.data.isBot === true && <BotTag />}
                          {style && (
                            <span
                              className={`flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${style.bg} ${style.text}`}
                            >
                              {style.label}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-shrink-0 items-center gap-2">
                          <span className="text-muted-foreground text-[10px] tabular-nums">
                            {formatRelativeTime(getEntryTime(entry))}
                          </span>
                          <svg
                            className={`text-muted-foreground/40 h-3 w-3 transition-transform duration-150 ${isCollapsed ? "" : "rotate-180"}`}
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={2}
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M19 9l-7 7-7-7"
                            />
                          </svg>
                        </div>
                      </div>

                      {!isCollapsed && entry.data.body && (
                        <div className="review-comment-markdown mt-2">
                          <MarkdownBody
                            markdown={entry.data.body}
                            textClassName="text-[13px]"
                          />
                        </div>
                      )}

                      {!isCollapsed && (
                        <PRCommentLinkActions
                          {...(entry.data.url === undefined
                            ? {}
                            : { url: entry.data.url })}
                          body={entry.data.body}
                          commentId={id}
                          author={entry.data.author || "unknown"}
                          onAnnotate={handleAnnotate}
                        />
                      )}
                    </SelectableCard>
                  );
                })
              )}
            </div>
          </div>
        </OverlayScrollArea>

        {annotating && (
          <CommentPopover
            anchorEl={annotating.anchorEl}
            contextText={
              annotating.body
                ? annotating.body.slice(0, 80)
                : `comment by ${annotating.author}`
            }
            isGlobal={false}
            allowImages={false}
            onSubmit={(text) => {
              onAddCommentAnnotation(
                annotating.commentId,
                annotating.author,
                annotating.body,
                text
              );
              setAnnotating(null);
            }}
            onClose={() => {
              setAnnotating(null);
            }}
            onAskAI={onAskAIForComment}
            askAIContext={{
              kind: "selection",
              label: "PR comment",
              text: annotating.body,
            }}
          />
        )}
      </div>
    );
    return renderPopoverRoot();
  }
);
PRCommentsTab.displayName = "PRCommentsTab";

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

const ThreadCard = ({
  thread,
  isSelected,
  isCollapsed,
  onSelect,
  onToggleCollapse,
  onAnnotate,
}: {
  thread: PRReviewThread;
  isSelected: boolean;
  isCollapsed: boolean;
  onSelect: () => void;
  onToggleCollapse: () => void;
  onAnnotate: AnnotateFn;
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [first] = thread.comments;
  if (!first) {
    return null;
  }
  const replies = thread.comments.slice(1);
  const isDimmed = thread.isResolved || thread.isOutdated;
  const resolveLineLabel = () => {
    if (
      hasNumber(thread.startLine) &&
      hasNumber(thread.line) &&
      thread.startLine !== thread.line
    ) {
      return `L${thread.startLine}–${thread.line}`;
    }

    if (hasNumber(thread.line)) {
      return `L${thread.line}`;
    }

    return "";
  };
  const lineLabel = resolveLineLabel();

  const renderDiffHunkPreview = () =>
    !isCollapsed && (
      <>
        {/* Diff hunk */}
        {hasText(first.diffHunk) && (
          <div className="mt-2">
            <DiffHunkPreview
              hunk={first.diffHunk}
              collapsedHunk={focusCommentHunk(first.diffHunk, {
                side: thread.diffSide,
                line: thread.line,
                startLine: thread.startLine,
              })}
              maxHeight={96}
            />
          </div>
        )}

        {/* First comment body — truncated with fade for resolved/outdated */}
        {first.body && (
          <div
            className={`relative mt-2 ${isDimmed && !isExpanded ? "max-h-16 overflow-hidden" : ""}`}
          >
            <div
              className={`review-comment-markdown leading-relaxed ${isDimmed && !isExpanded ? "text-muted-foreground" : "text-foreground/85"}`}
            >
              <MarkdownBody markdown={first.body} textClassName="text-[13px]" />
            </div>
            {isDimmed && !isExpanded && (
              <div className="from-card pointer-events-none absolute right-0 bottom-0 left-0 h-10 bg-gradient-to-t to-transparent" />
            )}
          </div>
        )}

        {/* Expand button for dimmed threads */}
        {isDimmed && !isExpanded && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsExpanded(true);
            }}
            className="text-primary/70 hover:text-primary mt-1 text-[10px] transition-colors"
          >
            Show full comment
            {replies.length > 0
              ? ` + ${replies.length} repl${replies.length === 1 ? "y" : "ies"}`
              : ""}
          </button>
        )}

        {/* Replies — only shown when expanded or not dimmed */}
        {(!isDimmed || isExpanded) && replies.length > 0 && (
          <div className="border-border/30 mt-2.5 ml-3 space-y-2.5 border-l pl-3">
            {replies.map((reply) => (
              <div key={reply.id}>
                <div className="mb-1 flex items-center gap-2">
                  <Avatar src={reply.avatarUrl} name={reply.author} size={16} />
                  <span className="text-foreground text-[11px] font-semibold">
                    {reply.author}
                  </span>
                  {reply.isBot === true && <BotTag />}
                  <span className="text-muted-foreground text-[10px]">
                    {formatRelativeTime(reply.createdAt)}
                  </span>
                </div>
                <div className="review-comment-markdown text-foreground/85 pl-6 leading-relaxed">
                  <MarkdownBody
                    markdown={reply.body}
                    textClassName="text-[13px]"
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Actions */}
        <PRCommentLinkActions
          url={first.url}
          body={first.body}
          commentId={thread.id}
          author={first.author || "unknown"}
          onAnnotate={onAnnotate}
        />
      </>
    );
  return (
    <SelectableCard
      actionLabel="Select comment"
      data-comment-id={thread.id}
      onClick={onSelect}
      className={`group/card cursor-pointer rounded-lg border px-3 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors ${
        isDimmed ? "bg-card/50" : "bg-card"
      } ${
        isSelected
          ? "border-primary/30 bg-primary/5 ring-primary/10 ring-1"
          : "border-border/40 hover:border-border/70"
      }`}
    >
      {/* Header */}
      <div
        role="presentation"
        className="flex items-center gap-2.5"
        onClick={(e) => {
          e.stopPropagation();
          onToggleCollapse();
        }}
      >
        <Avatar src={first.avatarUrl} name={first.author} />
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            className={`truncate text-[13px] font-semibold ${thread.isResolved ? "text-muted-foreground line-through" : "text-foreground"}`}
          >
            {first.author || "unknown"}
          </span>
          {first.isBot === true && <BotTag />}
          {thread.isOutdated && (
            <span className="bg-warning/15 text-warning flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium">
              Outdated
            </span>
          )}
          {thread.isResolved && (
            <span className="bg-success/15 text-success flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium">
              Resolved
            </span>
          )}
          {thread.path && (
            <span className="text-muted-foreground min-w-0 flex-shrink truncate font-mono text-[10px]">
              {thread.path.split("/").pop()}
              {lineLabel ? `:${lineLabel}` : ""}
            </span>
          )}
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          {replies.length > 0 && (
            <span className="text-muted-foreground text-[10px]">
              {replies.length} repl{replies.length === 1 ? "y" : "ies"}
            </span>
          )}
          <span className="text-muted-foreground text-[10px]">
            {formatRelativeTime(first.createdAt)}
          </span>
          <svg
            className={`text-muted-foreground/40 h-3 w-3 transition-transform duration-150 ${isCollapsed ? "" : "rotate-180"}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M19 9l-7 7-7-7"
            />
          </svg>
        </div>
      </div>

      {/* Body */}
      {renderDiffHunkPreview()}
    </SelectableCard>
  );
};

const PRCommentLinkActions = ({
  url,
  body,
  commentId,
  author,
  onAnnotate,
}: {
  url?: string;
  body: string;
  commentId?: string;
  author?: string;
  onAnnotate?: AnnotateFn;
}) => {
  if (!hasText(url) && !body && !onAnnotate) {
    return null;
  }

  return (
    <div className="border-border/20 mt-2 flex items-center justify-end gap-1 border-t pt-2 opacity-0 transition-opacity duration-100 group-hover/card:opacity-100">
      {onAnnotate && hasText(commentId) && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAnnotate(
              commentId,
              textOr(author, "unknown"),
              body,
              e.currentTarget
            );
          }}
          className="text-muted-foreground hover:text-foreground hover:bg-muted/30 mr-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors"
        >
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
              d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-4l-4 4v-4z"
            />
          </svg>
          Annotate
        </button>
      )}
      {hasText(url) && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.stopPropagation();
          }}
          className="text-muted-foreground hover:text-foreground hover:bg-muted/30 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors"
        >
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
          {(() => {
            if (url.includes("gitlab")) {
              return "View on GitLab";
            }

            if (url.includes("bitbucket.org")) {
              return "View on Bitbucket";
            }

            return "View on GitHub";
          })()}
        </a>
      )}
      <CopyButton text={body} variant="inline" label="Copy" />
    </div>
  );
};
