import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  createContext,
  useContext,
  useMemo,
} from "react";
/**
 * PlanCleanDiffView — Rendered/clean diff mode
 *
 * Shows the new plan content rendered as markdown, with colored left borders
 * indicating what changed. Annotation uses block-level hover (like code block
 * hover in Viewer) — no text selection, no web-highlighter.
 */

import { useFenceTheme } from "../../hooks/use-fence-theme";
import type {
  Block,
  Annotation,
  EditorMode,
  ImageAttachment,
} from "../../types";
import { AnnotationType } from "../../types";
import {
  applyHighlight,
  codeBlockClassName,
  codeBlockKeepsLayout,
} from "../../utils/code-highlight";
import { getIdentity } from "../../utils/identity";
import { parseMarkdownToBlocks, computeListIndices } from "../../utils/parser";
import { foldUnchangedPlanDiff } from "../../utils/plan-diff-engine";
import type {
  PlanDiffBlock,
  PlanDiffFold,
  InlineDiffToken,
  InlineDiffWrap,
} from "../../utils/plan-diff-engine";
import type { QuickLabel } from "../../utils/quick-labels";
import { headingTag, hasText, nonEmpty } from "../../utils/values";
import { AnnotationToolbar } from "../annotation-toolbar";
import {
  BlockquoteBlock,
  BLOCKQUOTE_CLASS_NAME,
} from "../blocks/blockquote-block";
import { CommentPopover } from "../comment-popover";
import { FloatingQuickLabelPicker } from "../floating-quick-label-picker";
import { ListItemBody } from "../list-item-body";

/**
 * Which version a rendered chunk comes from: 'old' for a removed block and
 * the old half of a modified block, 'new' for everything else.
 */
const emptyAnnotations: never[] = [];
export type PlanDiffSide = "old" | "new";

/** Host renderer for one parsed markdown block (see `renderBlock`). */
export type PlanDiffBlockRenderer = (
  block: Block,
  orderedIndex: number | null,
  side: PlanDiffSide
) => React.ReactNode;

/** Provided only when a host passes `renderBlock`; absent, chunks render as always. */
const RenderBlockContext = createContext<PlanDiffBlockRenderer | null>(null);

interface PlanCleanDiffViewProps {
  blocks: PlanDiffBlock[];
  annotations?: Annotation[] | undefined;
  onAddAnnotation?: ((ann: Annotation) => void) | undefined;
  onSelectAnnotation?: ((id: string | null) => void) | undefined;
  selectedAnnotationId?: string | null | undefined;
  mode?: EditorMode | undefined;
  /**
   * When true (default), modified blocks that passed the qualification gate
   * render with inline word-level highlights. When false, every modified
   * block falls back to the stacked old-struck / new-green layout — the
   * "Classic" diff view exposed in the mode switcher.
   */
  wordLevel?: boolean | undefined;
  /**
   * Optional: render each parsed markdown block (headings, paragraphs, code,
   * tables, …) with the host's renderer instead of the view's built-in
   * simple one. Not used for inline word-level modified blocks. Absent, the
   * view renders exactly as before.
   */
  renderBlock?: PlanDiffBlockRenderer | undefined;
  /**
   * Optional: a left gutter on every block naming its source lines
   * ("11–12", "old 15–16"; a modified block shows both). Needs the line
   * ranges `computePlanDiff` fills. Absent, no gutter.
   */
  lineGutter?: boolean | undefined;
  /**
   * Optional: fold long runs of unchanged sections behind a "N unchanged
   * sections" row that expands in place (see `foldUnchangedPlanDiff`).
   */
  foldUnchanged?: boolean | undefined;
  /**
   * Optional: classes for unchanged blocks, replacing the default dimming
   * (`opacity-60 hover:opacity-100 transition-opacity`).
   */
  unchangedClassName?: string | undefined;
}

const DEFAULT_UNCHANGED_CLASS =
  "opacity-60 hover:opacity-100 transition-opacity";

