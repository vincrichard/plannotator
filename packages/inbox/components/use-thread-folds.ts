/**
 * Folding (design record "Land", not in this repo). Read messages fold to one
 * line; the thread opens at "New since you looked". What is new is decided
 * against the boundary from BEFORE this look, so the "New" marks last until
 * the person leaves the thread.
 */

import type { InboxThread } from "@plannotator/core/inbox-types";
import { useCallback, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";

import {
  isPersonReply,
  lastNonNote,
  lookBoundary,
  newSinceLook,
  planFolds,
} from "../folding";
import { plural } from "../format";
import { useLatest, useOnLayoutChange } from "../lifecycle";
import { hasText } from "../values";
import type { JumpTarget } from "./replaced-question";
import { articleIn, headIn, jumpIn, topOf, topVisible } from "./thread-scroll";

const NO_IDS: ReadonlySet<string> = new Set();

/** The fold state of one open thread: in memory only, decided once when the thread opens. */
interface FoldState {
  threadId: string;
  /** Messages shown as one line. A message that arrives later is not in it, so it shows open. */
  folded: ReadonlySet<string>;
  /** The middle of each long read run ("N earlier messages"), by run. */
  hidden: readonly (readonly string[])[];
  /** The runs whose "N earlier messages" was opened. */
  revealed: ReadonlySet<number>;
}

/** Ids kept for one thread: another thread starts with none. */
export const useThreadIds = (threadId: string) => {
  const [kept, setKept] = useState<{
    threadId: string;
    ids: ReadonlySet<string>;
  }>(() => ({ threadId, ids: NO_IDS }));
  const setIds = useCallback(
    (change: (ids: ReadonlySet<string>) => ReadonlySet<string>) => {
      setKept((current) => ({
        threadId,
        ids: change(current.threadId === threadId ? current.ids : NO_IDS),
      }));
    },
    [threadId]
  );
  return [kept.threadId === threadId ? kept.ids : NO_IDS, setIds] as const;
};

/** Where "new" starts for this visit, and the messages past it. */
const useFresh = (thread: InboxThread, lookSeq: number | null | undefined) => {
  // The first thread this pane was given, for a window that hands no `lookSeq`.
  const [first, setFirst] = useState(() => ({
    threadId: thread.thread_id,
    seq: lookBoundary(thread),
  }));
  if (first.threadId !== thread.thread_id) {
    setFirst({ threadId: thread.thread_id, seq: lookBoundary(thread) });
  }
  const opened = lookSeq === undefined ? first.seq : lookSeq;
  // A reply the person sends during this visit is a look at everything before
  // it (the list's rule), so what it answers stops being new at once.
  const boundary = useMemo(
    () =>
      opened === null
        ? null
        : Math.max(
            opened,
            ...thread.messages.filter(isPersonReply).map((m) => m.seq ?? 0)
          ),
    [opened, thread.messages]
  );
  const fresh = useMemo(
    () => newSinceLook(thread.messages, boundary),
    [thread.messages, boundary]
  );
  return { boundary, fresh };
};

const planFor = (
  thread: InboxThread,
  fresh: Set<string>,
  boundary: number | null
): FoldState => {
  const { folded, hidden } = planFolds(thread.messages, fresh, boundary);
  return {
    threadId: thread.thread_id,
    folded,
    hidden,
    revealed: new Set(),
  };
};

const without = <T>(set: ReadonlySet<T>, item: T): Set<T> => {
  const next = new Set(set);
  next.delete(item);
  return next;
};

const withItem = <T>(set: ReadonlySet<T>, item: T): Set<T> =>
  new Set(set).add(item);

export const useThreadFolds = (
  thread: InboxThread,
  lookSeq: number | null | undefined,
  bodyRef: RefObject<HTMLElement | null>,
  announce: (text: string) => void
) => {
  const one = thread.messages.length < 2;
  const { boundary, fresh } = useFresh(thread, lookSeq);
  // The fold is decided once, when the thread opens: opening a message never
  // makes others appear or disappear.
  const [fold, setFold] = useState<FoldState>(() =>
    planFor(thread, fresh, boundary)
  );
  if (fold.threadId !== thread.thread_id) {
    setFold(planFor(thread, fresh, boundary));
  }
  const foldRef = useLatest(fold);
  const hiddenNow = new Set(
    fold.hidden.flatMap((ids, index) => (fold.revealed.has(index) ? [] : ids))
  );
  const allOpen =
    thread.messages.every((m) => !fold.folded.has(m.id)) &&
    hiddenNow.size === 0;
  /** After a fold changes: keep the message the person acted on in place, then move focus. */
  const anchorRef = useRef<FoldAnchor | null>(null);

  // The header's attachments band (design record "inbox-attachments-header",
  // variant Count): open per message, never remembered. It starts closed on
  // every visit to a thread, and a message that folds closes its band.
  const [headerOpen, setHeaderIds] = useThreadIds(thread.thread_id);
  const setHeaderOpen = (id: string, open: boolean) => {
    setHeaderIds((ids) => (open ? withItem(ids, id) : without(ids, id)));
  };
  /** Escape on the count or inside its band closes the band, focus back on the count; the thread stays open. */
  const closeHeaderOnEscape = (
    id: string,
    event: KeyboardEvent | ReactKeyboardEvent
  ) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      !headerOpen.has(id)
    ) {
      return;
    }
    event.preventDefault();
    setHeaderOpen(id, false);
    bodyRef.current
      ?.querySelector<HTMLElement>(`[data-header-files="${CSS.escape(id)}"]`)
      ?.focus();
  };

  const toggleMessage = (id: string) => {
    const folding = !fold.folded.has(id);
    if (folding) {
      setHeaderOpen(id, false);
    }
    anchorRef.current = {
      id,
      top: topOf(articleIn(bodyRef.current, id)),
      focus: id,
      folding,
    };
    setFold((current) => ({
      ...current,
      folded: folding
        ? withItem(current.folded, id)
        : without(current.folded, id),
    }));
  };
  const foldAll = () => {
    const last = thread.messages.at(-1);
    // The last real message stays open with it when notes trail it (it carries the reply's line).
    const lastReal = lastNonNote(thread.messages);
    setFold((current) => ({
      ...current,
      folded: new Set(
        thread.messages
          .filter((m) => m !== last && m !== lastReal)
          .map((m) => m.id)
      ),
      revealed: new Set(),
    }));
    setHeaderIds((ids) => new Set([...ids].filter((id) => id === last?.id)));
    announce("Earlier messages folded");
  };
  /** The header's Expand all, or Fold all once everything is open. */
  const toggleAll = () => {
    const id = topVisible(bodyRef.current);
    anchorRef.current = {
      id,
      top: hasText(id) ? topOf(articleIn(bodyRef.current, id)) : 0,
      focus: null,
      folding: false,
    };
    if (allOpen) {
      foldAll();
      return;
    }
    setFold((current) => ({
      ...current,
      folded: new Set(),
      revealed: new Set(current.hidden.map((_ids, index) => index)),
    }));
    announce(`All ${thread.messages.length} messages open`);
  };
  const revealRun = (index: number) => {
    const run = fold.hidden[index] ?? [];
    anchorRef.current = {
      id: null,
      top: 0,
      focus: run[0] ?? null,
      folding: false,
    };
    setFold((current) => ({
      ...current,
      revealed: withItem(current.revealed, index),
    }));
    announce(`${plural(run.length, "earlier message")} shown`);
  };
  /** Open a message that is folded or hidden in the middle fold; true when it was. */
  const unfold = useCallback(
    (messageId: string): boolean => {
      const { current } = foldRef;
      const run = current.hidden.findIndex(
        (ids, index) => !current.revealed.has(index) && ids.includes(messageId)
      );
      if (!current.folded.has(messageId) && run === -1) {
        return false;
      }
      setFold((state) => ({
        ...state,
        folded: without(state.folded, messageId),
        revealed: run === -1 ? state.revealed : withItem(state.revealed, run),
      }));
      return true;
    },
    [foldRef]
  );
  /** Scroll to a card or a message, focus it, and ring it briefly; a folded message opens first. */
  const jumpTo = useCallback(
    (target: JumpTarget) => {
      if (unfold(target.messageId)) {
        requestAnimationFrame(() => {
          jumpIn(bodyRef.current, target);
        });
        return;
      }
      jumpIn(bodyRef.current, target);
    },
    [unfold, bodyRef]
  );

  return {
    one,
    fresh,
    showNew: !one && fresh.size > 0,
    fold,
    hiddenNow,
    allOpen,
    anchorRef,
    headerOpen,
    setHeaderOpen,
    closeHeaderOnEscape,
    toggleMessage,
    toggleAll,
    revealRun,
    unfold,
    jumpTo,
  };
};

