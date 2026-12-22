/** What the person does in an open thread: picks, decision switches, the reply box, and the Send. */

import type {
  InboxDecisionDraft,
  InboxMessageWire,
  InboxQuestion,
  InboxThread,
} from "@plannotator/core/inbox-types";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { InboxApiError, inboxApi } from "../api";
import {
  useLatest,
  useOnChange,
  useOnPairChange,
  useResetOn,
  withCleanup,
} from "../lifecycle";
import { reportUnsentReply } from "../unsent";
import { hasText, inOrder } from "../values";
import { useLiveSessions } from "./new-message";
import type { NewMessageMode } from "./new-message";
import {
  CLOSED_ROUTE,
  LEAVE,
  askerCanEnd,
  askerHasEnded,
  mergeRouteRows,
  othersLive,
  routeRace,
} from "./reply-route";
import type { AskingSession, RouteState } from "./reply-route";
import {
  apiWords,
  askingSessionOf,
  draftFrom,
  droppedIn,
  isSuperseded,
  pickedIn,
  questionId,
  questionsIn,
  sendAnswersAny,
  sendTargetsOf,
  skipsUnanswered,
  unansweredIn,
} from "./thread-model";
import type { Pending, SkipChoice, ThreadFacts } from "./thread-model";
import { scrollToEnd } from "./thread-scroll";
import type { ThreadFiles } from "./use-thread-files";

/** What a write needs of the window: the thread's questions changed, or read it all again. */
interface Writes {
  /** The thread's questions changed through a pick (the response's questions for that message). */
  onQuestions: (messageId: string, questions: InboxQuestion[]) => void;
  /** Something was written (a Send, resolve): read the thread and the list again. */
  onChanged: () => Promise<void>;
  onError: (message: string | null) => void;
}

const withoutKey = <V>(
  map: ReadonlyMap<string, V>,
  key: string,
  value: V
): ReadonlyMap<string, V> => {
  if (!map.has(key) || map.get(key) !== value) {
    return map;
  }
  const next = new Map(map);
  next.delete(key);
  return next;
};

/** Picks saved at once; shown before the server answers, then from the server. */
export const useThreadPicks = (
  thread: InboxThread,
  { onQuestions, onChanged, onError }: Writes
) => {
  const [pending, setPending] = useState<Pending>(new Map());
  useResetOn(thread.thread_id, () => {
    setPending(new Map());
  });
  const chain = useRef<Promise<void>>(Promise.resolve());
  const revisions = useRef(new Map<string, number>());
  useOnChange(thread.thread_id, () => {
    revisions.current.clear();
  });
  const threadRef = useLatest(thread);

  const save = async (
    before: Promise<void>,
    messageId: string,
    key: string,
    answer: QuestionAnswer | null
  ) => {
    await before;
    const id = `${messageId}/${key}`;
    const known = questionsIn(threadRef.current).find(
      (q) => questionId(q) === id
    );
    const revision = Math.max(
      revisions.current.get(id) ?? 0,
      known?.revision ?? 0
    );
    await withCleanup(
      async () => {
        try {
          const { questions } = await inboxApi.pick(
            messageId,
            key,
            revision,
            answer
          );
          for (const q of questions) {
            revisions.current.set(questionId(q), q.revision);
          }
          onQuestions(messageId, questions);
        } catch (error) {
          // The agent replaced the question meanwhile: reading the thread again redraws it as Replaced.
          if (!isSuperseded(error)) {
            onError(apiWords(error, "The pick was not saved."));
          }
          await onChanged();
        }
      },
      () => {
        setPending((current) => withoutKey(current, id, answer));
      }
    );
  };
  const pick = (
    messageId: string,
    key: string,
    answer: QuestionAnswer | null
  ) => {
    setPending((current) =>
      new Map(current).set(`${messageId}/${key}`, answer)
    );
    onError(null);
    chain.current = save(chain.current, messageId, key, answer);
  };
  return {
    pending,
    pick,
    threadRef,
    /** Every pick made so far has been saved, or refused. */
    settled: async () => {
      await chain.current;
    },
  };
};

export type ThreadPicks = ReturnType<typeof useThreadPicks>;

