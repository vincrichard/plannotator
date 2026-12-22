import { inboxDecisionWords } from "@plannotator/core/inbox-questions";
import type {
  InboxAttachmentState,
  InboxDecision,
  InboxDecisionDraft,
  InboxListRow,
  InboxQuestion,
  InboxThread,
} from "@plannotator/core/inbox-types";
import { useMemo, useRef, useState } from "react";
import type { RefObject } from "react";

import { inboxApi } from "../api";
import { titleIfClipped } from "../clip-title";
import { agentName } from "../format";
import { Icon } from "../icons";
import { useAnnouncer } from "../lifecycle";
import { hasText } from "../values";
import { AttachmentPane } from "./attachment-pane";
import { DecisionCard } from "./decision-card";
import { ThreadFoot } from "./thread-foot";
import { ReadLine, ThreadHead, ThreadMeta } from "./thread-head";
import { ThreadMessages } from "./thread-messages";
import type { ThreadView } from "./thread-messages";
import {
  apiWords,
  deliveryLine,
  shownAnswer,
  threadFacts,
} from "./thread-model";
import type { Pending, ThreadFacts } from "./thread-model";
import { useThreadFiles } from "./use-thread-files";
import type { OpenFile, ThreadFiles } from "./use-thread-files";
import {
  useFoldAnchor,
  useOpeningPlace,
  useThreadFolds,
} from "./use-thread-folds";
import {
  useThreadDecisions,
  useThreadPicks,
  useThreadReply,
} from "./use-thread-reply";
import type { ThreadDecisions, ThreadReply } from "./use-thread-reply";
import {
  jumpToNew,
  useArrivals,
  useLanding,
  useMessageKeys,
  useSightings,
  useThreadChrome,
} from "./use-thread-view";
import type { Landing } from "./use-thread-view";

export interface ThreadPaneProps {
  thread: InboxThread;
  /**
   * The thread's list row's `sent`: the person's reply is the last message
   * (the Inbox's own notes read past), and when the agent read it (by the
   * store's seq, so a reply the agent was not given still reads as unread),
   * or null.
   */
  sent: { at: string; checked_at: string | null } | null;
  /** The thread's questions changed through a pick (the response's questions for that message). */
  onQuestions: (messageId: string, questions: InboxQuestion[]) => void;
  /** Something was written (a Send, resolve): read the thread and the list again. */
  onChanged: () => Promise<void>;
  onClose: () => void;
  /** The decisions this thread's questions recorded (the "Settled: ..." lines). */
  decisions: readonly InboxDecision[];
  /** Open a recorded decision on the Decisions page. */
  onOpenDecisionPage: (decision: InboxDecision) => void;
  /** The attachment open beside the thread (`#…&file=att_…`), its version, and an annotation to show. */
  file: OpenFile | null;
  /** `replace`: swap the history entry (stepping between files), so Back returns to the thread in one press. */
  onOpenFile: (file: OpenFile | null, options?: { replace?: boolean }) => void;
  /** Open the guided review a message carries (the record's 4.2). */
  onOpenGuide: (messageId: string) => void;
  /**
   * Where "new since you looked" starts (folding.ts `lookBoundary`), read
   * from the thread BEFORE the window recorded this look and kept until the
   * person leaves the thread. The window takes it from its own first read,
   * which lands before it records the look. Absent: the pane takes it from
   * the first thread it is given.
   */
  lookSeq?: number | null;
  /**
   * Seen on sight (design record "inbox-new-in-open-thread", approved
   * 2026-10-12): the seq the window's looks this visit covered (the look
   * recorded when the thread opened, raised as arrivals are seen). An agent
   * message after it arrived while the thread was open; once its first lines
   * have been on screen for a second (window in front, nothing over the
   * thread) the pane calls `onSeen` with the seq the look may now cover.
   * Null: the thread carries no seqs (an older Inbox). Absent `onSeen`: off.
   */
  seenThrough?: number | null;
  onSeen?: (throughSeq: number) => void;
  /** Something over the thread from outside the pane (a guided review, a dialog): nothing counts as seen. */
  covered?: boolean;
  /** The thread's list row as it is now: Mark read's state and whether it is offered. Null until the list has it. */
  row?: InboxListRow | null;
  /** Mark read, or move it back (the pressed button). Absent: no Mark read button. */
  onMarkRead?: (read: boolean) => void;
  /** Archive (`true`) or Unarchive. Absent: the pane calls the resolve route itself. */
  onArchive?: (archived: boolean) => void;
  /** The thread whose reply box should open (the warning toast's Reply); the pane calls `onReplyOpened` once it has. */
  replyRequest?: string | null;
  onReplyOpened?: () => void;
  /** On a phone the header leads with a Back button named for the screen under the thread ("Inbox", a project). */
  backLabel?: string;
  /** A phone: one screen at a time, so an open file takes the whole window (phone.ts). */
  phone?: boolean;
  /**
   * A window too narrow for the list beside the thread (stack.ts): the thread
   * covers the list, and its header leads with the way back to it.
   */
  stacked?: boolean;
  /** A window too narrow for a file beside the thread (stack.ts): an open file takes the whole window. */
  fileStacked?: boolean;
  /**
   * A file open beside the thread on a desktop hides the list and the
   * sidebar: the header then leads with `‹ Inbox` (`backLabel`), which closes
   * the file (through the pane's unsaved-comment question, as the file's ×
   * does) and calls this with the file's name, so the window can bring the
   * list back and put focus on this thread's row. Absent: no such button.
   */
  onBackToList?: (fileName: string | null) => void;
  /**
   * A search result to land on (`#thread=…&msg=…`): the message is unfolded
   * if folded or hidden in the middle fold, scrolled to the centre, focused
   * and ringed (a question's card when the match was in a question), and the
   * query's words are highlighted in it until the first click or key in the
   * thread. `onLanded` then drops `msg=` from the hash.
   */
  landing?: Landing | null;
  onLanded?: () => void;
}

