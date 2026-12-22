/** First read, then the event stream keeps the counts, the open thread and the notice live. */

import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

import { subscribeInboxEvents } from "../api";
import type { ListModel } from "../api";
import type { InboxNotifications } from "../notify";
import { hasText, noop } from "../values";
import type { Route } from "./route";
import type { DecisionsState } from "./use-decisions";
import type { HeldListState } from "./use-held-list";
import type { OpenThreadState } from "./use-open-thread";
import type { SettingsState } from "./use-settings-model";
import type { useRelease } from "./use-updates";

/** Records that land together are read once, this long after the last. */
const GATHER_MS = 80;

export const useFeed = ({
  routeRef,
  list: { refreshList },
  open: { refreshThread },
  settings: { refresh: refreshSettings },
  decisions,
  notifications: { observe, flush },
  release,
}: {
  routeRef: RefObject<Route>;
  list: HeldListState;
  open: OpenThreadState;
  settings: SettingsState;
  decisions: DecisionsState;
  notifications: InboxNotifications;
  release: ReturnType<typeof useRelease>;
}): void => {
  const readAgain = useEffectEvent(() => {
    const readList = async () => {
      const next = await refreshList(false);
      if (next) {
        flush(next);
      }
    };
    void readList();
    const { thread, page } = routeRef.current;
    if (hasText(thread)) {
      void refreshThread(thread);
    }
    if (page === "decisions") {
      void decisions.refresh(decisions.project);
    }
  });
  const readFirst = useEffectEvent(async (): Promise<ListModel | null> => {
    const first = await refreshList(true);
    void refreshSettings();
    return first;
  });
  const onRecord = useEffectEvent(observe);
  const onStatus = useEffectEvent(release.onStatus);
  useEffect(() => {
    let unsubscribe = noop;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const start = async () => {
      const first = await readFirst();
      if (cancelled || !first) {
        return;
      }
      unsubscribe = subscribeInboxEvents(first.cursor, {
        onRecord: (event) => {
          onRecord(event);
          clearTimeout(timer);
          timer = setTimeout(() => {
            readAgain();
          }, GATHER_MS);
        },
        onStatus: (next, updated) => {
          onStatus(next, updated);
        },
      });
    };
    void start();
    return () => {
      cancelled = true;
      unsubscribe();
      clearTimeout(timer);
    };
  }, []);
};
