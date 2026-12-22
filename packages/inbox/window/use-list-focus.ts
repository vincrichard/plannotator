/** Where keyboard focus goes as the list settles, a pane covers its list, and the window is resized; and the settle's slide. */

import { useEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";

import { useOnChange, useOnLayoutChange, useOnPairChange } from "../lifecycle";
import { listBody, playSettle, rowInSlot } from "../settle";
import type { SettleSnapshot } from "../settle";
import type { Stack } from "../stack";
import { hasText } from "../values";
import { focusFirst, focusLost, lastWasKey, rowElement } from "./input";
import type { Route } from "./route";

/** The screen on top, which a phone shows alone (inbox.css). */
export type View =
  | "list"
  | "thread"
  | "file"
  | "decision"
  | "settings"
  | "decisions"
  | "whats-new";

/**
 * A pane that covers its list where the window has no room for both
 * (stack.ts). It takes the focus with it, and gives it back to its row: the
 * list is hidden under it, so focus left on the row clicked (or on the pane's
 * Back) would sit on something nobody can see.
 */
interface CoverPane {
  pane: View;
  list: View;
  /** The way back in its header, else its title. */
  back: readonly string[];
  /** Its list. */
  area: string;
  rowOf: (id: string) => string;
}

const THREAD_ROW = (id: string): string =>
  `.ib-listcol .ib-lbody [data-thread-id="${CSS.escape(id)}"]`;
const THREAD_TITLE = "section.ib-pane h2.ib-subject";

const COVERS = {
  thread: {
    pane: "thread",
    list: "list",
    back: ["section.ib-pane [data-stack-back]", THREAD_TITLE],
    area: ".ib-listcol",
    rowOf: THREAD_ROW,
  },
  decision: {
    pane: "decision",
    list: "decisions",
    back: ["section.ib-dpane [data-stack-back]"],
    area: ".ib-dpage",
    rowOf: (id) => `.ib-dpage [data-decision-id="${CSS.escape(id)}"]`,
  },
} satisfies Record<string, CoverPane>;

type Cover = keyof typeof COVERS;
const COVER_NAMES: readonly Cover[] = ["thread", "decision"];

type PerCover = Record<Cover, string | null>;
const NO_ROWS: PerCover = { thread: null, decision: null };

const idsIn = (body: HTMLElement): string[] =>
  [...body.querySelectorAll<HTMLElement>("[data-thread-id]")].map(
    (row) => row.dataset.threadId ?? ""
  );

/** The list row that last had focus, and the Decisions list's. */
const useFocusedRows = (): RefObject<PerCover> => {
  const focused = useRef<PerCover>({ ...NO_ROWS });
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // A row, or its hover action beside it (`.ib-rw[data-row]`).
      const row = target?.closest<HTMLElement>(
        ".ib-listcol [data-thread-id], .ib-listcol [data-row]"
      )?.dataset;
      const decision = target?.closest<HTMLElement>(
        ".ib-dpage [data-decision-id]"
      )?.dataset;
      focused.current = {
        thread: row?.threadId ?? row?.row ?? null,
        decision: decision?.decisionId ?? null,
      };
    };
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);
  return focused;
};

const focusBrought = (body: HTMLElement, before: readonly string[]) => {
  const rows = [...body.querySelectorAll<HTMLElement>("[data-thread-id]")];
  const brought = rows.find(
    (row) => !before.includes(row.dataset.threadId ?? "")
  );
  (brought ?? rows.at(0))?.focus({ preventScroll: true });
};
const focusSlot = (
  body: HTMLElement,
  before: readonly string[],
  gone: string
) => {
  const next = rowInSlot(before, gone, (id) => rowElement(body, id) !== null);
  const target = hasText(next)
    ? rowElement(body, next)
    : body.querySelector<HTMLElement>("button.ib-band");
  target?.focus({ preventScroll: true });
};
/**
 * The list on screen changed: play the slide when one was armed (settle.ts),
 * and, after a key, never leave focus on the page. A row that had focus and
 * left the rows on screen (for folded Quiet) hands it to the row now in its
 * slot. Show hands focus to the first row it brought in.
 */
const useListSlide = (
  shown: unknown,
  rootRef: RefObject<HTMLElement | null>,
  takeSlide: () => SettleSnapshot | null,
  focused: RefObject<PerCover>
) => {
  /** The rows on screen before the change, in order. */
  const order = useRef<string[]>([]);
  const focusAfterShow = useRef(false);
  useOnLayoutChange(shown, () => {
    const body = listBody(rootRef.current);
    const from = takeSlide();
    const before = from?.order ?? order.current;
    const shownAll = focusAfterShow.current;
    focusAfterShow.current = false;
    if (!body) {
      order.current = [];
      return;
    }
    if (from) {
      playSettle(body, from);
    }
    const gone = focused.current.thread;
    if (focusLost()) {
      if (shownAll) {
        focusBrought(body, before);
      } else if (lastWasKey() && hasText(gone) && !rowElement(body, gone)) {
        focusSlot(body, before, gone);
      }
    }
    order.current = idsIn(body);
  });
  /** Show's line goes away with the press: after a key, focus goes to the first row it brought in. */
  return () => {
    const body = listBody(rootRef.current);
    focusAfterShow.current = lastWasKey();
    order.current = body ? idsIn(body) : [];
  };
};

