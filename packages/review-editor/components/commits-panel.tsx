import type { CommitListEntry } from "@plannotator/shared/types";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { formatRelativeTime } from "@plannotator/ui/utils/ai-chat-format";
import React from "react";

import { hasText } from "../utils/values";
import { Avatar } from "./avatar";
import { PanelViewToggle } from "./panel-view-toggle";
import type { ReviewPanelView } from "./panel-view-toggle";

/**
 * The Commits panel — a pure linear history rail (`git log --first-parent`,
 * newest first) rendered as compact overview cards. It never becomes a file
 * list: clicking a commit opens that commit's own diff (vs its first parent)
 * in the center dock as the all-files view.
 *
 * Two labeled groups replace a bare ref divider: "On this branch" (commits not
 * yet reachable from the base) and "In <base>" (shared history) — the split is
 * the same merge boundary the since-base review compares against.
 */

interface CommitsPanelProps {
  width?: number;
  commits: CommitListEntry[];
  /** Base ref the group boundary represents (e.g. `origin/main`). */
  base: string | null;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  /** Full sha of the commit whose diff is on screen, if any. */
  activeCommitSha: string | null;
  onSelectCommit: (sha: string) => void;
  onShowMore: () => void;
  onRetry: () => void;
  /** View switcher, same header slot as the other panels. */
  onSelectPanelView: (view: ReviewPanelView) => void;
  /** Whether the Git status segment is offered (since-base capable repos). */
  showSectionsOption: boolean;
  /** Badge on the `isHead` row: `HEAD` for git, `@` (the working copy) for jj. */
  headLabel?: string;
}

const CommitRow: React.FC<{
  commit: CommitListEntry;
  isActive: boolean;
  headLabel: string;
  onSelect: () => void;
}> = ({ commit, isActive, headLabel, onSelect }) => (
  <button
    type="button"
    onClick={onSelect}
    className={`w-full px-2 py-1.5 text-left transition-colors ${
      isActive ? "bg-primary/10" : "hover:bg-muted/50"
    }`}
    title={`${commit.sha}\n${commit.author} <${commit.authorEmail}>\n${commit.subject}`}
  >
    {/* Subject — always one line, ellipsized. */}
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="flex-1 truncate text-xs">{commit.subject}</span>
      {commit.isHead && (
        <span className="bg-primary/15 text-primary flex-shrink-0 rounded px-1 py-0.5 text-[9px] leading-none font-medium">
          {headLabel}
        </span>
      )}
      <span className="text-muted-foreground/70 flex-shrink-0 text-[10px] tabular-nums">
        {formatRelativeTime(commit.committedAt)}
      </span>
    </div>
    {/* Meta — avatar + author (always shown) + sha. */}
    <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
      <Avatar src={commit.avatarUrl} name={commit.author} size={14} />
      <span className="text-muted-foreground truncate text-[11px]">
        {commit.author}
      </span>
      <span className="flex-1" />
      <span className="text-muted-foreground/70 flex-shrink-0 font-mono text-[10px]">
        {commit.shortSha}
      </span>
    </div>
  </button>
);

/** The base boundary — commits below are already part of the base. Rendered
 * as a prominent labeled rule so the split reads at a glance. */
const BaseBoundary: React.FC<{ base: string }> = ({ base }) => (
  <div
    className="flex items-center gap-2 px-2 py-2"
    title={`Commits from here down are already part of ${base} — shared history, not branch work.`}
  >
    <span className="bg-foreground/30 h-px flex-1" />
    <span className="text-foreground/80 max-w-[160px] truncate text-[11px] font-semibold">
      In {base}
    </span>
    <span className="bg-foreground/30 h-px flex-1" />
  </div>
);

const GroupHeader: React.FC<{ label: string; title: string }> = ({
  label,
  title,
}) => (
  <div
    className="text-muted-foreground px-2 pt-1 pb-1 text-[11px] font-medium"
    title={title}
  >
    {label}
  </div>
);

