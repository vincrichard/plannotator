import type { DiffTokenEventBaseProps } from "@pierre/diffs";
import { getAgentName } from "@plannotator/shared/agents";
import type { Origin } from "@plannotator/shared/agents";
import type {
  CallFlowAdvert,
  CallFlowNode,
} from "@plannotator/shared/call-flow-types";
// Eager renderer registration (side-effect imports, evaluated before every
// other module below). These keep Plannotator's first paint and identity
// minting byte-identical now that @plannotator/ui loads KaTeX and the username
// dictionary lazily for hosts: math is typeset on the first commit and names
// come from the full dictionary. Guarded by tests/entry-assets.test.ts; do not
// drop or reorder either line.
import "@plannotator/ui/utils/math-eager";
import "@plannotator/ui/utils/identity-tater";
import type {
  PRDiffScope,
  PRDiffScopeOption,
  PRStackInfo,
  PRStackTree,
} from "@plannotator/shared/pr-stack";
import {
  getPlatformLabel,
  getMRLabel,
  getMRNumberLabel,
  getDisplayRepo,
  getPRNumber,
  getPRPlatformCapabilities,
} from "@plannotator/shared/pr-types";
import type { PRMetadata, PRReviewAction } from "@plannotator/shared/pr-types";
import type { SemanticDiffAdvert } from "@plannotator/shared/semantic-diff-types";
import type {
  DiffOption,
  WorktreeInfo,
  GitContext,
  ReviewSourceKind,
} from "@plannotator/shared/types";
import { AgentToolAnnouncementDialog } from "@plannotator/ui/components/agent-tool-announcement-dialog";
import type { SessionAskAction } from "@plannotator/ui/components/ai/session-ask-notice";
import { AskSessionAnnouncementDialog } from "@plannotator/ui/components/ask-session-announcement-dialog";
import type { CommentAskAIHandler } from "@plannotator/ui/components/comment-popover";
import { CompletionOverlay } from "@plannotator/ui/components/completion-overlay";
import { ConfirmDialog } from "@plannotator/ui/components/confirm-dialog";
import {
  DecisionControl,
  DecisionNoteDialog,
} from "@plannotator/ui/components/decision-control";
import type { DecisionHandler } from "@plannotator/ui/components/decision-control";
import { LookAndFeelAnnouncementDialog } from "@plannotator/ui/components/look-and-feel-announcement-dialog";
import { PRPlatformIcon } from "@plannotator/ui/components/pr-platform-icon";
import { PullRequestIcon } from "@plannotator/ui/components/pull-request-icon";
import { RepoIcon } from "@plannotator/ui/components/repo-icon";
import { ResizeHandle } from "@plannotator/ui/components/resize-handle";
import { ReviewAgentsIcon } from "@plannotator/ui/components/review-agents-icon";
import { ServerSessionReplacedBanner } from "@plannotator/ui/components/server-session-replaced-banner";
import { Settings } from "@plannotator/ui/components/settings";
import { SparklesIcon } from "@plannotator/ui/components/sparkles-icon";
import { TerminalToolsAnnouncementDialog } from "@plannotator/ui/components/terminal-tools-announcement-dialog";
import { TextShimmer } from "@plannotator/ui/components/text-shimmer";
import {
  ThemeProvider,
  useTheme,
} from "@plannotator/ui/components/theme-provider";
import { ExitButton } from "@plannotator/ui/components/toolbar-buttons";
import { TooltipProvider } from "@plannotator/ui/components/tooltip";
import {
  configStore,
  useConfigValue,
  setReviewPanelView,
} from "@plannotator/ui/config";
import {
  useAgentJobs,
  jobMatchesReviewContext,
} from "@plannotator/ui/hooks/use-agent-jobs";
import { useAgentToolSetting } from "@plannotator/ui/hooks/use-agent-tool-setting";
import { useAIProviderActivation } from "@plannotator/ui/hooks/use-ai-provider-activation";
import { useAIProviderConfig } from "@plannotator/ui/hooks/use-ai-provider-config";
import { useCodeAnnotationDraft } from "@plannotator/ui/hooks/use-code-annotation-draft";
import type {
  CodeDraftMergeItems,
  CodeDraftTargetState,
} from "@plannotator/ui/hooks/use-code-annotation-draft";
import { useComposerDraftState } from "@plannotator/ui/hooks/use-composer-draft-state";
import { useEditorAnnotations } from "@plannotator/ui/hooks/use-editor-annotations";
import { useExternalAnnotations } from "@plannotator/ui/hooks/use-external-annotations";
import { useFirstRunAnnouncementWindow } from "@plannotator/ui/hooks/use-first-run-announcement-window";
import { useCompactTouchLayout } from "@plannotator/ui/hooks/use-is-mobile";
import { useLatchedTrue } from "@plannotator/ui/hooks/use-latched-true";
import { useResizablePanel } from "@plannotator/ui/hooks/use-resizable-panel";
import { useSidebar } from "@plannotator/ui/hooks/use-sidebar";
import { useUndoHistory } from "@plannotator/ui/hooks/use-undo-history";
import { useUpdateCheck } from "@plannotator/ui/hooks/use-update-check";
import { useUpdateCheckSetting } from "@plannotator/ui/hooks/use-update-check-setting";
import { useUpdateToast } from "@plannotator/ui/hooks/use-update-toast";
import { useViewportEnvironment } from "@plannotator/ui/hooks/use-viewport-environment";
import { useHistoryShortcuts } from "@plannotator/ui/shortcuts";
import type {
  CodeAnnotation,
  CodeAnnotationType,
  SelectedLineRange,
  TokenAnnotationMeta,
  ConventionalLabel,
  ConventionalDecoration,
  Annotation,
  CommentAnnotation,
  AgentJobInfo,
  ArtifactAnnotationMeta,
  CallFlowAnnotationTarget,
  ImageAttachment,
  MarkdownPreviewAnchor,
} from "@plannotator/ui/types";
import {
  AGENT_CLOSED_TITLE,
  agentClosedSubtitle,
} from "@plannotator/ui/utils/agent-closed";
import {
  getAgentSwitchSettings,
  getEffectiveAgentName,
} from "@plannotator/ui/utils/agent-switch";
import {
  agentToolAnnouncementEligible,
  agentToolAnnouncementPendingThisLoad,
  agentToolOfferHostOf,
  markAgentToolAnnouncementSeen,
} from "@plannotator/ui/utils/agent-tool-announcement";
import { isSessionBridgeProvider } from "@plannotator/ui/utils/ai-provider";
import {
  askSessionAnnouncementEligible,
  askSessionAnnouncementPendingThisLoad,
  connectedAskSessionAgent,
  markAskSessionAnnouncementSeen,
} from "@plannotator/ui/utils/ask-session-announcement";
import { askSessionSetupHint } from "@plannotator/ui/utils/ask-session-setup-hint";
import {
  claimAutoUpdateNotice,
  describeAutoUpdateNotice,
  parseAutoUpdateNotice,
} from "@plannotator/ui/utils/auto-update-notice";
import type { AutoUpdateNotice } from "@plannotator/ui/utils/auto-update-notice";
import { copyTextToClipboard } from "@plannotator/ui/utils/clipboard";
import { buildDecisionSpec } from "@plannotator/ui/utils/decision-spec";
import type {
  DecisionActionId,
  DecisionMenuItem,
} from "@plannotator/ui/utils/decision-spec";
import { loadDiffFont } from "@plannotator/ui/utils/diff-fonts";
import {
  markLookAndFeelChoiceResolved,
  needsLookAndFeelAnnouncement,
} from "@plannotator/ui/utils/look-and-feel-announcement";
import { setExtraMarkdownExtensions } from "@plannotator/ui/utils/markdown-extensions";
import { exportEditorAnnotations } from "@plannotator/ui/utils/parser";
import { altKey } from "@plannotator/ui/utils/platform";
import { buildReviewAgentInstructions } from "@plannotator/ui/utils/review-agent-instructions";
import {
  currentServerSession,
  adoptServerSession,
  noteServerSessionMismatch,
  withServerSession,
  withServerSessionQuery,
} from "@plannotator/ui/utils/server-session";
import { storage } from "@plannotator/ui/utils/storage";
import {
  markTerminalToolsAnnouncementSeen,
  needsTerminalToolsAnnouncement,
  terminalToolsAnnouncementCanShow,
} from "@plannotator/ui/utils/terminal-tools-announcement";
import {
  applyCollectionMutations,
  hasActiveHistoryOverlay,
  isHumanHistoryMutation,
  isNativeHistoryOwner,
} from "@plannotator/ui/utils/undo-history";
import type {
  CollectionMutation,
  HistoryDirection,
} from "@plannotator/ui/utils/undo-history";
import { parseUpdateAdvert } from "@plannotator/ui/utils/update-notice";
import type { UpdateAdvert } from "@plannotator/ui/utils/update-notice";
import { DockviewReact } from "dockview-react";
import type { DockviewReadyEvent, DockviewApi } from "dockview-react";
import { ArrowLeft, FolderTree } from "lucide-react";
import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { toast, Toaster } from "sonner";

import {
  selectedDiffContext,
  selectedFileContext,
} from "../core/review-discussion-context";
import { CommitsPanel } from "./components/commits-panel";
import { DestinationSpotlight } from "./components/destination-spotlight";
import { EditModeAnnouncementDialog } from "./components/edit-mode-announcement-dialog";
import { ExternalLineAnnotationComposer } from "./components/external-line-annotation-composer";
import { FileTree } from "./components/file-tree";
import { GuideIntroDialog } from "./components/guide-intro-dialog";
import { GuideScreen } from "./components/guide/guide-screen";
import { PRSelector } from "./components/pr-selector";
import { PRSwitchOverlay } from "./components/pr-switch-overlay";
import { ReviewEndedBanner } from "./components/review-ended-banner";
import { ReviewHeaderMenu } from "./components/review-header-menu";
import type {
  CompactReviewAction,
  CompactReviewDestination,
} from "./components/review-header-menu";
import { ReviewSidebar } from "./components/review-sidebar";
import type { ReviewSidebarTab } from "./components/review-sidebar";
import {
  ReviewSubmissionDialog,
  buildPlatformReviewBody,
  buildReviewSubmission,
} from "./components/review-submission-dialog";
import type {
  ReviewSubmission,
  SubmissionTarget,
} from "./components/review-submission-dialog";
import { SectionsPanel } from "./components/sections-panel";
import { StackedPRLabel } from "./components/stacked-pr-label";
import { TokenHoverAnnouncementDialog } from "./components/token-hover-announcement-dialog";
import { TokenHoverCard } from "./components/token-hover-card";
import { TourDialog } from "./components/tour/tour-dialog";
import { DEMO_DIFF } from "./demo-data";
import { DEMO_GUIDE_ID } from "./demo-guide";
import { DEMO_TOUR_ID } from "./demo-tour";
import { JobLogsProvider } from "./dock/job-logs-context";
import { ReviewDockRightActions } from "./dock/review-dock-right-actions";
import { ReviewDockTabRenderer } from "./dock/review-dock-tab-renderer";
import { reviewPanelComponents } from "./dock/review-panel-components";
import {
  REVIEW_PANEL_TYPES,
  REVIEW_DIFF_PANEL_ID,
  makeReviewAgentJobPanelId,
  findReviewDiffPanelFile,
  isReviewDiffPanelId,
  REVIEW_PR_OVERVIEW_PANEL_ID,
  REVIEW_PR_ARTIFACTS_PANEL_ID,
  REVIEW_SEMANTIC_DIFF_PANEL_ID,
  REVIEW_CALL_FLOW_PANEL_ID,
  REVIEW_ALL_FILES_PANEL_ID,
  REVIEW_CODE_NAV_PANEL_ID,
} from "./dock/review-panel-types";
import type { ReviewDiffPanelParams } from "./dock/review-panel-types";
import {
  buildContextualAIHandlers,
  ReviewStateProvider,
} from "./dock/review-state-context";
import type {
  FileAnnotationSelection,
  LineAnnotationComposeRequest,
  ReviewState,
} from "./dock/review-state-context";
import type { SuggestionHunk } from "./edit/derive-suggestions";
import type { EditSelectionComment } from "./edit/use-edit-session";
import { useAIChat } from "./hooks/use-ai-chat";
import { useAnnotationFactory } from "./hooks/use-annotation-factory";
import { useAutoViewed } from "./hooks/use-auto-viewed";
import { useCallFlowAnalysis } from "./hooks/use-call-flow-analysis";
import { useCallFlowAutoInstall } from "./hooks/use-call-flow-auto-install";
import { useCallFlowInstall } from "./hooks/use-call-flow-install";
import { useCommitsView } from "./hooks/use-commits-view";
import { useDiffFreshness } from "./hooks/use-diff-freshness";
import { useGitAdd } from "./hooks/use-git-add";
import {
  useMarkdownPreview,
  useMarkdownPreviewKeys,
} from "./hooks/use-markdown-preview";
import { usePRContext } from "./hooks/use-pr-context";
import { usePRSession } from "./hooks/use-pr-session";
import type { PRSessionUpdate } from "./hooks/use-pr-session";
import { usePRStack } from "./hooks/use-pr-stack";
import { useReferencePanel } from "./hooks/use-reference-panel";
import {
  ReviewDiscussionsProvider,
  useReviewDiscussionState,
  useDiscussionCommentRecovery,
  mergeDiscussionComments,
} from "./hooks/use-review-discussions";
import { useReviewLifecycle } from "./hooks/use-review-lifecycle";
import type { ReviewLifecycle } from "./hooks/use-review-lifecycle";
import { useReviewProgress } from "./hooks/use-review-progress";
import {
  shouldHandleReviewSearchShortcut,
  isTypingTarget,
  useReviewSearch,
} from "./hooks/use-review-search";
import type { ReviewSearchMatch } from "./hooks/use-review-search";
import { useReviewSnapshot } from "./hooks/use-review-snapshot";
import type { ReviewSnapshotResponse } from "./hooks/use-review-snapshot";
import { useTokenHover } from "./hooks/use-token-hover";
import {
  buildReviewApprovalBody,
  compactPrimaryIdForReviewDecision,
  compactRowIdForReviewDecisionItem,
  compactRowIdForPlatformDecisionItem,
  createGeneralReviewComment,
  resolvePlatformDecisionAction,
  resolveReviewDecisionAction,
} from "./review-decision";
import type { DiffFile, AnnotationScrollTarget } from "./types";
import { annotationRange } from "./utils/annotation-range";
import {
  annotationMatchesPrScope,
  proseAnnotationMatchesPr,
} from "./utils/annotation-scope";
import { resolveDiffSwitchUnviews } from "./utils/auto-viewed";
import {
  needsAutoViewedNotice,
  markAutoViewedNoticeSeen,
  turnOffAutoViewed,
  toggleAutoViewed,
} from "./utils/auto-viewed-notice";
import { buildTokenHoverRequest } from "./utils/build-code-nav-request";
import { resolveCallFlowAnnotationPlacement } from "./utils/call-flow-annotations";
import {
  annotationNavigation,
  reanchorCodeAnnotations,
  restorableViewedFiles,
} from "./utils/code-annotation-anchor";
import {
  isCommitDiffType,
  resolveCommitExitDiff,
} from "./utils/commit-view-restore";
import type { CommitViewRestoreTarget } from "./utils/commit-view-restore";
import {
  needsDestinationSpotlight,
  markDestinationSpotlightSeen,
} from "./utils/destination-spotlight";
import { detectLanguage } from "./utils/detect-language";
import {
  editModeAnnouncementCanShow,
  enableEditSuggestionsFromAnnouncement,
  markEditModeAnnouncementSeen,
  needsEditModeAnnouncement,
} from "./utils/edit-mode-announcement";
import {
  exportReviewFeedback,
  buildProseFeedback,
  commitShaFromMode,
} from "./utils/export-feedback";
import { generateId } from "./utils/generate-id";
import {
  needsGuideIntro,
  markGuideIntroSeen,
  needsGuideHint,
  markGuideHintSeen,
} from "./utils/guide-intro";
import { shouldRepairPanelPair } from "./utils/panel-pair-repair";
import { fileNamed, fileOccurrences } from "./utils/patch-files";
import {
  extractLinesFromPatch,
  isLineRangeInPatch,
} from "./utils/patch-parser";
import {
  closePendingTab,
  openPendingTab,
  settlePendingTab,
} from "./utils/pending-external-tab";
import type { PendingTabWindow, TabOpener } from "./utils/pending-external-tab";
import { submitPlatformReviewTargets } from "./utils/platform-review-submission";
import { buildPRArtifacts } from "./utils/pr-artifacts";
import { resolvePanelView } from "./utils/resolve-panel-view";
import {
  loadReviewSubmissionRecovery,
  restoreReviewSubmission,
  saveReviewSubmissionRecovery,
} from "./utils/review-submission-recovery";
import type {
  ReviewSubmissionRecovery,
  ReviewRecoveryStorage,
} from "./utils/review-submission-recovery";
import {
  markTokenHoverAnnouncementSeen,
  resolveTokenHoverAnnouncementPending,
  shouldConsumeTokenHoverAnnouncement,
  tokenHoverAnnouncementCanShow,
} from "./utils/token-hover-announcement";

declare const __APP_VERSION__: string;

/** A draft-restored local copy of an SSE-delivered agent comment (same source, type and anchor). */
function isDraftCopyOf(local: CodeAnnotation, ext: CodeAnnotation): boolean {
  return (
    !!local.source &&
    local.source === ext.source &&
    local.type === ext.type &&
    local.filePath === ext.filePath &&
    local.lineStart === ext.lineStart &&
    local.lineEnd === ext.lineEnd &&
    local.side === ext.side
  );
}

function getReviewRecoveryStorage(): ReviewRecoveryStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function getFileTabTitle(filePath: string): string {
  return filePath.split("/").pop() ?? filePath;
}

/** Hint shown following the cursor while hovering a sidebar/panel resize handle. */
const RESIZE_HANDLE_TOOLTIP = "Click to close · Drag to resize";

type ReviewHistoryAction =
  | {
      kind: "code";
      mutations: readonly CollectionMutation<CodeAnnotation>[];
      beforeSelection: string | null;
      afterSelection: string | null;
    }
  | {
      kind: "description";
      mutations: readonly CollectionMutation<Annotation>[];
      beforeSelection: string | null;
      afterSelection: string | null;
    }
  | {
      kind: "comment";
      mutations: readonly CollectionMutation<CommentAnnotation>[];
      beforeSelection: string | null;
      afterSelection: string | null;
    };

const reviewItemId = (item: { id: string }): string => item.id;

interface CompactReviewOverlayProps {
  title: string;
  onClose: () => void;
  context?: React.ReactNode;
  children: React.ReactNode;
}

/** Full-stage transient surface used for review navigation on touch layouts. */
function CompactReviewOverlay({
  title,
  onClose,
  context,
  children,
}: CompactReviewOverlayProps) {
  return (
    <section
      data-pn-review-transient-overlay
      role="dialog"
      aria-label={title}
      className="bg-background absolute inset-0 z-40 flex min-w-0 flex-col"
    >
      <div className="border-border/50 flex min-h-[52px] shrink-0 items-center gap-2 border-b px-3">
        <h2 className="text-foreground shrink-0 text-sm font-semibold">
          {title}
        </h2>
        {context && (
          <div className="min-w-0 flex-1 overflow-hidden">{context}</div>
        )}
        <button
          data-pn-touch-target
          data-pn-touch-target-icon
          autoFocus
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:bg-muted hover:text-foreground ml-auto inline-flex shrink-0 items-center justify-center rounded-md"
          aria-label={`Close ${title.toLowerCase()}`}
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.25}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>
      <div className="flex min-h-0 flex-1 [&>aside]:!w-full [&>aside]:!border-r-0">
        {children}
      </div>
    </section>
  );
}

interface ReviewNavigatorContainerProps {
  isCompactTouchLayout: boolean;
  onClose: () => void;
  context?: React.ReactNode;
  resizeHandle: React.ReactNode;
  children: React.ReactNode;
}

function ReviewNavigatorContainer({
  isCompactTouchLayout,
  onClose,
  context,
  resizeHandle,
  children,
}: ReviewNavigatorContainerProps) {
  if (isCompactTouchLayout) {
    return (
      <CompactReviewOverlay
        title="Review navigation"
        onClose={onClose}
        context={context}
      >
        {children}
      </CompactReviewOverlay>
    );
  }

  return (
    <div className="group/sidebar contents">
      {children}
      {resizeHandle}
    </div>
  );
}

