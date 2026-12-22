/** What a thread says about itself, and what a Send from it carries. Pure: no window, no React. */

import type {
  InboxDecision,
  InboxMessageWire,
  InboxQuestion,
  InboxThread,
} from "@plannotator/core/inbox-types";
import type { QuestionAnswer } from "@plannotator/core/question-block";

import { InboxApiError } from "../api";
import { answerWords, isPersonReply, lastNonNote } from "../folding";
import { agentName, clockTime, dayWords, whenTime } from "../format";
import { hasText, reversed } from "../values";
import { hostName } from "./new-message";
import { isRedirected, redirectedName } from "./reply-route";
import type { AskingSession } from "./reply-route";

/** The agent superseded the question this call named (`422 question_superseded`). */
export const isSuperseded = (cause: unknown): boolean =>
  cause instanceof InboxApiError && cause.code === "question_superseded";

/** What to tell the person about a request that failed: the server's reason, else ours. */
export const apiWords = (cause: unknown, otherwise: string): string =>
  cause instanceof InboxApiError ? cause.message : otherwise;

/** A question's name across the thread's messages. */
export const questionId = (question: InboxQuestion): string =>
  `${question.message_id}/${question.key}`;

export const questionsIn = (thread: InboxThread): InboxQuestion[] =>
  thread.messages.flatMap((m) => m.questions ?? []);

/** Picks (or switches) shown before the server answers, by `<message id>/<key>`. */
export type Pending = ReadonlyMap<string, QuestionAnswer | null>;

/** A question's answer as the person sees it: the pick being saved, else the stored one. */
export const shownAnswer = (
  pending: Pending,
  question: InboxQuestion
): QuestionAnswer | null => {
  const saving = pending.get(questionId(question));
  return saving === undefined ? question.answer : saving;
};

export const answersOf = (
  message: InboxMessageWire,
  pending: Pending
): Map<string, QuestionAnswer> => {
  const out = new Map<string, QuestionAnswer>();
  for (const q of message.questions ?? []) {
    const answer = shownAnswer(pending, q);
    if (answer) {
      out.set(q.key, answer);
    }
  }
  return out;
};

const agentMessagesOf = (thread: InboxThread): InboxMessageWire[] =>
  thread.messages.filter((m) => m.author.kind === "agent");

/** The latest agent message, else the thread's first. */
const latestAgent = (thread: InboxThread): InboxMessageWire | undefined =>
  agentMessagesOf(thread).at(-1) ?? thread.messages.at(0);

/**
 * Archived (resolved). What an agent wrote after the archive line behaves as
 * an open thread's: its questions are live, Reply goes to it, its files take
 * comments; the thread stays archived. `resolved` is the thread with nothing
 * after the archive: read only.
 */
export const threadFacts = (thread: InboxThread) => {
  const root = thread.messages.at(0);
  const archived = thread.resolved_at !== null;
  const archiveSeq = thread.archive_seq ?? null;
  const isLive = (message: InboxMessageWire): boolean =>
    !archived || (archiveSeq !== null && (message.seq ?? 0) > archiveSeq);
  const cameBack = archived && agentMessagesOf(thread).some(isLive);
  return {
    root,
    asker: root ? agentName(root.author) : "Agent",
    archived,
    isLive,
    cameBack,
    resolved: archived && !cameBack,
    lastAgent: latestAgent(thread),
  };
};

export type ThreadFacts = ReturnType<typeof threadFacts>;

/**
 * The agent messages a Send answers, in thread order: each one with picks
 * waiting, and (`skip`, unless Keep open) each with questions left open,
 * which the Send skips on the reply to that message. The person's words
 * (which ride the last reply) go to the agent that wrote most recently,
 * never to an older asker: when the latest agent message comes from another
 * session than the last pick or skip answers, it comes last, with no picks
 * of its own; when the same session wrote both, the words ride the last
 * pick or skip, so one Send is one reply to that session.
 */
export const sendTargetsOf = (
  thread: InboxThread,
  skip = true
): {
  message: InboxMessageWire;
  questions: { key: string; revision: number }[];
  skips: boolean;
}[] => {
  const targets = thread.messages
    .filter(
      (m) =>
        m.author.kind === "agent" &&
        (m.questions ?? []).some(
          (q) => q.state === "picked" || (skip && q.state === "open")
        )
    )
    .map((m) => ({
      message: m,
      questions: (m.questions ?? [])
        .filter((q) => q.state === "picked")
        .map((q) => ({ key: q.key, revision: q.revision })),
      skips: skip && (m.questions ?? []).some((q) => q.state === "open"),
    }));
  const latest = latestAgent(thread);
  const last = targets.at(-1)?.message;
  if (
    latest &&
    (!last || (last.id !== latest.id && !sameSession(last, latest)))
  ) {
    targets.push({ message: latest, questions: [], skips: false });
  }
  return targets;
};

