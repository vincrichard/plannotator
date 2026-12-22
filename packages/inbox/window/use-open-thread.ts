/** The thread open beside (or over) the list: read, its look recorded, and its arrivals seen on sight. */

import type {
  InboxDecision,
  InboxListRow,
  InboxQuestion,
  InboxThread,
} from "@plannotator/core/inbox-types";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { InboxApiError, inboxApi } from "../api";
import { lookBoundary } from "../folding";
import { useLatest, useLoadOn } from "../lifecycle";
import { latestAgentSeq } from "../seen-on-sight";
import { COVERED_LIST_SETTLES } from "../settle";
import { hasText } from "../values";
import { listCovered } from "./route";
import type { Route } from "./route";
import type { HeldListState } from "./use-held-list";

/** A look seen on sight that the server did not take is sent again this many times, 1 s, 2 s, 4 s… apart. */
const SEEN_RETRIES = 5;
const SEEN_RETRY_MS = 1000;

/**
 * The open thread's "new since you looked" boundary (folding.ts), from before
 * this look, and `through`: what the window's looks this visit cover (the
 * newest agent message of the first read, raised as messages that arrive
 * while it is open are seen on sight, seen-on-sight.ts). Null when the thread
 * carries no seqs (an older Inbox).
 */
interface Look {
  threadId: string;
  seq: number | null;
  through: number | null;
}

/** The look on this thread, when it does not cover `through` yet. */
const behind = (
  look: Look | null,
  threadId: string,
  through: number
): Look | null =>
  look?.threadId === threadId &&
  (look.through === null || look.through < through)
    ? look
    : null;

interface Read {
  thread: InboxThread | null;
  decisions: InboxDecision[];
  /** The open thread's own list row, from its read: an archived thread has none in the list. */
  row: InboxListRow | null;
}

const NOTHING_READ: Read = { thread: null, decisions: [], row: null };

export const useOpenThread = (
  openId: string | null,
  routeRef: RefObject<Route>
) => {
  const [read, setRead] = useState<Read>(NOTHING_READ);
  const [look, setLook] = useState<Look | null>(null);
  if (!hasText(openId) && (read.thread !== null || look !== null)) {
    setRead(NOTHING_READ);
    setLook(null);
  }
  const refreshThread = useCallback(
    async (threadId: string) => {
      try {
        const next = await inboxApi.thread(threadId);
        if (routeRef.current.thread === threadId) {
          setRead({
            thread: next.thread,
            decisions: next.decisions,
            row: next.row ?? null,
          });
          // What is new since the last look, from the first read of this thread:
          // it lands before the window records the look, and is kept until the person leaves the thread.
          setLook((current) =>
            current?.threadId === threadId
              ? current
              : {
                  threadId,
                  seq: lookBoundary(next.thread),
                  through: latestAgentSeq(next.thread),
                }
          );
        }
        return next.thread;
      } catch (error) {
        if (
          error instanceof InboxApiError &&
          error.status === 404 &&
          routeRef.current.thread === threadId
        ) {
          setRead((current) => ({ ...current, thread: null }));
        }
        return null;
      }
    },
    [routeRef]
  );
  /** A message's questions as a pick's answer gave them. */
  const patchQuestions = (messageId: string, questions: InboxQuestion[]) => {
    setRead((current) =>
      current.thread
        ? {
            ...current,
            thread: {
              ...current.thread,
              messages: current.thread.messages.map((m) =>
                m.id === messageId ? { ...m, questions } : m
              ),
            },
          }
        : current
    );
  };
  return { ...read, look, setLook, refreshThread, patchQuestions };
};

export type OpenThreadState = ReturnType<typeof useOpenThread>;

/**
 * Opening a thread: read it, record the look, and update its row in place.
 * While any thread is open the list holds still (settle.ts): the look unbolds
 * the row where it is and does not re-sort the list. Where the thread covers
 * the list, the list catches up now, out of sight, before the look (so the
 * row being opened keeps its place): Back shows it as left.
 */
export const useOpening = (
  openId: string | null,
  { refreshThread }: OpenThreadState,
  { forgetClosing, settleList, refreshList }: HeldListState
): void => {
  useLoadOn(openId, async (threadId, isCurrent) => {
    const opened = hasText(threadId) ? await refreshThread(threadId) : null;
    if (!isCurrent() || !opened || !hasText(threadId)) {
      return;
    }
    forgetClosing();
    if (listCovered() && COVERED_LIST_SETTLES === "while-covered") {
      settleList("own", false);
    }
    try {
      // The look covers what this read showed, not a message that lands before the server takes it.
      await inboxApi.seen(threadId, latestAgentSeq(opened));
    } catch {
      // The next look covers it.
    }
    if (isCurrent()) {
      await refreshList(false);
    }
  });
};

/**
 * Seen on sight (seen-on-sight.ts): messages that arrived in the open thread
 * have been on screen; record the look up to `through` (never past it) and
 * let the row unbold in place. `look.through` rises only once the server took
 * the look; a look that failed is sent again (a few times, waiting longer
 * each time) unless a later one covers it.
 */
export const useSeenOnSightLooks = (
  { look, setLook }: OpenThreadState,
  refreshList: HeldListState["refreshList"]
) => {
  const lookRef = useLatest(look);
  /** Per thread, the furthest look on its way to the server. */
  const posting = useRef(new Map<string, number>());
  const retries = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = retries.current;
    return () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const again = (threadId: string, through: number, tries: number) => {
    const timer = setTimeout(
      () => {
        retries.current.delete(timer);
        void post(threadId, through, tries + 1);
      },
      SEEN_RETRY_MS * 2 ** tries
    );
    retries.current.add(timer);
  };
  const post = async (threadId: string, through: number, tries: number) => {
    try {
      await inboxApi.seen(threadId, through);
    } catch {
      // A later look on its way covers this one.
      if (posting.current.get(threadId) !== through) {
        return;
      }
      if (tries >= SEEN_RETRIES) {
        posting.current.delete(threadId);
      } else {
        again(threadId, through, tries);
      }
      return;
    }
    if (posting.current.get(threadId) === through) {
      posting.current.delete(threadId);
    }
    const now = behind(lookRef.current, threadId, through);
    if (now) {
      const next = { ...now, through };
      lookRef.current = next;
      setLook(next);
    }
    await refreshList(false);
  };
  return (threadId: string, through: number) => {
    if (
      behind(lookRef.current, threadId, through) &&
      (posting.current.get(threadId) ?? -1) < through
    ) {
      posting.current.set(threadId, through);
      void post(threadId, through, 0);
    }
  };
};