/** The decision tags on the question cards: their switches, and the card open under one. */
export const useThreadDecisions = (
  thread: InboxThread,
  threadRef: RefObject<InboxThread>,
  { onQuestions, onChanged, onError }: Writes
) => {
  /** Switch clicks shown before the server answers, `<message id>/<key>` to on or off. */
  const [switching, setSwitching] = useState<ReadonlyMap<string, boolean>>(
    new Map()
  );
  /** The decision card open on one question, under the tag's words. */
  const [card, setCard] = useState<{
    messageId: string;
    key: string;
    anchor: HTMLElement;
  } | null>(null);
  useResetOn(thread.thread_id, () => {
    setSwitching(new Map());
    setCard(null);
  });
  /** The question as the server last answered, with one question replaced. */
  const patchQuestion = (question: InboxQuestion) => {
    const message = threadRef.current.messages.find(
      (m) => m.id === question.message_id
    );
    if (message) {
      onQuestions(
        message.id,
        (message.questions ?? []).map((q) =>
          q.key === question.key ? question : q
        )
      );
    }
  };
  const recordingOf =
    (message: InboxMessageWire) =>
    (key: string): boolean | undefined =>
      switching.get(`${message.id}/${key}`) ??
      message.questions?.find((q) => q.key === key)?.decision_recording;

  const saveSwitch = async (messageId: string, key: string, next: boolean) => {
    await withCleanup(
      async () => {
        try {
          const { question } = await inboxApi.setDecision(messageId, key, {
            recording: next,
          });
          patchQuestion(question);
        } catch (error) {
          if (!isSuperseded(error)) {
            onError(apiWords(error, "The switch was not saved."));
          }
          await onChanged();
        }
      },
      () => {
        setSwitching((current) =>
          withoutKey(current, `${messageId}/${key}`, next)
        );
      }
    );
  };
  /** The tag's diamond: saved on the question at once, like a pick. */
  const toggleDecision =
    (messageId: string) => (key: string, next: boolean) => {
      setSwitching((current) =>
        new Map(current).set(`${messageId}/${key}`, next)
      );
      onError(null);
      void saveSwitch(messageId, key, next);
    };
  /** Done on the card: keep its words on the question and turn recording on. */
  const keepDecision = async (
    messageId: string,
    key: string,
    draft: InboxDecisionDraft | null
  ) => {
    try {
      const { question } = await inboxApi.setDecision(messageId, key, {
        recording: true,
        draft,
      });
      patchQuestion(question);
      setCard(null);
    } catch (error) {
      throw new Error(apiWords(error, "The decision was not kept."), {
        cause: error,
      });
    }
  };
  return { card, setCard, recordingOf, toggleDecision, keepDecision };
};

export type ThreadDecisions = ReturnType<typeof useThreadDecisions>;

const supersededIn = (thread: InboxThread): InboxQuestion[] =>
  questionsIn(thread).filter((q) => q.state === "superseded");

/**
 * Replaced questions. A pick the person saved can be superseded while this
 * thread is open; the stale guard then says so before Send, once per
 * replacement. A replacement already on screen when the thread opened is read
 * on its card, so it never raises the guard; `stale` holds the ones that
 * dropped a pick since, until the person acts on the panel.
 */
const useStalePicks = (thread: InboxThread) => {
  /** Every superseded question this pane has shown. */
  const [seen, setSeen] = useState(() => ({
    thread,
    ids: new Set(supersededIn(thread).map(questionId)),
  }));
  const [stale, setStale] = useState<readonly string[]>([]);
  /** The panel is up in place of the reply's actions. */
  const [guard, setGuard] = useState(false);
  if (seen.thread !== thread) {
    const superseded = supersededIn(thread);
    const ids = new Set(superseded.map(questionId));
    if (seen.thread.thread_id === thread.thread_id) {
      const dropped = superseded
        .filter((q) => q.answer !== null)
        .map(questionId)
        .filter((id) => !seen.ids.has(id) && !stale.includes(id));
      setSeen({ thread, ids: new Set([...seen.ids, ...ids]) });
      if (dropped.length > 0) {
        setStale([...stale, ...dropped]);
      }
    } else {
      setSeen({ thread, ids });
      setStale([]);
      setGuard(false);
    }
  }
  const superseded = supersededIn(thread);
  return {
    staleQuestions: stale.flatMap(
      (id) => superseded.find((q) => questionId(q) === id) ?? []
    ),
    guard,
    raiseGuard: () => {
      setGuard(true);
    },
    /** Acting on the panel: these replacements were seen, so Send goes as asked from now on. */
    acknowledgeStale: () => {
      setStale([]);
      setGuard(false);
    },
  };
};

