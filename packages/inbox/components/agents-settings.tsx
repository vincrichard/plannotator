import { INBOX_AGENT_LABELS } from "@plannotator/core/inbox-types";
import type {
  InboxAgentId,
  InboxAgentRow,
  InboxAgentsModel,
} from "@plannotator/core/inbox-types";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { inboxApi } from "../api";
import { HARNESSES } from "../harnesses";
import type { ConnectContext } from "../harnesses";
import { HostMark, Icon } from "../icons";
import { withCleanup } from "../lifecycle";
import { hasText } from "../values";
import { ConnectPicker } from "./connect-picker";

interface Change {
  reach?: boolean;
  tool?: boolean;
  reminder?: boolean;
  note?: boolean;
}

const Switch = ({
  on,
  label,
  disabled,
  busy,
  onClick,
}: {
  on: boolean;
  label: string;
  disabled?: boolean;
  busy?: boolean;
  onClick: () => void;
}) => (
  // While a change to this agent is saving, a second click is ignored (aria-busy), never queued.
  <button
    type="button"
    role="switch"
    className="ib-sw"
    aria-checked={on}
    aria-label={label}
    aria-busy={busy === true || undefined}
    disabled={disabled}
    onClick={() => {
      if (busy !== true) {
        onClick();
      }
    }}
  />
);

/** How an agent reaches the Inbox, beside its name. */
const viaOf = (row: InboxAgentRow): string => {
  if (row.reach.kind === "tool") {
    return row.id === "pi" ? "Plannotator's extension" : "Plannotator's plugin";
  }
  if (row.reach.kind === "mcp") {
    return "MCP server";
  }
  return "connected by hand";
};

interface AgentState {
  text: string;
  tone: "on" | "off" | "bad";
}

const STATES: Record<InboxAgentRow["reach"]["state"], AgentState> = {
  connected: { text: "Connected", tone: "on" },
  removed: { text: "Removed outside Plannotator", tone: "bad" },
  foreign: { text: "Has its own entry", tone: "bad" },
  unreadable: { text: "Can't read its config", tone: "bad" },
  manual: { text: "Connect by hand", tone: "off" },
  not_connected: { text: "Not connected", tone: "off" },
  off: { text: "Off", tone: "off" },
};
const NOT_FOUND: AgentState = {
  text: "Not found on this computer",
  tone: "off",
};
const TONE_CLASS = { on: "", off: " ib-agoff", bad: " ib-agbad" } as const;

/** Agents whose instructions live in their own settings, not a file. */
const NO_NOTE_FILE: Partial<Record<InboxAgentId, string>> = {
  cursor:
    "Cursor keeps its rules in its own settings, so there is no file to add a note to.",
  kiro: "Kiro CLI has no global instructions file, so there is no file to add a note to.",
};

const Row = ({
  k,
  v,
  r,
  sub,
  warn,
  na,
}: {
  k: string;
  v: ReactNode;
  r?: ReactNode;
  sub?: ReactNode;
  warn?: boolean;
  na?: boolean;
}) => (
  <div className={`ib-agrow${na === true ? " ib-agna" : ""}`}>
    <span className="ib-agk">{k}</span>
    <span className="ib-agv">{v}</span>
    <span className="ib-agr">{r}</span>
    {Boolean(sub) && (
      <span className={`ib-agsub${warn === true ? " ib-agwarn" : ""}`}>
        <Icon name={warn === true ? "warn" : "info"} />
        <span>{sub}</span>
      </span>
    )}
  </div>
);

/** What the agent reaches the Inbox with, or why Plannotator leaves its config alone. */
const ReachWords = ({ reach }: { reach: InboxAgentRow["reach"] }) => {
  if (reach.kind === "tool") {
    return (
      <>
        the <code>plannotator_inbox</code> tool
      </>
    );
  }
  if (reach.kind !== "mcp") {
    return 'Add it by hand: "Not found on this computer" below has its command.';
  }
  if (reach.state === "removed") {
    return (
      <>
        <code>plannotator-inbox</code> is no longer in <code>{reach.path}</code>
        . Plannotator won&apos;t add it back on its own; turn this on to add it.
      </>
    );
  }
  if (reach.state === "foreign") {
    return (
      <>
        <code>{reach.path}</code> has its own <code>plannotator-inbox</code>{" "}
        entry, so Plannotator leaves it alone.
      </>
    );
  }
  if (reach.state === "unreadable") {
    return (
      <>
        <code>{reach.path}</code> can&apos;t be read ({reach.reason}), so
        Plannotator leaves it alone.
      </>
    );
  }
  return (
    <>
      <code>plannotator-inbox</code>
      {hasText(reach.path) && (
        <>
          {" "}
          in <code>{reach.path}</code>
        </>
      )}
    </>
  );
};

type AgentNote = NonNullable<InboxAgentRow["note"]>;

const isNoteOn = (note: AgentNote): boolean =>
  note.state === "added" || note.state === "edited";

/** The file cannot take a note now; its reason says why. */
const isNoteStuck = (note: AgentNote): boolean =>
  note.state === "unavailable" ||
  note.state === "damaged" ||
  note.state === "refused";