export const PlanCleanDiffView: React.FC<PlanCleanDiffViewProps> = ({
  blocks,
  annotations = emptyAnnotations,
  onAddAnnotation,

  selectedAnnotationId = null,
  mode = "selection",
  wordLevel = true,
  renderBlock,
  lineGutter = false,
  foldUnchanged = false,
  unchangedClassName,
}) => {
  const modeRef = useRef<EditorMode>(mode);
  const onAddAnnotationRef = useRef(onAddAnnotation);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [hoveredBlock, setHoveredBlock] = useState<{
    element: HTMLElement;
    block: PlanDiffBlock;
    index: number;
    diffContext: Annotation["diffContext"];
  } | null>(null);
  const [isExiting, setIsExiting] = useState(false);

  const [commentPopover, setCommentPopover] = useState<{
    anchorEl: HTMLElement;
    contextText: string;
    initialText?: string;
    block: PlanDiffBlock;
    index: number;
    diffContext: Annotation["diffContext"];
  } | null>(null);

  const [quickLabelPicker, setQuickLabelPicker] = useState<{
    anchorEl: HTMLElement;
    block: PlanDiffBlock;
    index: number;
    diffContext: Annotation["diffContext"];
  } | null>(null);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    onAddAnnotationRef.current = onAddAnnotation;
  }, [onAddAnnotation]);

  // Clean up timers on unmount
  useEffect(
    () => () => {
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
      }
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
      }
    },
    []
  );

  // Scroll to selected annotation's diff block
  // Only depends on selectedAnnotationId — annotations ref is read but not a trigger
  const annotationsRef = useRef(annotations);
  React.useLayoutEffect(() => {
    annotationsRef.current = annotations;
  });

  useEffect((): (() => void) | undefined => {
    if (!hasText(selectedAnnotationId)) {
      return undefined;
    }

    const ann = annotationsRef.current.find(
      (a) => a.id === selectedAnnotationId
    );
    if (!(ann?.blockId?.startsWith("diff-block-") === true)) {
      return undefined;
    }

    const idx = ann.blockId.replace("diff-block-", "");
    const el = document.querySelector(`[data-diff-block-index="${idx}"]`);
    if (!el) {
      return undefined;
    }

    el.classList.add("annotation-highlight", "focused");
    el.scrollIntoView({ behavior: "smooth", block: "center" });

    const timer = setTimeout(() => {
      el.classList.remove("annotation-highlight", "focused");
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [selectedAnnotationId]);

  // Build set of annotated block IDs for highlight rings
  const annotatedBlockIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const ann of annotations) {
      if (ann.diffContext && ann.blockId) {
        set.add(ann.blockId);
      }
    }
    return set;
  }, [annotations]);

  /**
   * Resolve content for a diff block section (handles modified blocks with
   * old/new sides). For inline-diff modified blocks — one clickable target
   * with diffContext 'modified' — we capture BOTH sides in git-diff shape
   * so comments about a struck-through deleted word preserve that word in
   * the exported feedback, instead of sending only the new content.
   */
  const getBlockContent = useCallback(
    (block: PlanDiffBlock, diffContext: Annotation["diffContext"]) => {
      if (block.type === "modified") {
        if (diffContext === "removed") {
          return nonEmpty(block.oldContent) ?? block.content;
        }
        if (
          diffContext === "modified" &&
          hasText(block.oldContent) &&
          block.oldContent !== block.content
        ) {
          return `- ${block.oldContent.trimEnd()}\n+ ${block.content.trimEnd()}`;
        }
      }
      return block.content;
    },
    []
  );

  const createDiffAnnotation = useCallback(
    (
      block: PlanDiffBlock,
      index: number,
      diffContext: Annotation["diffContext"],
      type: AnnotationType,
      text?: string,
      images?: ImageAttachment[],
      isQuickLabel?: boolean,
      quickLabelTip?: string
    ) => {
      const content = getBlockContent(block, diffContext);
      const now = Date.now();

      const newAnnotation: Annotation = {
        id: `diff-${now}-${index}`,
        blockId: `diff-block-${index}`,
        startOffset: 0,
        endOffset: content.length,
        type,
        ...(text === undefined ? {} : { text }),
        originalText: content,
        createdA: now,
        author: getIdentity(),
        ...(images === undefined ? {} : { images }),
        ...(diffContext === undefined ? {} : { diffContext }),
        ...(isQuickLabel === true ? { isQuickLabel: true } : {}),
        ...(hasText(quickLabelTip) ? { quickLabelTip } : {}),
      };

      onAddAnnotationRef.current?.(newAnnotation);
    },
    [getBlockContent]
  );

  // Hover handlers
  const handleHover = useCallback(
    (
      element: HTMLElement,
      block: PlanDiffBlock,
      index: number,
      diffContext: Annotation["diffContext"]
    ) => {
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
        hoverTimeoutRef.current = null;
      }
      setIsExiting(false);
      if (!commentPopover && !quickLabelPicker) {
        setHoveredBlock({ element, block, index, diffContext });
      }
    },
    [commentPopover, quickLabelPicker]
  );

  const handleLeave = useCallback(() => {
    hoverTimeoutRef.current = setTimeout(() => {
      setIsExiting(true);
      exitTimerRef.current = setTimeout(() => {
        setHoveredBlock(null);
        setIsExiting(false);
        exitTimerRef.current = null;
      }, 150);
    }, 100);
  }, []);

  // Toolbar handlers
  const handleAnnotate = (type: AnnotationType) => {
    if (!hoveredBlock) {
      return;
    }
    createDiffAnnotation(
      hoveredBlock.block,
      hoveredBlock.index,
      hoveredBlock.diffContext,
      type
    );
    setHoveredBlock(null);
    setIsExiting(false);
  };

  const handleQuickLabel = (label: QuickLabel) => {
    if (!hoveredBlock) {
      return;
    }
    createDiffAnnotation(
      hoveredBlock.block,
      hoveredBlock.index,
      hoveredBlock.diffContext,
      AnnotationType.COMMENT,
      `${label.emoji} ${label.text}`,
      undefined,
      true,
      label.tip
    );
    setHoveredBlock(null);
    setIsExiting(false);
  };

  const handleToolbarClose = () => {
    setHoveredBlock(null);
    setIsExiting(false);
  };

  const handleRequestComment = (initialChar?: string) => {
    if (!hoveredBlock) {
      return;
    }
    const content = getBlockContent(
      hoveredBlock.block,
      hoveredBlock.diffContext
    );
    setCommentPopover({
      anchorEl: hoveredBlock.element,
      contextText: content.slice(0, 80),
      ...(initialChar === undefined ? {} : { initialText: initialChar }),
      block: hoveredBlock.block,
      index: hoveredBlock.index,
      diffContext: hoveredBlock.diffContext,
    });
    setHoveredBlock(null);
  };

  const handleCommentSubmit = (text: string, images?: ImageAttachment[]) => {
    if (!commentPopover) {
      return;
    }
    createDiffAnnotation(
      commentPopover.block,
      commentPopover.index,
      commentPopover.diffContext,
      AnnotationType.COMMENT,
      text,
      images
    );
    setCommentPopover(null);
  };

  const handleCommentClose = useCallback(() => {
    setCommentPopover(null);
  }, []);

  const handleFloatingQuickLabel = useCallback(
    (label: QuickLabel) => {
      if (!quickLabelPicker) {
        return;
      }
      createDiffAnnotation(
        quickLabelPicker.block,
        quickLabelPicker.index,
        quickLabelPicker.diffContext,
        AnnotationType.COMMENT,
        `${label.emoji} ${label.text}`,
        undefined,
        true,
        label.tip
      );
      setQuickLabelPicker(null);
    },
    [quickLabelPicker, createDiffAnnotation]
  );

  const handleQuickLabelPickerDismiss = useCallback(() => {
    setQuickLabelPicker(null);
  }, []);

  // Mode-aware click on hovered block
  const handleBlockClick = useCallback(
    (
      block: PlanDiffBlock,
      index: number,
      element: HTMLElement,
      diffContext: Annotation["diffContext"]
    ) => {
      if (modeRef.current === "redline") {
        createDiffAnnotation(
          block,
          index,
          diffContext,
          AnnotationType.DELETION
        );
      } else if (modeRef.current === "quickLabel") {
        setQuickLabelPicker({ anchorEl: element, block, index, diffContext });
      } else {
        // selection or comment → open the comment popover directly on click
        const content = getBlockContent(block, diffContext);
        setCommentPopover({
          anchorEl: element,
          contextText: content.slice(0, 80),
          block,
          index,
          diffContext,
        });
      }
    },
    [createDiffAnnotation, getBlockContent]
  );

  // Check if a block index has been annotated (for highlight ring)
  const isBlockAnnotated = (index: number) =>
    annotatedBlockIds.has(`diff-block-${index}`);

  // Fold state per fold key (expanded folds render their pieces in place).
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const toggleFold = useCallback((key: string) => {
    setExpandedFolds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);
  const segments = useMemo(
    () => (foldUnchanged ? foldUnchangedPlanDiff(blocks) : null),
    [blocks, foldUnchanged]
  );

  const renderDiffBlock = (
    block: PlanDiffBlock,
    index: number,
    key: React.Key
  ) => {
    const rendered = (
      <DiffBlockRenderer
        key={lineGutter ? undefined : key}
        block={block}
        index={index}
        hoveredIndex={hoveredBlock?.index ?? null}
        hoveredDiffContext={hoveredBlock?.diffContext}
        isBlockAnnotated={isBlockAnnotated}
        wordLevel={wordLevel}
        unchangedClassName={unchangedClassName}
        onHover={
          onAddAnnotation
            ? (el, diffContext) => {
                handleHover(el, block, index, diffContext);
              }
            : undefined
        }
        onLeave={onAddAnnotation ? handleLeave : undefined}
        onClick={
          onAddAnnotation
            ? (el, diffContext) => {
                handleBlockClick(block, index, el, diffContext);
              }
            : undefined
        }
      />
    );
    if (!lineGutter) {
      return rendered;
    }
    return (
      <GutterRow key={key} labels={blockGutterLabels(block)}>
        {rendered}
      </GutterRow>
    );
  };

  const renderFold = (fold: PlanDiffFold, index: number) => {
    const expanded = expandedFolds.has(fold.key);
    const noun = fold.sectionCount === 1 ? "section" : "sections";
    const row = expanded ? (
      <button
        type="button"
        data-plan-diff-fold=""
        aria-expanded
        onClick={() => {
          toggleFold(fold.key);
        }}
        className="annotation-exclude text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-primary/50 flex items-center gap-1.5 rounded-md px-2 py-1 text-xs focus-visible:ring-2 focus-visible:outline-none"
      >
        <FoldChevron expanded />
        Hide {fold.sectionCount} unchanged {noun}
      </button>
    ) : (
      <button
        type="button"
        data-plan-diff-fold=""
        aria-expanded={false}
        onClick={() => {
          toggleFold(fold.key);
        }}
        className="annotation-exclude bg-muted/40 text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-primary/50 flex w-full min-w-0 items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs focus-visible:ring-2 focus-visible:outline-none"
      >
        <FoldChevron expanded={false} />
        <span className="flex-none">
          {fold.sectionCount} unchanged {noun}
        </span>
        {fold.headings.length > 0 && (
          <span className="text-muted-foreground/70 min-w-0 truncate">
            · {fold.headings.join(" · ")}
          </span>
        )}
        <span className="ml-auto flex-none pl-2">Show</span>
      </button>
    );
    return (
      <React.Fragment key={fold.key}>
        {lineGutter ? (
          <GutterRow
            labels={
              expanded ? [] : [rangeLabel(fold.newStart, fold.newEnd) ?? ""]
            }
          >
            {row}
          </GutterRow>
        ) : (
          row
        )}
        {expanded &&
          fold.pieces.map((piece, i) =>
            renderDiffBlock(piece, index, `${fold.key}-${i}`)
          )}
      </React.Fragment>
    );
  };

  const body = segments
    ? segments.map((segment, i) =>
        segment.kind === "fold"
          ? renderFold(segment, i)
          : renderDiffBlock(segment.block, segment.index, `seg-${i}`)
      )
    : blocks.map((block, index) => renderDiffBlock(block, index, index));

  return (
    <div className="space-y-1">
      {renderBlock ? (
        <RenderBlockContext.Provider value={renderBlock}>
          {body}
        </RenderBlockContext.Provider>
      ) : (
        body
      )}

      {/* Block hover toolbar (selection mode) */}
      {hoveredBlock && !commentPopover && !quickLabelPicker && (
        <AnnotationToolbar
          element={hoveredBlock.element}
          positionMode="top-right"
          onAnnotate={handleAnnotate}
          onClose={handleToolbarClose}
          onRequestComment={handleRequestComment}
          onQuickLabel={handleQuickLabel}
          isExiting={isExiting}
          onMouseEnter={() => {
            if (hoverTimeoutRef.current) {
              clearTimeout(hoverTimeoutRef.current);
              hoverTimeoutRef.current = null;
            }
            setIsExiting(false);
          }}
          onMouseLeave={handleLeave}
        />
      )}

      {/* Comment popover */}
      {commentPopover && (
        <CommentPopover
          anchorEl={commentPopover.anchorEl}
          contextText={commentPopover.contextText}
          isGlobal={false}
          initialText={commentPopover.initialText}
          draftKey={`plan-diff:${commentPopover.index}:${commentPopover.diffContext}:${commentPopover.contextText}`}
          onSubmit={handleCommentSubmit}
          onClose={handleCommentClose}
          skillReferences
        />
      )}

      {/* Quick label picker */}
      {quickLabelPicker && (
        <FloatingQuickLabelPicker
          anchorEl={quickLabelPicker.anchorEl}
          onSelect={handleFloatingQuickLabel}
          onDismiss={handleQuickLabelPickerDismiss}
        />
      )}
    </div>
  );
};

