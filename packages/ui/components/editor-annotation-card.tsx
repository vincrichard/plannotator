import React from "react";

import { cn } from "../lib/utils";
import type { EditorAnnotation } from "../types";
import { hasText } from "../utils/values";

// EditorAnnotationCard is SHARED across surfaces:
//  - the plan/annotate AnnotationPanel (flat surface-1 cards), and
//  - the code-review ReviewSidebar (bordered cards, sitting next to
//    renderAnnotationCard's `p-2.5 rounded border border-transparent
//    hover:bg-muted/30` code cards).
// The `variant` prop keeps each surface visually cohesive:
//  - 'plan'        → flat surface-1 hover (matches the plan AnnotationCard restyle)
//  - 'code-review' → bordered + muted hover (matches code-review's code cards)
type EditorAnnotationVariant = "plan" | "code-review";

interface EditorAnnotationCardProps {
  annotation: EditorAnnotation;
  /** Omit to render the card read-only (no delete affordance). */
  onDelete?: (() => void) | undefined;
  variant?: EditorAnnotationVariant | undefined;
}

export const EditorAnnotationCard: React.FC<EditorAnnotationCardProps> = ({
  annotation,
  onDelete,
  variant = "plan",
}) => {
  const lineRange =
    annotation.lineStart === annotation.lineEnd
      ? `L${annotation.lineStart}`
      : `L${annotation.lineStart}-${annotation.lineEnd}`;

  return (
    <div
      className={cn(
        "group w-full text-left transition-colors duration-150",
        variant === "code-review"
          ? "hover:bg-muted/30 relative rounded border border-transparent p-2.5"
          : "hover:bg-surface-1/50 rounded-lg px-3 py-2.5"
      )}
    >
      {/* Header: type word + file:line + delete */}
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
          Editor
        </span>
        <span
          className="text-muted-foreground/50 truncate font-mono text-[10px]"
          title={annotation.filePath}
        >
          {annotation.filePath}:{lineRange}
        </span>
        {onDelete && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="text-muted-foreground hover:text-destructive relative ml-auto rounded-md p-1.5 opacity-0 transition-colors group-hover:opacity-100 before:absolute before:-inset-1.5 before:content-[''] [@media(hover:none)]:opacity-100"
            aria-label="Delete annotation"
            title="Delete annotation"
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

      {/* Selected text */}
      <p className="text-muted-foreground/80 mb-1.5 line-clamp-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
        {annotation.selectedText}
      </p>

      {/* Comment */}
      {hasText(annotation.comment) && (
        <p className="text-foreground/90 text-[13px] leading-relaxed whitespace-pre-wrap">
          {annotation.comment}
        </p>
      )}
    </div>
  );
};
