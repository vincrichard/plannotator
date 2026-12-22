import { displayPatch } from "@plannotator/shared/patch-hunks";
import type { SelectedLineRange } from "@plannotator/ui/types";
import type { IDockviewPanelProps } from "dockview-react";
import React, { useMemo, useState } from "react";

import { DiffViewer } from "../../components/diff-viewer";
import type { ReviewFileContents } from "../../hooks/use-file-contents";
import { useOnChange } from "../../hooks/use-on-change";
import type { DiffFile } from "../../types";
import { annotationMatchesPrScope } from "../../utils/annotation-scope";
import { fileOccurrences, isOnDiff } from "../../utils/patch-files";
import { defined } from "../../utils/values";
import { findReviewDiffPanelFile } from "../review-panel-types";
import type { ReviewDiffPanelParams } from "../review-panel-types";
import { useReviewState } from "../review-state-context";

/**
 * Thin adapter between dockview's panel API and the existing DiffViewer.
 *
 * Receives `filePath` from dockview params, reads everything else from
 * the ReviewStateContext. The existing DiffViewer component is not modified.
 */
export const ReviewDiffPanel: React.FC<IDockviewPanelProps> = (props) => {
  const state = useReviewState();
  const file =
    findReviewDiffPanelFile(state.files, props.params) ??
    findReviewDiffPanelFile(
      state.files,
      props.api.getParameters<ReviewDiffPanelParams>()
    );
  return file ? (
    <ReviewFileDiff file={file} />
  ) : (
    <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
      File not found
    </div>
  );
};