// --- Line gutter + fold row (optional seams) ---

/** "11–12", or "14" for one line; null when the side has no lines. */
const rangeLabel = (start?: number, end?: number): string | null => {
  if (start === undefined) {
    return null;
  }
  return end !== undefined && end !== start ? `${start}–${end}` : `${start}`;
};

/** The gutter lines for one rendered diff block. */
const blockGutterLabels = (block: PlanDiffBlock): string[] => {
  const newLabel = rangeLabel(block.newStart, block.newEnd);
  const oldLabel = rangeLabel(block.oldStart, block.oldEnd);
  switch (block.type) {
    case "removed": {
      return hasText(oldLabel) ? [`old ${oldLabel}`] : [];
    }
    case "modified": {
      return [newLabel, hasText(oldLabel) ? `old ${oldLabel}` : null].filter(
        (l): l is string => Boolean(l)
      );
    }
    case "added":
    case "unchanged": {
      return hasText(newLabel) ? [newLabel] : [];
    }
    default: {
      return [];
    }
  }
};

/** A block beside its source-line gutter. The gutter is never selectable or part of a quote. */
// Baseline alignment puts the label beside the first line of text, past a
// heading's top margin.
const GutterRow: React.FC<{ labels: string[]; children: React.ReactNode }> = ({
  labels,
  children,
}) => (
  <div className="flex items-baseline gap-3">
    <div
      data-plan-diff-gutter=""
      aria-hidden="true"
      className="annotation-exclude text-muted-foreground/70 w-[4.5rem] flex-none text-right font-mono text-[11px] leading-4 tabular-nums select-none"
    >
      {labels.map((label, i) => (
        <div key={i}>{label}</div>
      ))}
    </div>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);

