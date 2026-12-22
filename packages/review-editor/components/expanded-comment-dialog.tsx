import { Dialog } from "@base-ui/react/dialog";
import { SparklesIcon } from "@plannotator/ui/components/sparkles-icon";
import { useReviewAnnotationToolbarShortcuts } from "@plannotator/ui/shortcuts";
import React, { useRef, useState } from "react";

import { useReviewDiscussions } from "../hooks/use-review-discussions";
import { withCleanup, runAsync, hasText } from "../utils/values";
import { QuestionMarkIcon } from "./question-mark-icon";

interface ExpandedCommentDialogProps {
  title: string;
  commentText: string;
  setCommentText: (text: string) => void;
  isEditing: boolean;
  canSubmit: boolean;
  aiAvailable?: boolean;
  onAskAI?: (question: string) => undefined | Promise<boolean | undefined>;
  onSubmit: () => void;
  onCollapse: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  autoFocus?: boolean;
  collapsible?: boolean;
  onEditSuggestion?: () => void;
  hasSuggestedCode?: boolean;
}

export const ExpandedCommentDialog: React.FC<ExpandedCommentDialogProps> = ({
  title,
  commentText,
  setCommentText,
  isEditing,
  canSubmit,
  aiAvailable = false,
  onAskAI,
  onSubmit,
  onCollapse,
  onCancel,
  onDelete,
  autoFocus = true,
  collapsible = true,
  onEditSuggestion,
  hasSuggestedCode = false,
}) => {
  const discussions = useReviewDiscussions();
  const AskIcon =
    discussions?.supported === true ? QuestionMarkIcon : SparklesIcon;
  const askLabel = discussions?.supported === true ? "Ask agent" : "Ask AI";
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropPressed = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [sendingQuestion, setSendingQuestion] = useState(false);
  const askAIEnabled =
    !sendingQuestion &&
    aiAvailable &&
    !!onAskAI &&
    commentText.trim().length > 0;
  const submitLabel = isEditing ? "Update" : "Add Comment";

  useReviewAnnotationToolbarShortcuts({
    target: "document",
    handlers: {
      submitComment: {
        when: (event) =>
          canSubmit &&
          !event.isComposing &&
          event.target instanceof Node &&
          !(dialogRef.current?.contains(event.target) !== true),
        handle: (event) => {
          event.preventDefault();
          event.stopPropagation();
          onSubmit();
        },
      },
      cancel: {
        when: (event) =>
          event.target instanceof Node &&
          !(dialogRef.current?.contains(event.target) !== true),
        handle: (event) => {
          event.preventDefault();
          event.stopPropagation();
          onCollapse();
        },
      },
    },
  });

  const handleAskAI = async () => {
    if (!askAIEnabled) {
      return;
    }
    setSendingQuestion(true);
    await withCleanup(
      async () => {
        await onAskAI?.(commentText.trim());
      },
      () => {
        setSendingQuestion(false);
      }
    );
  };

  const renderDialogRoot = () => (
    <Dialog.Root
      open
      onOpenChange={(open, details) => {
        // A gutter touch opens on pointerup; its trailing click can hit the new backdrop.
        if (
          !open &&
          details.reason === "outside-press" &&
          !backdropPressed.current
        ) {
          details.cancel();
          return;
        }
        if (!open) {
          onCollapse();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop
          onPointerDown={() => {
            backdropPressed.current = true;
          }}
          className="bg-background/80 fixed inset-0 z-[1999] backdrop-blur-sm"
        />
        <div className="pn-visible-viewport-overlay pointer-events-none z-[2000] flex items-center justify-center">
          <Dialog.Popup
            ref={dialogRef}
            aria-modal="true"
            initialFocus={
              autoFocus
                ? () => {
                    const textarea = textareaRef.current;
                    if (textarea) {
                      textarea.selectionEnd = textarea.value.length;
                      textarea.selectionStart = textarea.selectionEnd;
                    }
                    return textarea;
                  }
                : false
            }
            finalFocus={false}
            className="pn-responsive-composer-dialog pn-review-composer-dialog bg-popover border-border pointer-events-auto relative flex flex-col overflow-hidden rounded-xl border shadow-2xl"
          >
            {discussions?.supported === true && hasText(discussions.error) && (
              <p role="alert" className="text-destructive px-4 pt-3 text-xs">
                {discussions.error}
              </p>
            )}
            <div className="border-border/50 flex shrink-0 items-center justify-between border-b px-4 py-3">
              <Dialog.Title className="text-muted-foreground truncate text-xs font-normal">
                {title}
              </Dialog.Title>
              <div className="flex items-center gap-1">
                {collapsible && (
                  <button
                    type="button"
                    onClick={onCollapse}
                    className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
                    title="Collapse"
                    aria-label="Collapse expanded comment"
                  >
                    <CollapseIcon />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCancel}
                  className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
                  title="Close"
                  aria-label="Close expanded comment"
                >
                  <CloseIcon />
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 px-4 py-3">
              <textarea
                data-pn-mobile-editable="true"
                ref={textareaRef}
                value={commentText}
                onChange={(event) => {
                  setCommentText(event.target.value);
                }}
                placeholder="Leave feedback..."
                className="bg-muted placeholder:text-muted-foreground h-full max-h-full min-h-0 w-full resize-y rounded-lg border-0 px-3 py-2 text-sm leading-relaxed focus:outline-none"
              />
            </div>

            <div className="border-border/50 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                {isEditing && onDelete && (
                  <button
                    type="button"
                    onClick={onDelete}
                    className="review-toolbar-btn text-destructive"
                  >
                    Delete annotation
                  </button>
                )}
                {aiAvailable && (
                  <button
                    type="button"
                    onClick={runAsync(handleAskAI)}
                    disabled={!askAIEnabled}
                    className="text-muted-foreground hover:text-primary inline-flex items-center gap-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                    title={
                      askAIEnabled
                        ? `${askLabel} this question`
                        : `Type a question to ${askLabel.toLowerCase()}`
                    }
                  >
                    <AskIcon className="h-3 w-3" />
                    {askLabel}
                  </button>
                )}
                {onEditSuggestion && (
                  <button
                    type="button"
                    onClick={onEditSuggestion}
                    className="text-muted-foreground hover:text-foreground text-xs transition-colors"
                  >
                    {hasSuggestedCode ? "Edit suggestion" : "Suggest code"}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {isEditing && (
                  <button
                    type="button"
                    onClick={onCancel}
                    className="review-toolbar-btn"
                  >
                    Cancel
                  </button>
                )}
                {collapsible && (
                  <button
                    type="button"
                    onClick={onCollapse}
                    className="review-toolbar-btn"
                  >
                    Collapse
                  </button>
                )}
                <button
                  type="button"
                  onClick={onSubmit}
                  disabled={!canSubmit}
                  className="review-toolbar-btn primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitLabel}
                </button>
              </div>
            </div>
          </Dialog.Popup>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
  return renderDialogRoot();
};

const CollapseIcon = () => (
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
      d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25"
    />
  </svg>
);

const CloseIcon = () => (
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
);
