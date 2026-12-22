import type {
  ConventionalLabel,
  ConventionalDecoration,
} from "@plannotator/ui/types";
import { isCurrentUser } from "@plannotator/ui/utils/identity";
import React from "react";

import { formatRelativeTime } from "../utils/format-relative-time";
import { hasText } from "../utils/values";
import { ConventionalLabelBadge } from "./conventional-label-picker";

interface CommentMetaProps {
  /** Surface-specific leading element(s): severity dot, scope/file/line badge,
   *  collapse toggle, etc. Rendered first in the left cluster. */
  leading?: React.ReactNode | undefined;
  conventionalLabel?: ConventionalLabel | null | undefined;
  decorations?: ConventionalDecoration[] | undefined;
  reviewProfileLabel?: string | undefined;
  source?: string | undefined;
  author?: string | undefined;
  createdAt?: number | undefined;
}

/**
 * The single identity row shared by every comment surface — the inline diff
 * card, the sidebar list, and the file-comment banner. Left cluster: leading
 * badge(s) → conventional label → review-profile/source badge → author. Right:
 * relative time, then any surface-specific actions. Centralizing it keeps author
 * + timestamp + badge styling identical everywhere (they used to be hand-rolled
 * three different ways).
 */
export const CommentMeta: React.FC<CommentMetaProps> = ({
  leading,
  conventionalLabel,
  decorations,
  reviewProfileLabel,
  source,
  author,
  createdAt,
}) => (
  <div className="review-comment-header">
    <div className="flex min-w-0 items-center gap-1.5">
      {leading}
      {hasText(conventionalLabel) && (
        <ConventionalLabelBadge
          label={conventionalLabel}
          decorations={decorations}
        />
      )}
      {(() => {
        if (hasText(reviewProfileLabel)) {
          return (
            <span className="bg-accent/10 text-accent/90 max-w-[140px] truncate rounded px-1.5 py-0.5 text-[9px] tracking-wider uppercase">
              {reviewProfileLabel}
            </span>
          );
        }

        if (hasText(source)) {
          return (
            <span className="bg-muted text-muted-foreground/80 max-w-[140px] truncate rounded px-1.5 py-0.5 text-[9px] tracking-wider uppercase">
              {source}
            </span>
          );
        }

        return null;
      })()}
      {hasText(author) && (
        <span
          className={`max-w-[120px] truncate text-[10px] ${
            isCurrentUser(author)
              ? "text-muted-foreground/50"
              : "text-muted-foreground/70"
          }`}
        >
          {author}
          {isCurrentUser(author) && " (me)"}
        </span>
      )}
    </div>
    {createdAt !== null && createdAt !== undefined && (
      <span className="text-muted-foreground/50 ml-auto flex-none text-[10px]">
        {formatRelativeTime(createdAt)}
      </span>
    )}
  </div>
);
