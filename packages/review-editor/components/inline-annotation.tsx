import type { DiffAnnotationMetadata } from "@plannotator/ui/types";
import { SEVERITY_STYLES } from "@plannotator/ui/types";
import React from "react";

import {
  discussionIdFromMarker,
  useReviewDiscussions,
} from "../hooks/use-review-discussions";
import { hasText } from "../utils/values";
import { CommentActions } from "./comment-actions";
import { CommentMeta } from "./comment-meta";
import { DiscussionMarkdown } from "./discussion-response";
import { ReviewDiscussionThread } from "./review-discussion-thread";
import { SelectableCard } from "./selectable-card";
import { SuggestionBlock } from "./suggestion-block";

interface InlineAnnotationProps {
  metadata: DiffAnnotationMetadata;
  language?: string | undefined;
  isSelected?: boolean | undefined;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}

/** Renders a single annotation comment inside the diff view */
export const InlineAnnotation: React.FC<InlineAnnotationProps> = ({
  metadata,
  language,
  isSelected = false,
  onSelect,
  onEdit,
  onDelete,
}) => {
  const discussions = useReviewDiscussions();
  const threadId = discussionIdFromMarker(metadata.annotationId);
  if (hasText(threadId)) {
    const thread = discussions?.threads.find(
      (candidate) => candidate.id === threadId
    );
    return thread ? <ReviewDiscussionThread thread={thread} /> : null;
  }
  const severity = metadata.severity
    ? SEVERITY_STYLES[metadata.severity]
    : null;

  return (
    <SelectableCard
      actionLabel="Select comment"
      className={`review-comment group${isSelected ? " is-selected" : ""}`}
      data-annotation-id={metadata.annotationId}
      onClick={() => {
        onSelect(metadata.annotationId);
      }}
    >
      <CommentMeta
        leading={
          severity && (
            <span
              className={`h-2 w-2 flex-shrink-0 rounded-full ${severity.dot}`}
              title={severity.label}
            />
          )
        }
        conventionalLabel={metadata.conventionalLabel}
        decorations={metadata.decorations}
        reviewProfileLabel={metadata.reviewProfileLabel}
        source={metadata.source}
        author={metadata.author}
        createdAt={metadata.createdAt}
      />
      {hasText(metadata.text) && <DiscussionMarkdown text={metadata.text} />}
      {hasText(metadata.reasoning) && (
        <div className="review-comment-reasoning text-muted-foreground/60 mt-1.5 text-[11px] leading-relaxed">
          {metadata.reasoning}
        </div>
      )}
      {hasText(metadata.suggestedCode) && (
        <div className="mt-2">
          <SuggestionBlock
            code={metadata.suggestedCode}
            originalCode={metadata.originalCode}
            language={language}
          />
        </div>
      )}
      <CommentActions
        onEdit={() => {
          onEdit(metadata.annotationId);
        }}
        copyText={metadata.copyText}
        onDelete={() => {
          onDelete(metadata.annotationId);
        }}
      />
    </SelectableCard>
  );
};
