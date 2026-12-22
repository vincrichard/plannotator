/** The foot of an open thread: the reply box and its Send, where the reply goes, New message, and what went wrong. */

import type { InboxThread } from "@plannotator/core/inbox-types";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { statusRegion } from "../aria";
import { plural } from "../format";
import { Icon } from "../icons";
import { hasText } from "../values";
import { AnnotationsChip } from "./annotations-chip";
import {
  NewMessageButton,
  NewMessageComposer,
  NewMessagePopover,
} from "./new-message";
import { ChangedNotice, StaleGuard } from "./replaced-question";
import type { JumpTarget } from "./replaced-question";
import { AskerEndedNote, RouteChoice } from "./reply-route";
import { lastMessageOf } from "./thread-model";
import type { ThreadFacts } from "./thread-model";
import { scrollToEnd } from "./thread-scroll";
import type { ThreadFiles } from "./use-thread-files";
import type { ThreadReply } from "./use-thread-reply";

interface FootProps {
  thread: InboxThread;
  facts: ThreadFacts;
  files: ThreadFiles;
  reply: ThreadReply;
}

/**
 * What a Send does with the questions left unanswered: "↷ 3 unanswered
 * questions will be skipped · Keep open", or, after Keep open, "3 unanswered
 * questions stay open · Skip them". Nothing when none is unanswered.
 */
const SkipChip = ({
  reply: { unanswered: count, keepOpen, toggleKeepOpen },
}: {
  reply: ThreadReply;
}) => {
  if (count === 0) {
    return null;
  }
  const them = count === 1 ? "it" : "them";
  return (
    <span className="ib-skipchip" data-skip-chip={keepOpen ? "keep" : "skip"}>
      {/* The icon and the sentence are one item, so where the chip wraps (a narrow reply box) the icon stays with its words. */}
      <span className="ib-skip-s">
        {!keepOpen && <Icon name="forward" size={14} />}
        {keepOpen
          ? `${plural(count, "unanswered question")} ${count === 1 ? "stays" : "stay"} open`
          : `${plural(count, "unanswered question")} will be skipped`}
      </span>
      <button type="button" onClick={toggleKeepOpen} data-skip-toggle="">
        {keepOpen ? `Skip ${them}` : "Keep open"}
      </button>
    </span>
  );
};

/** An archived thread's line, and the way out of the archive. */
const ArchivedLine = ({
  words,
  cameBack,
  onUnarchive,
}: {
  words: string;
  cameBack: boolean;
  onUnarchive: () => void;
}) => (
  <div
    className={cameBack ? "ib-acts ib-archnote" : "ib-acts"}
    data-came-back={cameBack ? "" : undefined}
  >
    <span className="ib-st">{words}</span>
    <button type="button" className="ib-btn" onClick={onUnarchive}>
      Unarchive
    </button>
  </div>
);

const SendButton = ({
  reply: { sendRef, send, sending },
}: {
  reply: ThreadReply;
}) => (
  <button
    type="button"
    className="ib-btn ib-pri"
    ref={sendRef}
    onClick={() => {
      send({});
    }}
    disabled={sending}
  >
    <Icon name="send" size={15} />
    Send
  </button>
);

const NewMessage = ({
  archived,
  reply: { live, newMessage, pressNewMessage },
}: {
  archived: boolean;
  reply: ThreadReply;
}) =>
  archived ? null : (
    <NewMessageButton live={live} mode={newMessage} onClick={pressNewMessage} />
  );

/** The choice at Send, when the session that asked has ended. */
const Route = ({
  thread,
  reply: { asking, route, setRoute, sending, send, routeBack },
}: Pick<FootProps, "thread" | "reply">) =>
  asking && (
    <RouteChoice
      name={`route-${thread.thread_id}`}
      asking={asking}
      project={thread.project.name}
      state={route}
      sending={sending}
      onSelect={(id) => {
        setRoute((current) => ({ ...current, selected: id, error: null }));
      }}
      onSubmit={() => {
        send({ routed: true });
      }}
      onBack={routeBack}
      onShowAll={() => {
        setRoute((current) => ({ ...current, showAll: true }));
      }}
    />
  );