/** The decision card for one question, drafted from its answer as it is now (a pick not yet saved included). */
const ThreadDecisionCard = ({
  thread,
  card,
  pending,
  onCancel,
  onDone,
}: {
  thread: InboxThread;
  card: NonNullable<ThreadDecisions["card"]>;
  pending: Pending;
  onCancel: () => void;
  onDone: (
    messageId: string,
    key: string,
    draft: InboxDecisionDraft | null
  ) => Promise<void>;
}) => {
  const message = thread.messages.find((m) => m.id === card.messageId);
  const question = message?.questions?.find((q) => q.key === card.key);
  if (!message || !question) {
    return null;
  }
  const drafted = inboxDecisionWords({
    answer: shownAnswer(pending, question),
    prompt: question.prompt,
    askerName: agentName(message.author),
    draft: null,
  });
  return (
    <DecisionCard
      key={`${card.messageId}/${card.key}`}
      anchor={card.anchor}
      drafted={drafted}
      draft={question.decision_draft}
      projectName={thread.project.name}
      onCancel={onCancel}
      onDone={async (draft) => {
        await onDone(card.messageId, card.key, draft);
      }}
    />
  );
};

/** What a window that leaves an option out gets. */
const withDefaults = (props: ThreadPaneProps) => ({
  ...props,
  seenThrough: props.seenThrough ?? null,
  covered: props.covered ?? false,
  row: props.row ?? null,
  backLabel: props.backLabel ?? "Inbox",
  phone: props.phone ?? false,
  stacked: props.stacked ?? false,
  fileStacked: props.fileStacked ?? false,
  landing: props.landing ?? null,
});

type PaneProps = ReturnType<typeof withDefaults>;

/** While new messages are below the view: a pill that goes to them. */
const NewPill = ({
  count,
  onPress,
}: {
  count: number;
  onPress: () => void;
}) => (
  <div className="ib-npill-wrap">
    <button
      type="button"
      className="ib-npill"
      data-new-pill=""
      data-off={count > 0 ? undefined : ""}
      tabIndex={count > 0 ? 0 : -1}
      aria-hidden={count === 0}
      onClick={onPress}
    >
      <Icon name="arrowDown" size={15} />
      {Math.max(1, count)} new
    </button>
  </div>
);

