/** The top of an open thread: its header's controls, and the lines above the first message. */

import type { InboxListRow, InboxThread } from "@plannotator/core/inbox-types";
import type { ReactNode } from "react";

import { plural, whenTime } from "../format";
import { Icon } from "../icons";
import { canToggleRead } from "../mark-read";
import { hasText, noop } from "../values";
import { questionsIn, spanWords } from "./thread-model";
import type { ThreadFacts } from "./thread-model";
import type { ThreadFolds } from "./use-thread-folds";

/** Where the header's way back leads. */
export interface HeadFrame {
  /** The screen under the thread ("Inbox", a project). */
  backLabel: string;
  phone: boolean;
  /** The thread covers the list. */
  stacked: boolean;
  onClose: () => void;
}

const ArchiveButton = ({
  archived,
  onArchive,
}: {
  archived: boolean;
  onArchive: (archive: boolean) => void;
}) => (
  <button
    type="button"
    className="ib-iconbtn"
    onClick={() => {
      onArchive(!archived);
    }}
    title={
      archived
        ? "Unarchive"
        : "Archive: the thread ends; the next message starts a new one"
    }
    aria-label={archived ? "Unarchive the thread" : "Archive the thread"}
    data-archive=""
  >
    <Icon name="archive" />
  </button>
);

/** Pressed while the thread is marked read, enabled while something here waits on the person. */
const MarkReadButton = ({
  row,
  asker,
  onMarkRead,
}: {
  row: InboxListRow;
  asker: string;
  onMarkRead: (read: boolean) => void;
}) => {
  const unread = (row.read_at ?? null) === null;
  const enabled = canToggleRead(row);
  const offer = enabled
    ? `Out of the top until ${asker} writes again. Its waiting questions close unanswered.`
    : "Nothing here waits on you";
  return (
    <button
      type="button"
      className="ib-hbtn"
      data-mark-read=""
      aria-pressed={!unread}
      disabled={!enabled}
      onClick={() => {
        onMarkRead(unread);
      }}
      title={unread ? offer : "Move it back to the top"}
    >
      <Icon name="checkCircle" size={16} />
      {unread ? "Mark read" : "Read"}
      <kbd className="ib-kbd ib-wide">E</kbd>
    </button>
  );
};

/** A phone leads with the way back to the list; Mark read and Archive move to the right, where the close was. */
const PhoneBack = ({
  backLabel,
  onClose,
}: Pick<HeadFrame, "backLabel" | "onClose">) => (
  <button
    type="button"
    className="ib-pback"
    onClick={onClose}
    aria-label={`Back to ${backLabel}`}
    data-phone-back=""
  >
    <Icon name="chevL" size={18} />
    <span className="ib-pback-l">{backLabel}</span>
  </button>
);

const Separator = () => <span className="ib-vsep" aria-hidden="true" />;

/** The way back to a list the thread, or a file beside it, hides. */
const BackToList = ({
  backLabel,
  title,
  onPress,
  ...marks
}: {
  backLabel: string;
  title: string;
  onPress: () => void;
  "data-stack-back"?: "";
  "data-file-back"?: "";
}) => (
  <>
    <button
      type="button"
      className="ib-pback"
      onClick={onPress}
      aria-label={`Back to ${backLabel}`}
      title={title}
      {...marks}
    >
      <Icon name="chevL" size={16} />
      <span className="ib-pback-l">{backLabel}</span>
    </button>
    <Separator />
  </>
);

/** The subject, once it has scrolled away (the heading stays the one a screen reader reads), and Expand all. */
const HeadSubject = ({
  subject,
  shown,
  folds: { allOpen, toggleAll },
}: {
  subject: string;
  shown: boolean;
  folds: ThreadFolds;
}) => {
  const what = allOpen ? "Fold the earlier messages" : "Expand all messages";
  return (
    <>
      <span
        className="ib-phsubj"
        dir="auto"
        data-header-subject=""
        data-on={shown ? "" : undefined}
        aria-hidden="true"
      >
        {subject}
      </span>
      <button
        type="button"
        className="ib-ptool"
        data-expand-all=""
        onClick={toggleAll}
        title={what}
        aria-label={what}
      >
        <Icon name={allOpen ? "collapse" : "expand"} size={15} />
        <span className="ib-ptool-l">
          {allOpen ? "Fold all" : "Expand all"}
        </span>
      </button>
    </>
  );
};

