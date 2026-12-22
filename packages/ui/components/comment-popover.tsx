import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  useId,
} from "react";
import { createPortal } from "react-dom";

import { useChanged } from "../hooks/use-changed";
import { useDraggable } from "../hooks/use-draggable";
import { useMentionAutocomplete } from "../hooks/use-mention-autocomplete";
import { useSkillReferenceAutocomplete } from "../hooks/use-skill-reference-autocomplete";
import {
  hasPrimaryCoarsePointer,
  shouldUseExpandedComposer,
  useVisibleViewportBounds,
} from "../hooks/use-viewport-environment";
import type { VisibleViewportBounds } from "../hooks/use-viewport-environment";
import type { ImageAttachment } from "../types";
import { hasUnsavedCommentContent } from "../utils/comment-content";
import { createComposerDraftStore } from "../utils/composer-drafts";
import {
  mentionTokenRanges,
  mergeTokenRanges,
  skillTokenRanges,
} from "../utils/composer-tokens";
import type { ComposerTokenRange } from "../utils/composer-tokens";
import type { MentionPerson, MentionSource } from "../utils/mentions";
import type { SkillReferenceToken } from "../utils/skill-references";
import type { CallbackResult } from "../utils/values";
import { numericLength, asInstance, hasText, nonEmpty } from "../utils/values";
import { AttachmentsButton } from "./attachments-button";
import {
  MentionAutocompleteMenu,
  mentionActiveOptionId,
} from "./mention-autocomplete";
import {
  HumanOnlySkillNotice,
  SkillReferenceMenu,
} from "./skill-reference-menu";
import { SparklesIcon } from "./sparkles-icon";

export interface CommentAskAIContext {
  kind: "general" | "selection";
  label?: string | undefined;
  text?: string | undefined;
  sourcePath?: string | undefined;
  /** Agent-facing identity of the selected element(s), for a pinpoint on a
   *  raw-HTML or live-app surface. Rides with the question; not displayed. */
  detail?: string | undefined;
  /** 1-based source lines of a markdown text selection (see
   *  `AIQuestion.scope.lineStart`). Rides with the question; not displayed. */
  lineStart?: number | undefined;
  lineEnd?: number | undefined;
}

export type CommentAskAIHandler = (
  question: string,
  context: CommentAskAIContext
) => CallbackResult<boolean | Promise<CallbackResult<boolean>>>;

/** One selected target of a multi-target draft comment (HTML pinpoint multi-select). */
export interface CommentTargetChip {
  key: string;
  /** Semantic label (hover-label cascade), e.g. "Button" / "rowchip". */
  label?: string;
  /** Short text excerpt of the target element. */
  excerpt: string;
}

/** Composer-yield stage while the user is shift-selecting (see composer-yield.ts). */
export type CommentPopoverYieldState = "none" | "near" | "over";

export interface CommentPopoverProps {
  /** Element to anchor the popover near (re-reads position on scroll) */
  anchorEl?: HTMLElement | undefined;
  /** Static viewport rect to anchor near when no stable DOM element exists */
  anchorRect?: DOMRect | undefined;
  /** Truncated selected text shown in header, or empty for global */
  contextText: string;
  /** Whether this is a global comment */
  isGlobal: boolean;
  /** Pre-filled text (for type-to-comment) */
  initialText?: string | undefined;
  /**
   * Called on submit with comment text and optional images. The third
   * argument carries the mention ids the body still tags, and is passed ONLY
   * when a `mentionSource` is supplied — without one the call is the two
   * arguments it has always been.
   */
  onSubmit: (
    text: string,
    images?: ImageAttachment[],
    mentions?: readonly string[]
  ) => void;
  /**
   * One-click 👍 "Looks good" (comment-only HTML / live-app surfaces, where a
   * pinpoint click opens this composer directly and never shows the selection
   * toolbar's 👍). Renders an emoji-only button beside Save, named "Looks
   * good" for assistive tech and in its tooltip; disabled once anything is
   * typed or attached so a click can never discard a draft. It takes no
   * keyboard shortcut: Enter / Mod+Enter still Save. Like Save, a click
   * clears the `draftKey` draft and returns focus to the opener. The parent
   * owns annotation creation and closing. Absent renders nothing.
   */
  onQuickLookGood?: (() => void) | undefined;
  /** Optional live draft observer for submit paths outside the popover. */
  onDraftChange?:
    | ((text: string, images?: ImageAttachment[]) => void)
    | undefined;
  /** Called when popover is closed/cancelled */
  onClose: () => void;
  /** Opt-in: persist text + images across close/reopen, keyed by this string. Cleared on submit. */
  draftKey?: string | undefined;
  /** Whether image attachments are available in this comment surface. */
  allowImages?: boolean | undefined;
  /** Whether submitting empty text is allowed, for editors that support clearing. */
  allowEmptySubmit?: boolean | undefined;
  /** Optional Ask AI action. Absent by default so existing comment surfaces are unchanged. */
  onAskAI?: CommentAskAIHandler | undefined;
  askAIContext?: CommentAskAIContext | undefined;
  askAIDisabled?: boolean | undefined;
  /** Opt-in: `/` and `$` skill-reference autocomplete (document UI surfaces). Off by default. */
  skillReferences?: boolean | undefined;
  /**
   * Opt-in host capability: an `@` mention source for this composer. Supplies
   * the people, an optional honest-empty notice, and optional callbacks for
   * the surviving mention ids and for a picked person the host blocks.
   * Absent → no listener, no picker, no extra DOM: byte-identical composer.
   */
  mentionSource?: MentionSource | undefined;
  /** Opt-in (HTML multi-select): selected targets rendered as horizontally
   *  scrollable chips above the textarea. Absent → byte-identical composer. */
  targetChips?: CommentTargetChip[] | undefined;
  /** Remove a chip's target while composing. */
  onRemoveTargetChip?: ((key: string) => void) | undefined;
  /** Chip hover — host flashes the corresponding element in the page. */
  onHoverTargetChip?: ((key: string) => void) | undefined;
  /** Opt-in: bump to return focus to the textarea (after a shift-click add/remove). */
  refocusToken?: number | undefined;
  /** Opt-in: while open, a window-level printable keydown that would otherwise
   *  go nowhere (focus on <body>) routes into the textarea, so the first
   *  keystroke after a shift-click is never lost. */
  captureStrayKeys?: boolean | undefined;
  /** Opt-in composer yield while shift-selecting: 'near' fades the composer,
   *  'over' makes it near-invisible and click-through. Undefined → no-op. */
  yieldState?: CommentPopoverYieldState | undefined;
}

