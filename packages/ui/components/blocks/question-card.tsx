import {
  canonicalQuestionAnswer,
  emptyQuestionAnswer,
  isQuestionAnswerEmpty,
  questionStatus,
  recommendedQuestionAnswer,
} from "@plannotator/core/question-block";
import type {
  IndexedQuestion,
  ParsedQuestion,
  QuestionAnswer,
  QuestionStatus,
} from "@plannotator/core/question-block";
import React, { useId, useMemo, useRef, useState } from "react";

import type { CallbackResult } from "../../utils/values";
import { requireValue, hasText, nonEmpty } from "../../utils/values";
import { InlineMarkdown } from "../inline-markdown";

/**
 * A `:::question` block rendered as an answer card (the approved "Card"
 * variant): an eyebrow with "Question N of M" and a status tag, the prompt,
 * its context, then the choices (native radios / checkboxes plus an always
 * present "Other…"), or a text box for a free-text question, and a footer
 * with Add note · Skip · Accept recommended.
 *
 * The prompt, context and choice text stay ordinary document prose, so a
 * reviewer can select and annotate any of it; only the chrome (eyebrow, tags,
 * footer) is `annotation-exclude`. A click on a choice row picks it only when
 * the pointer barely moved and no text is selected, so a drag across option
 * text makes an annotation, never a pick.
 *
 * State is derived: `answer` comes from the host (Plannotator: the document's
 * annotation carrying `questionAnswer` for this key). Two ways to write:
 * - live (`onAnswer`): every change calls it with the next answer, or null
 *   when it became empty; the host upserts or removes the annotation.
 * - explicit save (`onSaveAnswer`): changes stay a local draft; the footer
 *   shows Save answer and Cancel (and no Skip), Save calls `onSaveAnswer`
 *   once, Cancel returns to the host's answer.
 * With neither the block is read-only.
 *
 * A host can add its own actions at the right of the footer
 * (`renderFooter`), and a question carrying `Decision: when answered` or a
 * `Decision: [statement](url)` link shows that beside the prompt. A host can
 * also let the reviewer switch a question's decision recording off and on
 * (`decisionRecording` + `onToggleDecisionRecording`; with
 * `decisionScope: 'any'`, any question without a recorded decision once the
 * host supplies a state), open its own decision
 * card from the tag's words (`onOpenDecision`), and hide the card's own
 * status tag to draw its own (`statusTag: 'none'`).
 */

/** Pointer travel (px) above which a press on a choice row is a drag. */
const DRAG_THRESHOLD_MOUSE = 4;
const DRAG_THRESHOLD_TOUCH = 10;
/** A second click on the same choice within this window is a double-click:
 *  it selects a word, so the pick its first click made is taken back. */
const DOUBLE_CLICK_REVERT_MS = 800;

const now = (): number =>
  typeof performance === "undefined" ? Date.now() : performance.now();

const cx = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(" ");

/** The box every pill in the eyebrow shares (the status tags, the decision
 *  tags, the toggle and the split tag): one height, one line-height, and a
 *  1px border on all of them (transparent unless the tone draws it), so the
 *  dashed "Open" tag is no taller than the rest. The pill group itself is a
 *  flex row centred on its axis, so no pill rides its own baseline (the split
 *  tag's baseline came from its icon-only switch, which lifted it).
 *  `align-[1px]` does nothing inside that flex row; it stays because it is
 *  the only use of the class, and dropping it would change the stylesheet
 *  the guides.show viewer pins (a deploy for no visible change). */
const PILL =
  "annotation-exclude select-none inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded border px-1.5 align-[1px] text-[10.5px] font-semibold leading-4 tracking-[0.03em]";

const Tag: React.FC<{
  tone: "rec" | "ok" | "skip" | "open";
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}> = ({ tone, children, className, style }) => (
  <span
    className={cx(
      PILL,
      tone === "rec" && "border-transparent bg-primary/15 text-primary",
      tone === "ok" && "border-transparent bg-success/15 text-success",
      tone === "skip" && "border-transparent bg-muted text-muted-foreground",
      tone === "open" && "border-dashed border-border text-muted-foreground",
      className
    )}
    style={style}
    data-pinpoint-ignore=""
  >
    {children}
  </span>
);

const CheckGlyph = () => (
  <svg
    viewBox="0 0 16 16"
    width="10"
    height="10"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    aria-hidden="true"
  >
    <path d="m3.5 8.5 3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const DiamondGlyph = () => (
  <svg
    viewBox="0 0 24 24"
    width="10"
    height="10"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
    className="shrink-0"
  >
    <path
      d="M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z"
      strokeLinejoin="round"
    />
  </svg>
);

