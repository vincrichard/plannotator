/** What an open thread's view does by itself: the header's subject and the pill, arrivals and seen on sight, landing on a search result, and its keys. */

import type { InboxThread } from "@plannotator/core/inbox-types";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import { agentName } from "../format";
import { noCleanup, useLatest, useOnChange } from "../lifecycle";
import { highlightSearchHits } from "../search/highlight";
import {
  atEnd,
  followBy,
  lookThrough,
  measureFirstLines,
  unseenArrivals,
  useSeenOnSight,
} from "../seen-on-sight";
import { articleIn, landIn, newBelow, scrollMotion } from "./thread-scroll";
import { useThreadIds } from "./use-thread-folds";
import type { ThreadFolds } from "./use-thread-folds";

type BodyRef = RefObject<HTMLElement | null>;

/**
 * The subject in the header once it scrolls away, and the "↓ N new" pill
 * while new messages the person has not seen are below the view (its count:
 * those messages, never everything new this visit).
 */
export const useThreadChrome = (bodyRef: BodyRef) => {
  const [chrome, setChrome] = useState({ subject: false, pill: 0 });
  const update = useCallback(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    const view = body.getBoundingClientRect();
    const subject = body.querySelector<HTMLElement>(".ib-subject");
    const next = {
      subject:
        subject !== null &&
        subject.getBoundingClientRect().bottom < view.top + 4,
      pill: newBelow(body).length,
    };
    setChrome((current) =>
      current.subject === next.subject && current.pill === next.pill
        ? current
        : next
    );
  }, [bodyRef]);
  return { chrome, updateChrome: update };
};

/**
 * Seen on sight (design record "inbox-new-in-open-thread", variant A): an
 * agent message that arrives while the thread is open counts as seen once its
 * first lines have been on screen for a second, the window in front and
 * nothing over the thread; the window then records the look up to it.
 */
export const useSightings = (
  thread: InboxThread,
  {
    seenThrough,
    onSeen,
    folds,
    bodyRef,
    covered,
    pill,
  }: {
    seenThrough: number | null;
    onSeen: ((throughSeq: number) => void) | undefined;
    folds: ThreadFolds;
    bodyRef: BodyRef;
    covered: boolean;
    pill: boolean;
  }
) => {
  /** Arrivals the person has seen this visit (kept for the visit: the pill leaves them out). */
  const [sightedIds, setSighted] = useThreadIds(thread.thread_id);
  const arrivals = useMemo(
    () => (onSeen ? unseenArrivals(thread.messages, seenThrough) : []),
    [onSeen, thread.messages, seenThrough]
  );
  /** The arrivals still to be seen (and those seen whose look is not recorded yet): the pill counts these first. */
  const arrivalIds = useMemo(
    () => new Set(arrivals.map((m) => m.id)),
    [arrivals]
  );
  const candidates = arrivals
    .map((m) => m.id)
    .filter(
      (id) =>
        !sightedIds.has(id) &&
        !folds.fold.folded.has(id) &&
        !folds.hiddenNow.has(id)
    );
  const arrivalsRef = useLatest(arrivals);
  const sightedRef = useLatest(sightedIds);
  const sawOne = useCallback(
    (id: string) => {
      if (sightedRef.current.has(id)) {
        return;
      }
      const ids = new Set(sightedRef.current).add(id);
      sightedRef.current = ids;
      setSighted(() => ids);
      // The look goes as far as every arrival up to it was seen, never past one that was not.
      const through = lookThrough(arrivalsRef.current, ids);
      if (through !== null) {
        onSeen?.(through);
      }
    },
    [onSeen, setSighted, sightedRef, arrivalsRef]
  );
  useSeenOnSight({ bodyRef, candidates, covered, pill, onSeen: sawOne });
  return { sightedIds, arrivalIds };
};

const arrivalWords = (added: InboxThread["messages"]): string => {
  const asks = added.some((m) =>
    (m.questions ?? []).some((q) => q.state === "open")
  )
    ? ", with a question"
    : "";
  const [first] = added;
  return added.length === 1 && first
    ? `New message from ${agentName(first.author)}${asks}`
    : `${added.length} new messages${asks}`;
};

/**
 * Arrivals while the thread is open: announced to a screen reader, drawn with
 * a short entrance (the ids returned), and, when the person is at the end of
 * the thread, scrolled into view just far enough to show their first lines.
 */