const MAX_POPOVER_WIDTH = 384;
const GAP = 8;

// Module-level draft store: survives popover unmount so reopening the same key restores in-progress text.
const draftStore = createComposerDraftStore<{
  text: string;
  images: ImageAttachment[];
}>("popovers");

/** Mirrors the latest text + images into `draftStore[draftKey]` so they outlive popover unmount. No-op without a key. */
const useCommentDraftSync = (
  draftKey: string | undefined,
  text: string,
  images: ImageAttachment[]
) => {
  useEffect(() => {
    if (!hasText(draftKey)) {
      return;
    }
    if (hasUnsavedCommentContent(text, images)) {
      draftStore.set(draftKey, { text, images });
    } else {
      draftStore.delete(draftKey);
    }
  }, [draftKey, text, images]);
};

interface CommentPopoverPosition {
  top: number;
  left: number;
  flipAbove: boolean;
  width: number;
  maxHeight: number;
  requiresExpanded: boolean;
}

export const computeCommentPopoverPosition = (
  anchorRect: Pick<DOMRect, "top" | "right" | "bottom" | "left" | "width">,
  bounds: VisibleViewportBounds
): CommentPopoverPosition => {
  const spaceBelow = Math.max(0, bounds.bottom - anchorRect.bottom - GAP);
  const spaceAbove = Math.max(0, anchorRect.top - bounds.top - GAP);
  const flipAbove = spaceBelow < 280 && spaceAbove > spaceBelow;
  const width = Math.min(MAX_POPOVER_WIDTH, bounds.width);

  const top = flipAbove ? anchorRect.top - GAP : anchorRect.bottom + GAP;

  let left = anchorRect.left + anchorRect.width / 2 - width / 2;
  left = Math.max(bounds.left, Math.min(left, bounds.right - width));
  const maxHeight = flipAbove ? spaceAbove : spaceBelow;

  return {
    top,
    left,
    flipAbove,
    width,
    maxHeight,
    requiresExpanded: maxHeight < 280,
  };
};

