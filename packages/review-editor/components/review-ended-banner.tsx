import React from "react";

import { getPendingReviewDrafts } from "../hooks/use-annotation-toolbar";
import { useReviewDiscussions } from "../hooks/use-review-discussions";
import { hasText } from "../utils/values";

export const ReviewEndedBanner = () => {
  const discussions = useReviewDiscussions();
  if (!hasText(discussions?.connectionError)) {
    return null;
  }
  const download = () => {
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            {
              questions: discussions.failedQuestions,
              followUps: discussions.drafts,
              composers: getPendingReviewDrafts(),
            },
            null,
            2
          ),
        ],
        { type: "application/json" }
      )
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "unsent-review-questions.json";
    link.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  };
  return (
    <div
      role="alert"
      className="bg-background border-destructive fixed inset-x-0 bottom-0 z-[3000] flex items-center gap-3 border-t p-3 text-sm"
    >
      <span>{discussions.connectionError}</span>
      <button
        type="button"
        className="review-toolbar-btn flex-shrink-0"
        onClick={download}
      >
        Download saved questions
      </button>
    </div>
  );
};
