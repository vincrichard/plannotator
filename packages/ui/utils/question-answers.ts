/**
 * Glue between `:::question` answers (`@plannotator/core/question-block`)
 * and the UI's `Annotation` list. An answer is ONE annotation carrying
 * `questionAnswer`, id `ann-question-<key>`, so drafts, reload, the panel and
 * host persistence carry it with no second store. These helpers are pure; a
 * host (or Plannotator's editor) calls `upsertQuestionAnswerAnnotation` from
 * the Viewer's `onAnswerQuestion` and stores the returned list.
 */
import {
  buildQuestionAnswerAnnotation,
  canonicalQuestionAnswer,
  indexQuestionBlocks,
  isQuestionAnswerEmpty,
  isQuestionAnswered,
  parseQuestionAnswer,
  questionAnswerAnnotationId,
  questionStatus,
} from "@plannotator/core/question-block";
import type {
  QuestionAnswer,
  QuestionSourceBlock,
  QuestionStatus,
} from "@plannotator/core/question-block";

import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import { hasText } from "./values";

/** The answer annotation for a question block, typed for the UI. */
export const questionAnswerToAnnotation = (
  blockId: string,
  answer: QuestionAnswer,
  createdA?: number
): Annotation => {
  const record = buildQuestionAnswerAnnotation(blockId, answer, createdA);
  const {
    id,
    startOffset,
    endOffset,
    text,
    originalText,
    createdA: time,
    questionAnswer,
  } = record;
  return {
    id,
    blockId,
    startOffset,
    endOffset,
    text,
    originalText,
    createdA: time,
    questionAnswer,
    type: AnnotationType.COMMENT,
  };
};

/** Valid answers in an annotation list, keyed by question key (first wins).
 *  Malformed `questionAnswer` values are skipped, never thrown on. */
export const collectQuestionAnswers = (
  annotations: readonly { questionAnswer?: unknown }[]
): Map<string, QuestionAnswer> => {
  const out = new Map<string, QuestionAnswer>();
  for (const ann of annotations) {
    if (ann.questionAnswer === null || ann.questionAnswer === undefined) {
      continue;
    }
    const answer = parseQuestionAnswer(ann.questionAnswer);
    if (answer && !out.has(answer.key)) {
      out.set(answer.key, answer);
    }
  }
  return out;
};

/** The answers the cards draw, keyed by question key. A host that keeps its
 *  answers itself passes them (a Map or a plain object keyed by the
 *  de-duplicated question key) and they replace the annotation-derived ones
 *  outright; each entry is validated like any other reader, so a malformed
 *  one is dropped. Without host answers this is `collectQuestionAnswers`. */
const isAnswerMap = (
  answers: unknown
): answers is ReadonlyMap<string, unknown> => answers instanceof Map;
export const resolveQuestionAnswers = (
  annotations: readonly Annotation[],
  hostAnswers?:
    | ReadonlyMap<string, unknown>
    | Readonly<Record<string, unknown>>
    | null
): Map<string, QuestionAnswer> => {
  if (!hostAnswers) {
    return collectQuestionAnswers(annotations);
  }
  const entries: [string, unknown][] = isAnswerMap(hostAnswers)
    ? [...hostAnswers.entries()]
    : Object.entries(hostAnswers);
  const out = new Map<string, QuestionAnswer>();
  for (const [key, value] of entries) {
    const answer = parseQuestionAnswer(value);
    if (answer) {
      out.set(key, answer);
    }
  }
  return out;
};

/** Whether an annotation is a question answer (validated). */
export const isQuestionAnswerAnnotation = (
  ann: Pick<Annotation, "questionAnswer">
): boolean =>
  ann.questionAnswer !== null &&
  ann.questionAnswer !== undefined &&
  parseQuestionAnswer(ann.questionAnswer) !== null;

/**
 * Apply one `onAnswerQuestion(blockId, answer, key)` call to an annotation
 * list: replace the question's answer annotation in place (keeping its
 * `createdA` and position), append it when new, or remove it when `answer`
 * is null or empty. Returns the same array when nothing changed.
 */
export function upsertQuestionAnswerAnnotation(
  annotations: readonly Annotation[],
  blockId: string,
  answer: QuestionAnswer | null,
  key: string
): Annotation[];
export function upsertQuestionAnswerAnnotation(
  annotations: readonly Annotation[],
  blockId: string,
  answer: QuestionAnswer | null,
  key: string
): readonly Annotation[] {
  const id = questionAnswerAnnotationId(key);
  const index = annotations.findIndex((a) => a.id === id);
  const valid = answer ? parseQuestionAnswer(answer) : null;
  if (!valid || isQuestionAnswerEmpty(valid)) {
    if (index === -1) {
      return annotations;
    }
    return annotations.filter((_, i) => i !== index);
  }
  const existing = index === -1 ? undefined : annotations[index];
  const next = questionAnswerToAnnotation(blockId, valid, existing?.createdA);
  if (hasText(existing?.author)) {
    next.author = existing.author;
  }
  if (index === -1) {
    return [...annotations, next];
  }
  const copy = [...annotations];
  copy[index] = next;
  return copy;
}

// ─────────────────────────── Panel + progress ───────────────────────────