/** The skip chip's state: the default, or the person's choice for this Send. */
export type SkipChoice = "auto" | "skip" | "keep";

/**
 * Whether a Send skips the questions it leaves unanswered. By default only
 * when it answers at least one question: a reply of words (or annotations)
 * alone leaves them all open. The chip's choice wins either way.
 */
export const skipsUnanswered = (
  choice: SkipChoice,
  answersAny: boolean
): boolean => choice === "skip" || (choice === "auto" && answersAny);

/**
 * Whether a Send now would carry at least one answer: a saved pick not yet
 * sent, or one being saved (`pending`, keyed `<message id>/<key>`; null is a
 * pick being cleared).
 */
export const sendAnswersAny = (
  thread: InboxThread,
  pending: ReadonlyMap<string, QuestionAnswer | null> = new Map()
): boolean => {
  for (const m of thread.messages) {
    if (m.author.kind !== "agent") {
      continue;
    }
    for (const q of m.questions ?? []) {
      const id = `${m.id}/${q.key}`;
      if (pending.has(id)) {
        if (
          pending.get(id) !== null &&
          (q.state === "open" || q.state === "picked")
        ) {
          return true;
        }
      } else if (q.state === "picked") {
        return true;
      }
    }
  }
  return false;
};

/** Two agent messages one session wrote (a message with no session matches none). */
const sameSession = (a: InboxMessageWire, b: InboxMessageWire): boolean => {
  if (a.author.kind !== "agent" || b.author.kind !== "agent") {
    return false;
  }
  return (
    hasText(a.author.session) &&
    a.author.session === b.author.session &&
    (a.author.host ?? "") === (b.author.host ?? "")
  );
};

/**
 * The session a Send reaches, when its message names one: the last target's
 * when words or annotations ride on it (`carries`; the latest agent message,
 * or the last pick or skip when the same session wrote both), otherwise the
 * last message a pick or a skip answers (a message that only would have
 * carried words receives nothing, so its session is not asked about). With
 * nothing to send, the latest agent message's.
 */
export const askingSessionOf = (
  thread: InboxThread,
  options: { skip: boolean; carries: boolean }
): AskingSession | null => {
  const targets = sendTargetsOf(thread, options.skip);
  const lastSent = reversed(targets).find(
    (t) => t.questions.length > 0 || t.skips
  );
  const message = (
    options.carries ? targets.at(-1) : (lastSent ?? targets.at(-1))
  )?.message;
  if (message?.author.kind !== "agent" || !hasText(message.author.session)) {
    return null;
  }
  return {
    message,
    session: message.author.session,
    host: message.author.host ?? "",
    name: agentName(message.author),
  };
};

/** "Today, 9:12 AM": a moment in the thread's meta line. */
const momentWords = (iso: string): string => {
  const day = dayWords(iso);
  return day
    ? `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${clockTime(iso)}`
    : "";
};

/** "Today, 9:12 AM to 5:48 PM", both days when they differ, one moment when the times are the same. */
export const spanWords = (from: string, to: string): string => {
  if (dayWords(from) === dayWords(to)) {
    return clockTime(from) === clockTime(to)
      ? momentWords(from)
      : `${momentWords(from)} to ${clockTime(to)}`;
  }
  return `${momentWords(from)} to ${momentWords(to)}`;
};

/** When the reply that sent an answer went. */
const sentAt = (thread: InboxThread, replyId: string | null): string | null =>
  thread.messages.find((m) => m.id === replyId)?.created_at ?? null;

/** What a question card's foot says about its answer; null for nothing. */
export const questionFootWords = (
  thread: InboxThread,
  question: InboxQuestion | undefined
): string | null => {
  if (!question) {
    return null;
  }
  const { state, answer } = question;
  if (state === "sent") {
    const at = sentAt(thread, question.sent_reply_id);
    // A Send skipped it because the person left it unanswered.
    if (answer?.skipped === true && answer.by_reply === true) {
      return hasText(at)
        ? `Skipped with your reply · ${whenTime(at)}`
        : "Skipped with your reply";
    }
    return hasText(at) ? `Sent ${whenTime(at)}` : "Sent";
  }
  if (state === "closed" && hasText(question.set_aside_at)) {
    return `Closed unanswered when you marked it read · ${whenTime(question.set_aside_at)}`;
  }
  return state === "picked" && hasText(question.picked_at)
    ? `Picked ${whenTime(question.picked_at)}, not sent`
    : null;
};

