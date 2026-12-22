/** The window's address: the URL hash read as a route, written, and left by the browser's Back where a pane covers its list. */

import { useEffect, useState } from "react";

import type { OpenFile } from "../components/use-thread-files";
import { backTo, pushScreen } from "../history";
import { isPhone } from "../phone";
import { parseSettingsHash, settingsHash } from "../settings-route";
import type { SettingsSection } from "../settings-route";
import { hasText, textOr } from "../values";

export interface Route {
  page: "inbox" | "settings" | "decisions" | "whats-new";
  /** The release whose notes the What's new page shows (`#whats-new=0.28.12`). */
  version?: string | null;
  project: string | null;
  thread: string | null;
  /** The decision open beside the Decisions list. */
  decision?: string | null;
  /** An attachment open beside the thread: `file=att_…`, `v=sent` for the version the agent sent, `at=` an annotation to show. */
  file?: OpenFile | null;
  /** The message whose guided review is open over the window (`#thread=…&guide=msg_…`). */
  guide?: string | null;
  /**
   * A message to land on (`#thread=…&msg=msg_…`, a search result): the thread
   * opens there, the message unfolded, centred, focused and ringed. Dropped
   * from the hash once landed, so a reload does not jump again.
   */
  msg?: string | null;
  /** Settings' section (`#settings/<section>`); null is `#settings` alone (settings-route.ts). */
  section?: SettingsSection | null;
  /** `#settings/devices/pair`: Pair a phone is open. */
  pair?: boolean;
}

