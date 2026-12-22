/** The messages of an open thread: folded lines, open messages with their question cards and files, and what stands between them. */

import type {
  InboxDecision,
  InboxMessageWire,
  InboxQuestion,
  InboxThread,
} from "@plannotator/core/inbox-types";
import { Fragment, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { labelledDivider } from "../aria";
import { foldSnippet, holdingsOf, isDelivered, snippetText } from "../folding";
import type { FoldSnippet, Holding } from "../folding";
import { agentName, fullTime, plural, whenTime } from "../format";
import { AuthorMark, DecisionDiamond, Icon } from "../icons";
import type { IconName } from "../icons";
import { useListenerIn } from "../lifecycle";
import {
  AttachmentTiles,
  AttachmentsCount,
  changedCount,
} from "./attachment-tiles";
import { GuideCard } from "./guide-card";
import { MessageBody } from "./message-body";
import {
  ReplacedQuestionCard,
  ReplacesLine,
  replacedBy,
  replacementOf,
} from "./replaced-question";
import { SessionEndedMark } from "./reply-route";
import {
  answersOf,
  heldUpBy,
  lastMessageOf,
  questionFootWords,
  settledIn,
  shownAnswer,
  takerName,
} from "./thread-model";
import type { DeliveryLine, Pending, ThreadFacts } from "./thread-model";
import type { ThreadFiles } from "./use-thread-files";
import type { ThreadFolds } from "./use-thread-folds";
import type {
  ThreadDecisions,
  ThreadPicks,
  ThreadReply,
} from "./use-thread-reply";

/** What every message of the thread is drawn from. */
export interface ThreadView {
  thread: InboxThread;
  facts: ThreadFacts;
  folds: ThreadFolds;
  files: ThreadFiles;
  picks: ThreadPicks;
  switches: ThreadDecisions;
  reply: ThreadReply;
  /** Arrivals seen on sight, those still to be seen, and those drawn with an entrance. */
  sightedIds: ReadonlySet<string>;
  arrivalIds: ReadonlySet<string>;
  arrivedIds: ReadonlySet<string>;
  /** The decisions this thread's questions recorded. */
  decisions: readonly InboxDecision[];
  onOpenDecisionPage: (decision: InboxDecision) => void;
  onOpenGuide: (messageId: string) => void;
  /** The file open beside the thread (never one that covers it): its tile says so. */
  openBesideId: string | null;
  delivered: DeliveryLine | null;
}

const FOLD_CHIP_ICONS: Partial<Record<Holding["kind"], IconName>> = {
  answered: "check",
  delivered: "check",
  files: "clip",
  annotations: "doc",
  guide: "book",
};
const FOLD_CHIP_CLASSES: Partial<Record<Holding["kind"], string>> = {
  open: "ib-fl-chip ib-fl-open",
  picks: "ib-fl-chip ib-fl-pick",
};

/** What a folded line says a message holds. */
const HoldingChips = ({ holdings }: { holdings: Holding[] }) => {
  if (holdings.length === 0) {
    return <span className="ib-fl-chips" />;
  }
  return (
    <span className="ib-fl-chips" data-holdings="">
      {holdings.map(({ kind, text }) => {
        const icon = FOLD_CHIP_ICONS[kind];
        return (
          <span
            key={kind}
            className={FOLD_CHIP_CLASSES[kind] ?? "ib-fl-chip"}
            data-holding={kind}
          >
            {icon ? <Icon name={icon} size={14} /> : null}
            {text}
          </span>
        );
      })}
    </span>
  );
};

/** A folded line's snippet: the message's first words, or the person's answers. */
const SnippetText = ({ snippet }: { snippet: FoldSnippet }) =>
  snippet.kind === "words"
    ? snippet.text
    : snippet.parts.map((part, index) => (
        <span key={part.id} className="ib-fl-ans">
          {index > 0 && <span className="ib-fl-sep"> · </span>}
          {part.prompt} <span className="ib-fl-arr">→</span>{" "}
          <b>{part.answer}</b>
        </span>
      ));

/** The middle of a long read run: one "N earlier messages" in place of its messages. */
const MiddleFold = ({ size, onOpen }: { size: number; onOpen: () => void }) => (
  <div className="ib-mfold" data-middle-fold="">
    <button
      type="button"
      className="ib-mfold-b"
      data-fold-head=""
      onClick={onOpen}
      aria-label={`Show ${plural(size, "earlier message")}`}
    >
      <span>
        <Icon name="stack" size={14} />
        {plural(size, "earlier message")}
      </span>
    </button>
  </div>
);

/** Who wrote a message and when, as its line and its header say it. */
interface Byline {
  isAgent: boolean;
  isNew: boolean;
  name: string;
  /** The day too when it is not today; the whole moment is on hover. */
  time: string;
  fullWhen: string;
}

const bylineOf = (message: InboxMessageWire, isNew: boolean): Byline => ({
  isAgent: message.author.kind === "agent",
  isNew,
  name: message.author.kind === "agent" ? agentName(message.author) : "You",
  time: whenTime(message.created_at),
  fullWhen: fullTime(message.created_at),
});

const SenderMark = ({ message }: { message: InboxMessageWire }) =>
  message.author.kind === "agent" ? (
    <AuthorMark author={message.author} big />
  ) : (
    <span className="ib-mk ib-big">
      <Icon name="reply" />
    </span>
  );

const isPickedNow = (pending: Pending, question: InboxQuestion): boolean => {
  const saving = pending.get(`${question.message_id}/${question.key}`);
  return saving === undefined ? question.state === "picked" : saving !== null;
};

const FoldedLine = ({
  message,
  byline: { isNew, name, time, fullWhen },
  view: { thread, facts, folds, picks },
}: {
  message: InboxMessageWire;
  byline: Byline;
  view: ThreadView;
}) => {
  const { toggleMessage } = folds;
  const holdings = holdingsOf(message, {
    delivered: facts.root ? isDelivered(message, facts.root) : false,
    picked: (q) => isPickedNow(picks.pending, q),
  });
  const snippet = foldSnippet(message, thread.messages);
  const words = snippetText(snippet);
  const holds =
    holdings.length > 0 ? `. ${holdings.map((h) => h.say).join(", ")}` : "";
  return (
    <button
      type="button"
      className={`ib-fline${isNew ? " ib-fl-unread" : ""}`}
      data-fold-head=""
      aria-expanded={false}
      aria-label={`${name}, ${time}${isNew ? ", new" : ""}${holds}. ${words}`}
      onClick={() => {
        toggleMessage(message.id);
      }}
    >
      <SenderMark message={message} />
      <span className="ib-fl-nm" data-clip="">
        {name}
      </span>
      <span
        className="ib-fl-sn"
        dir="auto"
        data-snippet={snippet.kind}
        title={words}
      >
        <SnippetText snippet={snippet} />
      </span>
      <HoldingChips holdings={holdings} />
      <span className="ib-fl-tm" title={fullWhen}>
        {isNew && <span className="ib-newtag">New</span>}
        {time}
      </span>
    </button>
  );
};

/** Who a message is to: the person, or the agent it answers or was sent to. */
const ToWords = ({
  message,
  view: { thread, facts, reply },
}: {
  message: InboxMessageWire;
  view: ThreadView;
}) => {
  if (message.author.kind === "agent") {
    return (
      <>
        to you
        {reply.askerEnded && message.id === reply.asking?.message.id && (
          <SessionEndedMark />
        )}
      </>
    );
  }
  return `to ${message.to ? takerName(thread, message, message.to) : facts.asker}`;
};

/**
 * An open message's sender. In a multi-message thread it is the fold button.
 * With an attachments count in it, the fold button cannot hold it (a button
 * inside a button): the button lies under the sender as its hit area, and the
 * sender's text (`cover`: hidden from screen readers, the button's label says
 * it) lets clicks through to it.
 */
const Sender = ({
  message,
  byline: { isNew, name, time },
  count,
  view,
}: {
  message: InboxMessageWire;
  byline: Byline;
  count: ReactElement | null;
  view: ThreadView;
}) => {
  const { one, toggleMessage } = view.folds;
  const cover = count !== null && !one;
  const to = <ToWords message={message} view={view} />;
  const mark = <SenderMark message={message} />;
  // Spans, not divs: in a multi-message thread this sits inside the fold button.
  const who = (
    <>
      {cover ? (
        <span className="ib-a11y-skip" aria-hidden="true">
          {mark}
        </span>
      ) : (
        mark
      )}
      <span className="ib-whobox">
        <span className="ib-who" aria-hidden={cover || undefined} data-clip="">
          <bdi>{name}</bdi>{" "}
          <span>
            in <bdi>{view.thread.project.name}</bdi>
          </span>
        </span>
        {count ? (
          <span className="ib-to ib-to-files">
            <span aria-hidden={cover || undefined}>{to}</span>
            {count}
          </span>
        ) : (
          <span className="ib-to">{to}</span>
        )}
      </span>
    </>
  );
  if (one) {
    return who;
  }
  const foldButton = (face?: ReactNode) => (
    <button
      type="button"
      className="ib-head"
      data-fold-head=""
      aria-expanded={true}
      aria-label={`${name}, ${time}${isNew ? ", new" : ""}. Fold this message`}
      onClick={() => {
        toggleMessage(message.id);
      }}
    >
      {face}
    </button>
  );
  return cover ? (
    <div className="ib-headwrap">
      {foldButton()}
      <span className="ib-head-face">{who}</span>
    </div>
  ) : (
    foldButton(who)
  );
};

const bandIdOf = (message: InboxMessageWire): string =>
  `ib-hatts-${message.id}`;

const filesOf = (message: InboxMessageWire, { files }: ThreadView) =>
  (message.attachments?.length ?? 0) > 0
    ? files.attachments.filter((a) => a.message_id === message.id)
    : [];

/** The header's band: the same tiles as the foot, under the sender. */
const FilesBand = ({
  message,
  open,
  view,
}: {
  message: InboxMessageWire;
  open: boolean;
  view: ThreadView;
}) => {
  const { files, folds, openBesideId } = view;
  const { openFromMessage } = files;
  const band = useRef<HTMLElement>(null);
  useListenerIn(band, "keydown", (event) => {
    folds.closeHeaderOnEscape(message.id, event);
  });
  return (
    <section
      ref={band}
      className="ib-hatts"
      id={bandIdOf(message)}
      aria-label="Attachments in this message"
      hidden={!open}
      data-header-band={message.id}
    >
      {open && (
        <>
          <AttachmentTiles
            attachments={filesOf(message, view)}
            annotationCounts={files.countsByPath}
            onOpen={openFromMessage}
            openId={openBesideId}
            placement="header"
          />
          <p className="ib-hatts-note">Also at the end of the message.</p>
        </>
      )}
    </section>
  );
};

/** The message's words with its question cards, wired to the thread's picks and switches. */
const Words = ({
  message,
  isLive,
  view: { thread, folds, files, picks, switches },
}: {
  message: InboxMessageWire;
  /** An agent's message the person can still answer. */
  isLive: boolean;
  view: ThreadView;
}) => {
  const { pending, pick } = picks;
  const { setCard } = switches;
  const { jumpTo } = folds;
  const { openFromMessage } = files;
  const questions = message.questions ?? [];
  const find = (key: string) => questions.find((q) => q.key === key);
  // Something is left to answer: a question neither sent nor superseded.
  const asks = questions.some(
    (q) => q.state === "open" || q.state === "picked"
  );
  return (
    <MessageBody
      message={message}
      projectRoot={thread.project.root}
      repo={thread.project.repo ?? null}
      onOpenAttachment={openFromMessage}
      readOnly={!isLive || !asks}
      answers={answersOf(message, pending)}
      onPick={(key, answer) => {
        pick(message.id, key, answer);
      }}
      footerFor={(key) => questionFootWords(thread, find(key))}
      recordingOf={switches.recordingOf(message)}
      onToggleDecision={switches.toggleDecision(message.id)}
      onOpenDecision={(key, anchor) => {
        setCard({ messageId: message.id, key, anchor });
      }}
      renderReplacedCard={(key, number) => {
        const question = find(key);
        const replacement =
          question && replacementOf(thread.messages, question);
        return question && replacement ? (
          <ReplacedQuestionCard
            question={question}
            number={number}
            total={questions.length}
            replacement={replacement}
            answer={shownAnswer(pending, question)}
            onJump={jumpTo}
          />
        ) : undefined;
      }}
      renderReplacesLine={(key) => {
        const question = find(key);
        const old = question ? replacedBy(thread.messages, question) : [];
        return old.length > 0 ? (
          <ReplacesLine old={old} onJump={jumpTo} />
        ) : null;
      }}
    />
  );
};

/** "Settled: …": the decisions this message's questions recorded. */
const SettledLines = ({
  message,
  view: { decisions, onOpenDecisionPage },
}: {
  message: InboxMessageWire;
  view: ThreadView;
}) =>
  settledIn(message, decisions).map(({ key, decision }) => (
    <p className="ib-settled" key={key} data-question-settled={key}>
      <DecisionDiamond />
      <span>
        Settled:{" "}
        <a
          href={`#decisions=${decision.project_id}&decision=${decision.id}`}
          onClick={(event) => {
            event.preventDefault();
            onOpenDecisionPage(decision);
          }}
        >
          {decision.text}
        </a>
      </span>
    </p>
  ));

/** What the agent's latest message holds up while it waits. */
const HoldsUp = ({
  held,
  isLive,
  open,
  onToggle,
}: {
  held: readonly string[];
  isLive: boolean;
  open: boolean;
  onToggle: () => void;
}) => {
  if (held.length === 0) {
    return null;
  }
  return (
    <>
      {isLive && (
        <div className="ib-waitfoot">
          <b>Waiting on this answer</b>
          <span className="ib-badge">Holds up {held.length}</span>
          <span className="ib-sp" />
          <button
            type="button"
            className="ib-mut"
            onClick={onToggle}
            aria-expanded={open}
          >
            {open ? "Hide" : "Show"}{" "}
            <Icon name={open ? "chevR" : "chevD"} size={14} />
          </button>
        </div>
      )}
      {open && (
        <ul className="ib-holds">
          {held.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </>
  );
};

const Delivered = ({ line }: { line: DeliveryLine }) => (
  <div className="ib-delivered" data-delivery={line.state}>
    <Icon name={line.ended ? "clock" : "check"} size={14} />
    {line.text}
  </div>
);

const SenderTime = ({
  byline: { isNew, time, fullWhen },
  onReply,
}: {
  byline: Byline;
  /** Absent: nothing here takes a reply. */
  onReply: (() => void) | undefined;
}) => (
  <div className="ib-tm">
    {isNew && <span className="ib-newtag">New</span>}
    <span title={fullWhen}>{time}</span>
    {onReply && (
      <button
        type="button"
        className="ib-mut"
        onClick={onReply}
        title="Reply"
        aria-label="Reply"
      >
        <Icon name="reply" size={15} />
      </button>
    )}
  </div>
);

const OpenMessage = ({
  message,
  byline,
  holds,
  view,
}: {
  message: InboxMessageWire;
  byline: Byline;
  /** The agent's latest message's "Waiting on this answer". */
  holds: ReactNode;
  view: ThreadView;
}) => {
  const { facts, folds, files, reply, delivered, onOpenGuide } = view;
  const { setHeaderOpen, closeHeaderOnEscape } = folds;
  const { openFromMessage } = files;
  const { isAgent } = byline;
  const isLive = isAgent && facts.isLive(message);
  const attached = isAgent && (message.attachments?.length ?? 0) > 0;
  // An agent message with files says so in its header (design record
  // "inbox-attachments-header", variant Count): a count in the "to you" line
  // opens the same tiles as the foot, in a band under the sender.
  const own = attached ? filesOf(message, view) : [];
  const filesOpen = attached && folds.headerOpen.has(message.id);
  return (
    <>
      <div className="ib-sender">
        <Sender
          message={message}
          byline={byline}
          view={view}
          count={
            attached ? (
              <AttachmentsCount
                messageId={message.id}
                count={Math.max(message.attachments?.length ?? 0, own.length)}
                changed={changedCount(own)}
                open={filesOpen}
                controls={bandIdOf(message)}
                onToggle={() => {
                  setHeaderOpen(message.id, !filesOpen);
                }}
                onKeyDown={(event) => {
                  closeHeaderOnEscape(message.id, event);
                }}
              />
            ) : null
          }
        />
        <SenderTime
          byline={byline}
          onReply={isLive ? reply.openBox : undefined}
        />
      </div>
      <div className="ib-msg">
        {attached && (
          <FilesBand message={message} open={filesOpen} view={view} />
        )}
        <Words message={message} isLive={isLive} view={view} />
        <SettledLines message={message} view={view} />
        {attached && (
          <AttachmentTiles
            attachments={own}
            annotationCounts={files.countsByPath}
            onOpen={openFromMessage}
            openId={view.openBesideId}
          />
        )}
        {message.guide && (
          <GuideCard
            guide={message.guide}
            onOpen={() => {
              onOpenGuide(message.id);
            }}
          />
        )}
        {holds}
        {delivered && message === lastMessageOf(view.thread) && (
          <Delivered line={delivered} />
        )}
      </div>
    </>
  );
};

/** An attribute with no value, there or not. */
const flag = (on: boolean): "" | undefined => (on ? "" : undefined);

/** One message, folded to a line or open. The element stays the same through both. */
const Message = ({
  message,
  isNew,
  holds,
  view,
}: {
  message: InboxMessageWire;
  isNew: boolean;
  holds: ReactNode;
  view: ThreadView;
}) => {
  const { folds } = view;
  const { id } = message;
  const open = folds.one || !folds.fold.folded.has(id);
  const byline = bylineOf(message, isNew);
  return (
    <article
      className={open ? "ib-message" : "ib-message ib-folded"}
      data-author={message.author.kind}
      data-message-article={id}
      data-folded={flag(!open)}
      data-open={flag(open && !folds.one)}
      data-new={flag(isNew)}
      data-sighted={flag(view.sightedIds.has(id))}
      data-arrival={flag(view.arrivalIds.has(id))}
      data-arrived={flag(view.arrivedIds.has(id))}
      tabIndex={-1}
    >
      {open ? (
        <OpenMessage
          message={message}
          byline={byline}
          holds={holds}
          view={view}
        />
      ) : (
        <FoldedLine message={message} byline={byline} view={view} />
      )}
    </article>
  );
};

export const ThreadMessages = ({ view }: { view: ThreadView }) => {
  const { thread, facts, folds } = view;
  const { fold, hiddenNow, fresh, showNew, revealRun } = folds;
  const [holdsOpen, setHoldsOpen] = useState(false);
  const firstNew = thread.messages.findIndex((m) => fresh.has(m.id));
  return thread.messages.map((message, index) => {
    const run = fold.hidden.findIndex(
      (ids, i) => !fold.revealed.has(i) && ids[0] === message.id
    );
    const isNew = showNew && fresh.has(message.id);
    return (
      <Fragment key={message.id}>
        {run !== -1 && (
          <MiddleFold
            size={fold.hidden[run]?.length ?? 0}
            onOpen={() => {
              revealRun(run);
            }}
          />
        )}
        {/* "New since you looked", above the first new message (not above the first message of the thread). */}
        {isNew && index > 0 && firstNew === index && (
          <div
            className="ib-newdiv"
            data-new-divider=""
            {...labelledDivider(
              `New since you looked: ${plural(fresh.size, "message")}`
            )}
          >
            New since you looked
          </div>
        )}
        {!hiddenNow.has(message.id) && (
          <Message
            message={message}
            isNew={isNew}
            view={view}
            holds={
              message === facts.lastAgent ? (
                <HoldsUp
                  held={heldUpBy(message)}
                  isLive={facts.isLive(message)}
                  open={holdsOpen}
                  onToggle={() => {
                    setHoldsOpen((v) => !v);
                  }}
                />
              ) : null
            }
          />
        )}
      </Fragment>
    );
  });
};