const FoldChevron: React.FC<{ expanded: boolean }> = ({ expanded }) => (
  <svg
    aria-hidden="true"
    className={`h-3 w-3 flex-none transition-transform ${expanded ? "rotate-90" : ""}`}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.5}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M9 6l6 6-6 6" />
  </svg>
);

// --- DiffBlockRenderer with hover support ---

interface DiffBlockRendererProps {
  block: PlanDiffBlock;
  index: number;
  hoveredIndex: number | null;
  hoveredDiffContext?: Annotation["diffContext"] | undefined;
  isBlockAnnotated: (index: number) => boolean;
  /** When false, force block-level fallback even if inlineTokens is populated. */
  wordLevel: boolean;
  /** Replaces the default unchanged-block dimming classes when set. */
  unchangedClassName?: string | undefined;
  onHover?:
    | ((element: HTMLElement, diffContext: Annotation["diffContext"]) => void)
    | undefined;
  onLeave?: (() => void) | undefined;
  onClick?:
    | ((element: HTMLElement, diffContext: Annotation["diffContext"]) => void)
    | undefined;
}

const DiffBlockRenderer: React.FC<DiffBlockRendererProps> = ({
  block,
  index,
  hoveredIndex,
  hoveredDiffContext,
  isBlockAnnotated,
  wordLevel,
  unchangedClassName,
  onHover,
  onLeave,
  onClick,
}) => {
  const hoverProps = (diffContext: Annotation["diffContext"]) =>
    onHover
      ? {
          onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
            onHover(e.currentTarget, diffContext);
          },
          onMouseLeave: () => {
            onLeave?.();
          },
          onClick: onClick
            ? (e: React.MouseEvent<HTMLElement>) => {
                onClick(e.currentTarget, diffContext);
              }
            : undefined,
          style: { cursor: "pointer" } as React.CSSProperties,
        }
      : {};

  const isHovered = (diffContext: Annotation["diffContext"]) =>
    hoveredIndex === index && hoveredDiffContext === diffContext;

  const ringClass = (diffContext: Annotation["diffContext"]) => {
    if (isHovered(diffContext)) {
      return "ring-1 ring-primary/30 rounded";
    }
    if (isBlockAnnotated(index)) {
      return "ring-2 ring-accent rounded outline-offset-2";
    }
    return "";
  };

  switch (block.type) {
    case "unchanged": {
      return (
        <div
          className={`plan-diff-unchanged ${unchangedClassName ?? DEFAULT_UNCHANGED_CLASS}`}
        >
          <MarkdownChunk content={block.content} />
        </div>
      );
    }

    case "added": {
      return (
        <div
          className={`plan-diff-added transition-shadow ${ringClass("added")}`}
          data-diff-block-index={index}
          {...hoverProps("added")}
        >
          <MarkdownChunk content={block.content} />
        </div>
      );
    }

    case "removed": {
      return (
        <div
          className={`plan-diff-removed decoration-destructive/30 line-through opacity-70 transition-shadow ${ringClass("removed")}`}
          data-diff-block-index={index}
          {...hoverProps("removed")}
        >
          <MarkdownChunk content={block.content} side="old" />
        </div>
      );
    }

    case "modified": {
      // When the engine populated inlineTokens, we render a single in-context
      // block with <ins>/<del> spans inside the structural wrapper. Falls
      // back to the stacked strike-through rendering when tokens are absent
      // (gate rejected: code/table/structural mismatch/inline-code hazard).
      if (wordLevel && block.inlineTokens && block.inlineWrap) {
        return (
          <InlineModifiedBlock
            tokens={block.inlineTokens}
            wrap={block.inlineWrap}
            index={index}
            ringClass={ringClass("modified")}
            hoverProps={hoverProps("modified")}
          />
        );
      }
      return (
        <div data-diff-block-index={index}>
          <div
            className={`plan-diff-removed decoration-destructive/30 line-through opacity-60 transition-shadow ${ringClass("removed")}`}
            {...hoverProps("removed")}
          >
            <MarkdownChunk content={block.oldContent ?? ""} side="old" />
          </div>
          <div
            className={`plan-diff-added transition-shadow ${ringClass("modified")}`}
            {...hoverProps("modified")}
          >
            <MarkdownChunk content={block.content} />
          </div>
        </div>
      );
    }

    default: {
      return null;
    }
  }
};