export const routeOf = (fullHash: string): Route => {
  const hash = fullHash.replace(/^#/u, "");
  const settingsAt = parseSettingsHash(hash);
  if (settingsAt) {
    return {
      page: "settings",
      project: null,
      thread: null,
      section: settingsAt.section,
      pair: settingsAt.pair,
    };
  }
  const params = new URLSearchParams(hash);
  if (params.has("whats-new")) {
    return {
      page: "whats-new",
      project: null,
      thread: null,
      version: params.get("whats-new"),
    };
  }
  if (params.has("decisions")) {
    return {
      page: "decisions",
      project: textOr(params.get("decisions"), null),
      thread: null,
      decision: params.get("decision"),
    };
  }
  const thread = params.get("thread");
  const fileId = hasText(thread) ? params.get("file") : null;
  return {
    page: "inbox",
    project: params.get("project"),
    thread,
    file: hasText(fileId)
      ? {
          id: fileId,
          version: params.get("v") === "sent" ? "sent" : "current",
          focus: params.get("at"),
        }
      : null,
    guide: hasText(thread) ? params.get("guide") : null,
    msg: hasText(thread) ? params.get("msg") : null,
  };
};

const readRoute = (): Route => routeOf(window.location.hash);

/** The route's hash, `#thread=…` (empty for the list at rest). */
export const hashOf = (route: Route): string => {
  let hash = "";
  if (route.page === "settings") {
    hash = settingsHash({
      section: route.section ?? null,
      ...(route.pair === undefined ? {} : { pair: route.pair }),
    });
  } else if (route.page === "whats-new") {
    hash = new URLSearchParams({ "whats-new": route.version ?? "" }).toString();
  } else if (route.page === "decisions") {
    const params = new URLSearchParams();
    params.set("decisions", route.project ?? "");
    if (hasText(route.decision)) {
      params.set("decision", route.decision);
    }
    hash = params.toString();
  } else {
    const params = new URLSearchParams();
    if (hasText(route.project)) {
      params.set("project", route.project);
    }
    if (hasText(route.thread)) {
      params.set("thread", route.thread);
    }
    if (hasText(route.thread) && hasText(route.msg)) {
      params.set("msg", route.msg);
    }
    if (hasText(route.thread) && route.file) {
      params.set("file", route.file.id);
      if (route.file.version === "sent") {
        params.set("v", "sent");
      }
      if (hasText(route.file.focus)) {
        params.set("at", route.file.focus);
      }
    }
    if (hasText(route.thread) && hasText(route.guide)) {
      params.set("guide", route.guide);
    }
    hash = params.toString();
  }
  return hash ? `#${hash}` : "";
};

/** The hash the page shows now, in hashOf's spelling (`#` alone reads as none). */
const currentHash = (): string =>
  window.location.hash === "#" ? "" : window.location.hash;

/**
 * Write the route to the hash. `replace` swaps the current history entry
 * instead of adding one: stepping between a thread's attachments, so one
 * Back returns to the thread rather than through every file. The entry keeps
 * its state (the screen it was opened from, history.ts), so that Back is still
 * the browser's Back on a phone.
 */
export const writeRoute = (
  route: Route,
  options: { replace?: boolean } = {}
): void => {
  const hash = hashOf(route);
  const next = hash || window.location.pathname + window.location.search;
  if (options.replace === true) {
    if (hash !== currentHash()) {
      window.history.replaceState(window.history.state, "", next);
    }
  } else {
    // Each entry remembers the one it was opened from, so a phone's way back can be the browser's own Back (closeTo).
    pushScreen(hash, currentHash(), next);
  }
  window.dispatchEvent(new HashChangeEvent("hashchange"));
};

/** A `msg=` with no thread to land in (a hand-edited or truncated link) leaves the address bar; the route already ignores it. */
const stripStrayMsg = (): void => {
  const params = new URLSearchParams(window.location.hash.replace(/^#/u, ""));
  if (!params.has("msg") || hasText(params.get("thread"))) {
    return;
  }
  const hash = hashOf(readRoute());
  window.history.replaceState(
    window.history.state,
    "",
    hash || window.location.pathname + window.location.search
  );
};

/**
 * Which panes cover their list now (a window too narrow for both, stack.ts),
 * kept in step by the window. Closing a covering thread back to the list, or a
 * covering decision back to the Decisions list, is then the browser's Back, as
 * on a phone, so an iPad's swipe back and `‹ Inbox` / `‹ Decisions` agree.
 * Every other close, and every close beside the list, stays a new entry, as on
 * a desktop.
 */
const covering = { thread: false, decision: false };

export const coverList = (now: {
  thread: boolean;
  decision: boolean;
}): void => {
  covering.thread = now.thread;
  covering.decision = now.decision;
};

const leavesCoveringPane = (route: Route): boolean => {
  const from = readRoute();
  if (covering.thread && route.page === "inbox" && !hasText(route.thread)) {
    return (
      from.page === "inbox" &&
      hasText(from.thread) &&
      !from.file &&
      !hasText(from.guide)
    );
  }
  if (
    covering.decision &&
    route.page === "decisions" &&
    !hasText(route.decision)
  ) {
    return from.page === "decisions" && hasText(from.decision);
  }
  return false;
};

/**
 * Leave the screen on top for the one under it (a thread for the list, a
 * file for its thread). On a phone that is the browser's Back when this
 * screen was opened from there (history.ts), so the swipe back and the Back
 * button agree. On a desktop, and for a screen reached any other way, it is
 * a new entry, so the browser's Back reopens what was just closed.
 */
export const closeTo = (route: Route): void => {
  if (!((isPhone() || leavesCoveringPane(route)) && backTo(hashOf(route)))) {
    writeRoute(route);
  }
};

/** The thread covers the list (a phone, a stacked window): the list is out of sight while a thread is open. */
export const listCovered = (): boolean => isPhone() || covering.thread;

/** The list at rest: every project, nothing open. */
export const INBOX: Route = { page: "inbox", project: null, thread: null };

/** The hash as a route, followed. */
export const useRoute = (): Route => {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const onHash = () => {
      stripStrayMsg();
      setRoute(readRoute());
    };
    stripStrayMsg();
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);
  return route;
};