export const CommentPopover: React.FC<CommentPopoverProps> = ({
  anchorEl,
  anchorRect,
  contextText,
  isGlobal,
  initialText = "",
  onSubmit,
  onQuickLookGood,
  onDraftChange,
  onClose,
  draftKey,
  allowImages = true,
  allowEmptySubmit = false,
  onAskAI,
  askAIContext,
  askAIDisabled = false,
  skillReferences = false,
  mentionSource,
  targetChips,
  onRemoveTargetChip,
  onHoverTargetChip,
  refocusToken,
  captureStrayKeys = false,
  yieldState,
}) => {
  const visibleBounds = useVisibleViewportBounds(16);
  const coarsePointer = hasPrimaryCoarsePointer();
  const prefersExpandedComposer = shouldUseExpandedComposer({
    bounds: visibleBounds,
    coarsePointer,
  });
  const [mode, setMode] = useState<"popover" | "dialog">(() =>
    prefersExpandedComposer ? "dialog" : "popover"
  );
  // Dialog mode has two very different origins. Either the viewport PREFERS an
  // expanded composer (phones, small windows), or the anchor simply has no room
  // for a popover and the geometry FORCED it. Only the forced kind can bounce:
  // collapsing recomputes the same geometry and immediately re-expands, which
  // ate Escape and made the Collapse button a no-op. Track which one we are in.
  const [dialogIsForced, setDialogIsForced] = useState(false);
  // A preference-driven dialog is never the forced kind.
  const forcedDialog = dialogIsForced && !prefersExpandedComposer;
  const readDraft = () => {
    const draft = hasText(draftKey) ? draftStore.get(draftKey) : undefined;
    return {
      text: draft?.text ?? initialText,
      images: allowImages ? (draft?.images ?? []) : [],
    };
  };
  const initialDraft = readDraft();
  const [text, setText] = useState(initialDraft.text);
  const [images, setImages] = useState<ImageAttachment[]>(initialDraft.images);
  const [position, setPosition] = useState<CommentPopoverPosition | null>(null);
  // Direction of an open popover that has scrolled out of view, or null when on-screen.
  const [offscreen, setOffscreen] = useState<"above" | "below" | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const popoverRef = useRef<HTMLDivElement | HTMLDialogElement>(null);
  const hasUnsavedContent = hasUnsavedCommentContent(
    text,
    allowImages ? images : []
  );
  const hasUnsavedContentRef = useRef(hasUnsavedContent);
  React.useLayoutEffect(() => {
    hasUnsavedContentRef.current = hasUnsavedContent;
  });
  const {
    dragPosition,
    dragHandleProps,
    wasDragged,
    reset: resetDrag,
  } = useDraggable(popoverRef);
  const openingFocus = (): HTMLElement | null =>
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body &&
    document.activeElement !== document.documentElement
      ? document.activeElement
      : (anchorEl ?? null);
  const openingFocusRef = useRef(openingFocus());

  if (prefersExpandedComposer && mode === "popover") {
    setMode("dialog");
  }

  if (useChanged(draftKey, initialText, allowImages)) {
    setText(initialDraft.text);
    setImages(initialDraft.images);
  }

  useCommentDraftSync(draftKey, text, allowImages ? images : []);

  useEffect(() => {
    onDraftChange?.(text, allowImages ? images : undefined);
  }, [allowImages, images, onDraftChange, text]);

  // Reset drag when anchor changes (new annotation) or mode switches
  const anchor = useMemo(
    () => ({ anchorEl, anchorRect, resetDrag }),
    [anchorEl, anchorRect, resetDrag]
  );
  useEffect(() => {
    anchor.resetDrag();
  }, [anchor]);
  useEffect(() => {
    if (mode === "popover") {
      resetDrag();
    }
  }, [mode, resetDrag]);

  // Track anchor position on scroll and observed viewport changes (popover
  // mode only, not after user drag).
  useEffect((): (() => void) | undefined => {
    if (mode !== "popover" || wasDragged) {
      return undefined;
    }

    const update = () => {
      const rect = anchorEl?.getBoundingClientRect() ?? anchorRect;
      if (!rect) {
        return;
      }
      const nextPosition = computeCommentPopoverPosition(rect, visibleBounds);
      if (nextPosition.requiresExpanded) {
        setDialogIsForced(true);
        setMode("dialog");
        return;
      }
      setPosition(nextPosition);
    };

    update();
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorEl, anchorRect, mode, visibleBounds, wasDragged]);

  // Surface a "jump back" arrow when an open popover scrolls out of view.
  // Re-measures whenever the popover repositions (position updates every scroll
  // step in tracked mode) so the indicator is accurate at rest, plus on resize.
  if (mode !== "popover" && offscreen !== null) {
    setOffscreen(null);
  }
  useEffect(() => {
    if (mode !== "popover" || (!position && !dragPosition)) {
      return;
    }
    const measure = () => {
      const el = popoverRef.current;
      if (!el) {
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.bottom < visibleBounds.top) {
        setOffscreen("above");
      } else if (rect.top > visibleBounds.bottom) {
        setOffscreen("below");
      } else {
        setOffscreen(null);
      }
    };
    measure();
  }, [position, dragPosition, mode, visibleBounds]);

  const scrollToPopover = useCallback(() => {
    anchorEl?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [anchorEl]);

  // Focus the textarea when it mounts (initial open and popover/dialog switches).
  // A ref callback rather than a mount effect: in popover mode the textarea only
  // renders after `position` is measured, and WebKit fires 0ms timers ahead of
  // that commit, so an effect keyed on mode alone can run before the textarea
  // exists and never focus it (e.g. in WKWebView hosts like Glimpse).
  const shouldFocusComposer = () =>
    !coarsePointer || initialText.length > 0 || isGlobal;
  const shouldAutoFocus = shouldFocusComposer();
  const focusOnMountRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      textareaRef.current = el;
      if (!el || !shouldAutoFocus) {
        return;
      }
      setTimeout(() => {
        if (!el.isConnected) {
          return;
        }
        el.focus();
        el.selectionEnd = el.value.length;
        el.selectionStart = el.value.length;
      }, 0);
    },
    [shouldAutoFocus]
  );

  // A touch-opened composer deliberately does not focus the textarea (and
  // summon the software keyboard), but hardware-keyboard users still need a
  // coherent focus target and Escape dismissal.
  useEffect((): (() => void) | undefined => {
    if (mode !== "dialog" || shouldAutoFocus) {
      return undefined;
    }
    const timer = setTimeout(() => {
      if (!(popoverRef.current?.isConnected === true)) {
        return;
      }
      popoverRef.current.focus({ preventScroll: true });
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [mode, shouldAutoFocus]);

  const restoreOpeningFocus = useCallback(() => {
    const target = openingFocusRef.current;
    requestAnimationFrame(() => {
      if (!(target?.isConnected === true)) {
        return;
      }
      target.focus({ preventScroll: true });
    });
  }, []);

  const handleClose = useCallback(
    (
      focusDisposition:
        | "restore-opener"
        | "preserve-pointer-target" = "restore-opener"
    ) => {
      if (hasText(draftKey)) {
        if (hasUnsavedCommentContent(text, allowImages ? images : [])) {
          draftStore.set(draftKey, { text, images: allowImages ? images : [] });
        } else {
          draftStore.delete(draftKey);
        }
      }
      onClose();
      if (focusDisposition === "restore-opener") {
        restoreOpeningFocus();
      }
    },
    [allowImages, draftKey, images, onClose, restoreOpeningFocus, text]
  );

  // Click-outside for popover mode
  useEffect((): (() => void) | undefined => {
    if (mode !== "popover") {
      return undefined;
    }
    const shiftSelectionActive = Boolean(targetChips?.length);

    const handlePointerDown = (e: PointerEvent) => {
      const target = asInstance(e.target, Node);
      if (!target) {
        return;
      }
      if (popoverRef.current?.contains(target) === true) {
        return;
      }
      // Don't close if clicking inside a child portal (AttachmentsButton, ImageAnnotator, etc.)
      if (target instanceof Element && target.closest("[data-popover-layer]")) {
        return;
      }
      if (hasUnsavedContentRef.current) {
        return;
      }
      // A same-document multi-select target receives pointerdown before click.
      // Preserve the existing draft so the following Shift-click can extend
      // it instead of silently replacing it with a new one.
      if (shiftSelectionActive && e.shiftKey) {
        return;
      }
      handleClose("preserve-pointer-target");
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [handleClose, mode, targetChips?.length]);

  // Focus choreography (multi-select): after a shift-click adds/removes a
  // target, focus returns to the textarea so typing continues uninterrupted.
  // Focus only — the caret stays wherever the user left it mid-edit.
  const refocusSeenRef = useRef(refocusToken);
  useEffect(() => {
    if (refocusToken === undefined || refocusToken === refocusSeenRef.current) {
      return;
    }
    refocusSeenRef.current = refocusToken;
    textareaRef.current?.focus();
  }, [refocusToken]);

  // First-keystroke guard: while the draft is open, a printable keydown that
  // lands nowhere (focus fell back to <body> after an iframe interaction)
  // routes into the textarea instead of vanishing. Runs in capture phase so
  // it claims the key before the app's shortcut dispatcher; the character
  // lands at the textarea's remembered caret. Note that preventDefault here
  // does not stop the dispatcher (it deliberately ignores defaultPrevented,
  // see shortcuts/runtime.ts) — this guard is only safe because the
  // plan-review scopes bind no bare printable single key. Any future single-
  // key binding on this surface must be reconciled with this handler.
  useEffect((): (() => void) | undefined => {
    if (!captureStrayKeys) {
      return undefined;
    }
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (!e.key || e.key.length !== 1) {
        return;
      }
      const { target } = e;
      const strayed =
        target === null ||
        target === document.body ||
        target === document.documentElement;
      if (!strayed) {
        return;
      }
      const el = textareaRef.current;
      if (!el || document.activeElement === el) {
        return;
      }
      e.preventDefault();
      const { key } = e;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? start;
      setText((prev) => prev.slice(0, start) + key + prev.slice(end));
      el.focus();
      requestAnimationFrame(() => {
        el.selectionEnd = start + 1;
        el.selectionStart = start + 1;
      });
    };
    window.addEventListener("keydown", handler, true);
    return () => {
      window.removeEventListener("keydown", handler, true);
    };
  }, [captureStrayKeys]);

  // Composer yield (multi-select): fade near the pointer, click-through over
  // it. Class-driven so prefers-reduced-motion can kill the transition.
  const getYieldStateOverYieldClass = () => {
    if (yieldState === "over") {
      return " pn-composer-yield-over";
    }
    if (yieldState === "near") {
      return " pn-composer-yield-near";
    }
    return "";
  };
  const getYieldStyles = () => {
    const yieldClass =
      yieldState === undefined
        ? ""
        : ` pn-composer-yieldable${getYieldStateOverYieldClass()}`;
    const yieldStyleBlock =
      yieldState === undefined ? null : (
        <style>{`
      .pn-composer-yieldable { transition: opacity 180ms ease; }
      @media (prefers-reduced-motion: reduce) {
        .pn-composer-yieldable { transition: none; }
      }
      .pn-composer-yield-near { opacity: 0.4; }
      .pn-composer-yield-over { opacity: 0.05; pointer-events: none; }
    `}</style>
      );
    return { yieldClass, yieldStyleBlock };
  };
  const { yieldClass, yieldStyleBlock } = getYieldStyles();

  // Selected-target chips (multi-select): horizontally scrollable, primary
  // first; each removable while composing.
  const renderChips = () => {
    const chipsRow =
      targetChips && targetChips.length > 0 ? (
        <div
          data-target-chips="true"
          className="flex items-center gap-1.5 overflow-x-auto px-3 pt-2 whitespace-nowrap"
        >
          {targetChips.map((chip, i) => (
            <span
              key={chip.key}
              data-target-chip={chip.key}
              data-target-chip-primary={i === 0 ? "true" : undefined}
              onMouseEnter={() => {
                onHoverTargetChip?.(chip.key);
              }}
              className={`inline-flex max-w-[180px] shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${
                i === 0
                  ? "border-primary/50 bg-primary/10 text-foreground"
                  : "border-border bg-muted/50 text-muted-foreground"
              }`}
            >
              <span className="text-primary font-semibold">
                {nonEmpty(chip.label) ?? "Element"}
              </span>
              <span className="truncate">{chip.excerpt}</span>
              {onRemoveTargetChip && (
                <button
                  type="button"
                  data-target-chip-remove={chip.key}
                  onClick={() => {
                    onRemoveTargetChip(chip.key);
                  }}
                  aria-label="Remove this target"
                  title="Remove this target"
                  className="hover:bg-muted text-muted-foreground hover:text-foreground shrink-0 rounded-full p-0.5 transition-colors"
                >
                  <svg
                    className="h-2.5 w-2.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2.5}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </button>
              )}
            </span>
          ))}
        </div>
      ) : null;
    return chipsRow;
  };
  const chipsRow = renderChips();

  const mentionAc = useMentionAutocomplete({
    text,
    setText,
    textareaRef,
    ...(mentionSource === undefined ? {} : { source: mentionSource }),
  });

  // The mention half of the composer's highlight layer: present for the whole
  // life of a mention composer (so the first pick never swaps the textarea
  // element), null without a source (so the overlay does not exist at all).
  const mentionChipPeople = mentionAc.mentions;
  const mentionTokenClassName = mentionSource?.tokenClassName;
  const mentionChips: ComposerMentionChips | null = useMemo(
    () =>
      mentionSource
        ? {
            people: mentionChipPeople,
            ...(mentionTokenClassName === undefined
              ? {}
              : { tokenClassName: mentionTokenClassName }),
          }
        : null,
    [mentionSource, mentionChipPeople, mentionTokenClassName]
  );

  const handleSubmit = useCallback(() => {
    const canSubmitEmpty = allowEmptySubmit && initialText.trim().length > 0;
    if (hasUnsavedContent || canSubmitEmpty) {
      if (hasText(draftKey)) {
        draftStore.delete(draftKey);
      }
      const submitImages =
        allowImages && images.length > 0 ? images : undefined;
      // Without a mentionSource this is the two-argument call it always was.
      if (mentionSource) {
        onSubmit(text, submitImages, mentionAc.mentionIds);
      } else {
        onSubmit(text, submitImages);
      }
      restoreOpeningFocus();
    }
  }, [
    text,
    images,
    onSubmit,
    draftKey,
    allowImages,
    allowEmptySubmit,
    initialText,
    hasUnsavedContent,
    restoreOpeningFocus,
    mentionSource,
    mentionAc.mentionIds,
  ]);

  const handleAskAI = useCallback(async () => {
    const question = text.trim();
    if (!question || !onAskAI) {
      textareaRef.current?.focus();
      return;
    }
    let accepted: CallbackResult<boolean>;
    try {
      accepted = await onAskAI(
        question,
        askAIContext ?? {
          kind: isGlobal ? "general" : "selection",
          text: contextText,
        }
      );
    } catch (error) {
      console.error("Ask AI action failed:", error);
      textareaRef.current?.focus();
      return;
    }
    if (accepted === false) {
      textareaRef.current?.focus();
      return;
    }
    if (hasText(draftKey)) {
      draftStore.delete(draftKey);
    }
    onDraftChange?.("", allowImages ? [] : undefined);
    onClose();
  }, [
    allowImages,
    askAIContext,
    contextText,
    draftKey,
    isGlobal,
    onAskAI,
    onClose,
    onDraftChange,
    text,
  ]);

  const skillAc = useSkillReferenceAutocomplete({
    text,
    setText,
    textareaRef,
    enabled: skillReferences,
  });
  const readComposerCaret = useCallback(() => {
    skillAc.onSelect();
    mentionAc.onSelect();
  }, [mentionAc, skillAc]);
  const skillListboxId = `skill-reference-listbox-${useId().replaceAll(":", "")}`;
  const mentionListboxId = `${skillListboxId}-mentions`;
  const getListboxState = () => {
    const activeSkillOptionId =
      skillAc.menu?.activeIndex === null ||
      skillAc.menu?.activeIndex === undefined
        ? undefined
        : `${skillListboxId}-option-${skillAc.menu.activeIndex}`;
    // At most one of the two menus can be open (their triggers are disjoint), so
    // the textarea's ARIA relationship points at whichever one is. All three are
    // `undefined`/false with no menu open, which is every render Plannotator
    // makes without a `mentionSource`.
    const activeMentionOptionId = mentionActiveOptionId(
      mentionListboxId,
      mentionAc.menu
    );
    const composerListboxId =
      mentionAc.menu === null ? skillListboxId : mentionListboxId;
    const composerListboxOpen =
      skillAc.menu !== null || mentionAc.menu !== null;
    const activeComposerOptionId = activeSkillOptionId ?? activeMentionOptionId;
    return { composerListboxId, composerListboxOpen, activeComposerOptionId };
  };
  const { composerListboxId, composerListboxOpen, activeComposerOptionId } =
    getListboxState();

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (skillAc.onKeyDown(e)) {
      return;
    }
    if (mentionAc.onKeyDown(e)) {
      return;
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      if (mode === "dialog") {
        // Collapsing a forced dialog is geometrically impossible, so Escape
        // closes it (draft-preserving) instead of being swallowed by the
        // re-expand.
        if (prefersExpandedComposer || forcedDialog) {
          handleClose();
        } else {
          setMode("popover");
        }
      } else {
        handleClose();
      }
      return;
    }
    if (
      e.key === "Enter" &&
      (e.metaKey || e.ctrlKey) &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const getHeaderLabel = () => {
    if (isGlobal) {
      return "Global Comment";
    }
    if (contextText) {
      return `"${contextText.length > 50 ? `${contextText.slice(0, 50)}...` : contextText}"`;
    }
    return "Comment";
  };
  const headerLabel = getHeaderLabel();

  const getAvailableActions = () => {
    const canSubmit =
      hasUnsavedContent || (allowEmptySubmit && initialText.trim().length > 0);
    const canAskAI = !!onAskAI && !askAIDisabled && text.trim().length > 0;
    const showsSkillMenu = skillAc.menu !== null;
    return { canSubmit, canAskAI, showsSkillMenu };
  };
  const { canSubmit, canAskAI, showsSkillMenu } = getAvailableActions();

  // Shared by both footers, sits beside Save. Emoji-only like the selection
  // toolbar's 👍 (same hover tint). Disabled once anything is typed or
  // attached so a click can never discard a draft; with content, Save is the
  // path. A plain click handler only: Enter / Mod+Enter stay on Save.
  // The grey-out is an inline filter, not a Tailwind filter utility: this
  // file is scanned into the pinned guides.show viewer CSS, and every class
  // below already exists there, so the 👍 adds nothing to that bundle.
  const handleQuickLookGood = () => {
    if (!onQuickLookGood || hasUnsavedContent) {
      return;
    }
    if (hasText(draftKey)) {
      draftStore.delete(draftKey);
    }
    onQuickLookGood();
    restoreOpeningFocus();
  };
  const renderQuickApproval = () => {
    const quickLookGoodButton = onQuickLookGood ? (
      <button
        type="button"
        onClick={handleQuickLookGood}
        disabled={hasUnsavedContent}
        aria-label="Looks good"
        title={
          hasUnsavedContent
            ? "Looks good (clear the comment to use it)"
            : "Looks good"
        }
        data-quick-look-good="true"
        data-pn-touch-target="true"
        data-pn-touch-target-icon="true"
        style={hasUnsavedContent ? { filter: "grayscale(1)" } : undefined}
        className="focus-visible:ring-ring/50 inline-flex h-7 w-7 items-center justify-center rounded-md text-sm leading-none transition-colors outline-none hover:bg-green-500/10 focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <span aria-hidden="true">👍</span>
      </button>
    ) : null;
    return quickLookGoodButton;
  };
  const quickLookGoodButton = renderQuickApproval();

  if (mode === "dialog") {
    const handleMentionAcSelect = mentionAc.select;
    const handleSkillAcSelect = skillAc.select;
    const renderDialog = () => (
      <dialog
        open
        ref={(node) => {
          popoverRef.current = node;
        }}

        aria-modal="true"
        aria-label={isGlobal ? "Global comment" : "Comment"}
        tabIndex={-1}
        className={`bg-popover border-border relative flex max-h-full min-h-0 w-full max-w-xl flex-col rounded-xl border shadow-2xl ${
          showsSkillMenu ? "overflow-visible" : "overflow-hidden"
        }`}
        style={{
          animation: "comment-dialog-in 0.15s ease-out",
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          handleClose();
        }}
      >
        <style>{`
            @keyframes comment-dialog-in {
              from { opacity: 0; transform: scale(0.95); }
              to { opacity: 1; transform: scale(1); }
            }
          `}</style>

        {/* Header */}
        <div className="border-border/50 flex items-center justify-between border-b px-4 py-3">
          <span className="text-muted-foreground max-w-[400px] truncate text-xs">
            {headerLabel}
          </span>
          <div className="flex items-center gap-1">
            {!prefersExpandedComposer && !forcedDialog && (
              <button
                type="button"
                onClick={() => {
                  setDialogIsForced(false);
                  setMode("popover");
                }}
                className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
                title="Collapse"
              >
                <CollapseIcon />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                handleClose();
              }}
              className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
              title="Close"
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        {chipsRow}

        {/* Textarea */}
        <div
          className={`relative min-h-0 flex-1 px-4 py-3 ${
            showsSkillMenu ? "overflow-visible" : "overflow-y-auto"
          }`}
        >
          {skillAc.menu && (
            <SkillReferenceMenu
              id={skillListboxId}
              items={skillAc.menu.items}
              activeIndex={skillAc.menu.activeIndex}
              onSelect={handleSkillAcSelect}
            />
          )}
          <ComposerTextarea
            textareaRef={focusOnMountRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              readComposerCaret();
            }}
            onKeyDown={handleKeyDown}
            onSelectCaret={readComposerCaret}
            placeholder={
              isGlobal ? "Add a global comment..." : "Add a comment..."
            }
            sizeClassName="min-h-32 max-h-full"
            skillReferences={skillReferences}
            tokens={skillAc.referenceTokens}
            mentionChips={mentionChips}
            listboxId={composerListboxId}
            listboxOpen={composerListboxOpen}
            activeOptionId={activeComposerOptionId}
          />
          <HumanOnlySkillNotice skills={skillAc.humanOnlyReferences} />
          <MentionAutocompleteMenu
            id={mentionListboxId}
            menu={mentionAc.menu}
            onSelect={handleMentionAcSelect}
          />
        </div>

        {/* Footer — DOM order sets tab order (Save first); row-reverse keeps the visual layout unchanged */}
        <div className="border-border/50 flex flex-row-reverse flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
          <div className="flex flex-row-reverse flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!canSubmit}
              className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isGlobal ? "Add" : "Save"}
            </button>
            {quickLookGoodButton}
            {onAskAI && (
              <button
                type="button"
                onClick={() => {
                  void handleAskAI();
                }}
                disabled={!canAskAI}
                className="text-muted-foreground hover:text-primary hover:bg-muted inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                title={
                  canAskAI
                    ? "Ask AI this question"
                    : "Type a question to ask AI"
                }
              >
                <SparklesIcon className="h-3 w-3" />
                Ask AI
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {allowImages && (
              <AttachmentsButton
                images={images}
                onAdd={(img) => {
                  setImages((prev) => [...prev, img]);
                }}
                onRemove={(path) => {
                  setImages((prev) => prev.filter((i) => i.path !== path));
                }}
                variant="inline"
              />
            )}
          </div>
        </div>
      </dialog>
    );
    return createPortal(
      <div
        data-comment-popover="true"
        className="pn-visible-viewport-overlay z-[100] flex items-center justify-center"
      >
        {/* Backdrop */}
        <button
          type="button"
          aria-label="Dismiss comment"
          className="bg-background/80 absolute inset-0 backdrop-blur-sm"
          onClick={() => {
            handleClose();
          }}
        />

        {/* Dialog card */}
        {/* The expanded dialog deliberately does not yield: it is an explicit
            full-screen compose surface, and its backdrop wrapper (which carries
            data-comment-popover) spans the viewport, so proximity is
            meaningless there. */}
        {renderDialog()}
      </div>,
      document.body
    );
  }

  // Popover mode
  if (!position) {
    return null;
  }

  const renderComposerHeader = () => (
    <div className="border-border/50 flex flex-row-reverse items-center justify-between border-t px-3 py-2">
      <div className="flex flex-row-reverse items-center gap-3">
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!canSubmit}
          className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isGlobal ? "Add" : "Save"}
        </button>
        {quickLookGoodButton}
        {onAskAI && (
          <button
            type="button"
            onClick={() => {
              void handleAskAI();
            }}
            disabled={!canAskAI}
            className="text-muted-foreground hover:text-primary hover:bg-muted inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            title={
              canAskAI ? "Ask AI this question" : "Type a question to ask AI"
            }
          >
            <SparklesIcon className="h-3 w-3" />
            Ask AI
          </button>
        )}
      </div>
      <div className="flex items-center gap-2">
        {allowImages && (
          <AttachmentsButton
            images={images}
            onAdd={(img) => {
              setImages((prev) => [...prev, img]);
            }}
            onRemove={(path) => {
              setImages((prev) => prev.filter((i) => i.path !== path));
            }}
            variant="inline"
          />
        )}
      </div>
    </div>
  );
  const renderOffscreenNotice = () =>
    offscreen && (
      <button
        type="button"
        data-popover-layer="true"
        onClick={scrollToPopover}
        title="Scroll back to your open comment"
        className={`bg-popover border-border text-muted-foreground hover:text-foreground fixed left-1/2 z-[101] flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs shadow-lg transition-colors ${offscreen === "above" ? "top-3" : "bottom-3"}`}
      >
        {offscreen === "above" ? <ChevronUpIcon /> : <ChevronDownIcon />}
        <span>Open comment</span>
      </button>
    );
  const renderPopover = () =>
    createPortal(
      <>
        {renderOffscreenNotice()}
        <div
          ref={(node) => {
            popoverRef.current = node;
          }}
          data-comment-popover="true"
          className={`bg-popover border-border fixed z-[100] flex rounded-xl border shadow-2xl flex-col${yieldClass}`}
          style={
            dragPosition
              ? {
                  top: dragPosition.top,
                  left: dragPosition.left,
                  width: position.width,
                  maxHeight: visibleBounds.height,
                  overflowY: showsSkillMenu ? "visible" : "auto",
                }
              : {
                  top: position.top,
                  left: position.left,
                  width: position.width,
                  maxHeight: position.maxHeight,
                  overflowY: showsSkillMenu ? "visible" : "auto",
                  ...(position.flipAbove
                    ? { transform: "translateY(-100%)" }
                    : {}),
                  animation: position.flipAbove
                    ? "comment-popover-in-above 0.15s ease-out"
                    : "comment-popover-in 0.15s ease-out",
                }
          }
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
        >
          <style>{`
        @keyframes comment-popover-in {
          from { opacity: 0; transform: translateY(-8px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes comment-popover-in-above {
          from { opacity: 0; transform: translateY(-100%) translateY(8px); }
          to { opacity: 1; transform: translateY(-100%); }
        }
      `}</style>
          {yieldStyleBlock}

          {/* Header (draggable) */}
          <div
            className="border-border/50 flex items-center justify-between border-b px-3 py-2"
            {...dragHandleProps}
          >
            <span className="text-muted-foreground max-w-[260px] truncate text-xs">
              {headerLabel}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setDialogIsForced(false);
                  setMode("dialog");
                }}
                className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
                title="Expand"
              >
                <ExpandIcon />
              </button>
              <button
                type="button"
                onClick={() => {
                  handleClose();
                }}
                className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
                title="Close"
              >
                <CloseIcon />
              </button>
            </div>
          </div>

          {chipsRow}

          {/* Textarea */}
          <div className="relative px-3 py-2">
            {skillAc.menu && (
              <SkillReferenceMenu
                id={skillListboxId}
                items={skillAc.menu.items}
                activeIndex={skillAc.menu.activeIndex}
                onSelect={(index) => {
                  skillAc.select(index);
                }}
              />
            )}
            <ComposerTextarea
              textareaRef={focusOnMountRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                readComposerCaret();
              }}
              onKeyDown={handleKeyDown}
              onSelectCaret={readComposerCaret}
              placeholder={
                isGlobal ? "Add a global comment..." : "Add a comment..."
              }
              sizeClassName="max-h-64 min-h-[4.5rem]"
              skillReferences={skillReferences}
              tokens={skillAc.referenceTokens}
              mentionChips={mentionChips}
              listboxId={composerListboxId}
              listboxOpen={composerListboxOpen}
              activeOptionId={activeComposerOptionId}
            />
            <HumanOnlySkillNotice skills={skillAc.humanOnlyReferences} />
            <MentionAutocompleteMenu
              id={mentionListboxId}
              menu={mentionAc.menu}
              onSelect={(index) => {
                mentionAc.select(index);
              }}
            />
          </div>

          {/* Footer — same DOM-order/row-reverse pattern as the dialog footer above */}
          {renderComposerHeader()}
        </div>
      </>,
      document.body
    );
  return renderPopover();
};