/** What rides the Send, under the reply's words. */
const ReplyChips = ({ files, reply }: Pick<FootProps, "files" | "reply">) => {
  const { picksCount, dropped, unanswered, keepOpen } = reply;
  const {
    records,
    attachments,
    takesAnnotations,
    editRecord,
    removeRecord,
    openRecord,
  } = files;
  if (
    picksCount === 0 &&
    dropped.length === 0 &&
    !takesAnnotations &&
    unanswered === 0
  ) {
    return null;
  }
  return (
    <div className={`ib-rfoot${keepOpen ? " ib-keep" : ""}`}>
      {picksCount > 0 && (
        <span className="ib-rchip" data-picks-chip="">
          <Icon name="check" size={13} />
          {plural(picksCount, "pick")}
        </span>
      )}
      <SkipChip reply={reply} />
      {dropped.length > 0 && (
        <span
          className="ib-rchip ib-dropped"
          data-dropped-picks-chip=""
          title="Replaced; this pick won't be sent"
        >
          {plural(dropped.length, "pick")} on a replaced question
        </span>
      )}
      {takesAnnotations && (
        <AnnotationsChip
          records={records}
          attachments={attachments}
          onEdit={editRecord}
          onRemove={removeRecord}
          onOpen={openRecord}
        />
      )}
    </div>
  );
};

/** Cmd/Ctrl+Enter sends (or goes to the open choice); Escape closes the choice, then the box. */
const replyKeys =
  ({ route, setRoute, routeBack, send, closeBox }: ThreadReply) =>
  (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (route.open) {
        setRoute((current) => ({ ...current, focus: current.focus + 1 }));
      } else {
        send({});
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (route.open) {
        routeBack();
      } else {
        closeBox();
      }
    }
  };

const ReplyBox = ({
  thread,
  facts: { asker, archived },
  files,
  reply,
  noteId,
  onJump,
}: FootProps & {
  /** The note that says the session that asked has ended, while it shows. */
  noteId: string | undefined;
  onJump: (target: JumpTarget) => void;
}) => {
  const { box, textRef, staleQuestions, skipping, unanswered, route } = reply;
  const { writeReply, closeBox } = reply;
  const onKeyDown = replyKeys(reply);
  return (
    <>
      <div className="ib-reply-l">
        Reply to {asker} in {thread.project.name}
      </div>
      {staleQuestions.length > 0 && (
        <ChangedNotice
          questions={staleQuestions}
          thread={thread}
          onJump={onJump}
        />
      )}
      <div className="ib-rbox">
        <textarea
          ref={textRef}
          className="ib-rtext"
          aria-label={`Reply to ${asker}`}
          aria-describedby={noteId}
          placeholder="Write a reply"
          value={box.text}
          rows={2}
          onChange={(event) => {
            writeReply(event.target.value);
          }}
          onKeyDown={onKeyDown}
        />
        <ReplyChips files={files} reply={reply} />
      </div>
      <output className="ib-sr">
        {skipping
          ? `${plural(unanswered, "unanswered question")} will be skipped when you send.`
          : ""}
      </output>
      {route.open && reply.asking ? (
        <Route thread={thread} reply={reply} />
      ) : (
        <div className="ib-acts">
          <SendButton reply={reply} />
          <button type="button" className="ib-btn ib-ghost" onClick={closeBox}>
            Cancel
          </button>
          <span className="ib-sp" />
          <NewMessage archived={archived} reply={reply} />
        </div>
      )}
    </>
  );
};

/** The foot at rest: Reply, and Send when picks or annotations wait. */
const RestingFoot = ({
  archived,
  reply,
  pill,
}: {
  archived: boolean;
  reply: ThreadReply;
  pill: ReactNode;
}) => {
  const { waiting, unanswered, keepOpen, openBox } = reply;
  return (
    <div className="ib-acts">
      {waiting && <span className="ib-st">Not sent</span>}
      {waiting && <SendButton reply={reply} />}
      <button type="button" className="ib-btn" onClick={openBox}>
        <Icon name="reply" size={15} />
        {waiting ? "Edit the reply" : "Reply"}
      </button>
      <NewMessage archived={archived} reply={reply} />
      {waiting && unanswered > 0 && (
        <>
          <span className="ib-sp" />
          <span className={keepOpen ? "ib-keep" : undefined}>
            <SkipChip reply={reply} />
          </span>
        </>
      )}
      {/* A phone has no room to float the pill over the messages (it sat on a sender's row): it sits in this
      row's empty middle, laid over it, so the foot and the thread's view keep their size and Reply stays put.
      With Send waiting the row has no empty middle, and no pill. */}
      {!waiting && pill}
    </div>
  );
};