/** Draws a decision tag in its "off" state: the same words with a dotted
 *  outline instead of the tinted fill, faded. The theme's muted-foreground
 *  alone is exactly the "Open" tag's color beside it, so the off tag read as
 *  barely dimmer than an on one. Text, icon and outline (all `currentColor`)
 *  are muted-foreground mixed 55% with transparent: the look of
 *  `opacity: 0.55` on the tag, without `opacity`, which would also fade the
 *  keyboard focus ring (a `ring-primary` box-shadow on the tag's buttons)
 *  that must stay at full strength. Inline so it adds no utility classes to
 *  the shared stylesheet and wins over the tag's `text-primary`. */
const DECISION_OFF_STYLE: React.CSSProperties = {
  background: "transparent",
  color: "color-mix(in oklab, var(--muted-foreground) 55%, transparent)",
  outline: "1px dotted currentColor",
  outlineOffset: "-1px",
};

const norm = (x: QuestionAnswer | null | undefined) =>
  !x || isQuestionAnswerEmpty(x)
    ? ""
    : JSON.stringify([
        x.selected,
        x.other ?? "",
        x.text ?? "",
        x.note ?? "",
        Boolean(x.skipped),
      ]);

/** Two answers say the same thing (identity and line ignored). */
const sameAnswer = (
  a: QuestionAnswer | null | undefined,
  b: QuestionAnswer | null | undefined
): boolean => norm(a) === norm(b);

/** What `onSaveAnswer` may return: nothing (the save is done), or a promise
 *  the card waits on (rejecting keeps the draft so the reviewer can retry). */
export type QuestionSaveResult = CallbackResult<Promise<unknown>>;

export interface QuestionBlockProps {
  blockId: string | undefined;
  indexed: IndexedQuestion;
  /** How many question blocks the document has (for "Question N of M"). */
  total: number;
  answer?: QuestionAnswer | undefined;
  onAnswer?:
    | ((blockId: string, answer: QuestionAnswer | null, key: string) => void)
    | undefined;
  /** Explicit save mode (takes precedence over `onAnswer`): edits stay a
   *  draft in the card until Save, which calls this with the question's key
   *  and the answer (null when the draft is empty). The host stores it and
   *  passes it back as `answer`. */
  onSaveAnswer?:
    | ((key: string, answer: QuestionAnswer | null) => QuestionSaveResult)
    | undefined;
  /** Label of the explicit-save-mode Save button (default "Save answer"),
   *  or a function of the question that returns it. */
  saveLabel?: string | ((question: ParsedQuestion) => string) | undefined;
  /** Host actions at the right end of the footer, given the question and its
   *  saved answer (never the unsaved draft). Rendered in read-only cards too;
   *  return null for nothing. */
  renderFooter?:
    | ((
        question: IndexedQuestion,
        answer: QuestionAnswer | undefined
      ) => React.ReactNode)
    | undefined;
  /** Whether answering this question records a decision. On a question
   *  carrying `Decision: when answered` it defaults to true; false draws the
   *  "Records a decision" tag dimmed with a dotted outline and hides the
   *  "Answering this records a decision" row. On a question WITHOUT a
   *  decision line it is ignored unless `decisionScope` is `'any'` (ui
   *  0.52.1); then a defined value adds the tag in that state (false: off;
   *  true: on, with the row), so a host can let any answer become a
   *  decision, and undefined leaves the question with no tag. Has no effect
   *  on a question whose decision is already recorded
   *  (`Decision: [statement](url)`). */
  decisionRecording?: boolean | undefined;
  /** Which questions can carry the "Records a decision" tag (ui 0.52.1).
   *  `'when-answered'` (default, the 0.52.0 behaviour): only a question that
   *  carries `Decision: when answered`. `'any'`: also a question with no
   *  decision line, once the host passes a `decisionRecording` for it. */
  decisionScope?: "when-answered" | "any" | undefined;
  /** Makes the "Records a decision" tag a toggle button (`aria-pressed`):
   *  a click calls this with the question's key and the next state. The host
   *  stores it and passes it back as `decisionRecording`. Not offered in a
   *  read-only card (no answer handler), which draws the tag as it stands. */
  onToggleDecisionRecording?:
    | ((key: string, next: boolean) => void)
    | undefined;
  /** Opens the host's decision card (ui 0.52.1). Given, the tag splits into
   *  two targets inside one visual tag: the diamond is the switch
   *  (`onToggleDecisionRecording`, labelled "Record as a decision") and the
   *  words "Records a decision" are a button (`aria-haspopup="dialog"`) that
   *  calls this with the question's key and the words' own element, to
   *  anchor a popover. Offered whether recording is on or off (the host
   *  decides what an off question's card does). Not offered in a read-only
   *  card. */
  onOpenDecision?: ((key: string, anchor: HTMLElement) => void) | undefined;
  /** `'none'` hides the card's own status tag (Open / Answered / Settled /
   *  Skipped) so the host can draw its own; the decision tags stay. Default
   *  `'card'`. */
  statusTag?: "card" | "none" | undefined;
  /** The host's own words for the card's status tag, per question (ui seam;
   *  the Plannotator Inbox says "Not sent" for a pick it has saved but not
   *  sent, where the card would say "Answered"). Return undefined for the
   *  card's own tag. Absent: today's tags. Ignored with `statusTag: 'none'`. */
  statusLabel?:
    | ((
        question: IndexedQuestion,
        status: QuestionStatus
      ) => QuestionStatusLabel | undefined)
    | undefined;
  /** Host content drawn right under the prompt (a host note such as "Replaces
   *  <an earlier question>"), given the question. Return null for none.
   *  Absent: nothing is drawn there (today's card). */
  renderBelowPrompt?:
    | ((question: IndexedQuestion) => React.ReactNode)
    | undefined;
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  githubRepo?: string | undefined;
  repoHost?: string | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
}

