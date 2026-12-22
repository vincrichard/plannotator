/**
 * The guide viewer inside the Inbox: Plannotator's guide chain
 * (`@plannotator/guide-viewer`'s GuideView) with the Inbox as its GuideHost,
 * over Plannotator's own `AllFilesCodeView`, the renderer guides.show uses
 * (apps/guides-show/viewer/read-only-diff-renderer.tsx), so the diff panes are
 * the ones Plannotator draws. With `comments`, the diffs take line and range
 * comments through the review app's own selection, toolbar and inline
 * comments (`commentOnly`: nothing else of the review app, which needs its
 * server); without, they are read-only, as on guides.show and the phone.
 *
 * Mounted only through GuidePane's dynamic import (`#guide-reader`,
 * tests/entry-assets.test.ts). The single-file build inlines it: its bytes
 * ship in inbox.html and its modules (the guide chain, the diff renderer) run
 * at page load; what waits for Open is the mount, the diff render and the
 * highlighter, as with every lazy runtime in Plannotator's single-file apps.
 * No new Tailwind classes here or in the chain. The comment cards, toolbar
 * and suggestion blocks are styled by packages/review-editor/comments.css,
 * which apps/inbox/index.css imports (guides.show gets it through
 * review-editor's index.css; its pinned manifest follows the viewer build).
 */

import type { CodeGuideData } from "@plannotator/core/guide";
import type { GuideSnapshot } from "@plannotator/core/guide-format";
import { GuideHostProvider, GuideView } from "@plannotator/guide-viewer";
import type {
  GuideDiffRendererContext,
  GuideDiffRendererProps,
} from "@plannotator/guide-viewer";
import { parseDiffToFiles } from "@plannotator/guide-viewer/diff-parser";
import { engineLabel } from "@plannotator/guide-viewer/guide-viewer";
import { AllFilesCodeView } from "@plannotator/review-editor/components/all-files-code-view";
import type { AllFilesCodeViewProps } from "@plannotator/review-editor/components/all-files-code-view";
import { extractLinesFromPatch } from "@plannotator/review-editor/utils/patch-parser";
import { useConfigValue } from "@plannotator/ui/config";
import type {
  CodeAnnotation,
  CodeAnnotationType,
  ConventionalDecoration,
  ConventionalLabel,
  TokenAnnotationMeta,
} from "@plannotator/ui/types";
import { useCallback, useMemo, useState } from "react";
import type { FC } from "react";

import { useLatest } from "../lifecycle";
import { noop } from "../values";
import type ReaderShape from "./reader-module";
import type { GuideReaderProps } from "./types";

/** A line range the review app selects on (Pierre's). */
type SelectedLineRange = NonNullable<AllFilesCodeViewProps["pendingSelection"]>;

const NO_ANNOTATIONS: never[] = [];

