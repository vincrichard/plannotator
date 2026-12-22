import type { InboxDecision } from "@plannotator/core/inbox-types";
import { useId, useRef, useState } from "react";

import type {
  DecisionProjectCounts,
  DecisionsModel,
  ProjectFolder,
  WaitingDecision,
} from "../api";
import {
  agentName,
  dateTime,
  dayWords,
  formatCount,
  shortTime,
} from "../format";
import { DecisionDiamond, Icon } from "../icons";
import { useListenerIn, withCleanup } from "../lifecycle";
import { useNarrowerThan } from "../narrower";
import { SidebarTrigger } from "../shell/sidebar";
import { hasText, reversed } from "../values";
import { DecisionsProjectPicker } from "./decisions-project-picker";

/**
 * Below this page width the wide decision row (a 22 px mark, the text, then
 * 300, 120 and 90 px columns) leaves the text too little room, so the page
 * draws the two-line rows. At 1280 px and wider with the default sidebar the
 * page is wider than this and keeps the five columns.
 */
export const DECISION_ROWS_MIN_WIDTH = 960;

/**
 * The project's decisions (the window record's 3.2): a project switch, then
 * Waiting (questions that record a decision once answered and sent),
 * Settled (what holds), and "Replaced or retired" folded with its history.
 * A row opens beside the list, the list narrowing as it does for a thread,
 * with the decision's words, why, where it came from and when, and Retire
 * and Replace for one that holds. No star, no other actions.
 */

export interface DecisionsPageProps {
  projects: readonly ProjectFolder[];
  project: ProjectFolder;
  model: DecisionsModel | null;
  error: string | null;
  openId: string | null;
  onProject: (projectId: string) => void;
  onOpen: (decisionId: string | null) => void;
  onOpenThread: (threadId: string) => void;
  onRetire: (decision: InboxDecision) => Promise<void>;
  onReplace: (
    decision: InboxDecision,
    text: string,
    reason: string
  ) => Promise<void>;
  /** A phone (phone.ts): two-line rows, and an open decision takes the window with a Back button. */
  phone?: boolean;
  /** A window too narrow for the Decisions list beside an open decision (stack.ts): the decision covers the list and leads with the way back. */
  stacked?: boolean;
  /** Every project's waiting and settled counts, for the project switch (the Decisions route's `project_counts`). */
  counts?: ReadonlyMap<string, DecisionProjectCounts> | null;
  /** The home folder, for the switch's `~/…` paths. */
  home?: string | null;
}

/** Who and how, in the row's two muted columns. */
const SOURCE_WORDS: Record<
  InboxDecision["source"]["kind"],
  (decision: InboxDecision, agent: string) => { who: string; how: string }
> = {
  answer: (_decision, agent) => ({
    who: `From your answer to ${agent}`,
    how: "Recorded at Send",
  }),
  agent: (_decision, agent) => ({
    who: `Recorded by ${agent}`,
    how: "record_decision",
  }),
  person: (decision) => ({
    who: "Written by you",
    how: hasText(decision.replaces_id) ? "Replace" : "Written",
  }),
};

const sourceWords = (decision: InboxDecision): { who: string; how: string } => {
  const { kind, agent } = decision.source;
  return SOURCE_WORDS[kind](
    decision,
    agentName(agent ? { kind: "agent", ...agent } : null)
  );
};

/** The decision another one names, when the page holds it. */
const decisionById = (
  all: readonly InboxDecision[],
  id: string | null | undefined
): InboxDecision | undefined =>
  hasText(id) ? all.find((d) => d.id === id) : undefined;

const STATE_WORDS: Record<InboxDecision["state"], string> = {
  current: "Settled",
  replaced: "Replaced",
  retired: "Retired",
};

const WaitingRow = ({
  item,
  narrow,
  onOpenThread,
}: {
  item: WaitingDecision;
  narrow: boolean;
  onOpenThread: () => void;
}) => {
  const asked = `Asked by ${agentName(item.agent ? { kind: "agent", ...item.agent } : null)}, ${dayWords(item.asked_at)}`;
  if (narrow) {
    return (
      <div
        className="ib-drow ib-w ib-dnarrow"
        data-waiting-question={item.question_id}
      >
        <DecisionDiamond />
        <span className="ib-dtxt">
          <span className="ib-st">{item.prompt}</span>
          <span className="ib-src">{asked}</span>
        </span>
        <button type="button" className="ib-btn ib-sm" onClick={onOpenThread}>
          Open
        </button>
      </div>
    );
  }
  return (
    <div className="ib-drow ib-w" data-waiting-question={item.question_id}>
      <DecisionDiamond />
      <span className="ib-st">{item.prompt}</span>
      <span className="ib-src">{asked}</span>
      <span />
      <span className="ib-act">
        <button type="button" className="ib-btn ib-sm" onClick={onOpenThread}>
          Open
        </button>
      </span>
    </div>
  );
};

