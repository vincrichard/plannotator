import type {
  InboxAgentId,
  InboxAgentRow,
  InboxAgentsModel,
  InboxConnectReport,
  InboxNoteAgentId,
} from "@plannotator/core/inbox-types";
import {
  INBOX_AGENT_LABELS,
  INBOX_NOTE_AGENT_IDS,
} from "@plannotator/core/inbox-types";
import { Fragment, useId, useRef, useState } from "react";
import type { RefObject } from "react";

import {
  bandLines,
  defaultPicks,
  joinNames,
  noteResultLabel,
  primaryAction,
  sentence,
  splitPath,
  tidyReason,
  whoLabel,
} from "../agents";
import { inboxApi } from "../api";
import type { InboxNoteResult } from "../api";
import { HostMark, Icon } from "../icons";
import { useOnPairChange } from "../lifecycle";
import { hasText } from "../values";
import { Modal } from "./updates";

export interface AgentNoteDialogProps {
  /** The agents asked about (fixed when the dialog opens): the candidates not asked yet. */
  rows: InboxAgentRow[];
  /** The last run's unseen news, shown as the quiet band at the top (option A); null for none. */
  report: InboxConnectReport | null;
  /** The exact block a note writes (Show the note). */
  noteText: string;
  onModel: (next: InboxAgentsModel) => void;
  /** Settings → Agents. */
  onSettings: () => void;
  onClosed: () => void;
}

type RowStatus = { kind: "busy" } | { kind: "done"; result: InboxNoteResult };

const isNoteAgent = (id: InboxAgentId): id is InboxNoteAgentId =>
  INBOX_NOTE_AGENT_IDS.some((agent) => agent === id);
/** The rows' agents that keep their instructions in a file (every row the dialog is given). */
const noteAgents = (rows: readonly InboxAgentRow[]): InboxNoteAgentId[] =>
  rows.map((row) => row.id).filter(isNoteAgent);

const failedAll = (
  agents: InboxNoteAgentId[],
  err: unknown
): InboxNoteResult[] =>
  agents.map((agent) => ({
    ok: false,
    agent,
    reason: err instanceof Error ? err.message : String(err),
    path: null,
  }));

/** An answer that did not arrive only means these agents are asked again. */
const sendDecline = async (
  asked: InboxNoteAgentId[],
  seen: boolean,
  onModel: (model: InboxAgentsModel) => void
): Promise<void> => {
  try {
    onModel(await inboxApi.declineNotes(asked, seen));
  } catch {
    // Asked again next time.
  }
};

const askTitleOf = (rows: readonly InboxAgentRow[]): string =>
  rows.length === 1 && rows[0]
    ? `Add the note to ${rows[0].label}?`
    : "Tell your agents about the Inbox";

const askWordsOf = (rows: readonly InboxAgentRow[]): string =>
  rows.length === 1
    ? "A short note in its instructions tells it to send you decisions and finished work here while you're away. Plain text you can edit or delete."
    : "Plannotator can add a short note to each agent's instructions, so they send you decisions and finished work here while you're away. Plain text you can edit or delete.";

const resultOf = (status: RowStatus | undefined): InboxNoteResult | null =>
  status?.kind === "done" ? status.result : null;

/**
 * The note in each agent's instructions, asked once per agent in a one-time
 * dialog (the approved "inbox-agent-note-dialog" design, Checklist, with the
 * "Connected …" band at the top). One row per agent, all ticked; with one
 * agent no checkbox. The primary names who it adds to ("Don't add a note"
 * with nothing ticked: never disabled, never an error). Results show in the
 * same rows. Not now, Escape and the backdrop answer for these agents only;
 * nothing is written without the person's yes. On the sound dialog's shell,
 * no entrance motion.
 */
