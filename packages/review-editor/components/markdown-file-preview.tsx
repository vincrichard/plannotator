import { BlockRenderer } from "@plannotator/ui/components/block-renderer";
import { CommentPopover } from "@plannotator/ui/components/comment-popover";
import { ImageResolverContext } from "@plannotator/ui/components/image-resolver-context";
import type { ImageResolver } from "@plannotator/ui/components/image-resolver-context";
import { LocalLinkContext } from "@plannotator/ui/components/local-link-context";
import type { LocalLinkResolver } from "@plannotator/ui/components/local-link-context";
import { PlanCleanDiffView } from "@plannotator/ui/components/plan-diff/plan-clean-diff-view";
import type { PlanDiffSide } from "@plannotator/ui/components/plan-diff/plan-clean-diff-view";
import { useAnnotationHighlighter } from "@plannotator/ui/hooks/use-annotation-highlighter";
import type { AnnotationRestoreReport } from "@plannotator/ui/hooks/use-annotation-highlighter";
import type {
  Annotation,
  Block,
  CodeAnnotation,
  MarkdownPreviewAnchor,
} from "@plannotator/ui/types";
import { AnnotationType } from "@plannotator/ui/types";
import {
  computeListIndices,
  groupBlocks,
  parseMarkdownToBlocks,
} from "@plannotator/ui/utils/parser";
import { computePlanDiff } from "@plannotator/ui/utils/plan-diff-engine";
import { buildHeadingSlugMap } from "@plannotator/ui/utils/slugify";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { useReviewStateOptional } from "../dock/review-state-context";
import { useFileContents } from "../hooks/use-file-contents";
import type { UseFileContentsResult } from "../hooks/use-file-contents";
import {
  fileViewOfRendered,
  renderedViewOf,
} from "../hooks/use-markdown-preview";
import type { MarkdownPreviewView } from "../hooks/use-markdown-preview";
import { useOnLayoutChange } from "../hooks/use-on-change";
import type { DiffFileStatus } from "../types";
import {
  MARKDOWN_PREVIEW_SIZE_LIMIT,
  REMOTE_IMAGE_HELD_TITLE,
  isExternalImageSource,
  isRemoteImageSource,
  markdownPreviewImageUrl,
  markdownPreviewSides,
  markdownPreviewSourcePath,
  resolveReviewRelativePath,
  utf8ByteLength,
} from "../utils/markdown-preview";
import { noop, instanceOrNull, hasNumber, hasText } from "../utils/values";

// Mermaid and Graphviz fences render as code here, never as diagrams: the
// single-file review build inlines every dynamic import, so importing a
// diagram engine anywhere in the review app (even lazily) puts the Mermaid and
// Graphviz runtimes in every review's page. Owner decision (approval record,
// 2026-10-12 amendment): performance wins. tests/entry-assets.test.ts guards it.

export interface MarkdownFilePreviewProps {
  filePath: string;
  oldPath?: string | undefined;
  status?: DiffFileStatus | undefined;
  patch: string;
  /** Contents the caller already fetched (the single-file view shares its
   *  diff's fetch). Absent: the preview fetches them itself (all files). */
  contents?: UseFileContentsResult | undefined;
  /** For the preview's own fetch. */
  reviewBase?: string | undefined;
  reviewSnapshotId?: string | undefined;
  /** Snapshot the image route is bound to. */
  imageSnapshotId?: string | undefined;
  /** Whether the server reads images for this review (static patch / P4: no). */
  imagesAvailable?: boolean | undefined;
  /** Every file path in this review: a link to one of them opens it. */
  reviewFilePaths?: ReadonlySet<string> | undefined;
  onOpenReviewFile?: ((filePath: string) => void) | undefined;
  variant: "single" | "all-files";
  /** All files: the card's height changed (re-measure the virtualized item). */
  onHeightChange?: (() => void) | undefined;
  /** The view to show and its setter (the single-file view passes both; in
   *  All files the file's view comes from review state). */
  view?: MarkdownPreviewView | undefined;
  onViewChange?: ((view: MarkdownPreviewView) => void) | undefined;
  /**
   * Hold remote images (`https://…`) behind a placeholder until the reviewer
   * loads them, so opening a preview never tells a third-party server the
   * reviewer's IP address. Default: on in a PR review (someone else's file),
   * off otherwise.
   */
  holdRemoteImages?: boolean | undefined;
}