/** The file open beside (or over) the thread, wired to its annotations and the reply. */
const ThreadFile = ({
  props: { thread, onOpenFile, phone, fileStacked },
  file,
  attachment,
  facts: { root, asker, isLive },
  files,
  reply,
}: {
  props: PaneProps;
  file: OpenFile;
  attachment: InboxAttachmentState;
  facts: ThreadFacts;
  files: ThreadFiles;
  reply: ThreadReply;
}) => {
  const { paneRef, attachments, setFull, saveRecord, dropRecord } = files;
  const owner =
    thread.messages.find((m) => m.id === attachment.message_id) ?? root;
  const close = () => {
    setFull(false);
    onOpenFile(null);
  };
  return (
    <AttachmentPane
      ref={paneRef}
      attachment={attachment}
      attachments={attachments}
      // The files' annotations only: a guided-review comment is on the guide's diff, not on a file.
      records={files.fileRecords}
      agent={asker}
      projectName={thread.project.name}
      projectRoot={thread.project.root}
      repo={thread.project.repo ?? null}
      version={file.version}
      onVersion={(version) => {
        onOpenFile({ id: attachment.id, version, focus: null });
      }}
      full={files.full || phone || fileStacked}
      fullLocked={phone || fileStacked}
      phone={phone}
      steps={files.steps}
      // A step keeps the frame the person is in, and replaces the route.
      onStep={(id, version) => {
        onOpenFile({ id, version, focus: null }, { replace: true });
      }}
      onToggleFull={() => {
        setFull((v) => !v);
      }}
      focusId={file.focus}
      focusRequest={files.paneFocus}
      readOnly={!owner || !isLive(owner)}
      onSaved={saveRecord}
      onRemoved={dropRecord}
      onOpenAt={(id, version, focus) => {
        onOpenFile({ id, version, focus }, { replace: true });
      }}
      onClose={close}
      strip={{
        picks: reply.picksCount,
        annotations: files.records.length,
        onBack: close,
        onWriteReply: () => {
          setFull(false);
          reply.openBox();
        },
      }}
    />
  );
};

/** The header's way back to the list a file beside the thread hides: it closes the file, through its unsaved-comment question. */
const backFromFileOf = (
  props: PaneProps,
  attachment: InboxAttachmentState | null,
  { paneRef, setFull }: ThreadFiles
): { title: string; onPress: () => void } | null => {
  const { file, phone, stacked, fileStacked, onBackToList, backLabel } = props;
  const beside = file !== null && !phone && !stacked && !fileStacked;
  if (!beside || !onBackToList) {
    return null;
  }
  const back = () => {
    setFull(false);
    onBackToList(attachment?.name ?? null);
  };
  return {
    title: attachment
      ? `Close ${attachment.name} and show the list`
      : `Back to ${backLabel}`,
    onPress: () => {
      if (paneRef.current) {
        paneRef.current.leave(null, back);
      } else {
        back();
      }
    },
  };
};

/** Archive (`true`) or Unarchive, through the window when it takes that over. */
const archiver =
  (
    rootId: string | undefined,
    {
      onArchive,
      onChanged,
      onError,
    }: {
      onArchive: ((archived: boolean) => void) | undefined;
      onChanged: () => Promise<void>;
      onError: (message: string | null) => void;
    }
  ) =>
  (next: boolean): void => {
    const resolve = async (id: string) => {
      try {
        await inboxApi.resolve(id, next);
        await onChanged();
      } catch (error) {
        onError(apiWords(error, "The thread did not change."));
      }
    };
    onError(null);
    if (onArchive) {
      onArchive(next);
    } else if (hasText(rootId)) {
      void resolve(rootId);
    }
  };