/** The session the person chose for this reply, when it is not the one that asked (which a plain reply already reaches). */
const chosenSession = (
  route: RouteState,
  asking: AskingSession | null
): { host: string; session: string } | undefined => {
  const { selected, rows } = route;
  if (selected === LEAVE || selected === asking?.session) {
    return undefined;
  }
  const row = rows.find((r) => r.live.session === selected && !r.ended);
  return row && { host: row.live.host, session: row.live.session };
};

const WRITE_FIRST = "Write a reply or pick an answer first.";
const CLOSED_BOX = { open: false, text: "" };

/** The sessions of the thread's project, and what New message opened (record 5.x). */
const useNewMessage = (
  thread: InboxThread,
  askerToWatch: string | null,
  onOpen: () => void
) => {
  const { model: live, load } = useLiveSessions(thread.thread_id, askerToWatch);
  const [newMessage, setNewMessage] = useState<NewMessageMode>(null);
  useResetOn(thread.thread_id, () => {
    setNewMessage(null);
  });
  const press = async () => {
    if (newMessage?.kind === "pick" || newMessage?.kind === "none") {
      setNewMessage(null);
      return;
    }
    const now = await load();
    onOpen();
    const [first, ...others] = now?.sessions ?? [];
    if (!first) {
      setNewMessage({ kind: "none" });
    } else if (others.length === 0) {
      setNewMessage({ kind: "compose", target: first });
    } else {
      setNewMessage({ kind: "pick" });
    }
  };
  return {
    live,
    loadLive: load,
    newMessage,
    setNewMessage,
    pressNewMessage: () => {
      void press();
    },
  };
};

/** The update control's restart guard: an unsent reply is the one thing a restart (a page reload) would lose. */
const useUnsentReport = (subject: string | null) => {
  useEffect(() => {
    reportUnsentReply(hasText(subject) ? { subject } : null);
    return () => {
      reportUnsentReply(null);
    };
  }, [subject]);
};

/** How far a Send of several replies got: some may have gone before one was refused. */
interface Progress {
  went: number;
  total: number;
}