/** A comment made in this preview, as the text highlighter sees it. */
const toHighlighterAnnotation = (
  ann: CodeAnnotation,
  view: MarkdownPreviewView
): Annotation => {
  const anchor = ann.markdownPreview;
  if (!anchor) {
    throw new Error("Expected markdownPreview anchor on annotation");
  }
  const sameView = anchor.view === view;
  return {
    id: ann.id,
    blockId: "",
    startOffset: 0,
    endOffset: 0,
    type: AnnotationType.COMMENT,
    ...(ann.text === undefined ? {} : { text: ann.text }),
    originalText: anchor.originalText,
    createdA: ann.createdAt,
    ...(ann.author === undefined ? {} : { author: ann.author }),
    // Stored positions are only valid in the view they were made in; the
    // other view finds the quote by its text.
    ...(sameView && anchor.startMeta && anchor.endMeta
      ? { startMeta: anchor.startMeta, endMeta: anchor.endMeta }
      : {}),
  };
};

/** The rendered-diff section a highlight starts in. */
const diffContextOf = (
  mark: Element | null | undefined
): MarkdownPreviewAnchor["diffContext"] => {
  const section = mark?.closest(
    ".plan-diff-added, .plan-diff-removed, .plan-diff-modified, .plan-diff-unchanged"
  );
  if (!section) {
    return undefined;
  }
  if (section.classList.contains("plan-diff-removed")) {
    return "removed";
  }
  if (section.classList.contains("plan-diff-added")) {
    // The new half of a stacked modified block renders as "added" inside it.
    return section.parentElement?.querySelector(":scope > .plan-diff-removed")
      ? "modified"
      : "added";
  }
  if (section.classList.contains("plan-diff-modified")) {
    return "modified";
  }
  return "unchanged";
};

/**
 * A Markdown file of the review, rendered. Two views, picked on the file's
 * header menu: Changes, the rendered diff (plan review's clean diff view with
 * this app's block renderer, unchanged runs folded, source lines in a
 * gutter), and Read, the whole new version with no diff marks. Select any
 * text to comment on it, the PR description's experience: the comment is a
 * file comment that carries the quote.
 */
