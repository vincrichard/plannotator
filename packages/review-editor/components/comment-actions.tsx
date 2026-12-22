import React from "react";

import { hasText } from "../utils/values";
import { CopyButton } from "./copy-button";

interface CommentActionsProps {
  /** When provided, shows the edit button (left-most). */
  onEdit?: (() => void) | undefined;
  /** When provided, shows the copy button (middle). */
  copyText?: string | undefined;
  /** When provided, shows the delete/close button (right-most). Omitted for
   *  read-only (e.g. externally-sourced) comments. */
  onDelete?: (() => void) | undefined;
}

const ACTION_BTN = "p-1 rounded text-muted-foreground transition-colors";

/**
 * The action row shared by every comment card (inline
 * diff, sidebar, file banner). Bottom-aligned, right-justified, order
 * left→right: edit · copy · delete (so the close/delete sits furthest right).
 * The parent card must carry the Tailwind `group` class for the hover reveal.
 */
export const CommentActions: React.FC<CommentActionsProps> = ({
  onEdit,
  copyText,
  onDelete,
}) => {
  if (!onEdit && !hasText(copyText) && !onDelete) {
    return null;
  }
  return (
    <div
      role="presentation"
      className="review-comment-actions mt-1.5 flex items-center justify-end gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      {onEdit && (
        <button
          aria-label="Edit"
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          className={`${ACTION_BTN} hover:bg-muted hover:text-foreground`}
          title="Edit"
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
              d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
            />
          </svg>
        </button>
      )}
      {hasText(copyText) && <CopyButton text={copyText} variant="inline" />}
      {onDelete && (
        <button
          aria-label="Delete"
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className={`${ACTION_BTN} hover:bg-destructive/10 hover:text-destructive`}
          title="Delete"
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
  );
};