/** The normal review viewer, also used for targets opened in References. */
export const ReviewFileDiff: React.FC<{
  file: DiffFile;
  reference?: {
    target: SelectedLineRange | null;
    isActive: boolean;
    unchanged: boolean;
    fileContents: ReviewFileContents | null;
    /** The review's own diff that `file` shows, or shows more of. */
    source?: DiffFile;
  };
}> = ({ file, reference }) => {
  const state = useReviewState();
  const [referenceSelection, setReferenceSelection] =
    useState<SelectedLineRange | null>(null);
  useOnChange(reference?.target, () => {
    setReferenceSelection(reference?.target ?? null);
  });
  const selection = reference ? referenceSelection : state.pendingSelection;
  const occurrences = useMemo(
    () => fileOccurrences(state.files),
    [state.files]
  );
  const fileOccurrence = occurrences.get(reference?.source ?? file);
  const patch = useMemo(() => displayPatch(file.patch), [file.patch]);
  const isFocusedFile = reference
    ? reference.isActive
    : state.focusedFilePath === file.path;

  const fileAnnotations = useMemo(() => {
    const currentPrUrl = state.prMetadata?.url;
    const currentDiffScope = state.prDiffScope;
    return state.allAnnotations.filter(
      (a) =>
        a.filePath === file.path &&
        isOnDiff(a, fileOccurrence) &&
        annotationMatchesPrScope(a, currentPrUrl, currentDiffScope)
    );
  }, [
    state.allAnnotations,
    file,
    fileOccurrence,
    state.prMetadata,
    state.prDiffScope,
  ]);

  const aiMessagesForFile = useMemo(
    () => state.aiMessages.filter((m) => m.question.filePath === file.path),
    [state.aiMessages, file]
  );

  const reviewFilePaths = useMemo(
    () => new Set(state.files.map((candidate) => candidate.path)),
    [state.files]
  );

  const searchMatchesForFile = useMemo(
    () => (isFocusedFile && !reference ? state.activeFileSearchMatches : []),
    [state.activeFileSearchMatches, isFocusedFile, reference]
  );

  // Keying on reviewBase forces a remount when the user picks a new base.
  // Otherwise the file-content fetch for the new base can land before the new
  // patch, and Pierre briefly reconciles old-patch + new-content → "trailing
  // context mismatch" warnings in the console.
  const renderKey = () =>
    `${file.path}:${fileOccurrence ?? ""}:${state.reviewBase ?? ""}:${state.activeDiffBase ?? ""}:${state.snapshotId ?? ""}`;
  const renderActiveSearchMatch = () =>
    !reference &&
    isFocusedFile &&
    state.activeSearchMatch?.filePath === file.path
      ? state.activeSearchMatch
      : null;
  const getDiffViewerPatchProps = (): Pick<
    React.ComponentProps<typeof DiffViewer>,
    | "patch"
    | "fileOccurrence"
    | "filePath"
    | "fileContents"
    | "oldPath"
    | "status"
    | "reviewBase"
    | "reviewSnapshotId"
    | "imagePreviewAvailable"
    | "imageSnapshotId"
    | "contextExpansionAvailable"
    | "prUrl"
    | "prDiffScope"
    | "isFocused"
    | "diffStyle"
    | "diffOverflow"
    | "diffIndicators"
    | "lineDiffType"
    | "disableLineNumbers"
    | "disableBackground"
    | "expandUnchanged"
    | "fontFamily"
    | "fontSize"
    | "annotations"
    | "selectedAnnotationId"
    | "scrollTargetAnnotation"
    | "pendingSelection"
    | "compactTouchLayout"
    | "onLineSelection"
    | "onAddAnnotation"
    | "onAddFileComment"
  > => ({
    patch,
    fileOccurrence,
    filePath: file.path,
    fileContents: reference?.fileContents,
    oldPath: file.oldPath,
    status: file.status,
    reviewBase: state.reviewBase,
    reviewSnapshotId: state.snapshotId,
    imagePreviewAvailable: state.imagePreviewAvailable,
    imageSnapshotId: state.snapshotId,
    contextExpansionAvailable:
      reference?.unchanged === true ? false : state.contextExpansionAvailable,
    prUrl: state.prMetadata?.url,
    prDiffScope: state.prDiffScope,
    isFocused: isFocusedFile,
    diffStyle: reference?.unchanged === true ? "unified" : state.diffStyle,
    diffOverflow: state.diffOverflow,
    diffIndicators: state.diffIndicators,
    lineDiffType: state.lineDiffType,
    disableLineNumbers: state.disableLineNumbers,
    disableBackground: state.disableBackground,
    expandUnchanged: reference ? true : state.expandUnchanged,
    fontFamily: state.fontFamily,
    fontSize: state.fontSize,
    annotations: fileAnnotations,
    selectedAnnotationId: state.selectedAnnotationId,
    scrollTargetAnnotation: state.scrollTargetAnnotation,
    pendingSelection: selection,
    compactTouchLayout: state.isCompactTouchLayout,
    onLineSelection: reference ? setReferenceSelection : state.onLineSelection,
    onAddAnnotation: (
      type,
      text,
      suggestedCode,
      originalCode,
      label,
      decorations,
      tokenMeta
    ) => {
      if (!selection) {
        return;
      }
      state.onAddAnnotationForFile(
        file.path,
        type,
        text,
        suggestedCode,
        originalCode,
        label,
        decorations,
        tokenMeta,
        reference
          ? {
              file,
              range: selection,
              ...(fileOccurrence === undefined ? {} : { fileOccurrence }),
            }
          : undefined
      );
      if (reference) {
        setReferenceSelection(null);
      }
    },
    onAddFileComment: (text) => {
      state.onAddFileCommentForFile(file.path, text, fileOccurrence);
    },
  });
  return (
    <div key={renderKey()} className="relative h-full">
      <DiffViewer
        {...getDiffViewerPatchProps()}
        {...{ onEditAnnotation: state.onEditAnnotation }}
        {...{ onSelectAnnotation: state.onSelectAnnotation }}
        {...{ onDeleteAnnotation: state.onDeleteAnnotation }}
        isViewed={state.viewedFiles.has(file.path)}
        isGenerated={state.generatedFiles.has(file.path)}
        onToggleViewed={() => {
          state.onToggleViewed(file.path);
        }}
        showViewedControls={
          reference?.unchanged !== true && state.showViewedControls
        }
        isStaged={state.stagedFiles.has(file.path)}
        isStaging={state.stagingFile === file.path}
        onStage={() => {
          state.onStage(file.path);
        }}
        // Per-path gate (falls back to the mode-level flag): in since-base the
        // single-file header lists committed files too — mode-level canStageFiles
        // alone would offer a no-op Git Add on them that flips local state.
        // Mirrors the `a` shortcut and the all-files header.
        canStage={
          state.canStagePath
            ? state.canStagePath(file.path)
            : state.canStageFiles
        }
        showStageControls={
          reference?.unchanged !== true && state.showStageControls
        }
        stageError={state.stageError}
        searchQuery={
          reference || state.isSearchPending ? "" : state.debouncedSearchQuery
        }
        searchMatches={searchMatchesForFile}
        activeSearchMatchId={
          !reference && isFocusedFile ? state.activeSearchMatchId : null
        }
        activeSearchMatch={renderActiveSearchMatch()}
        aiAvailable={state.aiAvailable}
        onAskAI={(question): Promise<boolean | undefined> | undefined =>
          state.onAskAIForFile(
            file.path,
            question,
            reference && selection
              ? {
                  file,
                  range: selection,
                  ...(fileOccurrence === undefined ? {} : { fileOccurrence }),
                  contents: reference.fileContents,
                }
              : undefined
          )
        }
        isAILoading={state.isAILoading}
        {...{ onViewAIResponse: state.onViewAIResponse }}
        aiMessages={aiMessagesForFile}
        {...{ onClickAIMarker: state.onClickAIMarker }}
        aiHistoryMessages={(() => {
          if (reference) {
            return aiMessagesForFile;
          }

          if (isFocusedFile) {
            return state.aiHistoryForSelection;
          }

          return [];
        })()}
        {...{ onCodeNavRequest: state.onCodeNavRequest }}
        {...{ onTokenHoverEnter: state.onTokenHoverEnter }}
        {...{ onTokenHoverLeave: state.onTokenHoverLeave }}
        reviewFilePaths={reviewFilePaths}
        {...{ onOpenReviewFile: state.openDiffFile }}
        markdownPreviewSupported={!reference && !!state.markdownPreview}
        markdownView={
          state.markdownPreview
            ? state.markdownPreview.viewOf(file.path)
            : "source"
        }
        markdownViewDisabledReason={
          state.markdownPreview?.lockReason(file.path) ?? null
        }
        onMarkdownViewChange={
          state.markdownPreview
            ? (view, how) => {
                (how === "chosen"
                  ? defined(state.markdownPreview).choose
                  : defined(state.markdownPreview).show)(file.path, view);
              }
            : undefined
        }
      />
    </div>
  );
};