export const CommitsPanel: React.FC<CommitsPanelProps> = ({
  width,
  commits,
  base,
  hasMore,
  isLoading,
  isLoadingMore,
  error,
  activeCommitSha,
  onSelectCommit,
  onShowMore,
  onRetry,
  onSelectPanelView,
  showSectionsOption,
  headLabel = "HEAD",
}) => {
  // isPastBase is a suffix of the linear walk (reachability from the base is
  // monotone along first parents), so one boundary is exhaustive.
  const boundaryIndex = commits.findIndex((c) => c.isPastBase);
  const showGroups = boundaryIndex !== -1 && hasText(base);

  return (
    <aside
      className="border-border/50 bg-card/30 flex flex-shrink-0 flex-col overflow-hidden border-r"
      style={{ width: width ?? 256 }}
    >
      {/* Header — the view toggle owns the entire top row (full width), same
          layout as the other panel views. The loaded-commit count moves to its
          own sub-row since nothing else shares the toggle row. */}
      <div
        className="border-border/50 flex flex-shrink-0 items-center border-b px-3"
        style={{ height: "var(--panel-header-h)" }}
      >
        <PanelViewToggle
          view="commits"
          onSelect={onSelectPanelView}
          showSections={showSectionsOption}
          showCommits
        />
      </div>
      {commits.length > 0 && (
        <div className="border-border/30 flex flex-shrink-0 items-center justify-end border-b px-3 py-1">
          <span className="text-muted-foreground text-xs tabular-nums">
            {commits.length} {commits.length === 1 ? "commit" : "commits"}
          </span>
        </div>
      )}

      <OverlayScrollArea className="min-h-0 flex-1">
        <div className="py-1">
          {(() => {
            if (hasText(error) && commits.length === 0) {
              return (
                // Full-panel error only when there's nothing to show — an error
                // with a populated list renders inline below it instead, so a
                // failed page/refresh never wipes the rail the user is reading.
                <div className="space-y-2 px-2 py-4 text-center">
                  <div className="text-destructive text-xs break-words">
                    {error}
                  </div>
                  <button
                    type="button"
                    onClick={onRetry}
                    className="text-primary/80 decoration-primary/40 hover:text-primary text-[11px] underline underline-offset-2 transition-colors"
                  >
                    Retry
                  </button>
                </div>
              );
            }

            if (isLoading && commits.length === 0) {
              return (
                <div className="text-muted-foreground/50 py-6 text-center text-xs">
                  Loading commits…
                </div>
              );
            }

            if (commits.length === 0) {
              return (
                <div className="text-muted-foreground/50 py-6 text-center text-xs">
                  No commits
                </div>
              );
            }

            return (
              <>
                {commits.map((commit, index) => (
                  <React.Fragment key={commit.sha}>
                    {showGroups && index === 0 && boundaryIndex > 0 && (
                      <GroupHeader
                        label="On this branch"
                        title={`Commits that exist only on this branch — not yet part of ${base}.`}
                      />
                    )}
                    {showGroups && index === boundaryIndex && (
                      <BaseBoundary base={base} />
                    )}
                    <CommitRow
                      commit={commit}
                      isActive={commit.sha === activeCommitSha}
                      headLabel={headLabel}
                      onSelect={() => {
                        onSelectCommit(commit.sha);
                      }}
                    />
                  </React.Fragment>
                ))}
                {hasMore && (
                  <button
                    type="button"
                    onClick={onShowMore}
                    disabled={isLoadingMore}
                    className="text-primary/80 decoration-primary/40 hover:text-primary hover:decoration-primary w-full px-2 py-1 text-left text-[11px] underline underline-offset-2 transition-colors disabled:opacity-50"
                  >
                    {isLoadingMore ? "Loading…" : "Show more"}
                  </button>
                )}
                {hasText(error) && (
                  <div className="text-destructive flex items-center gap-2 px-2 py-1.5 text-[11px]">
                    <span className="flex-1 truncate" title={error}>
                      {error}
                    </span>
                    <button
                      type="button"
                      onClick={onRetry}
                      className="text-primary/80 decoration-primary/40 hover:text-primary flex-shrink-0 underline underline-offset-2 transition-colors"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </OverlayScrollArea>
    </aside>
  );
};