export const ThreadHead = ({
  frame,
  subject,
  subjectShown,
  facts: { asker, archived },
  folds,
  row,
  backFromFile,
  onMarkRead,
  onArchive,
}: {
  frame: HeadFrame;
  subject: string;
  /** The subject has scrolled away, so the header carries it. */
  subjectShown: boolean;
  facts: ThreadFacts;
  folds: ThreadFolds;
  /** The thread's list row, where Mark read is offered; null where it is not. */
  row: InboxListRow | null;
  /**
   * A file beside the thread hides the list (app.tsx `fileOpen`, from the
   * route, so before the attachments load too): the way back to it leads the
   * header, as on an iPad (approved 2026-10-12), and closes the file.
   */
  backFromFile: { title: string; onPress: () => void } | null;
  onMarkRead: ((read: boolean) => void) | undefined;
  onArchive: (archive: boolean) => void;
}) => {
  const { backLabel, phone, stacked, onClose } = frame;
  const { onPress: closeFile = noop } = backFromFile ?? {};
  const archive = <ArchiveButton archived={archived} onArchive={onArchive} />;
  const markRead: ReactNode =
    row && onMarkRead ? (
      <MarkReadButton row={row} asker={asker} onMarkRead={onMarkRead} />
    ) : null;
  const middle = folds.one ? (
    <span className="ib-sp" />
  ) : (
    <HeadSubject subject={subject} shown={subjectShown} folds={folds} />
  );
  if (phone) {
    return (
      <div className="ib-phead">
        <PhoneBack backLabel={backLabel} onClose={onClose} />
        {middle}
        {markRead}
        {archive}
      </div>
    );
  }
  return (
    <div className="ib-phead">
      {/* A stacked thread covers the list: the way back to it leads, where the list was. */}
      {stacked && (
        <BackToList
          backLabel={backLabel}
          title={`Back to ${backLabel}`}
          onPress={onClose}
          data-stack-back=""
        />
      )}
      {backFromFile && (
        <BackToList
          backLabel={backLabel}
          title={backFromFile.title}
          onPress={closeFile}
          data-file-back=""
        />
      )}
      {archive}
      {markRead && (
        <>
          <Separator />
          {markRead}
        </>
      )}
      {middle}
      {!stacked && !backFromFile && (
        <button
          type="button"
          className="ib-iconbtn"
          onClick={onClose}
          title="Close"
          aria-label="Close the thread"
        >
          <Icon name="x" />
        </button>
      )}
    </div>
  );
};

/** While the thread is marked read: when, what that closed, and the way back. */
export const ReadLine = ({
  thread,
  readAt,
  asker,
  onMarkRead,
}: {
  thread: InboxThread;
  readAt: string;
  asker: string;
  onMarkRead: ((read: boolean) => void) | undefined;
}) => {
  const closed = questionsIn(thread).filter(
    (q) => q.state === "closed" && hasText(q.set_aside_at)
  ).length;
  return (
    <div className="ib-readline" data-read-line="">
      <Icon name="checkCircle" size={16} />
      <div>
        <span>
          Read {whenTime(readAt)}. It stays out of the top until {asker} writes
          again.
        </span>
        {closed > 0 && (
          <>
            <br />
            <span>
              {closed === 1 ? "1 question was" : `${closed} questions were`}{" "}
              closed unanswered; {asker} is told not to wait on{" "}
              {closed === 1 ? "it" : "them"}.
            </span>
          </>
        )}
      </div>
      {onMarkRead && (
        <button
          type="button"
          onClick={() => {
            onMarkRead(false);
          }}
          data-move-back=""
        >
          Move back
        </button>
      )}
    </div>
  );
};

/** "3 messages · Today, 9:12 AM to 5:48 PM · 1 new since you looked". */
export const ThreadMeta = ({
  thread,
  folds: { showNew, fresh },
}: {
  thread: InboxThread;
  folds: ThreadFolds;
}) => {
  const first = thread.messages.at(0);
  const tail = thread.messages.at(-1);
  if (!first || !tail) {
    return null;
  }
  return (
    <div className="ib-tmeta" data-thread-meta="">
      <span>{plural(thread.messages.length, "message")}</span>
      <span className="ib-tdot" aria-hidden="true" />
      <span>{spanWords(first.created_at, tail.created_at)}</span>
      {showNew && (
        <>
          <span className="ib-tdot" aria-hidden="true" />
          <b>{fresh.size} new since you looked</b>
        </>
      )}
    </div>
  );
};
