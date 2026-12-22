import { getSingularPatch, processFile } from "@pierre/diffs";
import type { DiffTokenEventBaseProps } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import type { DiffLineAnnotation } from "@pierre/diffs/react";
import {
  isContentlessBinaryPatch,
  isImagePreviewCandidate,
  isOversizedReviewStubPatch,
} from "@plannotator/shared/diff-paths";
import { CommentPopover } from "@plannotator/ui/components/comment-popover";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { useOverlayViewport } from "@plannotator/ui/hooks/use-overlay-viewport";
import type {
  CodeAnnotation,
  CodeAnnotationType,
  SelectedLineRange,
  DiffAnnotationMetadata,
  TokenAnnotationMeta,
  ConventionalLabel,
  ConventionalDecoration,
} from "@plannotator/ui/types";
import { storage } from "@plannotator/ui/utils/storage";
import React, {
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useState,
} from "react";

import type { AIChatEntry } from "../hooks/use-ai-chat";
import { useFileContents } from "../hooks/use-file-contents";
import type { ReviewFileContents } from "../hooks/use-file-contents";
import {
  fileViewOfRendered,
  renderedViewOf,
} from "../hooks/use-markdown-preview";
import type { MarkdownPreviewView } from "../hooks/use-markdown-preview";
import { useOnLayoutChange, useOnChange } from "../hooks/use-on-change";
import { usePierreTheme } from "../hooks/use-pierre-theme";
import {
  useDiscussionAnnotations,
  useReviewDiscussions,
} from "../hooks/use-review-discussions";
import type { AnnotationScrollTarget } from "../types";
import { lineAnnotationMetadata } from "../utils/annotation-display";
import { inlineAnnotationLine } from "../utils/annotation-range";
import {
  isFileScopedAnnotation,
  lineRangeForAnnotation,
} from "../utils/annotation-scope";
import { buildCodeNavRequest } from "../utils/build-code-nav-request";
import { detectLanguage } from "../utils/detect-language";
import {
  getLineNumberFromNode,
  getSideFromNode,
  getDiffSelection,
} from "../utils/diff-selection";
import { hashString } from "../utils/hash-string";
import { MAX_HIGHLIGHT_LINES } from "../utils/highlight-worker";
import { decorateLargeDiffTokens } from "../utils/large-diff-tokens";
import { resolveLineSelectionBehavior } from "../utils/line-selection-behavior";
import type { LineSelectionSource } from "../utils/line-selection-behavior";
import {
  markdownPreviewSourcePath,
  markdownViewsFor,
  resolveMarkdownView,
} from "../utils/markdown-preview";
import type { MarkdownFileView } from "../utils/markdown-preview";
import { decorateMethodContext } from "../utils/method-context";
import { isContentConsistentWithPatch } from "../utils/patch-consistency";
import { diffKey } from "../utils/patch-files";
import type { ReviewSearchMatch } from "../utils/review-search";
import {
  applySearchHighlights,
  applyItemSearchHighlights,
  clearSearchHighlights,
  getSearchRoots,
  retryScrollToSearchMatch,
  swapActiveSearchHighlight,
} from "../utils/review-search-highlight";
import { noop, customStyle, defined, hasText, textOr } from "../utils/values";
import { useWorkerPoolThemeSync } from "../worker-pool";
import { BinaryFileNotice } from "./binary-file-notice";
import { DiffHScrollbar } from "./diff-h-scrollbar";
import { FileCommentBanner } from "./file-comment-banner";
import { FileHeader } from "./file-header";
import { ImageDiffPreview } from "./image-diff-preview";
import { InlineAIMarker } from "./inline-ai-marker";
import { InlineAnnotation } from "./inline-annotation";
import { MarkdownViewMenu } from "./markdown-view-menu";
import { OversizedFileNotice } from "./oversized-file-notice";
import { ToolbarHost } from "./toolbar-host";
import type { ToolbarHostHandle } from "./toolbar-host";
// Lazy: the rendered views bring the text highlighter (which needs a DOM at
// import), so it loads the first time a file is shown as Changes or Read.
// (The single-file build inlines the chunk; no diagram engine is in it:
// diagram fences render as code.)
const MarkdownFilePreview = React.lazy(async () => {
  const { MarkdownFilePreview: Component } =
    await import("./markdown-file-preview");
  return { default: Component };
});

interface PierreDiffContentProps {
  onRendered: (node: HTMLElement) => void;
  filePath: string;
  fileDiff: ReturnType<typeof getSingularPatch>;
  pierreTheme: {
    type: "dark" | "light";
    css: string;
    syntaxTheme?: { dark: string; light: string };
  };
  diffStyle: "split" | "unified";
  diffOverflow?: "scroll" | "wrap" | undefined;
  diffIndicators?: "bars" | "classic" | "none" | undefined;
  lineDiffType?: "word-alt" | "word" | "char" | "none" | undefined;
  disableLineNumbers?: boolean | undefined;
  disableBackground?: boolean | undefined;
  expandUnchanged?: boolean | undefined;
  mergedAnnotations: DiffLineAnnotation<DiffAnnotationMetadata>[];
  pendingSelection: SelectedLineRange | null;
  onLineSelectionEnd: (range: SelectedLineRange | null) => void;
  /** In-flight selection deltas. Only wired when Pierre needs the host to
   *  repaint (see the options block below); undefined leaves the option off
   *  the object entirely. */
  onLineSelectionChange?:
    | ((range: SelectedLineRange | null) => void)
    | undefined;
  onGutterUtilityClick: (range: SelectedLineRange) => void;
  renderAnnotation: (annotation: {
    side: string;
    lineNumber: number;
    metadata?: DiffAnnotationMetadata;
  }) => React.ReactNode;
  onTokenClick?:
    | ((props: DiffTokenEventBaseProps, event: MouseEvent) => void)
    | undefined;
  onTokenEnter?:
    | ((props: DiffTokenEventBaseProps, event: PointerEvent) => void)
    | undefined;
  onTokenLeave?:
    | ((props: DiffTokenEventBaseProps, event: PointerEvent) => void)
    | undefined;
}

