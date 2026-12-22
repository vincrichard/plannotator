/**
 * Browser notifications from the open Inbox page (record 6.x; owner Q8: the
 * page first on every platform, the Mac helper later).
 *
 * An item is a new question in an agent's message (a `Stopped:` line, a
 * `Holds up:` line or any other question); news never notifies. Every Inbox
 * notification shares one tag, so the browser shows one at a time. While the
 * tab is away, the page keeps the threads it notified about: with one, the
 * banner names the project, the agent and the subject, and a click opens that
 * thread; with more, a burst becomes one notice, "3 waiting in 2 projects",
 * and a click opens the list. The set clears when the tab comes to the front,
 * where nothing is raised: the "N new" notice and the counts are enough.
 *
 * The settings live on the Inbox server (config.json), not in localStorage:
 * the permission is per origin and the Inbox can move to another port, so
 * "Not now" and "on" must not depend on the origin.
 */

import type {
  InboxAuthor,
  InboxSectionId,
  InboxListRow,
} from "@plannotator/core/inbox-types";
import { useCallback, useEffect, useRef, useState } from "react";

import { inboxApi } from "./api";
import type { InboxEvent, ListModel, NotificationSettings } from "./api";
import { agentName, plural } from "./format";
import { noCleanup, useLatest } from "./lifecycle";
import { pageInFront } from "./sound";
import { hasText } from "./values";

/** The one tag every Inbox notification carries: a new one replaces the last. */
export const NOTIFICATION_TAG = "plannotator-inbox";

/**
 * `renotify` is in the Notifications API but not in TypeScript's DOM lib
 * (5.8), so the options type is widened here rather than cast.
 */
export interface InboxNotificationOptions extends NotificationOptions {
  renotify?: boolean;
}

/**
 * The options every Inbox notification is raised with. One tag keeps one
 * notice at a time; `renotify` makes the replacement alert again. Without it
 * Chrome swaps the content of a notice that still carries the tag (one macOS
 * never displayed, say) with no banner and no sound, so a new question would
 * arrive silently.
 */
export const inboxNotificationOptions = (
  text: { body: string },
  options: { silent?: boolean } = {}
): InboxNotificationOptions => {
  const base: InboxNotificationOptions = {
    body: text.body,
    tag: NOTIFICATION_TAG,
    renotify: true,
  };
  // The Inbox's own sound is on (sound.ts): the system's chime (Windows, Linux) would make it two.
  return options.silent === true ? { ...base, silent: true } : base;
};

/** One thread's banner (record 6.2): "billing-svc: Claude Code stopped on you", then the subject. */
export const threadNotificationText = (input: {
  project: string;
  agent: string;
  subject: string;
  section: InboxSectionId | null;
}): {
  title: string;
  body: string;
} => {
  const what =
    input.section === "stopped" ? "stopped on you" : "is waiting on you";
  return {
    title: `${input.project}: ${input.agent} ${what}`,
    body: input.subject,
  };
};

/** A burst (record 6.2): "3 waiting in 2 projects", or "2 waiting in billing-svc"; the body names the projects. */
export const burstNotificationText = (
  projects: readonly string[]
): {
  title: string;
  body: string;
} => {
  const distinct = [...new Set(projects)];
  const where =
    distinct.length === 1 ? distinct[0] : plural(distinct.length, "project");
  return {
    title: `${projects.length} waiting in ${where}`,
    body: distinct.join(", "),
  };
};

export type AskKind = "ask" | "moved";

/**
 * Which one-time line the list shows, if any: the ask, or, when the person
 * turned notifications on at another origin (the Inbox moved port), "The
 * Inbox moved to a new address". Never once they said "Not now", turned
 * notifications off, or the browser already decided.
 */
export const askKind = (
  settings: NotificationSettings,
  permission: NotificationPermission,
  origin: string
): AskKind | null => {
  if (permission !== "default" || !settings.enabled || settings.dismissed) {
    return null;
  }
  return hasText(settings.allowed_origin) &&
    settings.allowed_origin !== origin &&
    sameHost(settings.allowed_origin, origin)
    ? "moved"
    : "ask";
};

const loopback = (host: string): boolean =>
  host === "localhost" || host === "[::1]" || host.startsWith("127.");

