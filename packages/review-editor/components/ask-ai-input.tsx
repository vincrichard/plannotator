import { SparklesIcon } from "@plannotator/ui/components/sparkles-icon";
import { submitHint } from "@plannotator/ui/utils/platform";
import React, { useState } from "react";

import type { AIChatEntry } from "../hooks/use-ai-chat";
import { useReviewDiscussions } from "../hooks/use-review-discussions";
import { formatLineRange } from "../utils/format-line-range";
import { runAsync } from "../utils/values";
import { QuestionMarkIcon } from "./question-mark-icon";

interface AskAIInputProps {
  lineStart: number;
  lineEnd: number;
  onSubmit: (question: string) => undefined | Promise<boolean | undefined>;
  onCancel: () => void;
  isLoading: boolean;
  /** Pre-filled text from the comment textarea */
  initialText?: string;
  onQuestionChange?: (text: string) => void;
  /** AI messages that overlap the current line selection */
  aiHistory: AIChatEntry[];
  onViewResponse?: (questionId: string) => void;
  /** Toggle back to comment mode */
  onSwitchToComment?: () => void;
  /** Props to make the header a drag handle */
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement> & {
    style?: React.CSSProperties;
  };
}

export const AskAIInput: React.FC<AskAIInputProps> = ({
  lineStart,
  lineEnd,
  onSubmit,
  onCancel,
  isLoading,
  initialText = "",
  onQuestionChange,
  aiHistory,
  onViewResponse,
  onSwitchToComment,
  dragHandleProps,
}) => {
  const discussions = useReviewDiscussions();
  const AskIcon =
    discussions?.supported === true ? QuestionMarkIcon : SparklesIcon;
  const askLabel = discussions?.supported === true ? "Ask agent" : "Ask AI";
  const [localQuestion, setLocalQuestion] = useState(initialText);
  const question = onQuestionChange ? initialText : localQuestion;
  const setQuestion = onQuestionChange ?? setLocalQuestion;

  const handleSubmit = async () => {
    if (!question.trim() || isLoading) {
      return;
    }
    if ((await onSubmit(question.trim())) === false) {
      return;
    }
    setQuestion("");
  };

  return (
    <div className="w-80 max-w-full">
      <div
        className="mb-2 flex items-center justify-between"
        {...dragHandleProps}
      >
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <AskIcon className="text-primary h-3 w-3" />
          {askLabel} · {formatLineRange(lineStart, lineEnd)}
        </span>
        <button
          aria-label="Close"
          type="button"
          onClick={onCancel}
          className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
          title="Close"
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
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>

      <textarea
        value={question}
        onChange={(e) => {
          setQuestion(e.target.value);
        }}
        placeholder="Ask about this code..."
        className="bg-muted focus:ring-primary/50 w-full resize-none rounded-lg px-3 py-2 text-xs focus:ring-1 focus:outline-none"
        rows={2}
        autoFocus
        disabled={isLoading}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            onCancel();
          } else if (
            e.key === "Enter" &&
            (e.metaKey || e.ctrlKey) &&
            !e.nativeEvent.isComposing
          ) {
            void handleSubmit();
          }
        }}
      />

      <div className="mt-2 flex items-center gap-2">
        {/* Comment toggle — left side, mirrors Ask AI position in comment mode */}
        {onSwitchToComment && (
          <button
            type="button"
            onClick={onSwitchToComment}
            className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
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
            Comment
          </button>
        )}

        {/* Ask button — right side */}
        <button
          type="button"
          onClick={runAsync(handleSubmit)}
          disabled={!question.trim() || isLoading}
          className="review-toolbar-btn primary ml-auto flex items-center gap-1 disabled:cursor-not-allowed disabled:opacity-50"
          title={`Ask (${submitHint})`}
        >
          {isLoading ? (
            <>
              <span className="ai-streaming-cursor" />
              Asking...
            </>
          ) : (
            <>
              <AskIcon className="h-3 w-3" />
              Ask
            </>
          )}
        </button>
      </div>

      {/* Previous AI questions on these lines */}
      {aiHistory.length > 0 && (
        <div className="border-border/30 mt-2 max-h-40 space-y-1.5 overflow-y-auto border-t pt-2">
          {aiHistory.map(({ question: q, response: r }) => (
            <button
              type="button"
              key={q.id}
              onClick={() => onViewResponse?.(q.id)}
              className="border-border/50 hover:border-primary/30 hover:bg-primary/5 w-full rounded border p-1.5 text-left transition-colors"
            >
              <p className="text-muted-foreground truncate text-[10px]">
                {q.prompt}
              </p>
              {r.text && (
                <p className="text-foreground/60 mt-0.5 truncate text-[10px]">
                  {r.text.slice(0, 80)}
                </p>
              )}
              {r.isStreaming && (
                <span
                  className="ai-streaming-cursor ml-0.5 inline-block"
                  style={{ width: "0.25rem", height: "0.5rem" }}
                />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
