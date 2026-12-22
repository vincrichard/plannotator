/**
 * Search (the approved "inbox-search" design): the palette's code loads on
 * the first open and stays mounted after. It opens from the sidebar's Search
 * entry (and a phone's list header), and with ⌘K / Ctrl+K.
 */

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";

import type { SearchLanding } from "../components/search-host";
import { onOpenSearchKey } from "../search/search-shortcut";
import { hasText } from "../values";
import { focusFirst } from "./input";
import { routeOf, writeRoute } from "./route";
import type { Route } from "./route";

/** The route is this thread with nothing beside or over it. */
const isBareThread = (route: Route, threadId: string | null): boolean =>
  route.page === "inbox" &&
  hasText(route.thread) &&
  route.thread === threadId &&
  !route.file &&
  !hasText(route.guide);

export const useSearch = (routeRef: RefObject<Route>) => {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  /** The landing a search result asked for: the query's words to highlight in that message, a question's card to focus. */
  const [landing, setLanding] = useState<SearchLanding | null>(null);
  const openSearch = (from?: HTMLElement | null) => {
    opener.current =
      from ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setMounted(true);
    setOpen(true);
  };
  // ⌘K / Ctrl+K opens search: the Inbox's one shortcut, an owner exception (approval amendment 2026-10-14;
  // search/search-shortcut.ts). Capture phase, so it also reaches the open palette, whose keys stop at its dialog.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    onOpenSearchKey(event, openSearch);
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      onKey(event);
    };
    window.addEventListener("keydown", listen, true);
    return () => {
      window.removeEventListener("keydown", listen, true);
    };
  }, []);
  const closeSearch = (reason: "dismissed" | "opened") => {
    setOpen(false);
    if (reason !== "dismissed") {
      return;
    }
    // Focus back to what opened it, else the Search entry on screen (a phone's sheet has closed).
    const from = opener.current;
    opener.current = null;
    requestAnimationFrame(() => {
      if (from?.isConnected === true && from.getClientRects().length > 0) {
        from.focus();
      } else {
        focusFirst(["[data-open-search]"]);
      }
    });
  };
  const openResult = (hash: string, land: SearchLanding | null) => {
    setLanding(land);
    const now = routeRef.current;
    const found = routeOf(hash);
    // As a row click does (openRow): searched from a project's list, the list stays that project's.
    const next =
      now.page === "inbox" && found.page === "inbox" && hasText(found.thread)
        ? { ...found, project: now.project }
        : found;
    // Landing in the thread already open (nothing beside it) replaces the entry: once `msg=` drops,
    // a new one would equal the last and the first Back would do nothing.
    // Otherwise a new history entry: Back returns to where the search started (on a phone, the list).
    writeRoute(next, isBareThread(now, next.thread) ? { replace: true } : {});
  };
  return {
    mounted,
    open,
    openSearch,
    closeSearch,
    landing,
    openResult,
    /** The thread landed on the message `msg=` named: drop it from the hash, so a reload does not jump again. */
    handleLanded: () => {
      setLanding(null);
      if (hasText(routeRef.current.msg)) {
        writeRoute({ ...routeRef.current, msg: null }, { replace: true });
      }
    },
  };
};

export type SearchState = ReturnType<typeof useSearch>;