export const useThreadReply = (
  thread: InboxThread,
  {
    facts,
    picks,
    files,
    bodyRef,
    onChanged,
    onError,
    replyRequest,
    onReplyOpened,
  }: {
    facts: ThreadFacts;
    picks: ThreadPicks;
    files: ThreadFiles;
    bodyRef: RefObject<HTMLElement | null>;
    replyRequest: string | null | undefined;
    onReplyOpened: (() => void) | undefined;
  } & Pick<Writes, "onChanged" | "onError">
) => {
  const { pending } = picks;
  const { records } = files;
  const [box, setBox] = useState<{ open: boolean; text: string }>(CLOSED_BOX);
  /**
   * What this Send does with the questions it leaves unanswered: `auto` skips
   * them once the Send answers at least one question and keeps them open
   * otherwise (a reply of words alone leaves every question open, approval
   * "inbox-words-only-reply"); the chip's button picks `skip` or `keep`.
   */
  const [skipChoice, setSkipChoice] = useState<SkipChoice>("auto");
  const [sending, setSending] = useState(false);
  /** Decisions a Send could not record (the answers stay sent). */
  const [refused, setRefused] = useState<{ key: string; message: string }[]>(
    []
  );
  // The choice at Send, when the session that asked has ended.
  const [route, setRoute] = useState<RouteState>(CLOSED_ROUTE);
  useResetOn(thread.thread_id, () => {
    // Another thread: nothing of the last one carries over.
    setBox(CLOSED_BOX);
    onError(null);
    setRefused([]);
    setRoute(CLOSED_ROUTE);
    setSkipChoice("auto");
  });
  /** One idempotency key per target message, kept for a retry. */
  const sendKeys = useRef<Map<string, string> | null>(null);
  useOnChange(thread.thread_id, () => {
    sendKeys.current = null;
  });
  const { staleQuestions, guard, raiseGuard, acknowledgeStale } =
    useStalePicks(thread);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);

  /** Keep open: this Send leaves the unanswered questions open instead of skipping them. */
  const keepOpen = !skipsUnanswered(
    skipChoice,
    sendAnswersAny(thread, pending)
  );
  const words = box.open ? box.text.trim() : "";
  // What a Send carries: every picked, unsent answer, per message; and what it
  // skips: every question left unanswered, unless the person pressed Keep open.
  const picked = pickedIn(thread);
  const unanswered = unansweredIn(thread, pending);
  const skipping = !keepOpen && unanswered.length > 0;
  /** Picks or annotations wait for a Send. */
  const waiting = picked.length > 0 || records.length > 0;

  // The session that asked, and whether it is still there (only hosts whose
  // sessions poll the Inbox can be known to have ended). It is the session
  // the Send actually reaches: the latest agent message's when words or
  // annotations ride on it, else the last message a pick or a skip answers.
  const asking = askingSessionOf(thread, {
    skip: !keepOpen,
    carries: words !== "" || records.length > 0,
  });
  const { live, loadLive, newMessage, setNewMessage, pressNewMessage } =
    useNewMessage(
      thread,
      asking && askerCanEnd(asking) ? asking.session : null,
      () => {
        setBox(CLOSED_BOX);
        setRoute(CLOSED_ROUTE);
      }
    );
  const askerEnded = !facts.resolved && askerHasEnded(asking, live);
  const anyOtherLive = asking !== null && othersLive(asking, live).length > 0;
  // Only a new read of the live sessions merges; `asking` follows the thread.
  useResetOn(live, () => {
    if (asking) {
      setRoute((current) =>
        current.open ? mergeRouteRows(current, asking, live) : current
      );
    }
  });

  useOnChange(box.open, (open) => {
    if (open) {
      textRef.current?.focus();
    }
  });
  useUnsentReport(words === "" ? null : (thread.subject ?? "this thread"));

  const closeRoute = () => {
    setRoute((current) => ({ ...current, open: false, error: null }));
  };
  /** Open the reply box, started from the picks that wait. */
  const openBox = () => {
    setNewMessage(null);
    closeRoute();
    setBox({ open: true, text: draftFrom(picked) });
    onError(null);
  };
  // The warning toast's Reply: the reply box opens, once.
  useOnPairChange(replyRequest, thread.thread_id, (asked, threadId) => {
    if (asked === threadId) {
      onReplyOpened?.();
      openBox();
    }
  });

  /** Back from the choice to the reply: the draft and its choice kept, focus at the end of the text. */
  const routeBack = useCallback(() => {
    setRoute((current) => ({ ...current, open: false, error: null }));
    requestAnimationFrame(() => {
      const text = textRef.current;
      if (text) {
        text.focus();
        text.setSelectionRange(text.value.length, text.value.length);
      } else {
        sendRef.current?.focus();
      }
    });
  }, []);

  /** Ask where the reply goes, in place of the actions row; nothing is sent yet. */
  const askWhere = (from: AskingSession) => {
    if (!waiting && words === "" && !skipping) {
      onError(WRITE_FIRST);
      return;
    }
    onError(null);
    setRoute((current) =>
      mergeRouteRows(
        { ...current, open: true, error: null, focus: current.focus + 1 },
        from,
        live
      )
    );
  };

  /** One reply per message this Send answers, in thread order; false when there is nothing to send. */
  const deliver = async (
    to: { host: string; session: string } | undefined,
    progress: Progress
  ): Promise<boolean> => {
    await picks.settled();
    const { current } = picks.threadRef;
    // A pick saved just now, or still being saved when Send was pressed, counts as an answer.
    const skip = skipsUnanswered(
      skipChoice,
      sendAnswersAny(current) || sendAnswersAny(thread, pending)
    );
    const carries = words !== "" || records.length > 0;
    // The latest agent message rides last only to carry the words and the
    // annotations; with neither, a target with nothing to send is left out.
    const targets = sendTargetsOf(current, skip).filter(
      (t, index, all) =>
        t.questions.length > 0 ||
        t.skips ||
        (carries && index === all.length - 1)
    );
    progress.total = targets.length;
    if (targets.length === 0) {
      return false;
    }
    sendKeys.current ??= new Map(
      targets.map((t) => [t.message.id, crypto.randomUUID()])
    );
    const keys = sendKeys.current;
    const notRecorded: { key: string; message: string }[] = [];
    // The words and the annotations ride the last reply, after its picks.
    const feedback = await files.feedback();
    const lastTarget = targets.at(-1);
    await inOrder(targets, async (target) => {
      const { id, author } = target.message;
      const last = target === lastTarget;
      const result = await inboxApi.reply(id, {
        idempotency_key: keys.get(id) ?? crypto.randomUUID(),
        words: last ? words : "",
        questions: target.questions,
        skip_unanswered: skip,
        ...(last && feedback
          ? { feedback, annotation_ids: records.map((r) => r.id) }
          : {}),
        // Only a message the ended session asked goes to the session picked;
        // an answer to another session's message still goes to that session.
        ...(to && author.kind === "agent" && author.session === asking?.session
          ? { to }
          : {}),
      });
      progress.went += 1;
      notRecorded.push(...result.decisions_refused);
    });
    setRefused(notRecorded);
    return true;
  };

  const sent = async () => {
    sendKeys.current = null;
    setRoute(CLOSED_ROUTE);
    setSkipChoice("auto");
    setBox(CLOSED_BOX);
    files.setFull(false);
    await onChanged();
    await files.reload();
    // The reply and where it is now sit at the foot of the thread.
    scrollToEnd(bodyRef.current);
  };

  const failed = async (
    error: unknown,
    to: { session: string } | undefined,
    progress: Progress
  ) => {
    if (isSuperseded(error)) {
      // The race: the agent replaced a picked question as the person sent.
      // Nothing went; the thread is read again and the panel says why.
      await onChanged();
      raiseGuard();
      return;
    }
    if (
      to &&
      error instanceof InboxApiError &&
      error.code === "session_not_live"
    ) {
      // The race: the chosen session ended before the reply went. Its row
      // greys and the next live one is selected; the error says what went
      // when an earlier part of this Send already had.
      setRoute((current) => routeRace(current, to.session, progress));
      if (progress.went > 0) {
        await onChanged();
      }
      void loadLive();
      return;
    }
    onError(apiWords(error, "The reply was not sent. Send again to retry."));
  };

  const sendNow = async (to: { host: string; session: string } | undefined) => {
    setSending(true);
    onError(null);
    await withCleanup(
      async () => {
        const progress = { went: 0, total: 0 };
        try {
          if (await deliver(to, progress)) {
            await sent();
          } else {
            onError(WRITE_FIRST);
          }
        } catch (error) {
          await failed(error, to, { ...progress });
        }
      },
      () => {
        setSending(false);
      }
    );
  };
  const send = (options: { despiteReplaced?: boolean; routed?: boolean }) => {
    if (sending) {
      return;
    }
    // A pick was replaced while the person was answering: nothing goes until they have read that.
    if (staleQuestions.length > 0 && options.despiteReplaced !== true) {
      raiseGuard();
      return;
    }
    // The session that asked has ended and another is live: Send asks where
    // the reply goes first (the choice), and sends nothing yet.
    if (
      askerEnded &&
      anyOtherLive &&
      asking !== null &&
      options.routed !== true
    ) {
      askWhere(asking);
      return;
    }
    void sendNow(
      options.routed === true ? chosenSession(route, asking) : undefined
    );
  };

  return {
    box,
    writeReply: (text: string) => {
      setBox({ open: true, text });
    },
    closeBox: () => {
      setBox(CLOSED_BOX);
    },
    openBox,
    words,
    textRef,
    sendRef,
    keepOpen,
    toggleKeepOpen: () => {
      setSkipChoice(keepOpen ? "skip" : "keep");
    },
    picksCount: picked.length,
    dropped: droppedIn(thread),
    unanswered: unanswered.length,
    skipping,
    waiting,
    sending,
    refused,
    staleQuestions,
    guarded: guard && staleQuestions.length > 0,
    acknowledgeStale,
    asking,
    askerEnded,
    anyOtherLive,
    route,
    setRoute,
    routeBack,
    live,
    newMessage,
    setNewMessage,
    pressNewMessage,
    send,
  };
};

export type ThreadReply = ReturnType<typeof useThreadReply>;