// --- Shared block-rendering style helpers ---
// Kept as module-scope constants so InlineModifiedBlock and SimpleBlockRenderer
// share a single source of truth for heading/paragraph/list-item styling.

const HEADING_STYLE_BY_LEVEL: Record<number, string> = {
  1: "text-2xl font-bold mb-4 mt-6 first:mt-0 tracking-tight",
  2: "text-xl font-semibold mb-3 mt-8 text-foreground/90",
  3: "text-base font-semibold mb-2 mt-6 text-foreground/80",
};
const HEADING_STYLE_FALLBACK = "text-base font-semibold mb-2 mt-4";
const headingStyleFor = (level: number): string =>
  nonEmpty(HEADING_STYLE_BY_LEVEL[level]) ?? HEADING_STYLE_FALLBACK;

const PARAGRAPH_CLASS = "mb-4 leading-relaxed text-foreground/90 text-[15px]";
const LIST_ITEM_ROW_CLASS = "flex items-start gap-3 my-1.5";
const listItemIndentRem = (level: number): string => `${level * 1.25}rem`;
const listItemTextClass = (isCheckbox: boolean, checked?: boolean): string =>
  `text-sm leading-relaxed ${isCheckbox && checked === true ? "text-muted-foreground line-through" : "text-foreground/90"}`;

