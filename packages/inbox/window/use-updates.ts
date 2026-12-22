/** The update control (Workspaces' rules): the sidebar button, its dialogs, the restart, and What's new. */

import type { InboxHealth } from "@plannotator/core/inbox-types";
import { useCallback, useRef, useState } from "react";

import { InboxApiError, inboxApi } from "../api";
import type { ListModel, UpdateDetails, WhatsNewModel } from "../api";
import { useLoadOn, useOnChange, useResetOn, withCleanup } from "../lifecycle";
import { unsentReply } from "../unsent";
import { errorWords, hasText } from "../values";
import { writeRoute } from "./route";
import type { Route } from "./route";
import type { SettingsState } from "./use-settings-model";

/** The What's new page asks again this often while the server fetches the notes (its request gives up after 10 s). */
const WHATS_NEW_RETRIES = 15;
const WHATS_NEW_RETRY_MS = 1000;
/** A restart is given up on after this many reads of the new Inbox's health, this far apart. */
const RESTART_READS = 100;
const RESTART_READ_MS = 300;

/** What the server says about a newer version, as the list, the event stream and the update routes answer it. */
export const useRelease = () => {
  const [update, setUpdate] = useState<InboxHealth["update"]>(null);
  /** This run started on a newer version: the sidebar's "What's new in X" link. */
  const [updated, setUpdated] = useState<string | null>(null);
  const onRead = useCallback((model: ListModel) => {
    setUpdate(model.update);
    setUpdated(model.updated ?? null);
  }, []);
  const onStatus = (
    next: InboxHealth["update"],
    nextUpdated: string | null | undefined
  ) => {
    setUpdate(next);
    if (nextUpdated !== undefined) {
      setUpdated(nextUpdated);
    }
  };
  return { update, setUpdate, updated, onRead, onStatus };
};

type Release = ReturnType<typeof useRelease>;

/** Restart the Inbox and reload the page once the new one answers on the same port. */
const useRestart = (serverSession: string | undefined) => {
  const [restarting, setRestarting] = useState(false);
  const watch = (before: string | undefined, reads: number) => {
    if (reads === 0) {
      setRestarting(false);
      return;
    }
    const read = async () => {
      try {
        const health = await inboxApi.health();
        if (health.serverSession !== before) {
          window.location.reload();
          return;
        }
      } catch {
        // Not up yet.
      }
      watch(before, reads - 1);
    };
    setTimeout(() => {
      void read();
    }, RESTART_READ_MS);
  };
  const restart = async () => {
    setRestarting(true);
    try {
      await inboxApi.restart();
    } catch {
      setRestarting(false);
      return;
    }
    watch(serverSession, RESTART_READS);
  };
  return { restarting, restart };
};

const useWhatsNew = (route: Route) => {
  const [model, setModel] = useState<WhatsNewModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const version = route.page === "whats-new" ? (route.version ?? null) : null;
  useResetOn(version, () => {
    setModel(null);
    setError(null);
  });
  // Notes this machine never saved are fetched from GitHub by the server,
  // which answers `notes_loading` while that takes longer than it waits.
  const load = async (
    wanted: string,
    isCurrent: () => boolean,
    retriesLeft: number
  ) => {
    try {
      const next = await inboxApi.whatsNew(wanted);
      if (isCurrent()) {
        setModel(next);
      }
    } catch (error_) {
      if (!isCurrent()) {
        return;
      }
      if (
        error_ instanceof InboxApiError &&
        error_.code === "notes_loading" &&
        retriesLeft > 0
      ) {
        setTimeout(() => {
          if (isCurrent()) {
            void load(wanted, isCurrent, retriesLeft - 1);
          }
        }, WHATS_NEW_RETRY_MS);
        return;
      }
      setError(errorWords(error_));
    }
  };
  useLoadOn(version, async (wanted, isCurrent) => {
    if (hasText(wanted)) {
      await load(wanted, isCurrent, WHATS_NEW_RETRIES);
    }
  });
  return { model, error };
};

const withSwitches = (
  details: UpdateDetails,
  {
    auto_update,
    update_check,
  }: { auto_update: { on: boolean }; update_check: { on: boolean } }
): UpdateDetails => ({
  ...details,
  auto_update: { ...details.auto_update, on: auto_update.on },
  check: { ...details.check, on: update_check.on },
});

