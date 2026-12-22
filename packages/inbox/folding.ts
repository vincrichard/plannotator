/**
 * Folding a thread (design record, not in this repo; variant "Land"): which
 * messages open and which fold to one line when a thread opens, which read
 * messages hide in the middle of a long run, what a folded line says, and
 * which messages are new since the person's last look. Pure: the thread pane
 * (components/thread.tsx) draws what these decide.
 */

import {
  INBOX_STILL_OPEN_LINE,
  sliceText,
} from "@plannotator/core/inbox-questions";
import { isInboxNote } from "@plannotator/core/inbox-types";
import type {
  InboxMessageWire,
  InboxQuestion,
  InboxThread,
} from "@plannotator/core/inbox-types";
import { QUESTION_ANSWERS_HEADING } from "@plannotator/core/question-block";
import type { QuestionAnswer } from "@plannotator/core/question-block";

import { hasText } from "./values";

/**
 * Where "new since you looked" starts: the seq of the person's last look at
 * the thread, or of their own last reply (a reply is a look at everything
 * before it), whichever is later. The Inbox's own notes (Mark read's
 * set-aside note, a late Undo's reopened note) are not a reply and not a
 * look. Read from the thread as it was BEFORE the window records the next
 * look, and kept until the person leaves the thread. Null when the payload
 * carries no seqs (an older Inbox): nothing is new then.
 */
export const lookBoundary = (thread: InboxThread): number | null => {
  const [first] = thread.messages;
  if (!first || thread.messages.some((m) => typeof m.seq !== "number")) {
    return null;
  }
  let seen = first.person_seen_seq ?? 0;
  for (const message of thread.messages) {
    if (isPersonReply(message) && typeof message.seq === "number") {
      seen = Math.max(seen, message.seq);
    }
  }
  return seen;
};

/** A thread's last message with the Inbox's own notes read past (the one a reply's line sits on). */
export const lastNonNote = (
  messages: readonly InboxMessageWire[]
): InboxMessageWire | undefined => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message && !isInboxNote(message)) {
      return message;
    }
  }
  return undefined;
};

/** The person's own message (a reply or a New message), never one of the Inbox's notes. */
export const isPersonReply = (message: InboxMessageWire): boolean =>
  message.author.kind === "person" && !isInboxNote(message);

/** The agent messages after the boundary: new since the person's last look. */
export const newSinceLook = (
  messages: readonly InboxMessageWire[],
  boundary: number | null
): Set<string> => {
  const out = new Set<string>();
  if (boundary === null) {
    return out;
  }
  for (const message of messages) {
    if (
      message.author.kind === "agent" &&
      typeof message.seq === "number" &&
      message.seq > boundary
    ) {
      out.add(message.id);
    }
  }
  return out;
};

/** A question that still asks something: not replaced, not orphaned. */
const live = (q: InboxQuestion) => q.state !== "superseded" && !q.orphaned;

/** The message holds a pick the person has not sent. */
export const holdsUnsentPick = (message: InboxMessageWire): boolean =>
  (message.questions ?? []).some((q) => q.state === "picked");

export interface FoldPlan {
  /** The messages that open folded to one line. */
  folded: Set<string>;
  /**
   * The middle of each long run of read, folded messages, hidden behind
   * "N earlier messages": a run of 4 or more keeps its first and its last
   * two. Decided once when the thread opens.
   */
  hidden: string[][];
}

/**
 * How a thread opens: a message is shown in full when it is new since the
 * last look, holds a pick not yet sent, or is the last message; every other
 * message folds. A one-message thread folds nothing (it looks as it always
 * did), and so does a thread whose seqs are unknown (an older Inbox: the
 * window cannot tell what was read).
 */
