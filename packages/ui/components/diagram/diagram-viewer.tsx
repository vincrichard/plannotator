import { buildDiagramAnchorValue } from "@plannotator/core/diagram-anchor";
import type {
  DiagramAnchor,
  DiagramKind,
  DiagramTarget,
} from "@plannotator/core/diagram-anchor";
import {
  useLayoutEffect,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { diagramFamilyOf } from "../../utils/diagram-anchor";
import { diagramFinder } from "../../utils/diagram-render";
import type { DiagramTheme } from "../../utils/diagram-render";
import type { CallbackResult } from "../../utils/values";
import { DiagramCanvas } from "./diagram-canvas";
import type {
  DiagramCanvasHandle,
  DiagramEscapeOutcome,
} from "./diagram-canvas";
import { DiagramComposer } from "./diagram-composer";
import { DiagramOverlay } from "./diagram-overlay";
import { useDiagramComments } from "./use-diagram-comments";
import type {
  DiagramComment,
  DiagramCreateComment,
} from "./use-diagram-comments";
import { useDiagramRender } from "./use-diagram-render";
import type { DiagramRenderState } from "./use-diagram-render";
import { useDiagramSourceDraft } from "./use-diagram-source-draft";
import type { SaveResult } from "./use-diagram-source-draft";

/**
 * The one diagram viewer: the canvas with its overlay, the Source pane on
 * its LEFT (stacked under it on the phone) when the host can save, the
 * parse-error strip over a dimmed last-good render. It takes the diagram
 * source and the host's comments on it, and reports a new comment through
 * `onCreateComment`; the comments rail, storage and identity are the
 * host's. Plannotator's fence blocks render through it in the document
 * (`components/diagram-block`) and again at full size in the popout; a host
 * with its own document store renders it wherever a diagram lives.
 */
/**
 * The Source pane is CodeMirror, and a viewer that can never open one (every
 * fence in a Plannotator document today: no host passes `onSave`) must not
 * carry it. It loads on the first open of the pane and never before, so the
 * editor stays out of the document-read closure of a chunked host.
 */
const DiagramSourcePane = lazy(async () => {
  const module = await import("./diagram-source-pane");
  return { default: module.DiagramSourcePane };
});

/** The pane's box while its chunk loads: same class list, so the split it
 * opens into is already the right size and nothing jumps when it lands.
 * Never `null` here — that would collapse the row back onto the canvas. */
const PANE_CLASS =
  "order-last min-h-0 shrink-0 basis-2/5 border-t border-border md:order-first md:w-80 md:basis-auto md:border-r md:border-t-0";

/** A question typed in the composer, asked about the part instead of saved
 * as a comment. The anchor is the one a comment there would carry (its
 * `sourceLine` already in document lines). Resolve false (or throw) to keep
 * the draft open; anything else closes it. */
export type DiagramAskAI = (
  question: string,
  anchor: DiagramAnchor,
  additionalTargets: readonly DiagramTarget[]
) => CallbackResult<boolean | Promise<CallbackResult<boolean>>>;

/** A part chosen for a comment the host composes (`onHostDraft`). */
export interface DiagramHostDraft {
  /** The anchor a comment there carries (its `sourceLine` in document lines). */
  readonly anchor: DiagramAnchor;
  /** Drop the draft: the part's ring goes. A draft already replaced ignores it. */
  readonly cancel: () => void;
}

export interface DiagramViewerProps {
  readonly kind: DiagramKind;
  /** The diagram text. With `onSave` this is the saved baseline the pane's
   * draft starts from; without it, what the canvas renders. */
  readonly source: string;
  readonly theme: DiagramTheme;
  readonly comments: readonly DiagramComment[];
  /** A comment composed on a part. Absent: clicks open nothing. */
  readonly onCreateComment?: DiagramCreateComment | undefined;
  /** Opt-in host capability: the composer handed to the host. A click on a
   * part reports it here (null when the draft closes) and no composer is
   * drawn; the host saves the comment and passes it back in `comments`.
   * Absent: unchanged. */
  readonly onHostDraft?: ((draft: DiagramHostDraft | null) => void) | undefined;
  /** Ask AI from the composer. Absent: the composer offers no Ask AI. */
  readonly onAskAI?: DiagramAskAI | undefined;
  /** Save the pane's text. Absent: there is no Source pane. */
  readonly onSave?: ((source: string) => Promise<SaveResult>) | undefined;
  /** With `onSave`: show the pane read-only (no edit access). */
  readonly readOnlySource?: boolean | undefined;
  /** Whether the Source pane is open (the host owns the toggle). */
  readonly sourceOpen?: boolean | undefined;
  readonly selectedCommentId?: string | null | undefined;
  readonly onSelectComment?: ((id: string | null) => void) | undefined;
  /** The comments whose part is gone from the current render, once per
   * membership change, after every render. */
  readonly onUnanchoredChange?:
    | ((ids: ReadonlySet<string>) => void)
    | undefined;
  /** Every comment's verdict (true: its part is in this render), whenever
   * a verdict or the comment list changes. */
  readonly onResolutionChange?:
    | ((resolution: ReadonlyMap<string, boolean>) => void)
    | undefined;
  /** Escape with no composer open and nothing selected: a popout closes. */
  readonly onDismiss?: (() => void) | undefined;
  /** A stable prefix for the rendered element ids; two viewers over one
   * document need two. */
  readonly renderId?: string | undefined;
  /** Lines to add so a comment's `sourceLine` names DOCUMENT lines: 0 when
   * the document is the diagram, the fence's opening line for a fence. */
  readonly sourceLineOffset?: number | undefined;
  /** Shift-click targets one comment may also cover. Default 0: a comment
   * covers one part. */
  readonly maxAdditionalTargets?: number | undefined;
  /** Commenting is off, and this is why (shown in place of the composer). */
  readonly commentingDisabledReason?: string | undefined;
  /** Bumped by the host's Retry after a failed engine load. */
  readonly retryToken?: number | undefined;
  /** Every render state change (the host sizes itself, shows its own
   * pending or error chrome). */
  readonly onRenderState?: ((state: DiagramRenderState) => void) | undefined;
  /** What to show while there is no svg yet (the first render pending, or
   * the first render failed). Default: a quiet status line. */
  readonly renderFallback?:
    | ((state: DiagramRenderState) => ReactNode)
    | undefined;
  /** Take the keyboard on mount (a popout). */
  readonly autoFocus?: boolean | undefined;
  readonly className?: string | undefined;
  /** Classes for the canvas host. The canvas lets a finger scroll the page
   * past it (`touch-action: pan-y`); a viewer that owns the whole screen
   * passes `touch-none`. */
  readonly canvasClassName?: string | undefined;
}

export const DiagramViewer = ({
  kind,
  source,
  theme,
  comments,
  onCreateComment,
  onHostDraft,
  onAskAI,
  onSave,
  readOnlySource = false,
  sourceOpen = false,
  selectedCommentId = null,
  onSelectComment,
  onUnanchoredChange,
  onResolutionChange,
  onDismiss,
  renderId = "diagram",
  sourceLineOffset = 0,
  maxAdditionalTargets = 0,
  commentingDisabledReason,
  retryToken,
  onRenderState,
  renderFallback,
  autoFocus,
  className,
  canvasClassName,
}: DiagramViewerProps) => {
  const finder = diagramFinder(kind);
  const familyOf = useCallback(
    (svg: Element) =>
      kind === "graphviz" ? ("graphviz" as const) : diagramFamilyOf(svg),
    [kind]
  );
  const hasPane = onSave !== undefined;
  const editable = hasPane && !readOnlySource;

  const draft = useDiagramSourceDraft({ source, editable, onSave });
  const rendered = hasPane ? draft.preview : source;
  const savedSource = hasPane ? draft.baseline : source;
  const sourceDirty = hasPane && draft.dirty;

  const render = useDiagramRender(
    kind,
    renderId,
    rendered,
    theme,
    retryToken === undefined ? {} : { retryToken }
  );
  useEffect(() => {
    onRenderState?.(render);
  }, [onRenderState, render]);

  const [svgRoot, setSvgRoot] = useState<SVGSVGElement | null>(null);
  const onSvgRoot = useCallback((root: SVGSVGElement | null) => {
    setSvgRoot(root);
  }, []);

  const canCreate =
    onCreateComment !== undefined ||
    commentingDisabledReason !== undefined ||
    onHostDraft !== undefined;
  const commentsState = useDiagramComments({
    finder,
    svgRoot,
    renderId: render.renderId,
    renderVersion: render.renderVersion,
    comments,
    savedSource,
    sourceLineOffset,
    sourceDirty,
    maxAdditionalTargets,
    canCreate,
    onCreateComment,
    onSelectComment,
    onUnanchoredChange,
    onResolutionChange,
    familyOf,
  });

  // The selected comment's source line for the pane's gutter mark. The
  // anchor names DOCUMENT lines; the pane shows the diagram text.
  const markedLines = useMemo(() => {
    if (selectedCommentId === null) {
      return null;
    }
    const line = comments.find((entry) => entry.id === selectedCommentId)
      ?.anchor.sourceLine;
    if (line === null || line === undefined) {
      return null;
    }
    return [line[0] - sourceLineOffset, line[1] - sourceLineOffset] as const;
  }, [comments, selectedCommentId, sourceLineOffset]);

  const onEscape = useCallback((): DiagramEscapeOutcome => {
    if (commentsState.composer !== null) {
      commentsState.cancel();
      return "consumed";
    }
    if (selectedCommentId !== null && onSelectComment !== undefined) {
      onSelectComment(null);
      return "consumed";
    }
    onDismiss?.();
    return "pass";
  }, [commentsState, onDismiss, onSelectComment, selectedCommentId]);

  // Closing the pane only closes an open composer so the layout shift does
  // not strand it; the draft survives a reopen.
  const cancelComposer = commentsState.cancel;
  useEffect(() => {
    if (!sourceOpen) {
      cancelComposer();
    }
  }, [cancelComposer, sourceOpen]);

  // The composer handed to the host: the draft's part goes out, and the
  // host's cancel closes it only while it is still the open one.
  const onHostDraftRef = useRef(onHostDraft);
  useLayoutEffect(() => {
    onHostDraftRef.current = onHostDraft;
  });
  const openComposer = commentsState.composer;
  const openComposerRef = useRef(openComposer);
  useLayoutEffect(() => {
    openComposerRef.current = openComposer;
  });
  const hostComposes = onHostDraft !== undefined;
  useEffect(() => {
    const report = onHostDraftRef.current;
    if (!hostComposes || !report) {
      return;
    }
    if (openComposer === null) {
      report(null);
      return;
    }
    report({
      anchor: buildDiagramAnchorValue(
        openComposer.primary.target,
        openComposer.sourceLine
      ),
      cancel: () => {
        if (openComposerRef.current === openComposer) {
          cancelComposer();
        }
      },
    });
  }, [cancelComposer, hostComposes, openComposer]);

  // Ask AI asks about the part the draft is on; the host's handler decides
  // whether the question was taken, and a taken question closes the draft
  // exactly as the markdown composer closes.
  const composerDraft = commentsState.composer;
  const askFromComposer = useMemo(():
    | ((question: string) => Promise<boolean>)
    | undefined => {
    if (
      onAskAI === undefined ||
      composerDraft === null ||
      onCreateComment === undefined
    ) {
      return undefined;
    }
    return async (question: string): Promise<boolean> => {
      const anchor = buildDiagramAnchorValue(
        composerDraft.primary.target,
        composerDraft.sourceLine
      );
      const accepted = await onAskAI(
        question,
        anchor,
        composerDraft.additional.map((extra) => extra.target)
      );
      if (accepted === false) {
        return false;
      }
      cancelComposer();
      return true;
    };
  }, [cancelComposer, composerDraft, onAskAI, onCreateComment]);

  const overlay = useCallback(
    (handle: DiagramCanvasHandle) => (
      <DiagramOverlay
        handle={handle}
        resolved={commentsState.resolved}
        hover={commentsState.hover}
        composer={commentsState.composer}
        selectedCommentId={selectedCommentId}
        onSelectComment={onSelectComment}
        renderComposer={(anchorRect) =>
          commentsState.composer === null || hostComposes ? null : (
            <DiagramComposer
              key={`${commentsState.composer.primary.target.id ?? ""}:${commentsState.composer.primary.target.from ?? ""}:${commentsState.composer.primary.target.to ?? ""}`}
              draft={commentsState.composer}
              anchorRect={anchorRect}
              hostWidth={
                handle.hostRef.current?.getBoundingClientRect().width ?? 0
              }
              sourceDirty={sourceDirty}
              submitting={commentsState.submitting}
              error={commentsState.submitError}
              {...(commentingDisabledReason === undefined
                ? {}
                : { disabledReason: commentingDisabledReason })}
              onSubmit={(text) => {
                void commentsState.submit(text);
              }}
              onCancel={cancelComposer}
              {...(askFromComposer === undefined
                ? {}
                : { onAskAI: askFromComposer })}
            />
          )
        }
      />
    ),
    [
      cancelComposer,
      askFromComposer,
      commentingDisabledReason,
      commentsState,
      hostComposes,
      onSelectComment,
      selectedCommentId,
      sourceDirty,
    ]
  );

  const showFallback = render.svgNode === null;

  const renderRenderContent = () => {
    if (render.error === null) {
      if (render.pending) {
        return "Rendering diagram…";
      }
      return "Nothing to render yet.";
    }
    return `The diagram does not parse${render.error.line === null ? "" : ` (line ${render.error.line})`}: ${render.error.message}`;
  };
  const handleCommentsStateClickElement = commentsState.clickElement;
  const handleCommentsStateSetHoverElement = commentsState.setHoverElement;
  const renderDiagram = () => (
    <div className="relative min-h-0 min-w-0 flex-1">
      {showFallback ? (
        <div data-diagram-fallback="" className="h-full min-h-0 w-full">
          {renderFallback === undefined ? (
            <div
              className="text-muted-foreground flex h-full items-center justify-center p-4 text-xs"
              aria-live="polite"
            >
              {renderRenderContent()}
            </div>
          ) : (
            renderFallback(render)
          )}
        </div>
      ) : (
        <DiagramCanvas
          svgNode={render.svgNode}
          targetSelector={finder.targetSelector}
          pickTarget={commentsState.pickTarget}
          {...(canvasClassName === undefined
            ? {}
            : { className: canvasClassName })}
          dimmed={render.error !== null}
          onSvgRoot={onSvgRoot}
          onHoverElement={handleCommentsStateSetHoverElement}
          onClickElement={handleCommentsStateClickElement}
          onEscape={onEscape}
          overlay={overlay}
          {...(autoFocus === undefined ? {} : { autoFocus })}
        >
          {render.error !== null && (
            <div
              data-diagram-parse-error=""
              role="alert"
              className="border-warning/40 bg-card/95 absolute inset-x-3 top-3 z-10 rounded-md border px-3 py-2 text-xs shadow-lg backdrop-blur"
            >
              <div className="text-foreground font-medium">
                {render.error.line === null
                  ? "The diagram does not parse"
                  : `The diagram does not parse (line ${render.error.line})`}
              </div>
              <div className="text-muted-foreground mt-0.5">
                {render.error.message}
                {" The last good render stays below."}
              </div>
            </div>
          )}
          {/* The chip earns its place only while the pane is closed (the
                draft survives a close); with the pane open its header carries
                the one "Draft · unsaved". */}
          {editable && draft.dirty && !sourceOpen && (
            <span
              data-diagram-preview-state=""
              className="border-border bg-card/85 text-muted-foreground absolute top-3 left-3 z-10 rounded-sm border px-1.5 py-0.5 text-[10px] backdrop-blur"
            >
              Draft preview · unsaved
            </span>
          )}
        </DiagramCanvas>
      )}
    </div>
  );
  return (
    // `annotation-exclude`: the document's text highlighter never enters a
    // diagram, so a text restore can never wrap a <mark> inside the svg.
    <div
      data-diagram-viewer=""
      className={cn(
        "annotation-exclude flex h-full min-h-0 w-full flex-col md:flex-row",
        className
      )}
    >
      {/* The pane comes FIRST in the row (owner ruling: the source sits on
          the left of the diagram while editing). On the phone the row is a
          column and the pane stays stacked UNDER the canvas, which
          `order-last` keeps while `md:order-first` puts it left from `md`. */}
      {hasPane && sourceOpen && (
        <Suspense
          fallback={
            <div
              data-diagram-source-pane-pending=""
              aria-hidden="true"
              className={PANE_CLASS}
            />
          }
        >
          <DiagramSourcePane
            draft={draft}
            editable={editable}
            markedLines={markedLines}
            className={PANE_CLASS}
          />
        </Suspense>
      )}
      {renderDiagram()}
    </div>
  );
};
