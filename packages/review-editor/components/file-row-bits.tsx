import { Tooltip } from "@plannotator/ui/components/tooltip";
import React from "react";

import { useReviewDiscussions } from "../hooks/use-review-discussions";
import { QuestionMarkIcon } from "./question-mark-icon";

/**
 * Shared atoms for file rows — used by both the tree view (FileTreeNode) and
 * the sections view (SectionsPanel), so the two lists render one visual
 * language: same viewed circle, same leading change-type letter, same
 * stage button/dot.
 *
 * The change-type letter and +/- counts are the shared diff-file-tree atoms
 * from @plannotator/ui (the same ones the embeddable DiffFileTree renders);
 * they are re-exported here so review call sites keep importing one module.
 */
export {
  ChangeTypeLetter,
  DiffCounts,
} from "@plannotator/ui/components/diff-file-tree";

/** Viewed checkbox — always visible: green check-circle when viewed, empty
 * circle otherwise. Fixed 16px slot, same as StageControl, so the two align
 * as a column. (`forceVisible` retained as a no-op for call-site stability.) */
export const ViewedControl: React.FC<{
  isViewed: boolean;
  onToggle?: (() => void) | undefined;
  /** Deprecated no-op — the control is always visible now. */
  forceVisible?: boolean | undefined;
}> = ({ isViewed, onToggle }) => (
  <Tooltip
    content={isViewed ? "Viewed — click to unmark" : "Mark as viewed"}
    side="bottom"
    delayDuration={300}
  >
    <span
      role="checkbox"
      aria-checked={isViewed}
      aria-label={isViewed ? "Viewed — unmark" : "Mark as viewed"}
      // tabIndex + key handling: these controls live INSIDE the row <button>
      // (a real nested <button> is invalid HTML), so they need their own
      // focus stop and Enter/Space activation to be keyboard-operable.
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        onToggle?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          onToggle?.();
        }
      }}
      className="hover:bg-muted/50 focus-visible:outline-primary/60 flex h-4 w-4 flex-shrink-0 cursor-pointer items-center justify-center rounded focus-visible:outline focus-visible:outline-1"
    >
      {isViewed ? (
        <svg
          className="text-success h-3.5 w-3.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
      ) : (
        <svg
          className="text-muted-foreground h-3.5 w-3.5 opacity-50"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <circle cx="12" cy="12" r="9" />
        </svg>
      )}
    </span>
  </Tooltip>
);

/** Staging affordance — plus button on unstaged working files (always
 * visible, brightens on hover), primary dot when staged, spinner mid-flight.
 * Fixed 16px slot. */
export const StageControl: React.FC<{
  isStaged: boolean;
  isStaging: boolean;
  onStage?: (() => void) | undefined;
}> = ({ isStaged, isStaging, onStage }) => {
  if (isStaged) {
    return (
      <span
        className="flex h-4 w-4 flex-shrink-0 items-center justify-center"
        title="Staged (git add)"
        aria-label="Staged"
      >
        <span className="bg-primary h-1.5 w-1.5 rounded-full" />
      </span>
    );
  }
  return (
    <Tooltip content="Stage file (git add)" side="bottom" delayDuration={300}>
      <span
        role="button"
        // tabIndex + key handling: lives INSIDE the row <button> (a real nested
        // <button> is invalid HTML), so it needs its own focus stop and
        // Enter/Space activation to be keyboard-operable.
        tabIndex={0}
        onClick={(e) => {
          e.stopPropagation();
          if (!isStaging) {
            onStage?.();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            if (!isStaging) {
              onStage?.();
            }
          }
        }}
        className="stage-plus border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/60 hover:bg-muted/50 focus-visible:outline-primary/60 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border transition-colors focus-visible:outline focus-visible:outline-1"
        aria-label="Stage file"
      >
        {isStaging ? (
          <span className="inline-block h-2 w-2 animate-spin rounded-full border border-current border-t-transparent" />
        ) : (
          <svg
            className="h-2.5 w-2.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 4v16m8-8H4"
            />
          </svg>
        )}
      </span>
    </Tooltip>
  );
};

/** Committed-file marker — green dot in the stage-slot column (committed rows
 * can't be staged, so the slot is otherwise empty). Mirrors StageControl's
 * primary staged dot: green = already committed, primary = staged. */
export const CommittedDot: React.FC = () => (
  <span
    className="flex h-4 w-4 flex-shrink-0 items-center justify-center"
    title="Committed"
    aria-label="Committed"
  >
    <span className="bg-success h-1.5 w-1.5 rounded-full" />
  </span>
);

/** File path that always keeps the filename visible. The directory part
 * absorbs all truncation (ellipsis lands right before the final slash);
 * only a filename that alone exceeds the row truncates at its own end. */
export const TruncatedPath: React.FC<{ path: string }> = ({ path }) => {
  const slash = path.lastIndexOf("/");
  if (slash === -1) {
    return <span className="truncate">{path}</span>;
  }
  return (
    <span className="flex min-w-0 items-center">
      <span className="truncate">{path.slice(0, slash)}</span>
      <span className="max-w-full flex-shrink-0 truncate">
        {path.slice(slash)}
      </span>
    </span>
  );
};

/** Comment icon + annotation count, rendered directly after the file path. */
export const AnnotationBadge: React.FC<{ count: number }> = ({ count }) => {
  if (count <= 0) {
    return null;
  }
  return (
    <span
      className="text-primary flex flex-shrink-0 items-center gap-0.5 text-[10px]"
      title={`${count} annotation${count === 1 ? "" : "s"}`}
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
          d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"
        />
      </svg>
      {count}
    </span>
  );
};

/** Open discussions count once per thread, including answers awaiting resolution. */
export const QuestionBadge: React.FC<{ filePath: string }> = ({ filePath }) => {
  const discussions = useReviewDiscussions();
  const threads =
    discussions?.threads.filter(
      (thread) =>
        thread.snapshotId === discussions.snapshotId &&
        thread.anchor.filePath === filePath &&
        thread.status !== "resolved" &&
        thread.status !== "converted"
    ) ?? [];
  const count = threads.length;
  if (!count) {
    return null;
  }
  const label = `${count} unresolved question${count === 1 ? "" : "s"}`;
  const answered = threads.filter(
    (thread) => thread.status === "answered"
  ).length;
  const answering = threads.filter(
    (thread) => thread.status === "answering"
  ).length;
  const failed = count - answered - answering;
  const title = `${label}: ${answered} answered, ${answering} answering${failed ? `, ${failed} failed` : ""}`;
  const color = answered
    ? "text-orange-600 dark:text-orange-400"
    : answering
      ? "text-muted-foreground"
      : "text-primary";
  return (
    <span
      className={`flex flex-shrink-0 items-center gap-0.5 text-[10px] ${color}`}
      title={title}
      aria-label={title}
    >
      <QuestionMarkIcon />
      {count}
    </span>
  );
};