export const useArrivals = (
  thread: InboxThread,
  bodyRef: BodyRef,
  announce: (text: string) => void,
  updateChrome: () => void
): ReadonlySet<string> => {
  const known = useRef<{ threadId: string; ids: Set<string> } | null>(null);
  const atEndRef = useRef(false);
  const [arrivedIds, setArrived] = useThreadIds(thread.thread_id);
  const latest = useLatest({ announce, setArrived });
  useLayoutEffect(() => {
    const before = known.current;
    known.current = {
      threadId: thread.thread_id,
      ids: new Set(thread.messages.map((m) => m.id)),
    };
    if (before?.threadId !== thread.thread_id) {
      return;
    }
    const added = thread.messages.filter(
      (m) => m.author.kind === "agent" && !before.ids.has(m.id)
    );
    const [first] = added;
    if (!first) {
      return;
    }
    latest.current.setArrived(
      (ids) => new Set([...ids, ...added.map((m) => m.id)])
    );
    latest.current.announce(arrivalWords(added));
    const body = bodyRef.current;
    const article = atEndRef.current ? articleIn(body, first.id) : null;
    if (!body || !article) {
      return;
    }
    const by = followBy(
      measureFirstLines(article),
      body.getBoundingClientRect()
    );
    if (by > 0) {
      body.scrollBy?.({ top: by, behavior: scrollMotion() });
    }
  }, [thread, latest, bodyRef]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return noCleanup;
    }
    const trackEnd = () => {
      atEndRef.current = atEnd(body);
    };
    trackEnd();
    body.addEventListener("scroll", trackEnd, { passive: true });
    body.addEventListener("scroll", updateChrome, { passive: true });
    window.addEventListener("resize", updateChrome);
    // The thread's own box changes without a scroll or a window resize when
    // the foot grows (the reply box, the stale guard, the New-message
    // composer) or a file opens beside it.
    const resized =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            updateChrome();
          })
        : null;
    resized?.observe(body);
    return () => {
      body.removeEventListener("scroll", trackEnd);
      body.removeEventListener("scroll", updateChrome);
      window.removeEventListener("resize", updateChrome);
      resized?.disconnect();
    };
  }, [updateChrome, bodyRef]);
  return arrivedIds;
};

export interface Landing {
  messageId: string;
  terms: readonly string[];
  questionKey: string | null;
}

/**
 * Landing on a search result (`msg=`; the approved "inbox-search" design):
 * unfold, centre, focus and ring it as a jump does, with the query's words
 * highlighted in that message (the CSS Custom Highlight API), cleared on the
 * first click or key in the thread.
 */
export const useLanding = (
  thread: InboxThread,
  {
    landing,
    onLanded,
    unfold,
    bodyRef,
    sectionRef,
  }: {
    landing: Landing | null;
    onLanded: (() => void) | undefined;
    unfold: (messageId: string) => boolean;
    bodyRef: BodyRef;
    sectionRef: BodyRef;
  }
): void => {
  const landedOn = useRef<string | null>(null);
  const clearHits = useRef<(() => void) | null>(null);
  const onLandedRef = useLatest(onLanded);
  const messageId = landing?.messageId ?? null;
  const questionKey = landing?.questionKey ?? null;
  const land = (id: string, terms: readonly string[]) => {
    const body = bodyRef.current;
    const article = articleIn(body, id);
    if (body && article) {
      landIn(body, article, id, questionKey);
      clearHits.current?.();
      clearHits.current = highlightSearchHits(article, terms).clear;
    }
    onLandedRef.current?.();
  };
  const asked = useMemo(
    () => ({ messageId, questionKey, thread }),
    [messageId, questionKey, thread]
  );
  useOnChange(asked, () => {
    if (!landing) {
      // Landed (msg= dropped): the same result opened again lands again.
      landedOn.current = null;
      return;
    }
    const { messageId: id, terms } = landing;
    const key = `${thread.thread_id}/${id}`;
    if (landedOn.current === key) {
      return;
    }
    landedOn.current = key;
    if (!thread.messages.some((m) => m.id === id)) {
      // Not in this thread (a stale link): nothing to land on.
      onLanded?.();
      return;
    }
    const go = () => {
      land(id, terms);
    };
    // A folded message opens first, then the landing measures it.
    if (unfold(id)) {
      requestAnimationFrame(() => {
        requestAnimationFrame(go);
      });
    } else {
      requestAnimationFrame(go);
    }
  });
  useOnChange(thread.thread_id, () => {
    landedOn.current = null;
  });
  const clear = useCallback(() => {
    clearHits.current?.();
    clearHits.current = null;
  }, []);
  // The highlight lasts for the visit: the first click or key in the thread clears it.
  useEffect(() => {
    const section = sectionRef.current;
    section?.addEventListener("pointerdown", clear, true);
    section?.addEventListener("keydown", clear, true);
    return () => {
      section?.removeEventListener("pointerdown", clear, true);
      section?.removeEventListener("keydown", clear, true);
    };
  }, [sectionRef, clear]);
  const clearFor = useMemo(
    () => ({ threadId: thread.thread_id, clear }),
    [thread.thread_id, clear]
  );
  useEffect(() => clearFor.clear, [clearFor]);
};

