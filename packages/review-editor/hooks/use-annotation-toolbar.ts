import type { DiffTokenEventBaseProps } from "@pierre/diffs";
import { useDismissOnOutsideAndEscape } from "@plannotator/ui/hooks/use-dismiss-on-outside-and-escape";
import {
  hasPrimaryCoarsePointer,
  shouldUseExpandedComposer,
  useVisibleViewportBounds,
} from "@plannotator/ui/hooks/use-viewport-environment";
import type {
  CodeAnnotation,
  SelectedLineRange,
  CodeAnnotationType,
  TokenAnnotationMeta,
  ConventionalLabel,
  ConventionalDecoration,
} from "@plannotator/ui/types";
import {
  composerDraftVersion,
  createComposerDraftStore,
} from "@plannotator/ui/utils/composer-drafts";
import {
  useMemo,
  useLayoutEffect,
  useState,
  useCallback,
  useRef,
  useEffect,
} from "react";

import { annotationRange } from "../utils/annotation-range";
import { diffKey } from "../utils/patch-files";
import { extractLinesFromPatch } from "../utils/patch-parser";
import { hasText, textOr } from "../utils/values";
import { useOnChange } from "./use-on-change";

export interface TokenMeta {
  lineNumber: number;
  charStart: number;
  charEnd: number;
  tokenText: string;
  side: "deletions" | "additions";
}

export interface TokenSelection {
  anchor: TokenMeta;
  fullText: string;
}

export interface ToolbarState {
  position: { top: number; left: number };
  range: SelectedLineRange;
  tokenSelection?: TokenSelection;
}

interface UseAnnotationToolbarArgs {
  patch: string;
  filePath: string;
  /** See `fileOccurrences`. */
  fileOccurrence?: number;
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
}

// Per-range draft storage (survives component remounts, e.g. file switches)
interface Draft {
  editingAnnotationId?: string;
  commentText: string;
  suggestedCode: string;
  showSuggestedCode: boolean;
  conventionalLabel: ConventionalLabel | null;
  decorations: ConventionalDecoration[];
  range: SelectedLineRange;
  position: { top: number; left: number };
  tokenSelection?: TokenSelection;
}

const draftStore = createComposerDraftStore<Draft>("lines");
const restoreDraftKeyByDiff = new Map<string, string>();

export const getPendingReviewDrafts = () =>
  [...draftStore].map(([location, draft]) => ({
    location,
    range: draft.range,
    text: draft.commentText,
    suggestedCode: draft.suggestedCode,
  }));

const draftKey = (diff: string, range: SelectedLineRange): string => {
  const start = Math.min(range.start, range.end);
  const end = Math.max(range.start, range.end);
  return `${diff}:${range.side}:${start}-${end}`;
};

