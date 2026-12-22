/** What the person does to a thread from the window: Mark read, Archive, Unarchive, their one toast with its Undo, and the E and Z keys. */

import type {
  InboxListRow,
  InboxQuestion,
} from "@plannotator/core/inbox-types";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import { inboxApi } from "../api";
import type { InboxToastModel } from "../components/toast";
import { canToggleRead, MARK_READ_UNDO_MS, markReadToast } from "../mark-read";
import { errorWords, hasText } from "../values";
import { isTextField, keyboardFocused } from "./input";
import { closeTo, INBOX, writeRoute } from "./route";
import type { Route } from "./route";
import type { HeldListState } from "./use-held-list";
import type { OpenThreadState } from "./use-open-thread";

/** The window's live region: what was said last, and saying something (again, even when it repeats). */
export const useSaid = () => {
  const [said, setSaid] = useState("");
  const say = useCallback((text: string) => {
    setSaid("");
    setTimeout(() => {
      setSaid(text);
    }, 30);
  }, []);
  return { said, say };
};

/** The window's one toast (Mark read, Archive) with its Undo: a new one replaces the last, so two never stack. */
export const useToast = (say: (text: string) => void) => {
  const [toast, setToast] = useState<InboxToastModel | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTimer = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
    }
    timer.current = null;
  }, []);
  useEffect(() => stopTimer, [stopTimer]);
  const dismissToast = useCallback(() => {
    stopTimer();
    setToast(null);
  }, [stopTimer]);
  const showToast = (
    next: Omit<InboxToastModel, "id">,
    ms = MARK_READ_UNDO_MS
  ) => {
    stopTimer();
    setToast({ ...next, id: Date.now() });
    say(next.text);
    timer.current = setTimeout(() => {
      timer.current = null;
      setToast(null);
    }, ms);
  };
  return { toast, showToast, dismissToast };
};

export type ToastState = ReturnType<typeof useToast>;

export const useThreadActions = ({
  routeRef,
  list: { refreshList, rowOf, showArchived },
  open: { refreshThread, patchQuestions: patchOpen },
  toasts: { showToast, dismissToast },
  say,
}: {
  routeRef: RefObject<Route>;
  list: HeldListState;
  open: OpenThreadState;
  toasts: ToastState;
  say: (text: string) => void;
}) => {
  /** The thread whose reply box opens once it is on screen (the warning toast's Reply). */
  const [replyFor, setReplyFor] = useState<string | null>(null);

  const patchQuestions = (messageId: string, questions: InboxQuestion[]) => {
    patchOpen(messageId, questions);
    // While a thread is open the person's own writes never reorder the list
    // (owner ruling 2026-10-11): each row shows its new state in place, and
    // the list catches up when the thread closes (settle.ts).
    void refreshList(!hasText(routeRef.current.thread), true);
  };
  const afterWrite = async () => {
    const open = routeRef.current.thread;
    if (hasText(open)) {
      await refreshThread(open);
    }
    await refreshList(!hasText(open), true);
  };
  /** The request, and whether it went; a refusal is said in the toast. */
  const went = async (request: Promise<unknown>): Promise<boolean> => {
    try {
      await request;
      return true;
    } catch (error) {
      showToast({
        text: errorWords(error, "The thread did not change."),
        warn: true,
      });
      return false;
    }
  };

  /**
   * Mark read, or move it back (the pressed button, `E` again, Undo). The
   * thread leaves the top for Quiet with its waiting questions closed; Undo
   * reopens them as they were. An agent stopped or held up on it makes the
   * toast a warning with Reply.
   */
  const markRead = async (threadId: string, read: boolean) => {
    const before = rowOf(threadId);
    // With a thread open the list holds still: the row moves to Quiet when the list next settles.
    const deferred = routeRef.current.thread !== null;
    if (!(await went(inboxApi.markRead(threadId, read)))) {
      return;
    }
    await afterWrite();
    if (!read) {
      dismissToast();
      // With a thread open the row has not left its place, so it has nowhere to come back from yet.
      say(deferred ? "Moved back." : "Moved back to the top.");
      return;
    }
    if (!before) {
      return;
    }
    const undoAndReply = async () => {
      await markRead(threadId, false);
      if (routeRef.current.thread !== threadId) {
        writeRoute({
          ...INBOX,
          project: routeRef.current.project,
          thread: threadId,
        });
      }
      setReplyFor(threadId);
    };
    const closed = before.questions.open + before.questions.picked;
    // The toast's own words (Quiet or Archived, moved or still to move).
    const copy = markReadToast(before, closed, deferred);
    showToast({
      ...copy,
      onUndo: () => {
        void markRead(threadId, false);
      },
      ...(copy.warn
        ? {
            onReply: () => {
              void undoAndReply();
            },
          }
        : {}),
    });
  };

  /** Archive (the MCP's resolve) or Unarchive, with Undo. */
  const archive = async (threadId: string, rootId: string, next: boolean) => {
    if (!(await went(inboxApi.resolve(rootId, next)))) {
      return;
    }
    // The list leaves archived threads out (Settings lists them). While the
    // thread is open its row stays where it is, shown archived; it goes when
    // the person leaves the thread.
    if (next && routeRef.current.thread === threadId) {
      showArchived(threadId);
    }
    await afterWrite();
    if (next) {
      showToast({
        text: "Archived. The next message starts a new thread.",
        short: "Archived.",
        onUndo: () => {
          void archive(threadId, rootId, false);
        },
      });
      say("Archived.");
    } else {
      dismissToast();
      say("Unarchived.");
    }
  };

  /**
   * Settings' Unarchive: the thread goes back to the list, in whatever
   * section its state puts it, and opens there (owner ruling 2026-10-12).
   */
  const unarchiveFromSettings = async (row: InboxListRow): Promise<boolean> => {
    const { thread_id: threadId } = row;
    if (!(await went(inboxApi.resolve(threadId, false)))) {
      return false;
    }
    writeRoute({ ...INBOX, thread: threadId });
    await refreshList(true);
    showToast({
      text: `Moved back to your Inbox: “${row.subject ?? "The thread"}”.`,
      short: "Unarchived.",
      onUndo: () => {
        void archive(threadId, threadId, true);
      },
    });
    return true;
  };

  return {
    replyFor,
    replyOpened: () => {
      setReplyFor(null);
    },
    patchQuestions,
    afterWrite,
    markRead,
    archive,
    unarchiveFromSettings,
  };
};

