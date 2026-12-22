import type { DiffTokenEventBaseProps } from "@pierre/diffs";
import { useConfigValue } from "@plannotator/ui/config";
import type {
  CodeAnnotation,
  CodeAnnotationType,
  ConventionalDecoration,
  ConventionalLabel,
  SelectedLineRange,
  TokenAnnotationMeta,
} from "@plannotator/ui/types";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
} from "react";

import type { AIChatEntry } from "../hooks/use-ai-chat";
import { useAnnotationToolbar } from "../hooks/use-annotation-toolbar";
import { useReviewDiscussions } from "../hooks/use-review-discussions";
import {
  formatLineRange,
  formatTokenContext,
} from "../utils/format-line-range";
import { hasText } from "../utils/values";
import { AnnotationToolbar } from "./annotation-toolbar";
import { getEnabledLabels } from "./conventional-label-picker";
import { ExpandedCommentDialog } from "./expanded-comment-dialog";
import { SuggestionModal } from "./suggestion-modal";

export interface ToolbarHostHandle {
  handleLineSelectionEnd: (range: SelectedLineRange | null) => void;
  openLineAnnotation: (range: SelectedLineRange) => void;
  handleTokenClick: (props: DiffTokenEventBaseProps, event: MouseEvent) => void;
  startEdit: (annotation: CodeAnnotation) => void;
}

interface ToolbarHostProps {
  patch: string;
  filePath: string;
  /** See `fileOccurrences`. */
  fileOccurrence?: number | undefined;
  isFocused: boolean;
  onLineSelection: (range: SelectedLineRange | null) => void;
  onAddAnnotation: (
    type: CodeAnnotationType,
    text?: string,
    suggestedCode?: string,
    originalCode?: string,
    conventionalLabel?: ConventionalLabel,
    decorations?: ConventionalDecoration[],
    tokenMeta?: TokenAnnotationMeta
  ) => void;
  onEditAnnotation: (
    id: string,
    text?: string,
    suggestedCode?: string,
    originalCode?: string,
    conventionalLabel?: ConventionalLabel | null,
    decorations?: ConventionalDecoration[]
  ) => void;
  onDeleteAnnotation?: ((id: string) => void) | undefined;
  // AI props (optional — DiffViewer and external source-selection bridges wire these)
  aiAvailable?: boolean | undefined;
  onAskAI?:
    | ((question: string) => undefined | Promise<boolean | undefined>)
    | undefined;
  isAILoading?: boolean | undefined;
  onViewAIResponse?: ((questionId?: string) => void) | undefined;
  aiHistoryMessages?: AIChatEntry[] | undefined;
}

/**
 * Owns `useAnnotationToolbar` so per-keystroke state changes don't re-render
 * the parent diff list. Parents talk to it through the imperative handle.
 */
