/** Everything the Inbox window keeps and does, over the screens it draws (screens.tsx, dialogs.tsx). */

import type { InboxListRow } from "@plannotator/core/inbox-types";
import { useEffect, useMemo, useState } from "react";
import type { RefObject } from "react";

import { inboxApi } from "../api";
import type { ConnectContext } from "../harnesses";
import { filterSections, waitingCount } from "../held";
import {
  noCleanup,
  useLatest,
  useLoadOn,
  useOnChange,
  useOnLayoutChange,
} from "../lifecycle";
import { useInboxNotifications } from "../notify";
import { trackKeyboard, usePhone } from "../phone";
import { useInboxSound } from "../sound";
import { useStack } from "../stack";
import { hasText } from "../values";
import {
  coverList,
  hashOf,
  INBOX,
  routeOf,
  useRoute,
  writeRoute,
} from "./route";
import type { Route } from "./route";
import { useDecisions } from "./use-decisions";
import { useFeed } from "./use-feed";
import { useHeldList } from "./use-held-list";
import type { HeldListState } from "./use-held-list";
import { useAgents, useIntros } from "./use-intros";
import { useListFocus } from "./use-list-focus";
import type { View } from "./use-list-focus";
import {
  useOpening,
  useOpenThread,
  useSeenOnSightLooks,
} from "./use-open-thread";
import type { OpenThreadState } from "./use-open-thread";
import { useSearch } from "./use-search";
import { useSettingsModel } from "./use-settings-model";
import type { SettingsState } from "./use-settings-model";
import { useSidebarState } from "./use-sidebar-state";
import {
  useSaid,
  useThreadActions,
  useThreadKeys,
  useToast,
} from "./use-thread-actions";
import { useRelease, useUpdates } from "./use-updates";

const platformOf = (): ConnectContext["platform"] => {
  const p = `${navigator.platform} ${navigator.userAgent}`.toLowerCase();
  if (p.includes("win")) {
    return "windows";
  }
  if (p.includes("mac")) {
    return "mac";
  }
  return "linux";
};

/** The question sound and the browser notifications, over the settings they share. */
const useAttention = (
  { settings, patch }: SettingsState,
  refreshList: HeldListState["refreshList"]
) => {
  const sound = useInboxSound({
    settings: settings?.sound,
    onSettings: (next) => {
      patch({ sound: next });
    },
  });
  const notifications = useInboxNotifications({
    settings: settings?.notifications ?? null,
    // New questions ring the doorbell on their own rules (sound.ts), whatever notifications say.
    onQuestions: sound.questionsArrived,
    // Silent only when the bell can ring: on, and armed by a click in this tab.
    silent: () => sound.settings.enabled && sound.armed,
    onSettings: (next) => {
      patch({ notifications: next });
    },
    // A click on a notification: the thread opens, and the list on screen catches up, even with a
    // thread open. The one exception to "the list holds still while a thread is open" (settle.ts):
    // the person was away, and the thread notified may not be on screen at all.
    openThread: (threadId) => {
      writeRoute({ ...INBOX, thread: threadId });
      void refreshList(true);
    },
    // A click on a burst's notice: the list at rest, as it now is.
    openList: () => {
      writeRoute(INBOX);
      void refreshList(true);
    },
  });
  return { sound, notifications };
};

/**
 * The screen on top, which a phone shows alone (inbox.css): the list, a
 * thread, a file, a decision. A thread is on top once it has loaded, so a
 * phone keeps the list until there is a thread to show.
 */
const viewOf = (route: Route, loadedThread: string | null): View => {
  if (route.page === "decisions") {
    return hasText(route.decision) ? "decision" : "decisions";
  }
  if (route.page !== "inbox") {
    return route.page;
  }
  if (!hasText(route.thread)) {
    return "list";
  }
  if (route.file) {
    return "file";
  }
  return loadedThread === route.thread ? "thread" : "list";
};

const DEPTHS: Partial<Record<View, number>> = {
  file: 2,
  thread: 1,
  decision: 1,
};
const depthOf = (view: View): number => DEPTHS[view] ?? 0;

/**
 * A screen pushed over a shallower one slides in on a phone (inbox.css
 * `data-enter`); one uncovered by closing what was over it (a file back to
 * its thread) does not slide again.
 */
const useEntrance = (view: View): View | null => {
  const [last, setLast] = useState<{ view: View; entered: View | null }>({
    view,
    entered: null,
  });
  if (last.view !== view) {
    setLast({
      view,
      entered: depthOf(view) > depthOf(last.view) ? view : null,
    });
  }
  return last.entered;
};

/**
 * "← Inbox" returns to where the person was before Settings: the last hash
 * that was not a Settings page, so moving between sections never changes
 * where Back goes (Workspaces' BackLink).
 */
const useSettingsReturn = (route: Route): (() => void) => {
  const [before, setBefore] = useState("");
  const hash = route.page === "settings" ? before : hashOf(route);
  if (hash !== before) {
    setBefore(hash);
  }
  return () => {
    writeRoute(routeOf(before));
  };
};

/** Settings' Archived count in its nav: read while Settings is open, again whenever the store moves. */
const useArchivedTotal = (
  inSettings: boolean,
  storeCursor: number | null
): number | null => {
  const [total, setTotal] = useState<number | null>(null);
  const key = useMemo(
    () => ({ inSettings, storeCursor }),
    [inSettings, storeCursor]
  );
  useLoadOn(key, async (_key, isCurrent) => {
    if (!inSettings) {
      return;
    }
    try {
      const model = await inboxApi.archived({ limit: 1 });
      if (isCurrent()) {
        setTotal(model.total);
      }
    } catch {
      // The nav shows no count.
    }
  });
  return total;
};