const ReviewApp: React.FC = () => {
  useViewportEnvironment();
  const isCompactTouchLayout = useCompactTouchLayout();
  const { resolvedMode } = useTheme();
  const {
    diffData,
    files,
    snapshotId,
    sections,
    commitInfo,
    generatedFiles,
    baseBehindRemote,
    approvalNotesSupported,
    imagePreviewSupported,
    markdownPreviewSupported,
    applySnapshot,
    setBaseBehindRemote,
  } = useReviewSnapshot();
  const [activeFileIndex, setActiveFileIndex] = useState(0);
  const [annotations, setAnnotations] = useState<CodeAnnotation[]>([]);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<
    string | null
  >(null);
  const selectedAnnotationIdRef = useRef(selectedAnnotationId);
  selectedAnnotationIdRef.current = selectedAnnotationId;
  // PR description prose annotations (comment-only; separate from the diff store).
  const [descriptionAnnotations, setDescriptionAnnotations] = useState<
    Annotation[]
  >([]);
  const descriptionAnnotationsRef = useRef(descriptionAnnotations);
  descriptionAnnotationsRef.current = descriptionAnnotations;
  const [selectedDescriptionAnnotationId, setSelectedDescriptionAnnotationId] =
    useState<string | null>(null);
  const selectedDescriptionAnnotationIdRef = useRef(
    selectedDescriptionAnnotationId
  );
  selectedDescriptionAnnotationIdRef.current = selectedDescriptionAnnotationId;
  // PR comment annotations (notes attached to a whole comment/review/thread).
  const [commentAnnotations, setCommentAnnotations] = useState<
    CommentAnnotation[]
  >([]);
  const commentAnnotationsRef = useRef(commentAnnotations);
  commentAnnotationsRef.current = commentAnnotations;
  const [selectedCommentAnnotationId, setSelectedCommentAnnotationId] =
    useState<string | null>(null);
  const selectedCommentAnnotationIdRef = useRef(selectedCommentAnnotationId);
  selectedCommentAnnotationIdRef.current = selectedCommentAnnotationId;
  // Sidebar → source-comment navigation signal; token bumps per click so
  // re-selecting the same comment re-scrolls. Consumed by PRCommentsTab.
  const [commentScrollTarget, setCommentScrollTarget] = useState<{
    commentId: string;
    token: number;
  } | null>(null);
  // Sidebar-initiated "scroll to this comment" signal. The token bumps on every
  // sidebar click so re-selecting the same comment re-navigates. Selecting a
  // comment in the diff sets selectedAnnotationId but NOT this — so it never
  // moves the viewport.
  const [scrollTargetAnnotation, setScrollTargetAnnotation] =
    useState<AnnotationScrollTarget | null>(null);
  const [isAllFilesActive, setIsAllFilesActive] = useState(false);
  // All-files collapse-all: the view registers its toggle here; the dock tab
  // strip's button (ReviewDockRightActions) invokes it and reflects the flag.
  const allFilesCollapseToggleRef = useRef<(() => void) | null>(null);
  const [allFilesAllCollapsed, setAllFilesAllCollapsed] = useState(false);
  const registerAllFilesCollapseToggle = useCallback(
    (toggle: (() => void) | null) => {
      allFilesCollapseToggleRef.current = toggle;
    },
    []
  );
  const onToggleAllFilesCollapsed = useCallback(() => {
    allFilesCollapseToggleRef.current?.();
  }, []);
  // Mirror ref: handlers captured by Pierre slot portals (which only republish
  // on item version bumps) and early-declared callbacks read the CURRENT value
  // at call time instead of a stale closure capture.
  const isAllFilesActiveRef = useRef(isAllFilesActive);
  isAllFilesActiveRef.current = isAllFilesActive;
  const [isSemanticDiffActive, setIsSemanticDiffActive] = useState(false);
  const [isCallFlowActive, setIsCallFlowActive] = useState(false);
  const [isPROverviewActive, setIsPROverviewActive] = useState(false);
  const [isPRArtifactsActive, setIsPRArtifactsActive] = useState(false);
  const [semanticDiffAvailable, setSemanticDiffAvailable] = useState(false);
  const [callFlowAdvert, setCallFlowAdvert] = useState<CallFlowAdvert>({
    enabled: false,
    available: false,
    state: "disabled",
    provider: "calldiff",
  });
  const apiModeRef = useRef(false);
  const analysisSettingsInitialized = useRef(false);
  const [isDiffPanelActive, setIsDiffPanelActive] = useState(false);
  const [allFilesVisibleFile, setAllFilesVisibleFile] = useState<string | null>(
    null
  );
  const [pendingSelection, setPendingSelection] =
    useState<SelectedLineRange | null>(null);
  const [lineAnnotationComposeRequest, setLineAnnotationComposeRequest] =
    useState<LineAnnotationComposeRequest | null>(null);
  const nextLineAnnotationComposeRequestId = useRef(0);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showWorktreeDialog, setShowWorktreeDialog] = useState(false);
  const [openSettingsMenu, setOpenSettingsMenu] = useState(false);
  const [showNoAnnotationsDialog, setShowNoAnnotationsDialog] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const diffStyle = useConfigValue("diffStyle");
  const [compactDiffStyle, setCompactDiffStyle] = useState<"split" | "unified">(
    "unified"
  );
  const effectiveDiffStyle = isCompactTouchLayout
    ? compactDiffStyle
    : diffStyle;
  const handleDiffStyleChange = useCallback(
    (style: "split" | "unified") => {
      if (isCompactTouchLayout) {
        setCompactDiffStyle(style);
        return;
      }
      configStore.set("diffStyle", style);
    },
    [isCompactTouchLayout]
  );
  const diffOverflow = useConfigValue("diffOverflow");
  const diffIndicators = useConfigValue("diffIndicators");
  const diffLineDiffType = useConfigValue("diffLineDiffType");
  const diffShowLineNumbers = useConfigValue("diffShowLineNumbers");
  const diffShowBackground = useConfigValue("diffShowBackground");
  const diffHideWhitespace = useConfigValue("diffHideWhitespace");
  const diffExpandUnchanged = useConfigValue("diffExpandUnchanged");
  const diffFontFamily = useConfigValue("diffFontFamily");
  const diffFontSize = useConfigValue("diffFontSize");
  const diffTabSize = useConfigValue("diffTabSize");
  const reviewShowViewedControls = useConfigValue("reviewShowViewedControls");
  const reviewShowStageControls = useConfigValue("reviewShowStageControls");
  const tokenHoverTrigger = useConfigValue("tokenHoverTrigger");
  const tokenHoverDelay = useConfigValue("tokenHoverDelay");
  // EXPERIMENTAL: edit code in place to author suggestions (default OFF).
  const editSuggestionsEnabled = useConfigValue("editSuggestions");
  const semanticDiffEnabled = useConfigValue("semanticDiffEnabled");
  const callFlowEnabled = useConfigValue("callFlowEnabled");
  const confirmedAnalysisSettings = useRef({
    semanticDiff: semanticDiffEnabled,
    callFlow: callFlowEnabled,
  });
  // Global plan-look preference. Code review can resolve this shared first-use
  // choice even though the visual result applies to plan/document surfaces.
  const gridEnabled = useConfigValue("gridEnabled");

  // Load custom diff font and override --font-mono for surrounding review elements
  useEffect(() => {
    if (diffFontFamily) {
      loadDiffFont(diffFontFamily);
      document.documentElement.style.setProperty(
        "--diff-font-override",
        `'${diffFontFamily}', monospace`
      );
    } else {
      document.documentElement.style.removeProperty("--diff-font-override");
    }
    if (diffFontSize) {
      document.documentElement.style.setProperty(
        "--diff-font-size-override",
        diffFontSize
      );
    } else {
      document.documentElement.style.removeProperty(
        "--diff-font-size-override"
      );
    }
    document.documentElement.style.setProperty(
      "--diffs-tab-size",
      String(diffTabSize)
    );
  }, [diffFontFamily, diffFontSize, diffTabSize]);

  const reviewSidebar = useSidebar<ReviewSidebarTab>(false, "annotations");
  const {
    isOpen: isReviewSidebarOpen,
    open: openReviewSidebar,
    close: closeReviewSidebar,
  } = reviewSidebar;
  const [isFileTreeOpen, setIsFileTreeOpen] = useState(true);
  const [isCompactNavigatorOpen, setIsCompactNavigatorOpen] = useState(false);
  const isNavigatorOpen = isCompactTouchLayout
    ? isCompactNavigatorOpen
    : isFileTreeOpen;
  const isCompactTransientSurfaceOpen =
    isCompactTouchLayout && (isCompactNavigatorOpen || isReviewSidebarOpen);
  const toggleNavigator = useCallback(() => {
    if (isCompactTouchLayout) {
      setIsCompactNavigatorOpen((isOpen) => {
        if (!isOpen) {
          closeReviewSidebar();
        }
        return !isOpen;
      });
      return;
    }
    setIsFileTreeOpen((isOpen) => !isOpen);
  }, [isCompactTouchLayout, closeReviewSidebar]);

  useEffect(() => {
    if (isCompactTouchLayout && reviewSidebar.isOpen) {
      setIsCompactNavigatorOpen(false);
    } else if (!isCompactTouchLayout) {
      setIsCompactNavigatorOpen(false);
    }
  }, [isCompactTouchLayout, reviewSidebar.isOpen]);
  // Guided Review screen takeover — file tree + center dock hidden (dock stays
  // mounted, just CSS-hidden; see the dock wrapper below), right sidebar untouched.
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideVisited, setGuideVisited] = useState(false);
  const closeGuide = useCallback(() => {
    setGuideOpen(false);
  }, []);
  // Latest completed `guide` job id (or DEMO_GUIDE_ID in standalone/demo mode).
  const [activeGuideJobId, setActiveGuideJobId] = useState<string | null>(null);
  // Guide-mode reveal channel (see ReviewStateContext.guideRevealFile): sidebar
  // jumps while the guide is open route here instead of mutating the hidden
  // dock. Cleared on guide close below so reopening doesn't replay the reveal.
  const [guideRevealFile, setGuideRevealFile] = useState<{
    path: string;
    token: number;
    lineNumber?: number;
    side?: "old" | "new";
  } | null>(null);
  useEffect(() => {
    // BACKSTOP only — this effect runs AFTER a switched guide's keyed cards
    // have mounted (child effects before parent effects), so every
    // setActiveGuideJobId site also clears synchronously in its own batch
    // (see handleOpenGuide). This covers guide close and any future set
    // site that forgets the synchronous clear.
    setGuideRevealFile(null);
  }, [guideOpen, activeGuideJobId]);
  // Reveal entry point for jumps originating inside the guide itself (section
  // file chips) — same fresh-token contract as the sidebar reveal sites below
  // so repeat jumps to the same file re-fire the expand/focus/scroll effects.
  const handleGuideRevealFile = useCallback((filePath: string) => {
    setGuideRevealFile((prev) => ({
      path: filePath,
      token: (prev?.token ?? 0) + 1,
    }));
  }, []);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [copyRawDiffStatus, setCopyRawDiffStatus] = useState<
    "idle" | "success" | "error"
  >("idle");
  const [viewedFiles, setViewedFiles] = useState<Set<string>>(new Set());
  // Auto-mark-viewed (Rule 3): files the reviewer manually UN-viewed. That
  // gesture means "come back to this", so auto-view must never re-check them.
  // Restored alongside durable viewed state (legacy drafts on unsupported surfaces).
  const [autoViewSuppressed, setAutoViewSuppressed] = useState<Set<string>>(
    new Set()
  );
  // Read by the diff-apply path, which must not re-run on every checkmark.
  const viewedFilesRef = useRef(viewedFiles);
  viewedFilesRef.current = viewedFiles;
  const [hideViewedFiles, setHideViewedFiles] = useState(false);
  // Generated files the user explicitly expanded — session-local so an
  // expansion survives re-renders, dock panel remounts, and identity
  // re-seeds until the page reloads.
  const [expandedGeneratedFiles, setExpandedGeneratedFiles] = useState<
    Set<string>
  >(new Set());
  const handleGeneratedFileCollapsedChange = useCallback(
    (filePath: string, collapsed: boolean) => {
      setExpandedGeneratedFiles((prev) => {
        const expanded = !collapsed;
        if (prev.has(filePath) === expanded) {
          return prev;
        }
        const next = new Set(prev);
        if (expanded) {
          next.add(filePath);
        } else {
          next.delete(filePath);
        }
        return next;
      });
    },
    []
  );
  const [origin, setOrigin] = useState<Origin | null>(null);
  // Unknown until /api/diff responds. Keeping this tri-state prevents provider
  // discovery from starting before the server reports that AI is enabled.
  const [aiEnabled, setAiEnabled] = useState<boolean | null>(null);
  const aiUIEnabled = aiEnabled === true;
  const guideVisible = aiUIEnabled && guideOpen;
  const [gitUser, setGitUser] = useState<string | undefined>();
  const [isWSL, setIsWSL] = useState(false);
  const [reviewMode, setReviewMode] = useState<string | null>(null);
  const [diffType, setDiffType] = useState<string>("uncommitted");
  const [gitContext, setGitContext] = useState<GitContext | null>(null);
  const [workspaceDiffOptions, setWorkspaceDiffOptions] = useState<
    DiffOption[] | null
  >(null);
  // Two bases:
  //   selectedBase  — what the picker is currently showing (UI intent).
  //                   Updates immediately when the user picks, so the chip
  //                   feels responsive.
  //   committedBase — the base the server last computed the patch against.
  //                   Drives file-content fetches. Only updates after
  //                   /api/diff/switch returns, so we never pair an old
  //                   patch with a new base's file contents (race that
  //                   produced "trailing context mismatch" warnings).
  const [selectedBase, setSelectedBase] = useState<string | null>(null);
  const [committedBase, setCommittedBase] = useState<string | null>(null);
  const lifecycle = useReviewLifecycle();
  const discussions = useReviewDiscussionState(
    snapshotId,
    lifecycle.ready ? lifecycle.review?.id : undefined
  );
  const semanticDiffUsable = semanticDiffEnabled && semanticDiffAvailable;
  const callFlowAvailable = callFlowEnabled && callFlowAdvert.available;
  const { state: callFlowAnalysis, retry: retryCallFlowAnalysis } =
    useCallFlowAnalysis(snapshotId, callFlowAvailable);
  const [isFetchingBase, setIsFetchingBase] = useState(false);
  // Which left panel is showing. The persisted value (Settings, written
  // through the coupled setters in config/review-view) decides what a review
  // OPENS on unless a last-used view is recorded; the header toggle is a
  // session control layered over both — it NEVER writes the persisted
  // view/diff pair. Changing the default is an explicit Settings act, not a
  // side effect of looking at another view mid-review; the toggle only
  // records its choice as the last-used memo. With no cookie at all the
  // registry default (Tree) decides.
  const persistedPanelView = useConfigValue("reviewPanelView");
  const lastUsedPanelView = useConfigValue("reviewPanelViewLastUsed");
  const [sessionPanelView, setSessionPanelView] = useState<
    "sections" | "commits" | "tree" | null
  >(null);
  const panelView: "sections" | "commits" | "tree" =
    sessionPanelView ?? lastUsedPanelView ?? persistedPanelView;
  const selectPanelView = useCallback(
    (view: "sections" | "commits" | "tree") => {
      setSessionPanelView(view);
      // Commits is session-only by design (never an opening view), so it is
      // never recorded — picking it leaves last-used at its previous value.
      if (view !== "commits") {
        configStore.set("reviewPanelViewLastUsed", view);
      }
    },
    []
  );
  // The caller pinned this session's opening diff type and/or base (CLI
  // flags). Mount effects must not auto-switch the diff or self-heal the
  // persisted panel pair for such a session.
  const [openStatePinned, setOpenStatePinned] = useState(false);
  const [agentCwd, setAgentCwd] = useState<string | null>(null);
  const [isLoadingDiff, setIsLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [isSendingFeedback, setIsSendingFeedback] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  const [submitted, setSubmitted] = useState<
    "approved" | "feedback" | "exited" | false
  >(false);
  // The agent that opened this review closed it (POST /api/host/close); the
  // reviewer's unsent comments stay in the draft for a reopen.
  const [agentClosed, setAgentClosed] = useState<{
    unsentAnnotations: number;
  } | null>(null);
  const [showExitWarning, setShowExitWarning] = useState(false);
  // A committed review-level note waiting for its one-render deferred submit
  // (the payload builders close over `allAnnotations`, so the send has to wait
  // for the render that carries the note). L3: cleared only on submission
  // SUCCESS — a failed POST keeps it armed and the next primary invocation
  // retries; `dispatched` marks the one automatic submit after the commit.
  const [pendingNoteSubmit, setPendingNoteSubmit] = useState<{
    noteId: string;
    dispatched: boolean;
  } | null>(null);
  // Compact/touch decision surfaces: composer items open DecisionNoteDialog,
  // confirm items open one ConfirmDialog (the desktop popover lives inside
  // DecisionControl; compact has no popover to morph). L2: only the item ID
  // is state — the dialog contents resolve from the LIVE spec at render, so
  // a spec update while a dialog is up can never show or confirm stale copy.
  const [compactDecisionComposer, setCompactDecisionComposer] = useState<
    DecisionMenuItem["id"] | null
  >(null);
  const [compactDecisionConfirm, setCompactDecisionConfirm] = useState<
    DecisionMenuItem["id"] | null
  >(null);
  const [sharingEnabled, setSharingEnabled] = useState(true);
  // Session-constant capability advert from `/api/diff`: 'patch' means the
  // diff is caller-supplied bytes (`plannotator review --patch-file`) with no
  // repository behind it. ABSENT reads as 'vcs', so an old server keeps every
  // affordance exactly as before.
  const [sourceKind, setSourceKind] = useState<ReviewSourceKind>("vcs");
  const isStaticPatch = sourceKind === "patch";
  const [repoInfo, setRepoInfo] = useState<{
    display: string;
    branch?: string;
  } | null>(null);

  useEffect(() => {
    document.title = repoInfo
      ? `${repoInfo.display} · Code Review`
      : "Code Review";
  }, [repoInfo]);

  const {
    prMetadata,
    prStackInfo,
    prStackTree,
    prDiffScope,
    prDiffScopeOptions,
    prPatchIncomplete,
    prPatchUpgradeAvailable,
    updatePRSession,
  } = usePRSession();
  const {
    status: reviewProgressStatus,
    persistViewed,
    flush: flushReviewProgress,
  } = useReviewProgress({
    ...(snapshotId !== undefined ? { snapshotId } : {}),
    contextKey: JSON.stringify([prMetadata?.url, committedBase]),
    enabled: !!origin,
    setViewedFiles,
    setSuppressedFiles: setAutoViewSuppressed,
  });
  const reviewHistoryContext =
    snapshotId ?? prMetadata?.url ?? diffData?.gitRef ?? "loading";
  const applyReviewHistory = useCallback(
    (action: ReviewHistoryAction, direction: HistoryDirection) => {
      switch (action.kind) {
        case "code": {
          setAnnotations((current) => {
            const next = applyCollectionMutations(
              current,
              action.mutations,
              direction,
              reviewItemId
            );
            annotationsRef.current = next;
            return next;
          });
          selectedAnnotationIdRef.current =
            direction === "undo"
              ? action.beforeSelection
              : action.afterSelection;
          setSelectedAnnotationId(selectedAnnotationIdRef.current);
          return;
        }
        case "description": {
          setDescriptionAnnotations((current) => {
            const next = applyCollectionMutations(
              current,
              action.mutations,
              direction,
              reviewItemId
            );
            descriptionAnnotationsRef.current = next;
            return next;
          });
          selectedDescriptionAnnotationIdRef.current =
            direction === "undo"
              ? action.beforeSelection
              : action.afterSelection;
          setSelectedDescriptionAnnotationId(
            selectedDescriptionAnnotationIdRef.current
          );
          return;
        }
        case "comment": {
          setCommentAnnotations((current) => {
            const next = applyCollectionMutations(
              current,
              action.mutations,
              direction,
              reviewItemId
            );
            commentAnnotationsRef.current = next;
            return next;
          });
          selectedCommentAnnotationIdRef.current =
            direction === "undo"
              ? action.beforeSelection
              : action.afterSelection;
          setSelectedCommentAnnotationId(
            selectedCommentAnnotationIdRef.current
          );
        }
      }
    },
    []
  );
  const reviewHistory = useUndoHistory<ReviewHistoryAction>({
    context: reviewHistoryContext,
    apply: applyReviewHistory,
  });
  useEffect(() => {
    reviewHistory.clear();
  }, [diffData?.rawPatch, reviewHistory]);
  useEffect(() => {
    if (submitted) {
      reviewHistory.clear();
    }
  }, [reviewHistory, submitted]);

  // The Commits view (linear history rail) exists for plain local git and jj
  // sessions — PR/workspace/GitButler/p4 keep their existing panels. Unlike
  // sections it has NO coupled diff: the review opens on the user's normal
  // default until a commit is clicked, and the clicked sha is never persisted.
  // Declared this early because the global keyboard handler consults it.
  const commitsVcs =
    gitContext?.vcsType === "git" || gitContext?.vcsType === "jj"
      ? gitContext.vcsType
      : null;
  const commitsCapable =
    !prMetadata && reviewMode !== "workspace" && commitsVcs !== null;
  const showCommitsPanel = commitsCapable && panelView === "commits";
  // The diff the session was reviewing before the Commits view's commit
  // clicks (or its HEAD auto-select) took over the single session-global
  // diff — captured on the first non-commit → commit switch, restored when
  // the panel view leaves Commits for the Tree, and cleared by any applied
  // non-commit switch (see fetchDiffSwitch). Ref, not state: it never drives
  // a render, and capture happens inside event handlers.
  const preCommitDiffRef = useRef<CommitViewRestoreTarget | null>(null);

  const prStackCallbacksRef = useRef<
    import("./hooks/use-pr-stack").PRStackCallbacks | null
  >(null);
  const {
    isSwitchingPRScope,
    isLoadingFullDiff,
    handleScopeSelect: handlePRDiffScopeSelect,
    handleLoadFullDiff,
    handlePRSwitch,
  } = usePRStack(prStackCallbacksRef);
  const [reviewDestination, setReviewDestination] = useState<
    "agent" | "platform"
  >(() => {
    const stored = storage.getItem("plannotator-review-dest");
    return stored === "agent" ? "agent" : "platform"; // 'github' (legacy) → 'platform'
  });
  const [showDestinationMenu, setShowDestinationMenu] = useState(false);
  // One-time spotlight pointing first-time PR reviewers at the destination
  // switcher. Renders only after the first-run dialog chain has fully cleared.
  const destToggleRef = useRef<HTMLButtonElement | null>(null);
  const [showDestSpotlight, setShowDestSpotlight] = useState(
    needsDestinationSpotlight
  );
  const dismissDestSpotlight = useCallback(() => {
    markDestinationSpotlightSeen();
    setShowDestSpotlight(false);
  }, []);
  const [isPlatformActioning, setIsPlatformActioning] = useState(false);
  const [platformActionError, setPlatformActionError] = useState<string | null>(
    null
  );
  const [platformUser, setPlatformUser] = useState<string | null>(null);
  // `chooseEvent` (#1611): the dialog offers Comment / Request changes.
  const [platformCommentDialog, setPlatformCommentDialog] = useState<{
    action: PRReviewAction;
    plan: ReviewSubmission;
    chooseEvent: boolean;
  } | null>(null);
  const [platformGeneralComment, setPlatformGeneralComment] =
    useComposerDraftState("platform-general", "");
  // PR/MR pages a completed platform submission posted to; the completion
  // screen links them so the reviewer can always get there with a real click.
  const [platformPostedUrls, setPlatformPostedUrls] = useState<string[]>([]);
  const [platformReviewRecovery, setPlatformReviewRecovery] = useState<{
    rootPrUrl: string;
    recovery: ReviewSubmissionRecovery;
  } | null>(null);
  const [platformRecoveryPersistsRefresh, setPlatformRecoveryPersistsRefresh] =
    useState(false);
  const [platformOpenPR, setPlatformOpenPR] = useState(() => {
    const platformSetting = storage.getItem("plannotator-platform-open-pr");
    if (platformSetting !== null) {
      return platformSetting !== "false";
    }

    const legacyGitHubSetting = storage.getItem("plannotator-github-open-pr");
    if (legacyGitHubSetting !== null) {
      storage.setItem("plannotator-platform-open-pr", legacyGitHubSetting);
      return legacyGitHubSetting !== "false";
    }

    return true;
  });

  // Derived: Platform mode is active when destination is platform AND we have PR/MR metadata
  const platformMode = reviewDestination === "platform" && !!prMetadata;
  // The viewer authored this PR/MR — forges refuse self-approval, so every
  // platform approve path mutes (never disappears) on this flag.
  const prCapabilities = prMetadata
    ? getPRPlatformCapabilities(prMetadata)
    : null;
  // Only platforms that refuse a self-review mute approve / request changes
  // (Bitbucket Cloud lets an author approve their own PR).
  const isOwnPR =
    !!platformUser &&
    prMetadata?.author === platformUser &&
    prCapabilities?.selfReviewBlocked !== false;

  // Platform-aware labels
  const platformLabel = prMetadata ? getPlatformLabel(prMetadata) : "GitHub";
  const mrLabel = prMetadata ? getMRLabel(prMetadata) : "PR";
  const mrNumberLabel = prMetadata ? getMRNumberLabel(prMetadata) : "";
  const displayRepo = prMetadata ? getDisplayRepo(prMetadata) : "";
  // #1611: GitHub has a REQUEST_CHANGES review (refused on your own PR, like
  // approve) and Bitbucket a request-changes decision; GitLab has none, so
  // Request changes posts as a comment there.
  const requestChangesSupported = prCapabilities?.requestChanges === true;
  const requestChangesUnavailableReason = requestChangesSupported
    ? isOwnPR
      ? `You can't request changes on your own pull request on ${platformLabel}.`
      : undefined
    : `${platformLabel} has no request-changes review; this posts as a comment.`;
  const appVersion =
    typeof __APP_VERSION__ === "undefined" ? "0.0.0" : __APP_VERSION__;
  // The server's update advert (the machine's once-a-day check): the Options
  // dot, the menu's command and the toast. The browser never asks GitHub.
  const [updateAdvert, setUpdateAdvert] = useState<UpdateAdvert | null>(null);
  const updateInfo = useUpdateCheck(updateAdvert);
  // True when the compiled CLI will install new releases itself (#1634); the
  // "new version available" toast is then redundant and stays hidden.
  const [autoUpdateActive, setAutoUpdateActive] = useState(false);
  // The update-notice switch for Settings: present when the server reports it.
  const updateCheckSetting = useUpdateCheckSetting();
  // One-time notice after a background auto-update (#1634); the compiled
  // CLI's server attaches it to the initial payload.
  const [autoUpdateNotice, setAutoUpdateNotice] = useState<
    AutoUpdateNotice | undefined
  >();
  const [autoUpdateSetting, setAutoUpdateSetting] = useState<
    { env?: boolean } | undefined
  >();
  useEffect(() => {
    if (!autoUpdateNotice || !claimAutoUpdateNotice(autoUpdateNotice)) {
      return;
    }
    const { title, description } = describeAutoUpdateNotice(autoUpdateNotice);
    const t = setTimeout(() => {
      toast(title, {
        description,
        duration: autoUpdateNotice.kind === "failed" ? 10_000 : 6000,
        position: "top-right",
        action: {
          label: "Release notes",
          onClick: () =>
            window.open(
              autoUpdateNotice.releaseUrl,
              "_blank",
              "noopener,noreferrer"
            ),
        },
        // The failed notice names the update log's path: keep that line selectable
        // so it can be copied (every other toast is select-none, see <Toaster>).
        classNames: {
          toast: "!w-auto",
          description:
            autoUpdateNotice.kind === "failed"
              ? "!text-foreground/70 select-text"
              : "!text-foreground/70",
        },
      });
    }, 1500);
    return () => {
      clearTimeout(t);
    };
  }, [autoUpdateNotice]);

  const identity = useConfigValue("displayName");

  const clearPendingSelection = useCallback(() => {
    setPendingSelection(null);
    setLineAnnotationComposeRequest(null);
  }, []);

  // VS Code editor annotations (only polls when inside VS Code webview)
  const { editorAnnotations, deleteEditorAnnotation } = useEditorAnnotations();

  // External annotations (SSE-based, for any external tool)
  // TODO: Replace !!origin with a dedicated isApiMode boolean (set on /api/diff success/failure).
  // origin is an identity field, not a connectivity signal — the standalone dev server
  // (apps/review/) doesn't set it, so external annotations are silently disabled there.
  // The same !!origin proxy is used elsewhere in this file (draft hook, feedback guard, conditional UI)
  // so this should be addressed as a broader refactor.
  const {
    externalAnnotations,
    updateExternalAnnotation,
    deleteExternalAnnotation,
  } = useExternalAnnotations<CodeAnnotation>({
    enabled: !!origin,
    onSessionClosed: (event) => {
      setAgentClosed(event);
      setSubmitted((current) => current || "exited");
    },
  });
  const agentJobs = useAgentJobs({ enabled: !!origin && aiUIEnabled });

  // Tour dialog state — opens as an overlay instead of a dock panel
  const [tourDialogJobId, setTourDialogJobId] = useState<string | null>(null);

  // Dockview center panel API for the review workspace.
  const [dockApi, setDockApi] = useState<DockviewApi | null>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const needsInitialDiffPanel = useRef(true);
  const semanticDiffAutoFallbackPending = useRef(false);

  // PR context (lifted from sidebar so center dock PR panels can access it)
  const {
    prContext,
    isLoading: isPRContextLoading,
    error: prContextError,
    fetchContext: fetchPRContext,
  } = usePRContext(prMetadata ?? null);
  const prArtifacts = useMemo(
    () => buildPRArtifacts(prMetadata ?? null, prContext),
    [prMetadata, prContext]
  );

  // Sync activeFileIndex from dockview's active panel (wired in handleDockReady)

  const showDiffFile = useCallback(
    (filePath: string, fileOccurrence?: number) => {
      const file = fileNamed(files, filePath, fileOccurrence);
      if (!file) {
        return;
      }
      const occurrence = fileOccurrences(files).get(file);
      const params: ReviewDiffPanelParams = {
        filePath: file.path,
        ...(occurrence !== undefined ? { fileOccurrence: occurrence } : {}),
      };
      const fileIndex = files.indexOf(file);
      semanticDiffAutoFallbackPending.current = false;

      if (!dockApi) {
        setActiveFileIndex(fileIndex);
        return;
      }

      const existing = dockApi.getPanel(REVIEW_DIFF_PANEL_ID);
      if (existing) {
        if (findReviewDiffPanelFile(files, existing.params) === file) {
          if (dockApi.activePanel?.id !== REVIEW_DIFF_PANEL_ID) {
            existing.api.setActive();
          }
          setActiveFileIndex(fileIndex);
          needsInitialDiffPanel.current = false;
          return;
        }

        clearPendingSelection();
        existing.api.updateParameters(params);
        existing.api.setTitle(getFileTabTitle(file.path));
        existing.api.setActive();
      } else {
        clearPendingSelection();
        dockApi.addPanel({
          id: REVIEW_DIFF_PANEL_ID,
          component: REVIEW_PANEL_TYPES.DIFF,
          title: getFileTabTitle(file.path),
          params,
        });
      }

      setActiveFileIndex(fileIndex);
      needsInitialDiffPanel.current = false;
    },
    [dockApi, files, clearPendingSelection]
  );
  const openDiffFile = useCallback(
    (filePath: string) => {
      showDiffFile(filePath);
    },
    [showDiffFile]
  );

  const isCallFlowNodeInPatch = useCallback(
    (node: CallFlowNode): boolean => {
      if (!node.file || !node.line) {
        return false;
      }
      const file = files.find(
        (candidate) =>
          candidate.path === node.file || candidate.oldPath === node.file
      );
      if (!file) {
        return false;
      }
      const end =
        node.endLine && node.endLine >= node.line ? node.endLine : node.line;
      return isLineRangeInPatch(
        file.patch,
        node.line,
        end,
        node.status === "removed" ? "old" : "new"
      );
    },
    [files]
  );

  const handleRequestLineAnnotation = useCallback(
    (filePath: string, range: SelectedLineRange) => {
      const file = files.find(
        (candidate) =>
          candidate.path === filePath || candidate.oldPath === filePath
      );
      if (!file) {
        return;
      }

      setPendingSelection(range);
      nextLineAnnotationComposeRequestId.current += 1;
      setLineAnnotationComposeRequest({
        id: nextLineAnnotationComposeRequestId.current,
        filePath: file.path,
        range,
      });
    },
    [files]
  );

  const handleRevealSearchMatch = useCallback(
    (match: ReviewSearchMatch) => {
      // Respect the surface the user is in. When the all-files panel is active,
      // reveal IN PLACE — AllFilesCodeView scrolls to + highlights the active
      // match via the activeSearchMatch prop. When a single-file panel is active
      // (or there's no dock yet), open the match's file there instead (legacy
      // behavior). Unconditionally activating the all-files panel here would
      // teleport the user out of their tab just for typing a query (reveal also
      // fires on first-match auto-activation, not only on explicit clicks).
      if (dockApi && isAllFilesActiveRef.current) {
        return;
      }
      openDiffFile(match.filePath);
    },
    [dockApi, openDiffFile]
  );

  const {
    searchQuery,
    debouncedSearchQuery,
    isSearchPending,
    isSearchOpen,
    activeSearchMatchId,
    activeSearchMatch,
    activeFileSearchMatches,
    searchMatches,
    searchGroups,
    searchInputRef,
    openSearch,
    closeSearch,
    clearSearch,
    stepSearchMatch,
    handleSearchInputChange,
    handleSelectSearchMatch,
  } = useReviewSearch({
    files,
    activeFilePath: files[activeFileIndex]?.path ?? null,
    onRevealMatch: handleRevealSearchMatch,
  });

  const hasSearchableFiles = files.length > 0;
  const shouldShowFileTree =
    hasSearchableFiles ||
    (reviewMode === "workspace" && !!workspaceDiffOptions?.length) ||
    !!gitContext?.diffOptions?.length ||
    !!gitContext?.worktrees?.length;

  // Merge local + SSE annotations, deduping draft-restored externals against
  // live SSE versions. Prefer the SSE version when both exist (same source,
  // type, and originalText). This avoids the timing issues of an effect-based
  // cleanup — draft-restored externals persist until SSE actually re-delivers them.
  const allAnnotations = useMemo(() => {
    if (externalAnnotations.length === 0) {
      return annotations;
    }

    const local = annotations.filter(
      (a) => !externalAnnotations.some((ext) => isDraftCopyOf(a, ext))
    );

    return [...local, ...externalAnnotations];
  }, [annotations, externalAnnotations]);
  const allAnnotationsRef = useRef(allAnnotations);
  allAnnotationsRef.current = allAnnotations;
  // What the diff surfaces draw inline. Same array when nothing is outdated,
  // so non-PR sessions see no identity change.
  const diffAnnotations = useMemo(
    () =>
      allAnnotations.some((a) => a.outdated)
        ? allAnnotations.filter((a) => !a.outdated)
        : allAnnotations,
    [allAnnotations]
  );

  // Auto-save code annotation drafts
  // Only once the diff snapshot is known and progress support is settled:
  // before that the status reads 'unsupported' (no snapshot yet), and a
  // true -> false flip would flash the draft banner for a viewed-only draft.
  const draftPersistsViewedFiles =
    !!snapshotId &&
    (reviewProgressStatus === "unsupported" ||
      reviewProgressStatus === "error");
  const {
    initialDraftChecked,
    draftBanner,
    restoreDraft,
    getDraftGeneration,
    dismissDraft,
    adoptDraftTarget,
  } = useCodeAnnotationDraft({
    annotations: allAnnotations,
    descriptionAnnotations,
    commentAnnotations,
    viewedFiles,
    autoViewSuppressed,
    isApiMode: !!origin && (!lifecycle.review || lifecycle.ready),
    submitted: !!submitted,
    onDraftTargetMerge: (items) => {
      draftTargetMergeRef.current(items);
    },
    persistViewedFiles: draftPersistsViewedFiles,
  });
  const draftPersistsViewedFilesRef = useRef(draftPersistsViewedFiles);
  draftPersistsViewedFilesRef.current = draftPersistsViewedFiles;
  const dismissDraftRef = useRef(dismissDraft);
  dismissDraftRef.current = dismissDraft;

  // In-place PR / scope switch onto a target holding an unsent draft (#1590):
  // its new items are merged straight into the session (no blocking banner),
  // re-checked against the diff now on screen, and autosave then saves the
  // merge under the new target. Reassigned every render so it always sees
  // the switched-to diff.
  const draftTargetMergeRef = useRef<(items: CodeDraftMergeItems) => void>(
    () => {}
  );
  draftTargetMergeRef.current = (items) => {
    const merged = prMetadata
      ? reanchorCodeAnnotations(items.annotations, files, {
          ...(snapshotId !== undefined ? { currentSnapshot: snapshotId } : {}),
          patchChanged: items.patchChanged,
          belongsToCurrentDiff: (a) =>
            annotationMatchesPrScope(a, prMetadata.url, prDiffScope),
        })
      : items.annotations;
    if (merged.length > 0) {
      annotationsRef.current = [...annotationsRef.current, ...merged];
      setAnnotations(annotationsRef.current);
    }
    if (items.descriptionAnnotations.length > 0) {
      setDescriptionAnnotations((prev) => [
        ...prev,
        ...items.descriptionAnnotations,
      ]);
    }
    if (items.commentAnnotations.length > 0) {
      setCommentAnnotations((prev) => [...prev, ...items.commentAnnotations]);
    }
    const count =
      merged.length +
      items.descriptionAnnotations.length +
      items.commentAnnotations.length;
    toast.success(
      `Restored ${count} unsent comment${count === 1 ? "" : "s"} for this ${mrLabel}`
    );
  };

  const handleRestoreDraft = useCallback(() => {
    reviewHistory.clear();
    const restored = restoreDraft();
    // PR mode (#1590): re-check restored line comments against the diff on
    // screen. When the server served the draft for a different patch, every
    // in-scope line comment is verified (unstamped ones included); otherwise
    // only comments stamped with another snapshot are. Mismatches are marked
    // outdated, never dropped or moved. Local reviews restore untouched.
    const restoredAnnotations = prMetadata
      ? reanchorCodeAnnotations(restored.annotations, files, {
          ...(snapshotId !== undefined ? { currentSnapshot: snapshotId } : {}),
          patchChanged: restored.patchChanged,
          belongsToCurrentDiff: (a) =>
            annotationMatchesPrScope(a, prMetadata.url, prDiffScope),
        })
      : restored.annotations;
    if (restoredAnnotations.length > 0) {
      setAnnotations(
        mergeDiscussionComments(
          restoredAnnotations,
          annotationsRef.current,
          discussions.threads
        )
      );
    }
    if (restored.descriptionAnnotations.length > 0) {
      setDescriptionAnnotations(restored.descriptionAnnotations);
    }
    if (restored.commentAnnotations.length > 0) {
      setCommentAnnotations(restored.commentAnnotations);
    }
    // After a push, a file the reviewer marked Viewed may have changed since.
    const restoredViewed = restorableViewedFiles(
      restored.viewedFiles,
      restored.patchChanged,
      files
    );
    if (restoredViewed.length > 0) {
      setViewedFiles(new Set(restoredViewed));
    }
    if (restored.autoViewSuppressed.length > 0) {
      setAutoViewSuppressed(new Set(restored.autoViewSuppressed));
    }
  }, [
    restoreDraft,
    reviewHistory,
    files,
    prMetadata,
    prDiffScope,
    snapshotId,
    discussions.threads,
  ]);

  // PR mode (#1590): whenever the diff on screen changes (push picked up,
  // layer/full-stack switch, in-place PR switch back), re-check line comments
  // stamped with a different snapshot. Those whose anchor still matches are
  // re-stamped; the rest become outdated. Also remembers the latest layer
  // snapshot per PR, which is what may be posted inline on that PR.
  const knownPrSnapshotsRef = useRef(new Map<string, string>());
  useEffect(() => {
    if (!prMetadata || !snapshotId) {
      return;
    }
    if (prDiffScope !== "full-stack") {
      knownPrSnapshotsRef.current.set(prMetadata.url, snapshotId);
    }
    const next = reanchorCodeAnnotations(annotationsRef.current, files, {
      currentSnapshot: snapshotId,
      belongsToCurrentDiff: (a) =>
        annotationMatchesPrScope(a, prMetadata.url, prDiffScope),
    });
    if (next !== annotationsRef.current) {
      annotationsRef.current = next;
      setAnnotations(next);
    }
  }, [snapshotId, files, prMetadata, prDiffScope]);

  // Agent Instructions — copy a clipboard payload teaching external agents
  // (Claude Code, Codex, etc.) how to POST review comments into this session
  // via /api/external-annotations. The instruction body lives in a separate
  // module (utils/review-agent-instructions.ts) so it's easy to edit independently.
  const handleCopyAgentInstructions = useCallback(async () => {
    const payload = buildReviewAgentInstructions(
      new URL(".", window.location.href).href.replace(/\/$/, "")
    );
    if (await copyTextToClipboard(payload)) {
      toast.success("Agent instructions copied");
    } else {
      toast.error("Failed to copy");
    }
  }, []);

  // AI Chat
  const [aiAvailable, setAiAvailable] = useState(false);
  const [aiProviders, setAiProviders] = useState<
    {
      id: string;
      name: string;
      capabilities: Record<string, boolean>;
      models?: { id: string; label: string; default?: boolean }[];
    }[]
  >([]);
  const [aiDefaultProvider, setAiDefaultProvider] = useState<string | null>(
    null
  );
  const { aiConfig, applyConfigChange } = useAIProviderConfig({
    providers: aiProviders,
    defaultProvider: aiDefaultProvider,
    available: aiAvailable,
    origin,
  });
  // Explicit provider activation: runs deferred (Codex) model discovery on a
  // user gesture and merges the refreshed metadata, so the model picker and
  // reasoning-effort control populate past the static fallback. Never called
  // on load — that would reintroduce the eager `codex app-server` spawn.
  const activateAIProvider = useAIProviderActivation({
    // Only providers the server lists for Ask AI: a saved id that the
    // resolver has not replaced yet (e.g. codex-sdk on a session-bridge
    // server) must not start that provider's discovery.
    providers: aiProviders,
    onCapabilities: (providers, defaultProvider) => {
      setAiProviders(providers);
      setAiDefaultProvider(defaultProvider);
    },
  });
  // The explicit choice marker is shared, so resolving this in either app
  // suppresses the chooser everywhere without release-version milestones.
  const [showLookAndFeel, setShowLookAndFeel] = useState(
    needsLookAndFeelAnnouncement
  );
  const dismissLookAndFeel = useCallback(() => {
    configStore.set("gridEnabled", gridEnabled);
    markLookAndFeelChoiceResolved();
    setShowLookAndFeel(false);
  }, [gridEnabled]);
  // One-time guided-review intro dialog + header Guide-button hint. The hint
  // (shimmer + dot) is independent of the dialog: it runs until the first
  // Guide click, even for users who dismissed the dialog without reading.
  const [showGuideIntro, setShowGuideIntro] = useState(needsGuideIntro);
  const [guideHintActive, setGuideHintActive] = useState(needsGuideHint);
  // FIRST in the dialog chain (guide intro → look-and-feel → review setup →
  // edit mode). The intro only shows when a Guide button exists to point at
  // (hasSearchableFiles) — on an empty diff it is skipped WITHOUT consuming
  // the one-shot cookie, so the next session with files shows it. The other
  // chain dialogs' gates must use this same visibility (not the raw
  // showGuideIntro), or an empty diff would block them forever.
  //
  // Eligibility is LATCHED at the first post-load render (dialogs only mount
  // once isLoading clears, so the latch is always set before they render):
  // hasSearchableFiles changes on mid-session diff switches, and an
  // empty→non-empty switch must not pop the intro over work in progress or
  // yank an open look-and-feel dialog out from under the user.
  const guideIntroEligibleRef = useRef<boolean | null>(null);
  if (!isLoading && guideIntroEligibleRef.current === null) {
    guideIntroEligibleRef.current = hasSearchableFiles;
  }
  const guideIntroVisible =
    aiUIEnabled && showGuideIntro && guideIntroEligibleRef.current === true;
  // Ack the hint on ANY path that opens the guide — keyboard shortcut,
  // job-completion auto-open, job cards — not just the header button's own
  // onClick; otherwise the shimmer resumes after the user closes a guide
  // they already used.
  useEffect(() => {
    if (!guideOpen || !guideHintActive) {
      return;
    }
    markGuideHintSeen();
    setGuideHintActive(false);
  }, [guideOpen, guideHintActive]);
  // One-time Edit Mode (edit-to-suggest) announcement. LAST in the dialog
  // chain (guide intro → look-and-feel → edit mode) — the
  // chain dialogs never stack. Skipped forever when the user already enabled
  // the setting from Settings (latched at mount so enabling from the dialog
  // itself doesn't unmount it mid-click).
  const [editModeIntroPending, setEditModeIntroPending] = useState(
    () => needsEditModeAnnouncement() && !configStore.get("editSuggestions")
  );
  const editModeIntroVisible = editModeAnnouncementCanShow({
    announcementPending: editModeIntroPending,
    isLoading,
    guideIntroVisible,
    lookAndFeelVisible: showLookAndFeel,
  });
  const dismissEditModeIntro = useCallback(() => {
    markEditModeAnnouncementSeen();
    setEditModeIntroPending(false);
  }, []);
  const enableEditModeIntro = useCallback(() => {
    enableEditSuggestionsFromAnnouncement();
    setEditModeIntroPending(false);
  }, []);
  // One-time token hover card announcement. LAST in the dialog chain (guide
  // intro → look-and-feel → edit mode → token hover) — the
  // chain dialogs never stack. Latched at mount so choosing a trigger inside
  // the dialog does not unmount it mid-click; a user who already has a
  // non-default trigger never sees it (resolveTokenHoverAnnouncementPending).
  const [tokenHoverIntroPending, setTokenHoverIntroPending] = useState(
    resolveTokenHoverAnnouncementPending
  );
  const dismissTokenHoverIntro = useCallback(() => {
    markTokenHoverAnnouncementSeen();
    setTokenHoverIntroPending(false);
  }, []);
  // Retiring the announcement for a reviewer who already chose a trigger is a
  // WRITE, so it belongs here rather than in the state initializer above.
  useEffect(() => {
    if (shouldConsumeTokenHoverAnnouncement()) {
      markTokenHoverAnnouncementSeen();
    }
  }, []);
  // One-time terminal-tools announcement (Plannotator TUI + Herdr Annotate).
  // LAST in the dialog chain, after every dialog that asks the reviewer to
  // decide something. Latched at mount like its siblings: the dismiss writes
  // the cookie, and re-reading it per render would unmount the dialog under
  // its own click handler.
  const [terminalToolsIntroPending, setTerminalToolsIntroPending] = useState(
    needsTerminalToolsAnnouncement
  );
  const dismissTerminalToolsIntro = useCallback(() => {
    markTerminalToolsAnnouncementSeen();
    setTerminalToolsIntroPending(false);
  }, []);
  // One-time "Ask this session" announcement, after the terminal-tools one
  // (never on the same load). Latched at mount for the same reason.
  const [askSessionIntroPending, setAskSessionIntroPending] = useState(
    askSessionAnnouncementPendingThisLoad
  );
  const dismissAskSessionIntro = useCallback(() => {
    markAskSessionAnnouncementSeen();
    setAskSessionIntroPending(false);
  }, []);
  // The `plannotator` agent tool switch (Settings row + the one-time offer on
  // Pi and OpenCode 2), from the server's serverConfig.
  const agentTool = useAgentToolSetting();
  // One-time offer to turn the agent tool on, after the terminal-tools
  // announcement (never on the same load). Latched at mount for the same reason.
  const [agentToolIntroPending, setAgentToolIntroPending] = useState(
    agentToolAnnouncementPendingThisLoad
  );
  const dismissAgentToolIntro = useCallback(() => {
    markAgentToolAnnouncementSeen();
    setAgentToolIntroPending(false);
  }, []);
  // "Turn it on": the offer stays open to show the outcome, so only the
  // cookie is written here; Done closes it.
  const saveAgentTool = agentTool.save;
  const turnOnAgentTool = useCallback(async () => {
    await saveAgentTool(true);
    markAgentToolAnnouncementSeen();
  }, [saveAgentTool]);
  const aiChat = useAIChat({
    patch: diffData?.rawPatch ?? "",
    diffType,
    base: committedBase,
    ...(diffData?.aiReviewContext !== undefined
      ? { reviewContext: diffData.aiReviewContext }
      : {}),
    viewing: isAllFilesActive
      ? { scope: "all" }
      : {
          scope: "file",
          ...(files[activeFileIndex]?.path !== undefined
            ? { filePath: files[activeFileIndex].path }
            : {}),
        },
    providerId: aiConfig.providerId,
    model: aiConfig.model,
    reasoningEffort: aiConfig.reasoningEffort,
    sessionBridge: isSessionBridgeProvider(
      aiProviders.find((p) => p.id === aiConfig.providerId)
    ),
  });
  const {
    messages: aiMessages,
    isCreatingSession: aiIsCreatingSession,
    isStreaming: aiIsStreaming,
    permissionRequests: aiPermissionRequests,
    respondToPermission: respondToAIPermission,
    ask: askAI,
    abort: abortAI,
    resetSession: resetAISession,
    sessionId: aiSessionId,
  } = aiChat;

  // The other half of the held-modifier gesture. The diff views paint
  // `pn-token-nav` from the pointer ENTER event, which covers "hold the key,
  // then move onto a symbol" but neither half of the gesture modifier mode
  // exists for: a key going down over a parked pointer, and the release after
  // it, fire no pointer event at all. The hook reports those two transitions
  // and this paints them, so the affordance and the card arrive and leave
  // together — which is the composite gesture the mode is modelled on.
  //
  // It lives here rather than in the views because both are compiled into the
  // portable guides.show viewer and their prop signatures must not move.
  const navAffordanceRef = useRef<HTMLElement | null>(null);
  const handleModifierGate = useCallback(
    (armed: boolean, tokenElement: HTMLElement | null) => {
      const previous = navAffordanceRef.current;
      // The pointer can drift to a neighbour while the key is held: that token
      // was painted by its own enter event, and this one was left painted by an
      // arm. Both come off.
      if (previous && previous !== tokenElement) {
        previous.classList.remove("pn-token-nav");
      }
      navAffordanceRef.current = null;
      if (!tokenElement) {
        return;
      }
      if (!armed) {
        tokenElement.classList.remove("pn-token-nav");
        return;
      }
      tokenElement.classList.add("pn-token-nav");
      navAffordanceRef.current = tokenElement;
    },
    []
  );
  // `off` never reaches the hook: it is enforced below by withholding the
  // handler props entirely, so the diff views wire no listeners at all.
  const tokenHover = useTokenHover(snapshotId, {
    mode: tokenHoverTrigger === "modifier" ? "modifier" : "hover",
    delayMs: tokenHoverDelay,
    onModifierGate: handleModifierGate,
  });

  const closeTokenHover = tokenHover.close;

  const { codeNav, showReferences, handleCodeNavRequest } = useReferencePanel({
    dockApi,
    ...(snapshotId !== undefined ? { snapshotId } : {}),
    hasReferenceSource: isStaticPatch || !!(gitContext || agentCwd),
    closeTokenHover,
    guideOpen,
    onShowReferences: closeGuide,
    sourcePanelId: isCallFlowActive
      ? REVIEW_CALL_FLOW_PANEL_ID
      : isSemanticDiffActive
        ? REVIEW_SEMANTIC_DIFF_PANEL_ID
        : isAllFilesActive
          ? REVIEW_ALL_FILES_PANEL_ID
          : REVIEW_DIFF_PANEL_ID,
  });

  // Which capabilities request has settled, keyed by its input: on the render
  // where aiUIEnabled changes the key no longer matches, so nothing reads a
  // stale "settled" (the agent tool offer waits on this to know whether the
  // "Ask this session" announcement can still take the load).
  const [aiCapabilitiesSettledFor, setAiCapabilitiesSettledFor] = useState<
    boolean | null
  >(null);
  const aiCapabilitiesSettled = aiCapabilitiesSettledFor === aiUIEnabled;
  // Check AI capabilities only after /api/diff confirms AI is enabled.
  useEffect(() => {
    if (!aiUIEnabled) {
      setAiAvailable(false);
      setAiProviders([]);
      setAiDefaultProvider(null);
      setAiCapabilitiesSettledFor(false);
      return;
    }
    let cancelled = false;
    fetch("/api/ai/capabilities")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.available) {
          setAiAvailable(true);
          const providers = data.providers ?? [];
          setAiProviders(providers);
          setAiDefaultProvider(data.defaultProvider ?? null);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setAiCapabilitiesSettledFor(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [aiUIEnabled]);

  // Provider/model/effort selection logic lives in the shared hook above; the
  // app only composes the session reset (the hook can't own it — see the cycle
  // note in useAIProviderConfig).
  const handleAIConfigChange = useCallback(
    (config: {
      providerId?: string | null;
      model?: string | null;
      reasoningEffort?: string | null;
    }) => {
      // Switching the picker to a provider is an explicit gesture — activate it
      // so its deferred model discovery (Codex) refreshes the advertised list.
      if (config.providerId) {
        activateAIProvider(config.providerId);
      }
      applyConfigChange(config);
      resetAISession();
    },
    [activateAIProvider, applyConfigChange, resetAISession]
  );

  // "Ask this session": the busy choice re-asks with a busy policy. There is
  // no fallback to another provider: a server with a bridge offers nothing
  // else. Only wired when the server offers a bridge, so other hosts render as
  // before.
  const retryAI = aiChat.retry;
  const hasSessionBridge = useMemo(
    () => aiProviders.some(isSessionBridgeProvider),
    [aiProviders]
  );
  const handleSessionAskAction = useCallback(
    (questionId: string, action: SessionAskAction) => {
      void retryAI(questionId, { busyPolicy: action });
    },
    [retryAI]
  );

  // Opening the Ask AI sidebar tab with a provider selected is the other
  // explicit gesture that should surface the provider's real model list.
  const aiSurfaceOpen =
    reviewSidebar.isOpen && reviewSidebar.activeTab === "ai";
  useEffect(() => {
    if (discussions.supported || !aiAvailable || !aiSurfaceOpen) {
      return;
    }
    activateAIProvider(aiConfig.providerId);
  }, [
    aiAvailable,
    aiSurfaceOpen,
    aiConfig.providerId,
    activateAIProvider,
    discussions.supported,
  ]);

  const handleViewAIResponse = useCallback(
    (questionId?: string) => {
      openReviewSidebar("ai");
      if (questionId) {
        setScrollToQuestionId(questionId);
        setTimeout(() => {
          setScrollToQuestionId(null);
        }, 500);
      }
    },
    [openReviewSidebar]
  );

  const selectCodeNav = codeNav.select;
  const handleScrollToAILines = useCallback(
    (
      filePath: string,
      lineStart: number,
      lineEnd: number,
      side: "old" | "new",
      fileOccurrence?: number
    ) => {
      if (!filePath) {
        return;
      }
      if (!guideOpen && !files.some((file) => file.path === filePath)) {
        showReferences(null);
        selectCodeNav({ filePath, line: lineStart, side });
        return;
      }
      // While the guide takeover is open, the dock is only CSS-hidden — the
      // openDiffFile call would silently switch the hidden dock's file (an
      // unexpected diff on leaving the guide) and reveal nothing on screen.
      // Route the jump through the guide's reveal channel instead: the section
      // containing the file expands/focuses/scrolls, and the selection below
      // lands in that viewer.
      if (guideOpen) {
        setGuideRevealFile((prev) => ({
          path: filePath,
          token: (prev?.token ?? 0) + 1,
        }));
      } else {
        showDiffFile(filePath, fileOccurrence);
      }
      // Set a selection to highlight the lines
      setPendingSelection({
        start: lineStart,
        end: lineEnd,
        side: side === "new" ? "additions" : "deletions",
      });
    },
    [showDiffFile, guideOpen, files, showReferences, selectCodeNav]
  );

  // AI messages overlapping the current selection in a GIVEN file (toolbar
  // history). File-aware so the all-files surface can ask for its own active
  // file instead of inheriting the single-file panel's focus.
  const getAIHistoryForFile = useCallback(
    (filePath: string) => {
      if (!pendingSelection) {
        return [];
      }
      const selStart = Math.min(pendingSelection.start, pendingSelection.end);
      const selEnd = Math.max(pendingSelection.start, pendingSelection.end);
      const side = pendingSelection.side === "additions" ? "new" : "old";
      return aiMessages.filter((m) => {
        const q = m.question;
        return (
          q.filePath === filePath &&
          q.side === side &&
          q.lineStart != null &&
          q.lineEnd != null &&
          q.lineStart <= selEnd &&
          q.lineEnd >= selStart
        );
      });
    },
    [pendingSelection, aiMessages]
  );

  // Single-file surface variant (focused file = files[activeFileIndex]).
  const aiHistoryForSelection = useMemo(() => {
    const file = files[activeFileIndex];
    return file ? getAIHistoryForFile(file.path) : [];
  }, [files, activeFileIndex, getAIHistoryForFile]);

  // Click AI marker in diff → scroll sidebar to that Q&A
  const [scrollToQuestionId, setScrollToQuestionId] = useState<string | null>(
    null
  );
  const handleClickAIMarker = useCallback(
    (questionId: string) => {
      setScrollToQuestionId(questionId);
      openReviewSidebar("ai");
      // Clear after a tick so it can re-trigger for the same question
      setTimeout(() => {
        setScrollToQuestionId(null);
      }, 500);
    },
    [openReviewSidebar]
  );

  // General AI question from sidebar input
  const handleAskGeneral = useCallback(
    (question: string) => {
      askAI({ prompt: question });
    },
    [askAI]
  );

  // Resizable panels
  const panelResize = useResizablePanel({
    storageKey: "plannotator-review-panel-width",
    onSnapClose: () => {
      reviewSidebar.close();
    },
    // Single click on the handle (no drag) collapses it.
    onClick: () => {
      reviewSidebar.close();
    },
  });
  const fileTreeResize = useResizablePanel({
    storageKey: "plannotator-filetree-width",
    defaultWidth: 256,
    minWidth: 160,
    maxWidth: 400,
    side: "left",
    onSnapClose: () => {
      setIsFileTreeOpen(false);
    },
    // Single click on the handle (no drag) collapses it.
    onClick: () => {
      setIsFileTreeOpen(false);
    },
  });
  const isResizing = panelResize.isDragging || fileTreeResize.isDragging;

  // Dockview ready handler — stores API and wires active panel tracking.
  // Initial panel creation happens in the effect below once dockApi is set.
  const handleDockReady = useCallback((event: DockviewReadyEvent) => {
    setDockApi(event.api);

    // Sync activeFileIndex when user switches between dock tabs
    event.api.onDidActivePanelChange((panel) => {
      if (!panel) {
        setIsAllFilesActive(false);
        setIsSemanticDiffActive(false);
        setIsCallFlowActive(false);
        setIsPROverviewActive(false);
        setIsPRArtifactsActive(false);
        setIsDiffPanelActive(false);
        return;
      }
      setIsAllFilesActive(panel.id === REVIEW_ALL_FILES_PANEL_ID);
      setIsSemanticDiffActive(panel.id === REVIEW_SEMANTIC_DIFF_PANEL_ID);
      setIsCallFlowActive(panel.id === REVIEW_CALL_FLOW_PANEL_ID);
      setIsPROverviewActive(panel.id === REVIEW_PR_OVERVIEW_PANEL_ID);
      setIsPRArtifactsActive(panel.id === REVIEW_PR_ARTIFACTS_PANEL_ID);
      setIsDiffPanelActive(isReviewDiffPanelId(panel.id));
      if (!isReviewDiffPanelId(panel.id)) {
        return;
      }
      const file = findReviewDiffPanelFile(filesRef.current, panel.params);
      if (file) {
        setActiveFileIndex(filesRef.current.indexOf(file));
      }
    });

    // Note: we intentionally no longer hide the tab header for a lone diff /
    // all-files / semantic panel. The Split/Unified toggle lives in the tab
    // strip's right-actions slot (ReviewDockRightActions), so the header must
    // stay visible in single-panel diff views — otherwise the toggle would
    // vanish exactly when it's most needed. The trade is a single tab showing
    // in those views, which is acceptable.
  }, []);

  // Open agent job detail as center dock panel
  const handleOpenJobDetail = useCallback(
    (jobId: string) => {
      const api = dockApi;
      if (!api) {
        return;
      }
      const panelId = makeReviewAgentJobPanelId(jobId);
      const existing = api.getPanel(panelId);
      if (existing) {
        existing.api.setActive();
        return;
      }
      const job = agentJobs.jobs.find((j) => j.id === jobId);
      api.addPanel({
        id: panelId,
        component: REVIEW_PANEL_TYPES.AGENT_JOB_DETAIL,
        title: job?.label ?? `Job ${jobId.slice(0, 8)}`,
        params: { jobId },
      });
    },
    [dockApi, agentJobs.jobs]
  );

  // Open tour as a dialog overlay
  const handleOpenTour = useCallback((jobId: string) => {
    setTourDialogJobId(jobId);
  }, []);

  // Open guide as a takeover (manual reopen from a completed job's card, distinct
  // from the auto-open-on-completion effect below).
  const handleOpenGuide = useCallback((jobId: string) => {
    // Cleared in the SAME batch as the id switch: the clear-on-change effect
    // below runs after the new guide's keyed cards have already mounted (child
    // effects fire before parent effects), so a stale reveal would replay
    // against a same-named file in the new guide for one commit.
    setGuideRevealFile(null);
    setActiveGuideJobId(jobId);
    setGuideOpen(true);
  }, []);

  // Dev-only: Cmd/Ctrl+Shift+T toggles the demo tour for fast UI iteration.
  useEffect(() => {
    if (!import.meta.env.DEV) {
      return;
    }
    const handler = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        (e.key === "T" || e.key === "t")
      ) {
        e.preventDefault();
        setTourDialogJobId((prev) =>
          prev === DEMO_TOUR_ID ? null : DEMO_TOUR_ID
        );
      }
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
    };
  }, []);

  // Derive worktree path and base diff type from the composite diffType
  // string. Hand-parsed rather than via shared/review-core's
  // parseWorktreeDiffType: that module imports node:path at top level and
  // cannot enter the browser bundle. activeWorktreePath doubles as the
  // worktree half of "where the review is" for jobMatchesReviewContext —
  // using the SAME parse that drives the sections/tree UI keeps context
  // matching aligned with what's actually on screen.
  const { activeWorktreePath, activeDiffBase } = useMemo(() => {
    if (diffType.startsWith("worktree:")) {
      const rest = diffType.slice("worktree:".length);
      // `worktree:<path>:commit:<sha>` — the sub-type contains a colon, so it
      // needs its own split (mirrors parseWorktreeDiffType server-side).
      const commitIdx = rest.lastIndexOf(":commit:");
      if (
        commitIdx !== -1 &&
        /^commit:[0-9a-f]{4,64}$/i.test(rest.slice(commitIdx + 1))
      ) {
        return {
          activeWorktreePath: rest.slice(0, commitIdx),
          activeDiffBase: rest.slice(commitIdx + 1),
        };
      }
      const lastColon = rest.lastIndexOf(":");
      if (lastColon !== -1) {
        const sub = rest.slice(lastColon + 1);
        if (
          [
            "since-base",
            "local-vs-remote",
            "uncommitted",
            "staged",
            "unstaged",
            "last-commit",
            "branch",
            "merge-base",
            "all",
          ].includes(sub)
        ) {
          return {
            activeWorktreePath: rest.slice(0, lastColon),
            activeDiffBase: sub,
          };
        }
      }
      return { activeWorktreePath: rest, activeDiffBase: "uncommitted" };
    }
    return { activeWorktreePath: null, activeDiffBase: diffType };
  }, [diffType]);

  // Annotations created while a commit:<sha> diff is on screen are stamped
  // with that commit (sha + subject) — their line numbers anchor to the
  // commit's diff-vs-parent, not the working tree, and the feedback export
  // labels them accordingly if the user switches diffs before sending.
  // commitInfo is the sidecar for the ACTIVE commit diff (cleared on switch),
  // so its subject is trusted only when it echoes the active sha.
  const activeCommitContext = useMemo(() => {
    const sha = commitShaFromMode(activeDiffBase);
    if (!sha) {
      return null;
    }
    const info = commitInfo?.sha === sha ? commitInfo : null;
    return {
      sha,
      ...(info?.subject !== undefined ? { subject: info.subject } : {}),
      ...(info?.shortSha !== undefined ? { shortId: info.shortSha } : {}),
    };
  }, [activeDiffBase, commitInfo]);
  const activeGitButlerContext = useMemo(() => {
    if (!activeDiffBase.startsWith("gitbutler:")) {
      return null;
    }
    return {
      diffType: activeDiffBase,
      ...(diffData?.gitRef !== undefined ? { label: diffData.gitRef } : {}),
      ...(committedBase != null ? { base: committedBase } : {}),
      ...(snapshotId !== undefined ? { snapshotId } : {}),
    };
  }, [activeDiffBase, diffData?.gitRef, committedBase, snapshotId]);
  // References (Cmd/Ctrl+click, token hover cards, the References panel) need
  // code that matches the diff on screen. A committed GitButler layer has
  // none; a static patch does, because the server searches the patch itself.
  const referencesAvailable =
    !activeDiffBase.startsWith("gitbutler:stack:") &&
    !activeDiffBase.startsWith("gitbutler:branch:");
  // Open-in-app and editor annotations act on a working tree, and a static
  // patch has none.
  const canUseLiveWorkspaceActions = referencesAvailable && !isStaticPatch;
  const visibleEditorAnnotations = useMemo(
    () => (canUseLiveWorkspaceActions ? editorAnnotations : []),
    [canUseLiveWorkspaceActions, editorAnnotations]
  );
  // Token hover cards ride the same gate as Cmd+click code navigation, plus
  // their own setting. Off means no handler props reach the diff views, so
  // there are no listeners, no requests and no card in the tree.
  const tokenHoverEnabled = referencesAvailable && tokenHoverTrigger !== "off";
  // Announcing a feature this session cannot run is noise, so a stack/branch
  // view skips it — and skips it WITHOUT consuming the cookie, so the next
  // ordinary review still shows it (same rule the guide intro uses for an
  // empty diff). `off` is not part of the availability test: a user who
  // reaches the dialog has, by construction, never chosen a trigger.
  //
  // Eligibility is LATCHED once the initial load clears:
  // referencesAvailable changes on mid-session diff switches, and a
  // stack→ordinary switch must not pop the announcement over work in
  // progress, nor an ordinary→stack switch yank an open one away mid-read.
  //
  // In an effect rather than in the render body: a latch written during render
  // is a side effect React may discard (a concurrent render that never
  // commits would still have stamped the ref). The commit ordering is safe
  // because the gate below independently requires !isLoading, so the render
  // that first clears the flag shows no dialog and the effect has latched
  // before the next one.
  const [tokenHoverAvailable, setTokenHoverAvailable] = useState<
    boolean | null
  >(null);
  useEffect(() => {
    if (isLoading) {
      return;
    }
    setTokenHoverAvailable((current) =>
      current === null ? referencesAvailable : current
    );
  }, [isLoading, referencesAvailable]);
  const tokenHoverIntroVisible = tokenHoverAnnouncementCanShow({
    announcementPending: tokenHoverIntroPending,
    isLoading,
    featureAvailable: tokenHoverAvailable === true,
    guideIntroVisible,
    lookAndFeelVisible: showLookAndFeel,
    editModeVisible: editModeIntroVisible,
  });
  // LAST in the first-run dialog chain: it asks for no decision, so it waits
  // behind every dialog that does. terminalToolsAnnouncementCanShow explains
  // why last rather than first.
  const terminalToolsIntroVisible = terminalToolsAnnouncementCanShow({
    announcementPending: terminalToolsIntroPending,
    isLoading,
    // The code review editor has no archive or shared-session mode; the
    // portable guide viewer never mounts this App.
    readOnlySession: false,
    compact: isCompactTouchLayout,
    otherFirstRunDialogVisible:
      guideIntroVisible ||
      showLookAndFeel ||
      editModeIntroVisible ||
      tokenHoverIntroVisible,
  });
  // After the terminal-tools announcement, and only while this review is
  // actually connected to its agent (Claude Code, Pi, OpenCode) and the Ask AI
  // button is there. It may only open before the reviewer starts working
  // (useFirstRunAnnouncementWindow); otherwise it waits for a later load.
  const askSessionAgent = connectedAskSessionAgent(aiProviders);
  const askSessionEligibleNow = askSessionAnnouncementEligible({
    announcementPending: askSessionIntroPending,
    isLoading,
    connectedAgent: askSessionAgent,
    askAIUsable: aiAvailable,
    readOnlySession: false,
    compact: isCompactTouchLayout,
    otherFirstRunDialogVisible:
      guideIntroVisible ||
      showLookAndFeel ||
      editModeIntroVisible ||
      tokenHoverIntroVisible ||
      terminalToolsIntroVisible,
  });
  const askSessionIntroVisible = useFirstRunAnnouncementWindow({
    pending: askSessionIntroPending,
    armed: !isLoading,
    eligible: askSessionEligibleNow,
  });
  const askSessionShownThisLoad = useLatchedTrue(askSessionIntroVisible);
  // LAST: the one-time offer to turn the `plannotator` agent tool on (Pi and
  // OpenCode 2, where it is off by default). It waits while the "Ask this
  // session" announcement can still take this load (its capabilities answer
  // is outstanding, or it is eligible), so a reviewer never gets both on one
  // load; one who is never connected still gets the offer.
  const agentToolIntroVisible = useFirstRunAnnouncementWindow({
    pending: agentToolIntroPending,
    armed: !isLoading,
    eligible: agentToolAnnouncementEligible({
      announcementPending: agentToolIntroPending,
      isLoading,
      setting: agentTool.setting,
      readOnlySession: false,
      compact: isCompactTouchLayout,
      otherFirstRunDialogVisible:
        guideIntroVisible ||
        showLookAndFeel ||
        editModeIntroVisible ||
        tokenHoverIntroVisible ||
        terminalToolsIntroVisible ||
        askSessionIntroVisible,
      earlierAnnouncementMayShow:
        askSessionShownThisLoad ||
        (askSessionIntroPending &&
          (!aiCapabilitiesSettled || askSessionEligibleNow)),
    }),
  });
  // Read from the host alone: once "Turn it on" succeeds the setting is on,
  // and the open offer must stay to say so.
  const agentToolOfferHost = agentToolOfferHostOf(agentTool.setting);
  const hoveredTokenSymbol = tokenHover.hover?.request.symbol;
  const startTokenHover = tokenHover.onTokenHoverEnter;
  // Stitching lives here, not in the diff views: rebuilding a fragmented
  // identifier is app-only work, and both views are compiled into the portable
  // guide viewer, which must not carry it.
  const handleTokenHoverEnter = useCallback(
    (props: DiffTokenEventBaseProps, filePath: string) => {
      const request = buildTokenHoverRequest(props, filePath);
      if (request) {
        startTokenHover(request, props.tokenElement);
      }
    },
    [startTokenHover]
  );
  const clearCodeNav = codeNav.clear;
  useEffect(() => {
    if (referencesAvailable) {
      return;
    }
    clearCodeNav();
    dockApi?.getPanel(REVIEW_CODE_NAV_PANEL_ID)?.api.close();
  }, [referencesAvailable, clearCodeNav, dockApi]);
  // Turning cards off (or losing the workspace gate) with one already open
  // would otherwise leave it standing over the diff with nothing left to
  // close it: the handler props are gone, so no leave event can arrive.
  useEffect(() => {
    if (tokenHoverEnabled) {
      return;
    }
    closeTokenHover();
  }, [tokenHoverEnabled, closeTokenHover]);
  const handleTokenHoverSelectLocation = useCallback(
    (location: { filePath: string; line: number; column: number }) => {
      closeTokenHover();
      if (!hoveredTokenSymbol) {
        return;
      }
      // Same References flow Cmd+click opens, but described from the CLICKED
      // location: carrying the hover's own charStart and language would tell
      // the server a column in another file and, for a cross-language jump, a
      // language the target file is not written in.
      const detectedLang = detectLanguage(location.filePath);
      handleCodeNavRequest({
        symbol: hoveredTokenSymbol,
        filePath: location.filePath,
        line: location.line,
        charStart: location.column,
        side: "new",
        ...(detectedLang !== undefined ? { language: detectedLang } : {}),
      });
    },
    [handleCodeNavRequest, hoveredTokenSymbol, closeTokenHover]
  );
  const { withPRContext } = useAnnotationFactory(
    prMetadata,
    prStackInfo ? prDiffScope : undefined,
    activeCommitContext,
    activeGitButlerContext,
    files,
    snapshotId
  );

  // A patch of several commits can hold several diffs of one path: the focused
  // one is the one on screen.
  const focusedOrFirstFile = useCallback(
    (filePath: string) => {
      const focused = files[activeFileIndex];
      return focused?.path === filePath
        ? focused
        : files.find((f) => f.path === filePath);
    },
    [files, activeFileIndex]
  );

  // File-aware Ask AI: the all-files surface resolves the owning file itself
  // (its toolbar selection lives in a file the single-file panel may never
  // have focused), so it must NOT go through activeFileIndex.
  const { supported: discussionsSupported, create: createDiscussion } =
    discussions;
  const handleAskAIForFile = useCallback(
    (
      filePath: string,
      question: string,
      selection?: FileAnnotationSelection
    ) => {
      const selected = selection?.range ?? pendingSelection;
      if (!selected) {
        return;
      }
      const file = selection?.file ?? focusedOrFirstFile(filePath);
      if (!file) {
        return;
      }
      const range = annotationRange(file.patch, selected);
      const lineStart = Math.min(range.start, range.end);
      const lineEnd = Math.max(range.start, range.end);
      const side = range.side === "additions" ? "new" : "old";
      const selectedCode = extractLinesFromPatch(
        file.patch,
        lineStart,
        lineEnd,
        side
      );

      if (discussionsSupported) {
        const {
          id: _id,
          type: _type,
          createdAt: _createdAt,
          ...anchor
        } = withPRContext(
          {
            id: "",
            type: "comment",
            createdAt: 0,
            filePath,
            lineStart,
            lineEnd,
            side,
            scope: "line",
          },
          file
        );
        const wholeFile = selection?.contents?.[side];
        const fromFile =
          wholeFile && !isLineRangeInPatch(file.patch, lineStart, lineEnd, side)
            ? selectedFileContext(wholeFile, anchor)
            : "";
        const code =
          fromFile || selectedDiffContext(file.patch, anchor) || selectedCode;
        const fileOccurrence =
          selection?.fileOccurrence ?? fileOccurrences(files).get(file);
        return createDiscussion(
          anchor,
          question,
          code || undefined,
          selection?.guideContext,
          undefined,
          fileOccurrence
        );
      }

      askAI({
        prompt: question,
        filePath,
        lineStart,
        lineEnd,
        side,
        ...(selectedCode ? { selectedCode } : {}),
      });
    },
    [
      askAI,
      files,
      focusedOrFirstFile,
      pendingSelection,
      discussionsSupported,
      createDiscussion,
      withPRContext,
    ]
  );

  // Single-file surface: the focused file IS files[activeFileIndex].
  const handleAskAI = useCallback(
    (question: string) => {
      const file = files[activeFileIndex];
      if (!file) {
        return;
      }
      return handleAskAIForFile(file.path, question);
    },
    [activeFileIndex, files, handleAskAIForFile]
  );

  // Context rule shared by both auto-open effects below (and mirrored by
  // GuideScreen's matchesContext): a job stamped with a PR url only belongs
  // to that PR; a job with no PR url only belongs to local-diff mode, further
  // scoped to the specific worktree (or main tree) it was launched against.
  // Auto-opening a job from a DIFFERENT context than what's on screen would
  // rip the reviewer away from what they're currently looking at into an
  // unrelated PR/diff/worktree's artifact.
  const jobMatchesCurrentContext = useCallback(
    (job: AgentJobInfo) =>
      jobMatchesReviewContext(job, prMetadata?.url, activeWorktreePath),
    [prMetadata, activeWorktreePath]
  );

  useEffect(() => {
    if (
      guideOpen &&
      (activeGuideJobId ||
        agentJobs.jobs.some(
          (job) =>
            job.provider === "guide" &&
            job.status === "done" &&
            jobMatchesCurrentContext(job)
        ))
    ) {
      setGuideVisited(true);
    }
  }, [guideOpen, activeGuideJobId, agentJobs.jobs, jobMatchesCurrentContext]);

  // A `saved:{id}` guide has no AgentJobInfo, so GuideScreen's context match
  // passes trivially (unknown ids are tolerated by design, for the demo path).
  // Without this, switching PR or worktree while a saved guide is open would
  // leave it mounted over the NEW context's diff with a stale `moved` flag.
  // Clear it on any review-context switch — simplest and predictable; the
  // user can reopen it from the Previous guides list. Live job ids are left
  // alone: GuideScreen's own matchesContext already handles them.
  useEffect(() => {
    setActiveGuideJobId((prev) => (prev?.startsWith("saved:") ? null : prev));
  }, [prMetadata?.url, activeWorktreePath]);

  // Auto-open tour dialog when a tour job completes — scoped to the current
  // review context, same rule and same deferred-open semantics as the guide
  // effect below (an away-context tour stays unmarked so it opens when the
  // reviewer returns to its context).
  const tourAutoOpenRef = useRef(new Set<string>());
  useEffect(() => {
    for (const job of agentJobs.jobs) {
      if (
        job.provider !== "tour" ||
        job.status !== "done" ||
        tourAutoOpenRef.current.has(job.id)
      ) {
        continue;
      }
      if (!jobMatchesCurrentContext(job)) {
        continue;
      }
      tourAutoOpenRef.current.add(job.id);
      setTourDialogJobId(job.id);
    }
  }, [agentJobs.jobs, jobMatchesCurrentContext]);

  // Auto-switch to the guide takeover when a guide job completes — mirrors the
  // tour dialog's auto-open above, including the same caveat: on an SSE
  // snapshot that already contains a done guide job (e.g. a page reload while
  // one is in flight from a previous session), the ref-Set dedupe treats it as
  // "not yet seen" and opens the guide takeover immediately. That matches
  // tour's existing behavior; kept consistent rather than special-cased here.
  const guideAutoOpenRef = useRef(new Set<string>());
  const guideWasOpenRef = useRef(guideOpen);
  useEffect(() => {
    // Leaving a pending guide opts out of its completion takeover, not its job.
    if (guideWasOpenRef.current && !guideOpen) {
      for (const job of agentJobs.jobs) {
        if (job.provider === "guide" && jobMatchesCurrentContext(job)) {
          guideAutoOpenRef.current.add(job.id);
        }
      }
    }
    guideWasOpenRef.current = guideOpen;
  }, [guideOpen, agentJobs.jobs, jobMatchesCurrentContext]);
  useEffect(() => {
    for (const job of agentJobs.jobs) {
      if (
        job.provider !== "guide" ||
        job.status !== "done" ||
        guideAutoOpenRef.current.has(job.id)
      ) {
        continue;
      }
      if (!jobMatchesCurrentContext(job)) {
        // Deliberately left OUT of guideAutoOpenRef: marking it here would
        // permanently suppress the auto-open. Leaving it unmarked means that
        // if the reviewer later returns to THIS job's context (switches back
        // to that PR, or back to local-diff mode), this same effect re-runs,
        // still sees it as "not yet seen", and auto-opens it then — the
        // desired "your guide finished while you were elsewhere" behavior.
        continue;
      }
      guideAutoOpenRef.current.add(job.id);
      setGuideRevealFile(null); // same-batch clear — see handleOpenGuide
      setActiveGuideJobId(job.id);
      setGuideOpen(true);
    }
  }, [agentJobs.jobs, jobMatchesCurrentContext]);

  // Standalone/demo mode (no origin ⇒ no real agent-jobs backend): opening the
  // guide takeover shows the demo fixture so the UI can be iterated on without
  // a live agent run, same spirit as the dev-only demo tour toggle below.
  useEffect(() => {
    if (import.meta.env.DEV && guideOpen && !origin && !activeGuideJobId) {
      setGuideRevealFile(null); // same-batch clear — see handleOpenGuide
      setActiveGuideJobId(DEMO_GUIDE_ID);
    }
  }, [guideOpen, origin, activeGuideJobId]);

  // Open the combined PR overview (summary + checks + comments) as a center dock panel
  const openPROverviewPanel = useCallback(() => {
    const api = dockApi;
    if (!api) {
      return;
    }
    const existing = api.getPanel(REVIEW_PR_OVERVIEW_PANEL_ID);
    if (existing) {
      existing.api.setActive();
      return;
    }
    api.addPanel({
      id: REVIEW_PR_OVERVIEW_PANEL_ID,
      component: REVIEW_PANEL_TYPES.PR_OVERVIEW,
      title: "PR Overview",
    });
  }, [dockApi]);

  // Open the hosted PR/MR attachment gallery as a center dock panel.
  const openPRArtifactsPanel = useCallback(() => {
    const api = dockApi;
    if (
      !api ||
      !prMetadata ||
      !getPRPlatformCapabilities(prMetadata).artifacts
    ) {
      return;
    }
    const existing = api.getPanel(REVIEW_PR_ARTIFACTS_PANEL_ID);
    if (existing) {
      existing.api.setActive();
      return;
    }
    api.addPanel({
      id: REVIEW_PR_ARTIFACTS_PANEL_ID,
      component: REVIEW_PANEL_TYPES.PR_ARTIFACTS,
      title: `${getMRLabel(prMetadata)} Artifacts`,
    });
  }, [dockApi, prMetadata]);

  // A switch to local review must not leave a hosted-review panel behind.
  useEffect(() => {
    if (prMetadata !== null) {
      return;
    }
    dockApi?.getPanel(REVIEW_PR_ARTIFACTS_PANEL_ID)?.api.close();
  }, [dockApi, prMetadata]);

  const openAllFilesPanel = useCallback(() => {
    if (!dockApi) {
      return;
    }
    semanticDiffAutoFallbackPending.current = false;
    const existing = dockApi.getPanel(REVIEW_ALL_FILES_PANEL_ID);
    if (existing) {
      existing.api.setActive();
      return;
    }
    dockApi.addPanel({
      id: REVIEW_ALL_FILES_PANEL_ID,
      component: REVIEW_PANEL_TYPES.ALL_FILES,
      title: "All files",
    });
  }, [dockApi]);

  const openSemanticDiffPanel = useCallback(
    (options?: { autoFallbackOnError?: boolean }) => {
      if (!dockApi) {
        return;
      }
      semanticDiffAutoFallbackPending.current =
        options?.autoFallbackOnError === true;
      if (!semanticDiffUsable) {
        openAllFilesPanel();
        return;
      }
      const existing = dockApi.getPanel(REVIEW_SEMANTIC_DIFF_PANEL_ID);
      if (existing) {
        existing.api.setActive();
        return;
      }
      dockApi.addPanel({
        id: REVIEW_SEMANTIC_DIFF_PANEL_ID,
        component: REVIEW_PANEL_TYPES.SEMANTIC_DIFF,
        title: "Semantic diff",
      });
    },
    [dockApi, openAllFilesPanel, semanticDiffUsable]
  );

  const openCallFlowPanel = useCallback(() => {
    if (!dockApi || !callFlowEnabled) {
      return;
    }
    const existing = dockApi.getPanel(REVIEW_CALL_FLOW_PANEL_ID);
    if (existing) {
      existing.api.setActive();
      return;
    }
    dockApi.addPanel({
      id: REVIEW_CALL_FLOW_PANEL_ID,
      component: REVIEW_PANEL_TYPES.CALL_FLOW,
      title: "Call flow",
    });
  }, [callFlowEnabled, dockApi]);

  const handleSemanticDiffUnavailable = useCallback(() => {
    semanticDiffAutoFallbackPending.current = false;
    setSemanticDiffAvailable(false);
    dockApi?.getPanel(REVIEW_SEMANTIC_DIFF_PANEL_ID)?.api.close();
    openAllFilesPanel();
  }, [dockApi, openAllFilesPanel]);

  const handleSemanticDiffLoadSuccess = useCallback(() => {
    semanticDiffAutoFallbackPending.current = false;
  }, []);

  const handleSemanticDiffLoadError = useCallback(() => {
    if (!semanticDiffAutoFallbackPending.current) {
      return false;
    }
    if (dockApi?.activePanel?.id !== REVIEW_SEMANTIC_DIFF_PANEL_ID) {
      // The user has already moved on; don't steal focus by auto-opening All files.
      semanticDiffAutoFallbackPending.current = false;
      return false;
    }
    semanticDiffAutoFallbackPending.current = false;
    dockApi?.getPanel(REVIEW_SEMANTIC_DIFF_PANEL_ID)?.api.close();
    openAllFilesPanel();
    return true;
  }, [dockApi, openAllFilesPanel]);

  const applySemanticDiffAdvert = useCallback(
    (semanticDiff?: SemanticDiffAdvert) => {
      if (!semanticDiff) {
        return;
      }
      const available = semanticDiff.available === true;
      setSemanticDiffAvailable(available);
      if (!available) {
        semanticDiffAutoFallbackPending.current = false;
        dockApi?.getPanel(REVIEW_SEMANTIC_DIFF_PANEL_ID)?.api.close();
        if (isSemanticDiffActive) {
          openAllFilesPanel();
        }
      }
    },
    [dockApi, isSemanticDiffActive, openAllFilesPanel]
  );

  const applyCallFlowAdvert = useCallback((callFlow?: CallFlowAdvert) => {
    if (!callFlow) {
      return;
    }
    setCallFlowAdvert(callFlow);
  }, []);

  // Re-advertise both capabilities through the read-only endpoint. Keeping
  // this separate from the settings mutation prevents install completion
  // from superseding a concurrent toggle write.
  const refreshAnalysisAdverts = useCallback(async (): Promise<void> => {
    const response = await fetch("/api/review-analysis", { method: "GET" });
    if (!response.ok) {
      throw new Error("Analysis capabilities could not be refreshed.");
    }
    const data = (await response.json()) as {
      semanticDiff?: SemanticDiffAdvert;
      callFlow?: CallFlowAdvert;
      superseded?: boolean;
    };
    if (data.superseded) {
      throw new Error("The review changed while capabilities were refreshed.");
    }
    if (data.callFlow?.state === "unavailable" && data.callFlow.installable) {
      throw new Error(
        data.callFlow.message ?? "The Call flow install is not visible yet."
      );
    }
    applySemanticDiffAdvert(data.semanticDiff);
    applyCallFlowAdvert(data.callFlow);
    retryCallFlowAnalysis();
  }, [applyCallFlowAdvert, applySemanticDiffAdvert, retryCallFlowAnalysis]);

  const callFlowInstall = useCallFlowInstall(refreshAnalysisAdverts);
  // Call flow is off by default. Enabling it in Settings is the explicit
  // consent gesture for its server-authored managed install; an enabled saved
  // preference keeps that consent across review sessions without another
  // startup dialog.
  useCallFlowAutoInstall(
    callFlowEnabled,
    true,
    callFlowAdvert,
    callFlowInstall
  );
  const callFlowSetupPending =
    callFlowEnabled &&
    callFlowAdvert.installable === true &&
    callFlowAdvert.installPlan !== undefined &&
    callFlowInstall.status.state !== "error";
  const callFlowNavLoading =
    callFlowAnalysis.status !== "ready" &&
    (callFlowAnalysis.status === "loading" ||
      callFlowInstall.status.state === "running" ||
      callFlowSetupPending);
  const callFlowNavError = callFlowInstall.status.state === "error";

  useEffect(() => {
    if (!semanticDiffEnabled) {
      dockApi?.getPanel(REVIEW_SEMANTIC_DIFF_PANEL_ID)?.api.close();
      if (isSemanticDiffActive) {
        openAllFilesPanel();
      }
    }
    if (!callFlowEnabled) {
      dockApi?.getPanel(REVIEW_CALL_FLOW_PANEL_ID)?.api.close();
      if (isCallFlowActive) {
        openAllFilesPanel();
      }
    }
  }, [
    callFlowEnabled,
    dockApi,
    isCallFlowActive,
    isSemanticDiffActive,
    openAllFilesPanel,
    semanticDiffEnabled,
  ]);

  // Turning Call flow on opens its panel. Without this the only sign anything
  // happened is a new sidebar row, so a user who just opted in (intro dialog
  // or Settings) sees nothing and cannot find the install they were promised.
  // Only on the off -> on transition, so it never fights a user who closed it.
  const callFlowWasEnabled = useRef(callFlowEnabled);
  useEffect(() => {
    const turnedOn = callFlowEnabled && !callFlowWasEnabled.current;
    callFlowWasEnabled.current = callFlowEnabled;
    if (turnedOn) {
      openCallFlowPanel();
    }
  }, [callFlowEnabled, openCallFlowPanel]);

  // The shared config store persists both toggles for future sessions. This
  // review-specific handshake also re-advertises capabilities immediately so
  // enabling either layer can take effect without reloading the current review.
  useEffect(() => {
    if (isLoading || !apiModeRef.current) {
      return;
    }
    if (!analysisSettingsInitialized.current) {
      analysisSettingsInitialized.current = true;
      confirmedAnalysisSettings.current = {
        semanticDiff: semanticDiffEnabled,
        callFlow: callFlowEnabled,
      };
      return;
    }
    if (lifecycle.review?.frozen) {
      return;
    }
    const previous = confirmedAnalysisSettings.current;
    const requested = {
      semanticDiff: semanticDiffEnabled,
      callFlow: callFlowEnabled,
    };
    const controller = new AbortController();
    fetch("/api/review-analysis", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        semanticDiff: semanticDiffEnabled,
        callFlow: callFlowEnabled,
      }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("Analysis settings could not be applied.");
        }
        return await (response.json() as Promise<{
          semanticDiff?: SemanticDiffAdvert;
          callFlow?: CallFlowAdvert;
          superseded?: boolean;
        }>);
      })
      .then((data) => {
        if (controller.signal.aborted) {
          return;
        }
        if (data.superseded) {
          return;
        }
        confirmedAnalysisSettings.current = requested;
        applySemanticDiffAdvert(data.semanticDiff);
        applyCallFlowAdvert(data.callFlow);
      })
      .catch((error) => {
        if (controller.signal.aborted) {
          return;
        }
        if (configStore.get("semanticDiffEnabled") !== previous.semanticDiff) {
          configStore.set("semanticDiffEnabled", previous.semanticDiff);
        }
        if (configStore.get("callFlowEnabled") !== previous.callFlow) {
          configStore.set("callFlowEnabled", previous.callFlow);
        }
        toast.error(
          error instanceof Error
            ? error.message
            : "Analysis settings could not be applied."
        );
      });
    return () => {
      controller.abort();
    };
  }, [
    applyCallFlowAdvert,
    applySemanticDiffAdvert,
    callFlowEnabled,
    isLoading,
    lifecycle.review?.frozen,
    semanticDiffEnabled,
  ]);

  // Open the All files overview on first load. Semantic diff stays available via
  // the file-tree nav entry, but it's no longer the default landing view.
  useEffect(() => {
    if (!dockApi || !needsInitialDiffPanel.current || files.length === 0) {
      return;
    }
    needsInitialDiffPanel.current = false;
    // Wide PR reviews keep the combined overview landing. Compact-touch
    // sessions arrive directly in the review artifact; PR context remains one
    // tap away in the transient navigator.
    if (prMetadata && !isCompactTouchLayout) {
      openPROverviewPanel();
    } else {
      openAllFilesPanel();
    }
  }, [
    dockApi,
    files,
    isCompactTouchLayout,
    openAllFilesPanel,
    openPROverviewPanel,
    prMetadata,
  ]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl+F to focus file search when diff files are available.
      // Bail while the guide takeover is open (file tree isn't rendered) and
      // don't intercept in the Commits view (its rail has no search input) —
      // in both cases capturing the key would mutate hidden state or no-op.
      // Let the same shortcut reselect the current query when search already
      // has focus, while preserving native shortcuts in every other input.
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "f" &&
        shouldHandleReviewSearchShortcut(e.target, searchInputRef.current)
      ) {
        if (guideOpen) {
          return;
        }
        if (hasSearchableFiles && !showCommitsPanel) {
          e.preventDefault();
          if (isCompactTouchLayout) {
            setIsCompactNavigatorOpen(true);
          } else {
            setIsFileTreeOpen(true);
          }
          openSearch();
        }
        return;
      }

      // Enter/F3 to step through search matches
      if (
        (e.key === "Enter" || e.key === "F3") &&
        searchMatches.length > 0 &&
        !isSearchPending &&
        !isTypingTarget(e.target)
      ) {
        e.preventDefault();
        stepSearchMatch(e.shiftKey ? -1 : 1);
        return;
      }

      // Escape closes modals or clears search
      if (e.key === "Escape") {
        if (showDestinationMenu) {
          setShowDestinationMenu(false);
        } else if (showExportModal) {
          setShowExportModal(false);
        } else if (isCompactTouchLayout && isCompactNavigatorOpen) {
          setIsCompactNavigatorOpen(false);
        } else if (isCompactTouchLayout && isReviewSidebarOpen) {
          closeReviewSidebar();
        } else if (isSearchOpen) {
          if (searchQuery) {
            clearSearch();
          } else {
            closeSearch();
          }
        } else if (searchQuery) {
          clearSearch();
        }
      }
      // Cmd/Ctrl+B to toggle file tree
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "b" &&
        !isTypingTarget(e.target)
      ) {
        e.preventDefault();
        toggleNavigator();
      }
      // Cmd/Ctrl+Shift+G to toggle the guided review takeover — gated on the
      // same hasSearchableFiles condition as the header badge so the shortcut
      // and badge agree on availability.
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "g" &&
        !isTypingTarget(e.target)
      ) {
        if (aiUIEnabled && hasSearchableFiles) {
          e.preventDefault();
          if (isCompactTouchLayout && !guideOpen) {
            setIsCompactNavigatorOpen(false);
            closeReviewSidebar();
          }
          setGuideOpen((prev) => !prev);
        }
      }
      // Cmd/Ctrl+. to toggle sidebar
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key === "." &&
        !isTypingTarget(e.target)
      ) {
        e.preventDefault();
        if (isReviewSidebarOpen) {
          closeReviewSidebar();
        } else {
          openReviewSidebar();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    showExportModal,
    showDestinationMenu,
    isSearchOpen,
    searchInputRef,
    searchQuery,
    searchMatches,
    isSearchPending,
    openSearch,
    stepSearchMatch,
    clearSearch,
    closeSearch,
    aiUIEnabled,
    hasSearchableFiles,
    showCommitsPanel,
    isReviewSidebarOpen,
    openReviewSidebar,
    closeReviewSidebar,
    guideOpen,
    isCompactTouchLayout,
    isCompactNavigatorOpen,
    toggleNavigator,
  ]);

  // Load diff content - try API first, fall back to demo
  const initialDiffLoadRef = useRef({
    agentTool,
    applySnapshot,
    lifecycle,
    updateCheckSetting,
    updatePRSession,
  });
  initialDiffLoadRef.current = {
    agentTool,
    applySnapshot,
    lifecycle,
    updateCheckSetting,
    updatePRSession,
  };
  useEffect(() => {
    fetch("/api/diff")
      .then((res) => {
        if (!res.ok) {
          throw new Error("Not in API mode");
        }
        return res.json();
      })
      .then(
        async (
          data: ReviewSnapshotResponse & {
            aiEnabled?: boolean;
            origin?: Origin;
            mode?: string;
            diffType?: string;
            base?: string;
            gitContext?: GitContext;
            diffOptions?: DiffOption[];
            agentCwd?: string | null;
            markdownExtensions?: string[];
            sharingEnabled?: boolean;
            serverSession?: string;
            reviewLifecycle?: ReviewLifecycle;
            sourceKind?: ReviewSourceKind;
            repoInfo?: { display: string; branch?: string };
            prMetadata?: PRMetadata;
            prStackInfo?: PRStackInfo | null;
            prStackTree?: PRStackTree | null;
            prDiffScope?: PRDiffScope;
            prDiffScopeOptions?: PRDiffScopeOption[];
            prPatchIncomplete?: boolean;
            prPatchUpgradeAvailable?: boolean;
            platformUser?: string;
            viewedFiles?: string[];
            error?: string;
            isWSL?: boolean;
            openStatePinned?: boolean;
            serverConfig?: Record<string, unknown> & {
              displayName?: string;
              gitUser?: string;
              autoUpdate?: boolean;
              autoUpdateEnv?: boolean;
              updateCheck?: boolean;
              updateCheckEnv?: boolean;
            };
            autoUpdateNotice?: unknown;
            updateAvailable?: unknown;
            autoUpdateSupported?: boolean;
            autoUpdateActive?: boolean;
          }
        ) => {
          const initialLoad = initialDiffLoadRef.current;
          adoptServerSession(data.serverSession);
          await initialLoad.lifecycle.load(data.reviewLifecycle);
          apiModeRef.current = true;
          // Initialize config store with server-provided values (config file > cookie > default)
          configStore.init(data.serverConfig);
          // gitUser drives the "Use git name" button in Settings; stays undefined (button hidden) when unavailable
          setGitUser(data.serverConfig?.gitUser);
          // Only the compiled CLI running the installer-managed binary offers the
          // toggle; OpenCode, Pi and dev runs send no autoUpdateSupported.
          setAutoUpdateSetting(
            data.autoUpdateSupported === true &&
              typeof data.serverConfig?.autoUpdate === "boolean"
              ? {
                  ...(data.serverConfig.autoUpdateEnv !== undefined
                    ? { env: data.serverConfig.autoUpdateEnv }
                    : {}),
                }
              : undefined
          );
          initialLoad.agentTool.adopt(data.serverConfig);
          setAutoUpdateActive(data.autoUpdateActive === true);
          setAutoUpdateNotice(parseAutoUpdateNotice(data.autoUpdateNotice));
          setUpdateAdvert(parseUpdateAdvert(data.updateAvailable));
          initialLoad.updateCheckSetting.adopt(data.serverConfig);
          setAiEnabled(data.aiEnabled !== false);
          initialLoad.applySnapshot(data);
          setReviewMode(data.mode ?? null);
          setWorkspaceDiffOptions(
            data.mode === "workspace" ? (data.diffOptions ?? []) : null
          );
          if (data.origin) {
            setOrigin(data.origin);
          }
          if (data.diffType) {
            setDiffType(data.diffType);
          }
          if (data.gitContext) {
            setGitContext(data.gitContext);
            // Prefer the server's active base (survives page refresh / reconnect)
            // over the detected default, so the picker rehydrates to what the
            // server is actually using.
            const initial =
              data.base ||
              data.gitContext.defaultBranch ||
              data.gitContext.compareTarget?.fallback ||
              null;
            setSelectedBase(initial);
            setCommittedBase(initial);
          }
          if (data.agentCwd !== undefined) {
            setAgentCwd(data.agentCwd);
          }
          // `markdownExtensions` in config.json: extra extensions the Markdown
          // preview (and local-link detection) treat as Markdown.
          setExtraMarkdownExtensions(data.markdownExtensions);
          if (data.sharingEnabled !== undefined) {
            setSharingEnabled(data.sharingEnabled);
          }
          // Stale-tab guard: every decision echoes this server's nonce.
          adoptServerSession(data.serverSession);
          // Session-constant: a static patch session has no diff-type switch to
          // re-advertise it on, so `/api/diff` is the only place it can arrive.
          setSourceKind(data.sourceKind === "patch" ? "patch" : "vcs");
          if (data.repoInfo) {
            setRepoInfo(data.repoInfo);
          }
          initialLoad.updatePRSession({
            ...(data.prMetadata && { prMetadata: data.prMetadata }),
            ...(data.prStackInfo !== undefined && {
              prStackInfo: data.prStackInfo,
            }),
            ...(data.prStackTree !== undefined && {
              prStackTree: data.prStackTree,
            }),
            ...(data.prDiffScope && { prDiffScope: data.prDiffScope }),
            ...(data.prDiffScopeOptions && {
              prDiffScopeOptions: data.prDiffScopeOptions,
            }),
            ...(data.prMetadata && {
              prPatchIncomplete: data.prPatchIncomplete === true,
              prPatchUpgradeAvailable: data.prPatchUpgradeAvailable === true,
            }),
          });
          if (data.platformUser) {
            setPlatformUser(data.platformUser);
          }
          // Initialize viewed files from GitHub's state (set before draft restore so draft takes precedence)
          if (data.viewedFiles && data.viewedFiles.length > 0) {
            setViewedFiles(new Set(data.viewedFiles));
          }
          if (data.error) {
            setDiffError(data.error);
          }
          if (data.isWSL) {
            setIsWSL(true);
          }
          setSemanticDiffAvailable(data.semanticDiff?.available === true);
          if (data.callFlow) {
            setCallFlowAdvert(data.callFlow);
          }
          setOpenStatePinned(
            data.openStatePinned === true ||
              data.reviewLifecycle?.frozen === true
          );
        }
      )
      .catch(() => {
        // Not in API mode - use demo content
        setAiEnabled(true);
        initialDiffLoadRef.current.applySnapshot({
          rawPatch: DEMO_DIFF,
          gitRef: "demo",
        });
        setWorkspaceDiffOptions(null);
        setSemanticDiffAvailable(false);
        setCallFlowAdvert({
          enabled: configStore.get("callFlowEnabled"),
          available: false,
          state: "unsupported",
          provider: "calldiff",
          reason: "demo-mode",
          message: "Call flow requires a live Git review session.",
        });
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, []);

  // Handle line selection from diff viewer
  const handleLineSelection = useCallback((range: SelectedLineRange | null) => {
    setPendingSelection(range);
    if (range === null) {
      setLineAnnotationComposeRequest(null);
    }
  }, []);

  const addCodeAnnotationsWithHistory = useCallback(
    (items: readonly CodeAnnotation[]) => {
      if (items.length === 0) {
        return;
      }
      const startIndex = annotationsRef.current.length;
      annotationsRef.current = [...annotationsRef.current, ...items];
      setAnnotations(annotationsRef.current);
      reviewHistory.record({
        kind: "code",
        mutations: items.map((item, offset) => ({
          kind: "add",
          item,
          index: startIndex + offset,
        })),
        beforeSelection: selectedAnnotationIdRef.current,
        afterSelection: selectedAnnotationIdRef.current,
      });
    },
    [reviewHistory]
  );

  useDiscussionCommentRecovery({
    threads: discussions.threads,
    annotations: annotationsRef,
    ready: initialDraftChecked && !draftBanner,
    addAnnotations: addCodeAnnotationsWithHistory,
  });

  const handleAddAnnotationForFile = useCallback(
    (
      filePath: string,
      type: CodeAnnotationType,
      text?: string,
      suggestedCode?: string,
      originalCode?: string,
      conventionalLabel?: ConventionalLabel,
      decorations?: ConventionalDecoration[],
      tokenMeta?: TokenAnnotationMeta,
      selection?: FileAnnotationSelection
    ) => {
      const selected = selection?.range ?? pendingSelection;
      if (!selected) {
        return;
      }
      const file = selection?.file ?? focusedOrFirstFile(filePath);
      if (!file) {
        return;
      }
      const range = annotationRange(file.patch, selected);
      const lineStart = Math.min(range.start, range.end);
      const lineEnd = Math.max(range.start, range.end);
      const fileOccurrence =
        selection?.fileOccurrence ?? fileOccurrences(files).get(file);
      const newAnnotation: CodeAnnotation = {
        id: generateId(),
        type,
        scope: "line",
        filePath,
        ...(fileOccurrence !== undefined && { fileOccurrence }),
        lineStart,
        lineEnd,
        side: range.side === "additions" ? "new" : "old",
        ...(text !== undefined ? { text } : {}),
        ...(suggestedCode !== undefined ? { suggestedCode } : {}),
        ...(originalCode !== undefined ? { originalCode } : {}),
        ...(tokenMeta && {
          charStart: tokenMeta.charStart,
          charEnd: tokenMeta.charEnd,
          tokenText: tokenMeta.tokenText,
        }),
        createdAt: Date.now(),
        author: identity,
        ...(conventionalLabel !== undefined ? { conventionalLabel } : {}),
        ...(decorations !== undefined ? { decorations } : {}),
      };
      addCodeAnnotationsWithHistory([
        withPRContext(newAnnotation, selection?.file),
      ]);
      if (!selection) {
        clearPendingSelection();
      }
    },
    [
      pendingSelection,
      files,
      focusedOrFirstFile,
      identity,
      withPRContext,
      clearPendingSelection,
      addCodeAnnotationsWithHistory,
    ]
  );

  const handleAddCallFlowAnnotation = useCallback(
    (targets: readonly CallFlowAnnotationTarget[], text: string): boolean => {
      const trimmed = text.trim();
      if (!trimmed) {
        return false;
      }

      // The review can refresh while a composer is open. Resolve the strongest
      // native anchor against the current patch, but retain every selected Call
      // Flow step: out-of-hunk and source-less rows become file/review feedback
      // instead of disappearing or masquerading as postable inline comments.
      const placement = resolveCallFlowAnnotationPlacement(targets, files);
      if (!placement) {
        return false;
      }
      const annotation: CodeAnnotation = {
        id: generateId(),
        type: "comment",
        scope: placement.scope,
        filePath: placement.filePath,
        lineStart: placement.lineStart,
        lineEnd: placement.lineEnd,
        side: placement.side,
        text: trimmed,
        callFlowTargets: [...placement.targets],
        createdAt: Date.now(),
        author: identity,
      };
      addCodeAnnotationsWithHistory([withPRContext(annotation)]);
      return true;
    },
    [files, identity, withPRContext, addCodeAnnotationsWithHistory]
  );

  // Sink for the experimental edit-to-suggestion flow: a completed edit
  // session delivers one hunk per contiguous changed region, each becoming a
  // normal suggestion annotation (same shape SuggestionModal produces —
  // type 'comment' carrying suggestedCode/originalCode) so it flows through
  // rendering, sidebar, and feedback export unchanged. The browser never
  // writes files; the agent applies these suggestions.
  const handleAddSuggestionsForFile = useCallback(
    (filePath: string, hunks: SuggestionHunk[]) => {
      if (hunks.length === 0) {
        return;
      }
      const now = Date.now();
      addCodeAnnotationsWithHistory(
        hunks.map((hunk) =>
          withPRContext({
            id: generateId(),
            type: "comment",
            scope: "line" as const,
            filePath,
            lineStart: hunk.lineStart,
            lineEnd: hunk.lineEnd,
            side: "new" as const,
            // A fully-emptied file derives an empty suggestion; the export
            // template skips falsy suggestedCode, so describe it in text instead.
            ...(hunk.suggestedCode === ""
              ? { text: "Suggested change: remove these lines." }
              : { suggestedCode: hunk.suggestedCode }),
            ...(hunk.originalCode !== ""
              ? { originalCode: hunk.originalCode }
              : {}),
            createdAt: now,
            author: identity,
          })
        )
      );
    },
    [identity, withPRContext, addCodeAnnotationsWithHistory]
  );

  // Sink for the edit session's "Make annotation" selection action: a plain
  // line-scoped comment whose anchor was mapped from the edited buffer to
  // PRISTINE new-side coordinates at selection time (edit/selection-anchor.ts),
  // so it renders and exports correctly whether the session later completes
  // or is discarded. `selectedText` preserves what was actually highlighted;
  // `selectedTextFromEdits` flags an approximate anchor (selection overlapped
  // in-session edits) so the export can label it honestly.
  const handleAddEditorCommentForFile = useCallback(
    (filePath: string, comment: EditSelectionComment) => {
      const trimmed = comment.text.trim();
      if (!trimmed) {
        return;
      }
      const newAnnotation: CodeAnnotation = {
        id: generateId(),
        type: "comment",
        scope: "line",
        filePath,
        lineStart: comment.lineStart,
        lineEnd: comment.lineEnd,
        side: "new",
        text: trimmed,
        ...(comment.selectedText ? { selectedText: comment.selectedText } : {}),
        ...(comment.exact ? {} : { selectedTextFromEdits: true }),
        createdAt: Date.now(),
        author: identity,
      };
      addCodeAnnotationsWithHistory([withPRContext(newAnnotation)]);
    },
    [identity, withPRContext, addCodeAnnotationsWithHistory]
  );

  const handleAddAnnotation = useCallback(
    (
      type: CodeAnnotationType,
      text?: string,
      suggestedCode?: string,
      originalCode?: string,
      conventionalLabel?: ConventionalLabel,
      decorations?: ConventionalDecoration[],
      tokenMeta?: TokenAnnotationMeta
    ) => {
      if (!files[activeFileIndex]) {
        return;
      }
      handleAddAnnotationForFile(
        files[activeFileIndex].path,
        type,
        text,
        suggestedCode,
        originalCode,
        conventionalLabel,
        decorations,
        tokenMeta
      );
    },
    [files, activeFileIndex, handleAddAnnotationForFile]
  );

  const handleAddFileComment = useCallback(
    (text: string) => {
      const activeFile = files[activeFileIndex];
      const trimmed = text.trim();
      if (!activeFile || !trimmed) {
        return;
      }

      const newAnnotation: CodeAnnotation = {
        id: generateId(),
        type: "comment",
        scope: "file",
        filePath: activeFile.path,
        lineStart: 1,
        lineEnd: 1,
        side: "new",
        text: trimmed,
        createdAt: Date.now(),
        author: identity,
      };

      addCodeAnnotationsWithHistory([withPRContext(newAnnotation)]);
    },
    [
      files,
      activeFileIndex,
      identity,
      withPRContext,
      addCodeAnnotationsWithHistory,
    ]
  );

  const handleAddFileCommentForFile = useCallback(
    (filePath: string, text: string, fileOccurrence?: number) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }

      const newAnnotation: CodeAnnotation = {
        id: generateId(),
        type: "comment",
        scope: "file",
        filePath,
        ...(fileOccurrence !== undefined && { fileOccurrence }),
        lineStart: 1,
        lineEnd: 1,
        side: "new",
        text: trimmed,
        createdAt: Date.now(),
        author: identity,
      };

      addCodeAnnotationsWithHistory([withPRContext(newAnnotation)]);
    },
    [identity, withPRContext, addCodeAnnotationsWithHistory]
  );

  // --- Markdown preview (rendered Markdown files in the review) ---
  // One Source / Changes / Read menu per Markdown file: a file set by hand
  // keeps its view for the session; every other file starts in the last view
  // picked (remembered). Off entirely when the server has no full contents to
  // show (old server, static patch).
  const markdownPreview = useMarkdownPreview({
    files,
    supported: markdownPreviewSupported && !isStaticPatch,
  });

  // A comment made by selecting text in a previewed Markdown file: an
  // ordinary file-scoped comment that carries the quoted text, so the
  // sidebar lists it under the file, drafts keep it, undo covers it, the
  // export quotes it, and a PR review puts it in the body.
  const handleAddMarkdownPreviewComment = useCallback(
    (
      filePath: string,
      comment: {
        id: string;
        text: string;
        anchor: MarkdownPreviewAnchor;
        images?: ImageAttachment[];
      }
    ) => {
      const trimmed = comment.text.trim();
      if (!trimmed) {
        return;
      }
      const newAnnotation: CodeAnnotation = {
        id: comment.id,
        type: "comment",
        scope: "file",
        filePath,
        lineStart: 1,
        lineEnd: 1,
        side: "new",
        text: trimmed,
        ...(comment.images?.length ? { images: comment.images } : {}),
        markdownPreview: comment.anchor,
        createdAt: Date.now(),
        author: identity,
      };
      addCodeAnnotationsWithHistory([withPRContext(newAnnotation)]);
    },
    [identity, withPRContext, addCodeAnnotationsWithHistory]
  );

  // Ask AI about a selection in a previewed Markdown file (selection-scope
  // ask, labelled with the file, like the PR description's).
  const handleAskAIForMarkdownPreview = useCallback<CommentAskAIHandler>(
    (question, context) => {
      askAI({
        prompt: question,
        scope: {
          kind: "selection",
          label: context.label ?? "Markdown preview",
          text: context.text,
        },
      });
    },
    [askAI]
  );

  // Edit annotation
  const handleEditAnnotation = useCallback(
    (
      id: string,
      text?: string,
      suggestedCode?: string,
      originalCode?: string,
      conventionalLabel?: ConventionalLabel | null,
      decorations?: ConventionalDecoration[]
    ) => {
      const ann = allAnnotationsRef.current.find((a) => a.id === id);
      if (ann?.source) {
        reviewHistory.clear();
      }
      const updates: Partial<CodeAnnotation> = {
        ...(text !== undefined && { text }),
        ...(suggestedCode !== undefined && { suggestedCode }),
        ...(originalCode !== undefined && { originalCode }),
        // null clears the label; undefined means "not provided, keep existing"
        ...(conventionalLabel !== undefined && conventionalLabel !== null
          ? { conventionalLabel }
          : {}),
        ...(decorations !== undefined && { decorations }),
      };
      if (ann?.source && externalAnnotations.some((e) => e.id === id)) {
        updateExternalAnnotation(id, updates);
        return;
      }
      const before = annotationsRef.current.find(
        (annotation) => annotation.id === id
      );
      if (!before) {
        return;
      }
      const after: CodeAnnotation =
        conventionalLabel === null
          ? (() => {
              const { conventionalLabel: _cleared, ...rest } = before;
              return { ...rest, ...updates };
            })()
          : { ...before, ...updates };
      annotationsRef.current = annotationsRef.current.map((annotation) =>
        annotation.id === id ? after : annotation
      );
      setAnnotations(annotationsRef.current);
      if (isHumanHistoryMutation(before)) {
        reviewHistory.record({
          kind: "code",
          mutations: [{ kind: "edit", before, after }],
          beforeSelection: selectedAnnotationIdRef.current,
          afterSelection: selectedAnnotationIdRef.current,
        });
      }
    },
    [updateExternalAnnotation, externalAnnotations, reviewHistory]
  );

  // selectedAnnotationId is cleared via a functional update (not a captured
  // value): this handler is captured by Pierre slot portals (inline annotation
  // delete buttons) that only republish on item version bumps — a closure over
  // the state value goes stale and would leave a dangling selection id after
  // deleting the currently-selected annotation.
  const handleDeleteAnnotation = useCallback(
    (id: string) => {
      const ann = allAnnotationsRef.current.find((a) => a.id === id);
      if (ann?.source) {
        reviewHistory.clear();
      }
      const external = ann?.source
        ? externalAnnotations.find((e) => e.id === id)
        : undefined;
      if (external) {
        deleteExternalAnnotation(id);
        // The draft keeps a copy of each agent comment; drop it too, or it reappears in its place.
        const kept = annotationsRef.current.filter(
          (a) => !isDraftCopyOf(a, external)
        );
        if (kept.length !== annotationsRef.current.length) {
          annotationsRef.current = kept;
          setAnnotations(kept);
        }
        // Autosave never deletes a draft for agent comments alone; this delete is the
        // reviewer's, so when nothing is left to save, drop the draft or it restores them.
        const nothingLeft =
          kept.length === 0 &&
          !externalAnnotations.some((e) => e.id !== id) &&
          descriptionAnnotationsRef.current.length === 0 &&
          commentAnnotationsRef.current.length === 0 &&
          (!draftPersistsViewedFilesRef.current ||
            viewedFilesRef.current.size === 0);
        if (nothingLeft) {
          dismissDraftRef.current();
        }
        if (selectedAnnotationIdRef.current === id) {
          selectedAnnotationIdRef.current = null;
          setSelectedAnnotationId(null);
        }
        return;
      }
      const index = annotationsRef.current.findIndex(
        (annotation) => annotation.id === id
      );
      const local = annotationsRef.current[index];
      if (!local) {
        return;
      }
      const beforeSelection = selectedAnnotationIdRef.current;
      annotationsRef.current = annotationsRef.current.filter(
        (annotation) => annotation.id !== id
      );
      setAnnotations(annotationsRef.current);
      const afterSelection = beforeSelection === id ? null : beforeSelection;
      selectedAnnotationIdRef.current = afterSelection;
      setSelectedAnnotationId(afterSelection);
      if (isHumanHistoryMutation(local)) {
        reviewHistory.record({
          kind: "code",
          mutations: [{ kind: "delete", item: local, index }],
          beforeSelection,
          afterSelection,
        });
      }
    },
    [deleteExternalAnnotation, externalAnnotations, reviewHistory]
  );

  // Handle identity change - update author on existing annotations
  const handleIdentityChange = useCallback(
    (oldIdentity: string, newIdentity: string) => {
      reviewHistory.clear();
      annotationsRef.current = annotationsRef.current.map((ann) =>
        ann.author === oldIdentity ? { ...ann, author: newIdentity } : ann
      );
      setAnnotations(annotationsRef.current);
    },
    [reviewHistory]
  );

  // Switch file in the dedicated center diff panel.
  const handleFilePreview = useCallback(
    (index: number) => {
      const file = files[index];
      if (!file) {
        return;
      }
      openDiffFile(file.path);
    },
    [files, openDiffFile]
  );

  // Double-click currently behaves the same as single-click.
  const handleFilePinned = useCallback(
    (index: number) => {
      const file = files[index];
      if (!file) {
        return;
      }
      openDiffFile(file.path);
    },
    [files, openDiffFile]
  );

  /** Opens the diff an annotation was made on, when the file is still in the review. */
  const openAnnotatedDiff = useCallback(
    ({ filePath, fileOccurrence }: CodeAnnotation) => {
      if (files.some((file) => file.path === filePath)) {
        showDiffFile(filePath, fileOccurrence);
      }
    },
    [files, showDiffFile]
  );

  // Best-effort GitHub viewed sync, shared by the manual toggle and the
  // batched auto-view marks (`/api/pr-viewed` already takes an array).
  const platformViewedSyncAvailable =
    !!prMetadata && getPRPlatformCapabilities(prMetadata).viewedSync;
  const syncPlatformViewed = useCallback(
    (filePaths: string[], viewed: boolean) => {
      if (
        !prMetadata ||
        !getPRPlatformCapabilities(prMetadata).viewedSync ||
        filePaths.length === 0
      ) {
        return;
      }
      fetch("/api/pr-viewed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePaths, viewed }),
      }).catch(() => {
        // Silently ignore — viewed sync is best-effort
      });
    },
    [prMetadata]
  );

  // Rule 3 of auto-mark-viewed. Called from inside the setViewedFiles updater
  // below, which is where `willBeViewed` is known correctly under batching
  // (the same reason the platform sync has always been called from there).
  // Add/delete of one key is idempotent, so React strict mode's double
  // invocation of that updater cannot flip the set.
  const applyAutoViewSuppression = useCallback(
    (filePath: string, viewed: boolean) => {
      setAutoViewSuppressed((prev) => {
        if (viewed === !prev.has(filePath)) {
          return prev;
        }
        const next = new Set(prev);
        if (viewed) {
          next.delete(filePath);
        } else {
          next.add(filePath);
        }
        return next;
      });
    },
    []
  );

  const handleToggleViewed = useCallback(
    (filePath: string) => {
      setViewedFiles((prev) => {
        const next = new Set(prev);
        const willBeViewed = !prev.has(filePath);
        if (willBeViewed) {
          next.add(filePath);
        } else {
          next.delete(filePath);
        }
        // Un-viewing is the reviewer's "come back to this" gesture, so it
        // suppresses auto-view for this file; marking it viewed by hand clears
        // that suppression.
        applyAutoViewSuppression(filePath, willBeViewed);
        persistViewed([filePath], willBeViewed);
        // Sync viewed state to GitHub (fire and forget — best effort)
        // Capture willBeViewed inside the callback to ensure correctness with React batching
        syncPlatformViewed([filePath], willBeViewed);
        return next;
      });
    },
    [syncPlatformViewed, applyAutoViewSuppression, persistViewed]
  );

  // Auto-mark-viewed. The marker never decides anything the reviewer can't
  // undo: it only ADDS to viewedFiles, exactly like the `v` shortcut, and
  // gates nothing on submit.
  const autoViewedEnabled = useConfigValue("reviewAutoViewed");
  const markFilesViewed = useCallback(
    (paths: string[]) => {
      // Auto-view re-reports files that are already checked; only persist the
      // ones this call actually changes.
      const newlyViewed = paths.filter(
        (path) => !viewedFilesRef.current.has(path)
      );
      if (newlyViewed.length > 0) {
        persistViewed(newlyViewed, true);
      }
      setViewedFiles((prev) => {
        const missing = paths.filter((path) => !prev.has(path));
        if (missing.length === 0) {
          return prev;
        }
        const next = new Set(prev);
        for (const path of missing) {
          next.add(path);
        }
        return next;
      });
    },
    [persistViewed]
  );
  const handleAutoView = useCallback(() => {
    // The notice fires the first time auto-view demonstrates itself. Deferred
    // (not lost) behind the guide takeover or a first-run dialog — the file
    // still marks and the next auto-view retries the toast.
    if (!needsAutoViewedNotice()) {
      return;
    }
    if (
      guideOpen ||
      guideIntroVisible ||
      showLookAndFeel ||
      editModeIntroVisible ||
      tokenHoverIntroVisible ||
      terminalToolsIntroVisible ||
      askSessionIntroVisible ||
      agentToolIntroVisible
    ) {
      return;
    }
    markAutoViewedNoticeSeen();
    toast("Files are marked viewed as you scroll", {
      description:
        "Scroll past a file or move on to the next and it's checked off. Turn this off in Settings → Git, or from the gear above the file list.",
      duration: 10_000,
      position: "top-right",
      classNames: { toast: "!w-auto", description: "!text-foreground/70" },
      action: {
        label: "Turn off",
        onClick: () => {
          turnOffAutoViewed();
          toast("Auto-mark viewed is off", {
            description: "Re-enable it in Settings → Git.",
            duration: 5000,
            position: "top-right",
            classNames: {
              toast: "!w-auto",
              description: "!text-foreground/70",
            },
          });
        },
      },
    });
  }, [
    guideOpen,
    guideIntroVisible,
    showLookAndFeel,
    editModeIntroVisible,
    tokenHoverIntroVisible,
    terminalToolsIntroVisible,
    askSessionIntroVisible,
    agentToolIntroVisible,
  ]);
  // The update toast waits behind the guide takeover and every first-run
  // dialog of this load (useUpdateToast).
  useUpdateToast({
    advert: updateAdvert,
    blocked:
      isLoading ||
      guideOpen ||
      guideIntroVisible ||
      showLookAndFeel ||
      editModeIntroVisible ||
      tokenHoverIntroVisible ||
      terminalToolsIntroVisible ||
      askSessionIntroVisible ||
      agentToolIntroVisible,
    autoUpdateActive,
    position: "top-right",
  });
  const {
    handleReadingFileChange: handleAutoViewReadingFile,
    handleFileScrolledPast,
  } = useAutoViewed({
    enabled: autoViewedEnabled,
    // Rule 4 — only the review target. The guide takeover CSS-hides the dock
    // (so its files are not what the reviewer is reading), and a commit diff
    // is a documented session-only detour, not the change under review.
    suspended:
      guideOpen ||
      !!commitShaFromMode(activeDiffBase) ||
      reviewProgressStatus === "loading",
    viewedFiles,
    suppressedFiles: autoViewSuppressed,
    onMark: markFilesViewed,
    ...(platformViewedSyncAvailable
      ? {
          onSyncPlatformViewed: (paths: string[]) => {
            syncPlatformViewed(paths, true);
          },
        }
      : {}),
    onAutoView: handleAutoView,
    singleFileReadingFile: isDiffPanelActive
      ? (files[activeFileIndex]?.path ?? null)
      : null,
    snapshotKey: `${snapshotId ?? ""}:${activeDiffBase}`,
  });
  const handleAllFilesVisibleFileChange = useCallback(
    (filePath: string | null, info?: { collapsed: boolean }) => {
      setAllFilesVisibleFile(filePath);
      handleAutoViewReadingFile(filePath, info);
    },
    [handleAutoViewReadingFile]
  );

  // The three-stack sections panel exists only for the since-base composite
  // view in a plain git session (PR/workspace keep the classic tree).
  const sectionsAvailable =
    !!sections &&
    activeDiffBase === "since-base" &&
    !prMetadata &&
    reviewMode !== "workspace";
  // The sections view IS the since-base comparison — a repo that supports it
  // shows the view toggle even while an advanced (tree) mode is active, and
  // toggling back to Sections switches the diff back to since-base.
  const sectionsCapable =
    !prMetadata &&
    reviewMode !== "workspace" &&
    !!gitContext?.diffOptions?.some((option) => option.id === "since-base");
  const activeCommitSha = commitShaFromMode(activeDiffBase) ?? null;

  // The view actually RENDERED for the current selection — a latent
  // 'sections'/'commits' selection the session can't offer resolves to the
  // tree, so the toggle highlights the panel on screen. Surfaces that render
  // by view must read this, never the raw panelView.
  const effectivePanelView = resolvePanelView(panelView, {
    sectionsAvailable,
    commitsCapable,
  });

  // The all-files surface mirrors whichever left panel is showing: sections
  // order when the sections view is active, tree order otherwise.
  const allFilesOrder: "tree" | "list" =
    effectivePanelView === "sections" ? "list" : "tree";

  // Git add/staging logic
  const handleFileViewedFromStage = useCallback(
    (path: string) => {
      setViewedFiles((prev) => new Set(prev).add(path));
      persistViewed([path], true);
      // Staging marks a file viewed, so it is a deliberate "I am done with
      // this" exactly like `v`, the header button and the tree row — and like
      // them it must clear any auto-view suppression, or a file the reviewer
      // un-viewed and later staged would stay permanently off-limits.
      applyAutoViewSuppression(path, true);
    },
    [applyAutoViewSuppression, persistViewed]
  );
  // Files already staged when the sidecar snapshot was taken — the hook folds
  // these into the effective staged set so pre-staged files toggle correctly.
  // Filtered to RENDERED paths: porcelain marks BOTH sides of a staged rename
  // staged, but an above-threshold rename renders as one file (the new path)
  // — counting the hidden old path inflates "N added" and leaves a phantom
  // entry the user can never unstage. Below-threshold renames render
  // delete+add as two rows and both sides correctly pass this filter.
  const sidecarStaged = useMemo(() => {
    const staged = new Set<string>();
    if (sections) {
      const rendered = new Set(files.map((file) => file.path));
      for (const [path, entry] of Object.entries(sections.files)) {
        if (entry.staged && rendered.has(path)) {
          staged.add(path);
        }
      }
    }
    return staged;
  }, [sections, files]);
  const {
    stagedFiles,
    stagingFile,
    canStageFiles: canStageRaw,
    stageFile,
    resetStagedFiles,
    stageError,
  } = useGitAdd({
    activeDiffBase,
    onFileViewed: handleFileViewedFromStage,
    sidecarStaged,
  });
  // Staging is never available in PR review mode — the server rejects it and the UI shouldn't offer it.
  const canStageInWorkspace =
    reviewMode !== "workspace" ||
    workspaceDiffOptions?.some((option) => option.id === "workspace-staged");
  const canStageFiles = canStageRaw && !prMetadata && canStageInWorkspace;
  // Per-file staging gate. In since-base mode only working-tree files
  // (changes/untracked) are stageable; committed files — or files with no
  // sidecar entry — are not: `git add` on them is a confusing no-op that would
  // still flip the local staged/viewed state. Other stageable modes have no
  // committed section, so the mode-level flag suffices there. Used everywhere
  // staging is triggered without going through a per-row button (the `a`
  // shortcut on the focused file, and the All-files surface).
  const isPathStageable = useCallback(
    (path: string | null | undefined): boolean => {
      if (!canStageFiles || !path) {
        return false;
      }
      if (activeDiffBase === "since-base") {
        // Sidecar not loaded yet → can't tell committed from working-tree, so
        // don't offer staging (the panel is in its marker-less tree fallback
        // anyway). Prevents a git-add no-op on a clean committed file.
        if (!sections) {
          return false;
        }
        return (sections.files[path]?.group ?? "committed") !== "committed";
      }
      return true;
    },
    [canStageFiles, activeDiffBase, sections]
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || isTypingTarget(e.target)) {
        return;
      }
      // The guide takeover only CSS-hides the dock, so a diff panel can still
      // be "active" underneath — without this gate, bare `a`/`v` while
      // reading the guide would stage/mark-viewed that hidden file. The
      // guide's own diffs surface visible per-file controls instead.
      if (guideOpen) {
        return;
      }
      if (!isDiffPanelActive) {
        return;
      }
      const filePath = files[activeFileIndex]?.path;
      if (!filePath) {
        return;
      }

      if (e.key === "v") {
        e.preventDefault();
        handleToggleViewed(filePath);
      } else if (e.key === "a" && isPathStageable(filePath)) {
        e.preventDefault();
        stageFile(filePath);
      }
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
    };
  }, [
    files,
    activeFileIndex,
    isDiffPanelActive,
    guideOpen,
    handleToggleViewed,
    isPathStageable,
    stageFile,
  ]);

  // `P`: the current Markdown file in its next view: the open one, or in All
  // files the one holding focus or the pointer, else the top-most Markdown
  // file in view (resolved when the key is pressed).
  const resolveAllFilesViewTarget = useCallback(
    () => markdownPreview?.resolveViewTarget() ?? null,
    [markdownPreview]
  );
  useMarkdownPreviewKeys({
    controller: markdownPreview,
    targetPath: isDiffPanelActive
      ? (files[activeFileIndex]?.path ?? null)
      : isAllFilesActive
        ? resolveAllFilesViewTarget
        : null,
    files,
    enabled: !guideOpen && (isDiffPanelActive || isAllFilesActive),
    onLocked: (reason) => toast(reason, { id: "markdown-view-locked" }),
  });

  // Shared function: apply a PR response (used by both initial load and PR switch)
  function applyPRResponse(
    data: PRSessionUpdate &
      ReviewSnapshotResponse & {
        repoInfo?: { display: string; branch?: string };
        viewedFiles?: string[];
        error?: string;
        agentCwd?: string | null;
        draftState?: CodeDraftTargetState;
      }
  ) {
    const isPRSwitch = !!data.prMetadata;
    // In-place PR / scope switch (#1590): the draft target moved. Adopt the
    // new target's generation floor and offer any draft it holds.
    adoptDraftTarget(data.draftState);
    const nextFiles = applySnapshot(data);
    dockApi?.getPanel(REVIEW_DIFF_PANEL_ID)?.api.close();
    needsInitialDiffPanel.current = true;
    if (isPRSwitch) {
      setActiveFileIndex(0);
    } else {
      const currentFile = files[activeFileIndex];
      const preserved = currentFile
        ? nextFiles.findIndex((f) => f.path === currentFile.path)
        : -1;
      setActiveFileIndex(preserved >= 0 ? preserved : 0);
    }
    clearPendingSelection();
    updatePRSession({
      ...(data.prMetadata && { prMetadata: data.prMetadata }),
      ...(data.prStackInfo !== undefined && { prStackInfo: data.prStackInfo }),
      ...(data.prStackTree !== undefined && { prStackTree: data.prStackTree }),
      ...(data.prDiffScope && { prDiffScope: data.prDiffScope }),
      ...(data.prDiffScopeOptions && {
        prDiffScopeOptions: data.prDiffScopeOptions,
      }),
      // Scope/switch responses authoritatively report partiality; absence
      // means the patch is complete (e.g. after the local recompute upgrade).
      prPatchIncomplete: data.prPatchIncomplete === true,
      prPatchUpgradeAvailable: data.prPatchUpgradeAvailable === true,
    });
    if (data.repoInfo) {
      setRepoInfo(data.repoInfo);
    }
    if (data.prMetadata) {
      setViewedFiles(data.viewedFiles ? new Set(data.viewedFiles) : new Set());
    }
    setDiffError(data.error || null);
    applySemanticDiffAdvert(data.semanticDiff);
    applyCallFlowAdvert(data.callFlow);
    // The PR's local checkout changes on switch (and warms in later). Use the
    // server's value when present; otherwise clear it on a switch so the Open-in
    // button can't keep pointing at the previous PR's checkout (the 5s freshness
    // probe re-advertises the new one). Scope toggles keep the same checkout.
    if (data.agentCwd !== undefined) {
      setAgentCwd(data.agentCwd);
    } else if (isPRSwitch) {
      setAgentCwd(null);
    }
    resetStagedFiles();
  }

  prStackCallbacksRef.current = {
    applyPRResponse,
    onError: (message) => {
      setDiffError(message);
    },
    beforeSwitch: flushReviewProgress,
  };

  // Shared helper: fetch a diff switch and update state.
  // Returns true on success, false on failure — callers that optimistically
  // updated UI state (e.g. the base picker) can use this to revert.
  const fetchDiffSwitch = useCallback(
    async (
      fullDiffType: string,
      baseOverride?: string,
      options?: {
        preserveFile?: boolean;
        explicitBase?: boolean;
        /**
         * Re-fetch of the SAME diff selection, where a per-path patch delta is a
         * real content change. Set ONLY by the staleness refresh and the
         * post-fetch base refresh: it is what licenses auto-mark-viewed's Rule 5
         * to drop a checkmark. Never set by the whitespace toggle (its deltas
         * are a presentation choice) nor by any switch that changes what is
         * being compared, including a commit detour.
         */
        contentRefresh?: boolean;
      }
    ): Promise<boolean> => {
      setIsLoadingDiff(true);
      try {
        await flushReviewProgress();
        const res = await fetch("/api/diff/switch", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(currentServerSession() && {
              "X-Plannotator-Session": currentServerSession()!,
            }),
          },
          body: JSON.stringify({
            diffType: fullDiffType,
            // Server ignores base for modes that don't use it (uncommitted/staged/etc),
            // so forwarding unconditionally is safe and keeps the request shape uniform.
            ...((baseOverride ?? selectedBase) && {
              base: baseOverride ?? selectedBase,
            }),
            hideWhitespace: diffHideWhitespace,
            // True only when the base came from the picker THIS request — the
            // server then honors it verbatim (no origin/* canonicalization).
            // Echoed bases (diff-type switches, refreshes) stay canonicalizable
            // so an early-loaded client can't revert the startup base upgrade.
            ...(options?.explicitBase && { explicitBase: true }),
          }),
        });

        if (!res.ok) {
          throw new Error("Failed to switch diff");
        }

        const data = (await res.json()) as ReviewSnapshotResponse & {
          diffType: string;
          base?: string;
          gitContext?: GitContext;
          diffOptions?: DiffOption[];
          error?: string;
          superseded?: boolean;
        };

        // A newer switch superseded this one server-side — ignore this stale
        // body so it can't overwrite the newer result (last-response-wins).
        if (data.superseded) {
          return true;
        }
        // Leave-Commits restore memo: any APPLIED switch to a non-commit diff
        // (the restore itself, the Git-status since-base reset, a manual
        // DiffTypePicker escape, a worktree switch) ends the commit family, so
        // the memo it would restore is spent. The superseded early-return above
        // never reaches this clear, so a stale response can't drop a memo a
        // newer commit switch still needs — correct by construction. Failed
        // switches never get here either, keeping the memo for a later retry.
        if (!isCommitDiffType(data.diffType)) {
          preCommitDiffRef.current = null;
        }
        const nextFiles = applySnapshot(data);
        // Durable progress reconciles every new snapshot independently of the
        // auto-view setting. Keep the legacy in-memory rule only for surfaces
        // without a stable persistence identity (e.g. piped patches).
        const unviewed = resolveDiffSwitchUnviews({
          enabled: autoViewedEnabled && reviewProgressStatus !== "ready",
          contentRefresh: options?.contentRefresh === true,
          requestedDiffType: fullDiffType,
          activeDiffType: diffType,
          requestedBase: baseOverride ?? selectedBase,
          activeBase: selectedBase,
          appliedDiffType: data.diffType,
          isCommitDiffType,
          previousFiles: files,
          nextFiles,
          viewedFiles: viewedFilesRef.current,
        });
        if (unviewed.length > 0) {
          setViewedFiles((prev) => {
            const next = new Set(prev);
            for (const path of unviewed) {
              next.delete(path);
            }
            return next;
          });
        }
        applySemanticDiffAdvert(data.semanticDiff);
        applyCallFlowAdvert(data.callFlow);

        if (options?.preserveFile) {
          // Whitespace toggle: update patch in-place, keep the active file.
          // If the current file was removed (whitespace-only), retarget the
          // dock panel to the first remaining file.
          // A jj revision rewritten since it was opened (editing `@`) comes back
          // as its successor's jj-commit id: adopt it, or the next refresh would
          // ask for the frozen id again and the rail could not mark the row.
          if (
            isCommitDiffType(data.diffType) &&
            data.diffType !== fullDiffType
          ) {
            setDiffType(data.diffType);
          }
          if (data.diffOptions) {
            setWorkspaceDiffOptions(data.diffOptions);
          }
          // Adopt the server's base even on in-place refreshes: the staleness
          // Refresh and post-Fetch paths both preserveFile, and they're exactly
          // when the server may canonicalize the base (main -> origin/main after
          // the startup upgrade). Keeping the old name would send /api/file-content
          // and Ask AI context requests against the wrong base.
          if (data.base) {
            setSelectedBase(data.base);
            setCommittedBase(data.base);
          }
          const currentPath = files[activeFileIndex]?.path;
          const nextIdx = currentPath
            ? nextFiles.findIndex((f) => f.path === currentPath)
            : -1;
          if (nextIdx !== -1) {
            setActiveFileIndex(nextIdx);
          } else if (nextFiles[0]) {
            setActiveFileIndex(0);
            openDiffFile(nextFiles[0].path);
          }
          // Line numbers can shift when whitespace handling changes, so a
          // selection anchored to the old patch is stale — clear it (the
          // non-preserve branch below already does).
          clearPendingSelection();
          // The refetched sidecar already reflects this session's staging;
          // stale overrides would fight the fresh snapshot.
          resetStagedFiles();
        } else {
          dockApi?.getPanel(REVIEW_DIFF_PANEL_ID)?.api.close();
          needsInitialDiffPanel.current = true;
          setDiffType(data.diffType);
          if (data.diffOptions) {
            setWorkspaceDiffOptions(data.diffOptions);
          }
          if (data.base) {
            setSelectedBase(data.base);
            setCommittedBase(data.base);
          }
          setActiveFileIndex(0);
          clearPendingSelection();
          resetStagedFiles();
        }
        // Merge only the refreshable/per-cwd fields. This runs for in-place
        // staleness refreshes too: GitButler stacks and branches can change while
        // the visible patch stays identical, so preserving the active file must
        // not preserve a stale picker. Keep the original `worktrees`,
        // `availableBranches`, and `currentBranch`: the latter labels the launch
        // cwd in WorktreePicker rather than the currently-selected worktree.
        if (data.gitContext) {
          const incomingGitContext = data.gitContext;
          setGitContext((prev) => {
            if (!prev) {
              return incomingGitContext;
            }
            const {
              compareTarget: _prevCompareTarget,
              diffAvailability: _prevDiffAvailability,
              diffFallback: _prevDiffFallback,
              jjEvologs: _prevJjEvologs,
              recentCommits: _prevRecentCommits,
              ...prevRest
            } = prev;
            return {
              ...prevRest,
              defaultBranch: incomingGitContext.defaultBranch,
              diffOptions: incomingGitContext.diffOptions,
              ...(incomingGitContext.compareTarget !== undefined
                ? { compareTarget: incomingGitContext.compareTarget }
                : {}),
              ...(incomingGitContext.diffAvailability !== undefined
                ? { diffAvailability: incomingGitContext.diffAvailability }
                : {}),
              ...(incomingGitContext.diffFallback !== undefined
                ? { diffFallback: incomingGitContext.diffFallback }
                : {}),
              ...(incomingGitContext.jjEvologs !== undefined
                ? { jjEvologs: incomingGitContext.jjEvologs }
                : {}),
              // HEAD differs per worktree, so refresh the commit-baseline picker.
              ...(incomingGitContext.recentCommits !== undefined
                ? { recentCommits: incomingGitContext.recentCommits }
                : {}),
            };
          });
        }
        setDiffError(data.error || null);
        return true;
      } catch (error) {
        console.error("Failed to switch diff:", error);
        setDiffError(
          error instanceof Error ? error.message : "Failed to switch diff"
        );
        return false;
      } finally {
        setIsLoadingDiff(false);
      }
    },
    [
      dockApi,
      resetStagedFiles,
      selectedBase,
      diffHideWhitespace,
      files,
      activeFileIndex,
      openDiffFile,
      applySemanticDiffAdvert,
      applyCallFlowAdvert,
      applySnapshot,
      clearPendingSelection,
      autoViewedEnabled,
      diffType,
      reviewProgressStatus,
      flushReviewProgress,
    ]
  );

  // Switch the base branch the current diff compares against.
  // Only triggers a refetch when the active mode actually uses a base.
  // Optimistically updates the picker; reverts if the server-side switch
  // fails so the chip doesn't lie about what the viewer is actually showing.
  const handleBaseSelect = useCallback(
    async (branch: string) => {
      if (branch === selectedBase) {
        return;
      }
      const previous = selectedBase;
      setSelectedBase(branch);
      if (
        activeDiffBase === "since-base" ||
        activeDiffBase === "branch" ||
        activeDiffBase === "merge-base" ||
        activeDiffBase === "jj-line" ||
        activeDiffBase === "jj-evolog"
      ) {
        const ok = await fetchDiffSwitch(diffType, branch, {
          explicitBase: true,
        });
        if (!ok) {
          setSelectedBase(previous);
        }
      }
    },
    [selectedBase, activeDiffBase, diffType, fetchDiffSwitch]
  );

  // Switch diff type (uncommitted, last-commit, branch) — composes worktree prefix if active
  const handleDiffSwitch = useCallback(
    async (baseDiffType: string) => {
      const fullDiffType = activeWorktreePath
        ? `worktree:${activeWorktreePath}:${baseDiffType}`
        : baseDiffType;
      if (fullDiffType === diffType) {
        return;
      }
      // For evolog, default to the second entry (previous state of @) so the
      // server doesn't fall back to the jj bookmark/trunk revset.
      // When leaving evolog, restore the base to the detected compare target
      // so other base-dependent modes (jj-line) don't inherit a commit ID.
      const evologSecond = gitContext?.jjEvologs?.[1];
      const enteringEvolog =
        baseDiffType === "jj-evolog" && evologSecond !== undefined;
      const leavingEvolog =
        !enteringEvolog &&
        activeDiffBase === "jj-evolog" &&
        gitContext?.defaultBranch;
      const baseOverride = enteringEvolog
        ? evologSecond.commitId
        : leavingEvolog
          ? gitContext.defaultBranch
          : undefined;
      if (baseOverride) {
        setSelectedBase(baseOverride);
      }
      await fetchDiffSwitch(fullDiffType, baseOverride);
    },
    [diffType, activeDiffBase, activeWorktreePath, fetchDiffSwitch, gitContext]
  );

  // Toggling to Sections means "show me the since-base review" — if another
  // mode is active, switch the LIVE diff back along with the view. No writes
  // to the persisted view/diff pair: the toggle only records the last-used
  // memo (via selectPanelView), so there is no pair to keep consistent here
  // (Settings, which does persist, enforces the
  // sections ⟺ since-base coupling via the shared setters in
  // config/review-view).
  const handleSwitchToSections = useCallback(() => {
    selectPanelView("sections");
    if (activeDiffBase !== "since-base") {
      void handleDiffSwitch("since-base");
    }
  }, [selectPanelView, activeDiffBase, handleDiffSwitch]);

  // Unified toggle handler for all three panel views. Sections carries a
  // diff coupling (it can render nothing but since-base); Commits switches
  // the view alone (its session machine then owns the diff via commit
  // clicks / HEAD auto-select); and Tree restores the pre-Commits diff when
  // it's the exit from the Commits view — the commit click hijacked the
  // single session-global diff, so leaving the view brings back what the
  // session was reviewing before. Outside that exit, Tree still leaves the
  // active diff as-is (it can render any diff).
  const handlePanelViewSelect = useCallback(
    (view: "sections" | "commits" | "tree") => {
      if (view === "commits") {
        // The Commits rail has no search input, so an open search would become
        // hidden-but-live: the query keeps matching, marks keep rendering, and
        // Enter keeps stepping matches with no way to see or edit any of it.
        // Entering the view ends the search session cleanly.
        if (searchQuery) {
          clearSearch();
        }
        if (isSearchOpen) {
          closeSearch();
        }
      }
      if (view === "sections") {
        handleSwitchToSections();
        return;
      }
      if (
        view === "tree" &&
        panelView === "commits" &&
        // A commit diff on screen is the normal exit. The in-flight arm covers
        // exiting while a commit switch (typically the HEAD auto-select right
        // after entry) hasn't landed yet — the memo is captured synchronously
        // before that fetch, so memo + loading means a commit diff is inbound;
        // issuing the restore now supersedes it server-side (epoch guard) and
        // its stale body is ignored client-side.
        (isCommitDiffType(diffType) ||
          (isLoadingDiff && preCommitDiffRef.current !== null))
      ) {
        // Restore through fetchDiffSwitch with the memo's FULL diff type (not
        // handleDiffSwitch, which would re-compose the current worktree prefix
        // over an already-composed one). No memo — the page reloaded while a
        // commit diff was active; refs don't survive — falls back to the
        // session default, same resolution handleWorktreeSwitch applies. A
        // failed switch keeps the commit diff on screen with the normal
        // diffError and the memo intact (no retry loop; the next exit — or a
        // manual picker switch — is the recovery path).
        const target = resolveCommitExitDiff(preCommitDiffRef.current, {
          preferredDefault: configStore.get("defaultDiffType"),
          diffOptions: gitContext?.diffOptions ?? [],
          activeWorktreePath,
        });
        void fetchDiffSwitch(target.diffType, target.base ?? undefined);
      }
      selectPanelView(view);
    },
    [
      handleSwitchToSections,
      selectPanelView,
      searchQuery,
      isSearchOpen,
      clearSearch,
      closeSearch,
      panelView,
      diffType,
      isLoadingDiff,
      gitContext,
      activeWorktreePath,
      fetchDiffSwitch,
    ]
  );

  // Open a commit's own diff (vs its first parent) in the center dock. The
  // switch resets the dock to the all-files surface via the existing
  // needsInitialDiffPanel flow; re-clicking the active commit just re-focuses
  // that panel (e.g. after the user closed the tab).
  const handleSelectCommit = useCallback(
    (sha: string) => {
      // Compose the worktree prefix ONCE and use it for both the re-click check
      // and the switch itself (going through handleDiffSwitch would compose it
      // a second time in a second place — fragile duplication for no benefit;
      // its evolog base handling never applies to commit diffs).
      // A jj session opens the jj family (the git provider owns `commit:`, and
      // a pure jj repo has no git work tree to run it in); jj has no worktrees.
      const fullDiffType =
        commitsVcs === "jj"
          ? `jj-commit:${sha}`
          : activeWorktreePath
            ? `worktree:${activeWorktreePath}:commit:${sha}`
            : `commit:${sha}`;
      if (fullDiffType === diffType) {
        openAllFilesPanel();
        return;
      }
      // First entry into the commit family (covers both user clicks and the
      // HEAD auto-select, which routes through this same handler): remember the
      // diff the session came from so leaving the Commits view can restore it.
      // Walking further commits must not overwrite the memo with another commit
      // diff — the exit target is where the REVIEW was, not the previous stop
      // on the rail. A capture whose switch then fails or is superseded leaves
      // a memo with no commit diff active; harmless, since the memo is only
      // read while one is, and re-entry recaptures over it.
      if (!isCommitDiffType(diffType)) {
        preCommitDiffRef.current = { diffType, base: selectedBase };
      }
      void fetchDiffSwitch(fullDiffType);
    },
    [
      activeWorktreePath,
      commitsVcs,
      diffType,
      selectedBase,
      fetchDiffSwitch,
      openAllFilesPanel,
    ]
  );

  // The Commits-view session machine (log + poll + HEAD auto-select + center
  // veil) lives in the hook so its invariants stay in one file; App supplies
  // the pieces it owns — visibility, the active commit, switch state, and the
  // open-a-commit path (the SAME one user clicks take).
  const commitsView = useCommitsView({
    enabled: showCommitsPanel && !!origin,
    // Worktree and base changes re-anchor the history/divider; commit clicks
    // deliberately don't (paging state survives them).
    contextKey: `${activeWorktreePath ?? ""}|${committedBase ?? ""}`,
    activeCommitSha,
    isLoadingDiff,
    diffError,
    onOpenCommit: handleSelectCommit,
  });

  // Reload un-trap: the server keeps ONE session-global diff, so a page
  // loaded while a commit:<sha> diff is active is served that commit — but
  // the opening panel view is never Commits (deliberately not persisted, and
  // the restore memo above is client memory that didn't survive either), so
  // the session would open on the tree stuck showing a historical commit
  // with no marked picker option and no restore path. Snap it back to the
  // session default once, on load only — a commit diff the USER opens later
  // in this session must never be snapped, hence the one-shot ref that burns
  // on the first settled load regardless of what it observed.
  //
  // Deliberately NOT gated on openStatePinned: `--diff-type` does not accept
  // commit:<sha> in v1, so a pinned session can never be serving a commit
  // diff on load. If v1.1 ever adds commit:<sha> to the accepted open states,
  // this snap-back would clobber the flag — re-gate it then.
  const snappedCommitDiffOnLoad = useRef(false);
  useEffect(() => {
    if (snappedCommitDiffOnLoad.current || isLoading || !diffData) {
      return;
    }
    snappedCommitDiffOnLoad.current = true;
    if (!isCommitDiffType(diffType)) {
      return;
    }
    // Named snapshot scopes have a marked picker option and an ordinary exit path.
    if (
      gitContext?.diffOptions.some((option) => option.id === activeDiffBase)
    ) {
      return;
    }
    if (panelView === "commits") {
      return;
    } // defensive: unreachable on load
    const target = resolveCommitExitDiff(null, {
      preferredDefault: configStore.get("defaultDiffType"),
      diffOptions: gitContext?.diffOptions ?? [],
      activeWorktreePath,
    });
    void fetchDiffSwitch(target.diffType);
  }, [
    isLoading,
    diffData,
    diffType,
    activeDiffBase,
    panelView,
    gitContext,
    activeWorktreePath,
    fetchDiffSwitch,
  ]);

  // Self-heal a conflicted persisted pair: reviewPanelView=sections with a
  // non-since-base defaultDiffType. Every UI writer enforces the coupling
  // (sections ⟺ since-base), but configStore.init() applies config.json over
  // the cookie WITHOUT it — so a stale server value (a debounced write lost
  // when a session closed, or a pre-feature config file) re-corrupts the pair
  // on every load: the server opens on the stale diff in the classic tree
  // while the cookie still says Git status. Trust the view choice, repair the
  // diff default (cookie + config.json), and bring the live session along.
  // Keyed to persistedPanelView, NEVER the live panelView: the header toggle
  // is session-only and must not be able to trigger a settings write, even
  // indirectly through this repair. Only a pair that Settings or an old config
  // file actually PERSISTED conflicted gets healed — a reviewer who never
  // chose a view has no persisted value and is never touched.
  const healedPanelPairOnLoad = useRef(false);
  useEffect(() => {
    if (healedPanelPairOnLoad.current || isLoading || !diffData) {
      return;
    }
    // shouldRepairPanelPair bails ENTIRELY for a caller-pinned session (not
    // just the diff-switch leg): the repair's other half is a config.json
    // write, and a flagged session must not cause a settings write it would
    // not otherwise cause.
    if (
      !shouldRepairPanelPair({
        openStatePinned,
        sectionsCapable,
        persistedPanelView,
        defaultDiffType: configStore.get("defaultDiffType"),
      })
    ) {
      return;
    }
    healedPanelPairOnLoad.current = true;
    // Re-assert the pair through the coupled setter (repairs cookie +
    // config.json), then bring the live session along. This is a repair,
    // not a user choice — it must not overwrite the last-used memo.
    setReviewPanelView("sections", { recordLastUsed: false });
    if (activeDiffBase !== "since-base") {
      void handleDiffSwitch("since-base");
    }
  }, [
    isLoading,
    diffData,
    sectionsCapable,
    persistedPanelView,
    activeDiffBase,
    handleDiffSwitch,
    openStatePinned,
  ]);

  // Switch worktree context (or back to main repo). Preserves the current
  // diff mode across the switch — if the reviewer was looking at "PR Diff"
  // in the main repo, they should keep looking at "PR Diff" in the target
  // worktree rather than being silently snapped back to "Uncommitted".
  //
  // EXCEPT commit:<sha> diffs: every other mode recomputes meaningfully
  // against the target worktree, but a commit diff is context-bound content —
  // worktrees share one object database, so "preserving" it just re-renders
  // the OLD context's commit byte-for-byte. Fall back to the session's normal
  // default (same option-availability rule resolveInitialDiffType applies).
  const handleWorktreeSwitch = useCallback(
    async (worktreePath: string | null) => {
      if (worktreePath === activeWorktreePath) {
        return;
      }
      let carriedBase = activeDiffBase;
      if (commitShaFromMode(activeDiffBase)) {
        const preferred = configStore.get("defaultDiffType");
        const options = gitContext?.diffOptions ?? [];
        carriedBase = options.some((o) => o.id === preferred)
          ? preferred
          : (options[0]?.id ?? "uncommitted");
      }
      const fullDiffType = worktreePath
        ? `worktree:${worktreePath}:${carriedBase}`
        : carriedBase;
      await fetchDiffSwitch(fullDiffType);
    },
    [activeWorktreePath, activeDiffBase, gitContext, fetchDiffSwitch]
  );

  // Re-fetch diff when hideWhitespace toggles so the server applies git diff -w.
  // Preserves the active file since only whitespace hunks change.
  const hideWhitespaceSyncRef = useRef({
    diffType,
    fetchDiffSwitch,
    gitContext,
    selectedBase,
  });
  hideWhitespaceSyncRef.current = {
    diffType,
    fetchDiffSwitch,
    gitContext,
    selectedBase,
  };
  const hideWhitespaceInitialized = useRef(false);
  useEffect(() => {
    const current = hideWhitespaceSyncRef.current;
    if (
      typeof diffHideWhitespace !== "boolean" ||
      !origin ||
      (!current.gitContext && reviewMode !== "workspace")
    ) {
      return;
    }
    if (!hideWhitespaceInitialized.current) {
      hideWhitespaceInitialized.current = true;
      return;
    }
    current.fetchDiffSwitch(
      current.diffType,
      current.selectedBase ?? undefined,
      {
        preserveFile: true,
      }
    );
  }, [diffHideWhitespace, origin, reviewMode]);

  // --- Diff staleness ---------------------------------------------------------
  // Files changing mid-review (an agent editing/committing while the user
  // reviews) make the snapshot on screen stale. The hook polls the server's
  // cheap fingerprint check; the toolbar shows a non-blocking notice and the
  // user refreshes when THEY are ready — never automatically (annotations are
  // line-anchored; rug-pulling the diff under them is worse than staleness).
  const diffFreshness = useDiffFreshness({
    // Static patch: the bytes are the session. Nothing can go stale, so the
    // probe would only poll an endpoint with no fingerprint to compare.
    enabled: !!origin && !isStaticPatch && !lifecycle.review?.frozen,
    resetKey: diffData?.rawPatch ?? "",
    ...(snapshotId !== undefined ? { snapshotId } : {}),
    onAgentCwd: setAgentCwd,
    onBaseBehindRemote: setBaseBehindRemote,
  });

  // "Baseline is behind GitHub · Fetch" — fetch the remote default branch,
  // then recompute the current diff in place (preserving the active file).
  // Live diff selection for async completions that must detect "the user
  // moved on" (see handleFetchBase). Updated every render.
  const liveSelectionRef = useRef({ diffType, selectedBase });
  liveSelectionRef.current = { diffType, selectedBase };

  const handleFetchBase = useCallback(async () => {
    // Captured at click time; compared against the live ref when the fetch
    // completes. The replay exists to refresh the SAME view with the fetched
    // baseline — if the user switched diff type or base while the (possibly
    // slow) fetch ran, replaying the captured values would win the switch
    // epoch and silently yank them back to the old view.
    const captured = { diffType, selectedBase };
    setIsFetchingBase(true);
    try {
      const res = await fetch("/api/fetch-base", { method: "POST" });
      if (!res.ok) {
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        baseBehindRemote?: boolean;
      };
      setBaseBehindRemote(data.baseBehindRemote === true);
      const now = liveSelectionRef.current;
      if (
        now.diffType === captured.diffType &&
        now.selectedBase === captured.selectedBase
      ) {
        await fetchDiffSwitch(
          captured.diffType,
          captured.selectedBase ?? undefined,
          { preserveFile: true, contentRefresh: true }
        );
      }
    } catch {
      // Best-effort: the banner stays and the user can retry.
    } finally {
      setIsFetchingBase(false);
    }
  }, [diffType, selectedBase, fetchDiffSwitch, setBaseBehindRemote]);

  const refreshCommitsView = commitsView.refresh;
  const handleRefreshStaleDiff = useCallback(() => {
    if (prMetadata) {
      // Either scope can be stale now: full-stack via its local VCS
      // fingerprint, and ANY scope via a snapshot mismatch (another tab
      // switched scope or PR). Re-selecting the CURRENT scope re-fetches the
      // server's snapshot for this tab (the endpoint has no same-scope
      // early-return). Known residual: after a cross-tab PR SWITCH this
      // updates the patch but not prMetadata (the scope endpoint doesn't
      // carry it) — accepted for the rare two-tab case.
      //
      // Incomplete layer patch: the server's layer branch runs the local
      // recompute, which can park for MINUTES behind checkout warmup — use
      // the non-blocking upgrade path (progress notice) instead of
      // handlePRDiffScopeSelect's full-screen switch overlay.
      if (prDiffScope === "layer" && prPatchIncomplete) {
        void handleLoadFullDiff();
      } else {
        void handlePRDiffScopeSelect(prDiffScope);
      }
      return;
    }
    // Same params, fresh snapshot. preserveFile keeps the reviewer on the
    // file they were reading; contentRefresh licenses Rule 5, because here a
    // per-path patch delta really is the content having changed underneath.
    void fetchDiffSwitch(diffType, selectedBase ?? undefined, {
      preserveFile: true,
      contentRefresh: true,
    });
    // New commits are part of what went stale — bring the rail along.
    if (showCommitsPanel) {
      refreshCommitsView();
    }
  }, [
    prMetadata,
    prDiffScope,
    prPatchIncomplete,
    handlePRDiffScopeSelect,
    handleLoadFullDiff,
    fetchDiffSwitch,
    diffType,
    selectedBase,
    showCommitsPanel,
    refreshCommitsView,
  ]);

  // Select annotation - switches file if needed and scrolls to it.
  // isAllFilesActive is read through the ref (declared with the state): this
  // handler is baked into Pierre slot portals, which only republish on item
  // version bumps — a stale captured value would yank the user out of the
  // all-files tab into the single-file panel when they click an annotation.
  // Inline-card selection: toggle the highlight + ring only. No scroll, no file
  // switch — the clicked card is already on screen. Clicking the selected card
  // again (or a null id) clears it.
  const handleSelectAnnotation = useCallback((id: string | null) => {
    // An inline selection supersedes any pending sidebar/findings navigate target,
    // so a later remount (Refresh / base switch) doesn't re-scroll back to it.
    setScrollTargetAnnotation(null);
    setSelectedAnnotationId((prev) => {
      const next = !id || prev === id ? null : id;
      selectedAnnotationIdRef.current = next;
      return next;
    });
  }, []);

  // --- PR description annotations (comment-only prose store) ---
  // The web-highlighter marks live in AnnotatableDescription; App owns only the
  // data. The wrapper reconciles marks (apply new / remove deleted) off this store.
  const handleAddDescriptionAnnotation = useCallback(
    (ann: Annotation) => {
      // Stamp the active PR so the note stays bound to it across an in-place switch.
      const annotation: Annotation = {
        ...ann,
        ...(prMetadata?.url !== undefined ? { prUrl: prMetadata.url } : {}),
      };
      const index = descriptionAnnotationsRef.current.length;
      const beforeSelection = selectedDescriptionAnnotationIdRef.current;
      descriptionAnnotationsRef.current = [
        ...descriptionAnnotationsRef.current,
        annotation,
      ];
      setDescriptionAnnotations(descriptionAnnotationsRef.current);
      selectedDescriptionAnnotationIdRef.current = ann.id;
      setSelectedDescriptionAnnotationId(ann.id);
      if (ann.artifact) {
        setSelectedCommentAnnotationId(null);
      }
      reviewHistory.record({
        kind: "description",
        mutations: [{ kind: "add", item: annotation, index }],
        beforeSelection,
        afterSelection: ann.id,
      });
    },
    [prMetadata?.url, reviewHistory]
  );

  const handleSelectDescriptionAnnotation = useCallback(
    (id: string | null) => {
      setSelectedDescriptionAnnotationId((prev) => {
        const next = !id || prev === id ? null : id;
        selectedDescriptionAnnotationIdRef.current = next;
        return next;
      });
      if (!id) {
        return;
      }
      const ann = descriptionAnnotations.find((a) => a.id === id);
      if (ann?.artifact) {
        setSelectedCommentAnnotationId(null);
        openPRArtifactsPanel();
      }
    },
    [descriptionAnnotations, openPRArtifactsPanel]
  );

  const handleDeleteDescriptionAnnotation = useCallback(
    (id: string) => {
      const index = descriptionAnnotationsRef.current.findIndex(
        (annotation) => annotation.id === id
      );
      const annotation = descriptionAnnotationsRef.current[index];
      if (!annotation) {
        return;
      }
      const beforeSelection = selectedDescriptionAnnotationIdRef.current;
      descriptionAnnotationsRef.current =
        descriptionAnnotationsRef.current.filter((item) => item.id !== id);
      setDescriptionAnnotations(descriptionAnnotationsRef.current);
      const afterSelection = beforeSelection === id ? null : beforeSelection;
      selectedDescriptionAnnotationIdRef.current = afterSelection;
      setSelectedDescriptionAnnotationId(afterSelection);
      reviewHistory.record({
        kind: "description",
        mutations: [{ kind: "delete", item: annotation, index }],
        beforeSelection,
        afterSelection,
      });
    },
    [reviewHistory]
  );

  // Ask AI about a description selection — file-less scope ask (same mechanism
  // the HTML viewer uses). The popover passes the label + selected text.
  const handleAskAIForDescription = useCallback<CommentAskAIHandler>(
    (question, context) => {
      askAI({
        prompt: question,
        scope: {
          kind: "selection",
          label: context.label ?? "PR description",
          text: context.text,
        },
      });
    },
    [askAI]
  );

  // --- PR comment annotations (button-driven notes attached to a whole comment) ---
  const handleAddCommentAnnotation = useCallback(
    (
      commentId: string,
      commentAuthor: string,
      commentBody: string,
      text: string,
      options?: { id?: string; artifact?: ArtifactAnnotationMeta }
    ) => {
      const ann: CommentAnnotation = {
        id: options?.id ?? crypto.randomUUID(),
        commentId,
        commentAuthor,
        commentBody,
        text,
        createdAt: Date.now(),
        ...(prMetadata?.url !== undefined ? { prUrl: prMetadata.url } : {}),
        ...(options?.artifact !== undefined
          ? { artifact: options.artifact }
          : {}),
      };
      const index = commentAnnotationsRef.current.length;
      const beforeSelection = selectedCommentAnnotationIdRef.current;
      commentAnnotationsRef.current = [...commentAnnotationsRef.current, ann];
      setCommentAnnotations(commentAnnotationsRef.current);
      selectedCommentAnnotationIdRef.current = ann.id;
      setSelectedCommentAnnotationId(ann.id);
      if (ann.artifact) {
        setSelectedDescriptionAnnotationId(null);
      }
      reviewHistory.record({
        kind: "comment",
        mutations: [{ kind: "add", item: ann, index }],
        beforeSelection,
        afterSelection: ann.id,
      });
    },
    [prMetadata?.url, reviewHistory]
  );

  const handleSelectCommentAnnotation = useCallback(
    (id: string | null) => {
      setSelectedCommentAnnotationId((prev) => {
        const next = !id || prev === id ? null : id;
        selectedCommentAnnotationIdRef.current = next;
        return next;
      });
      if (!id) {
        return;
      }
      // Reveal the source comment: open the PR Overview panel and signal
      // PRCommentsTab to select + scroll to it.
      const ann = commentAnnotations.find((a) => a.id === id);
      if (ann?.artifact) {
        setSelectedDescriptionAnnotationId(null);
        openPRArtifactsPanel();
      } else if (ann) {
        openPROverviewPanel();
        setCommentScrollTarget((prev) => ({
          commentId: ann.commentId,
          token: (prev?.token ?? 0) + 1,
        }));
      }
    },
    [commentAnnotations, openPROverviewPanel, openPRArtifactsPanel]
  );

  const handleDeleteCommentAnnotation = useCallback(
    (id: string) => {
      const index = commentAnnotationsRef.current.findIndex(
        (annotation) => annotation.id === id
      );
      const annotation = commentAnnotationsRef.current[index];
      if (!annotation) {
        return;
      }
      const beforeSelection = selectedCommentAnnotationIdRef.current;
      commentAnnotationsRef.current = commentAnnotationsRef.current.filter(
        (item) => item.id !== id
      );
      setCommentAnnotations(commentAnnotationsRef.current);
      const afterSelection = beforeSelection === id ? null : beforeSelection;
      selectedCommentAnnotationIdRef.current = afterSelection;
      setSelectedCommentAnnotationId(afterSelection);
      reviewHistory.record({
        kind: "comment",
        mutations: [{ kind: "delete", item: annotation, index }],
        beforeSelection,
        afterSelection,
      });
    },
    [reviewHistory]
  );

  const handleAskAIForComment = useCallback<CommentAskAIHandler>(
    (question, context) => {
      askAI({
        prompt: question,
        scope: {
          kind: "selection",
          label: context.label ?? "PR comment",
          text: context.text,
        },
      });
    },
    [askAI]
  );

  // Prose notes for the ACTIVE PR only. The full arrays keep every PR's notes
  // (and persist them to the draft) so an in-place switch loses nothing; these
  // filtered views drive display/export/count so notes never render or ship
  // against the wrong PR. A switch back re-reveals the originals.
  const visibleDescriptionAnnotations = useMemo(
    () =>
      descriptionAnnotations.filter((a) =>
        proseAnnotationMatchesPr(a, prMetadata?.url)
      ),
    [descriptionAnnotations, prMetadata?.url]
  );
  const visibleCommentAnnotations = useMemo(
    () =>
      commentAnnotations.filter((a) =>
        proseAnnotationMatchesPr(a, prMetadata?.url)
      ),
    [commentAnnotations, prMetadata?.url]
  );

  // Sidebar navigation: select AND scroll-to the comment (DiffsHub "set +
  // scroll"). The token bump re-fires the panels' scroll effect even when the
  // same comment is clicked twice; in single-file mode it switches to the
  // owning file first so the scroll target exists.
  const handleNavigateToAnnotation = useCallback(
    (id: string | null) => {
      if (!id) {
        setSelectedAnnotationId(null);
        return;
      }
      const annotation = allAnnotationsRef.current.find((a) => a.id === id);
      // An annotation that's gone (deleted) or filtered out of the active
      // PR/diff-scope has nothing in the current diff to scroll to or highlight,
      // so don't fake a selection on it. Clear the current selection instead of
      // silently no-opping, so the click still gives visible feedback rather than
      // appearing broken (e.g. after an in-place PR switch leaves stale sidebar
      // cards listed).
      if (
        !annotation ||
        !annotationMatchesPrScope(annotation, prMetadata?.url, prDiffScope)
      ) {
        setSelectedAnnotationId(null);
        return;
      }
      // Call-Flow-native feedback has no honest inline diff destination. Return
      // it to the analysis surface instead of opening an unrelated file row and
      // issuing a scroll request that cannot resolve.
      const navigation = annotationNavigation(annotation);
      if (navigation === "call-flow") {
        openCallFlowPanel();
        setSelectedAnnotationId(id);
        return;
      }
      // Outdated comments (#1590) are not drawn on the diff, so a scroll target
      // could never resolve: open the file when it is still in the diff and
      // select the card, without a dead scroll request.
      if (navigation === "select-file") {
        if (!guideOpen && !isAllFilesActiveRef.current) {
          openAnnotatedDiff(annotation);
        }
        setSelectedAnnotationId(id);
        return;
      }
      const referencePanel = dockApi?.getPanel(REVIEW_CODE_NAV_PANEL_ID);
      if (
        !guideOpen &&
        dockApi &&
        annotation.filePath &&
        (!files.some((file) => file.path === annotation.filePath) ||
          referencePanel?.api.getParameters().filePath === annotation.filePath)
      ) {
        showReferences(null, id);
        setSelectedAnnotationId(id);
        setScrollTargetAnnotation((prev) => ({
          id,
          token: (prev?.token ?? 0) + 1,
        }));
        return;
      }
      // While the guide takeover is open, the dock's active file is meaningless
      // (guide renders its own per-section diffs) — skip the dock file-switch
      // mutation so leaving the guide doesn't land on an unexpected file, and
      // route through the reveal channel instead so the section containing the
      // file expands (a collapsed reviewed section has no mounted viewer —
      // without the reveal, the jump silently no-ops) and focuses before the
      // selection/scroll-target below land in it.
      if (guideOpen) {
        const targetPath = annotation.filePath;
        setGuideRevealFile((prev) => ({
          path: targetPath,
          token: (prev?.token ?? 0) + 1,
          lineNumber: annotation.lineStart,
          side: annotation.side,
        }));
      } else if (!isAllFilesActiveRef.current) {
        openAnnotatedDiff(annotation);
      }
      setSelectedAnnotationId(id);
      setScrollTargetAnnotation((prev) => ({
        id,
        token: (prev?.token ?? 0) + 1,
      }));
    },
    [
      files,
      openAnnotatedDiff,
      prMetadata,
      prDiffScope,
      guideOpen,
      openCallFlowPanel,
      dockApi,
      showReferences,
    ]
  );

  // Diff context bundled into local-mode feedback headers so the receiving
  // agent knows which diff the annotations are anchored to. Uses committedBase
  // (what the server actually computed) and activeDiffBase/activeWorktreePath
  // (derived from the committed diffType). Skipped in PR mode — the PR header
  // already carries the relevant context.
  // Declared before reviewStateValue because both reviewStateValue and the
  // feedbackMarkdown memo below read it; moving it below either would put it
  // in the TDZ when those memos run on first render.
  const feedbackDiffContext = useMemo(
    () =>
      prMetadata || !activeDiffBase
        ? undefined
        : {
            mode: activeDiffBase,
            ...(committedBase != null ? { base: committedBase } : {}),
            worktreePath: activeWorktreePath,
            ...(activeCommitContext?.subject !== undefined
              ? { commitSubject: activeCommitContext.subject }
              : {}),
            ...(activeCommitContext?.shortId !== undefined
              ? { commitShortId: activeCommitContext.shortId }
              : {}),
            ...(snapshotId !== undefined ? { snapshotId } : {}),
          },
    [
      prMetadata,
      activeDiffBase,
      committedBase,
      activeWorktreePath,
      activeCommitContext,
      snapshotId,
    ]
  );

  const prReviewScopeLabel = useMemo(() => {
    if (!prMetadata || !prStackInfo) {
      return;
    }
    if (prDiffScope === "full-stack") {
      return `Diff vs \`${prMetadata.defaultBranch ?? "default branch"}\``;
    }
    return `Diff vs \`${prMetadata.baseBranch}\``;
  }, [prMetadata, prStackInfo, prDiffScope]);

  // Build ReviewState value for dock panel context
  const reviewStateValue = useMemo<ReviewState>(
    () => ({
      files,
      rawPatch: diffData?.rawPatch ?? "",
      focusedFileIndex: activeFileIndex,
      // Null while the guide takeover is open — the CSS-hidden dock's DiffViewer
      // instances derive `isFocused` from this, so this one line strips their
      // focus claim at the source instead of threading `guideOpen` through every
      // dock panel. Guide-side DiffViewers arbitrate focus among themselves.
      focusedFilePath: guideOpen
        ? null
        : (files[activeFileIndex]?.path ?? null),
      diffStyle: effectiveDiffStyle,
      onDiffStyleChange: handleDiffStyleChange,
      isCompactTouchLayout,
      diffOverflow,
      diffIndicators,
      lineDiffType: diffLineDiffType,
      disableLineNumbers: !diffShowLineNumbers,
      disableBackground: !diffShowBackground,
      expandUnchanged: diffExpandUnchanged,
      fontFamily: diffFontFamily || undefined,
      fontSize: diffFontSize || undefined,
      // Only propagate base for modes where it affects old/new content. Avoids
      // needless file-content re-fetches when switching to uncommitted/staged/etc.
      // Uses committedBase (not selectedBase) so file-content queries wait for
      // the new patch to arrive before refetching — otherwise the viewer can
      // briefly pair an old patch with the new base's content.
      reviewBase:
        activeDiffBase === "since-base" ||
        activeDiffBase === "branch" ||
        activeDiffBase === "merge-base" ||
        activeDiffBase === "jj-line" ||
        activeDiffBase === "jj-evolog"
          ? (committedBase ?? undefined)
          : undefined,
      activeDiffBase,
      ...(feedbackDiffContext !== undefined ? { feedbackDiffContext } : {}),
      prReviewScope: prReviewScopeLabel,
      prDiffScope,
      agentCwd,
      canUseLiveWorkspaceActions,
      sourceKind,
      contextExpansionAvailable: !isStaticPatch,
      imagePreviewAvailable: imagePreviewSupported && !isStaticPatch,
      snapshotId,
      markdownPreview,
      onAddMarkdownPreviewComment: handleAddMarkdownPreviewComment,
      onAskAIForMarkdownPreview:
        aiAvailable && !discussions.supported
          ? handleAskAIForMarkdownPreview
          : undefined,
      // Outdated comments (#1590) carry line numbers from an earlier version of
      // the PR: they stay in the sidebar and the export, never on the diff.
      allAnnotations: diffAnnotations,
      externalAnnotations,
      selectedAnnotationId,
      scrollTargetAnnotation,
      pendingSelection,
      onLineSelection: handleLineSelection,
      onRequestLineAnnotation: handleRequestLineAnnotation,
      onAddCallFlowAnnotation: handleAddCallFlowAnnotation,
      onAddAnnotation: handleAddAnnotation,
      onAddAnnotationForFile: handleAddAnnotationForFile,
      // Edit Mode reads and writes the file on disk; a static patch has none.
      editSuggestionsEnabled: editSuggestionsEnabled && !isStaticPatch,
      onAddSuggestionsForFile: handleAddSuggestionsForFile,
      onAddEditorCommentForFile: handleAddEditorCommentForFile,
      onAddFileComment: handleAddFileComment,
      onAddFileCommentForFile: handleAddFileCommentForFile,
      onEditAnnotation: handleEditAnnotation,
      onSelectAnnotation: handleSelectAnnotation,
      onNavigateToAnnotation: handleNavigateToAnnotation,
      onDeleteAnnotation: handleDeleteAnnotation,
      descriptionAnnotations: visibleDescriptionAnnotations,
      selectedDescriptionAnnotationId,
      onAddDescriptionAnnotation: handleAddDescriptionAnnotation,
      onSelectDescriptionAnnotation: handleSelectDescriptionAnnotation,
      onDeleteDescriptionAnnotation: handleDeleteDescriptionAnnotation,
      ...buildContextualAIHandlers(aiAvailable && !discussions.supported, {
        onAskAIForDescription: handleAskAIForDescription,
        onAskAIForComment: handleAskAIForComment,
      }),
      commentAnnotations: visibleCommentAnnotations,
      selectedCommentAnnotationId,
      onAddCommentAnnotation: handleAddCommentAnnotation,
      onSelectCommentAnnotation: handleSelectCommentAnnotation,
      onDeleteCommentAnnotation: handleDeleteCommentAnnotation,
      commentScrollTarget,
      viewedFiles,
      onToggleViewed: handleToggleViewed,
      generatedFiles,
      expandedGeneratedFiles,
      onGeneratedFileCollapsedChange: handleGeneratedFileCollapsedChange,
      showViewedControls: reviewShowViewedControls ?? true,
      showStageControls: reviewShowStageControls ?? true,
      stagedFiles,
      stagingFile,
      onStage: stageFile,
      canStageFiles: Boolean(canStageFiles),
      canStagePath: isPathStageable,
      currentWorktreePath: activeWorktreePath,
      guideRevealFile,
      onGuideRevealFile: handleGuideRevealFile,
      stageError,
      searchQuery: isSearchPending ? "" : debouncedSearchQuery,
      isSearchPending,
      debouncedSearchQuery,
      activeFileSearchMatches,
      activeSearchMatchId,
      activeSearchMatch:
        activeSearchMatch?.filePath === files[activeFileIndex]?.path
          ? activeSearchMatch
          : null,
      searchMatches,
      allFilesActiveSearchMatch: activeSearchMatch,
      aiAvailable,
      aiMessages,
      onAskAI: handleAskAI,
      onAskAIForFile: handleAskAIForFile,
      isAILoading: aiIsCreatingSession || aiIsStreaming,
      onViewAIResponse: handleViewAIResponse,
      onClickAIMarker: handleClickAIMarker,
      aiHistoryForSelection,
      getAIHistoryForFile,
      agentJobs: agentJobs.jobs,
      prMetadata,
      prContext,
      prArtifacts,
      isPRContextLoading,
      prContextError,
      fetchPRContext,
      platformUser,
      openDiffFile,
      onAllFilesVisibleFileChange: handleAllFilesVisibleFileChange,
      onAllFilesFileScrolledPast: handleFileScrolledPast,
      isAllFilesActive,
      allFilesOrder,
      allFilesAllCollapsed,
      onToggleAllFilesCollapsed,
      registerAllFilesCollapseToggle,
      onAllFilesCollapsedChange: setAllFilesAllCollapsed,
      commitInfo,
      isSemanticDiffActive,
      semanticDiffAvailable: semanticDiffUsable,
      onSemanticDiffUnavailable: handleSemanticDiffUnavailable,
      onSemanticDiffLoadError: handleSemanticDiffLoadError,
      onSemanticDiffLoadSuccess: handleSemanticDiffLoadSuccess,
      callFlowAvailable,
      callFlowAdvert,
      callFlowAnalysis,
      retryCallFlowAnalysis,
      isCallFlowNodeInPatch,
      isCallFlowActive,
      openCallFlowPanel,
      callFlowInstall,
      openTourPanel: handleOpenTour,
      openGuide: handleOpenGuide,
      onCodeNavRequest: referencesAvailable ? handleCodeNavRequest : undefined,
      onTokenHoverEnter: tokenHoverEnabled ? handleTokenHoverEnter : undefined,
      onTokenHoverLeave: tokenHoverEnabled
        ? tokenHover.onTokenHoverLeave
        : undefined,
      codeNavTarget: codeNav.target,
      onSelectCodeNavTarget: codeNav.select,
      codeNavResult: codeNav.result,
      codeNavIsLoading: codeNav.isLoading,
      codeNavActiveSymbol: codeNav.activeSymbol,
    }),
    [
      files,
      diffData?.rawPatch,
      activeFileIndex,
      guideOpen,
      effectiveDiffStyle,
      handleDiffStyleChange,
      isCompactTouchLayout,
      diffOverflow,
      diffIndicators,
      diffLineDiffType,
      diffShowLineNumbers,
      diffShowBackground,
      diffExpandUnchanged,
      diffFontFamily,
      diffFontSize,
      activeDiffBase,
      committedBase,
      feedbackDiffContext,
      prReviewScopeLabel,
      prDiffScope,
      agentCwd,
      canUseLiveWorkspaceActions,
      referencesAvailable,
      sourceKind,
      isStaticPatch,
      imagePreviewSupported,
      snapshotId,
      markdownPreview,
      handleAddMarkdownPreviewComment,
      handleAskAIForMarkdownPreview,
      diffAnnotations,
      externalAnnotations,
      visibleDescriptionAnnotations,
      selectedDescriptionAnnotationId,
      handleAddDescriptionAnnotation,
      handleSelectDescriptionAnnotation,
      handleDeleteDescriptionAnnotation,
      handleAskAIForDescription,
      visibleCommentAnnotations,
      selectedCommentAnnotationId,
      handleAddCommentAnnotation,
      handleSelectCommentAnnotation,
      handleDeleteCommentAnnotation,
      handleAskAIForComment,
      commentScrollTarget,
      selectedAnnotationId,
      scrollTargetAnnotation,
      pendingSelection,
      handleLineSelection,
      handleRequestLineAnnotation,
      handleAddCallFlowAnnotation,
      handleAddAnnotation,
      handleAddFileComment,
      handleAddFileCommentForFile,
      handleEditAnnotation,
      handleSelectAnnotation,
      handleNavigateToAnnotation,
      handleDeleteAnnotation,
      viewedFiles,
      generatedFiles,
      expandedGeneratedFiles,
      handleGeneratedFileCollapsedChange,
      handleToggleViewed,
      reviewShowViewedControls,
      reviewShowStageControls,
      stagedFiles,
      stagingFile,
      stageFile,
      canStageFiles,
      isPathStageable,
      activeWorktreePath,
      guideRevealFile,
      handleGuideRevealFile,
      stageError,
      isSearchPending,
      debouncedSearchQuery,
      activeFileSearchMatches,
      activeSearchMatchId,
      activeSearchMatch,
      searchMatches,
      aiAvailable,
      aiMessages,
      aiIsCreatingSession,
      aiIsStreaming,
      discussions.supported,
      handleAskAI,
      handleAskAIForFile,
      handleViewAIResponse,
      handleClickAIMarker,
      aiHistoryForSelection,
      getAIHistoryForFile,
      agentJobs.jobs,
      prMetadata,
      prContext,
      prArtifacts,
      isPRContextLoading,
      prContextError,
      fetchPRContext,
      platformUser,
      openDiffFile,
      handleAllFilesVisibleFileChange,
      handleFileScrolledPast,
      handleOpenTour,
      handleOpenGuide,
      isAllFilesActive,
      allFilesOrder,
      allFilesAllCollapsed,
      onToggleAllFilesCollapsed,
      registerAllFilesCollapseToggle,
      commitInfo,
      isSemanticDiffActive,
      semanticDiffUsable,
      handleSemanticDiffUnavailable,
      handleSemanticDiffLoadError,
      handleSemanticDiffLoadSuccess,
      handleAddAnnotationForFile,
      callFlowAvailable,
      callFlowAdvert,
      callFlowAnalysis,
      retryCallFlowAnalysis,
      isCallFlowNodeInPatch,
      isCallFlowActive,
      openCallFlowPanel,
      callFlowInstall,
      editSuggestionsEnabled,
      handleAddSuggestionsForFile,
      handleAddEditorCommentForFile,
      handleCodeNavRequest,
      codeNav.target,
      codeNav.select,
      codeNav.result,
      codeNav.isLoading,
      codeNav.activeSymbol,
      tokenHoverEnabled,
      handleTokenHoverEnter,
      tokenHover.onTokenHoverLeave,
    ]
  );

  // Separate context for high-frequency job logs — prevents re-rendering all panels on every SSE event
  const jobLogsValue = useMemo(
    () => ({ jobLogs: agentJobs.jobLogs }),
    [agentJobs.jobLogs]
  );

  // Copy raw diff to clipboard
  const handleCopyDiff = useCallback(async () => {
    if (!diffData) {
      return;
    }
    if (await copyTextToClipboard(diffData.rawPatch)) {
      setCopyRawDiffStatus("success");
      setTimeout(() => {
        setCopyRawDiffStatus("idle");
      }, 2000);
    } else {
      console.error("Failed to copy");
      setCopyRawDiffStatus("error");
      setTimeout(() => {
        setCopyRawDiffStatus("idle");
      }, 2000);
    }
  }, [diffData]);

  const handleToggleReviewViewedControls = useCallback(() => {
    configStore.set("reviewShowViewedControls", !reviewShowViewedControls);
  }, [reviewShowViewedControls]);

  // An explicit toggle here (or in Settings) is proof the reviewer found the
  // switch, so the first-time notice is consumed either way.
  const handleToggleAutoViewed = useCallback(() => {
    toggleAutoViewed(!autoViewedEnabled);
  }, [autoViewedEnabled]);

  const handleToggleReviewStageControls = useCallback(() => {
    configStore.set("reviewShowStageControls", !reviewShowStageControls);
  }, [reviewShowStageControls]);

  const feedbackMarkdown = useMemo(() => {
    // Only include the code-review section when there ARE code annotations —
    // otherwise exportReviewFeedback([]) prepends "No feedback provided." ahead
    // of the description/comment notes, which contradicts them.
    const parts: string[] = [];
    if (allAnnotations.length > 0) {
      parts.push(
        exportReviewFeedback(
          allAnnotations,
          prMetadata,
          feedbackDiffContext,
          prReviewScopeLabel
        )
      );
    }
    if (visibleEditorAnnotations.length > 0) {
      parts.push(exportEditorAnnotations(visibleEditorAnnotations).trim());
    }
    const prose = buildProseFeedback(
      visibleDescriptionAnnotations,
      visibleCommentAnnotations,
      prContext?.body
    );
    if (prose) {
      parts.push(prose);
    }
    // Fall back to the standard "no feedback" message only when there's nothing.
    return parts.length > 0
      ? parts.join("\n\n")
      : exportReviewFeedback(
          [],
          prMetadata,
          feedbackDiffContext,
          prReviewScopeLabel
        );
  }, [
    allAnnotations,
    prMetadata,
    feedbackDiffContext,
    prReviewScopeLabel,
    visibleEditorAnnotations,
    visibleDescriptionAnnotations,
    prContext?.body,
    visibleCommentAnnotations,
  ]);

  const totalAnnotationCount =
    allAnnotations.length +
    visibleEditorAnnotations.length +
    visibleDescriptionAnnotations.length +
    visibleCommentAnnotations.length;

  // Copy the same full feedback the agent gets (code + editor + PR description +
  // PR comment notes), not just code annotations. Defined after feedbackMarkdown
  // / totalAnnotationCount so it can depend on them.
  const handleCopyFeedback = useCallback(async () => {
    if (totalAnnotationCount === 0) {
      setShowNoAnnotationsDialog(true);
      return;
    }
    if (await copyTextToClipboard(feedbackMarkdown)) {
      setCopyFeedback("Feedback copied!");
      setTimeout(() => {
        setCopyFeedback(null);
      }, 2000);
      toast.success("Feedback copied");
    } else {
      console.error("Failed to copy");
      setCopyFeedback("Failed to copy");
      setTimeout(() => {
        setCopyFeedback(null);
      }, 2000);
      toast.error("Failed to copy");
    }
  }, [totalAnnotationCount, feedbackMarkdown]);

  // Send feedback to the agent session. Returns whether the POST landed so
  // the deferred note submit can keep its captured decision armed on failure
  // (L3). The old zero-count guard is gone: no send action is offered at zero
  // (the empty-state primary is Approve), and leaving it would silently
  // swallow a request-changes submission whose note has not yet landed in
  // state (spec §3.2).
  const handleSendFeedback = useCallback(async (): Promise<boolean> => {
    setIsSendingFeedback(true);
    try {
      await flushReviewProgress();
      const agentSwitchSettings = getAgentSwitchSettings("review");
      const effectiveAgent = getEffectiveAgentName(agentSwitchSettings);

      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          withServerSession({
            draftGeneration: getDraftGeneration(),
            approved: false,
            feedback: feedbackMarkdown,
            annotations: allAnnotations,
            ...(effectiveAgent && { agentSwitch: effectiveAgent }),
          })
        ),
      });
      if (await noteServerSessionMismatch(res)) {
        setIsSendingFeedback(false);
        return false;
      }
      if (res.ok) {
        setSubmitted("feedback");
        return true;
      }
      throw new Error("Failed to send");
    } catch (error) {
      console.error("Failed to send feedback:", error);
      setCopyFeedback("Failed to send");
      setTimeout(() => {
        setCopyFeedback(null);
      }, 2000);
      setIsSendingFeedback(false);
      return false;
    }
  }, [
    feedbackMarkdown,
    allAnnotations,
    getDraftGeneration,
    flushReviewProgress,
  ]);

  // Exit review session without sending any feedback
  const handleExit = useCallback(async () => {
    setIsExiting(true);
    try {
      await flushReviewProgress();
      const res = await fetch(
        withServerSessionQuery(
          `/api/exit?draftGeneration=${getDraftGeneration()}`
        ),
        { method: "POST" }
      );
      if (await noteServerSessionMismatch(res)) {
        setIsExiting(false);
        return;
      }
      if (res.ok) {
        setSubmitted("exited");
      } else {
        throw new Error("Failed to exit");
      }
    } catch (error) {
      console.error("Failed to exit review:", error);
      setIsExiting(false);
    }
  }, [getDraftGeneration, flushReviewProgress]);

  // Approve — bare (LGTM), with a composer note, or with the live annotations
  // riding along (PR5 delivery, spec §6.4). The old LGTM placeholder is gone:
  // consumers now print approve-time feedback, so a bare approval must send
  // `feedback: ''` (which also makes the archive's `lgtm` decision reachable
  // and stops bare approvals writing a sidecar). Payload shape is the pure
  // buildReviewApprovalBody, so the delivery contract is testable without
  // mounting the App.
  const handleApprove = useCallback(
    async (options?: { note?: string; withAnnotations?: boolean }) => {
      setIsApproving(true);
      try {
        await flushReviewProgress();
        const res = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            withServerSession(
              buildReviewApprovalBody({
                draftGeneration: getDraftGeneration(),
                ...(options?.note !== undefined ? { note: options.note } : {}),
                withAnnotations: options?.withAnnotations === true,
                feedbackMarkdown,
                annotations: allAnnotations,
              })
            )
          ),
        });
        if (await noteServerSessionMismatch(res)) {
          setIsApproving(false);
          return;
        }
        if (res.ok) {
          setSubmitted("approved");
        } else {
          throw new Error("Failed to send");
        }
      } catch (error) {
        console.error("Failed to approve:", error);
        setCopyFeedback("Failed to send");
        setTimeout(() => {
          setCopyFeedback(null);
        }, 2000);
        setIsApproving(false);
      }
    },
    [getDraftGeneration, feedbackMarkdown, allAnnotations, flushReviewProgress]
  );

  // --- The unified review decision control, agent mode (spec §3.2/§4) ------
  // One primary, one callback: the header's left segment, the global
  // Mod+Enter handler, and the compact primary row all call this. Platform
  // (PR) mode keeps its own row until PR6.
  const busyWithDecision = isSendingFeedback || isApproving || isExiting;

  const noteDispatchInFlightRef = useRef(false);
  const dispatchPendingNote = useCallback(() => {
    if (noteDispatchInFlightRef.current) {
      return;
    }
    noteDispatchInFlightRef.current = true;
    void (async () => {
      try {
        const ok = await handleSendFeedback();
        if (ok) {
          setPendingNoteSubmit(null);
        } // L3: cleared only on success
      } finally {
        noteDispatchInFlightRef.current = false;
      }
    })();
  }, [handleSendFeedback]);

  const submitPrimaryDecision = useCallback(() => {
    if (submitted || busyWithDecision || isPlatformActioning) {
      return;
    }
    if (pendingNoteSubmit) {
      // A failed note submit stays armed; the next primary invocation retries
      // that send (the note is already in `allAnnotations`, so the body is
      // the captured decision, not a re-derivation).
      dispatchPendingNote();
      return;
    }
    if (totalAnnotationCount === 0) {
      void handleApprove();
    } else {
      void handleSendFeedback();
    }
  }, [
    busyWithDecision,
    dispatchPendingNote,
    handleApprove,
    handleSendFeedback,
    isPlatformActioning,
    pendingNoteSubmit,
    submitted,
    totalAnnotationCount,
  ]);

  // Note → scope:'general' CodeAnnotation at submit time: it rides the
  // existing export (## General) and the /api/feedback annotations array with
  // no server change on either runtime (#1449 transport). Shape (sentinels,
  // no PR context) lives in createGeneralReviewComment; deliberately NOT
  // recorded in review history — it lives for one submit.
  const commitReviewNote = useCallback(
    (text: string): string | null => {
      const note = createGeneralReviewComment(text, identity);
      if (!note) {
        return null;
      }
      annotationsRef.current = [...annotationsRef.current, note];
      setAnnotations(annotationsRef.current);
      return note.id;
    },
    [identity]
  );

  // Sidebar "+ General comment" — the durable human producer for a
  // scope:'general' review-level comment (spec §3.3). Unlike the submit note
  // above, it goes through history (undoable, draft-persisted, deletable via
  // the sidebar's existing delete); like it, it is deliberately NOT
  // withPRContext-stamped, so it survives an in-place PR switch (see the
  // factory's doc in review-decision.ts).
  const handleAddGeneralComment = useCallback(
    (text: string) => {
      // Mirrors the 'note' route's guard: a commit during an in-flight decision
      // POST would append an annotation the captured body never carries — the
      // server then deletes the draft and the comment vanishes from wire and
      // archive alike.
      if (submitted || busyWithDecision) {
        return;
      }
      const note = createGeneralReviewComment(text, identity);
      if (!note) {
        return;
      }
      addCodeAnnotationsWithHistory([note]);
    },
    [identity, addCodeAnnotationsWithHistory, busyWithDecision, submitted]
  );

  // The commit above is a state write, so feedbackMarkdown/handleSendFeedback
  // (which close over `allAnnotations`) only see the note on the NEXT render.
  // Submit from an effect once the note is actually in state. One automatic
  // dispatch per arming; after a failure the armed decision waits for the
  // next primary invocation (L3).
  useEffect(() => {
    const pending = pendingNoteSubmit;
    if (!pending) {
      return;
    }
    if (!allAnnotations.some((a) => a.id === pending.noteId)) {
      // The note left state (sidebar delete, draft restore): the captured
      // decision lost its note — disarm rather than posting without it.
      setPendingNoteSubmit(null);
      return;
    }
    if (pending.dispatched) {
      return;
    }
    setPendingNoteSubmit({ ...pending, dispatched: true });
    dispatchPendingNote();
  }, [allAnnotations, dispatchPendingNote, pendingNoteSubmit]);

  const runReviewDecisionAction = useCallback(
    (id: DecisionActionId, note?: string) => {
      const action = resolveReviewDecisionAction(id);
      switch (action.kind) {
        case "primary": {
          submitPrimaryDecision();
          return;
        }
        case "note": {
          if (submitted || busyWithDecision) {
            return;
          }
          const noteId = commitReviewNote(note ?? "");
          if (!noteId) {
            return;
          } // the control never submits an empty note
          setPendingNoteSubmit({ noteId, dispatched: false });
          return;
        }
        case "discard": {
          // The DecisionControl / compact ConfirmDialog has already confirmed;
          // the bare approve posts `feedback: '', annotations: []`. Same
          // in-flight guard as the sibling routes: a confirm left open across
          // an in-flight decision POST must not produce a second decision.
          if (submitted || busyWithDecision) {
            return;
          }
          void handleApprove();
          return;
        }
        case "approve-with-notes": {
          // PR5 delivery (spec §6.4): reachable only when the server advertised
          // approvalNotesSupported — the session's consumer prints/sends the
          // approve-time feedback these carry. "Approve with notes" ships the
          // live annotations + their export; "Approve with a note…" ships the
          // composer note alone.
          if (submitted || busyWithDecision) {
            return;
          }
          void handleApprove({
            ...(note !== undefined ? { note } : {}),
            withAnnotations: action.withAnnotations,
          });
          return;
        }
      }
    },
    [
      busyWithDecision,
      commitReviewNote,
      handleApprove,
      submitPrimaryDecision,
      submitted,
    ]
  );

  const reviewDecisionSpec = useMemo(
    () =>
      buildDecisionSpec({
        app: "review",
        gate: true, // review's primary positive decision IS approval
        count: totalAnnotationCount,
        hasFeedback: totalAnnotationCount > 0,
        // The server advert (spec §6.4) — false until a capable server says so,
        // so approve-carrying items never render where notes would be discarded.
        approvalNotesSupported,
      }),
    [totalAnnotationCount, approvalNotesSupported]
  );

  const reviewDecisionHandlers = useMemo<
    Record<DecisionActionId, DecisionHandler>
  >(
    () => ({
      primary: () => {
        runReviewDecisionAction("primary");
      },
      "note-with-approval": (note) => {
        runReviewDecisionAction("note-with-approval", note);
      },
      "request-changes": (note) => {
        runReviewDecisionAction("request-changes", note);
      },
      "note-with-feedback": (note) => {
        runReviewDecisionAction("note-with-feedback", note);
      },
      "approve-with-notes": () => {
        runReviewDecisionAction("approve-with-notes");
      },
      "discard-and-finish": () => {
        runReviewDecisionAction("discard-and-finish");
      },
    }),
    [runReviewDecisionAction]
  );

  // L2: the compact dialogs render from the LIVE spec; if the item behind an
  // open dialog left the spec (annotation deleted, state flipped), the dialog
  // closes instead of acting on a stale capture.
  const compactComposerItem =
    compactDecisionComposer === null
      ? null
      : (reviewDecisionSpec.items.find(
          (item) => item.id === compactDecisionComposer && item.composer
        ) ?? null);
  const compactConfirmItem =
    compactDecisionConfirm === null
      ? null
      : (reviewDecisionSpec.items.find(
          (item) => item.id === compactDecisionConfirm && item.confirm
        ) ?? null);
  useEffect(() => {
    if (compactDecisionComposer !== null && !compactComposerItem) {
      setCompactDecisionComposer(null);
    }
    if (compactDecisionConfirm !== null && !compactConfirmItem) {
      setCompactDecisionConfirm(null);
    }
  }, [
    compactComposerItem,
    compactConfirmItem,
    compactDecisionComposer,
    compactDecisionConfirm,
  ]);

  // Submit reviews to one or more PRs via /api/pr-action
  const handlePlatformAction = useCallback(
    async (
      action: PRReviewAction,
      plan: ReviewSubmission,
      generalComment?: string,
      // "View on <platform> after submitting" placeholder, opened synchronously
      // in the submit gesture (#1583); null when unchecked or refused.
      pendingTab: PendingTabWindow | null = null
    ) => {
      setIsPlatformActioning(true);
      setPlatformActionError(null);

      try {
        if (!prMetadata) {
          throw new Error("PR metadata unavailable");
        }
        if (plan.targets.some((target) => target.status === "blocked")) {
          throw new Error(
            `Automatic retry is blocked until the ${mrLabel} is inspected.`
          );
        }

        const bodyForTarget = (target: SubmissionTarget) =>
          buildPlatformReviewBody(
            action,
            prMetadata.platform,
            generalComment,
            target
          );

        // For approve, only post to the currently viewed PR.
        // For comment with no targets but a general comment, create a minimal target.
        let { targets } = plan;
        if (
          action === "approve" ||
          (targets.length === 0 && generalComment?.trim())
        ) {
          const currentTarget = plan.targets.find(
            (t) => t.prUrl === prMetadata?.url
          );
          targets = currentTarget
            ? [currentTarget]
            : [
                {
                  prUrl: prMetadata?.url ?? "",
                  prNumber: prMetadata ? getPRNumber(prMetadata) : 0,
                  prTitle: prMetadata?.title ?? "",
                  prRepo: prMetadata ? getDisplayRepo(prMetadata) : "",
                  fileComments: [],
                  fileLevelComments: [],
                  fileScopedBody: "",
                  fileCount: 0,
                  annotationCount: 0,
                  status: "pending" as const,
                },
              ];
        }

        const attempt = await submitPlatformReviewTargets({
          targets,
          action,
          generalComment: generalComment ?? "",
          bodyForTarget,
        });
        const updatedTargets = attempt.targets;
        const allOk = attempt.allComplete;
        const { recovery } = attempt;
        const { openUrls } = attempt;
        setPlatformReviewRecovery(
          recovery ? { rootPrUrl: prMetadata.url, recovery } : null
        );
        const recoveryStorage = getReviewRecoveryStorage();
        const persistsRefresh = recoveryStorage
          ? saveReviewSubmissionRecovery(
              recoveryStorage,
              prMetadata.url,
              recovery
            )
          : false;
        setPlatformRecoveryPersistsRefresh(
          recovery !== null && persistsRefresh
        );

        if (!allOk) {
          closePendingTab(pendingTab);
          setPlatformCommentDialog((prev) =>
            prev
              ? {
                  ...prev,
                  plan: { ...plan, targets: updatedTargets },
                }
              : null
          );
          return;
        }

        setPlatformCommentDialog(null);
        setPlatformPostedUrls(openUrls);
        setSubmitted(action === "approve" ? "approved" : "feedback");

        if (platformOpenPR) {
          settlePendingTab(pendingTab, openUrls, window);
        } else {
          closePendingTab(pendingTab);
        }

        const agentSwitchSettings = getAgentSwitchSettings("review");
        const effectiveAgent = getEffectiveAgentName(agentSwitchSettings);
        const prLinks = openUrls.join(", ");
        const statusMessage =
          action === "approve"
            ? `${mrLabel === "MR" ? "Merge request" : "Pull request"} approved on ${platformLabel}${prLinks ? `: ${prLinks}` : ""}`
            : action === "request_changes" &&
                getPRPlatformCapabilities(prMetadata).requestChanges
              ? `Changes requested on ${platformLabel}${prLinks ? `: ${prLinks}` : ""}`
              : `${mrLabel === "MR" ? "Merge request" : "Pull request"} reviewed on ${platformLabel}${prLinks ? `: ${prLinks}` : ""}`;
        await flushReviewProgress();
        fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          keepalive: true,
          body: JSON.stringify(
            withServerSession({
              // Tombstones the draft (and its PR target key) at this generation,
              // like the agent-path decisions, so no late autosave revives it.
              draftGeneration: getDraftGeneration(),
              approved: false,
              feedback: statusMessage,
              annotations: [],
              // Marks this as the platform status post: the Claude Code mod logs
              // it instead of starting a turn, and OpenCode, Pi and the CLI output
              // deliver the status line verbatim, without the request-changes
              // suffix. Never inferred from the empty annotations: agent-path
              // feedback can be all PR description / PR comment / editor
              // comments, which ride only in `feedback`.
              platform: true,
              ...(effectiveAgent && { agentSwitch: effectiveAgent }),
            })
          ),
        }).catch(() => {});
      } catch (error) {
        closePendingTab(pendingTab);
        setPlatformActionError(
          error instanceof Error ? error.message : "Failed to submit review"
        );
      } finally {
        setIsPlatformActioning(false);
      }
    },
    [
      platformOpenPR,
      platformLabel,
      mrLabel,
      prMetadata,
      getDraftGeneration,
      flushReviewProgress,
    ]
  );

  // Entry point for the submit gestures (dialog button, Mod+Enter). Must stay
  // synchronous up to openPendingTab: browsers only allow the tab while the
  // click's transient activation is live (#1583).
  const submitPlatformDialog = useCallback(
    (
      action: PRReviewAction,
      plan: ReviewSubmission,
      generalComment: string
    ) => {
      const pendingTab = platformOpenPR
        ? openPendingTab(window, platformLabel)
        : null;
      void handlePlatformAction(action, plan, generalComment, pendingTab);
    },
    [platformOpenPR, platformLabel, handlePlatformAction]
  );

  const openPlatformDialog = useCallback(
    (action: PRReviewAction, chooseEvent = false) => {
      const diffPaths = new Set(files.map((f) => f.path));
      const prMeta = prMetadata
        ? {
            number: getPRNumber(prMetadata),
            title: prMetadata.title,
            repo: getDisplayRepo(prMetadata),
          }
        : undefined;
      const plan = buildReviewSubmission(
        allAnnotations,
        visibleEditorAnnotations,
        prMetadata?.url,
        diffPaths,
        prMeta,
        knownPrSnapshotsRef.current,
        prMetadata?.platform
      );
      // PR description/comment notes aren't line-anchored, so they can't post as
      // inline review comments — seed them into the review body instead (quoted),
      // where the user can edit before submitting. Also means a review with only
      // prose notes still has something to post.
      const seededGeneralComment = buildProseFeedback(
        visibleDescriptionAnnotations,
        visibleCommentAnnotations,
        prContext?.body
      );
      const rootPrUrl = prMetadata?.url;
      const inMemoryRecovery =
        rootPrUrl && platformReviewRecovery?.rootPrUrl === rootPrUrl
          ? platformReviewRecovery.recovery
          : null;
      const recoveryStorage = getReviewRecoveryStorage();
      const storedRecovery =
        rootPrUrl && recoveryStorage
          ? loadReviewSubmissionRecovery(recoveryStorage, rootPrUrl)
          : null;
      const recovery = inMemoryRecovery ?? storedRecovery;
      if (recovery) {
        setPlatformReviewRecovery({ rootPrUrl: rootPrUrl ?? "", recovery });
        if (storedRecovery) {
          setPlatformRecoveryPersistsRefresh(true);
        }
        setPlatformGeneralComment(recovery.generalComment);
        setPlatformCommentDialog({
          action: recovery.action,
          plan: restoreReviewSubmission(plan, recovery),
          // A retained Request changes submission shows its (locked) event
          // choice, so the reviewer sees which event the retry carries; the
          // comment and approve recoveries render exactly as before.
          chooseEvent: recovery.action === "request_changes",
        });
        return;
      }
      setPlatformGeneralComment(seededGeneralComment);
      setPlatformCommentDialog({ action, plan, chooseEvent });
    },
    [
      allAnnotations,
      visibleEditorAnnotations,
      files,
      prMetadata,
      visibleDescriptionAnnotations,
      visibleCommentAnnotations,
      prContext?.body,
      platformReviewRecovery,
      setPlatformGeneralComment,
    ]
  );

  // --- PR6 (§3.4): platform mode adopts the control's SHAPE ----------------
  // The same DecisionSpec, with NO composer or confirm items: every id opens
  // the existing ReviewSubmissionDialog (per-target state, retry, "leave PR
  // open" toggle — untouched), whose general-comment textarea stays the only
  // note field on this side. `approvalNotesSupported` is irrelevant here —
  // the platform posts to the forge API natively — so approve items gate
  // only on self-authorship, muted rather than removed. On GitHub, Request
  // changes… mutes on your own PR too (#1611) and a live "Comment…" row takes
  // its place, so no state is a dead end.
  const busyWithPlatformDecision = busyWithDecision || isPlatformActioning;

  const platformDecisionSpec = useMemo(
    () =>
      buildDecisionSpec({
        app: "review",
        gate: true,
        count: totalAnnotationCount,
        hasFeedback: totalAnnotationCount > 0,
        approvalNotesSupported: false, // ignored by the platform arm
        platform: {
          label: platformLabel,
          mrLabel,
          selfAuthored: isOwnPR,
          requestChangesSupported,
        },
      }),
    [
      totalAnnotationCount,
      platformLabel,
      mrLabel,
      isOwnPR,
      requestChangesSupported,
    ]
  );

  const runPlatformDecisionAction = useCallback(
    (id: DecisionActionId) => {
      if (submitted || busyWithPlatformDecision) {
        return;
      }
      // Muted primary (self-authored, empty state): click, Mod+Enter, and the
      // compact row are all no-ops — the spec records the mute; the menu's
      // Request changes… remains the live path.
      if (id === "primary" && platformDecisionSpec.primary.muted) {
        return;
      }
      // Structural defense for the muted approve items: the DOM disables them,
      // but a handler invocation must be inert on its own too (compact rows and
      // any future caller included) — resolve the mute from the live spec, not
      // from whichever surface fired.
      if (
        platformDecisionSpec.items.some((item) => item.id === id && item.muted)
      ) {
        return;
      }
      const mode = resolvePlatformDecisionAction(
        id,
        totalAnnotationCount > 0,
        requestChangesSupported
      );
      if (mode) {
        openPlatformDialog(mode.action, mode.chooseEvent);
      }
    },
    [
      busyWithPlatformDecision,
      openPlatformDialog,
      platformDecisionSpec,
      submitted,
      totalAnnotationCount,
      requestChangesSupported,
    ]
  );

  const platformDecisionHandlers = useMemo<
    Record<DecisionActionId, DecisionHandler>
  >(
    () => ({
      primary: () => {
        runPlatformDecisionAction("primary");
      },
      "note-with-approval": () => {
        runPlatformDecisionAction("note-with-approval");
      },
      "request-changes": () => {
        runPlatformDecisionAction("request-changes");
      },
      "note-with-feedback": () => {
        runPlatformDecisionAction("note-with-feedback");
      },
      "approve-with-notes": () => {
        runPlatformDecisionAction("approve-with-notes");
      },
      "discard-and-finish": () => {}, // the platform arm never emits it
    }),
    [runPlatformDecisionAction]
  );

  // Double-tap Option/Alt to toggle review destination (PR mode only)
  useEffect(() => {
    if (!prMetadata) {
      return;
    }
    let lastAltUp = 0;
    const DOUBLE_TAP_WINDOW = 300;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || e.repeat) {
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        return;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key !== "Alt") {
        return;
      }
      const now = Date.now();
      if (now - lastAltUp < DOUBLE_TAP_WINDOW) {
        setReviewDestination((prev) => {
          const next = prev === "platform" ? "agent" : "platform";
          storage.setItem("plannotator-review-dest", next);
          setPlatformActionError(null);
          return next;
        });
        // The spotlight coachmark advertises this exact gesture ("double-tap
        // Alt to switch") — performing it must dismiss the coachmark. Its own
        // keydown handler deliberately ignores modifier keys, so this keyup
        // path is the only place that can see the gesture complete.
        if (showDestSpotlight) {
          dismissDestSpotlight();
        }
        lastAltUp = 0;
      } else {
        lastAltUp = now;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [prMetadata, showDestSpotlight, dismissDestSpotlight]);

  const canHandleReviewHistoryShortcut = useCallback(
    (event: KeyboardEvent): boolean => {
      if (event.defaultPrevented || isNativeHistoryOwner(event)) {
        return false;
      }
      if (
        submitted ||
        isSendingFeedback ||
        isApproving ||
        isExiting ||
        isPlatformActioning ||
        isLoadingDiff
      ) {
        return false;
      }
      if (
        guideOpen ||
        openSettingsMenu ||
        showDestinationMenu ||
        platformCommentDialog ||
        showExportModal ||
        showWorktreeDialog ||
        showNoAnnotationsDialog ||
        showExitWarning
      ) {
        return false;
      }
      if (
        showLookAndFeel ||
        showGuideIntro ||
        editModeIntroVisible ||
        tokenHoverIntroVisible ||
        terminalToolsIntroVisible ||
        askSessionIntroVisible ||
        agentToolIntroVisible ||
        tourDialogJobId
      ) {
        return false;
      }
      return !hasActiveHistoryOverlay(document);
    },
    [
      guideOpen,
      isApproving,
      isExiting,
      isLoadingDiff,
      isPlatformActioning,
      isSendingFeedback,
      editModeIntroVisible,
      tokenHoverIntroVisible,
      terminalToolsIntroVisible,
      askSessionIntroVisible,
      agentToolIntroVisible,
      openSettingsMenu,
      platformCommentDialog,
      showDestinationMenu,
      showExitWarning,
      showExportModal,
      showNoAnnotationsDialog,
      showWorktreeDialog,
      showGuideIntro,
      showLookAndFeel,
      submitted,
      tourDialogJobId,
    ]
  );

  useHistoryShortcuts({
    handlers: {
      undo: {
        when: (event) =>
          canHandleReviewHistoryShortcut(event) && reviewHistory.canUndo,
        handle: () => {
          reviewHistory.undo();
        },
      },
      redo: {
        when: (event) =>
          canHandleReviewHistoryShortcut(event) && reviewHistory.canRedo,
        handle: () => {
          reviewHistory.redo();
        },
      },
    },
  });

  // Cmd/Ctrl+Enter keyboard shortcut to approve or send feedback
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) {
        return;
      }

      // Let an open confirmation dialog own Mod+Enter (PR2's idiom, the
      // shared ConfirmDialog stamps this sentinel): its own window-level
      // handler fires onConfirm from the SAME event, and stopPropagation
      // cannot stop same-target listeners — without this guard one keystroke
      // over the discard confirm would post TWO contradictory decisions
      // (this effect's Send Feedback plus the confirm's LGTM approve).
      if (document.querySelector('[data-plannotator-confirm-dialog="true"]')) {
        return;
      }

      // If the platform post dialog is open, Cmd+Enter submits it
      if (platformCommentDialog) {
        if (submitted || isPlatformActioning) {
          return;
        }
        const isApproveAction = platformCommentDialog.action === "approve";
        const hasTargets = platformCommentDialog.plan.targets.length > 0;
        const retryBlocked = platformCommentDialog.plan.targets.some(
          (target) => target.status === "blocked"
        );
        const canSubmit =
          isApproveAction || hasTargets || platformGeneralComment.trim();
        if (!canSubmit || retryBlocked) {
          return;
        }
        e.preventDefault();
        submitPlatformDialog(
          platformCommentDialog.action,
          platformCommentDialog.plan,
          platformGeneralComment
        );
        return;
      }

      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        return;
      }
      if (showExportModal || showNoAnnotationsDialog || showExitWarning) {
        return;
      }
      if (
        submitted ||
        isSendingFeedback ||
        isApproving ||
        isExiting ||
        isPlatformActioning
      ) {
        return;
      }
      if (!origin) {
        return;
      } // Demo mode

      e.preventDefault();

      if (platformMode) {
        // Platform mode (PR6): Mod+Enter is the header's visible primary,
        // always — including the muted self-approval no-op. Same
        // runPlatformDecisionAction the header and compact rows call.
        runPlatformDecisionAction("primary");
      } else {
        // Agent mode: Mod+Enter is the header's visible primary, always —
        // the same submitPrimaryDecision the button and compact row call.
        submitPrimaryDecision();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    showExportModal,
    showNoAnnotationsDialog,
    showExitWarning,
    platformCommentDialog,
    platformGeneralComment,
    submitted,
    isSendingFeedback,
    isApproving,
    isExiting,
    isPlatformActioning,
    origin,
    platformMode,
    runPlatformDecisionAction,
    submitPrimaryDecision,
    submitPlatformDialog,
  ]);

  // Cmd/Ctrl+Shift+Y keyboard shortcut to copy feedback, mirroring the
  // Copy Feedback button in the header.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        !e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== "y" ||
        isTypingTarget(e.target)
      ) {
        return;
      }

      if (
        platformCommentDialog ||
        showExportModal ||
        showNoAnnotationsDialog ||
        showExitWarning
      ) {
        return;
      }

      e.preventDefault();
      handleCopyFeedback();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    platformCommentDialog,
    showExportModal,
    showNoAnnotationsDialog,
    showExitWarning,
    handleCopyFeedback,
  ]);

  const completeNavigatorSelection = (action: () => unknown): void => {
    action();
    if (isCompactTouchLayout) {
      setIsCompactNavigatorOpen(false);
    }
  };

  const compactNavigatorContext =
    isCompactTouchLayout && prMetadata ? (
      <StackedPRLabel
        metadata={prMetadata}
        mrNumberLabel={mrNumberLabel}
        stackInfo={prStackInfo}
        stackTree={prStackTree}
        scope={prDiffScope}
        scopeOptions={prDiffScopeOptions}
        isSwitchingScope={isSwitchingPRScope}
        onSelectScope={(scope) => {
          completeNavigatorSelection(() => handlePRDiffScopeSelect(scope));
        }}
        onNavigatePR={(url) => {
          completeNavigatorSelection(() => handlePRSwitch(url));
        }}
      />
    ) : undefined;

  const fileTreeResizeHandle = (
    <ResizeHandle
      {...fileTreeResize.handleProps}
      className="z-10"
      side="left"
      hideHoverTrack
      tooltip={RESIZE_HANDLE_TOOLTIP}
      onCollapse={() => {
        setIsFileTreeOpen(false);
      }}
    />
  );

  const compactReviewDestination: CompactReviewDestination | undefined =
    isCompactTouchLayout && origin && prMetadata
      ? {
          value: reviewDestination,
          platform: prMetadata.platform,
          platformLabel,
          onChange: (destination) => {
            if (showDestSpotlight) {
              dismissDestSpotlight();
            }
            setReviewDestination(destination);
            storage.setItem("plannotator-review-dest", destination);
            setPlatformActionError(null);
          },
        }
      : undefined;

  const compactActionBusy =
    isSendingFeedback || isApproving || isExiting || isPlatformActioning;
  const showsLocalVsRemoteEmptyState = activeDiffBase === "local-vs-remote";
  // Static patch header identity: the patch path the caller passed (or
  // "stdin patch"), which the server echoes as gitRef. Never a branch or repo.
  const staticPatchSource = (diffData?.gitRef ?? "").trim();
  const staticPatchLabel = staticPatchSource
    ? staticPatchSource.split(/[\\/]/).pop() || staticPatchSource
    : "Patch";
  // Distinguishes "valid patch, nothing in it" from "these bytes are not a
  // unified diff" for the empty state. The server already refuses a
  // whitespace-only patch at startup, so anything reaching here has content.
  const patchHasDiffHeaders = /^(diff --git |--- |\+\+\+ |@@ |Index: )/m.test(
    diffData?.rawPatch ?? ""
  );
  const compactReviewActions: CompactReviewAction[] = isCompactTouchLayout
    ? origin
      ? platformMode
        ? [
            // Platform mode (PR6): spec-driven rows, same generation as agent
            // mode below — never a composer or confirm (every row opens the
            // submission dialog); muted approve rows disable with the
            // self-approval reason as their subtitle.
            {
              id: "exit",
              label: "Exit review",
              onSelect: () =>
                totalAnnotationCount > 0
                  ? setShowExitWarning(true)
                  : handleExit(),
              disabled: compactActionBusy,
            },
            {
              id: compactPrimaryIdForReviewDecision(
                platformDecisionSpec.primary
              ),
              label:
                platformDecisionSpec.primary.mobileLabel ??
                platformDecisionSpec.primary.label,
              subtitle: platformDecisionSpec.primary.muted
                ? platformDecisionSpec.primary.title
                : totalAnnotationCount > 0
                  ? `${totalAnnotationCount} annotation${totalAnnotationCount === 1 ? "" : "s"}`
                  : undefined,
              onSelect: () => {
                runPlatformDecisionAction("primary");
              },
              disabled:
                compactActionBusy || !!platformDecisionSpec.primary.muted,
            },
            ...platformDecisionSpec.items.map((item) => ({
              id: compactRowIdForPlatformDecisionItem(item.id),
              label: item.label,
              subtitle: item.subtitle,
              onSelect: () => {
                runPlatformDecisionAction(item.id);
              },
              disabled: compactActionBusy || !!item.muted,
            })),
          ]
        : [
            // Agent mode: spec-driven decision rows — a visible positive
            // decision exists in EVERY compact state (touch has no Mod+Enter;
            // spec §3.2 / E16-review).
            {
              id: "exit",
              label: "Exit review",
              onSelect: () =>
                totalAnnotationCount > 0
                  ? setShowExitWarning(true)
                  : handleExit(),
              disabled: compactActionBusy,
            },
            {
              id: compactPrimaryIdForReviewDecision(reviewDecisionSpec.primary),
              label:
                reviewDecisionSpec.primary.mobileLabel ??
                reviewDecisionSpec.primary.label,
              subtitle:
                totalAnnotationCount > 0
                  ? `${totalAnnotationCount} annotation${totalAnnotationCount === 1 ? "" : "s"}`
                  : undefined,
              onSelect: submitPrimaryDecision,
              disabled: compactActionBusy,
            },
            ...reviewDecisionSpec.items.map((item) => ({
              id: compactRowIdForReviewDecisionItem(item.id),
              label: item.label,
              subtitle: item.subtitle,
              onSelect: () => {
                if (item.composer) {
                  setCompactDecisionComposer(item.id);
                  return;
                }
                if (item.confirm) {
                  setCompactDecisionConfirm(item.id);
                  return;
                }
                runReviewDecisionAction(item.id);
              },
              disabled: compactActionBusy,
            })),
          ]
      : [
          {
            id: "copy",
            label:
              copyFeedback === "Feedback copied!"
                ? "Feedback copied"
                : "Copy feedback",
            onSelect: handleCopyFeedback,
          },
        ]
    : [];

  if (
    isLoading ||
    (lifecycle.review &&
      (!lifecycle.ready || !initialDraftChecked) &&
      !lifecycle.recovery)
  ) {
    return (
      <ThemeProvider defaultTheme="dark" manageFavicon>
        <div className="pn-app-viewport bg-background flex items-center justify-center">
          <div className="text-muted-foreground text-sm">
            {lifecycle.error ?? "Loading diff..."}
            {lifecycle.error && (
              <button
                type="button"
                className="ml-3 underline"
                onClick={() => {
                  location.reload();
                }}
              >
                Reload
              </button>
            )}
          </div>
        </div>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider defaultTheme="dark" manageFavicon>
      <TooltipProvider delayDuration={200} skipDelayDuration={100}>
        <ReviewDiscussionsProvider
          value={{
            ...discussions,
            conversionReady: initialDraftChecked && !draftBanner,
            conversionUnavailableReason: draftBanner
              ? "Restore or dismiss your saved draft before requesting changes."
              : "Wait for saved comments to load. If they could not be loaded, reload before requesting changes.",
          }}
        >
          <ReviewStateProvider value={reviewStateValue}>
            <JobLogsProvider value={jobLogsValue}>
              {isSwitchingPRScope && <PRSwitchOverlay />}
              <div
                className="pn-app-viewport bg-background flex flex-col overflow-hidden"
                data-pn-compact-touch-layout={
                  isCompactTouchLayout ? "true" : undefined
                }
                data-pn-compact-review-shell={isCompactTouchLayout || undefined}
                data-pn-browser-canvas="background"
              >
                {lifecycle.review?.frozen && (
                  <div
                    role="status"
                    className="border-border bg-card flex items-center justify-between gap-3 border-b px-4 py-2 text-sm"
                  >
                    <span>
                      Resumed saved snapshot. Your comments and discussions are
                      preserved.
                    </span>
                    <button
                      type="button"
                      className="whitespace-nowrap underline"
                      disabled={lifecycle.refreshing || isStaticPatch}
                      onClick={() =>
                        void lifecycle.refresh(() =>
                          fetchDiffSwitch(diffType, selectedBase ?? undefined, {
                            preserveFile: true,
                            contentRefresh: true,
                          })
                        )
                      }
                    >
                      {lifecycle.refreshing
                        ? "Refreshing…"
                        : "Refresh snapshot"}
                    </button>
                  </div>
                )}
                {lifecycle.error && (
                  <div
                    role="alert"
                    className="border-border text-destructive border-b px-4 py-2 text-sm"
                  >
                    {lifecycle.error}
                  </div>
                )}
                <ConfirmDialog
                  isOpen={!!lifecycle.recovery}
                  onClose={() => {
                    lifecycle.recover(false);
                  }}
                  onConfirm={() => {
                    lifecycle.recover(true);
                  }}
                  title="Unfinished drafts differ"
                  message="This browser has unsaved edits to drafts changed in another tab or device. Restore this browser's edits, or use the server drafts. Other saved drafts are preserved."
                  showCancel
                  confirmText="Restore browser edits"
                  cancelText="Use server drafts"
                />
                {/* Header */}
                <header
                  className={
                    isCompactTouchLayout
                      ? "border-border/50 bg-card/50 z-50 grid min-h-[52px] grid-cols-[44px_minmax(0,1fr)_44px] items-center border-b backdrop-blur-xl"
                      : "border-border/50 bg-card/50 z-50 flex flex-col items-stretch gap-1 border-b px-2 py-1 backdrop-blur-xl min-[480px]:flex-row min-[480px]:items-center min-[480px]:justify-between min-[480px]:gap-0 lg:px-4"
                  }
                >
                  <div
                    className={
                      isCompactTouchLayout
                        ? "contents"
                        : "flex min-w-0 flex-1 items-center gap-2 lg:gap-3"
                    }
                  >
                    {isCompactTouchLayout && guideVisible ? (
                      <button
                        type="button"
                        data-pn-touch-target
                        data-pn-touch-target-icon
                        onClick={closeGuide}
                        className="text-muted-foreground hover:text-foreground hover:bg-muted flex h-11 w-11 shrink-0 items-center justify-center rounded-md"
                        title="Back to the diff workspace"
                        aria-label="Back to the diff workspace"
                      >
                        <ArrowLeft className="h-4 w-4" />
                      </button>
                    ) : (
                      shouldShowFileTree && (
                        <>
                          <button
                            data-pn-touch-target={
                              isCompactTouchLayout || undefined
                            }
                            data-pn-touch-target-icon={
                              isCompactTouchLayout || undefined
                            }
                            onClick={toggleNavigator}
                            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-all focus-visible:outline-none ${
                              isNavigatorOpen
                                ? "text-primary"
                                : "text-muted-foreground hover:text-foreground hover:bg-muted"
                            }`}
                            title={
                              isNavigatorOpen
                                ? "Close review navigation"
                                : "Open review navigation"
                            }
                            aria-label={
                              isNavigatorOpen
                                ? "Close review navigation"
                                : "Open review navigation"
                            }
                            aria-expanded={isNavigatorOpen}
                          >
                            <FolderTree className="h-3.5 w-3.5" />
                          </button>
                          <div className="bg-border/50 mx-1 hidden h-5 w-px lg:block" />
                        </>
                      )
                    )}
                    {isCompactTouchLayout &&
                      !guideVisible &&
                      !shouldShowFileTree && <span aria-hidden />}
                    {!isCompactTouchLayout &&
                      aiUIEnabled &&
                      hasSearchableFiles && (
                        <>
                          <button
                            onClick={() => {
                              if (guideHintActive) {
                                markGuideHintSeen();
                                setGuideHintActive(false);
                              }
                              setGuideOpen((prev) => !prev);
                            }}
                            className={`relative flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors ${
                              guideOpen
                                ? "bg-primary/15 text-primary"
                                : "bg-muted hover:bg-muted/80"
                            }`}
                            title={
                              guideOpen
                                ? "Back to the diff workspace"
                                : "Open guided review"
                            }
                          >
                            {guideHintActive && !guideOpen ? (
                              <>
                                <TextShimmer>Guide</TextShimmer>
                                <span className="bg-primary absolute -top-0.5 -right-0.5 h-1.5 w-1.5 animate-pulse rounded-full" />
                              </>
                            ) : guideOpen ? (
                              "Go back"
                            ) : (
                              "Guide"
                            )}
                          </button>
                          <div className="bg-border/50 mx-1 hidden h-5 w-px lg:block" />
                        </>
                      )}
                    {prMetadata ? (
                      <div
                        className={
                          isCompactTouchLayout
                            ? "flex min-w-0 items-center justify-center overflow-hidden px-1"
                            : "flex min-w-0 flex-1 items-center gap-2 overflow-hidden lg:gap-3"
                        }
                      >
                        <span
                          className="text-muted-foreground/60 hidden max-w-[160px] min-w-0 items-center gap-1 text-xs sm:inline-flex xl:max-w-[240px]"
                          title={displayRepo}
                        >
                          <RepoIcon className="h-3 w-3 flex-shrink-0" />
                          <span className="truncate">{displayRepo}</span>
                        </span>
                        <PRSelector
                          mrNumberLabel={mrNumberLabel}
                          prTitle={prMetadata.title}
                          currentNumber={getPRNumber(prMetadata)}
                          onSelect={handlePRSwitch}
                          disabled={isSwitchingPRScope}
                        />
                        {!isCompactTouchLayout && (
                          <StackedPRLabel
                            metadata={prMetadata}
                            mrNumberLabel={mrNumberLabel}
                            stackInfo={prStackInfo}
                            stackTree={prStackTree}
                            scope={prDiffScope}
                            scopeOptions={prDiffScopeOptions}
                            isSwitchingScope={isSwitchingPRScope}
                            onSelectScope={handlePRDiffScopeSelect}
                            onNavigatePR={handlePRSwitch}
                          />
                        )}
                      </div>
                    ) : repoInfo ? (
                      <div
                        className={
                          isCompactTouchLayout
                            ? "flex min-w-0 items-center justify-center overflow-hidden px-1"
                            : "flex min-w-0 flex-1 items-center gap-2 overflow-hidden lg:gap-3"
                        }
                      >
                        {repoInfo.branch && (
                          <span
                            className="text-foreground truncate font-mono text-xs"
                            title={repoInfo.branch}
                          >
                            {repoInfo.branch}
                          </span>
                        )}
                        <span
                          className="text-muted-foreground/60 inline-flex max-w-[220px] items-center gap-1 truncate text-xs"
                          title={repoInfo.display}
                        >
                          <RepoIcon className="h-3 w-3 flex-shrink-0" />
                          {repoInfo.display}
                        </span>
                      </div>
                    ) : isStaticPatch ? (
                      // Honest label for a repo-less session: name the patch that IS
                      // the review, never a branch or repo this process happens to
                      // sit in.
                      <div
                        className={
                          isCompactTouchLayout
                            ? "flex min-w-0 items-center justify-center overflow-hidden px-1"
                            : "flex min-w-0 flex-1 items-center gap-2 overflow-hidden"
                        }
                      >
                        <span
                          className="text-foreground max-w-[220px] truncate font-mono text-xs"
                          title={staticPatchSource || "Static patch review"}
                          data-testid="static-patch-label"
                        >
                          {staticPatchLabel}
                        </span>
                        <span className="text-muted-foreground/60 hidden text-xs sm:inline">
                          Patch
                        </span>
                      </div>
                    ) : (
                      <span
                        className={
                          isCompactTouchLayout
                            ? "text-muted-foreground/70 min-w-0 text-center text-xs"
                            : "text-muted-foreground/70 text-xs"
                        }
                      >
                        Review
                      </span>
                    )}
                  </div>

                  <div
                    className={
                      isCompactTouchLayout
                        ? "contents"
                        : "flex w-full min-w-0 shrink-0 flex-wrap items-center justify-end gap-1 min-[480px]:w-auto min-[480px]:flex-nowrap lg:gap-2"
                    }
                  >
                    {/* Split/Unified toggle + diff options moved to the dock tab strip
                (rightHeaderActionsComponent → ReviewDockRightActions). */}
                    {!isCompactTouchLayout &&
                      (origin ? (
                        <>
                          {/* Destination dropdown (PR mode only) */}
                          {prMetadata && (
                            <div className="relative">
                              <button
                                data-pn-touch-target={
                                  isCompactTouchLayout || undefined
                                }
                                data-pn-touch-target-icon={
                                  isCompactTouchLayout || undefined
                                }
                                ref={destToggleRef}
                                onClick={() => {
                                  // Opening the menu is discovery — the spotlight has
                                  // nothing left to teach.
                                  if (showDestSpotlight) {
                                    dismissDestSpotlight();
                                  }
                                  setShowDestinationMenu((prev) => !prev);
                                }}
                                className="bg-muted hover:bg-muted/80 flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors"
                                title={
                                  reviewDestination === "platform"
                                    ? `Posting to ${platformLabel} ${mrLabel}`
                                    : "Sending to agent session"
                                }
                              >
                                {reviewDestination === "platform" ? (
                                  <>
                                    <PRPlatformIcon
                                      platform={
                                        prMetadata?.platform ?? "github"
                                      }
                                      className="h-3.5 w-3.5"
                                    />
                                    <span className="hidden lg:inline">
                                      {platformLabel}
                                    </span>
                                  </>
                                ) : (
                                  "Agent"
                                )}
                                <svg
                                  className="h-3 w-3 opacity-60"
                                  fill="none"
                                  viewBox="0 0 24 24"
                                  stroke="currentColor"
                                  strokeWidth={2}
                                >
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M19 9l-7 7-7-7"
                                  />
                                </svg>
                              </button>
                              {showDestinationMenu && (
                                <>
                                  <div
                                    className="fixed inset-0 z-40"
                                    onClick={() => {
                                      setShowDestinationMenu(false);
                                    }}
                                  />
                                  <div className="bg-popover border-border absolute top-full right-0 z-50 mt-1 min-w-[160px] rounded-lg border py-1 shadow-xl">
                                    <button
                                      data-pn-touch-target={
                                        isCompactTouchLayout || undefined
                                      }
                                      onClick={() => {
                                        setReviewDestination("platform");
                                        storage.setItem(
                                          "plannotator-review-dest",
                                          "platform"
                                        );
                                        setShowDestinationMenu(false);
                                        setPlatformActionError(null);
                                      }}
                                      className={`w-full px-3 py-1.5 text-left text-xs transition-colors ${
                                        reviewDestination === "platform"
                                          ? "text-foreground bg-muted/50"
                                          : "text-muted-foreground hover:text-foreground hover:bg-muted/30"
                                      }`}
                                    >
                                      <div className="font-medium">
                                        {platformLabel}
                                      </div>
                                      <div className="text-muted-foreground/60">
                                        Post to {mrLabel}
                                      </div>
                                    </button>
                                    <button
                                      data-pn-touch-target={
                                        isCompactTouchLayout || undefined
                                      }
                                      onClick={() => {
                                        setReviewDestination("agent");
                                        storage.setItem(
                                          "plannotator-review-dest",
                                          "agent"
                                        );
                                        setShowDestinationMenu(false);
                                        setPlatformActionError(null);
                                      }}
                                      className={`w-full px-3 py-1.5 text-left text-xs transition-colors ${
                                        reviewDestination === "agent"
                                          ? "text-foreground bg-muted/50"
                                          : "text-muted-foreground hover:text-foreground hover:bg-muted/30"
                                      }`}
                                    >
                                      <div className="font-medium">Agent</div>
                                      <div className="text-muted-foreground/60">
                                        Send to session
                                      </div>
                                    </button>
                                    {!isCompactTouchLayout && (
                                      <div className="border-border/50 mt-1 border-t px-3 py-1 pt-1">
                                        <span className="text-muted-foreground/40 text-[10px]">
                                          <kbd className="bg-muted border-border/60 text-foreground/60 inline-flex h-[16px] min-w-[18px] items-center justify-center rounded border border-b-[2px] px-1 font-mono text-[9px] leading-none shadow-sm">
                                            {altKey}
                                          </kbd>
                                          <kbd className="bg-muted border-border/60 text-foreground/60 ml-0.5 inline-flex h-[16px] min-w-[18px] items-center justify-center rounded border border-b-[2px] px-1 font-mono text-[9px] leading-none shadow-sm">
                                            {altKey}
                                          </kbd>
                                          <span className="ml-1.5">
                                            to toggle
                                          </span>
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>
                          )}

                          {/* GitHub error message */}
                          {!isCompactTouchLayout && platformActionError && (
                            <div
                              className="text-destructive bg-destructive/10 border-destructive/20 max-w-[200px] truncate rounded border px-2 py-1 text-xs"
                              title={platformActionError}
                            >
                              {platformActionError}
                            </div>
                          )}

                          {!isCompactTouchLayout &&
                            reviewMode === "workspace" &&
                            diffError && (
                              <div
                                className="max-w-[240px] truncate rounded border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300"
                                title={diffError}
                              >
                                {files.length > 0
                                  ? "Some workspace changes could not be loaded"
                                  : "Workspace changes could not be loaded"}
                              </div>
                            )}

                          {/* Partial PR diff notice — the platform withheld per-file
                    content (PR too large). "Load full diff" re-requests the
                    layer scope; the server recomputes the exact diff from the
                    local checkout (waiting out the warmup if needed). The
                    request is non-blocking on purpose: it can park for
                    minutes behind a cold clone, and the reviewer keeps
                    working with the partial diff meanwhile. */}
                          {!isCompactTouchLayout &&
                            prPatchIncomplete &&
                            prDiffScope === "layer" &&
                            !isSwitchingPRScope && (
                              <div className="flex items-center gap-2 rounded border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
                                <span
                                  className="hidden md:inline"
                                  title={`${platformLabel} omitted diff content for some files because this PR is too large`}
                                >
                                  Partial diff
                                </span>
                                <span className="md:hidden">Partial</span>
                                {prPatchUpgradeAvailable ? (
                                  isLoadingFullDiff ? (
                                    <span
                                      className="flex items-center gap-1.5 font-medium"
                                      title="Recomputing the full diff from the local checkout — waiting for the background clone if it's still running. You can keep reviewing."
                                    >
                                      <span
                                        className="inline-block h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"
                                        aria-hidden
                                      />
                                      Loading full diff…
                                    </span>
                                  ) : (
                                    <button
                                      onClick={handleLoadFullDiff}
                                      className="font-medium underline underline-offset-2 transition-colors hover:text-amber-900 dark:hover:text-amber-100"
                                      title="Recompute the full diff from the local checkout (may wait for the background clone to finish — you can keep reviewing meanwhile)"
                                    >
                                      Load full diff
                                    </button>
                                  )
                                ) : (
                                  // Partiality without a local checkout: informational
                                  // only — never offer a button that cannot work. The
                                  // visible text stays runtime-neutral (--local is a CLI
                                  // remedy that not every runtime supports).
                                  <span
                                    className="hidden text-amber-700/70 sm:inline dark:text-amber-300/70"
                                    title="The platform omitted diff content for some files and this session has no local checkout to recompute from. CLI sessions can re-run the review with --local."
                                  >
                                    (no local checkout — full diff unavailable)
                                  </span>
                                )}
                              </div>
                            )}

                          {/* Diff staleness notice — files changed since this snapshot
                    was computed (agent editing mid-review). Non-blocking; the
                    user refreshes when ready. */}
                          {!isCompactTouchLayout &&
                            diffFreshness.isStale &&
                            !isLoadingDiff && (
                              <div className="flex items-center gap-2 rounded border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
                                <span className="hidden md:inline">
                                  Diff out of date
                                </span>
                                <span className="md:hidden">Stale</span>
                                <button
                                  onClick={handleRefreshStaleDiff}
                                  className="font-medium underline underline-offset-2 transition-colors hover:text-amber-900 dark:hover:text-amber-100"
                                  title="Re-run the diff with the current settings"
                                >
                                  Refresh
                                </button>
                                <button
                                  onClick={diffFreshness.dismiss}
                                  className="leading-none text-amber-700/60 transition-colors hover:text-amber-900 dark:text-amber-300/60 dark:hover:text-amber-100"
                                  title="Dismiss"
                                  aria-label="Dismiss stale diff notice"
                                >
                                  ×
                                </button>
                              </div>
                            )}

                          {/* Baseline staleness — origin/<default> is behind the actual
                    remote, so the "since main" comparison is against stale
                    GitHub state. Fetch catches the tracking ref up and
                    recomputes the diff in place. */}
                          {!isCompactTouchLayout &&
                            baseBehindRemote &&
                            !prMetadata &&
                            !isLoadingDiff && (
                              <div className="flex items-center gap-2 rounded border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
                                <span className="hidden md:inline">
                                  Baseline is behind GitHub
                                </span>
                                <span className="md:hidden">Base behind</span>
                                {isFetchingBase ? (
                                  <span className="flex items-center gap-1.5 font-medium">
                                    <span
                                      className="inline-block h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"
                                      aria-hidden
                                    />
                                    Fetching…
                                  </span>
                                ) : (
                                  <button
                                    onClick={handleFetchBase}
                                    className="font-medium underline underline-offset-2 transition-colors hover:text-amber-900 dark:hover:text-amber-100"
                                    title="git fetch the default branch and recompute the diff"
                                  >
                                    Fetch
                                  </button>
                                )}
                              </div>
                            )}

                          {/* Agent mode: ghost-X Close + the adaptive decision control
                    (Approve at zero, Send Feedback · n otherwise; the caret
                    carries the alternates and the note composer). */}
                          {platformMode ? (
                            <>
                              {/* Platform mode (PR6, §3.4): the same ghost-X + decision
                        control shape. No composer on this side, ever — every
                        action opens the existing ReviewSubmissionDialog, whose
                        general-comment field is the only note field here. The
                        muted primary carries the self-approval reason via the
                        shared Tooltip + aria-describedby (native title dropped
                        when muted, pinned by test). */}
                              <ExitButton
                                appearance="ghost"
                                labelBreakpoint="lg"
                                onClick={() =>
                                  totalAnnotationCount > 0
                                    ? setShowExitWarning(true)
                                    : handleExit()
                                }
                                disabled={busyWithPlatformDecision}
                                isLoading={isExiting}
                                title="Close review without feedback"
                              />
                              <DecisionControl
                                spec={platformDecisionSpec}
                                handlers={platformDecisionHandlers}
                                busy={busyWithPlatformDecision}
                                isLoading={isPlatformActioning}
                                labelBreakpoint="lg"
                              />
                            </>
                          ) : (
                            <>
                              <ExitButton
                                appearance="ghost"
                                labelBreakpoint="lg"
                                onClick={() =>
                                  totalAnnotationCount > 0
                                    ? setShowExitWarning(true)
                                    : handleExit()
                                }
                                disabled={busyWithDecision}
                                isLoading={isExiting}
                                title="Close review without feedback"
                              />
                              <DecisionControl
                                spec={reviewDecisionSpec}
                                handlers={reviewDecisionHandlers}
                                busy={busyWithDecision}
                                isLoading={isSendingFeedback || isApproving}
                                labelBreakpoint="lg"
                              />
                            </>
                          )}
                        </>
                      ) : (
                        <button
                          data-pn-touch-target={
                            isCompactTouchLayout || undefined
                          }
                          data-pn-touch-target-icon={
                            isCompactTouchLayout || undefined
                          }
                          onClick={handleCopyFeedback}
                          className="bg-muted hover:bg-muted/80 flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors md:px-2.5"
                          title="Copy feedback for LLM"
                        >
                          {copyFeedback === "Feedback copied!" ? (
                            <>
                              <svg
                                className="text-success h-3.5 w-3.5"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2}
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M5 13l4 4L19 7"
                                />
                              </svg>
                              <span className="hidden md:inline">Copied!</span>
                            </>
                          ) : (
                            <>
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
                                  d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                                />
                              </svg>
                              <span className="hidden md:inline">
                                Copy Feedback
                              </span>
                            </>
                          )}
                        </button>
                      ))}

                    <div className="bg-border/50 mx-1 hidden h-5 w-px lg:block" />

                    {/* Sidebar tab toggles */}
                    {!isCompactTouchLayout && (
                      <button
                        data-pn-touch-target={isCompactTouchLayout || undefined}
                        data-pn-touch-target-icon={
                          isCompactTouchLayout || undefined
                        }
                        onClick={() => {
                          reviewSidebar.toggleTab("annotations");
                        }}
                        className={`relative rounded-md p-1.5 transition-all ${
                          reviewSidebar.isOpen &&
                          reviewSidebar.activeTab === "annotations"
                            ? "bg-primary/15 text-primary"
                            : "text-muted-foreground hover:text-foreground hover:bg-muted"
                        }`}
                        title="Annotations"
                      >
                        <svg
                          className="h-4 w-4"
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
                        {totalAnnotationCount > 0 && (
                          <span className="bg-primary text-primary-foreground absolute -top-1 -right-1 flex h-[14px] min-w-[14px] items-center justify-center rounded-full px-0.5 text-[8px] font-bold">
                            {totalAnnotationCount > 99
                              ? "99+"
                              : totalAnnotationCount}
                          </span>
                        )}
                      </button>
                    )}
                    {!isCompactTouchLayout &&
                      !discussions.supported &&
                      aiAvailable && (
                        <button
                          onClick={() => {
                            reviewSidebar.toggleTab("ai");
                          }}
                          className={`relative rounded-md p-1.5 transition-all ${
                            reviewSidebar.isOpen &&
                            reviewSidebar.activeTab === "ai"
                              ? "bg-primary/15 text-primary"
                              : "text-muted-foreground hover:text-foreground hover:bg-muted"
                          }`}
                          title="AI Chat"
                        >
                          <SparklesIcon className="h-4 w-4" />
                          {aiMessages.length > 0 &&
                            !(
                              reviewSidebar.isOpen &&
                              reviewSidebar.activeTab === "ai"
                            ) && (
                              <span className="bg-primary absolute top-0 right-0 h-1.5 w-1.5 rounded-full" />
                            )}
                        </button>
                      )}
                    {!isCompactTouchLayout &&
                      agentJobs.capabilities?.available && (
                        <button
                          onClick={() => {
                            reviewSidebar.toggleTab("agents");
                          }}
                          className={`relative rounded-md p-1.5 transition-all ${
                            reviewSidebar.isOpen &&
                            reviewSidebar.activeTab === "agents"
                              ? "bg-primary/15 text-primary"
                              : "text-muted-foreground hover:text-foreground hover:bg-muted"
                          }`}
                          title="Review Agents"
                        >
                          <ReviewAgentsIcon className="h-4 w-4" />
                          {agentJobs.jobs.some(
                            (j) =>
                              j.status === "running" || j.status === "starting"
                          ) &&
                            !(
                              reviewSidebar.isOpen &&
                              reviewSidebar.activeTab === "agents"
                            ) && (
                              <span className="bg-primary absolute top-0 right-0 h-1.5 w-1.5 animate-pulse rounded-full" />
                            )}
                        </button>
                      )}

                    <div className="bg-border/50 mx-1 hidden h-5 w-px lg:block" />

                    <ReviewHeaderMenu
                      onOpenSettings={() => {
                        setOpenSettingsMenu(true);
                      }}
                      onOpenExport={() => {
                        setShowExportModal(true);
                      }}
                      onCopyAgentInstructions={handleCopyAgentInstructions}
                      onToggleFileTree={toggleNavigator}
                      onToggleSidebar={() => {
                        reviewSidebar.isOpen
                          ? reviewSidebar.close()
                          : reviewSidebar.open();
                      }}
                      onOpenGuide={
                        isCompactTouchLayout &&
                        aiUIEnabled &&
                        hasSearchableFiles
                          ? () => {
                              if (guideHintActive) {
                                markGuideHintSeen();
                                setGuideHintActive(false);
                              }
                              reviewSidebar.close();
                              setIsCompactNavigatorOpen(false);
                              setGuideOpen(true);
                            }
                          : undefined
                      }
                      onOpenAnnotations={
                        isCompactTouchLayout
                          ? () => {
                              reviewSidebar.open("annotations");
                            }
                          : undefined
                      }
                      onOpenAI={
                        isCompactTouchLayout &&
                        !discussions.supported &&
                        aiAvailable
                          ? () => {
                              reviewSidebar.open("ai");
                            }
                          : undefined
                      }
                      onOpenAgents={
                        isCompactTouchLayout &&
                        agentJobs.capabilities?.available
                          ? () => {
                              reviewSidebar.open("agents");
                            }
                          : undefined
                      }
                      compactDestination={compactReviewDestination}
                      compactActions={compactReviewActions}
                      isFileTreeOpen={isNavigatorOpen}
                      isSidebarOpen={reviewSidebar.isOpen}
                      compactTouchLayout={isCompactTouchLayout}
                      agentInstructionsEnabled={!!origin}
                      appVersion={appVersion}
                      updateInfo={updateInfo}
                      origin={origin}
                      isWSL={isWSL}
                    />
                  </div>
                </header>

                {isCompactTouchLayout &&
                  (platformActionError ? (
                    <div className="border-destructive/20 bg-destructive/10 text-destructive shrink-0 border-b px-3 py-2 text-xs">
                      {platformActionError}
                    </div>
                  ) : reviewMode === "workspace" && diffError ? (
                    <div className="border-warning/20 bg-warning/10 text-warning shrink-0 border-b px-3 py-2 text-xs">
                      {files.length > 0
                        ? "Some workspace changes could not be loaded."
                        : "Workspace changes could not be loaded."}
                    </div>
                  ) : prPatchIncomplete &&
                    prDiffScope === "layer" &&
                    !isSwitchingPRScope ? (
                    <div className="border-warning/20 bg-warning/10 text-warning flex shrink-0 items-center justify-between gap-3 border-b px-3 py-1.5 text-xs">
                      <span className="min-w-0 truncate">
                        The platform omitted part of this diff.
                      </span>
                      {prPatchUpgradeAvailable && (
                        <button
                          data-pn-touch-target
                          type="button"
                          onClick={handleLoadFullDiff}
                          disabled={isLoadingFullDiff}
                          className="shrink-0 font-medium underline underline-offset-2 disabled:opacity-60"
                        >
                          {isLoadingFullDiff ? "Loading…" : "Load full diff"}
                        </button>
                      )}
                    </div>
                  ) : diffFreshness.isStale && !isLoadingDiff ? (
                    <div className="border-warning/20 bg-warning/10 text-warning flex shrink-0 items-center justify-between gap-3 border-b px-3 py-1.5 text-xs">
                      <span>Diff out of date</span>
                      <button
                        data-pn-touch-target
                        type="button"
                        onClick={handleRefreshStaleDiff}
                        className="font-medium underline underline-offset-2"
                      >
                        Refresh
                      </button>
                    </div>
                  ) : baseBehindRemote && !prMetadata && !isLoadingDiff ? (
                    <div className="border-warning/20 bg-warning/10 text-warning flex shrink-0 items-center justify-between gap-3 border-b px-3 py-1.5 text-xs">
                      <span>Baseline is behind the remote.</span>
                      <button
                        data-pn-touch-target
                        type="button"
                        onClick={handleFetchBase}
                        disabled={isFetchingBase}
                        className="font-medium underline underline-offset-2 disabled:opacity-60"
                      >
                        {isFetchingBase ? "Fetching…" : "Fetch"}
                      </button>
                    </div>
                  ) : null)}

                {gitContext?.diffFallback && (
                  <div className="border-warning/20 bg-warning/10 text-warning shrink-0 border-b px-3 py-2 text-xs">
                    <div>{gitContext.diffFallback.message}</div>
                    {!!gitContext.diffFallback.candidates?.length && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {gitContext.diffFallback.candidates.map((candidate) => (
                          <button
                            key={candidate.revision}
                            type="button"
                            className="border-warning/30 bg-background/50 hover:bg-background rounded border px-2 py-1 text-left"
                            title={candidate.subject || candidate.revision}
                            onClick={() => {
                              setSelectedBase(candidate.revision);
                              void fetchDiffSwitch(
                                gitContext.diffFallback!.requestedDiffType,
                                candidate.revision,
                                { explicitBase: true }
                              );
                            }}
                          >
                            {candidate.labels[0] ??
                              candidate.revision.slice(0, 8)}
                            {candidate.subject && (
                              <span className="text-muted-foreground ml-1">
                                · {candidate.subject}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Main content */}
                <div
                  className={`relative flex flex-1 overflow-hidden ${isResizing ? "select-none" : ""}`}
                >
                  {!guideOpen &&
                    shouldShowFileTree &&
                    isNavigatorOpen &&
                    sectionsAvailable &&
                    panelView === "sections" && (
                      <ReviewNavigatorContainer
                        isCompactTouchLayout={isCompactTouchLayout}
                        onClose={() => {
                          setIsCompactNavigatorOpen(false);
                        }}
                        context={compactNavigatorContext}
                        resizeHandle={fileTreeResizeHandle}
                      >
                        <SectionsPanel
                          files={files}
                          sections={sections}
                          width={fileTreeResize.width}
                          activeFileIndex={
                            isAllFilesActive ||
                            isSemanticDiffActive ||
                            isCallFlowActive ||
                            isPROverviewActive
                              ? -1
                              : activeFileIndex
                          }
                          scrollHighlightIndex={
                            isAllFilesActive && allFilesVisibleFile
                              ? files.findIndex(
                                  (f) => f.path === allFilesVisibleFile
                                )
                              : undefined
                          }
                          onSelectFile={(index) => {
                            completeNavigatorSelection(() => {
                              handleFilePreview(index);
                            });
                          }}
                          onDoubleClickFile={(index) => {
                            completeNavigatorSelection(() => {
                              handleFilePinned(index);
                            });
                          }}
                          enableKeyboardNav={
                            !showExportModal && hasSearchableFiles
                          }
                          annotations={allAnnotations}
                          viewedFiles={viewedFiles}
                          onToggleViewed={handleToggleViewed}
                          hideViewedFiles={hideViewedFiles}
                          onToggleHideViewed={() => {
                            setHideViewedFiles((prev) => !prev);
                          }}
                          showViewedControls={reviewShowViewedControls}
                          onToggleShowViewedControls={
                            handleToggleReviewViewedControls
                          }
                          stagedFiles={stagedFiles}
                          stagingFile={stagingFile}
                          canStage={canStageFiles}
                          onStageFile={stageFile}
                          showStageControls={reviewShowStageControls}
                          onToggleShowStageControls={
                            handleToggleReviewStageControls
                          }
                          autoViewed={autoViewedEnabled}
                          onToggleAutoViewed={handleToggleAutoViewed}
                          isLoadingDiff={isLoadingDiff}
                          availableBranches={gitContext?.availableBranches}
                          selectedBase={selectedBase ?? undefined}
                          detectedBase={
                            gitContext?.defaultBranch ||
                            gitContext?.compareTarget?.fallback
                          }
                          onSelectBase={(base) => {
                            completeNavigatorSelection(() =>
                              handleBaseSelect(base)
                            );
                          }}
                          compareTarget={gitContext?.compareTarget}
                          recentCommits={gitContext?.recentCommits}
                          onSelectPanelView={handlePanelViewSelect}
                          showCommitsOption={commitsCapable}
                          onSelectAllFiles={() => {
                            completeNavigatorSelection(openAllFilesPanel);
                          }}
                          isAllFilesActive={isAllFilesActive}
                          onSelectSemanticDiff={() => {
                            completeNavigatorSelection(openSemanticDiffPanel);
                          }}
                          isSemanticDiffActive={isSemanticDiffActive}
                          semanticDiffAvailable={semanticDiffUsable}
                          onSelectCallFlow={() => {
                            completeNavigatorSelection(openCallFlowPanel);
                          }}
                          isCallFlowActive={isCallFlowActive}
                          callFlowEnabled={callFlowEnabled}
                          callFlowCount={
                            callFlowAnalysis.status === "ready"
                              ? callFlowAnalysis.data.summary.changedNodes
                              : undefined
                          }
                          callFlowLoading={callFlowNavLoading}
                          callFlowError={callFlowNavError}
                          onCopyRawDiff={handleCopyDiff}
                          canCopyRawDiff={!!diffData?.rawPatch}
                          copyRawDiffStatus={copyRawDiffStatus}
                          searchQuery={hasSearchableFiles ? searchQuery : ""}
                          isSearchOpen={
                            hasSearchableFiles ? isSearchOpen : false
                          }
                          isSearchPending={isSearchPending}
                          searchInputRef={
                            hasSearchableFiles ? searchInputRef : undefined
                          }
                          onOpenSearch={
                            hasSearchableFiles ? openSearch : undefined
                          }
                          onSearchChange={
                            hasSearchableFiles
                              ? handleSearchInputChange
                              : undefined
                          }
                          onSearchClear={
                            hasSearchableFiles ? clearSearch : undefined
                          }
                          onSearchClose={
                            hasSearchableFiles ? closeSearch : undefined
                          }
                          searchGroups={hasSearchableFiles ? searchGroups : []}
                          searchMatches={
                            hasSearchableFiles ? searchMatches : []
                          }
                          activeSearchMatchId={
                            hasSearchableFiles ? activeSearchMatchId : null
                          }
                          onSelectSearchMatch={
                            hasSearchableFiles
                              ? (match) => {
                                  completeNavigatorSelection(() => {
                                    handleSelectSearchMatch(match);
                                  });
                                }
                              : undefined
                          }
                          onStepSearchMatch={
                            hasSearchableFiles ? stepSearchMatch : undefined
                          }
                        />
                      </ReviewNavigatorContainer>
                    )}
                  {!guideOpen &&
                    shouldShowFileTree &&
                    isNavigatorOpen &&
                    showCommitsPanel && (
                      <ReviewNavigatorContainer
                        isCompactTouchLayout={isCompactTouchLayout}
                        onClose={() => {
                          setIsCompactNavigatorOpen(false);
                        }}
                        resizeHandle={fileTreeResizeHandle}
                      >
                        <CommitsPanel
                          width={fileTreeResize.width}
                          commits={commitsView.commits}
                          base={commitsView.base}
                          hasMore={commitsView.hasMore}
                          isLoading={commitsView.isLoading}
                          isLoadingMore={commitsView.isLoadingMore}
                          error={commitsView.error}
                          activeCommitSha={activeCommitSha}
                          onSelectCommit={(sha) => {
                            completeNavigatorSelection(() => {
                              handleSelectCommit(sha);
                            });
                          }}
                          onShowMore={commitsView.showMore}
                          onRetry={commitsView.refresh}
                          onSelectPanelView={handlePanelViewSelect}
                          showSectionsOption={sectionsCapable}
                          headLabel={commitsVcs === "jj" ? "@" : "HEAD"}
                        />
                      </ReviewNavigatorContainer>
                    )}
                  {!guideOpen &&
                    shouldShowFileTree &&
                    isNavigatorOpen &&
                    !(sectionsAvailable && panelView === "sections") &&
                    !showCommitsPanel && (
                      <ReviewNavigatorContainer
                        isCompactTouchLayout={isCompactTouchLayout}
                        onClose={() => {
                          setIsCompactNavigatorOpen(false);
                        }}
                        context={compactNavigatorContext}
                        resizeHandle={fileTreeResizeHandle}
                      >
                        <FileTree
                          markdownPreviewedPaths={
                            markdownPreview?.previewedPaths
                          }
                          files={files}
                          activeFileIndex={activeFileIndex}
                          onSelectPROverview={() => {
                            completeNavigatorSelection(openPROverviewPanel);
                          }}
                          isPROverviewActive={isPROverviewActive}
                          prOverviewNumber={
                            prMetadata ? mrNumberLabel : undefined
                          }
                          prOverviewPlatform={prMetadata?.platform}
                          prOverviewTitle={prMetadata?.title}
                          onSelectPRArtifacts={
                            prCapabilities?.artifacts
                              ? () => {
                                  completeNavigatorSelection(
                                    openPRArtifactsPanel
                                  );
                                }
                              : undefined
                          }
                          isPRArtifactsActive={isPRArtifactsActive}
                          prArtifactCount={
                            prCapabilities?.artifacts
                              ? prArtifacts.length
                              : undefined
                          }
                          onSelectSemanticDiff={() => {
                            completeNavigatorSelection(openSemanticDiffPanel);
                          }}
                          isSemanticDiffActive={isSemanticDiffActive}
                          semanticDiffAvailable={semanticDiffUsable}
                          onSelectCallFlow={() => {
                            completeNavigatorSelection(openCallFlowPanel);
                          }}
                          isCallFlowActive={isCallFlowActive}
                          callFlowEnabled={callFlowEnabled}
                          callFlowCount={
                            callFlowAnalysis.status === "ready"
                              ? callFlowAnalysis.data.summary.changedNodes
                              : undefined
                          }
                          callFlowLoading={callFlowNavLoading}
                          callFlowError={callFlowNavError}
                          onSelectAllFiles={() => {
                            completeNavigatorSelection(openAllFilesPanel);
                          }}
                          isAllFilesActive={isAllFilesActive}
                          scrollHighlightIndex={
                            isAllFilesActive && allFilesVisibleFile
                              ? files.findIndex(
                                  (f) => f.path === allFilesVisibleFile
                                )
                              : undefined
                          }
                          onSelectFile={(index) => {
                            completeNavigatorSelection(() => {
                              handleFilePreview(index);
                            });
                          }}
                          onDoubleClickFile={(index) => {
                            completeNavigatorSelection(() => {
                              handleFilePinned(index);
                            });
                          }}
                          annotations={allAnnotations}
                          viewedFiles={viewedFiles}
                          onToggleViewed={handleToggleViewed}
                          hideViewedFiles={hideViewedFiles}
                          onToggleHideViewed={() => {
                            setHideViewedFiles((prev) => !prev);
                          }}
                          showViewedControls={reviewShowViewedControls}
                          onToggleShowViewedControls={
                            handleToggleReviewViewedControls
                          }
                          enableKeyboardNav={
                            !showExportModal && hasSearchableFiles
                          }
                          diffOptions={
                            reviewMode === "workspace"
                              ? (workspaceDiffOptions ?? undefined)
                              : gitContext?.diffOptions
                          }
                          activeDiffType={activeDiffBase}
                          onSelectDiff={(diffType) => {
                            completeNavigatorSelection(() =>
                              handleDiffSwitch(diffType)
                            );
                          }}
                          isLoadingDiff={isLoadingDiff}
                          width={fileTreeResize.width}
                          worktrees={gitContext?.worktrees}
                          activeWorktreePath={activeWorktreePath}
                          onSelectWorktree={(path) => {
                            completeNavigatorSelection(() =>
                              handleWorktreeSwitch(path)
                            );
                          }}
                          currentBranch={gitContext?.currentBranch}
                          availableBranches={
                            prMetadata
                              ? undefined
                              : gitContext?.availableBranches
                          }
                          selectedBase={
                            prMetadata ? undefined : (selectedBase ?? undefined)
                          }
                          detectedBase={
                            prMetadata
                              ? undefined
                              : gitContext?.defaultBranch ||
                                gitContext?.compareTarget?.fallback
                          }
                          onSelectBase={
                            prMetadata
                              ? undefined
                              : (base) => {
                                  completeNavigatorSelection(() =>
                                    handleBaseSelect(base)
                                  );
                                }
                          }
                          compareTarget={gitContext?.compareTarget}
                          recentCommits={
                            prMetadata ? undefined : gitContext?.recentCommits
                          }
                          jjEvologs={
                            prMetadata ? undefined : gitContext?.jjEvologs
                          }
                          detectedEvoBase={
                            prMetadata
                              ? undefined
                              : gitContext?.jjEvologs?.[1]?.commitId
                          }
                          stagedFiles={stagedFiles}
                          showStageControls={reviewShowStageControls}
                          onToggleShowStageControls={
                            handleToggleReviewStageControls
                          }
                          autoViewed={autoViewedEnabled}
                          onToggleAutoViewed={handleToggleAutoViewed}
                          onCopyRawDiff={handleCopyDiff}
                          canCopyRawDiff={!!diffData?.rawPatch}
                          copyRawDiffStatus={copyRawDiffStatus}
                          searchQuery={hasSearchableFiles ? searchQuery : ""}
                          isSearchOpen={
                            hasSearchableFiles ? isSearchOpen : false
                          }
                          isSearchPending={isSearchPending}
                          searchInputRef={
                            hasSearchableFiles ? searchInputRef : undefined
                          }
                          onOpenSearch={
                            hasSearchableFiles ? openSearch : undefined
                          }
                          onSearchChange={
                            hasSearchableFiles
                              ? handleSearchInputChange
                              : undefined
                          }
                          onSearchClear={
                            hasSearchableFiles ? clearSearch : undefined
                          }
                          onSearchClose={
                            hasSearchableFiles ? closeSearch : undefined
                          }
                          searchGroups={hasSearchableFiles ? searchGroups : []}
                          searchMatches={
                            hasSearchableFiles ? searchMatches : []
                          }
                          activeSearchMatchId={
                            hasSearchableFiles ? activeSearchMatchId : null
                          }
                          onSelectSearchMatch={
                            hasSearchableFiles
                              ? (match) => {
                                  completeNavigatorSelection(() => {
                                    handleSelectSearchMatch(match);
                                  });
                                }
                              : undefined
                          }
                          onStepSearchMatch={
                            hasSearchableFiles ? stepSearchMatch : undefined
                          }
                          repoRoot={
                            prMetadata
                              ? null
                              : (activeWorktreePath ??
                                agentCwd ??
                                gitContext?.cwd ??
                                null)
                          }
                          panelView={effectivePanelView}
                          onSwitchToSections={
                            sectionsCapable ? handleSwitchToSections : undefined
                          }
                          onSwitchToCommits={
                            commitsCapable
                              ? () => {
                                  handlePanelViewSelect("commits");
                                }
                              : undefined
                          }
                          onSwitchToTree={() => {
                            handlePanelViewSelect("tree");
                          }}
                          sinceBaseSections={
                            activeDiffBase === "since-base" ? sections : null
                          }
                          onStageFile={canStageFiles ? stageFile : undefined}
                          stagingFile={stagingFile}
                        />
                      </ReviewNavigatorContainer>
                    )}

                  {/* Guide takeover — peer of the file tree / center dock, not a
              replacement for either in the tree: the dock below stays
              mounted (just CSS-hidden) so its layout/scroll state survives
              toggling the guide open and closed. The visited guide also stays
              mounted so reference detours preserve its position and blocks. */}
                  {aiUIEnabled && (guideVisible || guideVisited) && (
                    <div
                      className={`min-w-0 flex-1 overflow-y-auto ${guideVisible ? "" : "hidden"}`}
                      inert={
                        !guideVisible ||
                        isCompactTransientSurfaceOpen ||
                        undefined
                      }
                      aria-hidden={
                        !guideVisible ||
                        isCompactTransientSurfaceOpen ||
                        undefined
                      }
                    >
                      <GuideScreen
                        active={guideVisible}
                        activeGuideJobId={activeGuideJobId}
                        jobs={agentJobs.jobs}
                        capabilities={agentJobs.capabilities}
                        launchJob={agentJobs.launchJob}
                        killJob={agentJobs.killJob}
                        onClose={closeGuide}
                        onOpenFixedGuide={handleOpenGuide}
                        onOpenSavedGuide={handleOpenGuide}
                      />
                    </div>
                  )}

                  {/* Center dock area */}
                  <div
                    className={`relative min-w-0 flex-1 overflow-hidden ${guideVisible ? "hidden" : ""}`}
                    inert={isCompactTransientSurfaceOpen || undefined}
                    aria-hidden={isCompactTransientSurfaceOpen || undefined}
                  >
                    {/* Commit navigation veil: while a commit switch is in flight (or
                the view was just entered and HEAD auto-select hasn't landed),
                cover the stale previous diff instead of letting it sit there
                and then jump — the rail click reads as immediate. All terminal
                states (switch error, log error, empty history) drop the veil —
                see useCommitsView's veilActive. */}
                    {commitsView.veilActive && (
                      <div className="bg-background/95 absolute inset-0 z-20 flex items-center justify-center">
                        <div className="text-muted-foreground flex items-center gap-2 text-xs">
                          <svg
                            className="h-3.5 w-3.5 animate-spin"
                            fill="none"
                            viewBox="0 0 24 24"
                          >
                            <circle
                              className="opacity-25"
                              cx="12"
                              cy="12"
                              r="10"
                              stroke="currentColor"
                              strokeWidth="4"
                            />
                            <path
                              className="opacity-75"
                              fill="currentColor"
                              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                            />
                          </svg>
                          Loading commit…
                        </div>
                      </div>
                    )}
                    <ConfirmDialog
                      isOpen={!!draftBanner}
                      onClose={dismissDraft}
                      onConfirm={handleRestoreDraft}
                      title="Draft Recovered"
                      message={
                        draftBanner
                          ? (() => {
                              const parts: string[] = [];
                              if (draftBanner.count > 0) {
                                parts.push(
                                  `${draftBanner.count} annotation${draftBanner.count === 1 ? "" : "s"}`
                                );
                              }
                              if (draftBanner.viewedCount > 0) {
                                parts.push(
                                  `${draftBanner.viewedCount} viewed file${draftBanner.viewedCount === 1 ? "" : "s"}`
                                );
                              }
                              return `Found ${parts.join(" and ")} from ${draftBanner.timeAgo}. Would you like to restore them?`;
                            })()
                          : ""
                      }
                      confirmText="Restore"
                      cancelText="Dismiss"
                      showCancel
                    />
                    {files.length > 0 ? (
                      <DockviewReact
                        className={`h-full ${resolvedMode === "light" ? "dockview-theme-light" : "dockview-theme-dark"}`}
                        components={reviewPanelComponents}
                        defaultTabComponent={ReviewDockTabRenderer}
                        rightHeaderActionsComponent={ReviewDockRightActions}
                        onReady={handleDockReady}
                        disableFloatingGroups
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <div className="max-w-md space-y-3 px-8 text-center">
                          <div
                            className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full ${diffError ? "bg-destructive/10" : "bg-muted/50"}`}
                          >
                            {diffError ? (
                              <svg
                                className="text-destructive h-6 w-6"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={1.5}
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"
                                />
                              </svg>
                            ) : (
                              <svg
                                className="text-muted-foreground h-6 w-6"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={1.5}
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
                                />
                              </svg>
                            )}
                          </div>
                          <div>
                            {diffError ? (
                              <>
                                <h3 className="text-destructive text-sm font-medium">
                                  Failed to load diff
                                </h3>
                                <p className="text-muted-foreground mt-1 line-clamp-3 max-w-sm text-xs break-words">
                                  {diffError}
                                </p>
                              </>
                            ) : (
                              <>
                                <h3 className="text-foreground text-sm font-medium">
                                  No changes
                                </h3>
                                <p className="text-muted-foreground mt-1 text-xs">
                                  {activeDiffBase === "since-base" &&
                                    `No changes since ${selectedBase || gitContext?.defaultBranch || "main"}${activeWorktreePath ? " in this worktree" : ""} — committed, uncommitted, or untracked.`}
                                  {showsLocalVsRemoteEmptyState &&
                                    `Your local branch matches its remote-tracking branch${activeWorktreePath ? " in this worktree" : ""}.`}
                                  {commitShaFromMode(activeDiffBase) &&
                                    "This commit has no changes."}
                                  {activeDiffBase === "uncommitted" &&
                                    `No uncommitted changes${activeWorktreePath ? " in this worktree" : " to review"}.`}
                                  {activeDiffBase === "staged" &&
                                    "No staged changes. Stage some files with git add."}
                                  {activeDiffBase === "unstaged" &&
                                    "No unstaged changes. All changes are staged."}
                                  {activeDiffBase === "last-commit" &&
                                    `No changes in the last commit${activeWorktreePath ? " in this worktree" : ""}.`}
                                  {activeDiffBase === "jj-current" &&
                                    "No changes in the current jj change."}
                                  {activeDiffBase === "jj-last" &&
                                    "No changes in the last jj change."}
                                  {activeDiffBase === "workspace-current" &&
                                    "No current changes in the workspace repositories."}
                                  {activeDiffBase === "workspace-staged" &&
                                    "No staged changes in the workspace repositories."}
                                  {activeDiffBase === "workspace-unstaged" &&
                                    "No unstaged changes in the workspace repositories."}
                                  {activeDiffBase === "workspace-last" &&
                                    "No changes in the last change across workspace repositories."}
                                  {activeDiffBase === "jj-line" &&
                                    `No changes in your line of work vs ${selectedBase || gitContext?.defaultBranch || "@-"}.`}
                                  {activeDiffBase === "jj-evolog" &&
                                    `No changes since evolution ${selectedBase ? selectedBase.slice(0, 8) : "previous"} — the change looks the same as before.`}
                                  {activeDiffBase === "jj-all" &&
                                    "No files at the current jj change."}
                                  {activeDiffBase === "gitbutler:workspace" &&
                                    "No applied GitButler workspace changes."}
                                  {activeDiffBase.startsWith(
                                    "gitbutler:stack:"
                                  ) &&
                                    "No committed changes in this GitButler stack."}
                                  {activeDiffBase.startsWith(
                                    "gitbutler:branch:"
                                  ) &&
                                    "No committed changes in this GitButler branch."}
                                  {activeDiffBase === "branch" &&
                                    `No changes vs ${selectedBase || gitContext?.defaultBranch || "main"}${activeWorktreePath ? " in this worktree" : ""}.`}
                                  {activeDiffBase === "merge-base" &&
                                    `No changes vs ${selectedBase || gitContext?.defaultBranch || "main"}${activeWorktreePath ? " in this worktree" : ""}.`}
                                  {activeDiffBase === "all" &&
                                    `No tracked files${activeWorktreePath ? " in this worktree" : " in this repository"}.`}
                                  {isStaticPatch &&
                                    (patchHasDiffHeaders
                                      ? "The patch contains no changes."
                                      : "The patch could not be parsed as a unified diff.")}
                                </p>
                              </>
                            )}
                          </div>
                          {((reviewMode === "workspace"
                            ? workspaceDiffOptions
                            : gitContext?.diffOptions
                          )?.length ?? 0) > 1 && (
                            <p className="text-muted-foreground/60 text-xs">
                              Try selecting a different view from the dropdown.
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Resize Handle + Sidebar */}
                  {reviewSidebar.isOpen && (
                    <div className="group/sidebar contents">
                      {!isCompactTouchLayout && (
                        <ResizeHandle
                          {...panelResize.handleProps}
                          className="z-10"
                          side="right"
                          hideHoverTrack
                          tooltip={RESIZE_HANDLE_TOOLTIP}
                          onCollapse={() => {
                            reviewSidebar.close();
                          }}
                        />
                      )}
                      <ReviewSidebar
                        isOpen
                        onClose={reviewSidebar.close}
                        presentation={
                          isCompactTouchLayout ? "overlay" : "panel"
                        }
                        activeTab={reviewSidebar.activeTab}
                        annotations={allAnnotations}
                        files={files}
                        selectedAnnotationId={selectedAnnotationId}
                        onSelectAnnotation={handleSelectAnnotation}
                        onNavigateToAnnotation={handleNavigateToAnnotation}
                        onDeleteAnnotation={handleDeleteAnnotation}
                        onEditAnnotationText={handleEditAnnotation}
                        onAddGeneralComment={handleAddGeneralComment}
                        feedbackMarkdown={feedbackMarkdown}
                        width={
                          isCompactTouchLayout ? undefined : panelResize.width
                        }
                        editorAnnotations={visibleEditorAnnotations}
                        onDeleteEditorAnnotation={deleteEditorAnnotation}
                        descriptionAnnotations={visibleDescriptionAnnotations}
                        selectedDescriptionAnnotationId={
                          selectedDescriptionAnnotationId
                        }
                        onSelectDescriptionAnnotation={
                          handleSelectDescriptionAnnotation
                        }
                        onDeleteDescriptionAnnotation={
                          handleDeleteDescriptionAnnotation
                        }
                        commentAnnotations={visibleCommentAnnotations}
                        selectedCommentAnnotationId={
                          selectedCommentAnnotationId
                        }
                        onSelectCommentAnnotation={
                          handleSelectCommentAnnotation
                        }
                        onDeleteCommentAnnotation={
                          handleDeleteCommentAnnotation
                        }
                        prMetadata={prMetadata}
                        aiAvailable={aiAvailable}
                        aiMessages={aiMessages}
                        isAICreatingSession={aiIsCreatingSession}
                        isAIStreaming={aiIsStreaming}
                        onAIStop={abortAI}
                        onScrollToAILines={handleScrollToAILines}
                        activeFilePath={files[activeFileIndex]?.path}
                        scrollToQuestionId={scrollToQuestionId}
                        onAskGeneral={handleAskGeneral}
                        aiPermissionRequests={aiPermissionRequests}
                        onRespondToPermission={respondToAIPermission}
                        aiProviders={aiProviders}
                        aiConfig={aiConfig}
                        onAIConfigChange={handleAIConfigChange}
                        hasAISession={!!aiSessionId}
                        {...(hasSessionBridge && {
                          onSessionAskAction: handleSessionAskAction,
                        })}
                        askSessionSetupHint={askSessionSetupHint(
                          origin,
                          aiProviders
                        )}
                        agentJobs={agentJobs.jobs}
                        agentCapabilities={agentJobs.capabilities}
                        onAgentLaunch={agentJobs.launchJob}
                        onAgentKillJob={agentJobs.killJob}
                        onAgentKillAll={agentJobs.killAll}
                        externalAnnotations={externalAnnotations}
                        onOpenJobDetail={handleOpenJobDetail}
                        onOpenGuide={handleOpenGuide}
                        guideLaunchable={aiUIEnabled && hasSearchableFiles}
                        canOpenGuideJob={jobMatchesCurrentContext}
                      />
                    </div>
                  )}
                </div>

                {/* Export Modal */}
                {showExportModal && (
                  <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
                    <div className="bg-card border-border flex max-h-[80vh] w-full max-w-2xl flex-col rounded-xl border shadow-2xl">
                      <div className="border-border flex items-center justify-between border-b p-4">
                        <h3 className="text-sm font-semibold">
                          Export Review Feedback
                        </h3>
                        <button
                          onClick={() => {
                            setShowExportModal(false);
                          }}
                          className="hover:bg-muted text-muted-foreground hover:text-foreground rounded-md p-1.5 transition-colors"
                        >
                          <svg
                            className="h-4 w-4"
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
                      <div className="flex-1 overflow-auto p-4">
                        <div className="text-muted-foreground mb-2 text-xs">
                          {allAnnotations.length} annotation
                          {allAnnotations.length === 1 ? "" : "s"}
                        </div>
                        <pre className="export-code-block whitespace-pre-wrap">
                          {feedbackMarkdown}
                        </pre>
                      </div>
                      <div className="border-border flex justify-end gap-2 border-t p-4">
                        <button
                          onClick={() => {
                            void copyTextToClipboard(feedbackMarkdown);
                          }}
                          className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium transition-colors hover:opacity-90"
                        >
                          Copy to Clipboard
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <div className="hidden" aria-hidden="true">
                  <Settings
                    taterMode={false}
                    onTaterModeChange={() => {}}
                    onIdentityChange={handleIdentityChange}
                    origin={origin}
                    mode="review"
                    aiProviders={aiProviders}
                    gitUser={gitUser}
                    autoUpdateSetting={autoUpdateSetting}
                    updateCheckSetting={updateCheckSetting.setting}
                    agentToolSetting={agentTool.setting}
                    onAgentToolChange={agentTool.save}
                    externalOpen={openSettingsMenu}
                    onExternalClose={() => {
                      setOpenSettingsMenu(false);
                    }}
                    // Local git session where since-base isn't offered (base ref
                    // unresolvable): the Git tab notes that the Git-status preference
                    // can't take effect in THIS repo. PR/workspace/jj sessions say
                    // nothing — the preference isn't about them.
                    sinceBaseUnavailable={
                      !!gitContext &&
                      gitContext.vcsType === "git" &&
                      !prMetadata &&
                      reviewMode !== "workspace" &&
                      !sectionsCapable
                    }
                    // The compact shell renders a session-only unified diff, so the
                    // Display tab hides the Split/Unified control rather than writing
                    // the desktop preference from a phone.
                    isCompactTouchLayout={isCompactTouchLayout}
                  />
                </div>

                {/* Worktree info dialog */}
                {(gitContext?.cwd || agentCwd) && prMetadata && (
                  <ConfirmDialog
                    isOpen={showWorktreeDialog}
                    onClose={() => {
                      setShowWorktreeDialog(false);
                    }}
                    title="Local Worktree"
                    wide
                    message={
                      <div className="space-y-3">
                        <p>
                          This PR is checked out locally so review agents have
                          full file access.
                        </p>
                        <div>
                          <span className="text-muted-foreground/60 text-[10px] font-semibold tracking-wider uppercase">
                            Path
                          </span>
                          <button
                            onClick={() => {
                              void copyTextToClipboard(
                                (agentCwd || gitContext?.cwd)!
                              );
                            }}
                            className="bg-muted/50 border-border/50 text-foreground hover:bg-muted mt-1 w-full cursor-pointer rounded-md border px-3 py-2 text-left font-mono text-xs break-all transition-colors"
                            title="Click to copy"
                          >
                            {agentCwd || gitContext?.cwd}
                          </button>
                        </div>
                        <p className="text-muted-foreground/60 text-xs">
                          Automatically removed when this review session ends.
                        </p>
                      </div>
                    }
                    variant="info"
                  />
                )}

                {/* No annotations dialog */}
                <ConfirmDialog
                  isOpen={showNoAnnotationsDialog}
                  onClose={() => {
                    setShowNoAnnotationsDialog(false);
                  }}
                  title="No Annotations"
                  message="You haven't made any annotations yet. There's nothing to copy."
                  variant="info"
                />

                {/* Compact/touch decision surfaces: the note composer is a dialog
            (never a textarea inside the scrolling header menu popup), the
            discard confirm is the same ConfirmDialog the desktop control
            raises. Desktop popover state lives inside DecisionControl. */}
                {compactComposerItem?.composer && (
                  <DecisionNoteDialog
                    isOpen
                    onClose={() => {
                      setCompactDecisionComposer(null);
                    }}
                    composer={compactComposerItem.composer}
                    draftKey={`decision-dialog:${compactComposerItem.id}`}
                    subtitle={compactComposerItem.subtitle}
                    disabled={busyWithDecision || !!submitted}
                    onSubmit={(note) => {
                      const item = compactComposerItem;
                      setCompactDecisionComposer(null);
                      runReviewDecisionAction(item.id, note);
                    }}
                  />
                )}
                {compactConfirmItem?.confirm && (
                  <ConfirmDialog
                    isOpen
                    onClose={() => {
                      setCompactDecisionConfirm(null);
                    }}
                    onConfirm={() => {
                      const item = compactConfirmItem;
                      setCompactDecisionConfirm(null);
                      runReviewDecisionAction(item.id);
                    }}
                    title={compactConfirmItem.confirm.title}
                    message={compactConfirmItem.confirm.message}
                    confirmText={compactConfirmItem.confirm.confirmText}
                    cancelText="Cancel"
                    variant="warning"
                    showCancel
                  />
                )}

                <ConfirmDialog
                  isOpen={showExitWarning}
                  onClose={() => {
                    setShowExitWarning(false);
                  }}
                  onConfirm={() => {
                    setShowExitWarning(false);
                    handleExit();
                  }}
                  title="Annotations Won't Be Sent"
                  message={
                    <>
                      You have {totalAnnotationCount} annotation
                      {totalAnnotationCount === 1 ? "" : "s"} that will be lost
                      if you close.
                    </>
                  }
                  subMessage="To send your feedback, use Send Feedback instead."
                  confirmText="Close Anyway"
                  cancelText="Cancel"
                  variant="warning"
                  showCancel
                />

                {/* First-use Grid/Clean choice. Its explicit-choice marker is shared
            with the plan editor, so resolving it in either app suppresses it everywhere.
            Second in the dialog chain (guide intro → look-and-feel → review
            setup → edit mode) — the chain dialogs never stack. */}
                <LookAndFeelAnnouncementDialog
                  isOpen={showLookAndFeel && !guideIntroVisible}
                  gridEnabled={gridEnabled}
                  onToggleGrid={(v) => {
                    configStore.set("gridEnabled", v);
                  }}
                  onDismiss={dismissLookAndFeel}
                />

                {/* One-time guided-review intro. First in the dialog chain, ahead of
            the look-and-feel chooser, review setup, and edit-mode
            announcement — the chain dialogs never stack. */}
                {guideIntroVisible && (
                  <GuideIntroDialog
                    isOpen
                    onDismiss={() => {
                      markGuideIntroSeen();
                      setShowGuideIntro(false);
                    }}
                  />
                )}

                {/* One-time Edit Mode (edit-to-suggest) announcement. LAST in the
            dialog chain (guide intro → look-and-feel → edit mode) —
            editModeAnnouncementCanShow gates on every earlier dialog, so the
            chain dialogs never stack. */}
                {editModeIntroVisible && (
                  <EditModeAnnouncementDialog
                    isOpen
                    onEnable={enableEditModeIntro}
                    onDismiss={dismissEditModeIntro}
                  />
                )}

                {/* One-time token hover card announcement. Fourth in the dialog chain
            (guide intro → look-and-feel → edit mode → token hover → terminal
            tools) — tokenHoverAnnouncementCanShow gates on every earlier
            dialog, so the chain dialogs never stack. */}
                {tokenHoverIntroVisible && (
                  <TokenHoverAnnouncementDialog
                    isOpen
                    onDismiss={dismissTokenHoverIntro}
                  />
                )}

                {/* One-time Plannotator TUI + Herdr Annotate announcement. LAST in the
            dialog chain (guide intro → look-and-feel → edit mode → token hover
            → terminal tools) — terminalToolsAnnouncementCanShow gates on every
            earlier dialog, so the chain dialogs never stack. */}
                {terminalToolsIntroVisible && (
                  <TerminalToolsAnnouncementDialog
                    isOpen
                    onDismiss={dismissTerminalToolsIntro}
                  />
                )}

                {/* One-time "Ask this session" announcement. LAST in the dialog chain,
            and never on the same load as the terminal-tools one
            (askSessionAnnouncementPendingThisLoad). */}
                {askSessionIntroVisible && askSessionAgent && (
                  <AskSessionAnnouncementDialog
                    isOpen
                    agent={askSessionAgent}
                    onDismiss={dismissAskSessionIntro}
                  />
                )}

                {/* One-time offer to turn the agent tool on (Pi, OpenCode 2). LAST in
            the dialog chain, never on the same load as another announcement. */}
                {agentToolIntroVisible && agentToolOfferHost && (
                  <AgentToolAnnouncementDialog
                    isOpen
                    host={agentToolOfferHost}
                    onTurnOn={turnOnAgentTool}
                    onDismiss={dismissAgentToolIntro}
                  />
                )}

                {/* One-time PR feedback-destination spotlight. Strictly AFTER the
            first-run dialog chain (guide intro → look-and-feel → edit mode →
            token hover → terminal tools → Ask this session → agent tool offer): it
            only mounts once none of the seven is showing, so it never stacks with them. PR mode only — the
            switcher it points at doesn't render otherwise. */}
                {showDestSpotlight &&
                  !isCompactTouchLayout &&
                  !!prMetadata &&
                  !isLoading &&
                  !showLookAndFeel &&
                  !guideIntroVisible &&
                  !editModeIntroVisible &&
                  !tokenHoverIntroVisible &&
                  !terminalToolsIntroVisible &&
                  !askSessionIntroVisible &&
                  !agentToolIntroVisible && (
                    <DestinationSpotlight
                      targetRef={destToggleRef}
                      platformLabel={platformLabel}
                      mrLabel={mrLabel}
                      compactTouchLayout={isCompactTouchLayout}
                      onDismiss={dismissDestSpotlight}
                    />
                  )}

                {/* Completion overlay - shown after approve/feedback/exit */}
                <CompletionOverlay
                  submitted={submitted}
                  title={
                    submitted === "approved"
                      ? "Changes Approved"
                      : submitted === "exited" && agentClosed
                        ? AGENT_CLOSED_TITLE
                        : submitted === "exited"
                          ? "Session Closed"
                          : "Feedback Sent"
                  }
                  subtitle={
                    submitted === "exited" && agentClosed
                      ? agentClosedSubtitle(
                          agentClosed.unsentAnnotations,
                          "changes"
                        )
                      : submitted === "exited"
                        ? "Review session closed without feedback."
                        : platformMode
                          ? submitted === "approved"
                            ? `Your approval was submitted to ${platformLabel}.`
                            : `Your feedback was submitted to ${platformLabel}.`
                          : submitted === "approved"
                            ? `${getAgentName(origin)} will proceed with the changes.`
                            : `${getAgentName(origin)} will address your review feedback.`
                  }
                  agentLabel={getAgentName(origin)}
                  {...(platformMode && submitted !== "exited"
                    ? {
                        links: platformPostedUrls.map((href) => ({
                          href,
                          label:
                            platformPostedUrls.length > 1
                              ? `View ${href.replace(/^https?:\/\//, "")}`
                              : `View on ${platformLabel}`,
                        })),
                      }
                    : {})}
                />

                {/* GitHub general comment dialog */}
                <ReviewSubmissionDialog
                  isOpen={!!platformCommentDialog}
                  action={platformCommentDialog?.action ?? "comment"}
                  onActionChange={
                    platformCommentDialog?.chooseEvent
                      ? (next) => {
                          setPlatformCommentDialog((prev) =>
                            prev ? { ...prev, action: next } : prev
                          );
                        }
                      : undefined
                  }
                  requestChangesUnavailableReason={
                    requestChangesUnavailableReason
                  }
                  submission={
                    platformCommentDialog?.plan ?? { targets: [], orphans: [] }
                  }
                  generalComment={platformGeneralComment}
                  onGeneralCommentChange={setPlatformGeneralComment}
                  platformOpenPR={platformOpenPR}
                  onPlatformOpenPRChange={(checked) => {
                    setPlatformOpenPR(checked);
                    storage.setItem(
                      "plannotator-platform-open-pr",
                      String(checked)
                    );
                  }}
                  onConfirm={() => {
                    if (!platformCommentDialog) {
                      return;
                    }
                    submitPlatformDialog(
                      platformCommentDialog.action,
                      platformCommentDialog.plan,
                      platformGeneralComment
                    );
                  }}
                  onCancel={() => {
                    setPlatformCommentDialog(null);
                  }}
                  isSubmitting={isPlatformActioning}
                  recoveryPersistsRefresh={platformRecoveryPersistsRefresh}
                  mrLabel={mrLabel}
                  platformLabel={platformLabel}
                />
              </div>

              {/* Tour dialog overlay */}
              <TourDialog
                jobId={tourDialogJobId}
                onClose={() => {
                  setTourDialogJobId(null);
                }}
              />

              {lineAnnotationComposeRequest &&
                (() => {
                  const targetFile = files.find(
                    (file) =>
                      file.path === lineAnnotationComposeRequest.filePath
                  );
                  if (!targetFile) {
                    return null;
                  }
                  return (
                    <ExternalLineAnnotationComposer
                      key={lineAnnotationComposeRequest.id}
                      request={lineAnnotationComposeRequest}
                      file={targetFile}
                      onLineSelection={handleLineSelection}
                      onAddAnnotationForFile={handleAddAnnotationForFile}
                      onEditAnnotation={handleEditAnnotation}
                      aiAvailable={aiAvailable}
                      onAskAIForFile={handleAskAIForFile}
                      isAILoading={aiIsCreatingSession || aiIsStreaming}
                      onViewAIResponse={handleViewAIResponse}
                      aiHistoryMessages={getAIHistoryForFile(targetFile.path)}
                    />
                  );
                })()}

              {/* Dev-only: open a fully-formed demo tour without running the agent.
          Stripped from production builds via import.meta.env.DEV. */}
              {import.meta.env.DEV && (
                <button
                  onClick={() => {
                    setTourDialogJobId(
                      tourDialogJobId === DEMO_TOUR_ID ? null : DEMO_TOUR_ID
                    );
                  }}
                  title="Open the demo tour (dev only). Cmd+Shift+T also works."
                  className="bg-foreground/80 text-background hover:bg-foreground fixed right-3 bottom-3 z-[60] rounded-md px-2.5 py-1 font-mono text-[10px] tracking-wider uppercase shadow-lg transition-colors"
                >
                  {tourDialogJobId === DEMO_TOUR_ID
                    ? "Close tour"
                    : "Demo tour"}
                </button>
              )}

              {/* One instance for the whole app, portaled to <body> so it escapes the
        Dockview panels' overflow and stacking context. */}
              {tokenHoverEnabled && tokenHover.hover && (
                <TokenHoverCard
                  hover={tokenHover.hover}
                  onPointerEnter={tokenHover.onCardEnter}
                  onPointerLeave={tokenHover.onCardLeave}
                  onSelectLocation={handleTokenHoverSelectLocation}
                />
              )}

              <ReviewEndedBanner />
              <ServerSessionReplacedBanner />

              <Toaster
                position="bottom-center"
                toastOptions={{
                  // Sonner aborts a swipe-to-dismiss once any text is selected, so a
                  // mouse drag across selectable toast text never dismisses it.
                  className: "select-none",
                  style: {
                    "--normal-bg": "var(--card)",
                    "--normal-border": "var(--border)",
                    "--normal-text": "var(--foreground)",
                  } as React.CSSProperties,
                }}
              />
            </JobLogsProvider>
          </ReviewStateProvider>
        </ReviewDiscussionsProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
};

export default ReviewApp;