// --- Inline word-diff renderer for modified blocks ---

interface InlineModifiedBlockProps {
  tokens: InlineDiffToken[];
  wrap: InlineDiffWrap;
  index: number;
  ringClass: string;
  hoverProps: {
    onMouseEnter?: ((e: React.MouseEvent<HTMLElement>) => void) | undefined;
    onMouseLeave?: (() => void) | undefined;
    onClick?: ((e: React.MouseEvent<HTMLElement>) => void) | undefined;
    style?: React.CSSProperties | undefined;
  };
}

/**
 * Renders a 'modified' diff block in-context: one structural wrapper
 * (h1-h6, p, or list-item div) containing a single InlineMarkdown parse
 * over a unified string with <ins>/<del> tags wrapping changed tokens.
 * Preserves markdown AST context across token boundaries (bold pairs,
 * links) which per-token rendering would break.
 */
const InlineModifiedBlock: React.FC<InlineModifiedBlockProps> = ({
  tokens,
  wrap,
  index,
  ringClass,
  hoverProps,
}) => {
  const unified = tokens
    .map((t) => {
      if (t.type === "added") {
        return `<ins>${t.value}</ins>`;
      }
      if (t.type === "removed") {
        return `<del>${t.value}</del>`;
      }
      return t.value;
    })
    .join("");

  // Modified blocks rendered inline carry BOTH additions and deletions, so
  // their border/background uses the amber "modified" class — not the green
  // "added" one. Inline <ins>/<del> word highlights render on top unchanged.
  const wrapperBase = `plan-diff-modified transition-shadow ${ringClass}`;
  const { style: hoverStyle, ...hoverRest } = hoverProps;

  if (wrap.type === "heading") {
    const level = nonEmpty(wrap.level) ?? 1;
    return React.createElement(
      headingTag(level),
      {
        "data-diff-block-index": index,
        className: [headingStyleFor(level), wrapperBase].join(" "),
        style: hoverStyle,
        ...hoverRest,
      },
      <InlineMarkdown text={unified} />
    );
  }

  if (wrap.type === "list-item") {
    const listLevel = wrap.listLevel ?? 0;
    const isCheckbox = wrap.checked !== undefined;
    return (
      <div
        data-diff-block-index={index}
        className={`${LIST_ITEM_ROW_CLASS} ${wrapperBase}`}
        style={{ marginLeft: listItemIndentRem(listLevel), ...hoverStyle }}
        {...hoverRest}
      >
        <ListItemBody
          level={listLevel}
          ordered={wrap.ordered}
          orderedIndex={wrap.orderedStart ?? 1}
          checked={wrap.checked}
          textClassName={listItemTextClass(isCheckbox, wrap.checked)}
          content={unified}
          renderInline={(text) => <InlineMarkdown text={text} />}
        />
      </div>
    );
  }

  // paragraph
  return (
    <p
      data-diff-block-index={index}
      className={`${PARAGRAPH_CLASS} ${wrapperBase}`}
      style={hoverStyle}
      {...hoverRest}
    >
      <InlineMarkdown text={unified} />
    </p>
  );
};

// --- Rendering components (unchanged from main) ---

const MarkdownChunk: React.FC<{ content: string; side?: PlanDiffSide }> = ({
  content,
  side = "new",
}) => {
  const renderBlock = useContext(RenderBlockContext);
  const blocks = React.useMemo(() => parseMarkdownToBlocks(content), [content]);
  // Compute ordered-list display indices across the entire chunk so every
  // list-item gets the right numeral even though we don't group here.
  // Non-list blocks pass through as `null` and act as streak-breaks — same
  // behavior as the main Viewer's per-group counter.
  const orderedIndices = React.useMemo(
    () => computeListIndices(blocks),
    [blocks]
  );

  if (renderBlock) {
    return (
      <>
        {blocks.map((block, i) => (
          <React.Fragment key={block.id}>
            {renderBlock(block, orderedIndices[i] ?? null, side)}
          </React.Fragment>
        ))}
      </>
    );
  }

  return (
    <>
      {blocks.map((block, i) => (
        <SimpleBlockRenderer
          key={block.id}
          block={block}
          orderedIndex={orderedIndices[i] ?? null}
        />
      ))}
    </>
  );
};

const parseRow = (line: string): string[] =>
  line
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