export const planFolds = (
  messages: readonly InboxMessageWire[],
  fresh: ReadonlySet<string>,
  boundary: number | null
): FoldPlan => {
  const folded = new Set<string>();
  const hidden: string[][] = [];
  if (messages.length < 2 || boundary === null) {
    return { folded, hidden };
  }
  const last = messages.at(-1);
  // The last real message stays open too when the Inbox's notes trail it: it
  // carries the reply's "Saved for / Delivered to" line.
  const lastReal = lastNonNote(messages);
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 4) {
      hidden.push(run.slice(1, -2));
    }
    run = [];
  };
  for (const message of messages) {
    const open =
      fresh.has(message.id) ||
      holdsUnsentPick(message) ||
      message === last ||
      message === lastReal;
    if (open) {
      flush();
      continue;
    }
    folded.add(message.id);
    run.push(message.id);
  }
  flush();
  return { folded, hidden };
};

/** The words an answer reads as: "Pagefind", "Guides, API reference", "skipped". */
export const answerWords = (answer: QuestionAnswer): string => {
  if (answer.skipped === true) {
    return "skipped";
  }
  const parts = [...answer.selected];
  if (hasText(answer.other)) {
    parts.push(answer.other);
  }
  if (hasText(answer.text)) {
    parts.push(answer.text);
  }
  return parts.join(", ");
};

/** One answered question on a folded line: its prompt, then the answer. */
export interface AnsweredPart {
  /** The question, `<message id>/<key>`. */
  id: string;
  /** The prompt as the line shows it: plain, cut at a word near 40 characters. */
  prompt: string;
  /** The whole prompt, plain: the line's title and its screen-reader label. */
  full: string;
  answer: string;
}

/**
 * A folded line's snippet: the person's answers, or first words (see
 * `foldSnippet`).
 */
export type FoldSnippet =
  | { kind: "answers"; parts: AnsweredPart[] }
  | { kind: "words"; text: string };

/** How long a prompt may run on a folded line before it is cut, so the answer after it stays in view. */
export const SNIPPET_PROMPT_MAX = 40;

/** A prompt without its inline markdown and its closing punctuation. */
const plainPrompt = (prompt: string): string =>
  cleanInline(prompt)
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(/[?.!:]+$/u, "");

/** Cut at a word boundary near `max` characters, with "…". */
export const cutAtWord = (text: string, max: number): string => {
  if (text.length <= max) {
    return text;
  }
  // One character more, so a word that ends exactly at `max` is kept whole.
  const space = text.slice(0, max + 1).lastIndexOf(" ");
  return `${(space > max * 0.5 ? text.slice(0, space) : sliceText(text, max)).replace(/[\s,;:.]+$/u, "")}…`;
};

const answeredParts = (questions: readonly InboxQuestion[]): AnsweredPart[] =>
  questions.flatMap((q) => {
    if (!q.answer) {
      return [];
    }
    const full = plainPrompt(q.prompt);
    return [
      {
        id: `${q.message_id}/${q.key}`,
        prompt: cutAtWord(full, SNIPPET_PROMPT_MAX),
        full,
        answer: answerWords(q.answer),
      },
    ];
  });

const ANSWERS_HEADING_LINE = new RegExp(
  `^#{1,6}\\s+${QUESTION_ANSWERS_HEADING}\\s*$`,
  "u"
);

/**
 * A person's reply without what the store wrote around the person's words
 * (core's `composeInboxReplyBody`): the leading "Answered N questions." / "Skipped N questions." /
 * "Answered N questions, skipped M." and
 * everything from the "Answers to your questions" heading on (the answers,
 * then the annotations' feedback), or, on a reply that answered nothing,
 * from the "No questions answered yet; …" line on.
 */
export const replyWords = (body: string): string => {
  const lines = body.split(/\r?\n/u);
  const at = lines.findIndex(
    (line) =>
      ANSWERS_HEADING_LINE.test(line.trim()) ||
      INBOX_STILL_OPEN_LINE.test(line.trim())
  );
  const kept = (at === -1 ? lines : lines.slice(0, at)).join("\n");
  return kept.replace(
    /^\s*(?:Answered \d+ questions?(?:, skipped \d+)?|Skipped \d+ questions?)\.\s*/u,
    ""
  );
};

/**
 * A folded line's snippet. An agent message whose live questions were all
 * sent shows the answers: what the person decided is the reason to look
 * back. Otherwise its first words; a message that is only a question block,
 * its first live question's prompt. A person's reply shows its own words;
 * with none, the answers it sent (from `messages`, the thread); else its
 * first words.
 */