export const useAnnotationToolbar = ({
  patch,
  filePath,
  fileOccurrence,
  isFocused,
  onLineSelection,
  onAddAnnotation,
  onEditAnnotation,
}: UseAnnotationToolbarArgs) => {
  const diff = diffKey(filePath, fileOccurrence);
  const visibleBounds = useVisibleViewportBounds(16);
  const expandedComposerRequired = shouldUseExpandedComposer({
    bounds: visibleBounds,
    coarsePointer: hasPrimaryCoarsePointer(),
  });
  const toolbarRef = useRef<HTMLDivElement>(null);
  const lastMousePosition = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const tokenAnchorRef = useRef<TokenMeta | null>(null);

  const [toolbarState, setToolbarState] = useState<ToolbarState | null>(null);
  const [commentText, setCommentText] = useState("");
  const [suggestedCode, setSuggestedCode] = useState("");
  const [showSuggestedCode, setShowSuggestedCode] = useState(false);
  const [selectedOriginalCode, setSelectedOriginalCode] = useState("");
  const [askAIMode, setAskAIMode] = useState(false);
  const [showCodeModal, setShowCodeModal] = useState(false);
  const [showCommentModal, setShowCommentModal] = useState(false);
  const [modalLayout, setModalLayout] = useState<"horizontal" | "vertical">(
    "horizontal"
  );
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(
    null
  );
  const [conventionalLabel, setConventionalLabel] =
    useState<ConventionalLabel | null>(null);
  const [decorations, setDecorations] = useState<ConventionalDecoration[]>([]);

  // Refs to avoid stale closures in saveDraft
  const formRef = useRef({
    commentText,
    suggestedCode,
    showSuggestedCode,
    conventionalLabel,
    decorations,
  });
  useLayoutEffect(() => {
    formRef.current = {
      commentText,
      suggestedCode,
      showSuggestedCode,
      conventionalLabel,
      decorations,
    };
  });
  const toolbarStateRef = useRef(toolbarState);
  useLayoutEffect(() => {
    toolbarStateRef.current = toolbarState;
  });
  const editingRef = useRef(editingAnnotationId);
  useLayoutEffect(() => {
    editingRef.current = editingAnnotationId;
  });
  const currentDraftKeyRef = useRef<string | null>(null);
  const wasFocusedRef = useRef(isFocused);

  const saveDraft = useCallback(() => {
    const range = toolbarStateRef.current?.range;
    if (!range || (hasText(editingRef.current) && !composerDraftVersion())) {
      return;
    }
    const form = formRef.current;
    const key = hasText(editingRef.current)
      ? `edit:${editingRef.current}`
      : draftKey(diff, range);
    if (
      hasText(editingRef.current) ||
      form.commentText.trim() ||
      form.suggestedCode.trim() ||
      hasText(form.conventionalLabel)
    ) {
      const editingId = editingRef.current ?? undefined;
      const tokenSelection = toolbarStateRef.current?.tokenSelection;
      draftStore.set(key, {
        ...form,
        ...(editingId === undefined ? {} : { editingAnnotationId: editingId }),
        range,
        position: toolbarStateRef.current?.position ?? { top: 0, left: 0 },
        ...(tokenSelection === undefined ? {} : { tokenSelection }),
      });
      currentDraftKeyRef.current = key;
    } else {
      draftStore.delete(key);
      if (currentDraftKeyRef.current === key) {
        currentDraftKeyRef.current = null;
      }
    }
  }, [diff]);

  const clearDraft = useCallback(() => {
    const range = toolbarStateRef.current?.range;
    if (!range) {
      return;
    }
    const key = hasText(editingRef.current)
      ? `edit:${editingRef.current}`
      : draftKey(diff, range);
    draftStore.delete(key);
    restoreDraftKeyByDiff.delete(diff);
    if (currentDraftKeyRef.current === key) {
      currentDraftKeyRef.current = null;
    }
  }, [diff]);

  // Keep the recovery export current even when the server ends with a composer open.
  useOnChange(
    useMemo(
      () => [
        commentText,
        suggestedCode,
        conventionalLabel,
        decorations,
        saveDraft,
      ],
      [commentText, suggestedCode, conventionalLabel, decorations, saveDraft]
    ),
    () => {
      saveDraft();
    }
  );

  // Save draft on unmount (e.g. file switch)
  useEffect(
    () => () => {
      saveDraft();
    },
    [saveDraft]
  );

  // Clear token anchor on file switch
  useOnChange(diff, () => {
    tokenAnchorRef.current = null;
  });

  const resetForm = useCallback(() => {
    setToolbarState(null);
    setCommentText("");
    setSuggestedCode("");
    setSelectedOriginalCode("");
    setShowSuggestedCode(false);
    setAskAIMode(false);
    setShowCodeModal(false);
    setShowCommentModal(false);
    setEditingAnnotationId(null);
    setConventionalLabel(null);
    setDecorations([]);
  }, []);

  // Track mouse position continuously for toolbar placement.
  // Structural type so the same handler accepts both React synthetic events
  // (parent JSX onMouseMove) and native MouseEvents (ToolbarHost window listener).
  const handleMouseMove = useCallback(
    (e: { clientX: number; clientY: number }) => {
      lastMousePosition.current = { x: e.clientX, y: e.clientY };
    },
    []
  );

  // Shared: save current draft, restore form for new range, set toolbar state, notify parent
  const openToolbar = useCallback(
    (
      selected: SelectedLineRange,
      position: { top: number; left: number },
      tokenSelection?: TokenSelection
    ) => {
      const range = annotationRange(patch, selected);
      saveDraft();
      setEditingAnnotationId(null);
      setAskAIMode(false);
      setShowCodeModal(false);
      setShowCommentModal(expandedComposerRequired);

      const draft = draftStore.get(draftKey(diff, range));
      if (draft) {
        setCommentText(draft.commentText);
        setSuggestedCode(draft.suggestedCode);
        setShowSuggestedCode(draft.showSuggestedCode);
        setConventionalLabel(draft.conventionalLabel);
        setDecorations(draft.decorations);
      } else {
        setCommentText("");
        setSuggestedCode("");
        setShowSuggestedCode(false);
        setConventionalLabel(null);
        setDecorations([]);
      }

      setToolbarState({
        position,
        range,
        ...(tokenSelection === undefined ? {} : { tokenSelection }),
      });
      currentDraftKeyRef.current = draftKey(diff, range);
      restoreDraftKeyByDiff.delete(diff);

      const side = range.side === "additions" ? "new" : "old";
      const start = Math.min(range.start, range.end);
      const end = Math.max(range.start, range.end);
      setSelectedOriginalCode(extractLinesFromPatch(patch, start, end, side));

      onLineSelection(range);
    },
    [expandedComposerRequired, patch, diff, onLineSelection, saveDraft]
  );

  // Handle line selection end (gutter clicks)
  const handleLineSelectionEnd = useCallback(
    (range: SelectedLineRange | null) => {
      tokenAnchorRef.current = null;

      if (!range) {
        setToolbarState(null);
        onLineSelection(null);
        return;
      }

      const mousePos = lastMousePosition.current;
      const hasPointerPosition = mousePos.x > 0 || mousePos.y > 0;
      openToolbar(
        range,
        hasPointerPosition
          ? { top: mousePos.y + 10, left: mousePos.x }
          : {
              top: visibleBounds.top + visibleBounds.height / 2,
              left: visibleBounds.left + visibleBounds.width / 2,
            }
      );
    },
    [onLineSelection, openToolbar, visibleBounds]
  );

  /** Open the ordinary code-review composer for a selection requested elsewhere. */
  const openLineAnnotation = useCallback(
    (range: SelectedLineRange) => {
      tokenAnchorRef.current = null;
      openToolbar(range, {
        top: Math.max(
          visibleBounds.top + 64,
          visibleBounds.top + visibleBounds.height / 2 - 80
        ),
        left: visibleBounds.left + visibleBounds.width / 2,
      });
    },
    [openToolbar, visibleBounds]
  );

  // Handle annotation submission (create or update)
  const handleSubmitAnnotation = useCallback(() => {
    const hasComment = commentText.trim().length > 0;
    const hasCode = suggestedCode.trim().length > 0;
    if (!toolbarState || (!hasComment && !hasCode)) {
      return;
    }

    const text = hasComment ? commentText.trim() : undefined;
    const code = hasCode ? suggestedCode : undefined;
    const original =
      hasCode && selectedOriginalCode ? selectedOriginalCode : undefined;

    if (hasText(editingAnnotationId)) {
      // Edit path: pass null explicitly so a cleared label is removed from the annotation
      onEditAnnotation(
        editingAnnotationId,
        text,
        code,
        original,
        conventionalLabel,
        decorations
      );
    } else {
      const tokenSel = toolbarState.tokenSelection;
      const tokenMeta = tokenSel
        ? {
            charStart: tokenSel.anchor.charStart,
            charEnd: tokenSel.anchor.charEnd,
            tokenText: tokenSel.fullText,
          }
        : undefined;
      onAddAnnotation(
        "comment",
        text,
        code,
        original,
        conventionalLabel ?? undefined,
        decorations.length > 0 ? decorations : undefined,
        tokenMeta
      );
    }

    clearDraft();
    resetForm();
  }, [
    toolbarState,
    commentText,
    suggestedCode,
    selectedOriginalCode,
    editingAnnotationId,
    conventionalLabel,
    decorations,
    onAddAnnotation,
    onEditAnnotation,
    clearDraft,
    resetForm,
  ]);

  // Start editing an existing annotation
  const startEdit = useCallback(
    (annotation: CodeAnnotation) => {
      const saved = draftStore.get(`edit:${annotation.id}`);
      setEditingAnnotationId(annotation.id);
      setCommentText(saved?.commentText ?? annotation.text ?? "");
      setSuggestedCode(saved?.suggestedCode ?? annotation.suggestedCode ?? "");
      setSelectedOriginalCode(textOr(annotation.originalCode, ""));
      setShowSuggestedCode(
        saved?.showSuggestedCode ?? hasText(annotation.suggestedCode)
      );
      setAskAIMode(false);
      setShowCodeModal(false);
      setShowCommentModal(expandedComposerRequired);
      setConventionalLabel(
        saved ? saved.conventionalLabel : (annotation.conventionalLabel ?? null)
      );
      setDecorations(saved?.decorations ?? annotation.decorations ?? []);

      // Position toolbar near the annotation using last known mouse position
      const mousePos = lastMousePosition.current;
      const hasPointerPosition = mousePos.x > 0 || mousePos.y > 0;
      setToolbarState({
        position: hasPointerPosition
          ? { top: mousePos.y + 10, left: mousePos.x }
          : {
              top: visibleBounds.top + visibleBounds.height / 2,
              left: visibleBounds.left + visibleBounds.width / 2,
            },
        range: {
          start: annotation.lineStart,
          end: annotation.lineEnd,
          side: annotation.side === "new" ? "additions" : "deletions",
        },
      });
    },
    [expandedComposerRequired, visibleBounds]
  );

  // Dismiss: save draft and hide toolbar
  const handleDismiss = useCallback(() => {
    saveDraft();
    setToolbarState(null);
    onLineSelection(null);
  }, [onLineSelection, saveDraft]);

  // Cancel: explicit discard via X button -- clears draft and form
  const handleCancel = useCallback(() => {
    clearDraft();
    resetForm();
    onLineSelection(null);
  }, [onLineSelection, clearDraft, resetForm]);

  useDismissOnOutsideAndEscape({
    enabled: !!toolbarState && !showCodeModal && !showCommentModal,
    ref: toolbarRef,
    onDismiss: handleDismiss,
  });

  useOnChange(
    useMemo(
      () => [expandedComposerRequired, showCodeModal, toolbarState],
      [expandedComposerRequired, showCodeModal, toolbarState]
    ),
    () => {
      if (toolbarState && expandedComposerRequired && !showCodeModal) {
        setShowCommentModal(true);
      }
    }
  );

  useOnChange(
    useMemo(
      () => [expandedComposerRequired, diff, isFocused, onLineSelection, patch],
      [expandedComposerRequired, diff, isFocused, onLineSelection, patch]
    ),
    () => {
      const wasFocused = wasFocusedRef.current;
      wasFocusedRef.current = isFocused;

      if (wasFocused && !isFocused) {
        const key = currentDraftKeyRef.current;
        if (hasText(key) && draftStore.has(key)) {
          restoreDraftKeyByDiff.set(diff, key);
        }
        return;
      }

      if (!wasFocused && isFocused && !toolbarStateRef.current) {
        const key = restoreDraftKeyByDiff.get(diff);
        const draft = hasText(key) ? draftStore.get(key) : undefined;
        if (!hasText(key) || !draft) {
          return;
        }

        setCommentText(draft.commentText);
        setSuggestedCode(draft.suggestedCode);
        setShowSuggestedCode(draft.showSuggestedCode);
        setConventionalLabel(draft.conventionalLabel);
        setDecorations(draft.decorations);
        setEditingAnnotationId(draft.editingAnnotationId ?? null);
        setAskAIMode(false);
        setShowCodeModal(false);
        setShowCommentModal(expandedComposerRequired);
        setToolbarState({
          position: draft.position,
          range: draft.range,
          ...(draft.tokenSelection === undefined
            ? {}
            : { tokenSelection: draft.tokenSelection }),
        });
        currentDraftKeyRef.current = key;
        restoreDraftKeyByDiff.delete(diff);

        const side = draft.range.side === "additions" ? "new" : "old";
        const start = Math.min(draft.range.start, draft.range.end);
        const end = Math.max(draft.range.start, draft.range.end);
        setSelectedOriginalCode(extractLinesFromPatch(patch, start, end, side));
        onLineSelection(draft.range);
      }
    }
  );

  // Handle single token click — opens toolbar for one token
  const handleTokenClick = useCallback(
    (props: DiffTokenEventBaseProps, event: MouseEvent) => {
      const clickedToken: TokenMeta = {
        lineNumber: props.lineNumber,
        charStart: props.lineCharStart,
        charEnd: props.lineCharEnd,
        tokenText: props.tokenText,
        side: props.side,
      };

      // Same token clicked twice → deselect
      const anchor = tokenAnchorRef.current;
      if (
        anchor &&
        anchor.lineNumber === clickedToken.lineNumber &&
        anchor.charStart === clickedToken.charStart &&
        anchor.side === clickedToken.side
      ) {
        tokenAnchorRef.current = null;
        setToolbarState(null);
        onLineSelection(null);
        return;
      }

      tokenAnchorRef.current = clickedToken;
      openToolbar(
        {
          start: clickedToken.lineNumber,
          end: clickedToken.lineNumber,
          side: clickedToken.side,
        },
        { top: event.clientY + 10, left: event.clientX },
        { anchor: clickedToken, fullText: clickedToken.tokenText }
      );
    },
    [onLineSelection, openToolbar]
  );

  return {
    // State
    toolbarState,
    commentText,
    setCommentText,
    suggestedCode,
    setSuggestedCode,
    showSuggestedCode,
    setShowSuggestedCode,
    selectedOriginalCode,
    askAIMode,
    setAskAIMode,
    showCodeModal,
    setShowCodeModal,
    showCommentModal,
    setShowCommentModal,
    expandedComposerRequired,
    modalLayout,
    setModalLayout,
    editingAnnotationId,
    conventionalLabel,
    setConventionalLabel,
    decorations,
    setDecorations,
    // Refs
    toolbarRef,
    // Handlers
    handleMouseMove,
    handleLineSelectionEnd,
    openLineAnnotation,
    handleTokenClick,
    handleSubmitAnnotation,
    handleDismiss,
    handleCancel,
    startEdit,
  };
};