/**
 * "Moved" is the Inbox's port changing under the same name. Another name
 * (the tailnet address on another device, or localhost after the tailnet)
 * is another place the Inbox is open, with its own permission: the plain ask.
 */
const sameHost = (a: string, b: string): boolean => {
  try {
    const left = new URL(a).hostname;
    const right = new URL(b).hostname;
    return left === right || (loopback(left) && loopback(right));
  } catch {
    return false;
  }
};

const supported = (): boolean =>
  typeof window !== "undefined" && "Notification" in window;

const currentPermission = (): NotificationPermission | "unsupported" =>
  supported() ? Notification.permission : "unsupported";

const projectNameOf = (row: InboxListRow | undefined): string =>
  row?.project.name ?? "Plannotator Inbox";

const threadText = (author: InboxAuthor, row: InboxListRow | undefined) =>
  threadNotificationText({
    project: projectNameOf(row),
    agent: agentName(author),
    subject: row?.subject ?? "(no subject)",
    section: row?.section ?? null,
  });

const rowsById = (list: ListModel): Map<string, InboxListRow> =>
  new Map(
    list.sections
      .flatMap((section) => section.threads)
      .map((row) => [row.thread_id, row])
  );

/** The threads these messages landed in, newest last, with the agent that wrote. */
const threadsOf = (
  messageIds: readonly string[],
  messages: ReadonlyMap<string, { threadId: string; author: InboxAuthor }>
): Map<string, InboxAuthor> => {
  const threads = new Map<string, InboxAuthor>();
  for (const messageId of messageIds) {
    const message = messages.get(messageId);
    if (message) {
      threads.set(message.threadId, message.author);
    }
  }
  return threads;
};

const raiseNotification = (
  text: { title: string; body: string },
  silent: boolean,
  onClick: () => void
): void => {
  try {
    const notification = new Notification(
      text.title,
      inboxNotificationOptions(text, { silent })
    );
    notification.addEventListener("click", () => {
      window.focus();
      notification.close();
      onClick();
    });
  } catch {
    // A browser that only notifies through a service worker: nothing to show.
  }
};

export interface InboxNotifications {
  /** The browser's answer for this origin. */
  permission: NotificationPermission | "unsupported";
  /** The one-time line to draw above the list, or null. */
  ask: AskKind | null;
  /** Every event-stream line, before the debounced list read. */
  observe: (event: InboxEvent | null) => void;
  /** After the list read that the lines triggered: raise what they brought. */
  flush: (list: ListModel) => void;
  turnOn: () => Promise<void>;
  notNow: () => void;
  setEnabled: (next: boolean) => Promise<void>;
}