const SimpleBlockRenderer: React.FC<{
  block: Block;
  orderedIndex?: number | null | undefined;
}> = ({ block, orderedIndex }) => {
  switch (block.type) {
    case "heading": {
      const level = nonEmpty(block.level) ?? 1;
      return React.createElement(
        headingTag(level),
        { className: headingStyleFor(level) },
        <InlineMarkdown text={block.content} />
      );
    }

    case "blockquote": {
      // The document's quote renderer, without a block id (the diff view
      // keeps none): a prose quote renders as it always has, and a quote
      // with a code fence, a list or a nested quote renders them inside one
      // quote. Alerts keep the plain quote look they have always had here.
      if (block.alertKind) {
        const paragraphs = block.content.split(/\n\n+/u);
        return (
          <blockquote className={BLOCKQUOTE_CLASS_NAME}>
            {paragraphs.map((para, i) => (
              <p key={i} className={i > 0 ? "mt-2" : ""}>
                <InlineMarkdown text={para} />
              </p>
            ))}
          </blockquote>
        );
      }
      return <BlockquoteBlock block={{ ...block, id: undefined }} />;
    }

    case "list-item": {
      const listLevel = block.level ?? 0;
      const isCheckbox = block.checked !== undefined;
      return (
        <div
          className={LIST_ITEM_ROW_CLASS}
          style={{ marginLeft: listItemIndentRem(listLevel) }}
        >
          <ListItemBody
            level={listLevel}
            ordered={block.ordered}
            orderedIndex={orderedIndex}
            checked={block.checked}
            textClassName={listItemTextClass(isCheckbox, block.checked)}
            content={block.content}
            renderInline={(text) => <InlineMarkdown text={text} />}
          />
        </div>
      );
    }

    case "code": {
      return <SimpleCodeBlock block={block} />;
    }

    case "hr": {
      return <hr className="border-border/30 my-8" />;
    }

    case "table": {
      const lines = block.content.split("\n").filter((line) => line.trim());
      const [firstLine] = lines;
      if (firstLine === undefined) {
        return null;
      }
      const headers = parseRow(firstLine);
      const rows: string[][] = [];
      for (let i = 1; i < lines.length; i += 1) {
        const rawLine = lines[i];
        if (rawLine === undefined) {
          continue;
        }
        const line = rawLine.trim();
        if (/^[|\-:\s]+$/u.test(line)) {
          continue;
        }
        rows.push(parseRow(line));
      }
      return (
        <div className="my-4 overflow-x-auto">
          <table className="min-w-full border-collapse text-sm">
            <thead>
              <tr className="border-border border-b">
                {headers.map((header, i) => (
                  <th
                    key={i}
                    className="text-foreground/90 bg-muted/30 px-3 py-2 text-left font-semibold"
                  >
                    <InlineMarkdown text={header} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="border-border/50 border-b">
                  {row.map((cell, cellIdx) => (
                    <td key={cellIdx} className="text-foreground/80 px-3 py-2">
                      <InlineMarkdown text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    case "paragraph":
    case "directive":
    case "html":
    case "math": {
      return (
        <p className={PARAGRAPH_CLASS}>
          <InlineMarkdown text={block.content} />
        </p>
      );
    }
    default: {
      return null;
    }
  }
};

const SimpleCodeBlock: React.FC<{ block: Block }> = ({ block }) => {
  const codeRef = useRef<HTMLElement>(null);
  const fenceTheme = useFenceTheme();

  useEffect(() => {
    if (codeRef.current) {
      codeRef.current.className = codeBlockClassName(block.language);
      // Language-less fences stay plain (#1212) — applyHighlight never guesses.
      applyHighlight(
        codeRef.current,
        block.content,
        block.language,
        fenceTheme
      );
    }
  }, [block.content, block.language, fenceTheme]);

  return (
    <div className="group relative my-5">
      <pre className="bg-muted/50 border-border/30 overflow-x-auto rounded-lg border">
        <code
          ref={codeRef}
          className={codeBlockClassName(block.language)}
          data-keep-layout={
            codeBlockKeepsLayout(block.content) ? "" : undefined
          }
        >
          {block.content}
        </code>
      </pre>
      {hasText(block.language) && (
        <span className="text-muted-foreground/50 absolute top-2 right-2 font-mono text-[9px]">
          {block.language}
        </span>
      )}
    </div>
  );
};

/**
 * Block dangerous link protocols (javascript:, data:, vbscript:, file:) from
 * rendering as clickable anchors in the diff view. Plan content is attacker-
 * influenced (Claude pulls from source comments, READMEs, fetched URLs), so
 * a malicious `[click me](javascript:...)` link embedded in a plan must not
 * render as a live <a>. Mirrors the same guard in viewer.tsx; returns null
 * for blocked schemes so the caller can render the anchor text as plain
 * text instead of a clickable link.
 */
const DANGEROUS_PROTOCOL = /^\s*(?<part1>javascript|data|vbscript|file)\s*:/iu;
const sanitizeLinkUrl = (url: string): string | null => {
  if (DANGEROUS_PROTOCOL.test(url)) {
    return null;
  }
  return url;
};

const parseInline = (text: string): React.ReactNode[] => {
  const parts: React.ReactNode[] = [];
  let remaining = text;
  let key = 0;
  const nextKey = () => {
    const value = key;
    key += 1;
    return value;
  };
  let previousChar = "";

  const consumeDiffMarker = (): boolean => {
    // Plan-diff word markers: <ins>...</ins> and <del>...</del>. These are
    // emitted by PlanCleanDiffView's modified-block renderer when the
    // diff engine populates `inlineTokens`. Content is recursively parsed
    // so inline formatting inside a diff token (e.g., **bold** on an
    // added word) still renders.
    const match = /^<(?<part1>ins|del)>(?<part2>[\s\S]+?)<\/\1>/u.exec(
      remaining
    );
    if (match && match[1] !== undefined && match[2] !== undefined) {
      const [, tag] = match;
      const className =
        tag === "ins" ? "plan-diff-word-added" : "plan-diff-word-removed";
      if (tag === "ins") {
        parts.push(
          <ins key={nextKey()} className={className}>
            <InlineMarkdown text={match[2]} />
          </ins>
        );
      } else {
        parts.push(
          <del key={nextKey()} className={className}>
            <InlineMarkdown text={match[2]} />
          </del>
        );
      }
      remaining = remaining.slice(match[0].length);
      previousChar = nonEmpty(match[0].at(-1)) ?? previousChar;
      return true;
    }
    return false;
  };

  const consumeEmphasis = (): boolean => {
    // Bold: **text** ([\s\S]+? allows matching across hard line breaks)
    let match = /^\*\*(?<part1>[\s\S]+?)\*\*/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <strong key={nextKey()} className="font-semibold">
          <InlineMarkdown text={match[1]} />
        </strong>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = nonEmpty(match[0].at(-1)) ?? previousChar;
      return true;
    }

    // Italic: *text* or _text_ (avoid intraword underscores)
    match = /^\*(?<part1>[\s\S]+?)\*/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <em key={nextKey()}>
          <InlineMarkdown text={match[1]} />
        </em>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = nonEmpty(match[0].at(-1)) ?? previousChar;
      return true;
    }

    match = /\w/u.test(previousChar)
      ? null
      : /^_(?<part1>[^_\s](?:[\s\S]*?[^_\s])?)_(?!\w)/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <em key={nextKey()}>
          <InlineMarkdown text={match[1]} />
        </em>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = nonEmpty(match[0].at(-1)) ?? previousChar;
      return true;
    }
    return false;
  };

  const consumeCodeOrLink = (): boolean => {
    let match = /^`(?<part1>[^`]+)`/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <code
          key={nextKey()}
          className="bg-muted rounded px-1.5 py-0.5 font-mono text-sm"
        >
          {match[1]}
        </code>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = nonEmpty(match[0].at(-1)) ?? previousChar;
      return true;
    }

    match = /^\[(?<part1>[^\]]+)\]\((?<part2>[^)]+)\)/u.exec(remaining);
    if (match && match[1] !== undefined && match[2] !== undefined) {
      // Recursively parse the anchor text so <ins>/<del> diff tags (and
      // other inline markdown) inside the link render correctly instead of
      // showing up as literal HTML tag text. Sanitize the href: dangerous
      // schemes (javascript:, data:, vbscript:, file:) are rendered as
      // plain text instead of a live anchor to block XSS via plan content.
      const safeHref = sanitizeLinkUrl(match[2]);
      if (safeHref === null) {
        parts.push(
          <span key={nextKey()}>
            <InlineMarkdown text={match[1]} />
          </span>
        );
      } else {
        parts.push(
          <a
            key={nextKey()}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:text-primary/80 underline underline-offset-2"
          >
            <InlineMarkdown text={match[1]} />
          </a>
        );
      }
      remaining = remaining.slice(match[0].length);
      previousChar = nonEmpty(match[0].at(-1)) ?? previousChar;
      return true;
    }
    return false;
  };

  const consumeBreak = (): boolean => {
    // Hard line break: two+ trailing spaces + newline, or backslash + newline
    const match = / {2,}\n|\\\n/u.exec(remaining);
    if (match && match.index !== undefined) {
      const before = remaining.slice(0, match.index);
      if (before) {
        parts.push(<InlineMarkdown key={nextKey()} text={before} />);
      }
      parts.push(<br key={nextKey()} />);
      remaining = remaining.slice(match.index + match[0].length);
      previousChar = "\n";
      return true;
    }
    return false;
  };

  while (remaining.length > 0) {
    if (
      consumeDiffMarker() ||
      consumeEmphasis() ||
      consumeCodeOrLink() ||
      consumeBreak()
    ) {
      continue;
    }
    // Include '<' so the loop re-enters when an <ins>/<del> tag is next,
    // rather than swallowing it as plain text.
    const nextSpecial = remaining.slice(1).search(/[*_`[!<]/u);
    if (nextSpecial === -1) {
      parts.push(remaining);
      previousChar = nonEmpty(remaining.at(-1)) ?? previousChar;
      break;
    } else {
      const plainText = remaining.slice(0, nextSpecial + 1);
      parts.push(plainText);
      remaining = remaining.slice(nextSpecial + 1);
      previousChar = nonEmpty(plainText.at(-1)) ?? previousChar;
    }
  }

  return parts;
};
const InlineMarkdown: React.FC<{ text: string }> = ({ text }) =>
  parseInline(text);