/** One row of the annotations panel's Questions section. */
export interface QuestionPanelRow {
  key: string;
  /** "Question N of M" number; absent for an answer whose question is gone. */
  number?: number;
  prompt: string;
  /** Document line of the prompt, when the question is in the document. */
  line?: number;
  /** The question block, when the question is in the document. */
  blockId?: string;
  status: QuestionStatus;
  /** One line describing the answer: the picks, Other or free text; the
   *  settled choice; `Skipped`. Absent while the question is open. */
  answerText?: string;
  hasNote: boolean;
  /** The answer's annotation, when there is one. */
  annotationId?: string;
  /** The answer's question is no longer in the document (the prompt was
   *  edited or the block removed). The answer still exports. */
  orphaned: boolean;
}

const oneLine = (value: string): string =>
  value.replaceAll(/\s+/gu, " ").trim();

const answerSummary = (answer: QuestionAnswer): string => {
  const parts = answer.selected.map(oneLine);
  if (hasText(answer.other?.trim())) {
    parts.push(`Other: ${oneLine(answer.other)}`);
  }
  if (hasText(answer.text?.trim())) {
    parts.push(oneLine(answer.text));
  }
  return parts.join("; ");
};

/**
 * The Questions section rows for a document: every question block in
 * document order, then one row per answer whose question is no longer in the
 * document (`orphaned`). Pure; the status rule is core's `questionStatus`, the
 * same one the card draws.
 */
export const buildQuestionPanelRows = (
  blocks: readonly QuestionSourceBlock[],
  annotations: readonly Annotation[]
): QuestionPanelRow[] => {
  const index = indexQuestionBlocks(blocks);
  const answers = collectQuestionAnswers(annotations);
  const rows: QuestionPanelRow[] = [];
  const seen = new Set<string>();
  for (const { blockId, number, line, question } of index) {
    seen.add(question.key);
    const stored = answers.get(question.key);
    const answer = stored && canonicalQuestionAnswer(question, stored);
    const status = questionStatus(question, answer);
    const settledLabels = question.choices
      .filter((c) => c.settled)
      .map((c) => oneLine(c.label));
    const getAnswerText = (): string | undefined => {
      if (status === "answered" && answer) {
        return answerSummary(answer);
      }
      if (status === "skipped") {
        return "Skipped";
      }
      if (status === "settled") {
        return `${settledLabels.join("; ")} (settled)`;
      }
      return undefined;
    };
    const answerText = getAnswerText();
    rows.push({
      key: question.key,
      number,
      prompt: question.prompt,
      line,
      blockId,
      status,
      ...(hasText(answerText) ? { answerText } : {}),
      hasNote: Boolean(answer?.note?.trim()),
      ...(answer
        ? { annotationId: questionAnswerAnnotationId(question.key) }
        : {}),
      orphaned: false,
    });
  }
  for (const answer of answers.values()) {
    if (seen.has(answer.key)) {
      continue;
    }
    const getStatus = () => {
      if (isQuestionAnswered(answer)) {
        return "answered";
      }
      if (answer.skipped === true) {
        return "skipped";
      }
      return "open";
    };
    const status: QuestionStatus = getStatus();
    const getAnswerText = (): string | undefined => {
      if (status === "answered") {
        return answerSummary(answer);
      }
      if (status === "skipped") {
        return "Skipped";
      }
      return undefined;
    };
    const answerText = getAnswerText();
    rows.push({
      key: answer.key,
      prompt: answer.prompt,
      status,
      ...(hasText(answerText) ? { answerText } : {}),
      hasNote: Boolean(answer.note?.trim()),
      annotationId: questionAnswerAnnotationId(answer.key),
      orphaned: true,
    });
  }
  return rows;
};

/** Progress over the document's questions (orphaned answers excluded):
 *  `done` counts answered and settled questions, `total` every question. */
export const questionProgress = (
  rows: readonly QuestionPanelRow[]
): { done: number; total: number } => {
  const live = rows.filter((r) => !r.orphaned);
  return {
    done: live.filter((r) => r.status === "answered" || r.status === "settled")
      .length,
    total: live.length,
  };
};

/**
 * The key of the next open question after `afterKey` in document order,
 * wrapping around; the first open question when `afterKey` is absent or not
 * a question. Null when no question is open (answered, settled and skipped
 * questions are not open).
 */
export const nextOpenQuestionKey = (
  rows: readonly QuestionPanelRow[],
  afterKey?: string | null
): string | null => {
  const live = rows.filter((r) => !r.orphaned);
  const start = hasText(afterKey)
    ? live.findIndex((r) => r.key === afterKey)
    : -1;
  for (let step = 1; step <= live.length; step += 1) {
    const row = live[(start + step) % live.length];
    if (row && row.status === "open") {
      return row.key;
    }
  }
  return null;
};

/** Scroll a question card into view and focus its first control (the
 *  first choice, or the text box). Returns false when the card is not in
 *  the DOM. The focus does not scroll; the card scrolls smoothly to the
 *  centre. */
export const focusQuestionCard = (
  key: string,
  root: ParentNode = document
): boolean => {
  const card = root.querySelector<HTMLElement>(
    `fieldset[data-question-key="${key.replaceAll('"', "")}"]`
  );
  if (!card) {
    return false;
  }
  card.scrollIntoView?.({ behavior: "smooth", block: "center" });
  const control = card.querySelector<HTMLElement>(
    "input:not([disabled]), textarea:not([disabled])"
  );
  control?.focus({ preventScroll: true });
  return true;
};
