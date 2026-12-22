import { OpenInAppButton } from "@plannotator/ui/components/open-in-app-button";
import React, { useEffect, useRef, useState } from "react";

import { useReviewStateOptional } from "../dock/review-state-context";
import type { DiffFileStatus } from "../types";
import { noop, hasText } from "../utils/values";
import { CallFlowFileBadge } from "./call-flow-file-badge";
import { SemanticFileBadge } from "./semantic-file-badge";

interface FileHeaderProps {
  /** Read-only host: no open-in affordance (it probes the review server). */
  readOnly?: boolean | undefined;
  filePath: string;
  patch: string;
  /** Change type — added/deleted/renamed get an icon; modified is undecorated. */
  status?: DiffFileStatus | undefined;
  /** Previous path for renames — rendered as "old → new" (diffshub treatment). */
  oldPath?: string | undefined;
  isViewed?: boolean | undefined;
  onToggleViewed?: (() => void) | undefined;
  /** Chrome preference: false hides the Viewed button (the `V` shortcut and
   *  viewed state are unaffected). */
  showViewedControl?: boolean | undefined;
  isStaged?: boolean | undefined;
  isStaging?: boolean | undefined;
  onStage?: (() => void) | undefined;
  canStage?: boolean | undefined;
  /** Same preference for the Git Add button (the `A` shortcut still works). */
  showStageControl?: boolean | undefined;
  stageError?: string | null | undefined;
  onFileComment?: ((anchorEl: HTMLElement) => void) | undefined;
  /**
   * Eager registration of the comment button element on mount/unmount (ref
   * callback semantics: element on attach, null on detach). Lets keyboard
   * shortcuts anchor the comment popover without the button ever being
   * clicked. onFileComment alone only surfaces the element on click.
   */
  fileCommentButtonRef?: ((el: HTMLButtonElement | null) => void) | undefined;
  collapseToggle?: React.ReactNode | undefined;
  onCollapseToggle?: (() => void) | undefined;
  /** EXPERIMENTAL edit-to-suggestion mode: enter edit mode on this file.
   * Absent = the feature is off and no edit UI renders. */
  onEditFile?: (() => void) | undefined;
  /** This file currently hosts the active edit session. Suppresses the Edit
   * entry button; the session controls live in the EditSessionHud strip the
   * owner renders below this header, never here. */
  isEditing?: boolean | undefined;
  /** When set, the Edit button is disabled with this tooltip. */
  editDisabledReason?: string | null | undefined;
  /** Compact coarse-pointer treatment. Defaults to the enclosing review state. */
  compactTouchLayout?: boolean | undefined;
  /** Marked `linguist-generated` in `.gitattributes` (#1317) — renders a
   * "generated" tag next to the +/- counts. Collapse seeding is the owner's
   * concern; this prop is display-only. */
  isGenerated?: boolean | undefined;
  /**
   * A Markdown file's view control (Source / Changes / Read), drawn by the
   * caller so read-only hosts (the guides.show viewer) never carry it.
   * `iconOnly` on a tight header; `touch` in the compact touch shell.
   */
  renderMarkdownView?:
    | ((fit: { iconOnly: boolean; touch: boolean }) => React.ReactNode)
    | undefined;
}

const splitFilePath = (
  filePath: string
): { directory: string; name: string } => {
  const lastSlash = filePath.lastIndexOf("/");
  if (lastSlash === -1) {
    return { directory: "", name: filePath };
  }

  return {
    directory: filePath.slice(0, lastSlash + 1),
    name: filePath.slice(lastSlash + 1),
  };
};

const frontEllipsize = (text: string, visibleChars: number): string => {
  if (text.length <= visibleChars) {
    return text;
  }
  return `...${text.slice(-visibleChars)}`;
};

/**
 * Change-type letter shown to the right of the +/- counts (matches the file
 * tree): A added · D deleted · R renamed, colored so the critical changes pop.
 * Modified is bare — the +/- counts already say it changed within the file.
 */
const STATUS_LETTER: Record<
  DiffFileStatus,
  { letter: string; className: string; title: string }
> = {
  added: { letter: "A", className: "text-success", title: "Added file" },
  modified: {
    letter: "M",
    className: "text-muted-foreground",
    title: "Modified file",
  },
  deleted: {
    letter: "D",
    className: "text-destructive",
    title: "Deleted file",
  },
  renamed: { letter: "R", className: "text-[#007aff]", title: "Renamed file" },
};