export const MarkdownFilePreview: React.FC<MarkdownFilePreviewProps> = ({
  filePath,
  oldPath,
  status,
  patch,
  contents: providedContents,
  reviewBase,
  reviewSnapshotId,
  imageSnapshotId,
  imagesAvailable = false,
  reviewFilePaths,
  onOpenReviewFile,
  variant,
  onHeightChange,
  view: viewProp,
  onViewChange,
  holdRemoteImages,
}) => {
  const state = useReviewStateOptional();
  const getFileContentsOptions = (): Parameters<typeof useFileContents>[0] => ({
    filePath,
    ...(oldPath === undefined ? {} : { oldPath }),
    ...(reviewBase === undefined ? {} : { reviewBase }),
    ...(reviewSnapshotId === undefined ? {} : { reviewSnapshotId }),
    enabled: !providedContents,
  });
  const ownContents = useFileContents(getFileContentsOptions());
  const {
    fileContents,
    loading,
    stale: snapshotStale,
  } = providedContents ?? ownContents;

  const [localView, setLocalView] = useState<MarkdownPreviewView>("diff");
  const controller = state?.markdownPreview;
  const view =
    viewProp ??
    (controller ? renderedViewOf(controller.viewOf(filePath)) : localView);
  const setView = useCallback(
    (next: MarkdownPreviewView) => {
      if (onViewChange) {
        onViewChange(next);
      } else if (controller) {
        controller.show(filePath, fileViewOfRendered(next));
      } else {
        setLocalView(next);
      }
    },
    [onViewChange, controller, filePath]
  );

  const sourcePath = markdownPreviewSourcePath(filePath, oldPath, status);
  const sides = useMemo(() => {
    if (
      sourcePath === null ||
      !fileContents ||
      fileContents.forPath !== filePath
    ) {
      return null;
    }
    return markdownPreviewSides(
      patch,
      fileContents.old,
      fileContents.new,
      status
    );
  }, [fileContents, filePath, patch, sourcePath, status]);
  const ready = sides?.kind === "ready" ? sides : null;
  const isStale = sides?.kind === "stale" || snapshotStale;

  // Added and deleted files have one side: nothing to compare, so they show
  // that side whole. Everything else offers both views.
  const resolveSingleSide = () => {
    if (status === "added") {
      return "new";
    }

    if (status === "deleted") {
      return "old";
    }

    return null;
  };
  const singleSide = resolveSingleSide();
  const resolveUnchangedRename = () =>
    !!ready && singleSide === null && ready.old === ready.new;
  const unchangedRename = resolveUnchangedRename();
  const resolveEffectiveView = (): MarkdownPreviewView =>
    singleSide || unchangedRename ? "whole" : view;
  const effectiveView: MarkdownPreviewView = resolveEffectiveView();
  const resolveWholeText = () =>
    ready ? ((singleSide === "old" ? ready.old : ready.new) ?? "") : "";
  const wholeText = resolveWholeText();

  const [acceptedLarge, setAcceptedLarge] = useState(false);
  const bytes = useMemo(() => {
    if (!ready) {
      return 0;
    }
    return Math.max(
      utf8ByteLength(ready.old ?? ""),
      utf8ByteLength(ready.new ?? "")
    );
  }, [ready]);
  const tooLarge = bytes > MARKDOWN_PREVIEW_SIZE_LIMIT && !acceptedLarge;

  const diffBlocks = useMemo(
    () =>
      ready && effectiveView === "diff" && !tooLarge
        ? computePlanDiff(ready.old ?? "", ready.new ?? "").blocks
        : null,
    [ready, effectiveView, tooLarge]
  );

  // --- Links and images -----------------------------------------------------

  const docPath = sourcePath ?? filePath;
  const resolveLink = useCallback<LocalLinkResolver>(
    (href) => {
      const target = resolveReviewRelativePath(docPath, href);
      const files =
        reviewFilePaths ??
        (state ? new Set(state.files.map((file) => file.path)) : undefined);
      const open = onOpenReviewFile ?? state?.openDiffFile;
      if (target !== null && open && files?.has(target) === true) {
        return {
          kind: "open",
          open: () => {
            open(target);
          },
          title: `Open ${target} in this review`,
        };
      }
      return { kind: "unavailable", title: "Not in this review" };
    },
    [docPath, reviewFilePaths, onOpenReviewFile, state]
  );

  const resolveSnapshot = () => imageSnapshotId ?? state?.snapshotId;
  const snapshot = resolveSnapshot();
  const resolveCanLoadImages = () =>
    imagesAvailable || state?.imagePreviewAvailable === true;
  const canLoadImages = resolveCanLoadImages();
  const resolveHoldRemote = () => holdRemoteImages ?? !!state?.prMetadata;
  const holdRemote = resolveHoldRemote();
  const [remoteImagesLoaded, setRemoteImagesLoaded] = useState(false);
  const holdingRemote = holdRemote && !remoteImagesLoaded;
  const makeImageResolver = useCallback(
    (side: PlanDiffSide): ImageResolver =>
      (src) => {
        if (holdRemote && isRemoteImageSource(src)) {
          return holdingRemote
            ? { kind: "unavailable", title: REMOTE_IMAGE_HELD_TITLE }
            : { kind: "src", src: src.trim() };
        }
        if (isExternalImageSource(src)) {
          return null;
        }
        if (!canLoadImages) {
          return {
            kind: "unavailable",
            title: "Images are not shown for this review",
          };
        }
        // The patch names the file by its display path (a deletion's is its old
        // one). The source goes as written: the route normalizes it the same way
        // it reads the file's references.
        return {
          kind: "src",
          src: markdownPreviewImageUrl({
            doc: filePath,
            side,
            src,
            ...(snapshot === undefined ? {} : { snapshot }),
          }),
        };
      },
    [canLoadImages, filePath, snapshot, holdRemote, holdingRemote]
  );
  const resolveOldImage = useMemo(
    () => makeImageResolver("old"),
    [makeImageResolver]
  );
  const resolveNewImage = useMemo(
    () => makeImageResolver("new"),
    [makeImageResolver]
  );

  const renderBlock = useCallback(
    (
      block: Block,
      orderedIndex: number | null,
      side: PlanDiffSide,
      headingAnchorId?: string
    ) => {
      const body = (
        <BlockRenderer
          block={block}
          orderedIndex={orderedIndex}
          headingAnchorId={headingAnchorId}
        />
      );
      return (
        <ImageResolverContext.Provider
          value={side === "old" ? resolveOldImage : resolveNewImage}
        >
          {body}
        </ImageResolverContext.Provider>
      );
    },
    [resolveOldImage, resolveNewImage]
  );
  const renderDiffBlock = useCallback(
    (block: Block, orderedIndex: number | null, side: PlanDiffSide) =>
      renderBlock(block, orderedIndex, side),
    [renderBlock]
  );

  // --- Comments -------------------------------------------------------------

  const resolveCommentsEnabled = () =>
    !!state?.onAddMarkdownPreviewComment && !!state?.markdownPreview;
  const commentsEnabled = resolveCommentsEnabled();
  const fileComments = useMemo(
    () =>
      (state?.allAnnotations ?? []).filter(
        (ann) => ann.filePath === filePath && ann.markdownPreview !== undefined
      ),
    [state?.allAnnotations, filePath]
  );
  const highlighterAnnotations = useMemo(
    () =>
      fileComments.map((ann) => toHighlighterAnnotation(ann, effectiveView)),
    [fileComments, effectiveView]
  );
  const resolveSelectedId = () => state?.selectedAnnotationId ?? null;
  const selectedId = resolveSelectedId();
  const resolveSelectedHere = () =>
    hasText(selectedId) && fileComments.some((ann) => ann.id === selectedId)
      ? selectedId
      : null;
  const selectedHere = resolveSelectedHere();

  const containerRef = useRef<HTMLDivElement>(null);
  // The highlighter (created below) for the new mark of a comment being saved.
  const highlighterRef = useRef<{
    current: { getDoms: (id: string) => HTMLElement[] | undefined } | null;
  } | null>(null);
  const [unanchored, setUnanchored] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const onRestoreReport = useCallback(
    (report: AnnotationRestoreReport) => {
      setUnanchored((current) => {
        const next = new Set(current);
        for (const id of report.attempted) {
          next.delete(id);
        }
        for (const id of report.unanchored) {
          next.add(id);
        }
        return next.size === current.size &&
          [...next].every((id) => current.has(id))
          ? current
          : next;
      });
    },
    [setUnanchored]
  );

  const handleAdd = useCallback(
    (ann: Annotation) => {
      const add = state?.onAddMarkdownPreviewComment;
      if (!add || !hasText(ann.text?.trim())) {
        return;
      }
      const mark = highlighterRef.current?.current?.getDoms(ann.id)?.[0];
      const diffContext =
        effectiveView === "diff" ? diffContextOf(mark) : undefined;
      add(filePath, {
        id: ann.id,
        text: ann.text,
        ...(hasNumber(ann.images?.length) ? { images: ann.images } : {}),
        anchor: {
          originalText: ann.originalText,
          view: effectiveView,
          ...(diffContext ? { diffContext } : {}),
          ...(ann.startMeta && ann.endMeta
            ? { startMeta: ann.startMeta, endMeta: ann.endMeta }
            : {}),
        },
      });
    },
    [state?.onAddMarkdownPreviewComment, filePath, effectiveView]
  );

  const getAnnotationHighlighterOptions = (): Parameters<
    typeof useAnnotationHighlighter
  >[0] => ({
    containerRef,
    annotations: highlighterAnnotations,
    onAddAnnotation: commentsEnabled ? handleAdd : undefined,
    onSelectAnnotation: state?.onSelectAnnotation,
    selectedAnnotationId: selectedHere,
    mode: "comment",
    enabled: commentsEnabled,
    verifyRestoredContent: true,
    onRestoreReport,
  });
  const hook = useAnnotationHighlighter(getAnnotationHighlighterOptions());
  useLayoutEffect(() => {
    highlighterRef.current = hook.highlighterRef;
  });

  // Paint highlights off the store: new ones on, deleted ones off. Re-runs
  // when what is on screen changes (view, contents, a fold opening).
  const [renderEpoch, setRenderEpoch] = useState(0);
  const hookRef = useRef(hook);
  useLayoutEffect(() => {
    hookRef.current = hook;
  });
  const prevIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!commentsEnabled) {
      return;
    }
    if (renderEpoch < 0 && wholeText === null && diffBlocks === null) {
      return;
    }
    const ids = new Set(highlighterAnnotations.map((ann) => ann.id));
    for (const id of prevIdsRef.current) {
      if (!ids.has(id)) {
        hookRef.current.removeHighlight(id);
      }
    }
    hookRef.current.applyAnnotations(highlighterAnnotations);
    prevIdsRef.current = ids;
  }, [
    highlighterAnnotations,
    wholeText,
    diffBlocks,
    renderEpoch,
    commentsEnabled,
  ]);

  // A switch of view remounts the content: the old view's marks are gone.
  useOnLayoutChange(effectiveView, () => {
    prevIdsRef.current = new Set();
    setUnanchored(new Set());
  });

  // How many remote images are held on screen (counted from the rendered
  // placeholders, so folds and both views are counted as shown).
  const [heldRemoteCount, setHeldRemoteCount] = useState(0);
  useEffect(() => {
    if (
      renderEpoch < 0 &&
      effectiveView === "whole" &&
      wholeText === null &&
      diffBlocks === null
    ) {
      return;
    }
    const container = containerRef.current;
    const count =
      !holdingRemote || !container
        ? 0
        : [...container.querySelectorAll("[data-image-unavailable]")].filter(
            (el) => el.getAttribute("title") === REMOTE_IMAGE_HELD_TITLE
          ).length;
    setHeldRemoteCount((current) => (current === count ? current : count));
  }, [
    containerRef,
    holdingRemote,
    effectiveView,
    wholeText,
    diffBlocks,
    renderEpoch,
  ]);

  // --- Height reporting (all files) -----------------------------------------

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      !onHeightChange ||
      !rootRef.current ||
      typeof ResizeObserver === "undefined"
    ) {
      return noop;
    }
    let last = rootRef.current.getBoundingClientRect().height;
    const observer = new ResizeObserver(() => {
      const height = rootRef.current?.getBoundingClientRect().height ?? last;
      if (Math.abs(height - last) < 1) {
        return;
      }
      last = height;
      onHeightChange();
    });
    observer.observe(rootRef.current);
    return () => {
      observer.disconnect();
    };
  }, [onHeightChange]);

  // --- Clicks inside the document -------------------------------------------

  // Links never navigate the review tab: external ones open a new tab, a file
  // of this review opens in the review (through the link resolver), anything
  // else is inert. `#heading` scrolls within the preview.
  const handleClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const target = instanceOrNull(event.target, Element);
      const held = target?.closest?.("[data-image-unavailable]");
      if (held && held.getAttribute("title") === REMOTE_IMAGE_HELD_TITLE) {
        // A held remote image: a click on it loads the remote images (and
        // never follows a link the image sits in).
        event.preventDefault();
        setRemoteImagesLoaded(true);
        return;
      }
      if (target?.closest?.("[data-plan-diff-fold]")) {
        // A fold opened or closed: re-anchor highlights once it has rendered.
        requestAnimationFrame(() => {
          setRenderEpoch((n) => n + 1);
        });
        return;
      }
      const resolveAnchor = () => target?.closest?.("a");
      const anchor = resolveAnchor();
      if (!anchor || !event.currentTarget.contains(anchor)) {
        return;
      }
      if (Object.hasOwn(anchor.dataset, "localLink")) {
        return;
      }
      const href = anchor.getAttribute("href");
      if (!hasText(href)) {
        return;
      }
      if (/^https?:/iu.test(href) || href.startsWith("//")) {
        if (anchor.getAttribute("target") === "_blank") {
          return;
        }
        event.preventDefault();
        window.open(href, "_blank", "noopener,noreferrer");
        return;
      }
      if (/^(?<scheme>mailto|tel):/iu.test(href)) {
        return;
      }
      event.preventDefault();
      if (href.startsWith("#") && href.length > 1) {
        let id = href.slice(1);
        try {
          id = decodeURIComponent(id);
        } catch {
          /* keep as written */
        }
        const heading = [...event.currentTarget.querySelectorAll("[id]")].find(
          (el) => el.id === id
        );
        heading?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    []
  );

  const handleAuxClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const anchor = instanceOrNull(event.target, Element)?.closest?.("a");
      if (!anchor || !event.currentTarget.contains(anchor)) {
        return;
      }
      const href = anchor.getAttribute("href");
      if (hasText(href) && !/^https?:/iu.test(href) && !href.startsWith("//")) {
        event.preventDefault();
      }
    },
    []
  );

  // --- Rendering ------------------------------------------------------------

  const wholeBlocks = useMemo(
    () =>
      ready && effectiveView === "whole" && !tooLarge
        ? parseMarkdownToBlocks(wholeText)
        : null,
    [ready, effectiveView, tooLarge, wholeText]
  );
  const wholeGroups = useMemo(
    () => (wholeBlocks ? groupBlocks(wholeBlocks) : []),
    [wholeBlocks]
  );
  const headingSlugs = useMemo(
    () => (wholeBlocks ? buildHeadingSlugMap(wholeBlocks) : null),
    [wholeBlocks]
  );
  const wholeSide: PlanDiffSide = singleSide === "old" ? "old" : "new";

  let body: React.ReactNode;
  if (!ready) {
    body = (
      <output
        data-markdown-preview-state={(() => {
          if (loading) {
            return "loading";
          }

          if (isStale) {
            return "stale";
          }

          return "unavailable";
        })()}
        className="border-border/60 bg-muted/20 text-muted-foreground mx-auto max-w-3xl rounded-md border p-4 text-sm"
      >
        {(() => {
          if (loading) {
            return "Loading the full Markdown file…";
          }

          if (isStale) {
            return "This file changed after the diff was captured. Refresh the diff to preview it.";
          }

          return "The full file content is unavailable for this review. Switch back to Source to review the available changes.";
        })()}
      </output>
    );
  } else if (tooLarge) {
    body = (
      <output
        data-markdown-preview-large=""
        className="border-border/60 bg-muted/20 text-muted-foreground mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-md border p-4 text-sm"
      >
        <span>
          <span className="text-foreground font-medium">
            Too large to preview here
          </span>
          {" · "}
          {Math.round(bytes / 1024)} KB. Rendering it may slow the page.
        </span>
        <button
          type="button"
          data-markdown-preview-anyway=""
          className="text-foreground bg-muted/60 hover:bg-muted rounded px-2 py-1 text-xs"
          onClick={() => {
            setAcceptedLarge(true);
          }}
        >
          Preview anyway
        </button>
      </output>
    );
  } else if (effectiveView === "diff" && diffBlocks) {
    body = (
      <PlanCleanDiffView
        blocks={diffBlocks}
        wordLevel={false}
        renderBlock={renderDiffBlock}
        lineGutter
        foldUnchanged
        unchangedClassName="opacity-80"
      />
    );
  } else {
    body = (
      <div
        className={(() => {
          if (singleSide === "new") {
            return "plan-diff-added";
          }

          return singleSide === "old" ? "plan-diff-removed" : undefined;
        })()}
      >
        {wholeGroups.map((group) => {
          if (group.type === "list-group") {
            const indices = computeListIndices(group.blocks);
            return (
              <div key={group.key}>
                {group.blocks.map((block, i) => (
                  <React.Fragment key={block.id}>
                    {renderBlock(
                      block,
                      indices[i] ?? null,
                      wholeSide,
                      headingSlugs?.get(block.id)
                    )}
                  </React.Fragment>
                ))}
              </div>
            );
          }
          return (
            <React.Fragment key={group.block.id}>
              {renderBlock(
                group.block,
                null,
                wholeSide,
                headingSlugs?.get(group.block.id)
              )}
            </React.Fragment>
          );
        })}
      </div>
    );
  }

  // The header's status letter and the green or red rail already say "new"
  // or "deleted"; only a rename with no change needs a word.
  const resolveRenamedNote = () => {
    if (ready && !tooLarge && unchangedRename) {
      if (hasText(oldPath)) {
        return `Renamed from ${oldPath} · contents unchanged.`;
      }

      return "Renamed · contents unchanged.";
    }

    return null;
  };
  const renamedNote = resolveRenamedNote();
  const resolveBothViews = () =>
    !!ready && !tooLarge && !singleSide && !unchangedRename;
  const bothViews = resolveBothViews();
  const unanchoredCount = fileComments.filter((ann) =>
    unanchored.has(ann.id)
  ).length;

  const renderLocalLinkContextProvider = () => (
    <div
      ref={rootRef}
      className={
        variant === "single"
          ? "min-h-full px-4 py-4 sm:px-6"
          : "border-border/40 border-t px-4 py-4 sm:px-6"
      }
      data-markdown-preview=""
      data-markdown-preview-view={effectiveView}
    >
      {hasText(renamedNote) && (
        <div
          data-markdown-preview-renamed=""
          className="text-muted-foreground mx-auto mb-3 max-w-4xl text-xs"
        >
          {renamedNote}
        </div>
      )}
      {heldRemoteCount > 0 && (
        <output
          data-markdown-preview-remote-images=""
          className="text-muted-foreground mx-auto mb-3 flex max-w-4xl flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        >
          <span>
            {heldRemoteCount === 1
              ? "1 remote image is"
              : `${heldRemoteCount} remote images are`}{" "}
            not loaded. Loading one tells its server your IP address.
          </span>
          <button
            type="button"
            data-markdown-preview-load-remote=""
            className="text-primary focus-visible:ring-primary/60 rounded hover:underline focus-visible:ring-1 focus-visible:outline-none"
            onClick={() => {
              setRemoteImagesLoaded(true);
            }}
          >
            Load remote images
          </button>
        </output>
      )}
      {unanchoredCount > 0 && (
        <output
          data-markdown-preview-unanchored=""
          className="text-muted-foreground mx-auto mb-3 max-w-4xl text-xs"
        >
          {unanchoredCount === 1
            ? "1 comment on this file is"
            : `${unanchoredCount} comments on this file are`}{" "}
          not in this view.
          {bothViews && (
            <button
              type="button"
              data-markdown-preview-show-view=""
              className="text-primary ml-1 hover:underline"
              onClick={() => {
                setView(effectiveView === "diff" ? "whole" : "diff");
              }}
            >
              {effectiveView === "diff" ? "Show in Read" : "Show in Changes"}
            </button>
          )}
        </output>
      )}
      <div
        ref={containerRef}
        className="mx-auto max-w-4xl"
        onClickCapture={handleClickCapture}
        onAuxClickCapture={handleAuxClickCapture}
      >
        <LocalLinkContext.Provider value={resolveLink}>
          {body}
        </LocalLinkContext.Provider>
      </div>

      {hook.commentPopover &&
        createPortal(
          <CommentPopover
            anchorEl={hook.commentPopover.anchorEl}
            contextText={hook.commentPopover.contextText}
            initialText={hook.commentPopover.initialText}
            draftKey={hook.commentPopover.draftKey}
            isGlobal={false}
            allowImages={false}
            onSubmit={hook.handleCommentSubmit}
            onClose={hook.handleCommentClose}
            onAskAI={state?.onAskAIForMarkdownPreview}
            askAIContext={{
              kind: "selection",
              label: `${docPath} (rendered Markdown)`,
              text:
                hook.commentPopover.selectedText ??
                hook.commentPopover.contextText,
            }}
          />,
          document.body
        )}
    </div>
  );
  return renderLocalLinkContextProvider();
};