/** The open thread's row: the list's, else its own read's (an archived thread is not in the list). */
const openRowOf = (
  { thread, row }: OpenThreadState,
  { latest }: HeldListState
): InboxListRow | null => {
  if (!thread) {
    return null;
  }
  const listed = latest?.sections
    .flatMap((section) => section.threads)
    .find((r) => r.thread_id === thread.thread_id);
  return listed ?? (row?.thread_id === thread.thread_id ? row : null);
};

/** What the screens read off the list as last read. */
const useProjects = (route: Route, { latest, shown }: HeldListState) => {
  const projects = useMemo(() => latest?.projects ?? [], [latest?.projects]);
  const sections = useMemo(() => latest?.sections ?? [], [latest?.sections]);
  const counts = useMemo(
    () => new Map(projects.map((p) => [p.id, waitingCount(sections, p.id)])),
    [projects, sections]
  );
  return {
    projects,
    counts,
    waiting: waitingCount(sections),
    /** The project the list is filtered to. */
    filter:
      route.page === "inbox" && hasText(route.project)
        ? (projects.find((p) => p.id === route.project) ?? null)
        : null,
    /** The rows on screen, in that project. */
    onScreen: shown && filterSections(shown, route.project),
  };
};

/** Settings' Delete thread / Delete project: the store, its blobs and the size read again. */
const deletions = (
  { setError, refresh }: SettingsState,
  refreshList: HeldListState["refreshList"]
) => {
  const run = async (request: Promise<unknown>, otherwise: string) => {
    setError(null);
    try {
      await request;
    } catch (error) {
      setError(error instanceof Error ? error.message : otherwise);
    }
    await Promise.all([refresh(), refreshList(true)]);
  };
  return {
    deleteThread: async (threadId: string) => {
      await run(inboxApi.deleteThread(threadId), "The thread was not deleted.");
    },
    deleteProject: async (projectId: string) => {
      await run(
        inboxApi.deleteProject(projectId),
        "The project was not deleted."
      );
    },
  };
};

export const useInboxWindow = (rootRef: RefObject<HTMLElement | null>) => {
  const route = useRoute();
  const routeRef = useLatest(route);
  const inSettings = route.page === "settings";
  const settings = useSettingsModel();
  const release = useRelease();
  const sidebar = useSidebarState(route, rootRef);
  const list = useHeldList({
    route,
    rootRef,
    sidebarHeld: sidebar.held,
    onRead: release.onRead,
  });
  const { latest, refreshList } = list;
  const { sound, notifications } = useAttention(settings, refreshList);
  const search = useSearch(routeRef);
  const { said, say } = useSaid();
  const agents = useAgents(inSettings && route.section === "agents");
  const open = useOpenThread(route.thread, routeRef);
  const decisions = useDecisions(route, latest);
  useFeed({
    routeRef,
    list,
    open,
    settings,
    decisions,
    notifications,
    release,
  });
  useOpening(route.thread, open, list);
  const seenOnSight = useSeenOnSightLooks(open, refreshList);
  const updates = useUpdates({
    route,
    release,
    settings,
    serverSession: latest?.serverSession,
    refreshList,
  });
  useOnChange(inSettings, (now) => {
    if (now) {
      void settings.refresh();
      void updates.loadDetails();
    }
  });
  const archivedTotal = useArchivedTotal(inSettings, latest?.cursor ?? null);
  const leaveSettings = useSettingsReturn(route);
  const updating = updates.dialog !== null || updates.restarting;
  const intros = useIntros({
    settings,
    agents,
    loaded: latest !== null,
    updating,
    inSettings,
  });

  // A phone shows one screen at a time (phone.ts, inbox.css), and its keyboard shrinks the window.
  const phone = usePhone();
  useEffect(() => (phone ? trackKeyboard() : noCleanup), [phone]);
  // A window too narrow for two panes (an iPad in portrait, a narrow desktop window): the pane on top covers the one under it (stack.ts).
  const stack = useStack(rootRef, phone, [
    hashOf(route),
    sidebar.open,
    sidebar.held,
  ]);
  useOnLayoutChange(stack, coverList);

  const toasts = useToast(say);
  const actions = useThreadActions({ routeRef, list, open, toasts, say });
  const loadedThread = open.thread?.thread_id ?? null;
  useThreadKeys({
    route,
    openThreadId: loadedThread,
    toast: toasts.toast,
    standDown: intros.open,
    rowOf: list.rowOf,
    markRead: actions.markRead,
  });
  const view = viewOf(route, loadedThread);
  const focus = useListFocus({
    route,
    view,
    stack,
    phone,
    shown: list.shown,
    takeSlide: list.takeSlide,
    rootRef,
    say,
  });
  const context: ConnectContext | null = settings.settings
    ? {
        command: settings.settings.mcp_command,
        mcpUrl: settings.settings.mcp_url,
        platform: platformOf(),
      }
    : null;
  return {
    route,
    routeRef,
    view,
    entered: useEntrance(view),
    phone,
    stack,
    sidebar,
    settings,
    context,
    archivedTotal,
    leaveSettings,
    ...deletions(settings, refreshList),
    updates,
    sound,
    notifications,
    intros,
    agents,
    list,
    projects: useProjects(route, list),
    open: { ...open, seenOnSight, listRow: openRowOf(open, list) },
    decisions,
    actions,
    toasts,
    search,
    focus,
    said,
  };
};

export type InboxWindow = ReturnType<typeof useInboxWindow>;
