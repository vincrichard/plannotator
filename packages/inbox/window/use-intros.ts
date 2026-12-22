/** The one-time dialogs: the question sound's, then the agent note's, never both on one load. */

import type {
  InboxAgentRow,
  InboxAgentsModel,
  InboxConnectReport,
} from "@plannotator/core/inbox-types";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { cardReport, noteQuestionRows } from "../agents";
import { inboxApi } from "../api";
import type { SettingsModel } from "../api";
import { noCleanup, useOnChange, withCleanup } from "../lifecycle";
import { replyInProgress } from "./input";
import type { SettingsState } from "./use-settings-model";

/** How often a dialog that waits for a reply being typed looks again. */
const LOOK_AGAIN_MS = 700;

/**
 * The agents on this computer (GET /api/inbox/agents): the agent-note dialog
 * and Settings → Agents. Null on an older Inbox. `settled` once the first
 * read is done and a run that opened the window has finished connecting: the
 * agent-note dialog may decide.
 */
export const useAgents = (sectionOpen: boolean) => {
  const [agents, setAgents] = useState<InboxAgentsModel | null>(null);
  const [settled, setSettled] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const next = await inboxApi.agents();
      setAgents(next);
      return next;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** Read, and again while `plannotator inbox` is still connecting them; `extra` more reads after that. */
    const read = async (extra: number) => {
      const next = await refresh();
      if (!current) {
        return;
      }
      const connecting = next?.connecting === true;
      if (connecting || extra > 0) {
        timer = setTimeout(
          () => {
            void read(connecting ? extra : extra - 1);
          },
          connecting ? 1500 : 2500
        );
      } else {
        setSettled(true);
      }
    };
    // The page can load before the run that opened it starts connecting, so read once more a moment later.
    void read(1);
    return () => {
      current = false;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [refresh]);
  // Settings → Agents reads them again each time it opens: an agent installed meanwhile shows at once.
  useOnChange(sectionOpen, (open) => {
    if (open) {
      void refresh();
    }
  });
  return { agents, setAgents, settled };
};

type Agents = ReturnType<typeof useAgents>;

/** The Inbox says the sound dialog is due, on a page that did not come through the tailnet. */
const soundDueIn = (settings: SettingsModel | null): boolean =>
  settings?.sound?.dialog_due === true && (settings.via ?? "local") === "local";

/**
 * The one-time sound dialog: due when the Inbox says so (the first start of
 * this version found someone who used an earlier Inbox; kept until claimed),
 * never on a page that came through the tailnet, never before the list has
 * loaded. It waits while a reply is being typed and while an update dialog is
 * open, then asks the Inbox, which says yes to the first page only (a
 * compare-and-set).
 */
const useSoundIntro = (
  { settings, patch }: SettingsState,
  { loaded, blocked }: { loaded: boolean; blocked: boolean }
) => {
  /** Open on this load, or shown on it (then the notification ask line waits for another load). */
  const [dialog, setDialog] = useState<"none" | "open" | "shown">("none");
  /** The claim has answered on this load. */
  const [claimed, setClaimed] = useState(false);
  const asked = useRef(false);
  const due = soundDueIn(settings);
  const claim = async (isCurrent: () => boolean) => {
    await withCleanup(
      async () => {
        try {
          const answer = await inboxApi.claimSoundDialog();
          patch({ sound: answer.sound });
          if (answer.show && isCurrent()) {
            setDialog("open");
          }
        } catch {
          // Another load asks again.
        }
      },
      () => {
        setClaimed(true);
      }
    );
  };
  /** Ask for the dialog now, unless a reply is being typed; true once asked. */
  const ask = useEffectEvent((isCurrent: () => boolean): boolean => {
    if (asked.current) {
      return true;
    }
    if (replyInProgress()) {
      return false;
    }
    asked.current = true;
    void claim(isCurrent);
    return true;
  });
  const waits = loaded && due && !blocked;
  useEffect(() => {
    if (!waits) {
      return noCleanup;
    }
    let current = true;
    const timer = setInterval(() => {
      if (ask(() => current)) {
        clearInterval(timer);
      }
    }, LOOK_AGAIN_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [waits]);
  return {
    dialog,
    dismiss: () => {
      setDialog("shown");
    },
    /** Nothing more to wait for: it was never due, or the claim has answered. */
    settled: settings !== null && (!due || claimed),
  };
};

/** Check the focused field and the unsent draft now, then poll only while typing. */
const whenReplyIdle = (onIdle: () => void) => {
  if (!replyInProgress()) {
    onIdle();
    return noCleanup;
  }
  const timer = setInterval(() => {
    if (!replyInProgress()) {
      clearInterval(timer);
      onIdle();
    }
  }, LOOK_AGAIN_MS);
  return () => {
    clearInterval(timer);
  };
};

/**
 * The one-time agent-note dialog (the approved "inbox-agent-note-dialog"
 * design): asks about each agent that can take a note and was never asked.
 * Decided once per load (with the agents it asks about and the band's news,
 * fixed when it opens), once the agents are read and the list has loaded;
 * after the sound dialog, and never on a load that showed it. Never through
 * the tailnet (the agents are local only, so `agents` stays null there),
 * never while an update dialog is open or a reply is being typed, and it
 * waits while Settings is open (Settings → Agents asks the same thing).
 */
const useAgentNote = (agents: InboxAgentsModel | null, ready: boolean) => {
  const [note, setNote] = useState<
    | "none"
    | "shown"
    | { rows: InboxAgentRow[]; report: InboxConnectReport | null }
  >("none");
  const decided = useRef(false);
  const decide = useEffectEvent(() => {
    decided.current = true;
    const rows = agents ? noteQuestionRows(agents) : [];
    if (agents && rows.length > 0) {
      setNote({ rows, report: cardReport(agents) });
    }
  });
  useEffect(() => {
    if (!ready || decided.current) {
      return noCleanup;
    }
    return whenReplyIdle(decide);
  }, [ready]);
  return {
    /** What the open dialog asks about; null while it is not open. */
    question: typeof note === "object" ? note : null,
    /** It is open, or was on this load. */
    shown: note !== "none",
    dismiss: () => {
      setNote("shown");
    },
  };
};

export const useIntros = ({
  settings,
  agents: { agents, settled },
  loaded,
  updating,
  inSettings,
}: {
  settings: SettingsState;
  agents: Agents;
  /** The list has loaded. */
  loaded: boolean;
  /** An update dialog is open, or the Inbox restarts. */
  updating: boolean;
  inSettings: boolean;
}) => {
  const sound = useSoundIntro(settings, { loaded, blocked: updating });
  const agentNote = useAgentNote(
    agents,
    settled &&
      loaded &&
      sound.settled &&
      sound.dialog === "none" &&
      !updating &&
      !inSettings
  );
  return {
    sound,
    agentNote,
    /** A one-time dialog is up: the window's own keys and toast stand down. */
    open: sound.dialog === "open" || agentNote.question !== null,
    /** Nothing one-time was shown on this load, so the notification ask line may be. */
    quiet: sound.dialog === "none" && !agentNote.shown,
  };
};

export type IntrosState = ReturnType<typeof useIntros>;
