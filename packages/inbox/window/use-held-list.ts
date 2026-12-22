/**
 * The list on screen, held until the person acts (held.ts), and when it
 * catches up as the route changes (settle.ts).
 */

import type {
  InboxListRow,
  InboxListSection,
} from "@plannotator/core/inbox-types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";

import { inboxApi, setPageSession } from "../api";
import type { ListModel } from "../api";
import {
  filterSections,
  heldNotice,
  markHeldRowArchived,
  refreshHeldRows,
  settleOwn,
  settleThread,
} from "../held";
import type { OpenThread } from "../held";
import { useLatest, useOnLayoutChange } from "../lifecycle";
import {
  captureSettle,
  COVERED_LIST_SETTLES,
  listBody,
  prefersReducedMotion,
  SETTLE_AFTER_SIDEBAR_MS,
  SETTLE_BEAT_MS,
  stopSettle,
} from "../settle";
import type { SettleSnapshot } from "../settle";
import { errorWords, hasText } from "../values";
import { focusLost, lastWasKey, rowElement } from "./input";
import { listCovered } from "./route";
import type { Route } from "./route";

/** The part of the route the list follows. */
type Place = Pick<Route, "page" | "project" | "thread">;

interface HeldList {
  at: Place;
  /** The list as last read. */
  latest: ListModel | null;
  /** The list on screen: held until the person acts (the "N new" notice). */
  shown: InboxListSection[] | null;
  /**
   * The threads opened in this tab (a row, a link, a notification, Settings'
   * Unarchive). One not on screen whose messages are all seen came in by the
   * person's own hand, not an agent's (held.ts).
   */
  opened: ReadonlySet<string>;
  /**
   * The thread just closed, until the list settles: like the open thread, it
   * is never held (held.ts): never in "N new", its row kept as it now is, and
   * it settles where its state puts it (design record "inbox-new-in-open-thread").
   * With its row as it stood at the close, so an agent message after the close
   * waits behind "N new" like any other.
   */
  closing: OpenThread | null;
}

const samePlace = (a: Place, b: Place): boolean =>
  a.page === b.page && a.project === b.project && a.thread === b.thread;

/** Both are the list of the same folder, whatever is open beside it. */
const sameList = (a: Place, b: Place): boolean =>
  a.page === "inbox" && b.page === "inbox" && a.project === b.project;

const rowIn = (
  model: ListModel | null,
  threadId: string
): InboxListRow | undefined =>
  model?.sections
    .flatMap((section) => section.threads)
    .find((row) => row.thread_id === threadId);

/** The thread the held list treats as open: the route's, else the one closing. */
const openIn = ({ at, closing }: HeldList): OpenThread | null =>
  hasText(at.thread) ? { threadId: at.thread } : closing;

const hasRows = (sections: InboxListSection[] | null): boolean =>
  sections?.some((s) => s.threads.length > 0) === true;

const moveTo = (held: HeldList, at: Place): HeldList => {
  const { thread: closed } = held.at;
  const closes =
    hasText(closed) && !hasText(at.thread) && sameList(held.at, at);
  return {
    ...held,
    at,
    opened: hasText(at.thread)
      ? new Set(held.opened).add(at.thread)
      : held.opened,
    closing: closes
      ? { threadId: closed, asOf: rowIn(held.latest, closed) ?? null }
      : held.closing,
  };
};

/** The list a read brought: on screen at once (`adopt`, or nothing there yet), else each row's own state (a delivery, an agent's read) in its place. */
const withRead = (
  held: HeldList,
  latest: ListModel,
  adopt: boolean
): HeldList => ({
  ...held,
  latest,
  shown:
    adopt || held.shown === null || !hasRows(held.shown)
      ? latest.sections
      : refreshHeldRows(held.shown, latest.sections, openIn(held)),
});

/** The list caught up with the person's own reads and actions, or with everything. The thread just closed settles as it now is, an arrival there included. */
const settled = (held: HeldList, what: "own" | "all"): HeldList => {
  const { latest, shown, opened, closing } = held;
  if (!latest) {
    return { ...held, closing: null };
  }
  return {
    ...held,
    closing: null,
    shown:
      what === "all" || shown === null || !hasRows(shown)
        ? latest.sections
        : settleOwn(shown, latest.sections, opened, closing),
  };
};

/**
 * The list as the person left it, except the thread they just closed when a
 * message arrived there that they did not see: it comes back unread, in the
 * section its state gives it (held.ts settleThread).
 */
const settledClosed = (held: HeldList, closed: string): HeldList => {
  const { latest, shown } = held;
  const unseen = rowIn(latest, closed)?.unseen ?? 0;
  return {
    ...held,
    closing: null,
    shown:
      latest && shown && unseen > 0
        ? settleThread(shown, latest.sections, closed)
        : shown,
  };
};