/** A host's status tag (`statusLabel`): its words, and the tone of one of the card's own tags (default `open`). */
export interface QuestionStatusLabel {
  label: string;
  tone?: "ok" | "open" | "skip";
}

export const QuestionCard: React.FC<
  QuestionBlockProps & { QuestionContext: React.FC<QuestionContextProps> }
> = ({
  QuestionContext,
  blockId,
  indexed,
  total,
  answer: storedAnswer,
  onAnswer: onLiveAnswer,
  onSaveAnswer,
  saveLabel,
  renderFooter,
  decisionRecording,
  decisionScope = "when-answered",
  onToggleDecisionRecording,
  onOpenDecision,
  statusTag = "card",
  statusLabel,
  renderBelowPrompt,
  onOpenLinkedDoc,
  onOpenCodeFile,
  imageBaseDir,
  onImageClick,
  githubRepo,
  repoHost,
  onNavigateAnchor,
}) => {
  const { question, number } = indexed;
  // An answer saved under an older label of a choice (0.28.1 read a wrapped
  // plain bullet's first line as its label) shows that choice picked; the
  // next edit stores the current label.
  const savedAnswer = useMemo(
    () =>
      storedAnswer
        ? canonicalQuestionAnswer(question, storedAnswer)
        : storedAnswer,
    [question, storedAnswer]
  );
  const saveMode = !!onSaveAnswer;
  // Save mode: the unsaved draft (null = the reviewer emptied it). Absent
  // means the card shows the host's answer.
  const [draft, setDraft] = useState<{ answer: QuestionAnswer | null } | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const readAnswer = () => {
    const answer: QuestionAnswer | undefined =
      saveMode && draft ? (draft.answer ?? undefined) : savedAnswer;
    const dirty = saveMode && !!draft && !sameAnswer(draft.answer, savedAnswer);
    return { answer, dirty };
  };
  const { answer, dirty } = readAnswer();
  // Every edit goes through here: straight to the host in live mode, into the
  // draft in save mode.
  // A draft edited back to the saved answer is dropped, so a later host
  // update to `answer` shows instead of a stale copy.
  const onAnswer = onSaveAnswer
    ? (_blockId: string, next: QuestionAnswer | null) => {
        setDraft(sameAnswer(next, savedAnswer) ? null : { answer: next });
      }
    : onLiveAnswer;
  const readOnly = !onAnswer;

  const save = () => {
    if (!onSaveAnswer || !draft || saving) {
      return;
    }
    const next =
      draft.answer && !isQuestionAnswerEmpty(draft.answer)
        ? draft.answer
        : null;
    const submitted = draft;
    const result = onSaveAnswer(question.key, next);
    if (result && typeof result.then === "function") {
      setSaving(true);
      const completeSave = async () => {
        try {
          await result;
        } catch {
          setSaving(false);
          return;
        }
        setSaving(false);
        setDraft((current) => (current === submitted ? null : current));
      };
      void completeSave();
    } else {
      setDraft(null);
    }
  };
  const cancel = () => {
    setDraft(null);
    setNotePinned(null);
  };
  const hostFooter = renderFooter?.(indexed, savedAnswer);
  const hasHostFooter =
    hostFooter !== null && hostFooter !== undefined && hostFooter !== false;
  const uid = useId().replaceAll(":", "");
  const promptId = `q-prompt-${uid}`;
  const contextId = `q-context-${uid}`;
  const suggestId = `q-suggest-${uid}`;
  const noteLabelId = `q-note-${uid}`;
  // null = follow the answer (open while a note exists); a click pins it.
  const [notePinned, setNotePinned] = useState<boolean | null>(null);
  const noteOpen = notePinned ?? Boolean(answer?.note?.trim());
  const pressRef = useRef<{ x: number; y: number; touch: boolean } | null>(
    null
  );
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const lastPickRef = useRef<{
    label: string;
    before: QuestionAnswer | undefined;
    at: number;
  } | null>(null);

  const inline = (text: string) => (
    <InlineMarkdown
      text={text}
      imageBaseDir={imageBaseDir}
      onImageClick={onImageClick}
      onOpenLinkedDoc={onOpenLinkedDoc}
      onOpenCodeFile={onOpenCodeFile}
      githubRepo={githubRepo}
      repoHost={repoHost}
      onNavigateAnchor={onNavigateAnchor}
    />
  );

  // A note alone does not change a settled choice: the [x] stays drawn (and
  // the status stays Settled) until the reviewer picks, fills Other or skips.
  const getAnswerStatus = () => {
    const status = questionStatus(question, answer);
    const hostStatus =
      statusTag === "none" ? undefined : statusLabel?.(indexed, status);
    const answered = status === "answered";
    const skipped = status === "skipped";
    const settled = status === "settled";
    const settledLabels = question.choices
      .filter((c) => c.settled)
      .map((c) => c.label);
    const hasRecommendation =
      question.choices.some((c) => c.recommended) ||
      Boolean(question.suggestedText);
    const selected =
      answered || skipped ? requireValue(answer).selected : settledLabels;
    const base = answer ?? emptyQuestionAnswer(indexed);
    return {
      status,
      hostStatus,
      answered,
      skipped,
      settled,
      hasRecommendation,
      selected,
      base,
    };
  };
  const {
    status,
    hostStatus,
    answered,
    skipped,
    settled,
    hasRecommendation,
    selected,
    base,
  } = getAnswerStatus();

  const commit = (next: QuestionAnswer) => {
    if (!onAnswer) {
      return;
    }
    onAnswer(
      blockId ?? "",
      isQuestionAnswerEmpty(next) ? null : next,
      question.key
    );
  };

  const pick = (label: string, checked: boolean) => {
    lastPickRef.current = { label, before: answer, at: now() };
    const { skipped: _s, ...rest } = base;
    if (question.kind === "multi") {
      const nextSelected = checked
        ? [...selected.filter((l) => l !== label), label]
        : selected.filter((l) => l !== label);
      // Keep document order, not click order.
      const order = question.choices.map((c) => c.label);
      nextSelected.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      commit({ ...rest, selected: nextSelected });
    } else if (checked) {
      const { other: _o, ...single } = rest;
      commit({ ...single, selected: [label] });
    }
  };

  const setOther = (value: string) => {
    const { skipped: _s, other: _o, ...rest } = base;
    const getKeepSelected = () => {
      if (question.kind === "multi") {
        return selected;
      }
      if (value.trim()) {
        return [];
      }
      return rest.selected;
    };
    const keepSelected = getKeepSelected();
    commit({
      ...rest,
      selected: keepSelected,
      ...(value ? { other: value } : {}),
    });
  };

  const setText = (value: string) => {
    const { skipped: _s, text: _t, ...rest } = base;
    commit({ ...rest, ...(value ? { text: value } : {}) });
  };

  const setNote = (value: string) => {
    const { note: _n, ...rest } = base;
    commit({ ...rest, ...(value ? { note: value } : {}) });
  };

  const toggleSkip = () => {
    if (base.skipped === true) {
      const { skipped: _s, ...rest } = base;
      commit(rest);
      return;
    }
    const { other: _o, text: _t, ...rest } = base;
    commit({ ...rest, selected: [], skipped: true });
  };

  const acceptRecommended = () => {
    const next = recommendedQuestionAnswer(indexed, base);
    if (next) {
      commit(next);
    }
  };

  const toggleNote = () => {
    const opening = !noteOpen;
    setNotePinned(opening);
    if (opening) {
      requestAnimationFrame(() => {
        noteRef.current?.focus();
      });
    }
  };

  // Drag-vs-pick guard. A native <label> forwards its click to the input, so
  // cancelling the click is what keeps a text drag from also picking. It runs
  // in the capture phase so the cancel lands before any label activation.
  const onRowPointerDown = (event: React.PointerEvent) => {
    pressRef.current = {
      x: event.clientX,
      y: event.clientY,
      touch: event.pointerType === "touch",
    };
  };
  const onRowClick = (event: React.MouseEvent, label: string) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (event.target instanceof HTMLInputElement) {
      return;
    }
    // A double-click selects a word to annotate, never picks: the second
    // click is cancelled, and the pick the first click made (if any, on this
    // choice, just now) is taken back.
    if (event.detail >= 2) {
      event.preventDefault();
      const last = lastPickRef.current;
      lastPickRef.current = null;
      if (
        onAnswer &&
        last &&
        last.label === label &&
        now() - last.at <= DOUBLE_CLICK_REVERT_MS
      ) {
        const { before } = last;
        onAnswer(
          blockId ?? "",
          before && !isQuestionAnswerEmpty(before) ? before : null,
          question.key
        );
      }
      return;
    }
    const limit =
      press?.touch === true ? DRAG_THRESHOLD_TOUCH : DRAG_THRESHOLD_MOUSE;
    const moved =
      !!press &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > limit;
    const selection =
      typeof window === "undefined" ? null : window.getSelection();
    const selecting =
      !!selection &&
      !selection.isCollapsed &&
      selection.toString().trim() !== "";
    if (moved || selecting) {
      event.preventDefault();
    }
  };

  const getChoiceLabels = () => {
    const eyebrow =
      number > 0
        ? `Question ${number} of ${total}${question.kind === "multi" ? " · pick any" : ""}`
        : `Question${question.kind === "multi" ? " · pick any" : ""}`;
    const groupName = `question-${uid}`;
    const inputType = question.kind === "multi" ? "checkbox" : "radio";
    const other = answer?.other ?? "";
    const otherOn = other.trim() !== "";
    return { eyebrow, groupName, inputType, other, otherOn };
  };
  const { eyebrow, groupName, inputType, other, otherOn } = getChoiceLabels();

  // A `Decision: when answered` question the host may switch off, or (with
  // `decisionScope: 'any'`) any other question once the host supplies a
  // recording state for it. A recorded decision (`question.decision`) is
  // never affected.
  const getDecisionOptions = () => {
    const decisionCapable =
      !question.decision &&
      (!!question.decisionOnAnswer ||
        (decisionScope === "any" && decisionRecording !== undefined));
    const recordingOn = decisionRecording ?? true;
    const decisionToggleable =
      decisionCapable && !readOnly && !!onToggleDecisionRecording;
    const decisionOpenable = decisionCapable && !readOnly && !!onOpenDecision;
    return {
      decisionCapable,
      recordingOn,
      decisionToggleable,
      decisionOpenable,
    };
  };
  const { decisionCapable, recordingOn, decisionToggleable, decisionOpenable } =
    getDecisionOptions();
  // Present only when the host speaks to recording, so a card without these
  // props carries exactly the attributes it always did.
  const getRecordingAttr = (): string | undefined => {
    if (
      decisionCapable &&
      (decisionRecording !== undefined || !!onToggleDecisionRecording)
    ) {
      if (recordingOn) {
        return "on";
      }
      return "off";
    }
    return undefined;
  };
  const recordingAttr = getRecordingAttr();

  const getSuggestion = () => {
    const describedBy =
      [
        question.context ? contextId : null,
        hasText(question.suggestedText) && !answered ? suggestId : null,
      ]
        .filter(Boolean)
        .join(" ") || undefined;

    // The suggestion the agent wrote that is not one of the choices (a choice
    // question's `Recommended:` naming none of them; a text question's whole
    // suggestion): "Accept recommended" fills it in, so the card shows it.
    const suggestedLine = hasText(question.suggestedText) && !answered && (
      <div
        id={suggestId}
        className="text-muted-foreground mt-2 flex items-start gap-2 text-[12.5px]"
        data-question-suggested=""
      >
        <span className="min-w-0 flex-1">
          <Tag tone="rec">Suggested</Tag> {inline(question.suggestedText)}
        </span>
        {!readOnly && (
          <button
            type="button"
            onClick={acceptRecommended}
            className="bg-primary/15 text-primary hover:bg-primary/25 focus-visible:outline-primary shrink-0 rounded-md px-2.5 py-[3px] text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            Use
          </button>
        )}
      </div>
    );
    return { describedBy, suggestedLine };
  };
  const { describedBy, suggestedLine } = getSuggestion();

  const renderDecisionControls = () => {
    if (decisionOpenable) {
      return (
        // Two targets in one tag: the diamond switches recording, the
        // words open the host's decision card. Siblings, never nested.
        // Target size (WCAG 2.5.8) without changing the drawn tag: the
        // diamond's invisible `before:` box reaches 6 px past it on every
        // side (24 px wide, about 30 px tall), and the words, positioned
        // and later in the tree, paint over its right-hand part, so a
        // click on the words is always the words. The words (110 px wide)
        // meet the spacing exception: nothing else to click within 12 px
        // of their centre line.
        <>
          <span
            className="annotation-exclude bg-primary/15 text-primary inline-flex h-[18px] items-stretch rounded border border-transparent text-[10.5px] leading-4 font-semibold tracking-[0.03em] whitespace-nowrap select-none"
            style={recordingOn ? undefined : DECISION_OFF_STYLE}
            data-pinpoint-ignore=""
            data-question-decision-tag=""
          >
            {decisionToggleable ? (
              <button
                type="button"
                aria-pressed={recordingOn}
                aria-label="Record as a decision"
                title="Record as a decision"
                onClick={() => {
                  onToggleDecisionRecording?.(question.key, !recordingOn);
                }}
                className="focus-visible:ring-primary relative inline-flex cursor-pointer items-center rounded pr-0.5 pl-1.5 before:absolute before:-inset-1.5 before:content-[''] focus-visible:ring-2 focus-visible:outline-none"
                data-question-decision-toggle=""
              >
                <DiamondGlyph />
              </button>
            ) : (
              <span className="inline-flex items-center pr-0.5 pl-1.5">
                <DiamondGlyph />
              </span>
            )}
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={(event) => {
                onOpenDecision?.(question.key, event.currentTarget);
              }}
              className="focus-visible:ring-primary relative cursor-pointer rounded pr-1.5 pl-0.5 underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none"
              data-question-decision-open=""
            >
              Records a decision
            </button>
          </span>{" "}
        </>
      );
    }
    if (decisionToggleable) {
      return (
        // Focus shows as a ring, not an outline: the dotted outline is
        // what draws the off state.
        <>
          <button
            type="button"
            aria-pressed={recordingOn}
            onClick={() => {
              onToggleDecisionRecording?.(question.key, !recordingOn);
            }}
            className={cx(
              PILL,
              "cursor-pointer border-transparent bg-primary/15 text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            )}
            style={recordingOn ? undefined : DECISION_OFF_STYLE}
            data-pinpoint-ignore=""
            data-question-decision-toggle=""
          >
            <DiamondGlyph />
            Records a decision
          </button>{" "}
        </>
      );
    }
    if (recordingOn) {
      return (
        <>
          <Tag tone="rec">
            <DiamondGlyph />
            Records a decision
          </Tag>{" "}
        </>
      );
    }
    return (
      <>
        <Tag tone="rec" style={DECISION_OFF_STYLE}>
          <DiamondGlyph />
          Records a decision
        </Tag>{" "}
      </>
    );
  };
  const getDecisionState = (): string | undefined => {
    if (question.decision) {
      return "recorded";
    }
    if (question.decisionOnAnswer) {
      return "on-answer";
    }
    return undefined;
  };
  const renderQuestionFooter = () =>
    !hasHostFooter && !dirty ? (
      !readOnly &&
      !answered &&
      !settled &&
      hasRecommendation && (
        <button
          type="button"
          onClick={acceptRecommended}
          className="border-primary/45 bg-primary/10 text-primary hover:bg-primary/20 focus-visible:outline-primary ml-auto rounded-md border px-2.5 py-[3px] text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Accept recommended
        </button>
      )
    ) : (
      <div className="ml-auto flex items-center gap-1">
        {!readOnly && !answered && !settled && hasRecommendation && (
          <button
            type="button"
            onClick={acceptRecommended}
            className="border-primary/45 bg-primary/10 text-primary hover:bg-primary/20 focus-visible:outline-primary rounded-md border px-2.5 py-[3px] text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            Accept recommended
          </button>
        )}
        {hasHostFooter && (
          <span
            className="inline-flex items-center gap-1"
            data-question-host-footer=""
          >
            {hostFooter}
          </span>
        )}
        {dirty && (
          <>
            <button
              type="button"
              onClick={cancel}
              disabled={saving}
              className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-[5px] px-[7px] py-[3px] text-xs disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={saving}
              aria-busy={saving || undefined}
              className="bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:outline-primary rounded-md px-2.5 py-[3px] text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
            >
              {nonEmpty(
                typeof saveLabel === "function"
                  ? saveLabel(question)
                  : saveLabel
              ) ?? "Save answer"}
            </button>
          </>
        )}
      </div>
    );
  const renderClearAction = () =>
    !readOnly &&
    !saveMode && (
      <button
        type="button"
        onClick={toggleSkip}
        aria-pressed={skipped}
        className={cx(
          "rounded-[5px] px-[7px] py-[3px] text-xs hover:bg-muted hover:text-foreground",
          skipped ? "text-foreground" : "text-muted-foreground"
        )}
      >
        {skipped ? "Unskip" : "Skip"}
      </button>
    );
  const renderNoteToggle = () =>
    !readOnly && (
      <button
        type="button"
        onClick={toggleNote}
        aria-expanded={noteOpen}
        className={cx(
          "rounded-[5px] px-[7px] py-[3px] text-xs hover:bg-muted hover:text-foreground",
          noteOpen ? "text-foreground" : "text-muted-foreground"
        )}
      >
        {noteOpen ? "Hide note" : "Add note"}
      </button>
    );
  const renderNoteField = () =>
    noteOpen &&
    (!readOnly || Boolean(answer?.note?.trim())) && (
      <div className="mt-2">
        <p
          id={noteLabelId}
          className="annotation-exclude text-muted-foreground mb-1 ml-0.5 text-[10.5px] font-semibold tracking-[0.07em] uppercase select-none"
        >
          Note
        </p>
        <textarea
          ref={noteRef}
          className="annotation-exclude border-border bg-background text-foreground placeholder:text-muted-foreground/70 focus:border-ring focus:ring-ring block min-h-[54px] w-full resize-y rounded-[7px] border px-2.5 py-2 text-[13.5px] leading-normal outline-none focus:ring-1"
          aria-labelledby={noteLabelId}
          placeholder="Context for the agent…"
          value={answer?.note ?? ""}
          onChange={(e) => {
            setNote(e.target.value);
          }}
          disabled={readOnly}
        />
      </div>
    );
  const renderAnswerField = () =>
    question.kind === "text" ? (
      <>
        {suggestedLine}
        <textarea
          className={cx(
            // annotation-exclude: typed text is not document text, so a
            // text-search restore of another annotation never lands in it.
            "annotation-exclude mt-2.5 block min-h-[74px] w-full resize-y rounded-[7px] border border-border bg-background px-2.5 py-2 text-[13.5px] leading-normal text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring focus:ring-1 focus:ring-ring disabled:cursor-default",
            skipped && "opacity-55"
          )}
          aria-labelledby={promptId}
          placeholder={readOnly ? "" : "Type your answer…"}
          value={answer?.text ?? ""}
          onChange={(e) => {
            setText(e.target.value);
          }}
          disabled={readOnly}
        />
      </>
    ) : (
      <>
        {suggestedLine}
        <div
          className={cx("mt-2.5 grid gap-0.5", skipped && "opacity-55")}
          role={inputType === "radio" ? "radiogroup" : "group"}
          aria-labelledby={promptId}
        >
          {question.choices.map((choice) => {
            const checked = selected.includes(choice.label);
            return (
              <label
                key={choice.label}
                className={cx(
                  "flex items-start gap-2.5 rounded-[7px] px-[9px] py-1.5 transition-colors",
                  readOnly
                    ? "cursor-default"
                    : "cursor-pointer hover:bg-muted/45",
                  checked && "bg-primary/12 hover:bg-primary/12"
                )}
                data-question-option=""
                onPointerDown={onRowPointerDown}
                onClickCapture={(event) => {
                  onRowClick(event, choice.label);
                }}
              >
                <input
                  type={inputType}
                  name={groupName}
                  checked={checked}
                  onChange={(e) => {
                    pick(choice.label, e.target.checked);
                  }}
                  className="accent-primary mt-[3px] h-[15px] w-[15px] shrink-0 cursor-pointer disabled:cursor-default"
                  disabled={readOnly}
                />
                <span
                  className="text-foreground min-w-0 flex-1 text-[13.5px] leading-[1.45] select-text"
                  data-question-part="choice"
                >
                  <span className="font-[550]">{inline(choice.label)}</span>
                  {hasText(choice.description) && (
                    <span className="text-muted-foreground">
                      {" "}
                      — {inline(choice.description)}
                    </span>
                  )}
                  {choice.recommended && (
                    <>
                      {" "}
                      <Tag tone="rec">Recommended</Tag>
                    </>
                  )}
                </span>
              </label>
            );
          })}
          {/* A read-only card with no Other answer has nothing to show there (it drew a bare "+"). */}
          {(!readOnly || otherOn) && (
            <div className="flex items-center gap-2.5 rounded-[7px] px-[9px] py-[5px]">
              <span
                aria-hidden="true"
                className={cx(
                  "annotation-exclude select-none grid h-[15px] w-[15px] shrink-0 place-items-center border-[1.5px] text-[11px] leading-none",
                  question.kind === "multi" ? "rounded-[3px]" : "rounded-full",
                  otherOn
                    ? "border-solid border-primary bg-primary text-primary-foreground"
                    : "border-dashed border-border text-muted-foreground"
                )}
              >
                {otherOn ? <CheckGlyph /> : "+"}
              </span>
              <input
                type="text"
                value={other}
                onChange={(e) => {
                  setOther(e.target.value);
                }}
                disabled={readOnly}
                placeholder={readOnly ? "" : "Other…"}
                aria-label={
                  number > 0
                    ? `Other answer to question ${number}`
                    : "Other answer"
                }
                className="annotation-exclude text-foreground placeholder:text-muted-foreground/70 focus:border-ring min-w-0 flex-1 border-0 border-b border-transparent bg-transparent py-[3px] text-[13.5px] outline-none"
              />
            </div>
          )}
        </div>
      </>
    );
  const renderDecisionSummary = () =>
    (Boolean(question.decision) || (decisionCapable && recordingOn)) && (
      <div
        className="annotation-exclude bg-primary/8 text-foreground [&>svg]:text-primary mt-2 mb-0.5 flex items-center gap-2 rounded-lg px-[9px] py-1.5 text-[12.5px] leading-[18px]"
        data-pinpoint-ignore=""
        data-question-decision-row=""
      >
        <DiamondGlyph />
        {question.decision ? (
          <span className="min-w-0">
            <span className="text-muted-foreground select-none">
              Decision:{" "}
            </span>
            <a
              href={question.decision.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:text-primary/80 underline underline-offset-2"
            >
              {/* Plain text: inline markdown here could nest an autolink in the link. */}
              {question.decision.statement}
            </a>
          </span>
        ) : (
          <span className="select-none">Answering this records a decision</span>
        )}
      </div>
    );
  const renderQuestionHeader = () => (
    <div
      className="annotation-exclude mb-1.5 flex items-center gap-2 select-none"
      data-pinpoint-ignore=""
    >
      <span className="text-muted-foreground text-[10.5px] font-semibold tracking-[0.08em] uppercase">
        {eyebrow}
      </span>
      <span className="ml-auto inline-flex items-center gap-1">
        {question.decision && (
          <>
            <Tag tone="rec">
              <DiamondGlyph />
              Decision
            </Tag>{" "}
          </>
        )}
        {decisionCapable && renderDecisionControls()}
        {statusTag !== "none" && hostStatus && (
          <Tag tone={hostStatus.tone ?? "open"}>{hostStatus.label}</Tag>
        )}
        {statusTag !== "none" && !hostStatus && (
          <>
            {status === "answered" && (
              <Tag tone="ok">
                <CheckGlyph />
                Answered
              </Tag>
            )}
            {status === "settled" && (
              <Tag tone="ok">
                <CheckGlyph />
                Settled
              </Tag>
            )}
            {status === "skipped" && <Tag tone="skip">Skipped</Tag>}
            {status === "open" && <Tag tone="open">Open</Tag>}
          </>
        )}
      </span>
    </div>
  );
  return (
    <fieldset
      className={cx(
        "question-block my-5 min-w-0 rounded-[10px] border px-3.5 pb-2.5 pt-3",
        // Native radios/checkboxes follow the theme's mode. ThemeProvider marks
        // light mode with `.light` on the root; a host without theme classes
        // keeps the page's own color-scheme.
        "[:root[class*=theme-]:not(.light)_&]:[color-scheme:dark]",
        "bg-[color-mix(in_oklab,var(--background)_35%,var(--card))]",
        answered ? "border-primary/45" : "border-border/85"
      )}
      data-block-id={blockId}
      data-block-type="directive"
      data-directive-kind={question.directiveKind}
      data-question-key={question.key}
      data-question-status={status}
      aria-labelledby={promptId}
      aria-describedby={describedBy}
      aria-disabled={readOnly || undefined}
      data-question-decision={getDecisionState()}
      data-question-decision-recording={recordingAttr}
    >
      {renderQuestionHeader()}

      <p
        id={promptId}
        className="text-foreground m-0 text-[15px] leading-[1.45] font-semibold"
        data-question-part="prompt"
      >
        {inline(question.prompt)}
      </p>
      {renderBelowPrompt?.(indexed)}
      {renderDecisionSummary()}
      {question.context && (
        <QuestionContext
          id={contextId}
          markdown={question.context}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          onNavigateAnchor={onNavigateAnchor}
          githubRepo={githubRepo}
          repoHost={repoHost}
        />
      )}

      {renderAnswerField()}

      {renderNoteField()}

      {(!readOnly || hasHostFooter) && (
        <div
          className="annotation-exclude border-border/55 mt-2 flex items-center gap-1 border-t pt-1.5 select-none"
          data-pinpoint-ignore=""
        >
          {renderNoteToggle()}
          {/* Skip is a live-mode draft state; an explicit save never writes it. */}
          {renderClearAction()}
          {/* Plannotator's own footer (no host actions, no save bar) keeps the
              Accept button as the one right-aligned item. */}
          {renderQuestionFooter()}
        </div>
      )}
    </fieldset>
  );
};
export interface QuestionContextProps {
  repoHost?: string | undefined;
  id: string;
  markdown: string;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
  githubRepo?: string | undefined;
}