export const useInboxNotifications = (options: {
  settings: NotificationSettings | null;
  onSettings: (next: NotificationSettings) => void;
  openThread: (threadId: string) => void;
  openList: () => void;
  /** New questions arrived (before any notification rule): the sound decides for itself (sound.ts). */
  onQuestions?: () => void;
  /** The Inbox's own sound is on: notifications are raised silent, so there is one sound on every OS. */
  silent?: () => boolean;
}): InboxNotifications => {
  const [permission, setPermission] = useState(currentPermission);
  const [askRaised, setAskRaised] = useState(false);
  const settingsRef = useLatest(options.settings);
  const openRef = useLatest({
    thread: options.openThread,
    list: options.openList,
  });
  const onSettingsRef = useLatest(options.onSettings);
  const soundRef = useLatest({
    questions: options.onQuestions,
    silent: options.silent,
  });
  const messages = useRef(
    new Map<string, { threadId: string; author: InboxAuthor }>()
  );
  const counted = useRef(new Set<string>());
  /** Message ids with a new question, waiting for the list read. */
  const pending = useRef<string[]>([]);
  /** The threads notified since the tab was last in front, with their project names. */
  const away = useRef(new Map<string, string>());

  // A grant or block made in the browser's site settings shows without a reload.
  useEffect(() => {
    if (!supported() || !("permissions" in navigator)) {
      return noCleanup;
    }
    let status: PermissionStatus | null = null;
    const sync = () => {
      setPermission(currentPermission());
    };
    const watch = async () => {
      try {
        status = await navigator.permissions.query({ name: "notifications" });
        status.addEventListener("change", sync);
      } catch {
        // A browser that does not say: the permission is read again on use.
      }
    };
    void watch();
    return () => {
      status?.removeEventListener("change", sync);
    };
  }, []);

  // Back in front: the person sees the list, so the next notice starts a new burst.
  useEffect(() => {
    const back = () => {
      if (pageInFront()) {
        away.current.clear();
      }
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);

  const save = useCallback(
    async (change: Partial<NotificationSettings>) => {
      const { current } = settingsRef;
      if (current) {
        onSettingsRef.current({ ...current, ...change });
      }
      try {
        const { notifications } = await inboxApi.saveNotifications(change);
        onSettingsRef.current(notifications);
      } catch {
        if (current) {
          onSettingsRef.current(current);
        }
      }
    },
    [settingsRef, onSettingsRef]
  );

  const observe = useCallback((event: InboxEvent | null) => {
    if (!event) {
      return;
    }
    if (event.kind === "message" && event.message.author.kind === "agent") {
      messages.current.set(event.message.id, {
        threadId: event.message.thread_id,
        author: event.message.author,
      });
    } else if (event.kind === "question") {
      const q = event.question;
      const id = `${q.message_id}/${q.key}`;
      // A new question is open at revision 0; a pick or a Send of an old one is not an item.
      if (q.state !== "open" || q.revision !== 0 || counted.current.has(id)) {
        return;
      }
      counted.current.add(id);
      pending.current.push(q.message_id);
    }
  }, []);

  const flush = useCallback(
    (list: ListModel) => {
      const items = pending.current;
      pending.current = [];
      if (items.length === 0) {
        return;
      }
      const threads = threadsOf(items, messages.current);
      if (threads.size === 0) {
        return;
      }
      // The sound does not depend on notifications: off, not allowed or blocked, it still rings.
      soundRef.current.questions?.();
      const settings = settingsRef.current;
      if (!settings || !settings.enabled || !supported()) {
        return;
      }
      const now = Notification.permission;
      setPermission(now);
      if (now === "default") {
        setAskRaised(true);
        return;
      }
      if (now !== "granted" || pageInFront()) {
        return;
      }
      const rows = rowsById(list);
      for (const threadId of threads.keys()) {
        away.current.set(threadId, projectNameOf(rows.get(threadId)));
      }
      const [only, ...others] = away.current.size === 1 ? threads : [];
      const notice =
        only && others.length === 0
          ? {
              text: threadText(only[1], rows.get(only[0])),
              open: () => {
                openRef.current.thread(only[0]);
              },
            }
          : {
              text: burstNotificationText([...away.current.values()]),
              open: () => {
                openRef.current.list();
              },
            };
      raiseNotification(
        notice.text,
        soundRef.current.silent?.() === true,
        () => {
          away.current.clear();
          notice.open();
        }
      );
    },
    [soundRef, settingsRef, openRef]
  );

  const turnOn = useCallback(async () => {
    if (!supported()) {
      return;
    }
    const answer = await Notification.requestPermission();
    setPermission(answer);
    setAskRaised(false);
    await save(
      answer === "granted"
        ? {
            enabled: true,
            dismissed: false,
            allowed_origin: window.location.origin,
          }
        : { dismissed: true }
    );
  }, [save]);

  const notNow = useCallback(() => {
    setAskRaised(false);
    void save({ dismissed: true });
  }, [save]);

  const setEnabled = useCallback(
    async (next: boolean) => {
      if (!next) {
        await save({ enabled: false });
        return;
      }
      if (!supported()) {
        return;
      }
      let answer = Notification.permission;
      if (answer === "default") {
        answer = await Notification.requestPermission();
      }
      setPermission(answer);
      // Turning them on here is an answer too: an earlier "Not now" no longer stands.
      if (answer === "granted") {
        await save({
          enabled: true,
          dismissed: false,
          allowed_origin: window.location.origin,
        });
      }
    },
    [save]
  );

  const ask =
    askRaised && options.settings && permission !== "unsupported"
      ? askKind(options.settings, permission, window.location.origin)
      : null;

  return { permission, ask, observe, flush, turnOn, notNow, setEnabled };
};