/** One card's comment wiring: the review app's annotation props of `AllFilesCodeView`. */
export interface GuideDiffComments {
  annotations: CodeAnnotation[];
  selectedAnnotationId: string | null;
  scrollTargetAnnotation: { id: string; token: number } | null;
  pendingSelection: SelectedLineRange | null;
  onLineSelection: (range: SelectedLineRange | null) => void;
  onAddAnnotationForFile: (
    filePath: string,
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
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
}

const NO_COMMENTS: GuideDiffComments = {
  annotations: NO_ANNOTATIONS,
  selectedAnnotationId: null,
  scrollTargetAnnotation: null,
  pendingSelection: null,
  onLineSelection: noop,
  onAddAnnotationForFile: noop,
  onEditAnnotation: noop,
  onSelectAnnotation: noop,
  onDeleteAnnotation: noop,
};

/** Line comments on, or a read-only diff. */
const commentWiring = (comments: GuideDiffComments | undefined) => ({
  readOnly: !comments,
  commentOnly: comments !== undefined,
  ...(comments ?? NO_COMMENTS),
});

/**
 * The diff renderer, configured from Plannotator's diff settings like guides.show's (the surface's reader draws with it too).
 * `compactTouchLayout` is the review app's own phone header (the surface passes it): the full path, its ellipsis at the leading edge
 * only when it does not fit, and 44 pt targets. `comments` turns on line comments; without it the diff is read-only.
 */
export const GuideDiff: FC<
  GuideDiffRendererProps & {
    compactTouchLayout?: boolean;
    comments?: GuideDiffComments;
  }
> = ({ comments, ...props }) => {
  const diffStyle = useConfigValue("diffStyle");
  const diffOverflow = useConfigValue("diffOverflow");
  const diffIndicators = useConfigValue("diffIndicators");
  const lineDiffType = useConfigValue("diffLineDiffType");
  const showLineNumbers = useConfigValue("diffShowLineNumbers");
  const showBackground = useConfigValue("diffShowBackground");
  const expandUnchanged = useConfigValue("diffExpandUnchanged");
  const fontFamily = useConfigValue("diffFontFamily");
  const fontSize = useConfigValue("diffFontSize");
  return (
    <AllFilesCodeView
      {...props}
      {...commentWiring(comments)}
      contextExpansionAvailable={false}
      diffStyle={diffStyle}
      diffOverflow={diffOverflow}
      diffIndicators={diffIndicators}
      lineDiffType={lineDiffType}
      disableLineNumbers={!showLineNumbers}
      disableBackground={!showBackground}
      expandUnchanged={expandUnchanged}
      {...(fontFamily ? { fontFamily } : {})}
      {...(fontSize ? { fontSize } : {})}
    />
  );
};

/** The provenance line guides.show draws under the counts: repository, branch, the reviewed range. */
const sourceLine = (snapshot: GuideSnapshot): string =>
  [snapshot.source.repo, snapshot.source.branch, snapshot.review.gitRef]
    .filter(Boolean)
    .join(" · ");

/** Where a chosen comment is, for the card and the line to bring into view. */
const revealOf = (
  scrollTarget: { id: string; token: number } | null,
  annotations: readonly CodeAnnotation[]
) => {
  const target =
    scrollTarget && annotations.find((a) => a.id === scrollTarget.id);
  return target
    ? {
        path: target.filePath,
        token: scrollTarget.token,
        lineNumber: target.lineStart,
        side: target.side,
      }
    : null;
};

const newCommentId = (): string =>
  `ann-guide-${typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;

export default function GuideReader({
  snapshot,
  reviewed,
  onReviewedChange,
  comments,
}: GuideReaderProps) {
  const files = useMemo(
    () => parseDiffToFiles(snapshot.review.rawPatch),
    [snapshot.review.rawPatch]
  );
  const guide = useMemo<CodeGuideData>(
    () => ({
      ...(snapshot.guide.focused ? { focused: snapshot.guide.focused } : {}),
      title: snapshot.guide.title,
      intent: snapshot.guide.intent,
      sections: snapshot.guide.sections,
      ...(snapshot.guide.unplacedFiles === undefined
        ? {}
        : { unplacedFiles: snapshot.guide.unplacedFiles }),
      reviewed: [...snapshot.guide.reviewed],
    }),
    [snapshot.guide]
  );
  const ticks = useMemo(
    () =>
      guide.sections.map(
        (_, i) => reviewed[i] ?? snapshot.guide.reviewed[i] ?? false
      ),
    [guide.sections, reviewed, snapshot.guide.reviewed]
  );
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
  const toggle = useCallback(
    (index: number) => {
      onReviewedChange(ticks.map((value, i) => (i === index ? !value : value)));
    },
    [ticks, onReviewedChange]
  );

  // Line comments: the selection the toolbar opens on, as the review app keeps it (one, on the focused card).
  const [pendingSelection, setPendingSelection] =
    useState<SelectedLineRange | null>(null);

  const commentsRef = useLatest(comments);
  const pendingRef = useLatest(pendingSelection);
  const commentAnnotations = comments?.annotations;
  const annotations = useMemo(
    () => (commentAnnotations ? [...commentAnnotations] : NO_ANNOTATIONS),
    [commentAnnotations]
  );
  const addComment = useCallback<GuideDiffComments["onAddAnnotationForFile"]>(
    (
      filePath,
      type,
      text,
      suggestedCode,
      originalCode,
      conventionalLabel,
      decorations,
      tokenMeta
    ) => {
      const range = pendingRef.current;
      const wiring = commentsRef.current;
      if (!range || !wiring) {
        return;
      }
      const lineStart = Math.min(range.start, range.end);
      const lineEnd = Math.max(range.start, range.end);
      const side = range.side === "additions" ? "new" : "old";
      const file = files.find((f) => f.path === filePath);
      // The lines as the person read them, quoted in the reply.
      const selectedText = file
        ? extractLinesFromPatch(file.patch, lineStart, lineEnd, side)
        : "";
      wiring.onSave({
        id: newCommentId(),
        type,
        scope: "line",
        filePath,
        lineStart,
        lineEnd,
        side,
        ...(text === undefined ? {} : { text }),
        ...(suggestedCode === undefined ? {} : { suggestedCode }),
        ...(originalCode === undefined ? {} : { originalCode }),
        ...(tokenMeta && {
          charStart: tokenMeta.charStart,
          charEnd: tokenMeta.charEnd,
          tokenText: tokenMeta.tokenText,
        }),
        ...(selectedText && { selectedText }),
        createdAt: Date.now(),
        ...(conventionalLabel === undefined ? {} : { conventionalLabel }),
        ...(decorations === undefined ? {} : { decorations }),
      });
      setPendingSelection(null);
    },
    [files, pendingRef, commentsRef]
  );
  const editComment = useCallback<GuideDiffComments["onEditAnnotation"]>(
    (id, text, suggestedCode, originalCode, conventionalLabel, decorations) => {
      const wiring = commentsRef.current;
      const before = wiring?.annotations.find((a) => a.id === id);
      if (!wiring || !before) {
        return;
      }
      const next: CodeAnnotation = {
        ...before,
        ...(text !== undefined && { text }),
        ...(suggestedCode !== undefined && { suggestedCode }),
        ...(originalCode !== undefined && { originalCode }),
        // null clears the label; undefined keeps it.
        ...(conventionalLabel !== undefined &&
          conventionalLabel !== null && { conventionalLabel }),
        ...(decorations !== undefined && { decorations }),
      };
      if (conventionalLabel === null) {
        delete next.conventionalLabel;
      }
      wiring.onSave(next);
    },
    [commentsRef]
  );
  const selectComment = useCallback(
    (id: string | null) => commentsRef.current?.onSelect(id),
    [commentsRef]
  );
  const deleteComment = useCallback(
    (id: string) => commentsRef.current?.onDelete(id),
    [commentsRef]
  );

  // A comment chosen in the panel: its file's card comes into view first.
  const scrollTarget = comments?.scrollTarget ?? null;
  // Only a new target moves the view, not an edit of the comments.
  const [reveal, setReveal] = useState(() => ({
    scrollTarget,
    file: revealOf(scrollTarget, annotations),
  }));
  if (reveal.scrollTarget !== scrollTarget) {
    setReveal({ scrollTarget, file: revealOf(scrollTarget, annotations) });
  }
  const revealFile = reveal.file;

  const getDiffRendererProps = useCallback(
    ({
      file,
      focused,
    }: GuideDiffRendererContext): { comments?: GuideDiffComments } =>
      comments
        ? {
            comments: {
              annotations,
              selectedAnnotationId: comments.selectedId,
              scrollTargetAnnotation:
                focused &&
                scrollTarget &&
                annotations.some(
                  (a) => a.id === scrollTarget.id && a.filePath === file.path
                )
                  ? scrollTarget
                  : null,
              // Only the focused card is the selection target, as in the review app.
              pendingSelection: focused ? pendingSelection : null,
              onLineSelection: setPendingSelection,
              onAddAnnotationForFile: addComment,
              onEditAnnotation: editComment,
              onSelectAnnotation: selectComment,
              onDeleteAnnotation: deleteComment,
            },
          }
        : {},
    [
      comments,
      annotations,
      scrollTarget,
      pendingSelection,
      addComment,
      editComment,
      selectComment,
      deleteComment,
    ]
  );
  const host = useMemo(
    () => ({
      files,
      DiffRenderer: GuideDiff,
      getDiffRendererProps,
      ...(revealFile ? { revealFile } : {}),
    }),
    [files, getDiffRendererProps, revealFile]
  );

  const generatorLabel = engineLabel(
    snapshot.generator?.engine,
    snapshot.generator?.model
  );

  return (
    <GuideHostProvider value={host}>
      <GuideView
        guide={guide}
        reviewed={ticks}
        onToggleReviewed={toggle}
        {...(generatorLabel === undefined
          ? {}
          : { engineLabel: generatorLabel })}
        focusedFile={focusedFile}
        onFocusFile={setFocusedFile}
        sourceLine={sourceLine(snapshot)}
      />
    </GuideHostProvider>
  );
}

// Held to the shape the window's strict typecheck reads (reader-module.d.ts).
GuideReader satisfies typeof ReaderShape;