const noteStateWords = (note: AgentNote): string => {
  if (isNoteOn(note)) {
    return note.created ? "created by Plannotator" : "marked section";
  }
  if (note.state === "absent") {
    return note.create ? "would create" : "no note yet";
  }
  return note.state === "unavailable" ? "no file yet" : "";
};

const noteSubWords = (note: AgentNote): string | null => {
  if (isNoteOn(note) && hasText(note.reason)) {
    return note.reason;
  }
  if (note.state === "edited") {
    return "You edited this note, so Plannotator won't update it. Turning it off removes it as you left it.";
  }
  if (isNoteStuck(note)) {
    return note.reason;
  }
  if (note.shared_with && note.shared_with.length > 0) {
    return `This file is shared with ${note.shared_with.map((agent) => INBOX_AGENT_LABELS[agent]).join(" and ")}: one section, kept while either has it on.`;
  }
  return hasText(note.target)
    ? `This file is a link to ${note.target}; the note goes there.`
    : null;
};

/** A row's switch, with "<agent>'s next session" beside it once it was changed. */
const SwitchCell = ({
  pending,
  ...control
}: {
  /** When the change applies, once there is one. */
  pending: string | null;
  on: boolean;
  label: string;
  disabled?: boolean;
  busy: boolean;
  onClick: () => void;
}) => (
  <>
    {pending !== null && <span className="ib-agpending">{pending}</span>}
    <Switch {...control} />
  </>
);

/** The note's file and state, its text on Show, and its switch where the file can take it. */
const NoteRow = ({
  note,
  label,
  noteText,
  pending,
  busy,
  onChange,
}: {
  note: AgentNote;
  label: string;
  noteText: string;
  pending: string | null;
  busy: boolean;
  onChange: (change: Change) => void;
}) => {
  const [show, setShow] = useState(false);
  const id = useId();
  const noteOn = isNoteOn(note);
  const words = noteStateWords(note);
  const sub = noteSubWords(note);
  return (
    <>
      <Row
        k="Note in its instructions"
        v={
          <>
            <code>{note.path}</code>
            {words && <> · {words}</>}
            <button
              type="button"
              className="ib-lnk"
              aria-expanded={show}
              aria-controls={`${id}-note`}
              onClick={() => {
                setShow((open) => !open);
              }}
            >
              {show ? "Hide" : "Show"}
            </button>
          </>
        }
        r={
          (noteOn || note.state === "absent") && (
            <SwitchCell
              pending={pending}
              on={noteOn}
              label={`Note in its instructions: ${label}`}
              busy={busy}
              onClick={() => {
                onChange({ note: !noteOn });
              }}
            />
          )
        }
        sub={sub}
        warn={isNoteStuck(note) && sub !== null}
      />
      {show && (
        <div className="ib-agrow ib-agnote" id={`${id}-note`}>
          <span />
          <div className="ib-cbox">
            <pre>{noteText}</pre>
          </div>
        </div>
      )}
    </>
  );
};

const AgentGroup = ({
  row,
  noteText,
  onChange,
  pending,
  busy,
}: {
  row: InboxAgentRow;
  noteText: string;
  onChange: (change: Change) => void;
  pending: Set<string>;
  busy: boolean;
}) => {
  const state = row.detected ? STATES[row.reach.state] : NOT_FOUND;
  const pendingOf = (change: keyof Change): string | null =>
    pending.has(`${row.id}:${change}`) ? `${row.label}'s next session` : null;
  const { reach, tool, reminder, note } = row;
  const reachSwitchable =
    (reach.kind === "tool" || reach.kind === "mcp") &&
    reach.state !== "foreign" &&
    reach.state !== "unreadable";

  return (
    <div className="ib-agent" data-agent={row.id}>
      <div className="ib-aghead">
        <HostMark host={row.id} big />
        <b>{row.label}</b>
        <span className="ib-agvia">{viaOf(row)}</span>
        <span className={`ib-agstate${TONE_CLASS[state.tone]}`}>
          <span className="ib-agdot" />
          {state.text}
        </span>
      </div>
      <Row
        k="Reaches the Inbox"
        v={<ReachWords reach={reach} />}
        r={
          reachSwitchable && (
            <SwitchCell
              pending={pendingOf("reach")}
              on={reach.on}
              label={`Reaches the Inbox: ${row.label}`}
              disabled={reach.locked}
              busy={busy}
              onClick={() => {
                onChange({ reach: !reach.on });
              }}
            />
          )
        }
      />
      {tool && reach.kind !== "tool" && (
        <Row
          k="The Inbox tool"
          v={
            <>
              the <code>plannotator_inbox</code> tool, with Plannotator&apos;s{" "}
              {row.id === "pi" ? "extension" : "plugin"}
            </>
          }
          r={
            <SwitchCell
              pending={pendingOf("tool")}
              on={tool.on}
              label={`The Inbox tool: ${row.label}`}
              disabled={tool.locked}
              busy={busy}
              onClick={() => {
                onChange({ tool: !tool.on });
              }}
            />
          }
        />
      )}
      {reminder && (
        <Row
          k="Reminder at session start"
          v={
            reminder.needs_tool
              ? "Needs the tool"
              : "one line when a session starts"
          }
          r={
            <SwitchCell
              pending={pendingOf("reminder")}
              on={reminder.on}
              label={`Reminder at session start: ${row.label}`}
              disabled={reminder.locked || reminder.needs_tool}
              busy={busy}
              onClick={() => {
                onChange({ reminder: !reminder.on });
              }}
            />
          }
        />
      )}
      {note && (
        <NoteRow
          note={note}
          label={row.label}
          noteText={noteText}
          pending={pendingOf("note")}
          busy={busy}
          onChange={onChange}
        />
      )}
      {!note && hasText(NO_NOTE_FILE[row.id]) && (
        <Row k="Note in its instructions" v={NO_NOTE_FILE[row.id]} na />
      )}
    </div>
  );
};