const DecisionRow = ({
  decision,
  narrow,
  selected,
  onOpen,
}: {
  decision: InboxDecision;
  narrow: boolean;
  selected: boolean;
  onOpen: () => void;
}) => {
  const { who, how } = sourceWords(decision);
  const when = shortTime(decision.changed_at ?? decision.created_at);
  const ended =
    decision.state === "current" ? null : STATE_WORDS[decision.state];
  return (
    <button
      type="button"
      className={`ib-drow${narrow ? " ib-dnarrow" : ""}${selected ? " ib-sel" : ""}${hasText(ended) ? " ib-ended" : ""}`}
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
      data-decision-id={decision.id}
      data-decision-state={decision.state}
    >
      <DecisionDiamond />
      {narrow ? (
        <span className="ib-dtxt">
          <span className="ib-st">{decision.text}</span>
          <span className="ib-src">
            {hasText(ended) ? `${ended} · ` : ""}
            {who} · {when}
          </span>
        </span>
      ) : (
        <>
          <span className="ib-st">{decision.text}</span>
          <span className="ib-src">
            {hasText(ended) ? `${ended} · ${who}` : who}
          </span>
          <span className="ib-src">{how}</span>
          <span className="ib-when">{when}</span>
        </>
      )}
    </button>
  );
};

/** The pane's head: the way back where it covers the list, the decision's state, and Close beside the list. */
const PaneHead = ({
  state,
  phone,
  stacked,
  onClose,
}: {
  state: InboxDecision["state"];
  phone: boolean;
  stacked: boolean;
  onClose: () => void;
}) => (
  <div className="ib-phead">
    {phone && (
      <button
        type="button"
        className="ib-pback"
        onClick={onClose}
        aria-label="Back to Decisions"
        data-phone-back=""
      >
        <Icon name="chevL" size={18} />
        <span className="ib-pback-l">Decisions</span>
      </button>
    )}
    {/* A stacked decision covers the list: the way back leads, where the list was. */}
    {stacked && !phone && (
      <>
        <button
          type="button"
          className="ib-pback"
          onClick={onClose}
          aria-label="Back to Decisions"
          title="Back to Decisions"
          data-stack-back=""
        >
          <Icon name="chevL" size={16} />
          <span className="ib-pback-l">Decisions</span>
        </button>
        <span className="ib-vsep" aria-hidden="true" />
      </>
    )}
    <span className="ib-dstate">
      <DecisionDiamond />
      {STATE_WORDS[state]}
    </span>
    <span className="ib-sp" />
    {!phone && !stacked && (
      <button
        type="button"
        className="ib-iconbtn"
        onClick={onClose}
        title="Close"
        aria-label="Close the decision"
      >
        <Icon name="x" />
      </button>
    )}
  </div>
);

const DecisionLink = ({
  decision,
  onOpen,
}: {
  decision: InboxDecision;
  onOpen: (id: string) => void;
}) => (
  <button
    type="button"
    className="ib-link"
    onClick={() => {
      onOpen(decision.id);
    }}
  >
    {decision.text}
  </button>
);

const DecisionFacts = ({
  decision,
  all,
  onOpen,
  onOpenThread,
}: {
  decision: InboxDecision;
  all: readonly InboxDecision[];
  onOpen: (id: string) => void;
  onOpenThread: (threadId: string) => void;
}) => {
  const { thread_id: threadId } = decision.source;
  const replaces = decisionById(all, decision.replaces_id);
  const replacement = decisionById(all, decision.replacement_id);
  const changed = dateTime(decision.changed_at ?? decision.created_at);
  return (
    <dl className="ib-dfacts">
      <dt>Why</dt>
      <dd>
        {decision.reason ?? <span className="ib-mut">No reason given.</span>}
      </dd>
      <dt>Source</dt>
      <dd>
        <span>{sourceWords(decision).who}</span>
        {hasText(threadId) && (
          <button
            type="button"
            className="ib-link"
            onClick={() => {
              onOpenThread(threadId);
            }}
          >
            Open the thread
          </button>
        )}
      </dd>
      <dt>Recorded</dt>
      <dd>{dateTime(decision.created_at)}</dd>
      {replaces && (
        <>
          <dt>Replaces</dt>
          <dd>
            <DecisionLink decision={replaces} onOpen={onOpen} />
          </dd>
        </>
      )}
      {decision.state === "replaced" && (
        <>
          <dt>Replaced</dt>
          <dd>
            {changed}
            {replacement && (
              <>
                {" by "}
                <DecisionLink decision={replacement} onOpen={onOpen} />
              </>
            )}
          </dd>
        </>
      )}
      {decision.state === "retired" && (
        <>
          <dt>Retired</dt>
          <dd>{changed}</dd>
        </>
      )}
    </dl>
  );
};