const PierreDiffContent = React.memo(
  ({
    onRendered,
    filePath,
    fileDiff,
    pierreTheme,
    diffStyle,
    diffOverflow,
    diffIndicators,
    lineDiffType,
    disableLineNumbers,
    disableBackground,
    expandUnchanged,
    mergedAnnotations,
    pendingSelection,
    onLineSelectionEnd,
    onLineSelectionChange,
    onGutterUtilityClick,
    renderAnnotation,
    onTokenClick,
    onTokenEnter,
    onTokenLeave,
  }: PierreDiffContentProps) => (
    <FileDiff
      key={filePath}
      fileDiff={fileDiff}
      options={{
        themeType: pierreTheme.type,
        unsafeCSS: pierreTheme.css,
        tokenizeMaxLength: MAX_HIGHLIGHT_LINES,
        ...(pierreTheme.syntaxTheme && { theme: pierreTheme.syntaxTheme }),
        // We render our own FileHeader above this view; suppress Pierre's
        // built-in header (and its file-status symbol) so it doesn't double up.
        disableFileHeader: true,
        diffStyle,
        ...(diffOverflow === undefined ? {} : { overflow: diffOverflow }),
        ...(diffIndicators === undefined ? {} : { diffIndicators }),
        ...(lineDiffType === undefined ? {} : { lineDiffType }),
        ...(disableLineNumbers === undefined ? {} : { disableLineNumbers }),
        ...(disableBackground === undefined ? {} : { disableBackground }),
        ...(expandUnchanged === undefined ? {} : { expandUnchanged }),
        hunkSeparators: "line-info",
        onPostRender: (node, instance, phase) => {
          if (phase !== "unmount") {
            decorateLargeDiffTokens(node, fileDiff);
            decorateMethodContext(node, instance);
            onRendered(node);
          }
        },
        enableLineSelection: true,
        enableGutterUtility: true,
        onGutterUtilityClick: (range) => {
          onGutterUtilityClick({ ...range, side: range.side ?? "additions" });
        },
        onLineSelectionEnd: (range) => {
          onLineSelectionEnd(
            range ? { ...range, side: range.side ?? "additions" } : null
          );
        },
        // A defined `selectedLines` prop puts Pierre in controlled-selection
        // mode, where `InteractionManager.updateSelection` only stores a
        // proposed range and leaves the painted highlight to whatever the host
        // hands back. Without a change handler a second drag therefore never
        // repaints. Spread conditionally so surfaces that don't need it keep an
        // options object with no such key at all.
        ...(onLineSelectionChange
          ? {
              onLineSelectionChange: (
                range: {
                  start: number;
                  end: number;
                  side?: "deletions" | "additions";
                  endSide?: "deletions" | "additions";
                } | null
              ) => {
                onLineSelectionChange(
                  range ? { ...range, side: range.side ?? "additions" } : null
                );
              },
            }
          : {}),
        // Pierre's renderer-options builder drops onToken* before it evaluates
        // shouldUseTokenTransformer, so passing the handlers alone never wraps
        // tokens (no data-char) and code-nav/token events never fire. Enable
        // the token transformer explicitly.
        useTokenTransformer: true,
        ...(onTokenClick === undefined ? {} : { onTokenClick }),
        ...(onTokenEnter === undefined ? {} : { onTokenEnter }),
        ...(onTokenLeave === undefined ? {} : { onTokenLeave }),
      }}
      lineAnnotations={mergedAnnotations}
      selectedLines={pendingSelection}
      renderAnnotation={renderAnnotation}
    />
  ),
  (prev, next) =>
    (
      [
        "onRendered",
        "filePath",
        "fileDiff",
        "diffStyle",
        "diffOverflow",
        "diffIndicators",
        "lineDiffType",
        "disableLineNumbers",
        "disableBackground",
        "expandUnchanged",
        "mergedAnnotations",
        "pendingSelection",
        "onLineSelectionEnd",
        "onLineSelectionChange",
        "onGutterUtilityClick",
        "renderAnnotation",
        "onTokenClick",
        "onTokenEnter",
        "onTokenLeave",
      ] as const
    ).every((key) => prev[key] === next[key]) &&
    prev.pierreTheme.type === next.pierreTheme.type &&
    prev.pierreTheme.css === next.pierreTheme.css &&
    prev.pierreTheme.syntaxTheme?.dark === next.pierreTheme.syntaxTheme?.dark &&
    prev.pierreTheme.syntaxTheme?.light === next.pierreTheme.syntaxTheme?.light
);
PierreDiffContent.displayName = "PierreDiffContent";

interface DiffViewerProps {
  patch: string;
  /** Which of the review's diffs of this file it is, when several commits change it. */
  fileOccurrence?: number | undefined;
  filePath: string;
  /** References already loads this snapshot before choosing the jump target. */
  fileContents?: ReviewFileContents | null | undefined;
  oldPath?: string | undefined;
  /** Change type for the header icon + rename display. */
  status?: import("../types").DiffFileStatus | undefined;
  /** Base branch override used for file-content lookups (branch / merge-base modes only). */
  reviewBase?: string | undefined;
  /** False when there is no source behind the diff to expand into (static
   *  patch review): skip the /api/file-content fetch entirely rather than
   *  firing a request the server answers 400. Absent means available. */
  contextExpansionAvailable?: boolean | undefined;
  /** Opaque diff snapshot used to reject mutable file-content lookups from another view. */
  reviewSnapshotId?: string | undefined;
  /** Server advertised `imagePreviewSupported`: a hunkless image chunk renders
   *  as a Before/After preview instead of the binary notice. Absent = off. */
  imagePreviewAvailable?: boolean | undefined;
  /** Snapshot the image preview binds its requests to (set in PR mode too,
   *  where `reviewSnapshotId` is not). Falls back to `reviewSnapshotId`. */
  imageSnapshotId?: string | undefined;
  /** Current PR url + diff scope — used to namespace file-comment drafts so they don't leak across in-place PR switches. */
  prUrl?: string | undefined;
  prDiffScope?: string | undefined;
  isFocused?: boolean | undefined;
  diffStyle: "split" | "unified";
  diffOverflow?: "scroll" | "wrap" | undefined;
  diffIndicators?: "bars" | "classic" | "none" | undefined;
  lineDiffType?: "word-alt" | "word" | "char" | "none" | undefined;
  disableLineNumbers?: boolean | undefined;
  disableBackground?: boolean | undefined;
  expandUnchanged?: boolean | undefined;
  fontFamily?: string | undefined;
  fontSize?: string | undefined;
  annotations: CodeAnnotation[];
  selectedAnnotationId: string | null;
  scrollTargetAnnotation: AnnotationScrollTarget | null;
  pendingSelection: SelectedLineRange | null;
  /** Compact coarse-pointer shell. Keeps range selection separate from writing. */
  compactTouchLayout?: boolean | undefined;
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
  onAddFileComment: (text: string) => void;
  onEditAnnotation: (
    id: string,
    text?: string,
    suggestedCode?: string,
    originalCode?: string,
    conventionalLabel?: ConventionalLabel | null,
    decorations?: ConventionalDecoration[]
  ) => void;
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  isViewed?: boolean | undefined;
  onToggleViewed?: (() => void) | undefined;
  /** Chrome preference (#1277): false hides the header Viewed button; the `V`
   *  shortcut and viewed state are unaffected. */
  showViewedControls?: boolean | undefined;
  /** Marked `linguist-generated` in `.gitattributes` (#1317) — shows the
   * header "generated" tag. The single-file surface never collapses for it:
   * opening a file as its own tab is already an explicit request to see it. */
  isGenerated?: boolean | undefined;
  collapsed?: boolean | undefined;
  onToggleCollapsed?: (() => void) | undefined;
  isStaged?: boolean | undefined;
  isStaging?: boolean | undefined;
  onStage?: (() => void) | undefined;
  canStage?: boolean | undefined;
  /** Same preference for the header Git Add button (`A` shortcut still works). */
  showStageControls?: boolean | undefined;
  stageError?: string | null | undefined;
  searchQuery?: string | undefined;
  searchMatches?: ReviewSearchMatch[] | undefined;
  activeSearchMatchId?: string | null | undefined;
  activeSearchMatch?: ReviewSearchMatch | null | undefined;
  // AI props
  aiAvailable?: boolean | undefined;
  onAskAI?:
    | ((question: string) => undefined | Promise<boolean | undefined>)
    | undefined;
  isAILoading?: boolean | undefined;
  onViewAIResponse?: ((questionId?: string) => void) | undefined;
  aiMessages?: AIChatEntry[] | undefined;
  onClickAIMarker?: ((questionId: string) => void) | undefined;
  /** AI messages overlapping the current pending selection */
  aiHistoryMessages?: AIChatEntry[] | undefined;
  // Code navigation
  onCodeNavRequest?:
    | ((request: import("@plannotator/shared/code-nav").CodeNavRequest) => void)
    | undefined;
  /**
   * Token hover cards. Absent (the default) means the feature is not wired at
   * all. Deliberately raw: the view reports the token event and its file, and
   * the caller decides what a hoverable symbol is. Stitching a fragmented
   * identifier is app-only work, and this component is also compiled into the
   * read-only portable guide viewer, which passes neither handler.
   */
  onTokenHoverEnter?:
    | ((props: DiffTokenEventBaseProps, filePath: string) => void)
    | undefined;
  onTokenHoverLeave?: (() => void) | undefined;
  /** Every file path in this review. A link in the Markdown preview to one of
   *  them opens it; any other local link renders inert. */
  reviewFilePaths?: ReadonlySet<string> | undefined;
  /** Open another file of this review (a link in the Markdown preview). */
  onOpenReviewFile?: ((filePath: string) => void) | undefined;
  /**
   * A Markdown file's view (Source / Changes / Read) when the host owns it
   * (review state: per-file choices and the remembered starting view).
   * `how` says whether the person picked it (the header menu) or navigation
   * needed it (a search hit, a comment that lives in another view). Absent:
   * the viewer keeps its own view. `markdownPreviewSupported: false` hides
   * the control.
   */
  markdownView?: MarkdownFileView | undefined;
  onMarkdownViewChange?:
    | ((view: MarkdownFileView, how: "chosen" | "shown") => void)
    | undefined;
  markdownPreviewSupported?: boolean | undefined;
  /** Set while the file's view cannot change (All files holds it in an edit session). */
  markdownViewDisabledReason?: string | null | undefined;
}

