import { GuideHostProvider } from "@plannotator/guide-viewer/host";
import type {
  GuideDiffRendererContext,
  GuideHostValue,
} from "@plannotator/guide-viewer/host";
import React, { useCallback, useMemo } from "react";

import { useReviewState } from "../../dock/review-state-context";
import { hasText } from "../../utils/values";
import { AllFilesCodeView } from "../all-files-code-view";
import type { AllFilesCodeViewProps } from "../all-files-code-view";
import { DiscussionMarkdown } from "../discussion-response";
import { AnnotationBadge, QuestionBadge } from "../file-row-bits";

/**
 * The review app's guide host: adapts ReviewState into the narrow contract the
 * packaged guide chain consumes (`@plannotator/guide-viewer/host`), and names
 * `AllFilesCodeView` as the diff renderer with the full in-app wiring
 * (annotations, staging, viewed, search, AI markers).
 *
 * This is the only place review state reaches the guide chain. The portable
 * viewer provides the same contract with a read-only renderer, so both hosts
 * render byte-identical guides (decision record D2).
 */
type InAppRendererProps = Omit<
  AllFilesCodeViewProps,
  | "files"
  | "fileScrollTarget"
  | "fileOrder"
  | "mountCollapsed"
  | "initialScrollPosition"
  | "onScrollPositionChange"
  | "onFileCollapsedChange"
  | "isActive"
  | "allowScrollChaining"
>;

export const ReviewGuideHost: React.FC<{
  active: boolean;
  children: React.ReactNode;
}> = ({ active, children }) => {
  const state = useReviewState();

  const annotationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const annotation of state.allAnnotations) {
      counts.set(
        annotation.filePath,
        (counts.get(annotation.filePath) ?? 0) + 1
      );
    }
    return counts;
  }, [state.allAnnotations]);

  const getDiffRendererProps = useCallback(
    ({
      focused,
      blockId,
      contextOnly,
      guideContext,
    }: GuideDiffRendererContext): InAppRendererProps => ({
      diffStyle: state.diffStyle,
      diffOverflow: state.diffOverflow,
      diffIndicators: state.diffIndicators,
      lineDiffType: state.lineDiffType,
      disableLineNumbers: state.disableLineNumbers,
      disableBackground: state.disableBackground,
      expandUnchanged: state.expandUnchanged,
      fontFamily: state.fontFamily,
      fontSize: state.fontSize,
      annotations: state.allAnnotations,
      selectedAnnotationId: state.selectedAnnotationId,
      scrollTargetAnnotation:
        active && focused ? state.scrollTargetAnnotation : null,
      // Only the focused card is the selection target; a shared pending
      // selection painted on every mounted card would highlight the wrong file.
      pendingSelection: active && focused ? state.pendingSelection : null,
      reviewBase: state.reviewBase,
      reviewSnapshotId: state.feedbackDiffContext?.snapshotId,
      onLineSelection: state.onLineSelection,
      onAddAnnotationForFile: state.onAddAnnotationForFile,
      onEditAnnotation: state.onEditAnnotation,
      onSelectAnnotation: state.onSelectAnnotation,
      onDeleteAnnotation: state.onDeleteAnnotation,
      onAddFileCommentForFile: state.onAddFileCommentForFile,
      viewedFiles: state.viewedFiles,
      onToggleViewed: contextOnly === true ? undefined : state.onToggleViewed,
      showViewedControls:
        state.showViewedControls &&
        (!hasText(blockId) || state.isCompactTouchLayout),
      stagedFiles: state.stagedFiles,
      onStage: state.onStage,
      canStageFiles: contextOnly === true ? false : state.canStageFiles,
      showStageControls: contextOnly === true ? false : state.showStageControls,
      canStagePath: state.canStagePath,
      stagingFile: state.stagingFile,
      stageError: state.stageError,
      prUrl: state.prMetadata?.url,
      prDiffScope: state.prDiffScope,
      searchQuery: state.isSearchPending ? "" : state.debouncedSearchQuery,
      searchMatches: state.searchMatches,
      activeSearchMatchId: state.activeSearchMatchId,
      activeSearchMatch: active ? state.allFilesActiveSearchMatch : null,
      onCodeNavRequest: state.onCodeNavRequest,
      aiAvailable: state.aiAvailable,
      onAskAIForFile: (
        filePath,
        question,
        selection
      ): Promise<boolean | undefined> | undefined =>
        state.onAskAIForFile(
          filePath,
          question,
          selection
            ? {
                ...selection,
                ...(guideContext === undefined ? {} : { guideContext }),
              }
            : undefined
        ),
      isAILoading: state.isAILoading,
      onViewAIResponse: state.onViewAIResponse,
      aiMessages: state.aiMessages,
      onClickAIMarker: state.onClickAIMarker,
      getAIHistoryForFile: state.getAIHistoryForFile,
    }),
    [state, active]
  );

  const value = useMemo<GuideHostValue<InAppRendererProps>>(
    () => ({
      active,
      files: state.files,
      DiffRenderer: AllFilesCodeView,
      getDiffRendererProps,
      renderExplanation: (text) => <DiscussionMarkdown text={text} />,
      renderFileBadges: (filePath) => (
        <>
          <AnnotationBadge count={annotationCounts.get(filePath) ?? 0} />
          <QuestionBadge filePath={filePath} />
        </>
      ),
      ...(state.guideRevealFile === undefined
        ? {}
        : { revealFile: state.guideRevealFile }),
      ...(state.onGuideRevealFile === undefined
        ? {}
        : { onRevealFile: state.onGuideRevealFile }),
      activeSearchMatch: active ? state.allFilesActiveSearchMatch : null,
    }),
    [
      active,
      state.files,
      annotationCounts,
      getDiffRendererProps,
      state.guideRevealFile,
      state.onGuideRevealFile,
      state.allFilesActiveSearchMatch,
    ]
  );

  return <GuideHostProvider value={value}>{children}</GuideHostProvider>;
};