export const AgentNoteDialog = ({
  rows,
  report,
  noteText,
  onModel,
  onSettings,
  onClosed,
}: AgentNoteDialogProps) => {
  const id = useId();
  const doneRef = useRef<HTMLButtonElement>(null);
  const [picks, setPicks] = useState<Record<string, boolean>>(() =>
    defaultPicks(rows)
  );
  const [phase, setPhase] = useState<"ask" | "busy" | "done">("ask");
  const [status, setStatus] = useState<Record<string, RowStatus>>({});
  const [live, setLive] = useState("");
  const closed = useRef(false);
  // The results view takes focus on Done (the live region says what was written), and so does a
  // Try again that worked (its link is gone).
  const [focusDone, setFocusDone] = useState(0);
  useOnPairChange(phase, focusDone, (now) => {
    if (now === "done") {
      doneRef.current?.focus();
    }
  });

  const asked = noteAgents(rows);
  const picked = rows.filter((row) => picks[row.id] === true);
  const primary = primaryAction(picked.map((row) => row.label));
  const band = report ? bandLines(report) : null;
  const busy = phase === "busy";
  const done = phase === "done";

  const close = () => {
    if (closed.current) {
      return;
    }
    closed.current = true;
    onClosed();
  };
  /** Not now, Don't add a note, Escape, the backdrop: nothing is written; these agents are not asked again. */
  const decline = () => {
    if (busy) {
      return;
    }
    close();
    void sendDecline(asked, report !== null, onModel);
  };
  /** The band's link: Settings → Agents, where a note can still be added. The dialog closes as Not now (nothing written). */
  const toSettings = () => {
    if (done) {
      close();
    } else {
      decline();
    }
    onSettings();
  };
  const settle = (results: InboxNoteResult[]) => {
    setStatus((current) => {
      const next = { ...current };
      for (const result of results) {
        next[result.agent] = { kind: "done", result };
      }
      return next;
    });
    const ok = results
      .filter((result) => result.ok)
      .map((result) => INBOX_AGENT_LABELS[result.agent]);
    const bad = results
      .filter((result) => !result.ok)
      .map((result) => INBOX_AGENT_LABELS[result.agent]);
    setLive(
      [
        ok.length ? `Added the note to ${joinNames(ok)}.` : "",
        bad.length ? `Couldn't add the note to ${joinNames(bad)}.` : "",
      ]
        .filter(Boolean)
        .join(" ")
    );
  };
  const add = async () => {
    if (busy) {
      return;
    }
    if (!primary.add) {
      decline();
      return;
    }
    const agents = noteAgents(picked);
    setPhase("busy");
    let results: InboxNoteResult[];
    try {
      const next = await inboxApi.answerNotes(agents, asked, report !== null);
      ({ results } = next);
      onModel(next);
    } catch (error) {
      results = failedAll(agents, error);
    }
    settle(results);
    setPhase("done");
  };
  const retry = async (agent: InboxNoteAgentId) => {
    setStatus((current) => ({ ...current, [agent]: { kind: "busy" } }));
    let results: InboxNoteResult[];
    try {
      const next = await inboxApi.answerNotes([agent], [agent], false);
      ({ results } = next);
      onModel(next);
    } catch (error) {
      results = failedAll([agent], error);
    }
    settle(results);
    if (results.every((result) => result.ok)) {
      setFocusDone((n) => n + 1);
    }
  };

  const doneRows = rows.filter((row) => status[row.id]);
  const okRows = doneRows.filter(
    (row) => resultOf(status[row.id])?.ok === true
  );

  const doneTitle =
    okRows.length > 0
      ? `Added the note to ${whoLabel(okRows.map((row) => row.label))}`
      : "The note was not added";
  const desc = done ? null : askWordsOf(rows);

  return (
    <Modal
      labelledBy={`${id}-title`}
      {...(hasText(desc) ? { describedBy: `${id}-desc` } : {})}
      testId="agent-note"
      onClose={() => {
        if (done) {
          close();
        } else {
          decline();
        }
      }}
      ownKeys
      fallbackFocus={pageHeading}
      className="ib-anote"
    >
      {/* The band is this run's news before the answer; the results view drops it, as in the approved mock. */}
      {!done && band && <Band band={band} onSettings={toSettings} />}
      <div className="ib-anote-head">
        <h2 id={`${id}-title`} tabIndex={-1} dir="auto">
          {done ? doneTitle : askTitleOf(rows)}
        </h2>
        {hasText(desc) && (
          <p className="ib-anote-desc" id={`${id}-desc`}>
            {desc}
          </p>
        )}
      </div>
      <div className="ib-anote-body">
        {done ? (
          <WrittenView
            rows={doneRows}
            status={status}
            anyOk={okRows.length > 0}
            onRetry={(agent) => {
              void retry(agent);
            }}
          />
        ) : (
          <AskView
            rows={rows}
            picks={picks}
            busy={busy}
            noteText={noteText}
            onPick={(agent, next) => {
              setPicks((current) => ({ ...current, [agent]: next }));
            }}
          />
        )}
      </div>
      <div className="ib-anote-foot" data-busy={busy || undefined}>
        {done ? (
          <DoneFoot doneRef={doneRef} onDone={close} />
        ) : (
          <AskFoot
            busy={busy}
            primary={primary}
            onDecline={decline}
            onAdd={() => {
              void add();
            }}
          />
        )}
      </div>
      <div className="ib-sr" aria-live="polite">
        {live}
      </div>
    </Modal>
  );
};