export type ThreadFolds = ReturnType<typeof useThreadFolds>;

interface FoldAnchor {
  id: string | null;
  top: number;
  focus: string | null;
  folding: boolean;
}

/** Keep the message the person acted on where it was, with focus on it. */
const settleAnchor = (body: HTMLElement, anchor: FoldAnchor): void => {
  const article = hasText(anchor.id) ? articleIn(body, anchor.id) : null;
  if (article) {
    body.scrollTop += topOf(article) - anchor.top;
    // A long message folded from below its top: bring its line into view.
    if (anchor.folding && topOf(article) < topOf(body)) {
      article.scrollIntoView?.({ block: "start" });
    }
  }
  const focus = hasText(anchor.focus) ? headIn(body, anchor.focus) : null;
  if (!focus) {
    return;
  }
  focus.focus({ preventScroll: true });
  const head = focus.getBoundingClientRect();
  const view = body.getBoundingClientRect();
  if (head.top < view.top + 8 || head.bottom > view.bottom - 8) {
    focus.scrollIntoView?.({ block: "nearest" });
  }
};

/** Where the thread opens: at the "New since you looked" divider with the last read line just above it, or at the top when nothing is new. Once per thread. */
export const useOpeningPlace = (
  threadId: string,
  bodyRef: RefObject<HTMLElement | null>
): void => {
  useOnLayoutChange(threadId, () => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    const divider = body.querySelector<HTMLElement>("[data-new-divider]");
    const above = divider?.previousElementSibling;
    const at = above instanceof HTMLElement ? above : divider;
    body.scrollTop = at ? Math.max(0, at.offsetTop - 6) : 0;
  });
};

/**
 * After a fold or an open: the message the person acted on stays where it
 * was, and keeps focus. Then `onSettled` (the header subject and the pill
 * follow). Only when `changed` does: the fold, the thread or the file beside
 * it, never on a keystroke in the reply box.
 */
export const useFoldAnchor = (
  changed: object,
  { anchorRef }: ThreadFolds,
  bodyRef: RefObject<HTMLElement | null>,
  onSettled: () => void
): void => {
  useOnLayoutChange(changed, () => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (anchor && bodyRef.current) {
      settleAnchor(bodyRef.current, anchor);
    }
    onSettled();
  });
};