/** Shown while the preview's code loads (it is split from the diff view). */
const MarkdownPreviewPending: React.FC = () => (
  <div
    className="min-h-full px-4 py-4 sm:px-6"
    data-markdown-preview=""
    data-markdown-preview-view="pending"
  >
    <output
      data-markdown-preview-state="loading"
      className="border-border/60 bg-muted/20 text-muted-foreground mx-auto max-w-3xl rounded-md border p-4 text-sm"
    >
      Loading the full Markdown file…
    </output>
  </div>
);

const emptyAiHistoryMessages: never[] = [];
const emptyAiMessages: never[] = [];
const emptySearchMatches: never[] = [];
const getDiffViewerDefaults = ({
  imagePreviewAvailable = false,
  contextExpansionAvailable = true,
  isFocused = false,
  diffIndicators = "bars",
  compactTouchLayout = false,
  isViewed = false,
  showViewedControls = true,
  isGenerated = false,
  collapsed = false,
  isStaged = false,
  isStaging = false,
  canStage = false,
  showStageControls = true,
  searchQuery = "",
  searchMatches = emptySearchMatches,
  activeSearchMatchId = null,
}: DiffViewerProps) => ({
  imagePreviewAvailable,
  contextExpansionAvailable,
  isFocused,
  diffIndicators,
  compactTouchLayout,
  isViewed,
  showViewedControls,
  isGenerated,
  collapsed,
  isStaged,
  isStaging,
  canStage,
  showStageControls,
  searchQuery,
  searchMatches,
  activeSearchMatchId,
});