export const useHeldList = ({
  route,
  rootRef,
  sidebarHeld,
  onRead,
}: {
  route: Route;
  rootRef: RefObject<HTMLElement | null>;
  /** The docked sidebar is held closed beside a file (#1871); the close gives it back, so the settle waits for its spring. */
  sidebarHeld: boolean;
  /** A read's own news (the update control). Stable. */
  onRead: (model: ListModel) => void;
}) => {
  const { page, project, thread } = route;
  const place = useMemo(
    () => ({ page, project, thread }),
    [page, project, thread]
  );
  const [held, setHeld] = useState<HeldList>(() => ({
    at: place,
    latest: null,
    shown: null,
    opened: new Set(hasText(thread) ? [thread] : []),
    closing: null,
  }));
  if (!samePlace(held.at, place)) {
    setHeld(moveTo(held, place));
  }
  const heldRef = useLatest(held);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The rows as they were just before the list on screen changes, when that change slides (settle.ts). */
  const slideFrom = useRef<SettleSnapshot | null>(null);
  /** Measure the rows now, so the next change of the list on screen slides from here. Nothing under reduced motion. */
  const armSlide = useCallback(() => {
    const body = prefersReducedMotion() ? null : listBody(rootRef.current);
    slideFrom.current = body ? captureSettle(body) : null;
  }, [rootRef]);

  /** The settle waiting out its beat after a thread closed (settle.ts). */
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelSettle = useCallback(() => {
    if (settleTimer.current) {
      clearTimeout(settleTimer.current);
    }
    settleTimer.current = null;
  }, []);
  useEffect(() => cancelSettle, [cancelSettle]);
  /**
   * The list on screen catches up: with the person's own reads and actions
   * (`own`: closing a thread; agent activity still waits behind "N new"), or
   * with everything (`all`: Show, another folder or page).
   */
  const settleList = useCallback(
    (what: "own" | "all", slide: boolean) => {
      cancelSettle();
      if (slide && heldRef.current.latest) {
        armSlide();
      }
      setHeld((current) => settled(current, what));
    },
    [armSlide, cancelSettle, heldRef]
  );
  /**
   * Read the list; `adopt` puts it on screen (an action, Show, or nothing on
   * screen yet), sliding the rows to their places when `slide` says so.
   */
  const refreshList = useCallback(
    async (adopt: boolean, slide = false) => {
      try {
        const next = await inboxApi.list();
        setPageSession(next.serverSession);
        if (adopt && slide) {
          armSlide();
        }
        setHeld((current) => withRead(current, next, adopt));
        onRead(next);
        setLoadError(null);
        return next;
      } catch (error) {
        setLoadError(errorWords(error));
        return null;
      }
    },
    [armSlide, onRead]
  );

  /**
   * The thread closed: the person's own reads and actions settle, a beat
   * after the list has widened (at once under reduced motion, with no slide);
   * where the thread covered the list, COVERED_LIST_SETTLES decides. After a
   * keyboard close, focus that the closed pane took with it goes to the
   * thread's row.
   */
  const threadClosed = (closed: string, body: HTMLElement | null) => {
    if (body && lastWasKey() && focusLost()) {
      rowElement(body, closed)?.focus({ preventScroll: true });
    }
    if (listCovered() && COVERED_LIST_SETTLES === "while-covered") {
      setHeld((current) => settledClosed(current, closed));
    } else if (prefersReducedMotion()) {
      settleList("own", false);
    } else {
      settleTimer.current = setTimeout(
        () => {
          settleList("own", true);
        },
        sidebarHeld ? SETTLE_AFTER_SIDEBAR_MS : SETTLE_BEAT_MS
      );
    }
  };
  // When the list on screen catches up as the route changes (settle.ts).
  // Another page or folder: the list there is drawn as it is now. A thread
  // opening, or replacing another: nothing moves (a slide still playing
  // stops).
  const lastPlace = useRef(place);
  useOnLayoutChange(place, (now) => {
    const before = lastPlace.current;
    lastPlace.current = now;
    if (samePlace(before, now)) {
      return;
    }
    if (!sameList(before, now)) {
      settleList("all", false);
      return;
    }
    const body = listBody(rootRef.current);
    if (hasText(now.thread)) {
      // A thread opens: the list holds still, so a settle waiting out its beat
      // never comes, and one still sliding stops where the rows belong.
      cancelSettle();
      if (body) {
        stopSettle(body);
      }
    } else if (hasText(before.thread)) {
      threadClosed(before.thread, body);
    }
  });

  return {
    latest: held.latest,
    shown: held.shown,
    loadError,
    /** The "N new" line, for what waits behind the list on screen. */
    notice:
      held.shown && held.latest
        ? heldNotice(
            filterSections(held.shown, project),
            filterSections(held.latest.sections, project),
            held.opened,
            openIn(held)
          ).text
        : null,
    takeSlide: () => {
      const snapshot = slideFrom.current;
      slideFrom.current = null;
      return snapshot;
    },
    settleList,
    refreshList,
    /** A thread's row in the list as last read. */
    rowOf: useCallback(
      (threadId: string) => rowIn(heldRef.current.latest, threadId),
      [heldRef]
    ),
    /** The open thread was archived: its row stays where it is, shown archived, until the person leaves the thread. */
    showArchived: (threadId: string) => {
      const at = new Date().toISOString();
      setHeld((current) => ({
        ...current,
        shown:
          current.shown && markHeldRowArchived(current.shown, threadId, at),
      }));
    },
    /** The thread just closed is no longer closing: another one opened and was read. */
    forgetClosing: useCallback(() => {
      setHeld((current) => ({ ...current, closing: null }));
    }, []),
  };
};

export type HeldListState = ReturnType<typeof useHeldList>;
