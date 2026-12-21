export * from "./core";
export * from "./runtime";
export { historyShortcuts, useHistoryShortcuts } from "./history.shortcuts";
export { decisionControlShortcuts } from "./decision-control.shortcuts";

// plan-review scopes
export {
  annotationModeShortcuts,
  useAnnotationModeShortcuts,
} from "./plan-review/annotation-mode.shortcuts";
export {
  annotationToolbarShortcuts,
  useAnnotationToolbarShortcuts,
} from "./plan-review/annotation-toolbar.shortcuts";
export {
  annotationPanelShortcuts,
  useAnnotationPanelShortcuts,
} from "./plan-review/annotation-panel.shortcuts";
export { commentPopoverShortcuts } from "./plan-review/comment-popover.shortcuts";
export {
  imageAnnotatorShortcuts,
  useImageAnnotatorShortcuts,
} from "./plan-review/image-annotator.shortcuts";
export { inputMethodShortcuts } from "./plan-review/input-method.shortcuts";
export {
  htmlAnnotateShortcuts,
  useHtmlAnnotateShortcuts,
} from "./plan-review/html-annotate.shortcuts";
export {
  viewerShortcuts,
  useViewerShortcuts,
} from "./plan-review/viewer.shortcuts";
export {
  documentViewShortcuts,
  useDocumentViewShortcuts,
} from "./plan-review/document-view.shortcuts";
export {
  describeVimSelectionAction,
  isVimSelectionActionId,
  vimSelectionShortcuts,
  useVimSelectionShortcuts,
} from "./plan-review/vim-selection.shortcuts";
export type {
  VimSelectionActionId,
  VimSelectionHudContext,
} from "./plan-review/vim-selection.shortcuts";
export {
  goalSetupShortcuts,
  useGoalSetupShortcuts,
} from "./plan-review/goal-setup.shortcuts";
export {
  annotateSidebarShortcuts,
  useAnnotateSidebarShortcuts,
} from "./plan-review/sidebar.shortcuts";

// code-review scopes
export {
  reviewAnnotationToolbarShortcuts,
  useReviewAnnotationToolbarShortcuts,
} from "./code-review/annotation-toolbar.shortcuts";
export {
  reviewFileTreeShortcuts,
  useReviewFileTreeShortcuts,
} from "./code-review/file-tree.shortcuts";
export {
  reviewPrCommentsShortcuts,
  useReviewPrCommentsShortcuts,
} from "./code-review/pr-comments.shortcuts";
export {
  reviewAllFilesDiffShortcuts,
  useReviewAllFilesDiffShortcuts,
} from "./code-review/all-files-diff.shortcuts";
export {
  reviewAiShortcuts,
  useReviewAiShortcuts,
} from "./code-review/ai.shortcuts";
export {
  reviewSuggestionModalShortcuts,
  useReviewSuggestionModalShortcuts,
} from "./code-review/suggestion-modal.shortcuts";
export {
  reviewTourDialogShortcuts,
  useReviewTourDialogShortcuts,
} from "./code-review/tour-dialog.shortcuts";
export {
  reviewMarkdownPreviewShortcuts,
  useReviewMarkdownPreviewShortcuts,
} from "./code-review/markdown-preview.shortcuts";