const FileStatusLetter: React.FC<{
  status: DiffFileStatus;
  oldPath?: string;
}> = ({ status, oldPath }) => {
  // Match the file tree: only added/deleted/renamed get a badge; modified is
  // bare (the +/- counts already convey that it changed within the file).
  if (status === "modified") {
    return null;
  }
  const meta = STATUS_LETTER[status];
  const title =
    status === "renamed" && hasText(oldPath)
      ? `Renamed from ${oldPath}`
      : meta.title;
  return (
    <span
      className={`flex-none leading-none font-semibold ${meta.className}`}
      title={title}
      aria-label={title}
    >
      {meta.letter}
    </span>
  );
};

/** Count +/- lines in a unified patch (ignores the +++/--- file headers). */
const countChanges = (
  patch: string
): { additions: number; deletions: number } => {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }
  return { additions, deletions };
};

/** Sticky file header with file path, Viewed toggle, Git Add, and Copy Diff button */
export const FileHeader: React.FC<FileHeaderProps> = ({
  filePath,
  patch,
  status,
  oldPath,
  isViewed = false,
  onToggleViewed,
  showViewedControl = true,
  isStaged = false,
  isStaging = false,
  onStage,
  canStage = false,
  showStageControl = true,
  stageError,
  onFileComment,
  fileCommentButtonRef,
  collapseToggle,
  onCollapseToggle,
  onEditFile,
  isEditing = false,
  editDisabledReason,
  compactTouchLayout,
  readOnly = false,
  isGenerated = false,
  renderMarkdownView,
}) => {
  const [headerWidth, setHeaderWidth] = useState<number>(0);
  const state = useReviewStateOptional();
  const resolveIsCompactTouchLayout = () =>
    compactTouchLayout ?? state?.isCompactTouchLayout ?? false;
  const isCompactTouchLayout = resolveIsCompactTouchLayout();
  const headerRef = useRef<HTMLDivElement>(null);
  const fileCommentRef = useRef<HTMLButtonElement>(null);
  const { directory, name } = splitFilePath(filePath);
  const isCompact = headerWidth > 0 && headerWidth < 760;
  const isVeryTight = headerWidth > 0 && headerWidth < 480;
  const showFilenameOnly = headerWidth > 0 && headerWidth < 560;
  const truncatedName = showFilenameOnly
    ? frontEllipsize(
        name,
        (() => {
          if (headerWidth < 360) {
            return 14;
          }

          if (headerWidth < 420) {
            return 18;
          }

          if (headerWidth < 500) {
            return 24;
          }

          return 32;
        })()
      )
    : name;

  useEffect(() => {
    if (!headerRef.current || typeof ResizeObserver === "undefined") {
      return noop;
    }

    const node = headerRef.current;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setHeaderWidth(entry.contentRect.width);
      }
    });

    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);

  const resolveStageLabel = () => {
    if (isVeryTight) {
      return "";
    }

    if (isCompact) {
      if (isStaging) {
        return "Adding";
      }

      if (isStaged) {
        return "Added";
      }

      return "Add";
    }

    if (isStaging) {
      return "Adding...";
    }

    if (isStaged) {
      return "Added";
    }

    return "Git Add";
  };
  const stageLabel = resolveStageLabel();
  const commentLabel = isVeryTight ? "" : "Comment";
  const viewedLabel = isCompactTouchLayout || isVeryTight ? "" : "Viewed";
  const { additions, deletions } = React.useMemo(
    () => countChanges(patch),
    [patch]
  );

  const renderOnClick = () => (
    <button
      type="button"
      onClick={onToggleViewed}
      aria-label={isViewed ? "Mark file as not viewed" : "Mark file as viewed"}
      aria-pressed={isViewed}
      className={`flex items-center rounded text-xs transition-colors ${(() => {
        if (isCompactTouchLayout) {
          return "h-11 w-11 shrink-0 justify-center";
        }

        if (viewedLabel) {
          return "gap-1 px-2 py-1";
        }

        return "px-1.5 py-1";
      })()} ${
        isViewed
          ? "bg-success/15 text-success"
          : "text-muted-foreground hover:text-foreground hover:bg-muted"
      }`}
      title={(() => {
        if (isCompactTouchLayout) {
          if (isViewed) {
            return "Mark file as not viewed";
          }

          return "Mark file as viewed";
        }

        if (isViewed) {
          return "Mark as not viewed (V)";
        }

        return "Mark as viewed (V)";
      })()}
    >
      {isViewed ? (
        <svg
          className="h-3.5 w-3.5"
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
          className="h-3.5 w-3.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <circle cx="12" cy="12" r="9" />
        </svg>
      )}
      {viewedLabel && <span>{viewedLabel}</span>}
    </button>
  );
  const viewedControl = showViewedControl && onToggleViewed && renderOnClick();

  const renderIsCompactTouchLayout = () => (
    <span
      className={`flex min-w-0 items-center text-xs leading-normal font-semibold whitespace-nowrap ${isCompactTouchLayout ? "flex-1" : ""}`}
      title={
        status === "renamed" && hasText(oldPath)
          ? `${oldPath} → ${filePath}`
          : filePath
      }
    >
      {/* Rename: dimmed old path → new path (diffshub treatment). Dropped
              under tight widths — the icon + tooltip still carry it. */}
      {status === "renamed" &&
        hasText(oldPath) &&
        !showFilenameOnly &&
        !isCompactTouchLayout && (
          <>
            <span className="text-muted-foreground/60 min-w-0 overflow-hidden text-ellipsis">
              {oldPath}
            </span>
            <svg
              className="text-muted-foreground/60 mx-1 h-3 w-3 flex-none"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M5 12h14M13 6l6 6-6 6"
              />
            </svg>
          </>
        )}
      {isCompactTouchLayout ? (
        /* Match Diffshub's filename treatment: retain the complete path in
         * the accessible DOM and place the ellipsis at the leading edge so
         * the basename/extension receive the available phone width. */
        <span
          data-pn-compact-file-path
          className="text-foreground block min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl]"
        >
          <bdi>{filePath}</bdi>
        </span>
      ) : (
        <>
          {!showFilenameOnly && directory && (
            <span className="text-muted-foreground/70 min-w-0 overflow-hidden text-ellipsis">
              {directory}
            </span>
          )}
          <span
            className={
              showFilenameOnly
                ? "text-foreground block min-w-0 overflow-hidden whitespace-nowrap"
                : "text-foreground flex-none whitespace-nowrap"
            }
          >
            {truncatedName}
          </span>
        </>
      )}
    </span>
  );
  const renderFileStatusLetter = () =>
    (additions > 0 ||
      deletions > 0 ||
      (status !== undefined && status !== "modified") ||
      isGenerated) && (
      <span className="ml-2 flex flex-none items-center gap-1.5 text-xs leading-none">
        {additions > 0 && (
          <span className="text-success font-mono">+{additions}</span>
        )}
        {deletions > 0 && (
          <span className="text-destructive font-mono">-{deletions}</span>
        )}
        {status && (
          <FileStatusLetter
            status={status}
            {...(oldPath === undefined ? {} : { oldPath })}
          />
        )}
        {isGenerated && (
          <span
            data-pn-generated-badge
            className="border-border/60 bg-muted/60 text-muted-foreground flex-none rounded-sm border px-1.5 py-0.5 text-[10px] leading-none font-medium"
            title="Marked linguist-generated in .gitattributes"
          >
            generated
          </span>
        )}
      </span>
    );
  const renderShowStageControl = () =>
    showStageControl &&
    canStage &&
    onStage && (
      <button
        type="button"
        onClick={onStage}
        disabled={isStaging}
        className={`flex items-center rounded text-xs transition-colors ${stageLabel ? "gap-1 px-2 py-1" : "px-1.5 py-1"} ${(() => {
          if (isStaging) {
            return "text-muted-foreground cursor-not-allowed opacity-50";
          }

          if (isStaged) {
            return "bg-primary/15 text-primary";
          }

          return "text-muted-foreground hover:text-foreground hover:bg-muted";
        })()}`}
        title={isStaged ? "Unstage this file (A)" : "Stage this file (A)"}
      >
        {(() => {
          if (isStaging) {
            return (
              <svg
                className="h-3.5 w-3.5 animate-spin"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
            );
          }

          if (isStaged) {
            return (
              <svg
                className="h-3.5 w-3.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M5 13l4 4L19 7"
                />
              </svg>
            );
          }

          return (
            <svg
              className="h-3.5 w-3.5"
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
          );
        })()}
        {stageLabel && <span>{stageLabel}</span>}
      </button>
    );
  const renderOnEditFile = () =>
    onEditFile &&
    !isEditing && (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (!hasText(editDisabledReason)) {
            onEditFile();
          }
        }}
        disabled={hasText(editDisabledReason)}
        className={`flex items-center rounded text-xs transition-colors ${isVeryTight ? "px-1.5 py-1" : "gap-1 px-2 py-1"} ${
          hasText(editDisabledReason)
            ? "text-muted-foreground cursor-not-allowed opacity-50"
            : "text-muted-foreground hover:text-foreground hover:bg-muted"
        }`}
        title={
          editDisabledReason ??
          "Edit this file to author a suggestion (experimental)"
        }
        data-testid="edit-session-start"
      >
        <svg
          className="h-3.5 w-3.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
          />
        </svg>
        {!isVeryTight && <span>Edit</span>}
      </button>
    );
  const renderOpenInAppButton = () =>
    !readOnly && (
      <OpenInAppButton
        filePath={filePath}
        base={state?.agentCwd ?? null}
        diffText={patch}
        canOpen={
          state?.canUseLiveWorkspaceActions !== false &&
          !(state?.prMetadata && !hasText(state?.agentCwd)) &&
          status !== "deleted"
        }
      />
    );
  const renderCallFlowFileBadge = () => (
    <div
      ref={headerRef}
      className={`border-border/50 hover:bg-muted/30 flex flex-shrink-0 items-center justify-between gap-2 border-b transition-colors duration-150 ${isCompactTouchLayout ? "pr-3" : "px-3"}`}
      style={{
        height: isCompactTouchLayout ? "44px" : "var(--panel-header-h)",
      }}
    >
      <div
        role="presentation"
        className="flex min-w-0 flex-1 items-center"
        onClick={onCollapseToggle}
        style={onCollapseToggle ? { cursor: "pointer" } : undefined}
      >
        {collapseToggle}
        {renderIsCompactTouchLayout()}
        {renderFileStatusLetter()}
      </div>
      {!isCompactTouchLayout && (
        <div
          className={`flex flex-shrink-0 items-center pl-2 ${isCompact ? "gap-1" : "gap-2"}`}
        >
          {renderMarkdownView?.({ iconOnly: isVeryTight, touch: false })}
          {viewedControl}
          {renderShowStageControl()}
          {hasText(stageError) && (
            <span
              className="text-destructive max-w-24 truncate text-xs"
              title={stageError}
            >
              {stageError}
            </span>
          )}
          {onFileComment && (
            <button
              type="button"
              ref={(el) => {
                fileCommentRef.current = el;
                fileCommentButtonRef?.(el);
              }}
              onClick={() => {
                if (fileCommentRef.current) {
                  onFileComment(fileCommentRef.current);
                }
              }}
              className={`text-muted-foreground hover:text-foreground hover:bg-muted flex items-center rounded text-xs transition-colors ${commentLabel ? "gap-1 px-2 py-1" : "px-1.5 py-1"}`}
              title="Add file-scoped comment"
            >
              <svg
                className="h-3.5 w-3.5"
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
              {commentLabel && <span>{commentLabel}</span>}
            </button>
          )}
          <CallFlowFileBadge
            filePath={filePath}
            {...(oldPath === undefined ? {} : { oldPath })}
          />
          <SemanticFileBadge filePath={filePath} />
          {/* Edit entry lives at the far right of the row, next to the file
            actions dropdown, so the experimental affordance stays out of the
            everyday Viewed/Add/Comment cluster. */}
          {renderOnEditFile()}
          {/* File actions: open in app (when the live checkout matches this
            snapshot), copy path, copy file diff. Copy actions remain when a
            PR has no checkout or a committed GitButler layer is selected. */}
          {/* Icon-only in the header (the picked app's name shows in the dropdown),
            matching the plan/annotate side. */}
          {renderOpenInAppButton()}
        </div>
      )}
      {isCompactTouchLayout &&
        renderMarkdownView?.({ iconOnly: false, touch: true })}
      {isCompactTouchLayout && viewedControl}
    </div>
  );
  return renderCallFlowFileBadge();
};