const WrittenView = ({
  rows,
  status,
  anyOk,
  onRetry,
}: {
  rows: InboxAgentRow[];
  status: Record<string, RowStatus>;
  anyOk: boolean;
  onRetry: (agent: InboxNoteAgentId) => void;
}) => {
  const anyFailed = rows.some((row) => resultOf(status[row.id])?.ok === false);
  return (
    <>
      <ul className="ib-anote-table" aria-label="What was written">
        {rows.map((row) => (
          <WrittenRow
            key={row.id}
            row={row}
            status={status[row.id]}
            onRetry={onRetry}
          />
        ))}
      </ul>
      <p className="ib-anote-doneline">
        {[
          anyOk ? "Each agent reads it from its next session." : "",
          anyFailed
            ? "Fix the file, then try again here or in Settings → Agents."
            : "",
        ]
          .filter(Boolean)
          .join(" ")}
      </p>
    </>
  );
};

const DoneFoot = ({
  doneRef,
  onDone,
}: {
  doneRef: RefObject<HTMLButtonElement | null>;
  onDone: () => void;
}) => (
  <>
    <span className="ib-anote-later">
      Remove it any time in Settings → Agents.
    </span>
    <button
      type="button"
      className="ib-btn ib-pri"
      data-anote-done=""
      ref={doneRef}
      onClick={onDone}
    >
      Done
    </button>
  </>
);

const AskFoot = ({
  busy,
  primary,
  onDecline,
  onAdd,
}: {
  busy: boolean;
  primary: ReturnType<typeof primaryAction>;
  onDecline: () => void;
  onAdd: () => void;
}) => (
  <>
    <span className="ib-anote-later">
      Change it later in Settings → Agents.
    </span>
    {primary.add && (
      <button
        type="button"
        className="ib-btn ib-ghost"
        data-anote-notnow=""
        aria-disabled={busy || undefined}
        onClick={onDecline}
      >
        Not now
      </button>
    )}
    <button
      type="button"
      className="ib-btn ib-pri"
      data-anote-primary=""
      aria-disabled={busy || undefined}
      onClick={onAdd}
    >
      {busy ? "Adding…" : primary.label}
    </button>
  </>
);

const Pill = ({ row }: { row: InboxAgentRow }) => (
  <span className="ib-anote-pill">
    {row.note?.create === true ? "New file" : "Adds to end"}
  </span>
);

/** What just connected, and what did not, above the question; nothing when the run had no news. */
const Band = ({
  band,
  onSettings,
}: {
  band: ReturnType<typeof bandLines>;
  onSettings: () => void;
}) =>
  (hasText(band.connected) ||
    hasText(band.byHand) ||
    band.failed.length > 0 ||
    band.foreign.length > 0) && (
    <output className="ib-anote-band" data-anote-band="">
      {hasText(band.connected) && (
        <p className="ib-anote-ok">
          <Icon name="checkCircle" />
          <span dir="auto">{band.connected}</span>
        </p>
      )}
      {band.failed.map((line) => (
        <p className="ib-anote-warn" key={`f-${line.agent}`}>
          <Icon name="warn" />
          <span>
            {line.text}{" "}
            <button type="button" className="ib-lnk" onClick={onSettings}>
              Settings → Agents
            </button>
          </span>
        </p>
      ))}
      {hasText(band.byHand) && (
        <p className="ib-anote-quiet">
          <Icon name="info" />
          <span>
            {band.byHand}{" "}
            <button type="button" className="ib-lnk" onClick={onSettings}>
              Settings → Agents
            </button>
          </span>
        </p>
      )}
      {band.foreign.map((line) => (
        <p className="ib-anote-quiet" key={`x-${line.agent}`}>
          <Icon name="info" />
          <span>{line.text}</span>
        </p>
      ))}
    </output>
  );

/** One agent's result, in the row it was asked in. */
const WrittenRow = ({
  row,
  status,
  onRetry,
}: {
  row: InboxAgentRow;
  status: RowStatus | undefined;
  onRetry: (agent: InboxNoteAgentId) => void;
}) => {
  if (!status) {
    return null;
  }
  const result = resultOf(status);
  return (
    <li>
      <div className="ib-anote-r ib-anote-nobox" data-agent={row.id}>
        <HostMark host={row.id} />
        <RowMain
          row={row}
          failure={result && !result.ok ? result.reason : null}
          onRetry={() => {
            for (const agent of noteAgents([row])) {
              onRetry(agent);
            }
          }}
        />
        <span className="ib-anote-st">
          {result ? (
            <span
              className={`ib-anote-res ${result.ok ? "ib-anote-good" : "ib-anote-bad"}`}
            >
              <Icon name={result.ok ? "check" : "warn"} />
              {noteResultLabel(result)}
            </span>
          ) : (
            <span className="ib-anote-pill">Adding…</span>
          )}
        </span>
      </div>
    </li>
  );
};

/** A scrolling text the keyboard can reach and scroll. */
const focusByKeyboard = (text: HTMLElement | null): void => {
  if (text) {
    text.tabIndex = 0;
  }
};