export type ThreadActions = ReturnType<typeof useThreadActions>;

/** A field that takes typing, or a surface with keys of its own. */
const ownsKeys = (target: HTMLElement): boolean =>
  target.isContentEditable ||
  target.tagName === "TEXTAREA" ||
  target.tagName === "SELECT" ||
  (target instanceof HTMLInputElement &&
    target.type !== "radio" &&
    target.type !== "checkbox") ||
  target.closest(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], iframe, .ib-view, [data-step-guard]'
  ) !== null;

const isPlainPress = (event: KeyboardEvent): boolean =>
  !(
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.defaultPrevented ||
    event.repeat
  );

/** Files and editors handle Escape themselves. A guide closes before its thread. */
const closeOnEscape = (route: Route, event: KeyboardEvent): void => {
  if (
    !hasText(route.thread) ||
    route.file ||
    event.defaultPrevented ||
    isTextField(event.target instanceof Element ? event.target : null)
  ) {
    return;
  }
  closeTo(
    hasText(route.guide)
      ? { ...route, guide: null }
      : { ...route, thread: null }
  );
};

/** The list row the keyboard is on; one that merely holds focus (clicked, or put there after a mouse close) does not count. */
const rowUnderKeys = (target: HTMLElement | null): string | null => {
  const row = target?.closest<HTMLElement>(".ib-listcol [data-row]") ?? null;
  return row && target && keyboardFocused(target)
    ? (row.dataset.row ?? null)
    : null;
};

/**
 * E marks the open thread (or the focused row) read, and again moves it back;
 * Z undoes while the toast is up. Never while typing, never with a modifier
 * (so the reply box keeps its own ⌘Z). An open file (its viewer, the stepping
 * bar, the guard row) and a guided review own the keyboard: E and Z stand
 * down there, and while a one-time dialog is up.
 */
export const useThreadKeys = ({
  route,
  openThreadId,
  toast,
  standDown,
  rowOf,
  markRead,
}: {
  route: Route;
  /** The open thread, once it has loaded. */
  openThreadId: string | null;
  toast: InboxToastModel | null;
  standDown: boolean;
  rowOf: HeldListState["rowOf"];
  markRead: ThreadActions["markRead"];
}): void => {
  const undo = (event: KeyboardEvent) => {
    if (toast?.onUndo) {
      event.preventDefault();
      toast.onUndo();
    }
  };
  const toggleRead = (event: KeyboardEvent, target: HTMLElement | null) => {
    if (route.page !== "inbox") {
      return;
    }
    // The row the keyboard is on wins over the thread open beside the list.
    const threadId =
      rowUnderKeys(target) ??
      (openThreadId === route.thread ? openThreadId : null);
    const row = hasText(threadId) ? rowOf(threadId) : undefined;
    if (row && canToggleRead(row)) {
      event.preventDefault();
      void markRead(row.thread_id, !hasText(row.read_at));
    }
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape") {
      closeOnEscape(route, event);
      return;
    }
    const key = event.key.toLowerCase();
    if (
      (key !== "e" && key !== "z") ||
      !isPlainPress(event) ||
      standDown ||
      hasText(route.guide)
    ) {
      return;
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target && ownsKeys(target)) {
      return;
    }
    // With a file open beside the thread, only a key aimed at the thread or the list counts.
    if (route.file && !target?.closest("section.ib-pane, .ib-listcol")) {
      return;
    }
    if (key === "z") {
      undo(event);
    } else {
      toggleRead(event, target);
    }
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      onKey(event);
    };
    window.addEventListener("keydown", listen);
    return () => {
      window.removeEventListener("keydown", listen);
    };
  }, []);
};