/**
 * Settings → Agents (the approved "inbox-agent-awareness" design, 08-09):
 * one group per agent found on this computer with up to three switches,
 * Reaches the Inbox, Reminder at session start (Claude Code, Pi, OpenCode)
 * and Note in its instructions; the agents not found folded behind the
 * harness picker. Every change applies to that agent's next session.
 */
export const AgentsSettings = ({
  model,
  onModel,
  context,
}: {
  model: InboxAgentsModel;
  onModel: (next: InboxAgentsModel) => void;
  context: ConnectContext | null;
}) => {
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  // The three Plannotator hosts stay listed (their Inbox tool switch) even when not found on this computer.
  const shown = model.agents.filter((row) => row.detected || Boolean(row.tool));
  const detected = model.agents.filter((row) => row.detected);
  const undetected = model.agents.filter((row) => !row.detected && !row.tool);

  const change = async (agent: InboxAgentId, input: Change) => {
    if (busy.has(agent)) {
      return;
    }
    setError(null);
    setBusy((current) => new Set([...current, agent]));
    await withCleanup(
      async () => {
        try {
          const next = await inboxApi.saveAgent(agent, input);
          onModel(next);
          if (hasText(next.error)) {
            setError(next.error);
          } else {
            setPending(
              (current) =>
                new Set([
                  ...current,
                  ...Object.keys(input).map((key) => `${agent}:${key}`),
                ])
            );
          }
        } catch (error_) {
          setError(error_ instanceof Error ? error_.message : String(error_));
        }
      },
      () => {
        setBusy((current) => {
          const next = new Set(current);
          next.delete(agent);
          return next;
        });
      }
    );
  };

  return (
    <div data-settings-agents="">
      {model.tool_env !== null && (
        <div className="ib-callout" role="note" data-tool-locked="">
          <Icon name="lock" />
          <span>
            <code>PLANNOTATOR_INBOX_TOOL={model.tool_env ? "1" : "0"}</code> is
            set in this Inbox&apos;s environment, so the Inbox tool stays{" "}
            {model.tool_env ? "on" : "off"} in Claude Code, Pi and OpenCode, and
            so does their reminder. Notes and MCP servers are not affected.
          </span>
        </div>
      )}
      {model.connect_env_off && (
        <div className="ib-callout" role="note">
          <Icon name="info" />
          <span>
            <code>PLANNOTATOR_INBOX_CONNECT=0</code> is set, so{" "}
            <code>plannotator inbox</code> doesn&apos;t connect agents by
            itself. The switches below still work.
          </span>
        </div>
      )}
      {model.notes_env_off === true && (
        <div className="ib-callout" role="note">
          <Icon name="info" />
          <span>
            <code>PLANNOTATOR_INBOX_NOTES=0</code> is set, so Plannotator offers
            no notes and adds none. A note already written is listed below,
            where you can turn it off.
          </span>
        </div>
      )}
      {hasText(error) && (
        <p className="ib-error" role="alert">
          {error}
        </p>
      )}
      <div className="ib-agents">
        {shown.map((row) => (
          <AgentGroup
            key={row.id}
            row={row}
            noteText={model.note_text}
            pending={pending}
            busy={busy.has(row.id)}
            onChange={(input) => {
              void change(row.id, input);
            }}
          />
        ))}
        {detected.length === 0 && (
          <div className="ib-agrow ib-agna">
            <span className="ib-agk">No agent found on this computer</span>
          </div>
        )}
        <button
          type="button"
          className="ib-amore"
          aria-expanded={more}
          aria-controls="ib-aundet"
          onClick={() => {
            setMore((open) => !open);
          }}
        >
          <Icon name="chevR" />
          Not found on this computer
          <span className="ib-mut">
            {undetected.length} agent{undetected.length === 1 ? "" : "s"} ·
            connect one by hand
          </span>
        </button>
        {more && context && (
          <div className="ib-aundet" id="ib-aundet">
            <ConnectPicker
              harnesses={HARNESSES}
              initial="vscode"
              context={context}
              icons
            />
          </div>
        )}
      </div>
      <p className="ib-note">
        <Icon name="info" />
        <span>
          Plannotator never overwrites a note you edited, and{" "}
          <code>plannotator uninstall</code> removes everything it added here.
        </span>
      </p>
    </div>
  );
};