export const useUpdates = ({
  route,
  release,
  settings: { setError: setSettingsError, patch },
  serverSession,
  refreshList,
}: {
  route: Route;
  release: Release;
  settings: SettingsState;
  serverSession: string | undefined;
  refreshList: (adopt: boolean) => Promise<unknown>;
}) => {
  const { update, setUpdate, updated } = release;
  /** The update control's dialogs and what they read (GET /api/inbox/update). */
  const [dialog, setDialog] = useState<null | "update" | "restart" | "failed">(
    null
  );
  const [details, setDetails] = useState<UpdateDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const { restarting, restart } = useRestart(serverSession);
  const whatsNew = useWhatsNew(route);
  /** The person pressed Update now in this tab: once the new binary is in, the Inbox restarts itself. */
  const restartWhenReady = useRef(false);

  const loadDetails = useCallback(async () => {
    try {
      setDetails(await inboxApi.updateDetails());
    } catch {
      // The dialogs say what they can without them.
    }
  }, []);
  /** Restart onto the binary on disk, after saying what an unsent reply would lose. */
  const requestRestart = () => {
    if (unsentReply()) {
      setDialog("restart");
    } else {
      void restart();
    }
  };
  // The update the person started is in: restart onto it (asking first when a reply would be lost).
  useOnChange(update?.state, (state) => {
    if (state === "ready" && restartWhenReady.current) {
      restartWhenReady.current = false;
      requestRestart();
    }
  });

  /** The sidebar button (and What's new's Update): what a press does depends on the state. */
  const handleUpdate = () => {
    if (!update || restarting) {
      return;
    }
    setError(null);
    if (update.state === "ready") {
      requestRestart();
    } else if (update.state === "available" || update.state === "failed") {
      setDialog(update.state === "available" ? "update" : "failed");
      void loadDetails();
    }
  };
  /** Update now: the install script runs on the server; the button shows Updating… until the binary is in. */
  const updateNow = async () => {
    setBusy(true);
    setError(null);
    await withCleanup(
      async () => {
        try {
          const result = await inboxApi.updateNow();
          restartWhenReady.current = true;
          setUpdate(result.update);
          setDialog(null);
        } catch (error_) {
          setError(errorWords(error_, "The update could not start."));
        }
      },
      () => {
        setBusy(false);
      }
    );
  };
  const remindTomorrow = async () => {
    try {
      const result = await inboxApi.snoozeUpdate();
      setUpdate(result.update);
    } catch {
      // Nothing changes; the button stays.
    }
    setDialog(null);
  };
  const saveSwitches = async (change: {
    update_check?: boolean;
    auto_update?: boolean;
  }) => {
    setSettingsError(null);
    setError(null);
    try {
      const { updates } = await inboxApi.saveUpdateSwitches(change);
      patch({ updates });
      setDetails((current) => current && withSwitches(current, updates));
      void refreshList(false);
    } catch (error_) {
      const words = errorWords(error_, "The setting was not saved.");
      setSettingsError(words);
      setError(words);
    }
  };
  const checkNow = async () => {
    setChecking(true);
    setSettingsError(null);
    await withCleanup(
      async () => {
        try {
          const result = await inboxApi.checkForUpdate();
          setDetails(result);
          setUpdate(result.update);
          if (!result.checked.ok) {
            setSettingsError(
              `Could not reach GitHub: ${result.checked.error ?? "the check failed"}.`
            );
          }
        } catch (error_) {
          setSettingsError(errorWords(error_, "The check failed."));
        }
      },
      () => {
        setChecking(false);
      }
    );
  };
  return {
    update,
    updated,
    dialog,
    closeDialog: () => {
      setDialog(null);
    },
    details,
    loadDetails,
    error,
    busy,
    checking,
    restarting,
    restart,
    handleUpdate,
    updateNow,
    remindTomorrow,
    saveSwitches,
    checkNow,
    openWhatsNew: (version: string) => {
      setDialog(null);
      writeRoute({ page: "whats-new", project: null, thread: null, version });
    },
    whatsNew,
  };
};

export type UpdatesState = ReturnType<typeof useUpdates>;