/** Every picked, unsent answer. A pick on a superseded question is never one of them (its state is "superseded"). */
export const pickedIn = (thread: InboxThread): InboxQuestion[] =>
  questionsIn(thread).filter((q) => q.state === "picked");

/** Picks the agent's replacement dropped since the person's last reply: the reply box shows them struck, never in "N picks". */
export const droppedIn = (thread: InboxThread): InboxQuestion[] => {
  const lastReplyAt =
    reversed(thread.messages).find(isPersonReply)?.created_at ?? "";
  return questionsIn(thread).filter((q) => {
    if (q.state !== "superseded" || q.answer === null) {
      return false;
    }
    const by = thread.messages.find(
      (x) => x.id === q.superseded_by?.message_id
    );
    return !by || by.created_at > lastReplyAt;
  });
};

/** Every question still open with no pick (one being saved counts as picked). */
export const unansweredIn = (
  thread: InboxThread,
  pending: Pending
): InboxQuestion[] =>
  agentMessagesOf(thread)
    .flatMap((m) => m.questions ?? [])
    .filter(
      (q) => q.state === "open" && (pending.get(questionId(q)) ?? null) === null
    );

/** The picks as a sentence each, to start a reply from. */
export const draftFrom = (picked: readonly InboxQuestion[]): string =>
  picked
    .map((q) =>
      q.answer
        ? `${q.prompt.replace(/[?.!]\s*$/u, "")}: ${answerWords(q.answer)}.`
        : ""
    )
    .filter(Boolean)
    .join(" ");

/** What the agent's latest message holds up while its questions wait. */
export const heldUpBy = (message: InboxMessageWire | undefined): string[] => [
  ...new Set(
    (message?.questions ?? [])
      .filter((q) => q.state === "open")
      .flatMap((q) => q.holds_up)
  ),
];

/** The decisions a message's questions recorded, by question. */
export const settledIn = (
  message: InboxMessageWire,
  decisions: readonly InboxDecision[]
): { key: string; decision: InboxDecision }[] =>
  (message.questions ?? []).flatMap(({ key, decision_id: id }) => {
    const decision = hasText(id) ? decisions.find((d) => d.id === id) : null;
    return decision ? [{ key, decision }] : [];
  });

/** A reply the person sent to another session names the session that took it ("Claude Code (another session)" when it is the asker's own host). */
export const takerName = (
  thread: InboxThread,
  message: InboxMessageWire,
  to: { host: string; session: string }
): string =>
  isRedirected(message)
    ? redirectedName(
        to,
        hasText(message.reply_to)
          ? thread.messages.find((m) => m.id === message.reply_to)
          : undefined
      )
    : hostName(to.host);

export interface DeliveryLine {
  state: "delivered" | "queued" | "saved";
  /** The session that asked is gone, so the reply waits. */
  ended: boolean;
  text: string;
}

/**
 * The last message is the person's: say where it is. A New message names the
 * session's host it went to, and is delivered as a turn. The Inbox's own
 * notes (Mark read's set-aside note, a late Undo's reopened note) are read
 * past: they are not the person's reply, and the line stays on the reply
 * before them.
 */
export const deliveryLine = (
  thread: InboxThread,
  {
    asker,
    checkedAt,
    endedAsker,
  }: {
    asker: string;
    /** When an agent read it; null while none did. */
    checkedAt: string | null;
    /** The agent that asked, when its session has ended. */
    endedAsker: string | null;
  }
): DeliveryLine | null => {
  const last = lastMessageOf(thread);
  if (last?.author.kind !== "person") {
    return null;
  }
  if (last.to) {
    return last.delivery
      ? {
          state: "delivered",
          ended: false,
          text: `Delivered to ${takerName(thread, last, last.delivery)}, ${whenTime(last.delivery.at)}`,
        }
      : {
          state: "queued",
          ended: false,
          text: `${takerName(thread, last, last.to)} takes it as its next turn.`,
        };
  }
  if (hasText(checkedAt)) {
    return {
      state: "delivered",
      ended: false,
      text: `Delivered to ${asker}, ${whenTime(checkedAt)}`,
    };
  }
  return endedAsker === null
    ? {
        state: "saved",
        ended: false,
        text: `Saved for ${asker}. It sees it when it checks.`,
      }
    : {
        state: "saved",
        ended: true,
        text: `Saved for ${endedAsker}. The session that asked has ended, so it waits here until an agent reads this thread.`,
      };
};

/** The last message, the Inbox's own notes read past. */
export const lastMessageOf = (
  thread: InboxThread
): InboxMessageWire | undefined =>
  lastNonNote(thread.messages) ?? thread.messages.at(0);