export const DiffViewer: React.FC<DiffViewerProps> = (viewProps) => {
  const {
    patch,
    fileOccurrence,
    filePath,
    fileContents: suppliedFileContents,
    oldPath,
    status,
    reviewBase,
    reviewSnapshotId,
    imageSnapshotId,
    prUrl,
    prDiffScope,
    diffStyle,
    diffOverflow,
    lineDiffType,
    disableLineNumbers,
    disableBackground,
    expandUnchanged,
    fontFamily,
    fontSize,
    annotations: reviewAnnotations,
    selectedAnnotationId,
    scrollTargetAnnotation,
    pendingSelection,
    onLineSelection,
    onAddAnnotation,
    onAddFileComment,
    onEditAnnotation,
    onSelectAnnotation,
    onDeleteAnnotation,
    onToggleViewed,
    onToggleCollapsed,
    onStage,
    stageError,
    activeSearchMatch = null,
    aiAvailable = false,
    onAskAI,
    isAILoading = false,
    onViewAIResponse,
    aiMessages = emptyAiMessages,
    onClickAIMarker,
    aiHistoryMessages = emptyAiHistoryMessages,
    onCodeNavRequest,
    onTokenHoverEnter,
    onTokenHoverLeave,
    reviewFilePaths,
    onOpenReviewFile,
    markdownView: markdownViewProp,
    onMarkdownViewChange,
    markdownPreviewSupported = true,
    markdownViewDisabledReason = null,
  } = viewProps;
  const {
    imagePreviewAvailable,
    contextExpansionAvailable,
    isFocused,
    diffIndicators,
    compactTouchLayout,
    isViewed,
    showViewedControls,
    isGenerated,
    collapsed,
    isStaged,
    isStaging,
    canStage,
    showStageControls,
    searchQuery,
    searchMatches,
    activeSearchMatchId,
  } = useMemo(() => getDiffViewerDefaults(viewProps), [viewProps]);
  const getPierreThemeOptions = (): Parameters<typeof usePierreTheme>[0] => ({
    ...(fontFamily === undefined ? {} : { fontFamily }),
    ...(fontSize === undefined ? {} : { fontSize }),
    compactTouchLayout,
  });
  const pierreTheme = usePierreTheme(getPierreThemeOptions());
  // Worker-pool highlighting: keep the pool's theme pair in step with the UI
  // theme. (No mount gating here — the single-file panel renders one diff;
  // a main-thread fallback frame at startup is invisible.)
  useWorkerPoolThemeSync(pierreTheme.syntaxTheme);
  const annotations = useDiscussionAnnotations(
    reviewAnnotations,
    filePath,
    fileOccurrence
  );
  const discussions = useReviewDiscussions();
  // containerRef must point at the actual scrolling element (the
  // OverlayScrollbars viewport), not the OverlayScrollArea host. `viewport`
  // is state so effects re-run once the library has mounted the viewport.
  const {
    ref: containerRef,
    viewport,
    onViewportReady,
  } = useOverlayViewport<HTMLDivElement>();
  const splitSurfaceRef = useRef<HTMLDivElement>(null);
  const diffContentRef = useRef<HTMLDivElement>(null);
  const [fileCommentAnchor, setFileCommentAnchor] =
    useState<HTMLElement | null>(null);

  // Resizable split pane — only applies when Pierre renders a two-column grid
  // (files with both additions and deletions). Add-only or delete-only files
  // render as a single column even in split mode.
  const isSplitLayout = useMemo(() => {
    if (diffStyle !== "split") {
      return false;
    }
    let hasAdd = false;
    let hasDel = false;
    for (const line of patch.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) {
        hasAdd = true;
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        hasDel = true;
      }
      if (hasAdd && hasDel) {
        return true;
      }
    }
    return false;
  }, [patch, diffStyle]);

  const [splitRatio, setSplitRatio] = useState(() => {
    const saved = storage.getItem("review-split-ratio");
    const n = hasText(saved) ? Number(saved) : Number.NaN;
    return !Number.isNaN(n) && n >= 0.2 && n <= 0.8 ? n : 0.5;
  });
  const splitRatioRef = useRef(splitRatio);
  useLayoutEffect(() => {
    splitRatioRef.current = splitRatio;
  });
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const handleSplitDragStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    if (!splitSurfaceRef.current) {
      return;
    }
    setIsDraggingSplit(true);

    const onMove = (moveEvent: PointerEvent) => {
      const rect = splitSurfaceRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) {
        return;
      }
      const ratio = (moveEvent.clientX - rect.left) / rect.width;
      setSplitRatio(Math.min(0.8, Math.max(0.2, ratio)));
    };

    const onUp = () => {
      setIsDraggingSplit(false);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      storage.setItem("review-split-ratio", String(splitRatioRef.current));
    };

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  }, []);

  const resetSplitRatio = useCallback(() => {
    setSplitRatio(0.5);
    storage.setItem("review-split-ratio", "0.5");
  }, []);

  const toolbarHostRef = useRef<ToolbarHostHandle>(null);

  // Parse patch into FileDiffMetadata for @pierre/diffs FileDiff component.
  //
  // Pinned to @pierre/diffs 1.3.2: `FileDiff.render` DEFAULTS an unset
  // `fileDiff.cacheKey` to the file's NAME (`prevName:name` for renames), and
  // `areDiffTargetsEqual` — the only identity check its render/highlight
  // caches make — compares nothing but that key. Two different diffs of the
  // same path therefore look IDENTICAL to Pierre, and the second one is
  // silently served the first one's cached render.
  //
  // This FileDiff instance survives (`key={filePath}`) across both the
  // partial -> full-content swap below AND diff-type / base / whitespace
  // switches, so every diff object handed to it must mint its own
  // content-derived key. Hash, not `patch.length`: the worker highlight cache
  // is a singleton that outlives remounts, so a same-length different-content
  // patch must not collide either. See AllFilesCodeView, which mints the same
  // shape of key for the all-files surface (which is why that surface was
  // never affected by this bug).
  const fileDiff = useMemo(() => {
    const parsed = getSingularPatch(patch);
    parsed.cacheKey = `${filePath}#${hashString(patch)}`;
    return parsed;
  }, [patch, filePath]);

  // Fetch full file contents for expandable context (and the Markdown preview)
  const getFileContentsOptions = (): Parameters<typeof useFileContents>[0] => ({
    filePath,
    ...(oldPath === undefined ? {} : { oldPath }),
    ...(reviewBase === undefined ? {} : { reviewBase }),
    ...(reviewSnapshotId === undefined ? {} : { reviewSnapshotId }),
    enabled: contextExpansionAvailable && suppliedFileContents === undefined,
  });
  const fileContentsResult = useFileContents(getFileContentsOptions());
  const fileContents =
    suppliedFileContents === undefined
      ? fileContentsResult.fileContents
      : suppliedFileContents;
  // The document the preview shows: the new file, or the old one for a
  // deletion. Null when that path is not Markdown (incl. a rename away from
  // Markdown), so no preview is offered.
  const markdownSourcePath = markdownPreviewSourcePath(
    filePath,
    oldPath,
    status
  );
  // A static patch has no full file behind it, so the preview could never
  // show anything: no toggle at all.
  const resolveCanPreviewMarkdown = () =>
    markdownPreviewSupported &&
    contextExpansionAvailable &&
    markdownSourcePath !== null;
  const canPreviewMarkdown = resolveCanPreviewMarkdown();
  const markdownViews = useMemo(
    () =>
      markdownViewsFor({
        ...(status === undefined ? {} : { status }),
        patch,
      }),
    [status, patch]
  );
  const [localMarkdownView, setLocalMarkdownView] = useState<{
    path: string;
    view: MarkdownFileView;
  } | null>(null);
  const viewControlled = markdownViewProp !== undefined;
  const markdownView: MarkdownFileView = canPreviewMarkdown
    ? resolveMarkdownView(
        (() => {
          if (viewControlled) {
            return markdownViewProp;
          }

          if (localMarkdownView?.path === filePath) {
            return localMarkdownView.view;
          }

          return "source";
        })(),
        markdownViews
      )
    : "source";
  const markdownPreviewEnabled = markdownView !== "source";
  const setMarkdownView = useCallback(
    (view: MarkdownFileView, how: "chosen" | "shown") => {
      if (viewControlled) {
        onMarkdownViewChange?.(view, how);
      } else {
        setLocalMarkdownView({ path: filePath, view });
      }
    },
    [viewControlled, onMarkdownViewChange, filePath]
  );
  const setMarkdownPreview = useCallback(
    (on: boolean, rendered: MarkdownPreviewView = "diff") => {
      setMarkdownView(on ? fileViewOfRendered(rendered) : "source", "shown");
    },
    [setMarkdownView]
  );

  // Re-parse the patch with full file contents so hunk indices are computed
  // against the complete file (isPartial: false), enabling expansion.
  const augmentedDiff = useMemo(() => {
    if (
      !fileContents ||
      fileContents.forPath !== filePath ||
      ((fileContents.old === null || fileContents.old === undefined) &&
        (fileContents.new === null || fileContents.new === undefined))
    ) {
      return fileDiff;
    }
    // Stale-content guard (same as AllFilesCodeView): the file may have
    // changed on disk since the diff was captured — augmenting with contents
    // that don't reconcile with the patch breaks Pierre's line math. Fall back
    // to the raw patch for this file.
    if (
      !isContentConsistentWithPatch(patch, fileContents.old, fileContents.new)
    ) {
      console.warn(
        `DiffViewer: skipping full-content expansion for ${filePath} — file changed since the diff was captured`
      );
      return fileDiff;
    }
    try {
      const result = processFile(patch, {
        ...(fileContents.old === null || fileContents.old === undefined
          ? {}
          : {
              oldFile: {
                name: textOr(oldPath, filePath),
                contents: fileContents.old,
              },
            }),
        ...(fileContents.new === null || fileContents.new === undefined
          ? {}
          : { newFile: { name: filePath, contents: fileContents.new } }),
      });
      if (!result || result.isPartial) {
        return fileDiff;
      }
      // A DIFFERENT key from the partial diff above (`#full`), still derived
      // from the patch content so it also changes across diff-type / base
      // switches. Without it Pierre keeps painting the partial render forever:
      // gap bars with no chevrons and dead expansion clicks, at every file
      // size. (See the cacheKey note on `fileDiff`.)
      result.cacheKey = `${filePath}#full#${hashString(patch)}`;
      return result;
    } catch {
      return fileDiff;
    }
  }, [patch, filePath, oldPath, fileContents, fileDiff]);

  const chooseMarkdownView = useCallback(
    (view: MarkdownFileView) => {
      // The line selection and its composer live in the diff a rendered view
      // replaces; drop them rather than leave a selection nothing shows.
      if (view !== "source" && !markdownPreviewEnabled) {
        onLineSelection(null);
      }
      setMarkdownView(view, "chosen");
    },
    [markdownPreviewEnabled, onLineSelection, setMarkdownView]
  );

  // Turned on from elsewhere (`P`, another file's choice it follows): the
  // line selection lives in the diff the preview replaces.
  const previewSelectionClearRef = useRef({
    isFocused,
    onLineSelection,
    pendingSelection,
  });
  useLayoutEffect(() => {
    previewSelectionClearRef.current = {
      isFocused,
      onLineSelection,
      pendingSelection,
    };
  });
  const wasPreviewEnabledRef = useRef(markdownPreviewEnabled);
  useEffect(() => {
    const { current } = previewSelectionClearRef;
    if (
      markdownPreviewEnabled &&
      !wasPreviewEnabledRef.current &&
      current.pendingSelection &&
      current.isFocused
    ) {
      current.onLineSelection(null);
    }
    wasPreviewEnabledRef.current = markdownPreviewEnabled;
  }, [markdownPreviewEnabled]);

  // Navigation that targets diff lines (a search hit, a semantic-diff / AI
  // "scroll to lines", a requested line selection) switches the file back to
  // the diff first; the effects below then run against the mounted diff.
  // Only a CHANGE counts, so turning the preview on while a selection or
  // match is already active does not bounce straight back.
  const prevPendingSelectionRef = useRef(pendingSelection);
  const prevActiveSearchMatchIdRef = useRef(activeSearchMatch?.id ?? null);
  useEffect(() => {
    const matchId = activeSearchMatch?.id ?? null;
    const selectionChanged =
      pendingSelection !== prevPendingSelectionRef.current;
    const searchChanged = matchId !== prevActiveSearchMatchIdRef.current;
    prevPendingSelectionRef.current = pendingSelection;
    prevActiveSearchMatchIdRef.current = matchId;
    if (!markdownPreviewEnabled) {
      return;
    }
    if (
      (selectionChanged && pendingSelection && isFocused) ||
      (searchChanged && hasText(matchId))
    ) {
      setMarkdownPreview(false);
    }
  }, [
    pendingSelection,
    activeSearchMatch,
    markdownPreviewEnabled,
    isFocused,
    setMarkdownPreview,
  ]);

  const previousScrollFilePathRef = useRef(filePath);
  useOnLayoutChange(
    useMemo(
      () => [filePath, viewport, containerRef],
      [filePath, viewport, containerRef]
    ),
    () => {
      if (previousScrollFilePathRef.current === filePath) {
        return;
      }
      // A new file should start from the top-left of the diff viewport.
      // Only advance the tracking ref once the scroll actually executed —
      // otherwise a file switch landing before the OverlayScrollbars viewport
      // has attached would leave the viewport stale on old content.
      if (!containerRef.current) {
        return;
      }
      containerRef.current.scrollTo({ top: 0, left: 0, behavior: "auto" });
      previousScrollFilePathRef.current = filePath;
    }
  );

  // Clear pending selection when file changes
  const prevFilePathRef = useRef(filePath);
  useEffect(() => {
    if (prevFilePathRef.current !== filePath) {
      prevFilePathRef.current = filePath;
      onLineSelection(null);
    }
  }, [filePath, onLineSelection]);

  // Safari scroll-position guardian. Safari has a compositor bug where
  // scrollTop resets to 0 (sometimes multiple times in quick succession)
  // when momentum-scrolling ends inside a container whose child is a
  // web-component shadow DOM (@pierre/diffs `<diffs-container>`). The reset
  // bypasses JavaScript entirely — no scrollTo / scrollTop setter fires.
  // Detect the bogus resets and restore the last known good position.
  // Only active in WebKit — Chrome / Firefox / Edge are unaffected.
  //
  // filePath is in the dep array so the guardian resets when the user
  // switches files (the file-switch useLayoutEffect legitimately scrolls
  // to 0 — without resetting here the guardian would fight it).
  useOnChange(
    useMemo(() => [viewport, filePath], [viewport, filePath]),
    () => {
      if (!viewport) {
        return noop;
      }
      const ua = navigator.userAgent;
      // WKWebView embeds omit Safari from their user agent.
      const isWebKit = ua.includes("AppleWebKit") && !ua.includes("Chrome");
      if (!isWebKit) {
        return noop;
      }

      let lastGoodST = 0;

      const onScroll = () => {
        const st = viewport.scrollTop;
        if (st > 0) {
          lastGoodST = st;
        } else if (lastGoodST > 200) {
          // scrollTop jumped from a distant position to 0 — Safari compositor bug.
          // A legitimate scroll-to-top always has intermediate events that bring
          // lastGoodST down to a small value before reaching 0. A jump from >200
          // to 0 in a single event can only be the bug. Restore synchronously so
          // the browser never paints the wrong frame.
          viewport.scrollTop = lastGoodST;
        } else {
          // Near the top already (lastGoodST ≤ 200) — legitimate scroll to top
          lastGoodST = 0;
        }
      };

      viewport.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        viewport.removeEventListener("scroll", onScroll);
      };
    }
  );

  // Scroll to a comment ONLY on sidebar navigation (scrollTargetAnnotation),
  // never on a bare in-diff selection — clicking a comment must not move the
  // viewport. Keyed on the token so re-clicking the same sidebar row re-centers.
  // A line comment in a file shown as a Markdown preview switches back to the
  // diff first (this effect runs again once it is mounted); a file comment
  // shows above the preview too, so it scrolls in place.
  const annotationsRef = useRef(annotations);
  useLayoutEffect(() => {
    annotationsRef.current = annotations;
  });
  const handledScrollTargetRef = useRef<AnnotationScrollTarget | null>(null);
  useOnChange(
    useMemo(
      () => [
        scrollTargetAnnotation,
        viewport,
        markdownPreviewEnabled,
        containerRef,
        canPreviewMarkdown,
        setMarkdownPreview,
      ],
      [
        scrollTargetAnnotation,
        viewport,
        markdownPreviewEnabled,
        containerRef,
        canPreviewMarkdown,
        setMarkdownPreview,
      ]
    ),
    () => {
      if (!scrollTargetAnnotation || !containerRef.current) {
        return noop;
      }
      if (handledScrollTargetRef.current === scrollTargetAnnotation) {
        return noop;
      }
      const targetId = scrollTargetAnnotation.id;

      const target = annotationsRef.current.find((ann) => ann.id === targetId);
      if (target?.markdownPreview) {
        // A comment made in the preview lives there: show the preview, whose
        // highlighter scrolls to the selected comment.
        if (!markdownPreviewEnabled && canPreviewMarkdown) {
          setMarkdownPreview(true, target.markdownPreview.view);
          return noop;
        }
        if (markdownPreviewEnabled) {
          handledScrollTargetRef.current = scrollTargetAnnotation;
          return noop;
        }
      }
      if (markdownPreviewEnabled) {
        if (!target) {
          return noop;
          // another file's comment
        }
        if (!isFileScopedAnnotation(target)) {
          setMarkdownPreview(false);
          return noop;
        }
      }
      handledScrollTargetRef.current = scrollTargetAnnotation;

      // The diff may still be rendering (just switched back from the preview):
      // retry for a moment before giving up.
      let attempts = 0;
      let timeoutId: ReturnType<typeof setTimeout>;
      const tryScroll = () => {
        const annotationEl = containerRef.current?.querySelector(
          `[data-annotation-id="${targetId}"]`
        );
        if (annotationEl) {
          annotationEl.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        attempts += 1;
        if (attempts < 20) {
          timeoutId = setTimeout(tryScroll, 100);
        }
      };
      timeoutId = setTimeout(tryScroll, 100);

      return () => {
        clearTimeout(timeoutId);
      };
    }
  );

  const searchStateRef = useRef({
    searchQuery,
    searchMatches,
    activeSearchMatchId,
  });
  useLayoutEffect(() => {
    searchStateRef.current = {
      searchQuery,
      searchMatches,
      activeSearchMatchId,
    };
  });
  const handleDiffRendered = useCallback((node: HTMLElement) => {
    // Pierre can replace rows after React effects, including when syntax highlighting finishes.
    const search = searchStateRef.current;
    applyItemSearchHighlights(
      node,
      search.searchQuery,
      search.searchMatches,
      search.activeSearchMatchId
    );
  }, []);

  // Apply search highlights to diff lines (including inside shadow DOM).
  // The query is already debounced upstream (useReviewSearch), so this runs synchronously.
  // activeSearchMatchId is NOT in deps — the swap effect handles that with O(1) updates.
  useOnChange(
    useMemo(
      () => [
        searchQuery,
        searchMatches,
        filePath,
        diffStyle,
        diffOverflow,
        diffIndicators,
        lineDiffType,
        disableLineNumbers,
        disableBackground,
        expandUnchanged,
        augmentedDiff,
        viewport,
        markdownPreviewEnabled,
        containerRef,
      ],
      [
        searchQuery,
        searchMatches,
        filePath,
        diffStyle,
        diffOverflow,
        diffIndicators,
        lineDiffType,
        disableLineNumbers,
        disableBackground,
        expandUnchanged,
        augmentedDiff,
        viewport,
        markdownPreviewEnabled,
        containerRef,
      ]
    ),
    () => {
      if (!containerRef.current || markdownPreviewEnabled) {
        return;
      }

      const query = searchQuery;
      const matches = searchMatches;

      if (!query.trim() || matches.length === 0) {
        const roots = getSearchRoots(containerRef.current);
        for (const root of roots) {
          clearSearchHighlights(root);
        }
        return;
      }

      const roots = getSearchRoots(containerRef.current);
      for (const root of roots) {
        applySearchHighlights(
          root,
          query,
          matches,
          searchStateRef.current.activeSearchMatchId
        );
      }
    }
  );

  // Swap active search highlight instantly when stepping between matches.
  // This avoids a full rebuild just to change two elements' background color.
  useOnChange(
    useMemo(
      () => [
        activeSearchMatchId,
        viewport,
        markdownPreviewEnabled,
        containerRef,
      ],
      [activeSearchMatchId, viewport, markdownPreviewEnabled, containerRef]
    ),
    () => {
      if (!containerRef.current || markdownPreviewEnabled) {
        return;
      }
      swapActiveSearchHighlight(containerRef.current, activeSearchMatchId);
    }
  );

  // Scroll to active search match (with retry for lazy-rendered content)
  useOnChange(
    useMemo(
      () => [
        activeSearchMatch,
        filePath,
        diffStyle,
        diffOverflow,
        diffIndicators,
        lineDiffType,
        disableLineNumbers,
        disableBackground,
        expandUnchanged,
        viewport,
        markdownPreviewEnabled,
        containerRef,
      ],
      [
        activeSearchMatch,
        filePath,
        diffStyle,
        diffOverflow,
        diffIndicators,
        lineDiffType,
        disableLineNumbers,
        disableBackground,
        expandUnchanged,
        viewport,
        markdownPreviewEnabled,
        containerRef,
      ]
    ),
    () => {
      if (
        !activeSearchMatch ||
        !containerRef.current ||
        markdownPreviewEnabled
      ) {
        return noop;
      }
      return retryScrollToSearchMatch(containerRef.current, activeSearchMatch);
    }
  );

  // Keep a requested line in view through asynchronous row replacement. WebKit
  // can cancel a row's smooth scroll or reset its offset while highlighting.
  // Stop following on user input so navigation never fights manual scrolling.
  useOnChange(
    useMemo(
      () => [
        pendingSelection,
        filePath,
        augmentedDiff,
        viewport,
        markdownPreviewEnabled,
        containerRef,
      ],
      [
        pendingSelection,
        filePath,
        augmentedDiff,
        viewport,
        markdownPreviewEnabled,
        containerRef,
      ]
    ),
    () => {
      if (
        !pendingSelection ||
        !containerRef.current ||
        markdownPreviewEnabled
      ) {
        return noop;
      }
      const container = containerRef.current;
      let cancelled = false;
      let raf = 0;
      const roots = getSearchRoots(container);
      const tryScroll = () => {
        if (cancelled) {
          return;
        }
        const target = roots
          .map((root) => root.querySelector?.("[data-selected-line]") ?? null)
          .find((el): el is Element => el !== null && el !== undefined);
        if (!target) {
          return;
        }
        const targetRect = target.getBoundingClientRect();
        const viewRect = container.getBoundingClientRect();
        if (
          targetRect.height > 0 &&
          viewRect.height > 0 &&
          (targetRect.top < viewRect.top || targetRect.bottom > viewRect.bottom)
        ) {
          target.scrollIntoView({
            behavior: "instant",
            block: "center",
            inline: "nearest",
          });
        }
      };
      const schedule = () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(tryScroll);
      };
      const observer = new MutationObserver(schedule);
      const stop = () => {
        cancelled = true;
        cancelAnimationFrame(raf);
        observer.disconnect();
        container.removeEventListener("scroll", schedule);
        for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
          window.removeEventListener(event, stop, true);
        }
      };
      for (const root of roots) {
        if (root instanceof Node) {
          observer.observe(root, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["data-selected-line"],
          });
        }
      }
      container.addEventListener("scroll", schedule, { passive: true });
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
        window.addEventListener(event, stop, { capture: true, passive: true });
      }
      schedule();
      return stop;
    }
  );

  // Map annotations to @pierre/diffs format
  const lineAnnotations = useMemo(
    () =>
      annotations
        .filter((ann) => (ann.scope ?? "line") === "line")
        .map((ann) => ({
          side:
            ann.side === "new"
              ? ("additions" as const)
              : ("deletions" as const),
          lineNumber: inlineAnnotationLine(ann, fileDiff),
          metadata: lineAnnotationMetadata(ann),
        })),
    [annotations, fileDiff]
  );

  // Derive AI markers for the current file's lines
  const aiLineAnnotations = useMemo(() => {
    if (!aiMessages.length) {
      return [];
    }
    return aiMessages
      .filter(
        (m) =>
          m.question.lineStart !== null &&
          m.question.lineStart !== undefined &&
          m.question.lineEnd !== null &&
          m.question.lineEnd !== undefined
      )
      .map(({ question, response }) => ({
        side:
          question.side === "new"
            ? ("additions" as const)
            : ("deletions" as const),
        lineNumber: defined(question.lineEnd),
        metadata: {
          annotationId: question.id,
          type: "comment",
          kind: "ai-marker" as const,
          questionId: question.id,
          promptPreview:
            question.prompt.slice(0, 40) +
            (question.prompt.length > 40 ? "..." : ""),
          hasResponse: !!response.text && !hasText(response.error),
          isStreaming: response.isStreaming,
        } satisfies DiffAnnotationMetadata,
      }));
  }, [aiMessages]);

  const mergedAnnotations = useMemo(
    () => [...lineAnnotations, ...aiLineAnnotations],
    [lineAnnotations, aiLineAnnotations]
  );

  // Handle edit: find annotation and start editing in toolbar
  const handleEdit = useCallback(
    (id: string) => {
      const ann = annotations.find((a) => a.id === id);
      if (ann) {
        toolbarHostRef.current?.startEdit(ann);
      }
    },
    [annotations]
  );

  // Render annotation or AI marker in diff
  const renderAnnotation = useCallback(
    (annotation: {
      side: string;
      lineNumber: number;
      metadata?: DiffAnnotationMetadata;
    }) => {
      if (!annotation.metadata) {
        return null;
      }

      if (annotation.metadata.kind === "ai-marker") {
        return (
          <InlineAIMarker
            questionId={defined(annotation.metadata.questionId)}
            promptPreview={defined(annotation.metadata.promptPreview)}
            hasResponse={defined(annotation.metadata.hasResponse)}
            isStreaming={defined(annotation.metadata.isStreaming)}
            onClick={onClickAIMarker ?? noop}
          />
        );
      }

      return (
        <InlineAnnotation
          metadata={annotation.metadata}
          language={detectLanguage(filePath)}
          isSelected={annotation.metadata.annotationId === selectedAnnotationId}
          onSelect={onSelectAnnotation}
          onEdit={handleEdit}
          onDelete={onDeleteAnnotation}
        />
      );
    },
    [
      filePath,
      selectedAnnotationId,
      onSelectAnnotation,
      handleEdit,
      onDeleteAnnotation,
      onClickAIMarker,
    ]
  );

  const handleLineSelectionInteraction = useCallback(
    (source: LineSelectionSource, range: SelectedLineRange | null) => {
      // A cleared selection is never something to preserve. AllFilesCodeView
      // early-returns on a null range; single-file has to route it to the toolbar
      // host so an open composer (including the Ask AI window) closes with it —
      // that call also publishes the null selection upwards.
      if (range === null || range === undefined) {
        toolbarHostRef.current?.handleLineSelectionEnd(null);
        return;
      }
      if (
        resolveLineSelectionBehavior({ source, compactTouchLayout }) ===
        "preserve-selection"
      ) {
        onLineSelection(range);
        return;
      }
      toolbarHostRef.current?.handleLineSelectionEnd(range);
    },
    [compactTouchLayout, onLineSelection]
  );

  // Compact touch keeps a dragged range on screen instead of opening the
  // composer, so `pendingSelection` is non-null for the whole time the reviewer
  // may drag again — and a non-null `selectedLines` is exactly what puts Pierre
  // in controlled-selection mode. Feed the in-flight range back so the second
  // drag repaints and the finger stays tracked. Desktop never enters that state
  // through a preserved range, and gets no handler at all.
  const handlePierreLineSelectionChange = useCallback(
    (range: SelectedLineRange | null) => {
      onLineSelection(range);
    },
    [onLineSelection]
  );

  const handleGutterUtilityClick = useCallback(
    (range: SelectedLineRange) => {
      handleLineSelectionInteraction("gutter-comment-action", range);
    },
    [handleLineSelectionInteraction]
  );

  useOnChange(
    useMemo(
      () => [collapsed, markdownPreviewEnabled],
      [collapsed, markdownPreviewEnabled]
    ),
    () => {
      const root = diffContentRef.current;
      if (!root) {
        return noop;
      }
      const handler = () => {
        requestAnimationFrame(() => {
          const selection = getDiffSelection(root);
          if (
            !selection ||
            selection.isCollapsed ||
            !selection.toString().trim()
          ) {
            return;
          }
          const anchorLine = getLineNumberFromNode(selection.anchorNode);
          const focusLine = getLineNumberFromNode(selection.focusNode);
          if (
            anchorLine === null ||
            anchorLine === undefined ||
            focusLine === null ||
            focusLine === undefined
          ) {
            return;
          }
          if (
            anchorLine === focusLine &&
            getSideFromNode(selection.anchorNode) ===
              getSideFromNode(selection.focusNode)
          ) {
            return;
          }
          const side = getSideFromNode(selection.anchorNode);
          toolbarHostRef.current?.handleLineSelectionEnd({
            start: anchorLine,
            end: focusLine,
            side,
            endSide: getSideFromNode(selection.focusNode),
          });
          selection.removeAllRanges();
        });
      };
      root.addEventListener("mouseup", handler, true);
      return () => {
        root.removeEventListener("mouseup", handler, true);
      };
      // The diff body unmounts while collapsed or previewed; re-attach to the new one.
    }
  );

  const handlePierreLineSelectionEnd = useCallback(
    (range: SelectedLineRange | null) => {
      handleLineSelectionInteraction("range-gesture", range);
    },
    [handleLineSelectionInteraction]
  );

  // Token interaction handlers (code area clicks)
  const handleTokenClick = useCallback(
    (props: DiffTokenEventBaseProps, event: MouseEvent) => {
      // Alt is an unadvertised alias for the same References-panel path; the
      // meta/ctrl branch itself is unchanged.
      if (
        (event.metaKey || event.ctrlKey || event.altKey) &&
        onCodeNavRequest
      ) {
        onCodeNavRequest(buildCodeNavRequest(props, filePath));
        return;
      }
      toolbarHostRef.current?.handleTokenClick(props, event);
    },
    [filePath, onCodeNavRequest]
  );

  const handleTokenEnter = useCallback(
    (props: DiffTokenEventBaseProps, event: PointerEvent) => {
      // Only where a card can actually open. The class carries a pointer cursor
      // (now !important, so it genuinely wins over Pierre's I-beam), and painting
      // it unconditionally promised clickability on every token even with hover
      // cards switched off.
      if (onTokenHoverEnter) {
        props.tokenElement.classList.add("pn-token-hover");
      }
      if ((event.metaKey || event.ctrlKey) && onCodeNavRequest) {
        props.tokenElement.classList.add("pn-token-nav");
      }
      onTokenHoverEnter?.(props, filePath);
    },
    [filePath, onCodeNavRequest, onTokenHoverEnter]
  );

  const handleTokenLeave = useCallback(
    (props: DiffTokenEventBaseProps) => {
      props.tokenElement.classList.remove("pn-token-hover", "pn-token-nav");
      onTokenHoverLeave?.();
    },
    [onTokenHoverLeave]
  );

  const splitGridStyle = useMemo(
    () =>
      isSplitLayout && diffOverflow !== "wrap"
        ? customStyle({
            "--split-left": `${splitRatio}fr`,
            "--split-right": `${1 - splitRatio}fr`,
          })
        : undefined,
    [diffOverflow, isSplitLayout, splitRatio]
  );

  // File-scoped comments render below the path, above the hunks (full text, no
  // truncation) — line-scoped annotations stay inline in the gutter.
  const fileComments = useMemo(
    () => annotations.filter(isFileScopedAnnotation),
    [annotations]
  );
  const fileCommentsOutsidePreview = useMemo(
    () => fileComments.filter((comment) => !comment.markdownPreview),
    [fileComments]
  );

  // Files over the review size cap arrive as a contents-free stub, which
  // renders as an empty body. Say so instead of showing a bare header.
  const isOversizedStub = useMemo(
    () => isOversizedReviewStubPatch(patch),
    [patch]
  );

  // The general fallback under that specific case: any OTHER hunkless binary
  // chunk (a genuine binary file, or a stub shape the marker does not cover)
  // still renders an empty body and still has to say why. Gated on the marker
  // so a marker-carrying stub is explained exactly once, by the message above.
  const isContentlessBinary = useMemo(
    () => !isOversizedStub && isContentlessBinaryPatch(patch),
    [patch, isOversizedStub]
  );

  // A hunkless chunk for an image path previews the images instead (#1598);
  // the notices above stay its fallback.
  const isImagePreview = useMemo(
    () =>
      imagePreviewAvailable &&
      isImagePreviewCandidate(patch, filePath, oldPath),
    [imagePreviewAvailable, patch, filePath, oldPath]
  );

  // Replay a selected line/range comment's anchor as the controlled highlight so
  // clicking it (inline card or sidebar) lights up its lines. A live compose
  // selection (pendingSelection) wins while the toolbar is open; file-scoped
  // comments have no meaningful line so they don't paint a highlight.
  const selectedAnnotationRange = useMemo<SelectedLineRange | null>(() => {
    if (!hasText(selectedAnnotationId)) {
      return null;
    }
    const ann = annotations.find((a) => a.id === selectedAnnotationId);
    if (!ann || isFileScopedAnnotation(ann)) {
      return null;
    }
    return lineRangeForAnnotation(ann);
  }, [selectedAnnotationId, annotations]);

  const renderFileHeader = () => (
    <div className="relative flex-none">
      <FileHeader
        filePath={filePath}
        patch={patch}
        status={status}
        oldPath={oldPath}
        isViewed={isViewed}
        isGenerated={isGenerated}
        onToggleViewed={onToggleViewed}
        showViewedControl={showViewedControls}
        collapseToggle={
          onToggleCollapsed && (
            <svg
              className={`text-muted-foreground mr-1.5 h-3.5 w-3.5 flex-none transition-transform ${collapsed ? "-rotate-90" : "rotate-0"}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="m6 9 6 6 6-6"
              />
            </svg>
          )
        }
        onCollapseToggle={onToggleCollapsed}
        isStaged={isStaged}
        isStaging={isStaging}
        onStage={onStage}
        canStage={canStage}
        showStageControl={showStageControls}
        stageError={stageError}
        onFileComment={setFileCommentAnchor}
        renderMarkdownView={
          canPreviewMarkdown
            ? ({ iconOnly, touch }) => (
                <MarkdownViewMenu
                  filePath={filePath}
                  view={markdownView}
                  views={markdownViews}
                  {...(status === undefined ? {} : { status })}
                  onChoose={chooseMarkdownView}
                  iconOnly={iconOnly}
                  touch={touch}
                  disabledReason={markdownViewDisabledReason}
                />
              )
            : undefined
        }
      />
      {!collapsed && !markdownPreviewEnabled && diffOverflow !== "wrap" && (
        <DiffHScrollbar className="absolute inset-x-2 bottom-0 z-30" />
      )}
    </div>
  );
  const renderOverlayScrollArea = () =>
    !collapsed && (
      <OverlayScrollArea
        className={`relative min-h-0 flex-1 ${isDraggingSplit ? "select-none" : ""}`}
        overflowX="scroll"
        overflowY="auto"
        onViewportReady={onViewportReady}
      >
        {markdownPreviewEnabled ? (
          <>
            {/* Comments made in the preview are highlighted in it; the
                  banner keeps the header's file comments. */}
            <FileCommentBanner
              comments={fileCommentsOutsidePreview}
              selectedAnnotationId={selectedAnnotationId}
              onSelect={onSelectAnnotation}
              onEdit={onEditAnnotation}
              onDelete={onDeleteAnnotation}
            />
            <React.Suspense fallback={<MarkdownPreviewPending />}>
              <MarkdownFilePreview
                filePath={filePath}
                oldPath={oldPath}
                status={status}
                patch={patch}
                contents={fileContentsResult}
                imageSnapshotId={imageSnapshotId ?? reviewSnapshotId}
                imagesAvailable={imagePreviewAvailable}
                reviewFilePaths={reviewFilePaths}
                onOpenReviewFile={onOpenReviewFile}
                variant="single"
                view={renderedViewOf(markdownView)}
                onViewChange={(view) => {
                  setMarkdownPreview(true, view);
                }}
              />
            </React.Suspense>
          </>
        ) : (
          <>
            {/* Specific first, general second, and never both: whichever applies,
                  a card with no hunks to draw says why instead of reading as empty. */}
            {isImagePreview ? (
              <ImageDiffPreview
                filePath={filePath}
                status={status ?? "modified"}
                snapshotId={imageSnapshotId ?? reviewSnapshotId}
                variant="single"
                compact={compactTouchLayout}
                fallback={(() => {
                  if (isOversizedStub) {
                    return <OversizedFileNotice />;
                  }

                  if (isContentlessBinary) {
                    return <BinaryFileNotice />;
                  }

                  return null;
                })()}
                tooLargeFallback={
                  isOversizedStub ? <OversizedFileNotice /> : undefined
                }
              />
            ) : (
              <>
                {isOversizedStub && <OversizedFileNotice />}
                {isContentlessBinary && <BinaryFileNotice />}
              </>
            )}
            <FileCommentBanner
              comments={fileComments}
              selectedAnnotationId={selectedAnnotationId}
              onSelect={onSelectAnnotation}
              onEdit={onEditAnnotation}
              onDelete={onDeleteAnnotation}
            />
            <div className="p-4" ref={diffContentRef}>
              <div
                ref={splitSurfaceRef}
                className="relative min-w-0"
                style={splitGridStyle}
              >
                {isSplitLayout && diffOverflow !== "wrap" && (
                  <div
                    className="group absolute top-0 bottom-0 z-10 cursor-col-resize"
                    style={{
                      left: `${splitRatio * 100}%`,
                      width: 9,
                      marginLeft: -4,
                    }}
                    onPointerDown={handleSplitDragStart}
                    onDoubleClick={resetSplitRatio}
                  >
                    <div className="bg-border group-hover:bg-primary/50 group-active:bg-primary/70 pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-[width,background-color] group-hover:w-0.5 group-active:w-0.5" />
                  </div>
                )}
                <PierreDiffContent
                  onRendered={handleDiffRendered}
                  filePath={filePath}
                  fileDiff={augmentedDiff}
                  pierreTheme={pierreTheme}
                  diffStyle={diffStyle}
                  diffOverflow={diffOverflow}
                  diffIndicators={diffIndicators}
                  lineDiffType={lineDiffType}
                  disableLineNumbers={disableLineNumbers}
                  disableBackground={disableBackground}
                  expandUnchanged={expandUnchanged}
                  mergedAnnotations={mergedAnnotations}
                  pendingSelection={pendingSelection ?? selectedAnnotationRange}
                  onLineSelectionEnd={handlePierreLineSelectionEnd}
                  onLineSelectionChange={
                    compactTouchLayout
                      ? handlePierreLineSelectionChange
                      : undefined
                  }
                  onGutterUtilityClick={handleGutterUtilityClick}
                  renderAnnotation={renderAnnotation}
                  onTokenClick={handleTokenClick}
                  onTokenEnter={handleTokenEnter}
                  onTokenLeave={handleTokenLeave}
                />
              </div>
            </div>
            <ToolbarHost
              ref={toolbarHostRef}
              patch={patch}
              filePath={filePath}
              fileOccurrence={fileOccurrence}
              isFocused={isFocused}
              onLineSelection={onLineSelection}
              onAddAnnotation={onAddAnnotation}
              onEditAnnotation={onEditAnnotation}
              onDeleteAnnotation={onDeleteAnnotation}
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
          </>
        )}
      </OverlayScrollArea>
    );
  const renderCommentPopover = () => (
    <div className="flex h-full flex-col">
      {/* `relative` anchors this file's horizontal scrollbar to the header's
          bottom edge (#1048) — same placement as the all-files surface. */}
      {renderFileHeader()}

      {renderOverlayScrollArea()}

      {/* The header's Comment button works in every view (diff, preview,
          collapsed), so its composer is mounted outside them. */}
      {fileCommentAnchor && (
        <CommentPopover
          anchorEl={fileCommentAnchor}
          contextText={textOr(filePath.split("/").pop(), filePath)}
          isGlobal={false}
          draftKey={`file:${prUrl ?? ""}:${prDiffScope ?? ""}:${diffKey(filePath, fileOccurrence)}`}
          onSubmit={(text) => {
            onAddFileComment(text);
            setFileCommentAnchor(null);
          }}
          onClose={() => {
            setFileCommentAnchor(null);
          }}
        />
      )}
    </div>
  );
  return renderCommentPopover();
};