/**
 * `n` goes to the first new message (at the divider); the pill (`below`) to
 * what it counts (newBelow): the first arrival not yet seen below the view,
 * else the first message new at the open below it, which is the first new one
 * unless the person has read past it.
 */
export const jumpToNew = (body: HTMLElement | null, below: boolean): void => {
  const first = body?.querySelector<HTMLElement>(
    "[data-message-article][data-new]"
  );
  if (!body || !first) {
    return;
  }
  const target = below ? (newBelow(body).at(0) ?? first) : first;
  const divider =
    target === first
      ? body.querySelector<HTMLElement>("[data-new-divider]")
      : null;
  (divider ?? target).scrollIntoView?.({
    block: "start",
    behavior: scrollMotion(),
  });
  target
    .querySelector<HTMLElement>("[data-fold-head]")
    ?.focus({ preventScroll: true });
};

const isTyping = (target: HTMLElement): boolean =>
  target.isContentEditable ||
  target.tagName === "TEXTAREA" ||
  target.tagName === "SELECT" ||
  (target instanceof HTMLInputElement &&
    target.type !== "radio" &&
    target.type !== "checkbox");

/** Keys aimed at a field, the open file, a dialog or a popover are theirs. */
const isElsewhere = (
  target: HTMLElement,
  section: HTMLElement | null
): boolean =>
  isTyping(target) ||
  (target !== document.body && section?.contains(target) !== true) ||
  target.closest(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
  ) !== null;

const STOPS = "[data-message-article], [data-middle-fold]";

/** Where the keys are among the messages: the one that holds focus, else the one at the top of the view. */
const placeOf = (
  body: HTMLElement,
  heads: HTMLElement[],
  step: 1 | -1
): number => {
  const active = document.activeElement;
  const home = active?.closest(STOPS) ?? null;
  const focused = heads.findIndex(
    (h) => h === active || (home !== null && h.closest(STOPS) === home)
  );
  if (focused !== -1) {
    return focused;
  }
  const { top } = body.getBoundingClientRect();
  return (
    heads.findIndex((h) => h.getBoundingClientRect().top >= top) -
    (step === 1 ? 1 : 0)
  );
};

const moveBy = (body: HTMLElement, step: 1 | -1): void => {
  const heads = [...body.querySelectorAll<HTMLElement>("[data-fold-head]")];
  const at = placeOf(body, heads, step) + step;
  const next = heads[Math.max(0, Math.min(heads.length - 1, at))];
  next?.focus({ preventScroll: true });
  next?.scrollIntoView?.({ block: "nearest" });
};

const KEYS = new Map<string, (body: HTMLElement) => void>([
  [
    "j",
    (body) => {
      moveBy(body, 1);
    },
  ],
  [
    "k",
    (body) => {
      moveBy(body, -1);
    },
  ],
  [
    "n",
    (body) => {
      jumpToNew(body, false);
    },
  ],
]);

/** j / k move between messages (and the middle fold), n goes to the first new one; Enter and Space are the buttons' own. Never while typing. */
export const useMessageKeys = (
  enabled: boolean,
  bodyRef: BodyRef,
  sectionRef: BodyRef
): void => {
  useEffect(() => {
    if (!enabled) {
      return noCleanup;
    }
    const onKey = (event: KeyboardEvent) => {
      const act = KEYS.get(event.key);
      const body = bodyRef.current;
      if (
        !act ||
        !body ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented ||
        (event.target instanceof HTMLElement &&
          isElsewhere(event.target, sectionRef.current))
      ) {
        return;
      }
      event.preventDefault();
      act(body);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [enabled, bodyRef, sectionRef]);
};
