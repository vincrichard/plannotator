import type { CodeAnnotation } from "@plannotator/ui/types";
import React, { useLayoutEffect, useRef, useState } from "react";

import { commentCopyText } from "../utils/annotation-display";
import { hasText } from "../utils/values";
import { CommentActions } from "./comment-actions";
import { CommentMeta } from "./comment-meta";
import { DiscussionMarkdown } from "./discussion-response";
import { FileNameChip } from "./file-name-chip";
import { SelectableCard } from "./selectable-card";

interface FileCommentBannerProps {
  /** File-scoped comments for ONE file (already filtered to scope === 'file'). */
  comments: CodeAnnotation[];
  selectedAnnotationId: string | null;
  onSelect: (id: string | null) => void;
  onEdit: (id: string, text: string) => void;
  onDelete: (id: string) => void;
  /** Re-measure hook for the virtualized all-files host (see FileCommentCard). */
  onHeightChange?: () => void;
}

/** First non-empty line of the comment, used as the collapsed one-line preview. */
const firstLine = (text: string): string => {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) {
      return trimmed.replace(/^#+\s*/u, "").replaceAll(/[*_`>]/gu, "");
    }
  }
  return text.trim();
};

/**
 * A single file-scoped comment card. Exported so the all-files view can render
 * it directly inside Pierre's annotation slot (the header-prefix slot is
 * suppressed whenever a custom header is present), while the single-file viewer
 * renders a stack of them in {@link FileCommentBanner}.
 */
export const FileCommentCard: React.FC<{
  comment: CodeAnnotation;
  isSelected: boolean;
  onSelect: (id: string | null) => void;
  onEdit: (id: string, text: string) => void;
  onDelete: (id: string) => void;
  /** Fired after our rendered height changes (expand/collapse/edit) so the
   *  virtualized all-files host can re-measure this item. */
  onHeightChange?: () => void;
}> = ({ comment, isSelected, onSelect, onEdit, onDelete, onHeightChange }) => {
  // Default expanded (the comment IS the point of a guided review); the toggle
  // lets a reviewer collapse a long note back to one line to reach the hunks.
  const [collapsed, setCollapsed] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(comment.text ?? "");

  // Tell the owner to re-measure when our height changes — in the all-files view
  // these cards live in Pierre's custom-header portal, whose height isn't auto-
  // observed; without this, expanding/editing overlaps the content below.
  const onHeightChangeRef = useRef(onHeightChange);
  useLayoutEffect(() => {
    onHeightChangeRef.current = onHeightChange;
  });
  const prevLayoutRef = useRef({ collapsed, isEditing });
  // Layout effect (before paint) so the re-measure lands without a one-frame
  // overlap when the card grows/shrinks.
  useLayoutEffect(() => {
    if (
      prevLayoutRef.current.collapsed === collapsed &&
      prevLayoutRef.current.isEditing === isEditing
    ) {
      return;
    }
    prevLayoutRef.current = { collapsed, isEditing };
    onHeightChangeRef.current?.();
  }, [collapsed, isEditing]);

  const saveEdit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== comment.text) {
      onEdit(comment.id, trimmed);
    }
    setIsEditing(false);
  };

  return (
    <SelectableCard
      actionLabel="Select comment"
      className={`review-comment group${isSelected ? " is-selected" : ""}`}
      data-annotation-id={comment.id}
      onClick={() => {
        onSelect(comment.id);
      }}
    >
      <CommentMeta
        leading={
          <>
            {/* Collapse toggle — always visible (primary affordance for reclaiming
                space from a long comment), unlike the hover-revealed actions. */}
            <button
              aria-label={collapsed ? "Expand comment" : "Collapse comment"}
              type="button"
              className="text-muted-foreground hover:text-foreground hover:bg-muted -ml-0.5 flex-none rounded p-0.5 transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                setCollapsed((c) => !c);
              }}
              title={collapsed ? "Expand comment" : "Collapse comment"}
            >
              <svg
                className={`h-3.5 w-3.5 transition-transform ${collapsed ? "" : "rotate-90"}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </button>
            <FileNameChip path={comment.filePath} />
          </>
        }
        conventionalLabel={comment.conventionalLabel}
        decorations={comment.decorations}
        reviewProfileLabel={comment.reviewProfileLabel}
        source={comment.source}
        author={comment.author}
        createdAt={comment.createdAt}
      />

      {/* Made in the rendered Markdown preview: the text it is about. */}
      {comment.markdownPreview && !collapsed && (
        <div
          data-file-comment-markdown-quote=""
          className="border-border/40 text-muted-foreground/80 mt-1 mb-1 line-clamp-2 border-l-2 pl-1.5 text-[11px] italic"
          title="Commented in the rendered Markdown preview"
        >
          {comment.markdownPreview.originalText}
        </div>
      )}

      {(() => {
        if (isEditing) {
          return (
            <div
              role="presentation"
              className="mt-1"
              onClick={(e) => {
                e.stopPropagation();
              }}
            >
              <textarea
                autoFocus
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setIsEditing(false);
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    saveEdit();
                  }
                }}
                className="border-border bg-background focus:ring-primary/40 min-h-[80px] w-full resize-y rounded border p-2 text-xs leading-relaxed focus:ring-1 focus:outline-none"
                placeholder="File comment (markdown supported)…"
              />
              <div className="mt-1 flex items-center justify-end gap-2">
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground hover:bg-muted rounded px-2 py-1 text-xs"
                  onClick={() => {
                    setIsEditing(false);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="bg-primary/15 text-primary hover:bg-primary/25 rounded px-2 py-1 text-xs"
                  onClick={saveEdit}
                >
                  Save
                </button>
              </div>
            </div>
          );
        }

        if (hasText(comment.text)) {
          return collapsed ? (
            <div className="review-comment-body text-muted-foreground/80 truncate">
              {firstLine(comment.text)}
            </div>
          ) : (
            <div className="max-h-[220px] overflow-y-auto">
              <DiscussionMarkdown text={comment.text} />
            </div>
          );
        }

        return null;
      })()}
      {!isEditing && (
        <CommentActions
          onEdit={() => {
            setDraft(comment.text ?? "");
            setIsEditing(true);
            setCollapsed(false);
          }}
          copyText={
            hasText(comment.text) ? commentCopyText(comment) : undefined
          }
          onDelete={() => {
            onDelete(comment.id);
          }}
        />
      )}
    </SelectableCard>
  );
};

/**
 * Renders a file's file-scoped comments directly below the file path, above the
 * diff hunks. Long comments stay fully visible (no truncation) but can be
 * collapsed per-comment. Used in both the single-file viewer (plain React tree)
 * and the all-files view (Pierre's `renderHeaderPrefix` portal slot).
 */
export const FileCommentBanner: React.FC<FileCommentBannerProps> = ({
  comments,
  selectedAnnotationId,
  onSelect,
  onEdit,
  onDelete,
  onHeightChange,
}) => {
  if (comments.length === 0) {
    return null;
  }
  return (
    <div className="file-comment-banner flex flex-col px-4 pt-1 pb-1">
      {comments.map((comment) => (
        <FileCommentCard
          key={comment.id}
          comment={comment}
          isSelected={selectedAnnotationId === comment.id}
          onSelect={onSelect}
          onEdit={onEdit}
          onDelete={onDelete}
          {...(onHeightChange === undefined ? {} : { onHeightChange })}
        />
      ))}
    </div>
  );
};
