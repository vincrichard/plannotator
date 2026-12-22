import { SparklesIcon } from "@plannotator/ui/components/sparkles-icon";
import { useDraggable } from "@plannotator/ui/hooks/use-draggable";
import {
  hasPrimaryCoarsePointer,
  useVisibleViewportBounds,
} from "@plannotator/ui/hooks/use-viewport-environment";
import type { VisibleViewportBounds } from "@plannotator/ui/hooks/use-viewport-environment";
import type {
  ConventionalLabel,
  ConventionalDecoration,
} from "@plannotator/ui/types";
import React, { useMemo, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { AIChatEntry } from "../hooks/use-ai-chat";
import type { ToolbarState } from "../hooks/use-annotation-toolbar";
import { useOnChange } from "../hooks/use-on-change";
import { useReviewDiscussions } from "../hooks/use-review-discussions";
import { useTabIndent } from "../hooks/use-tab-indent";
import {
  formatLineRange,
  formatTokenContext,
} from "../utils/format-line-range";
import { withCleanup, hasText } from "../utils/values";
import { AskAIInput } from "./ask-ai-input";
import { ConventionalLabelPicker } from "./conventional-label-picker";
import type { LabelDef } from "./conventional-label-picker";
import { QuestionMarkIcon } from "./question-mark-icon";

interface AnnotationToolbarProps {
  toolbarState: ToolbarState;
  toolbarRef: React.RefObject<HTMLDivElement | null>;
  commentText: string;
  setCommentText: (text: string) => void;
  suggestedCode: string;
  setSuggestedCode: React.Dispatch<React.SetStateAction<string>>;
  showSuggestedCode: boolean;
  setShowSuggestedCode: (show: boolean) => void;
  selectedOriginalCode?: string | undefined;
  isEditing?: boolean | undefined;
  askAIMode: boolean;
  setAskAIMode: (show: boolean) => void;
  setShowCodeModal: (show: boolean) => void;
  setShowCommentModal: (show: boolean) => void;
  onSubmit: () => void;
  onDismiss: () => void;
  onCancel: () => void;
  // Conventional Comments
  conventionalCommentsEnabled: boolean;
  conventionalLabel: ConventionalLabel | null;
  onConventionalLabelChange: (label: ConventionalLabel | null) => void;
  decorations: ConventionalDecoration[];
  onDecorationsChange: (decorations: ConventionalDecoration[]) => void;
  enabledLabels?: LabelDef[] | undefined;
  // AI props
  aiAvailable?: boolean | undefined;
  onAskAI?:
    | ((question: string) => undefined | Promise<boolean | undefined>)
    | undefined;
  isAILoading?: boolean | undefined;
  onViewAIResponse?: ((questionId?: string) => void) | undefined;
  /** AI messages that overlap the current line selection */
  aiHistoryMessages?: AIChatEntry[] | undefined;
}

// The 338px border box contains the 320px composer, padding, and border.
const TOOLBAR_MAX_WIDTH = 338;
// Gap between the anchor and the toolbar's near edge when it flips above.
const TOOLBAR_ANCHOR_GAP = 10;
// Stand-in for the first render only, before the real height is measured.
const TOOLBAR_ESTIMATED_HEIGHT = 200;

interface ToolbarVerticalPlacement {
  top: number;
  maxHeight: number;
}

/**
 * Keeps the WHOLE toolbar — submit row included — inside the visible viewport.
 *
 * `anchorTop` is the toolbar's top when it sits below the anchor. When that
 * would push its bottom past the viewport (a selection on the last lines of a
 * file), the toolbar flips above the anchor instead of sliding up, so the
 * submit button stays on screen without scrolling (#1424). A toolbar taller
 * than the viewport has nowhere to go: it is pinned to the top edge and scrolls
 * internally, which is the only case where `maxHeight` actually binds.
 */
const computeToolbarVerticalPlacement = (
  anchorTop: number,
  height: number | null,
  bounds: VisibleViewportBounds,
  { flip = false }: { flip?: boolean } = {}
): ToolbarVerticalPlacement => {
  if (height !== null && height > bounds.height) {
    return { top: bounds.top, maxHeight: bounds.height };
  }

  const measured = height ?? TOOLBAR_ESTIMATED_HEIGHT;
  const preferred =
    flip && anchorTop + measured > bounds.bottom
      ? anchorTop - TOOLBAR_ANCHOR_GAP - measured
      : anchorTop;

  return {
    top: Math.max(bounds.top, Math.min(preferred, bounds.bottom - measured)),
    maxHeight: bounds.height,
  };
};

/** Floating comment input form that appears after line selection */
const emptyAiHistoryMessages: never[] = [];
export const AnnotationToolbar: React.FC<AnnotationToolbarProps> = ({
  toolbarState,
  toolbarRef,
  commentText,
  setCommentText,
  suggestedCode,
  setSuggestedCode,
  showSuggestedCode,
  setShowSuggestedCode,
  selectedOriginalCode,
  isEditing = false,
  askAIMode,
  setAskAIMode,
  setShowCodeModal,
  setShowCommentModal,
  onSubmit,
  onDismiss,
  onCancel,
  conventionalCommentsEnabled,
  conventionalLabel,
  onConventionalLabelChange,
  decorations,
  onDecorationsChange,
  enabledLabels,
  aiAvailable = false,
  onAskAI,
  isAILoading = false,
  onViewAIResponse,
  aiHistoryMessages = emptyAiHistoryMessages,
}) => {
  const discussions = useReviewDiscussions();
  const AskIcon =
    discussions?.supported === true ? QuestionMarkIcon : SparklesIcon;
  const askLabel = discussions?.supported === true ? "Ask agent" : "Ask AI";
  const coarsePointer = hasPrimaryCoarsePointer();
  const visibleBounds = useVisibleViewportBounds(coarsePointer ? 16 : 0);
  const toolbarWidth = Math.min(TOOLBAR_MAX_WIDTH, visibleBounds.width);
  const horizontalInset = toolbarWidth / 2;
  const suggestedCodeRef = useRef<HTMLTextAreaElement>(null);
  const [toolbarHeight, setToolbarHeight] = useState<number | null>(null);
  const handleTabIndent = useTabIndent(setSuggestedCode);
  const {
    dragPosition,
    dragHandleProps,

    reset: resetDrag,
  } = useDraggable(toolbarRef);

  // The clamp below needs the real box height, not a guess: a fixed reserve let
  // the expanded suggested-code section push the submit row past the viewport
  // bottom. Measured after every commit because the height changes with the
  // suggested-code toggle, Ask AI history, and a manual textarea resize;
  // setState bails out whenever the measurement is unchanged.
  // scrollHeight is the UNCLAMPED content height, so a maxHeight this effect
  // already applied can never feed back into the next measurement.
  const measureToolbar = () => {
    const element = toolbarRef.current;
    if (!element) {
      return;
    }
    const measured = Math.max(element.scrollHeight, element.offsetHeight);
    setToolbarHeight((previous) =>
      previous === measured ? previous : measured
    );
  };
  useLayoutEffect(measureToolbar);

  // Dragged toolbars keep the user's chosen position (clamped into bounds);
  // anchored ones also flip above the anchor when they would not fit below.
  const placement = computeToolbarVerticalPlacement(
    dragPosition ? dragPosition.top : toolbarState.position.top,
    toolbarHeight,
    visibleBounds,
    { flip: !dragPosition }
  );

  // Reset drag when toolbar reopens for a new selection
  useOnChange(
    useMemo(
      () => [
        toolbarState.range.start,
        toolbarState.range.end,
        toolbarState.range.side,
        resetDrag,
      ],
      [
        toolbarState.range.start,
        toolbarState.range.end,
        toolbarState.range.side,
        resetDrag,
      ]
    ),
    () => {
      resetDrag();
    }
  );

  const [sendingQuestion, setSendingQuestion] = useState(false);
  const handleAskAISubmit = async (question: string) => {
    setSendingQuestion(true);
    return await withCleanup(
      async () => {
        const sent = await onAskAI?.(question);
        if (sent === false) {
          return false;
        }
        setCommentText("");
        if (discussions?.supported === true) {
          onCancel();
        } else {
          setAskAIMode(true);
        }
        return true;
      },
      () => {
        setSendingQuestion(false);
      }
    );
  };
  const handleAskAIClick = () => {
    if (commentText.trim()) {
      void handleAskAISubmit(commentText.trim());
    } else {
      setAskAIMode(true);
    }
  };

  const handleAskAIClose = () => {
    setAskAIMode(false);
    // close the whole toolbar
    onCancel();
  };

  const renderAskAIInput = () => (
    <div
      ref={toolbarRef}
      className="review-toolbar"
      style={
        dragPosition
          ? {
              position: "fixed",
              top: placement.top,
              left: dragPosition.left,
              width: toolbarWidth,
              boxSizing: "border-box",
              zIndex: 1000,
              maxHeight: placement.maxHeight,
              overflowY: "auto",
            }
          : {
              position: "fixed",
              top: placement.top,
              left: Math.max(
                visibleBounds.left + horizontalInset,
                Math.min(
                  toolbarState.position.left,
                  visibleBounds.right - horizontalInset
                )
              ),
              transform: "translateX(-50%)",
              width: toolbarWidth,
              boxSizing: "border-box",
              zIndex: 1000,
              maxHeight: placement.maxHeight,
              overflowY: "auto",
            }
      }
    >
      {discussions?.supported === true && hasText(discussions.error) && (
        <p role="alert" className="text-destructive mb-2 text-xs">
          {discussions.error}
        </p>
      )}
      {askAIMode ? (
        <AskAIInput
          lineStart={toolbarState.range.start}
          lineEnd={toolbarState.range.end}
          initialText={commentText}
          onQuestionChange={setCommentText}
          onSubmit={handleAskAISubmit}
          onCancel={handleAskAIClose}
          isLoading={isAILoading || sendingQuestion}
          aiHistory={aiHistoryMessages}
          {...(onViewAIResponse === undefined
            ? {}
            : { onViewResponse: onViewAIResponse })}
          onSwitchToComment={() => {
            setAskAIMode(false);
          }}
          dragHandleProps={dragHandleProps}
        />
      ) : (
        <div
          className="flex w-80 max-w-full flex-col"
          style={{ width: Math.min(320, visibleBounds.width) }}
        >
          <div
            className="mb-2 flex items-center justify-between"
            {...dragHandleProps}
          >
            <span className="text-muted-foreground text-xs">
              {(() => {
                if (isEditing) {
                  return "Edit annotation";
                }

                if (toolbarState.tokenSelection) {
                  return formatTokenContext(toolbarState.tokenSelection);
                }

                return formatLineRange(
                  toolbarState.range.start,
                  toolbarState.range.end
                );
              })()}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setShowCommentModal(true);
                }}
                className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
                title="Expand comment"
                aria-label="Expand comment"
              >
                <ExpandIcon />
              </button>
              <button
                aria-label="Cancel"
                type="button"
                onClick={onCancel}
                className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
                title="Cancel"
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
          </div>

          {conventionalCommentsEnabled && (
            <ConventionalLabelPicker
              selected={conventionalLabel}
              decorations={decorations}
              onSelect={onConventionalLabelChange}
              onDecorationsChange={onDecorationsChange}
              {...(enabledLabels === undefined ? {} : { enabledLabels })}
            />
          )}

          <textarea
            data-pn-mobile-editable="true"
            value={commentText}
            onChange={(e) => {
              setCommentText(e.target.value);
            }}
            placeholder="Leave feedback..."
            className="bg-muted focus:ring-primary/50 placeholder:text-muted-foreground max-h-[calc(var(--pn-viewport-height,100vh)-16rem)] min-h-[4.5rem] w-full resize-y rounded-lg border-0 px-3 py-2 text-xs leading-6 focus:ring-1 focus:outline-none"
            rows={3}
            autoFocus={!coarsePointer}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                onDismiss();
              } else if (
                e.key === "Enter" &&
                (e.metaKey || e.ctrlKey) &&
                !e.nativeEvent.isComposing
              ) {
                onSubmit();
              }
            }}
          />

          {/* Optional suggested code section */}
          {showSuggestedCode ? (
            <div className="mt-2">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-muted-foreground text-[10px]">
                  Suggested code
                </span>
                <button
                  aria-label="Expand editor"
                  type="button"
                  onClick={() => {
                    setShowCodeModal(true);
                  }}
                  className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-0.5 transition-colors"
                  title="Expand editor"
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
                      d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5"
                    />
                  </svg>
                </button>
              </div>
              <textarea
                ref={suggestedCodeRef}
                value={suggestedCode}
                onChange={(e) => {
                  setSuggestedCode(e.target.value);
                }}
                placeholder="Enter code suggestion..."
                className="suggested-code-input"
                rows={4}
                autoFocus={!coarsePointer}
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === "Tab") {
                    handleTabIndent(e);
                  } else if (
                    e.key === "Enter" &&
                    (e.metaKey || e.ctrlKey) &&
                    !e.nativeEvent.isComposing
                  ) {
                    onSubmit();
                  }
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setShowSuggestedCode(true);

                const prefill = !suggestedCode && selectedOriginalCode;
                if (
                  prefill !== false &&
                  prefill !== undefined &&
                  prefill.length > 0
                ) {
                  setSuggestedCode(selectedOriginalCode);

                  // Focus at the end of the textarea
                  requestAnimationFrame(() => {
                    const ta = suggestedCodeRef.current;
                    if (ta) {
                      ta.setSelectionRange(ta.value.length, ta.value.length);
                    }
                  });
                }
              }}
              className="text-muted-foreground hover:text-foreground mt-2 flex items-center gap-1 text-xs transition-colors"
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
                  d="M12 4v16m8-8H4"
                />
              </svg>
              Add suggested code
            </button>
          )}

          <div className="mt-3 flex items-center gap-2">
            {/* Ask AI button — left side */}
            {aiAvailable && !isEditing && (
              <button
                type="button"
                onClick={handleAskAIClick}
                className="text-muted-foreground hover:text-primary flex items-center gap-1 text-xs transition-colors"
                title={
                  commentText.trim()
                    ? `${askLabel} this question`
                    : `Switch to ${askLabel} mode`
                }
              >
                <AskIcon className="h-3 w-3" />
                {askLabel}
                {aiHistoryMessages.length > 0 && (
                  <span className="bg-muted rounded px-1 py-0.5 font-mono text-[9px]">
                    {aiHistoryMessages.length}
                  </span>
                )}
              </button>
            )}

            {/* Add Comment button — right side */}
            <button
              type="button"
              onClick={onSubmit}
              disabled={!commentText.trim() && !suggestedCode.trim()}
              className="review-toolbar-btn primary ml-auto disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isEditing ? "Update" : "Add Comment"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
  const content = renderAskAIInput();

  if (typeof document === "undefined") {
    return content;
  }

  return createPortal(content, document.body);
};

const ExpandIcon = () => (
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
      d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5"
    />
  </svg>
);