/** The question: one row per agent, and the note itself behind "Show the note". */
const AskView = ({
  rows,
  picks,
  busy,
  noteText,
  onPick,
}: {
  rows: InboxAgentRow[];
  picks: Record<string, boolean>;
  busy: boolean;
  noteText: string;
  onPick: (agent: string, picked: boolean) => void;
}) => {
  const id = useId();
  const [preview, setPreview] = useState(false);
  const single = rows.length === 1;
  return (
    <>
      <ul
        className="ib-anote-table"
        aria-label={single ? "The note goes to" : "Agents"}
      >
        {rows.map((row) =>
          single ? (
            <li key={row.id}>
              <div className="ib-anote-r ib-anote-nobox" data-agent={row.id}>
                <HostMark host={row.id} />
                <RowMain row={row} />
                <span className="ib-anote-st">
                  <Pill row={row} />
                </span>
              </div>
            </li>
          ) : (
            <li key={row.id}>
              <label
                className={`ib-anote-r${picks[row.id] === true ? "" : " ib-anote-unpicked"}`}
                data-agent={row.id}
              >
                <input
                  type="checkbox"
                  checked={picks[row.id] === true}
                  disabled={busy}
                  onChange={(event) => {
                    onPick(row.id, event.target.checked);
                  }}
                />
                <HostMark host={row.id} />
                <RowMain row={row} />
                <span className="ib-anote-st">
                  <Pill row={row} />
                </span>
              </label>
            </li>
          )
        )}
      </ul>
      <button
        type="button"
        className="ib-anote-fold"
        aria-expanded={preview}
        aria-controls={`${id}-note`}
        onClick={() => {
          setPreview((open) => !open);
        }}
      >
        <Icon name="chevR" />
        {preview ? "Hide the note" : "Show the note"}
      </button>
      {preview && (
        <div className="ib-anote-note" id={`${id}-note`}>
          <pre ref={focusByKeyboard} aria-label="The note Plannotator adds">
            <NoteText text={noteText} />
          </pre>
        </div>
      )}
    </>
  );
};

const RowMain = ({
  row,
  failure,
  onRetry,
}: {
  row: InboxAgentRow;
  failure?: string | null;
  onRetry?: () => void;
}) => {
  const { note } = row;
  return (
    <span className="ib-anote-main">
      <span className="ib-anote-name" dir="auto" title={row.label}>
        {row.label}
      </span>
      {hasText(note?.path) && <NotePath path={note.path} />}
      {!hasText(failure) && row.id === "pi" && (
        <span className="ib-anote-sub">
          Pi reads only one of its instruction files; this is the one.
        </span>
      )}
      {!hasText(failure) &&
        note?.shared_with &&
        note.shared_with.length > 0 && (
          <span className="ib-anote-sub">
            This file is shared with{" "}
            {joinNames(
              note.shared_with.map((other) => INBOX_AGENT_LABELS[other])
            )}
            : one section serves both.
          </span>
        )}
      {!hasText(failure) && hasText(note?.target) && (
        <span className="ib-anote-sub">
          This file is a link to <code dir="ltr">{note.target}</code>; the note
          goes there.
        </span>
      )}
      {hasText(failure) && (
        <span className="ib-anote-err">
          <Icon name="warn" />
          <span>
            {sentence(tidyReason(failure))}
            {onRetry && (
              <>
                {" "}
                <button type="button" className="ib-lnk" onClick={onRetry}>
                  Try again
                </button>
              </>
            )}
          </span>
        </span>
      )}
    </span>
  );
};

const segments = (part: string) =>
  part.split("/").map((name, index, all) => (
    <Fragment key={index}>
      {name && <bdi>{name}</bdi>}
      {index < all.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </Fragment>
  ));

/** A path on one line, cut in the middle; each folder name its own bidi isolate; the whole path in the DOM and in `title`. */
const NotePath = ({ path }: { path: string }) => {
  const { head, tail } = splitPath(path);
  return (
    <span className="ib-anote-path" dir="ltr" title={path}>
      <span className="ib-anote-ph">{segments(head)}</span>
      <span className="ib-anote-pt">{segments(tail)}</span>
    </span>
  );
};

/** The note, its marker lines muted. */
const NoteText = ({ text }: { text: string }) => {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, index) => (
        <Fragment key={index}>
          {line.startsWith("<!-- plannotator-inbox:") ? (
            <span className="ib-anote-marker">{line}</span>
          ) : (
            line
          )}
          {index < lines.length - 1 ? "\n" : null}
        </Fragment>
      ))}
    </>
  );
};

/** Focus after the dialog when nothing focusable opened it: the page's heading. */
const pageHeading = (): HTMLElement | null => {
  const heading = document.querySelector<HTMLElement>(".ib-main h1");
  if (heading && !heading.hasAttribute("tabindex")) {
    heading.setAttribute("tabindex", "-1");
  }
  return heading;
};