export const foldSnippet = (
  message: InboxMessageWire,
  messages: readonly InboxMessageWire[] = [message]
): FoldSnippet => {
  if (message.author.kind === "person") {
    const words = firstWords(replyWords(message.body));
    if (words) {
      return { kind: "words", text: words };
    }
    const sent = messages.flatMap((m) =>
      (m.questions ?? []).filter(
        (q) => q.sent_reply_id === message.id && q.answer !== null
      )
    );
    if (sent.length > 0) {
      return { kind: "answers", parts: answeredParts(sent) };
    }
    return { kind: "words", text: firstWords(message.body) };
  }
  const questions = (message.questions ?? []).filter(live);
  if (
    questions.length > 0 &&
    questions.every((q) => q.state === "sent" && q.answer !== null)
  ) {
    return { kind: "answers", parts: answeredParts(questions) };
  }
  const words = firstWords(message.body);
  const [firstQuestion] = questions;
  if (!words && firstQuestion) {
    return { kind: "words", text: plainPrompt(firstQuestion.prompt) };
  }
  return { kind: "words", text: words };
};

/** The snippet as one line of text, whole: a line's title and its screen-reader label. */
export const snippetText = (snippet: FoldSnippet): string =>
  snippet.kind === "words"
    ? snippet.text
    : snippet.parts.map((p) => `${p.full}: ${p.answer}`).join("; ");

/** Stands around an inline code's number while the other marks are cleaned. */
const CODE_MARK = "\u0000";

/**
 * Inline markdown as plain text: images out, link and wiki-link labels kept,
 * tags out, and paired emphasis marks (`**x**`, `__x__`, `~~x~~`, `*x*`,
 * `_x_`) dropped only where they open and close at word boundaries, so
 * `snake_case` and `2 * 3` keep their characters. Inline code keeps its text
 * (only the backticks go).
 */