/** What replaces the decision. Escape gives it up, and is used up doing so. */
const ReplaceForm = ({
  text,
  reason,
  busy,
  onText,
  onReason,
  onSubmit,
  onCancel,
}: {
  text: string;
  reason: string;
  busy: boolean;
  onText: (text: string) => void;
  onReason: (reason: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) => {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  useListenerIn(form, "keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onCancel();
    }
  });
  return (
    <form
      className="ib-dform"
      ref={form}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label htmlFor={`${id}-text`}>Decision</label>
      <textarea
        id={`${id}-text`}
        className="ib-ta"
        rows={2}
        value={text}
        autoFocus
        onChange={(event) => {
          onText(event.target.value);
        }}
      />
      <label htmlFor={`${id}-reason`}>
        Why <span>(optional)</span>
      </label>
      <textarea
        id={`${id}-reason`}
        className="ib-ta"
        rows={2}
        value={reason}
        onChange={(event) => {
          onReason(event.target.value);
        }}
      />
      <div className="ib-acts">
        <button type="submit" className="ib-btn ib-pri" disabled={busy}>
          Replace
        </button>
        <button type="button" className="ib-btn ib-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
};

const DecisionPane = ({
  decision,
  all,
  onClose,
  onOpen,
  onOpenThread,
  onRetire,
  onReplace,
  phone,
  stacked,
}: {
  decision: InboxDecision;
  all: readonly InboxDecision[];
  onClose: () => void;
  onOpen: (id: string) => void;
  onOpenThread: (threadId: string) => void;
  onRetire: (decision: InboxDecision) => Promise<void>;
  onReplace: (
    decision: InboxDecision,
    text: string,
    reason: string
  ) => Promise<void>;
  phone: boolean;
  stacked: boolean;
}) => {
  const [replacing, setReplacing] = useState(false);
  const [text, setText] = useState(decision.text);
  const [reason, setReason] = useState(decision.reason ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Another decision, or this one rewritten: start from what it says now.
  const [shown, setShown] = useState(decision);
  if (
    shown.id !== decision.id ||
    shown.text !== decision.text ||
    shown.reason !== decision.reason
  ) {
    setShown(decision);
    setReplacing(false);
    setText(decision.text);
    setReason(decision.reason ?? "");
    setError(null);
  }

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    await withCleanup(
      async () => {
        try {
          await action();
        } catch (error_) {
          setError(
            error_ instanceof Error ? error_.message : "Nothing changed."
          );
        }
      },
      () => {
        setBusy(false);
      }
    );
  };

  return (
    <section
      className="ib-pane ib-dpane"
      aria-label={decision.text}
      data-decision-pane={decision.id}
    >
      <PaneHead
        state={decision.state}
        phone={phone}
        stacked={stacked}
        onClose={onClose}
      />
      <div className="ib-pbody">
        <h2 className="ib-subject">{decision.text}</h2>
        <DecisionFacts
          decision={decision}
          all={all}
          onOpen={onOpen}
          onOpenThread={onOpenThread}
        />
      </div>
      {decision.state === "current" && (
        <div className="ib-pfoot">
          {replacing ? (
            <ReplaceForm
              text={text}
              reason={reason}
              busy={busy}
              onText={setText}
              onReason={setReason}
              onSubmit={() => {
                void run(async () => {
                  await onReplace(decision, text, reason);
                });
              }}
              onCancel={() => {
                setReplacing(false);
              }}
            />
          ) : (
            <div className="ib-acts">
              <button
                type="button"
                className="ib-btn"
                onClick={() => {
                  setReplacing(true);
                }}
              >
                Replace
              </button>
              <button
                type="button"
                className="ib-btn"
                disabled={busy}
                onClick={() => {
                  void run(async () => {
                    await onRetire(decision);
                  });
                }}
              >
                Retire
              </button>
            </div>
          )}
          {hasText(error) && (
            <div className="ib-error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export const DecisionsPage = (props: DecisionsPageProps) => {
  const { model, project } = props;
  const decisions = model?.decisions ?? [];
  const settled = reversed(decisions.filter((d) => d.state === "current"));
  const ended = reversed(decisions.filter((d) => d.state !== "current"));
  const open = hasText(props.openId)
    ? (decisions.find((d) => d.id === props.openId) ?? null)
    : null;
  const [foldOpen, setFoldOpen] = useState(false);
  // A decision opened from history unfolds it, so its row shows where it went.
  const showEnded = foldOpen || (open !== null && open.state !== "current");
  const narrow = open !== null;
  // The five columns need a desktop's width: a page narrower than that (an
  // iPad, a laptop beside a wide sidebar) draws the two-line rows, as a phone
  // always does. Measured on the page itself, not the window.
  const [pageRef, narrowPage] = useNarrowerThan(DECISION_ROWS_MIN_WIDTH, false);
  const narrowRows = narrow || props.phone === true || narrowPage;

  return (
    <>
      <section
        ref={pageRef}
        className={`ib-dpage${narrow ? " ib-narrow" : ""}`}
        aria-label="Decisions"
      >
        <div className="ib-dh">
          <SidebarTrigger />
          <h1>Decisions</h1>
          <DecisionsProjectPicker
            projects={props.projects}
            current={project}
            counts={props.counts ?? null}
            home={props.home ?? null}
            phone={props.phone === true}
            onPick={props.onProject}
          />
        </div>
        <p className="ib-dsub">
          What holds true in {project.name}, and what waits on a call.
        </p>
        {hasText(props.error) && <div className="ib-error">{props.error}</div>}
        {model && (
          <>
            {model.waiting.length > 0 && (
              <fieldset
                className="ib-group"
                aria-label="Waiting"
                data-decision-group="waiting"
              >
                <div className="ib-band">
                  Waiting{" "}
                  <span className="ib-n">
                    {formatCount(model.waiting.length)}
                  </span>
                </div>
                {model.waiting.map((item) => (
                  <WaitingRow
                    key={item.question_id}
                    item={item}
                    narrow={narrowRows}
                    onOpenThread={() => {
                      props.onOpenThread(item.thread_id);
                    }}
                  />
                ))}
              </fieldset>
            )}
            <fieldset
              className="ib-group"
              aria-label="Settled"
              data-decision-group="settled"
            >
              <div className="ib-band">
                Settled{" "}
                <span className="ib-n">{formatCount(settled.length)}</span>
              </div>
              {settled.length === 0 && (
                <p className="ib-dnone">
                  Nothing recorded in {project.name} yet.
                </p>
              )}
              {settled.map((decision) => (
                <DecisionRow
                  key={decision.id}
                  decision={decision}
                  narrow={narrowRows}
                  selected={decision.id === props.openId}
                  onOpen={() => {
                    props.onOpen(decision.id);
                  }}
                />
              ))}
            </fieldset>
            {ended.length > 0 && (
              <fieldset
                className="ib-group"
                aria-label="Replaced or retired"
                data-decision-group="ended"
              >
                <button
                  type="button"
                  className="ib-band"
                  onClick={() => {
                    setFoldOpen(!showEnded);
                  }}
                  aria-expanded={showEnded}
                >
                  Replaced or retired{" "}
                  <span className="ib-n">{formatCount(ended.length)}</span>
                  <Icon name={showEnded ? "chevD" : "chevR"} size={14} />
                </button>
                {showEnded &&
                  ended.map((decision) => (
                    <DecisionRow
                      key={decision.id}
                      decision={decision}
                      narrow={narrowRows}
                      selected={decision.id === props.openId}
                      onOpen={() => {
                        props.onOpen(decision.id);
                      }}
                    />
                  ))}
              </fieldset>
            )}
          </>
        )}
      </section>
      {open && (
        <DecisionPane
          decision={open}
          all={decisions}
          onClose={() => {
            props.onOpen(null);
          }}
          onOpen={(id) => {
            props.onOpen(id);
          }}
          onOpenThread={props.onOpenThread}
          onRetire={props.onRetire}
          onReplace={props.onReplace}
          phone={props.phone === true}
          stacked={props.stacked === true}
        />
      )}
    </>
  );
};