/** A replaced pick, read before anything goes. */
const Guard = ({
  thread,
  files,
  reply,
  onJump,
}: Pick<FootProps, "thread" | "files" | "reply"> & {
  onJump: (target: JumpTarget) => void;
}) => {
  const { staleQuestions, words, picksCount, acknowledgeStale } = reply;
  const { send, sendRef, textRef } = reply;
  return (
    <StaleGuard
      questions={staleQuestions}
      thread={thread}
      words={words}
      otherPicks={picksCount}
      annotations={files.records.length}
      onAnswerNew={(target) => {
        acknowledgeStale();
        requestAnimationFrame(() => {
          onJump(target);
        });
      }}
      onSendAnyway={() => {
        acknowledgeStale();
        send({ despiteReplaced: true });
      }}
      onKeepEditing={() => {
        acknowledgeStale();
        requestAnimationFrame(() => {
          (sendRef.current ?? textRef.current)?.focus();
        });
      }}
    />
  );
};

/**
 * The note that the session that asked has ended sits at the top of the foot
 * before the person replies: with the reply box open, or with something
 * waiting to send, or while the agent's message is the last one. Never over
 * the choice, the stale guard, a New message, or a resolved thread; once the
 * person's reply is the last message, its own line says where it went.
 */
const notesTheAsker = (thread: InboxThread, reply: ThreadReply): boolean =>
  reply.askerEnded &&
  !reply.route.open &&
  !reply.guarded &&
  reply.newMessage?.kind !== "compose" &&
  (reply.box.open ||
    reply.waiting ||
    lastMessageOf(thread)?.author.kind !== "person");

export const ThreadFoot = ({
  thread,
  facts,
  files,
  reply,
  error,
  pill,
  bodyRef,
  onJump,
  onUnarchive,
  onChanged,
}: FootProps & {
  error: string | null;
  /** The "↓ N new" pill, where it sits in the foot. */
  pill: ReactNode;
  bodyRef: RefObject<HTMLElement | null>;
  onJump: (target: JumpTarget) => void;
  onUnarchive: () => void;
  onChanged: () => Promise<void>;
}) => {
  const { root, asker, archived, cameBack, resolved } = facts;
  const { asking, newMessage, setNewMessage, route, box, guarded } = reply;
  const { openBox } = reply;
  const noteId = `ib-asker-note-${thread.thread_id}`;
  const showNote = notesTheAsker(thread, reply);

  const stage = (): ReactNode => {
    if (resolved) {
      return (
        <ArchivedLine
          words={`Archived. The next message from ${asker} starts a new thread.`}
          cameBack={false}
          onUnarchive={onUnarchive}
        />
      );
    }
    if (guarded) {
      return (
        <Guard thread={thread} files={files} reply={reply} onJump={onJump} />
      );
    }
    if (newMessage?.kind === "compose") {
      return (
        <NewMessageComposer
          key={newMessage.target.session}
          thread={thread}
          target={newMessage.target}
          onCancel={() => {
            setNewMessage(null);
          }}
          onSent={async () => {
            setNewMessage(null);
            await onChanged();
            scrollToEnd(bodyRef.current);
          }}
        />
      );
    }
    if (box.open) {
      return (
        <ReplyBox
          thread={thread}
          facts={facts}
          files={files}
          reply={reply}
          noteId={showNote ? noteId : undefined}
          onJump={onJump}
        />
      );
    }
    if (route.open && asking) {
      return <Route thread={thread} reply={reply} />;
    }
    return <RestingFoot archived={archived} reply={reply} pill={pill} />;
  };

  return (
    <div className="ib-pfoot">
      {/* One status region, always mounted, so a screen reader announces the note when it appears. */}
      <div id={noteId} data-asker-note="" {...statusRegion}>
        {showNote && asking && (
          <AskerEndedNote
            asking={asking}
            project={thread.project.name}
            anyLive={reply.anyOtherLive}
          />
        )}
      </div>
      {cameBack && (
        <ArchivedLine
          words={`Archived · ${asker} wrote after you archived it. Your reply goes to it; the thread stays archived.`}
          cameBack
          onUnarchive={onUnarchive}
        />
      )}
      {stage()}
      {!archived && (
        <NewMessagePopover
          thread={thread}
          asker={asker}
          askerHost={root?.author.kind === "agent" ? root.author.host : null}
          live={reply.live}
          mode={newMessage}
          onPick={(target) => {
            setNewMessage({ kind: "compose", target });
          }}
          onReplyInstead={openBox}
          onClose={() => {
            setNewMessage(null);
          }}
        />
      )}
      {hasText(error) && (
        <div className="ib-error" role="alert">
          {error}
        </div>
      )}
      {reply.refused.map((entry) => (
        <output
          className="ib-error"
          key={entry.key}
          data-question-decision-refused={entry.key}
        >
          Not recorded as a decision: {entry.message.replace(/\.$/u, "")}. The
          answer was sent.
        </output>
      ))}
    </div>
  );
};