/** The element with focus is gone, or cannot be seen. */
const focusHidden = (active: Element | null): boolean =>
  !active ||
  focusLost() ||
  active.getClientRects().length === 0 ||
  getComputedStyle(active).visibility === "hidden";

interface ClosedFile {
  thread: string;
  name: string | null;
  label: string;
}

/** `‹ Inbox` closed the file beside a thread: focus on the thread's row, and what actually happened said. */
const landBeside = (
  root: HTMLElement | null,
  { thread, name, label }: ClosedFile,
  say: (text: string) => void
): void => {
  const covered = root?.dataset.stack?.split(" ").includes("thread") === true;
  if (covered) {
    // No room for the list beside the thread even without the sidebar: the thread covers it, as when stacked.
    focusFirst(COVERS.thread.back);
    say(`${name ?? "The file"} closed.`);
    return;
  }
  focusFirst([THREAD_ROW(thread), THREAD_TITLE]);
  say(`${label} list shown.${hasText(name) ? ` ${name} closed.` : ""}`);
};

export const useListFocus = ({
  route,
  view,
  stack,
  phone,
  shown,
  takeSlide,
  rootRef,
  say,
}: {
  route: Route;
  view: View;
  stack: Stack;
  phone: boolean;
  /** The list on screen. */
  shown: unknown;
  takeSlide: () => SettleSnapshot | null;
  rootRef: RefObject<HTMLElement | null>;
  say: (text: string) => void;
}) => {
  const focused = useFocusedRows();
  /** The row to return to on Back, where the window was stacked over it. */
  const returnTo = useRef<PerCover>({ ...NO_ROWS });
  const takeReturn = (cover: Cover): string | null => {
    const row = returnTo.current[cover];
    returnTo.current = { ...returnTo.current, [cover]: null };
    return row;
  };
  // `‹ Inbox` in the thread's header with a file beside it: the thread whose row takes focus once the file
  // has closed and the list is back (the list is not drawn while the file is open, so it waits for the view).
  const closedFile = useRef<ClosedFile | null>(null);

  const top = useMemo(
    () => ({
      view,
      thread: view === "thread" ? route.thread : null,
      decision: view === "decision" ? (route.decision ?? null) : null,
    }),
    [view, route.thread, route.decision]
  );
  const from = useRef({ view, ...NO_ROWS });
  useOnChange(top, (now) => {
    const before = from.current;
    from.current = now;
    if (before.view === now.view) {
      return;
    }
    const file = closedFile.current;
    closedFile.current = null;
    if (phone) {
      return;
    }
    if (
      file &&
      before.view === "file" &&
      now.view === "thread" &&
      now.thread === file.thread
    ) {
      // After the stack is measured for the new layout.
      requestAnimationFrame(() => {
        landBeside(rootRef.current, file, say);
      });
      return;
    }
    for (const name of COVER_NAMES) {
      const { pane, list, back, rowOf } = COVERS[name];
      const left = before[name];
      if (!stack[name]) {
        continue;
      }
      if (now.view === pane && before.view === list) {
        focusFirst(back);
      } else if (now.view === list && before.view === pane && hasText(left)) {
        // The row that had focus when the window stacked (below), else the pane's own row.
        focusFirst([rowOf(takeReturn(name) ?? left), rowOf(left)]);
      }
    }
  });

  // The window resized across the stacking width with a thread or a decision open. Into it: a list row that
  // had focus is now hidden under the pane (and redrawn), so focus would drop to the page; it goes to the
  // pane's `‹ Inbox` / `‹ Decisions` instead, and Back returns it to that row. Out of it: the pane's Back is
  // gone, so focus goes to the row the person came from, now beside the pane.
  const nowCovered = (name: Cover, active: Element | null, lost: boolean) => {
    const row = focused.current[name];
    if (hasText(row) && (lost || active?.closest(COVERS[name].area))) {
      returnTo.current = { ...returnTo.current, [name]: row };
      focusFirst(COVERS[name].back);
    }
  };
  const nowBeside = (name: Cover) => {
    const row = takeReturn(name) ?? route[name];
    if (hasText(row)) {
      focusFirst([COVERS[name].rowOf(row)]);
    }
  };
  const stacked = useRef({ thread: stack.thread, decision: stack.decision });
  useOnPairChange(stack.thread, stack.decision, (thread, decision) => {
    const was = stacked.current;
    const now = { thread, decision };
    stacked.current = now;
    const name = COVER_NAMES.find((c) => COVERS[c].pane === view);
    if (phone || !name || was[name] === now[name]) {
      return;
    }
    const active = document.activeElement;
    const lost = focusHidden(active);
    if (now[name]) {
      nowCovered(name, active, lost);
    } else if (lost) {
      nowBeside(name);
    }
  });

  return {
    beforeShow: useListSlide(shown, rootRef, takeSlide, focused),
    fileClosing: (file: ClosedFile) => {
      closedFile.current = file;
    },
  };
};