export const cleanInline = (text: string): string => {
  const code: string[] = [];
  let out = text
    .replaceAll(CODE_MARK, "")
    .replaceAll(
      /(?<ticks>`+)(?<inner>[^`]|[^`][\s\S]*?[^`])\k<ticks>(?!`)/gu,
      (_m, _ticks: string, inner: string) => {
        code.push(inner.trim());
        return `${CODE_MARK}${code.length - 1}${CODE_MARK}`;
      }
    );
  out = out
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/gu, "")
    .replaceAll(/\[(?<label>[^\]]*)\]\([^)]*\)/gu, "$<label>")
    .replaceAll(
      /\[\[(?<target>[^\]|]*)(?:\|(?<label>[^\]]*))?\]\]/gu,
      (_m, target: string, label?: string) => label ?? target
    )
    .replaceAll(/<\/?[A-Za-z][^>]*>/gu, "");
  // A closing mark ends a word: whitespace, the end, or punctuation that does
  // not run into another word (`__init__.py` is a name, not emphasis).
  const close = `(?=$|\\s|[,;:!?)\\]"'’]|\\.(?!\\w))`;
  for (const mark of ["\\*\\*", "__", "~~", "\\*", "_"]) {
    const pair = new RegExp(
      `(?<before>^|[^\\w*~])${mark}(?=\\S)(?<words>[\\s\\S]*?\\S)${mark}${close}`,
      "gu"
    );
    out = out.replaceAll(pair, "$<before>$<words>");
  }
  return out
    .split(CODE_MARK)
    .map((part, i) => (i % 2 === 1 ? (code[Number(part)] ?? "") : part))
    .join("");
};

/**
 * The first words of a message's markdown as plain text: question blocks,
 * fences, tables, images and raw HTML dropped, link and emphasis marks
 * removed, whitespace collapsed, cut at a word near `max` characters.
 */
export const firstWords = (markdown: string, max = 240): string => {
  const lines: string[] = [];
  let fence: string | null = null;
  let directive = 0;
  for (const raw of markdown.split(/\r?\n/u)) {
    const line = raw.trim();
    if (fence !== null) {
      if (line.startsWith(fence)) {
        fence = null;
      }
      continue;
    }
    const open = /^(?:`{3,}|~{3,})/u.exec(line);
    if (open) {
      [fence] = open;
      continue;
    }
    if (/^:{3,}\s*[A-Za-z]/u.test(line)) {
      directive += 1;
      continue;
    }
    if (/^:{3,}\s*$/u.test(line)) {
      if (directive > 0) {
        directive -= 1;
      }
      continue;
    }
    if (directive > 0) {
      continue;
    }
    if (
      line.startsWith("|") ||
      /^[-*_]{3,}$/u.test(line) ||
      /^<\/?[A-Za-z][^>]*>$/u.test(line)
    ) {
      continue;
    }
    // Block marks: a heading's hashes, a list or task marker, a quote.
    lines.push(
      line
        .replace(/^#{1,6}\s+/u, "")
        .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u, "")
        .replace(/^>\s?/u, "")
    );
  }
  const text = cleanInline(lines.join(" ")).replaceAll(/\s+/gu, " ").trim();
  return cutAtWord(text, max);
};

/** One thing a message holds, for its folded line. */
export interface Holding {
  kind:
    | "picks"
    | "open"
    | "answered"
    | "files"
    | "annotations"
    | "guide"
    | "delivered";
  /** What the line shows. */
  text: string;
  /** What a screen reader hears. */
  say: string;
  count?: number;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * What a message holds: an agent message's questions (open, picked and not
 * sent, or answered), its files and guided review; a person's reply's sent
 * annotations and whether it was delivered. Open and unsent states are words,
 * never colour alone.
 */
export const holdingsOf = (
  message: InboxMessageWire,
  options: { delivered: boolean; picked?: (q: InboxQuestion) => boolean }
): Holding[] => {
  const out: Holding[] = [];
  const questions = (message.questions ?? []).filter(live);
  const isPicked =
    options.picked ?? ((q: InboxQuestion) => q.state === "picked");
  const picks = questions.filter(
    (q) => q.state !== "sent" && isPicked(q)
  ).length;
  const open = questions.filter(
    (q) => q.state !== "sent" && !isPicked(q)
  ).length;
  const sent = questions.filter((q) => q.state === "sent").length;
  if (picks > 0) {
    out.push({
      kind: "picks",
      text: `${plural(picks, "pick")}, not sent`,
      say: `${plural(picks, "pick")} not sent`,
      count: picks,
    });
  }
  if (open > 0) {
    out.push({
      kind: "open",
      text: `${open} open ${open === 1 ? "question" : "questions"}`,
      say: `${open} open ${open === 1 ? "question" : "questions"}`,
      count: open,
    });
  }
  if (sent > 0 && open === 0 && picks === 0) {
    out.push({
      kind: "answered",
      text: `${sent} answered`,
      say: `${plural(sent, "question")} answered`,
      count: sent,
    });
  }
  const files = message.attachments?.length ?? 0;
  if (files > 0) {
    out.push({
      kind: "files",
      text: String(files),
      say: plural(files, "attachment"),
      count: files,
    });
  }
  const n = message.sent_annotations ?? 0;
  if (message.author.kind === "person" && n > 0) {
    out.push({
      kind: "annotations",
      text: String(n),
      say: `${plural(n, "annotation")} sent`,
      count: n,
    });
  }
  if (message.guide) {
    out.push({ kind: "guide", text: "Guided review", say: "a guided review" });
  }
  if (options.delivered) {
    out.push({ kind: "delivered", text: "Delivered", say: "delivered" });
  }
  return out;
};

/**
 * A person's message reached the agent: a connection delivered it as a turn,
 * or (a reply, not a New message) the asking agent read it.
 */
export const isDelivered = (
  message: InboxMessageWire,
  root: InboxMessageWire
): boolean => {
  if (message.author.kind !== "person") {
    return false;
  }
  if (message.delivery) {
    return true;
  }
  if (message.to) {
    return false;
  }
  return (
    typeof message.seq === "number" &&
    (root.agent_checked_seq ?? 0) >= message.seq
  );
};
