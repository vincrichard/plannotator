/** What opens over the window's screens: the update dialogs, the one-time dialogs and the toast. */

import type { InboxUpdate } from "@plannotator/core/inbox-types";

import { AgentNoteDialog } from "../components/agent-note-dialog";
import { notificationLine, SoundIntroDialog } from "../components/sound-intro";
import { InboxToast } from "../components/toast";
import {
  FailedDialog,
  RestartDialog,
  UpdateDialog,
} from "../components/updates";
import { unsentReply } from "../unsent";
import { INBOX, writeRoute } from "./route";
import type { InboxWindow } from "./use-inbox-window";

const SOUND_TOAST_MS = 4200;

const UpdateDialogs = ({
  inbox,
  update,
}: {
  inbox: InboxWindow;
  update: InboxUpdate;
}) => {
  const { updates } = inbox;
  const { dialog, details, error, busy, closeDialog } = updates;
  const updateNow = () => {
    void updates.updateNow();
  };
  if (dialog === "update") {
    return (
      <UpdateDialog
        details={details}
        update={update}
        error={error}
        busy={busy}
        onUpdateNow={updateNow}
        onRemindTomorrow={() => {
          void updates.remindTomorrow();
        }}
        onCancel={closeDialog}
        onWhatsNew={() => {
          updates.openWhatsNew(update.version);
        }}
        onAutoUpdate={(next) => {
          void updates.saveSwitches({ auto_update: next });
        }}
      />
    );
  }
  if (dialog === "restart") {
    return (
      <RestartDialog
        update={update}
        subject={unsentReply()?.subject ?? "this thread"}
        onRestart={() => {
          closeDialog();
          void updates.restart();
        }}
        onCancel={closeDialog}
      />
    );
  }
  return dialog === "failed" ? (
    <FailedDialog
      update={update}
      details={details}
      home={inbox.settings.settings?.home ?? null}
      onRetry={updateNow}
      onClose={closeDialog}
    />
  ) : null;
};

const SoundIntro = ({ inbox }: { inbox: InboxWindow }) => {
  const { sound, notifications, toasts } = inbox;
  const { dialog, dismiss } = inbox.intros.sound;
  const { settings } = inbox.settings;
  if (dialog !== "open" || !settings) {
    return null;
  }
  const turnOff = async () => {
    const saved = await sound.setEnabled(false);
    toasts.showToast(
      {
        text: saved ? "Sound off." : "The sound setting was not saved.",
        warn: !saved,
      },
      SOUND_TOAST_MS
    );
  };
  return (
    <SoundIntroDialog
      line={notificationLine(
        settings.notifications.enabled,
        notifications.permission
      )}
      playing={sound.playing}
      onPlay={() => {
        sound.preview();
      }}
      onTurnOnNotifications={() => {
        void notifications.setEnabled(true);
      }}
      onKeep={dismiss}
      onTurnOff={() => {
        dismiss();
        void turnOff();
      }}
    />
  );
};

const AgentNote = ({ inbox }: { inbox: InboxWindow }) => {
  const { question, dismiss } = inbox.intros.agentNote;
  const { agents, setAgents } = inbox.agents;
  return question && agents ? (
    <AgentNoteDialog
      rows={question.rows}
      report={question.report}
      noteText={agents.note_text}
      onModel={setAgents}
      onSettings={() => {
        writeRoute({ ...INBOX, page: "settings", section: "agents" });
      }}
      onClosed={dismiss}
    />
  ) : null;
};

export const Dialogs = ({ inbox }: { inbox: InboxWindow }) => {
  const { toast, dismissToast } = inbox.toasts;
  const { update } = inbox.updates;
  return (
    <>
      {update && <UpdateDialogs inbox={inbox} update={update} />}
      <SoundIntro inbox={inbox} />
      <AgentNote inbox={inbox} />
      {toast && !inbox.intros.open && (
        <InboxToast
          toast={toast}
          onDismiss={dismissToast}
          phone={inbox.phone}
        />
      )}
    </>
  );
};