/** Everything the open thread keeps and does, over its two elements. */
const useThreadPane = (
  props: PaneProps,
  bodyRef: RefObject<HTMLElement | null>,
  sectionRef: RefObject<HTMLElement | null>
) => {
  const { thread, onQuestions, onChanged, file, onOpenFile, onOpenGuide } =
    props;
  const facts = threadFacts(thread);
  const { root, asker } = facts;
  const [error, setError] = useState<string | null>(null);
  const [announced, announce] = useAnnouncer();

  const writes = { onQuestions, onChanged, onError: setError };
  const picks = useThreadPicks(thread, writes);
  const switches = useThreadDecisions(thread, picks.threadRef, writes);
  const folds = useThreadFolds(thread, props.lookSeq, bodyRef, announce);
  useLanding(thread, {
    landing: props.landing,
    onLanded: props.onLanded,
    unfold: folds.unfold,
    bodyRef,
    sectionRef,
  });
  const files = useThreadFiles(thread, {
    file,
    onOpenFile,
    onOpenGuide,
    onError: setError,
  });
  const reply = useThreadReply(thread, {
    facts,
    picks,
    files,
    bodyRef,
    onChanged,
    onError: setError,
    replyRequest: props.replyRequest,
    onReplyOpened: props.onReplyOpened,
  });

  const { chrome, updateChrome } = useThreadChrome(bodyRef);
  /** A file over the thread: full screen, or where it cannot sit beside it (a phone, a stacked window). */
  const { phone, fileStacked } = props;
  const fileCovers = file !== null && (files.full || phone || fileStacked);
  const { sightedIds, arrivalIds } = useSightings(thread, {
    seenThrough: props.seenThrough,
    onSeen: props.onSeen,
    folds,
    bodyRef,
    covered: props.covered || fileCovers,
    // On a phone the pill sits in the foot and covers none of the thread.
    pill: chrome.pill > 0 && !phone,
  });
  const arrivedIds = useArrivals(thread, bodyRef, announce, updateChrome);
  useOpeningPlace(thread.thread_id, bodyRef);
  const { fold } = folds;
  const fileId = file?.id;
  const settled = useMemo(
    () => ({ fold, thread, fileId, sightedIds }),
    [fold, thread, fileId, sightedIds]
  );
  useFoldAnchor(settled, folds, bodyRef, updateChrome);
  useMessageKeys(!folds.one, bodyRef, sectionRef);

  const archive = archiver(root?.id, {
    onArchive: props.onArchive,
    onChanged,
    onError: setError,
  });
  const attachment =
    (file && files.attachments.find((a) => a.id === file.id)) ?? null;
  const view: ThreadView = {
    thread,
    facts,
    folds,
    files,
    picks,
    switches,
    reply,
    sightedIds,
    arrivalIds,
    arrivedIds,
    decisions: props.decisions,
    onOpenDecisionPage: props.onOpenDecisionPage,
    onOpenGuide,
    openBesideId: file && !fileCovers ? file.id : null,
    delivered: deliveryLine(thread, {
      asker,
      checkedAt: props.sent?.checked_at ?? null,
      endedAsker: reply.askerEnded ? (reply.asking?.name ?? null) : null,
    }),
  };
  return { view, attachment, error, announced, chrome, archive };
};

export const ThreadPane = (given: ThreadPaneProps) => {
  const props = withDefaults(given);
  const { thread, file, row, onMarkRead, phone, onChanged } = props;
  const bodyRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const { view, attachment, error, announced, chrome, archive } = useThreadPane(
    props,
    bodyRef,
    sectionRef
  );
  const { facts, folds, files, picks, switches, reply } = view;
  const { asker, resolved } = facts;
  const { one, showNew, jumpTo } = folds;
  const subject = thread.subject ?? "(no subject)";
  const readAt = resolved ? null : (row?.read_at ?? null);
  const pill = showNew ? (
    <NewPill
      count={chrome.pill}
      onPress={() => {
        jumpToNew(bodyRef.current, true);
      }}
    />
  ) : null;
  const { card, setCard, keepDecision } = switches;
  return (
    <>
      <section
        ref={sectionRef}
        onPointerOver={titleIfClipped}
        className={`ib-pane${attachment ? " ib-withfile" : ""}`}
        aria-label={thread.subject ?? "Thread"}
        data-thread-id={thread.thread_id}
      >
        <ThreadHead
          frame={props}
          subject={subject}
          subjectShown={chrome.subject}
          facts={facts}
          folds={folds}
          row={resolved ? null : row}
          backFromFile={backFromFileOf(props, attachment, files)}
          onMarkRead={onMarkRead}
          onArchive={archive}
        />
        <div className={`ib-pbody${one ? "" : " ib-folding"}`} ref={bodyRef}>
          {/* A focus target (the way back's fallback, a stacked thread), never a tab stop. */}
          <h2 className="ib-subject" dir="auto" tabIndex={-1}>
            {subject}
          </h2>
          {readAt !== null && (
            <ReadLine
              thread={thread}
              readAt={readAt}
              asker={asker}
              onMarkRead={onMarkRead}
            />
          )}
          {!one && <ThreadMeta thread={thread} folds={folds} />}
          <ThreadMessages view={view} />
          {!phone && pill}
          <div className="ib-sr" aria-live="polite" data-fold-live="">
            {announced}
          </div>
        </div>
        <ThreadFoot
          thread={thread}
          facts={facts}
          files={files}
          reply={reply}
          error={error}
          pill={phone ? pill : null}
          bodyRef={bodyRef}
          onJump={jumpTo}
          onUnarchive={() => {
            archive(false);
          }}
          onChanged={onChanged}
        />
        {card && (
          <ThreadDecisionCard
            thread={thread}
            card={card}
            pending={picks.pending}
            onCancel={() => {
              setCard(null);
            }}
            onDone={keepDecision}
          />
        )}
      </section>
      {file && attachment && (
        <ThreadFile
          props={props}
          file={file}
          attachment={attachment}
          facts={facts}
          files={files}
          reply={reply}
        />
      )}
    </>
  );
};