// ---------------------------------------------------------------------------
// Composer textarea with skill-reference token highlighting
// ---------------------------------------------------------------------------

/** Classes shared by the textarea and its highlight mirror — font, size,
 * and box metrics MUST stay identical or the overlay drifts out of alignment. */
const COMPOSER_TEXT_CLASSES = "w-full bg-transparent text-sm px-1 py-0.5";

/** Per-composer memo for the overlay gutter sync below. */
interface OverlayGutterState {
  /** The overlay the applied value belongs to (a remount invalidates it). */
  overlay: HTMLElement | null;
  /** Last `offsetWidth - clientWidth` seen on the textarea. */
  raw: number;
  /** Extra right padding currently written inline on the overlay, in px. */
  applied: number;
}

const cssPx = (value: string): number => {
  const n = numericLength(value);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Keep the mirror's text column exactly as wide as the textarea's (#1525).
 *
 * A layout-consuming vertical scrollbar (Windows/Linux classic scrollbars; the
 * app's `scrollbar-width: thin` makes them ~12px) narrows the textarea's
 * content box once the composer hits its max height — but the overlay is
 * `overflow: hidden` and keeps its full width, so from the first line that
 * wraps differently the painted glyphs drift away from the native caret, which
 * is the one thing the textarea itself still draws. `scrollbar-gutter: stable`
 * cannot fix this: it is ignored on an `overflow: hidden` box. Mirroring the
 * measured scrollbar width onto the overlay's right padding makes both boxes
 * wrap identically again (and stops the overlay painting under the scrollbar).
 *
 * Overlay scrollbars (macOS, iOS, any touch surface) consume no layout, so the
 * measured width is 0 — and then this writes NOTHING at all, leaving the
 * class-driven padding untouched exactly as before the fix.
 */
const syncOverlayGutter = (
  el: HTMLTextAreaElement,
  overlay: HTMLElement,
  state: OverlayGutterState,
  raw: number
): void => {
  // Nothing measurable changed since the last sync — the common case.
  if (overlay === state.overlay && raw === state.raw) {
    return;
  }
  state.overlay = overlay;
  state.raw = raw;

  const clear = () => {
    if (state.applied === 0) {
      return;
      // never wrote anything; leave the DOM alone
    }
    overlay.style.removeProperty("padding-right");
    state.applied = 0;
  };

  const style = getComputedStyle(el);
  // `offsetWidth - clientWidth` is scrollbar + left/right borders. The borders
  // are shared with the overlay (both boxes are border-box), so only the
  // scrollbar part is the extra gutter the mirror is missing.
  const borders = cssPx(style.borderLeftWidth) + cssPx(style.borderRightWidth);
  const scrollbar = Math.max(0, raw - borders);
  if (scrollbar === 0) {
    clear();
    return;
  }
  // Base padding is read from the textarea (never the overlay, whose computed
  // value may already include a gutter we wrote), so the two can never drift
  // apart if COMPOSER_TEXT_CLASSES changes.
  const base = numericLength(style.paddingRight);
  if (!Number.isFinite(base)) {
    // unmeasurable: fall back to the pre-fix behavior
    clear();
    return;
  }
  overlay.style.paddingRight = `${base + scrollbar}px`;
  state.applied = scrollbar;
};

/**
 * The default chip look: the theme's primary at a wash, one shade stronger
 * than a skill reference's so the two token kinds in one overlay read as
 * siblings rather than the same thing. Deliberately no ring: every class here
 * is one the package already emitted, so a host build's CSS (and the portable
 * guide viewer's) is byte-identical to 0.43.2. A host that wants a pill adds
 * `box-shadow: 0 0 0 Npx <background>` through `tokenClassName` — paint, not
 * layout, per the metric rule above.
 */
const MENTION_CHIP_CLASSES = "text-primary bg-primary/15 rounded-[3px]";

/**
 * One token's span in the highlight overlay.
 *
 * METRIC RULE, load-bearing for every token kind: a span may change COLOR,
 * BACKGROUND, BORDER-RADIUS, BOX-SHADOW and TEXT-DECORATION only. Anything
 * that moves a glyph — padding, margin, border width, font-weight,
 * letter-spacing, font-size — would shift the overlay's text off the
 * textarea's own layout and drift the caret away from the painted glyphs. A
 * pill's breathing room is faked with a paint-only `box-shadow` ring in the
 * chip's own background color.
 */
const renderTokenSpan = (
  range: ComposerTokenRange,
  text: string,
  mentionTokenClassName?: string
): React.ReactNode => {
  if (range.kind === "mention") {
    // `data-mention-token` / `data-mention-kind` are the host's styling hook;
    // `tokenClassName` is appended verbatim and is the host's to keep
    // metric-safe (see the rule above).
    return (
      <span
        key={`mention-${range.start}`}
        data-mention-token={range.person.id}
        data-mention-kind={range.person.kind}
        className={`${MENTION_CHIP_CLASSES}${
          hasText(mentionTokenClassName) ? ` ${mentionTokenClassName}` : ""
        }`}
      >
        {text}
      </span>
    );
  }
  // Human-only tokens carry a quiet dotted underline as their inline marker
  // (text-decoration never affects glyph layout, so overlay alignment is
  // safe). The accessible explanation lives in HumanOnlySkillNotice below
  // the textarea — this overlay is aria-hidden.
  return (
    <span
      key={`skill-${range.start}`}
      data-skill-ref-token={range.skill.entry.name}
      data-skill-ref-human-only={
        range.skill.entry.humanOnly ? "true" : undefined
      }
      className={`text-primary bg-primary/10 rounded-[3px] ${
        range.skill.entry.humanOnly
          ? "decoration-primary/60 underline decoration-dotted underline-offset-2"
          : ""
      }`}
    >
      {text}
    </span>
  );
};

/** The mention half of the highlight layer. Null → no mention source at all. */
export interface ComposerMentionChips {
  /** The people whose `@Label` token still survives in the text. */
  readonly people: readonly MentionPerson[];
  /** Host class appended to each chip (see `MentionSource.tokenClassName`). */
  readonly tokenClassName?: string;
}

interface ComposerTextareaProps {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Caret observer (skill autocomplete). */
  onSelectCaret: () => void;
  placeholder: string;
  /** Mode-specific min/max height classes. */
  sizeClassName: string;
  textareaRef: (el: HTMLTextAreaElement | null) => void;
  /** Positioned skill-reference occurrences to highlight. */
  tokens: SkillReferenceToken[];
  /** Off → no skill-reference contribution to the highlight layer. */
  skillReferences: boolean;
  /**
   * The mention contribution, or null with no `mentionSource`. Present (even
   * with nobody tagged yet) it turns the overlay on, so the first pick paints
   * a chip without swapping the textarea for a different element.
   */
  mentionChips: ComposerMentionChips | null;
  /** ARIA relationship to the skill-reference listbox. */
  listboxId: string;
  listboxOpen: boolean;
  activeOptionId?: string | undefined;
}

/**
 * The composer's textarea. With NEITHER token source active this is exactly
 * the pre-feature `<textarea>`; with either one on, its tokens are painted by
 * a mirrored, aria-hidden overlay rendered BEHIND a transparent-text textarea
 * (a textarea cannot style substrings). ONE overlay serves both sources: two
 * mirrored layers could never stay pixel-aligned with each other, and only
 * one of them could own the scroll sync. The overlay shares the exact
 * font/padding/wrapping metrics and mirrors scroll position, and token spans
 * obey the metric rule on `renderTokenSpan` (paint only, never layout), so
 * the glyphs the browser lays out in the textarea and the glyphs the overlay
 * paints coincide. During IME composition the overlay hides and the textarea
 * text becomes visible again (`.pn-ref-composing`), keeping native
 * composition rendering (underlines, candidate highlights) intact.
 */
const ComposerTextarea: React.FC<ComposerTextareaProps> = ({
  value,
  onChange,
  onKeyDown,
  onSelectCaret,
  placeholder,
  sizeClassName,
  textareaRef,
  tokens,
  skillReferences,
  mentionChips,
  listboxId,
  listboxOpen,
  activeOptionId,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const [composing, setComposing] = useState(false);
  const gutterRef = useRef<OverlayGutterState>({
    overlay: null,
    raw: 0,
    applied: 0,
  });

  const syncScroll = useCallback((el: HTMLTextAreaElement) => {
    const overlay = overlayRef.current;
    if (!overlay) {
      return;
    }
    // Reads before writes so a sync costs at most one forced layout.
    const { scrollTop, scrollLeft } = el;
    const raw = el.offsetWidth - el.clientWidth;
    overlay.scrollTop = scrollTop;
    overlay.scrollLeft = scrollLeft;
    syncOverlayGutter(el, overlay, gutterRef.current, raw);
  }, []);

  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const attachRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      innerRef.current = el;
      textareaRef(el);
    },
    [textareaRef]
  );

  // The overlay exists while EITHER source is active. `mentionChips` turns it
  // on for the whole life of a mention composer, not only once somebody is
  // tagged, so a pick never swaps the textarea element under the caret.
  const mentionPeople = mentionChips?.people;
  const highlight = skillReferences || mentionChips !== null;

  // The one list of spans the overlay paints, from every active source.
  // Skill references are the earlier group, so they win a byte both claim.
  const ranges = useMemo(
    () =>
      mergeTokenRanges(value, [
        skillReferences ? skillTokenRanges(tokens) : [],
        mentionPeople ? mentionTokenRanges(value, mentionPeople) : [],
      ]),
    [value, tokens, skillReferences, mentionPeople]
  );

  // Keep the mirror aligned when the value changes without a scroll event
  // (e.g. programmatic insertion moving the caret into a scrolled region).
  useEffect(() => {
    if (innerRef.current?.value === value) {
      syncScroll(innerRef.current);
    }
  }, [value, syncScroll]);

  // `syncScroll` otherwise only runs on scroll and on value change, so a
  // window/panel resize that grows or drops the textarea's scrollbar without a
  // keystroke would leave the gutter stale until the next one.
  useEffect((): (() => void) | undefined => {
    const el = innerRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (innerRef.current) {
        syncScroll(innerRef.current);
      }
    });
    if (highlight) {
      observer.observe(el);
    }
    return () => {
      observer.disconnect();
    };
  }, [highlight, syncScroll]);

  if (!highlight) {
    return (
      <textarea
        data-pn-mobile-editable="true"
        // Absent any open menu these are all undefined, so the plain textarea
        // renders exactly the attributes it always did.
        aria-autocomplete={listboxOpen ? "list" : undefined}
        aria-controls={listboxOpen ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        ref={attachRef}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onSelect={onSelectCaret}
        placeholder={placeholder}
        className={`${COMPOSER_TEXT_CLASSES} placeholder:text-muted-foreground resize-none focus:outline-none ${sizeClassName}`}
        style={{ fieldSizing: "content" }}
      />
    );
  }

  const segments: React.ReactNode[] = [];
  let pos = 0;
  for (const range of ranges) {
    if (range.start > pos) {
      segments.push(value.slice(pos, range.start));
    }
    segments.push(
      renderTokenSpan(
        range,
        value.slice(range.start, range.end),
        mentionChips?.tokenClassName
      )
    );
    pos = range.end;
  }
  segments.push(value.slice(pos));

  return (
    <div className="relative">
      <div
        ref={overlayRef}
        aria-hidden="true"
        // Names the SKILL-reference layer, so a skill composer's overlay is
        // byte-identical to the one it rendered before mentions existed; a
        // mentions-only overlay is found by its mirror attribute below.
        data-skill-ref-overlay={skillReferences ? "true" : undefined}
        data-pn-mobile-editable-mirror="true"
        className={`${COMPOSER_TEXT_CLASSES} ${sizeClassName} pointer-events-none absolute inset-0 overflow-hidden break-words whitespace-pre-wrap`}
        style={composing ? { visibility: "hidden" } : undefined}
      >
        {segments}
        {"\n"}
      </div>
      <textarea
        data-pn-mobile-editable="true"
        aria-label={placeholder}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={listboxOpen ? listboxId : undefined}
        aria-owns={listboxOpen ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        ref={attachRef}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onSelect={onSelectCaret}
        onScroll={(e) => {
          syncScroll(e.currentTarget);
        }}
        onCompositionStart={() => {
          setComposing(true);
        }}
        onCompositionEnd={() => {
          setComposing(false);
        }}
        placeholder={placeholder}
        className={`${COMPOSER_TEXT_CLASSES} placeholder:text-muted-foreground pn-ref-input relative resize-none focus:outline-none ${
          composing ? "pn-ref-composing" : ""
        } ${sizeClassName}`}
        style={{ fieldSizing: "content" }}
      />
    </div>
  );
};

// Icons

const ChevronUpIcon = () => (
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
      d="M4.5 15.75l7.5-7.5 7.5 7.5"
    />
  </svg>
);

const ChevronDownIcon = () => (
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
      d="M19.5 8.25l-7.5 7.5-7.5-7.5"
    />
  </svg>
);

const ExpandIcon = () => (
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
      d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5"
    />
  </svg>
);

const CollapseIcon = () => (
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
      d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25"
    />
  </svg>
);

const CloseIcon = () => (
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
      d="M6 18L18 6M6 6l12 12"
    />
  </svg>
);
