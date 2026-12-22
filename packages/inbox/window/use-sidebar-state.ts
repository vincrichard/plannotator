/** The docked sidebar: open as the person left it, away while Settings is open, and held closed where a file's way back needs its room. */

import { storage } from "@plannotator/ui/utils/storage";
import { useEffect, useEffectEvent, useState } from "react";
import type { RefObject } from "react";

import { noCleanup, useOnPairChange } from "../lifecycle";
import { LIST_MIN_WIDTH, THREAD_BESIDE_FILE_WIDTH } from "../stack";
import { hasText } from "../values";
import type { Route } from "./route";

const SIDEBAR_OPEN_COOKIE = "plannotator-inbox-sidebar-open";
/** The list and the thread beside each other. */
const ROOM = LIST_MIN_WIDTH + THREAD_BESIDE_FILE_WIDTH;

const widthsOf = (root: HTMLElement): { window: number; sidebar: number } => ({
  window: root.getBoundingClientRect().width,
  sidebar:
    root.querySelector(".ib-sb-inner")?.getBoundingClientRect().width ?? 0,
});

export const useSidebarState = (
  route: Route,
  rootRef: RefObject<HTMLElement | null>
) => {
  // Open or closed as the person left it (⌘B or the toggle): a cookie of the Inbox's own, open when absent.
  const [open, setOpen] = useState(
    () => storage.getItem(SIDEBAR_OPEN_COOKIE) !== "false"
  );
  // `‹ Inbox` from a file beside the thread in a window with room for the list and the thread but not for
  // the sidebar too (about 920 to 1050 px): the sidebar stays closed on screen so the list shows beside the
  // thread, as the open file kept it, without writing the person's choice. It comes back once there is room,
  // when the thread closes, or when the person opens it.
  const [held, setHeld] = useState(false);
  const giveBack = () => {
    if (!held) {
      return;
    }
    if (route.page !== "inbox" || !hasText(route.thread)) {
      setHeld(false);
      return;
    }
    const widths = rootRef.current && widthsOf(rootRef.current);
    if (widths && widths.window - widths.sidebar >= ROOM) {
      setHeld(false);
    }
  };
  useOnPairChange(held, route, giveBack);
  const onResize = useEffectEvent(giveBack);
  useEffect(() => {
    if (!held) {
      return noCleanup;
    }
    const listen = () => {
      onResize();
    };
    window.addEventListener("resize", listen);
    return () => {
      window.removeEventListener("resize", listen);
    };
  }, [held]);

  // Settings is a focused page (design of record inbox-settings-tabs): the sidebar slides away while it
  // is open and comes back on leaving, without writing the person's stored choice. ⌘B there opens it
  // for this visit only.
  const inSettings = route.page === "settings";
  const [settingsOpen, setSettingsOpen] = useState(false);
  if (!inSettings && settingsOpen) {
    setSettingsOpen(false);
  }
  return {
    open,
    held,
    /** Drawn open now, unless a file takes its room. */
    shown: inSettings ? settingsOpen : open && !held,
    change: (next: boolean) => {
      if (inSettings) {
        setSettingsOpen(next);
        return;
      }
      setHeld(false);
      setOpen(next);
      storage.setItem(SIDEBAR_OPEN_COOKIE, String(next));
    },
    /** A file beside the thread closes: keep the sidebar away when the list would not fit beside it. */
    holdForList: () => {
      const widths = open && rootRef.current ? widthsOf(rootRef.current) : null;
      if (
        widths &&
        widths.window >= ROOM &&
        widths.window - widths.sidebar < ROOM
      ) {
        setHeld(true);
      }
    },
  };
};

export type SidebarState = ReturnType<typeof useSidebarState>;