export const ToolbarHost = forwardRef<ToolbarHostHandle, ToolbarHostProps>(
  (
    {
      patch,
      filePath,
      fileOccurrence,
      isFocused,
      onLineSelection,
      onAddAnnotation,
      onEditAnnotation,
      onDeleteAnnotation,
      aiAvailable,
      onAskAI,
      isAILoading,
      onViewAIResponse,
      aiHistoryMessages,
    },
    ref
  ) => {
    const discussions = useReviewDiscussions();
    const toolbar = useAnnotationToolbar({
      patch,
      filePath,
      ...(fileOccurrence === undefined ? {} : { fileOccurrence }),
      isFocused,
      onLineSelection,
      onAddAnnotation,
      onEditAnnotation,
    });

    const conventionalCommentsEnabled = useConfigValue("conventionalComments");
    const conventionalLabelsJson = useConfigValue("conventionalLabels");
    const enabledLabels = useMemo(
      () => getEnabledLabels(conventionalLabelsJson),
      [conventionalLabelsJson]
    );

    // Replaces the parent's `onMouseMove={toolbar.handleMouseMove}` on its scroll
    // container — the hook only stashes clientX/Y for toolbar placement, so a
    // window-level listener is functionally equivalent for that purpose.
    const { handleMouseMove } = toolbar;
    useEffect(() => {
      window.addEventListener("mousemove", handleMouseMove);
      return () => {
        window.removeEventListener("mousemove", handleMouseMove);
      };
    }, [handleMouseMove]);

    useImperativeHandle(
      ref,
      () => ({
        handleLineSelectionEnd: toolbar.handleLineSelectionEnd,
        openLineAnnotation: toolbar.openLineAnnotation,
        handleTokenClick: toolbar.handleTokenClick,
        startEdit: toolbar.startEdit,
      }),
      [
        toolbar.handleLineSelectionEnd,
        toolbar.openLineAnnotation,
        toolbar.handleTokenClick,
        toolbar.startEdit,
      ]
    );

    const toolbarSetShowCodeModal = toolbar.setShowCodeModal;
    const handleCloseCodeModal = useCallback(() => {
      toolbarSetShowCodeModal(false);
    }, [toolbarSetShowCodeModal]);
    const toolbarSetShowCommentModal = toolbar.setShowCommentModal;
    const toolbarHandleDismiss = toolbar.handleDismiss;
    const toolbarExpandedComposerRequired = toolbar.expandedComposerRequired;
    const handleCollapseCommentModal = useCallback(() => {
      if (toolbarExpandedComposerRequired) {
        toolbarHandleDismiss();
        return;
      }
      toolbarSetShowCommentModal(false);
    }, [
      toolbarExpandedComposerRequired,
      toolbarHandleDismiss,
      toolbarSetShowCommentModal,
    ]);
    const toolbarHandleCancel = toolbar.handleCancel;
    const handleCancelCommentModal = useCallback(() => {
      toolbarSetShowCommentModal(false);
      toolbarHandleCancel();
    }, [toolbarHandleCancel, toolbarSetShowCommentModal]);
    const toolbarSetSuggestedCode = toolbar.setSuggestedCode;
    const toolbarSelectedOriginalCode = toolbar.selectedOriginalCode;
    const toolbarSuggestedCode = toolbar.suggestedCode;
    const handleEditSuggestion = useCallback(() => {
      if (!toolbarSuggestedCode && toolbarSelectedOriginalCode) {
        toolbarSetSuggestedCode(toolbarSelectedOriginalCode);
      }
      toolbarSetShowCommentModal(false);
      toolbarSetShowCodeModal(true);
    }, [
      toolbarSelectedOriginalCode,
      toolbarSetShowCodeModal,
      toolbarSetShowCommentModal,
      toolbarSetSuggestedCode,
      toolbarSuggestedCode,
    ]);
    const toolbarSetAskAIMode = toolbar.setAskAIMode;
    const toolbarSetCommentText = toolbar.setCommentText;
    const handleExpandedAskAI = useCallback(
      async (question: string) => {
        const result = await onAskAI?.(question);
        if (onAskAI && result !== false) {
          toolbarSetCommentText("");
          if (discussions?.supported === true) {
            toolbarHandleCancel();
          }
          toolbarSetAskAIMode(true);
          toolbarSetShowCommentModal(false);
        }
        return result === false ? false : undefined;
      },
      [
        onAskAI,
        toolbarSetAskAIMode,
        toolbarSetCommentText,
        toolbarSetShowCommentModal,
        discussions?.supported,
        toolbarHandleCancel,
      ]
    );

    const { toolbarState, editingAnnotationId } = toolbar;
    const expandedCommentTitle = useMemo(() => {
      if (!toolbarState) {
        return "Comment";
      }
      if (hasText(editingAnnotationId)) {
        return "Edit annotation";
      }
      if (toolbarState.tokenSelection) {
        return formatTokenContext(toolbarState.tokenSelection);
      }
      return formatLineRange(toolbarState.range.start, toolbarState.range.end);
    }, [editingAnnotationId, toolbarState]);

    const canSubmitAnnotation =
      toolbar.commentText.trim().length > 0 ||
      toolbar.suggestedCode.trim().length > 0;

    return (
      <>
        {toolbar.toolbarState &&
          !toolbar.showCodeModal &&
          !toolbar.showCommentModal && (
            <AnnotationToolbar
              toolbarState={toolbar.toolbarState}
              toolbarRef={toolbar.toolbarRef}
              commentText={toolbar.commentText}
              setCommentText={toolbar.setCommentText}
              suggestedCode={toolbar.suggestedCode}
              setSuggestedCode={toolbar.setSuggestedCode}
              showSuggestedCode={toolbar.showSuggestedCode}
              setShowSuggestedCode={toolbar.setShowSuggestedCode}
              selectedOriginalCode={toolbar.selectedOriginalCode}
              askAIMode={toolbar.askAIMode}
              setAskAIMode={toolbar.setAskAIMode}
              setShowCodeModal={toolbar.setShowCodeModal}
              setShowCommentModal={toolbar.setShowCommentModal}
              isEditing={hasText(toolbar.editingAnnotationId)}
              onSubmit={toolbar.handleSubmitAnnotation}
              onDismiss={toolbar.handleDismiss}
              onCancel={toolbar.handleCancel}
              conventionalCommentsEnabled={conventionalCommentsEnabled}
              conventionalLabel={toolbar.conventionalLabel}
              {...{ onConventionalLabelChange: toolbar.setConventionalLabel }}
              decorations={toolbar.decorations}
              {...{ onDecorationsChange: toolbar.setDecorations }}
              enabledLabels={enabledLabels}
              aiAvailable={
                discussions?.supported === true
                  ? discussions.available
                  : aiAvailable
              }
              onAskAI={onAskAI}
              isAILoading={
                discussions?.supported === true ? false : isAILoading
              }
              onViewAIResponse={onViewAIResponse}
              aiHistoryMessages={aiHistoryMessages}
            />
          )}

        {toolbar.toolbarState && toolbar.showCommentModal && (
          <ExpandedCommentDialog
            title={expandedCommentTitle}
            commentText={toolbar.commentText}
            setCommentText={toolbar.setCommentText}
            isEditing={hasText(toolbar.editingAnnotationId)}
            canSubmit={canSubmitAnnotation}
            aiAvailable={
              (discussions?.supported === true
                ? discussions.available
                : aiAvailable) === true && !hasText(toolbar.editingAnnotationId)
            }
            onAskAI={handleExpandedAskAI}
            onSubmit={toolbar.handleSubmitAnnotation}
            onCollapse={handleCollapseCommentModal}
            onCancel={handleCancelCommentModal}
            {...(onDeleteAnnotation && hasText(toolbar.editingAnnotationId)
              ? {
                  onDelete: () => {
                    const editingId = toolbar.editingAnnotationId;
                    if (hasText(editingId)) {
                      onDeleteAnnotation(editingId);
                    }
                    toolbar.handleCancel();
                  },
                }
              : {})}
            autoFocus={!toolbar.expandedComposerRequired}
            collapsible={!toolbar.expandedComposerRequired}
            {...(toolbar.expandedComposerRequired
              ? { onEditSuggestion: handleEditSuggestion }
              : {})}
            hasSuggestedCode={toolbar.suggestedCode.trim().length > 0}
          />
        )}

        {toolbar.showCodeModal && (
          <SuggestionModal
            filePath={filePath}
            toolbarState={toolbar.toolbarState}
            selectedOriginalCode={toolbar.selectedOriginalCode}
            suggestedCode={toolbar.suggestedCode}
            setSuggestedCode={toolbar.setSuggestedCode}
            modalLayout={toolbar.modalLayout}
            setModalLayout={toolbar.setModalLayout}
            onClose={handleCloseCodeModal}
          />
        )}
      </>
    );
  }
);
ToolbarHost.displayName = "ToolbarHost";
