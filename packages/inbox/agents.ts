/**
 * What the agent-note dialog and Settings → Agents show, from
 * `GET /api/inbox/agents` (the approved "inbox-agent-awareness" design, and
 * "inbox-agent-note-dialog", which asks once per agent in a dialog). Pure.
 */
import {
  INBOX_AGENT_LABELS,
  INBOX_NOTE_AGENT_IDS,
} from "@plannotator/core/inbox-types";
import type {
  InboxAgentId,
  InboxAgentRow,
  InboxAgentsModel,
  InboxConnectReport,
  InboxNoteAgentId,
} from "@plannotator/core/inbox-types";

import { hasText } from "./values";

/** Agents that can take a note now: found, reaching the Inbox, no note yet, a file to put it in, and not failed this run. */
export const noteCandidates = (model: InboxAgentsModel): InboxAgentRow[] => {
  const failed = new Set(model.last_report?.failed.map((f) => f.agent));
  return model.agents.filter(
    (row) =>
      row.detected &&
      row.note !== null &&
      row.note.state === "absent" &&
      row.reach.on &&
      !failed.has(row.id)
  );
};

/** The agents already asked about the note. An Inbox of 0.28.18 or older says only whether it asked (once, in all). */
export const notesAskedOf = (
  model: InboxAgentsModel
): readonly InboxNoteAgentId[] => {
  if (model.notes_asked) {
    return model.notes_asked;
  }
  return model.notes_offered ? INBOX_NOTE_AGENT_IDS : [];
};

/**
 * Who the dialog asks about: the candidates not asked yet (each agent is
 * asked once), Claude Code last as in the approved dialog ("Add to Codex,
 * Gemini CLI and Claude Code"). None with PLANNOTATOR_INBOX_NOTES=0.
 */
export const noteQuestionRows = (model: InboxAgentsModel): InboxAgentRow[] => {
  if (model.notes_env_off === true) {
    return [];
  }
  const asked = new Set<string>(notesAskedOf(model));
  const rows = noteCandidates(model).filter((row) => !asked.has(row.id));
  return [
    ...rows.filter((row) => row.id !== "claude-code"),
    ...rows.filter((row) => row.id === "claude-code"),
  ];
};

/** Whether the dialog has anyone to ask about. */
export const noteQuestionOpen = (model: InboxAgentsModel): boolean =>
  noteQuestionRows(model).length > 0;

/** The last run's news the person has not seen yet: the dialog's band. */
export const cardReport = (
  model: InboxAgentsModel
): InboxConnectReport | null => {
  const report = model.last_report;
  if (!report || report.seen === true || report.skipped) {
    return null;
  }
  const news =
    report.added.length +
    report.failed.length +
    report.foreign.length +
    (report.manual_why?.length ?? 0);
  return news > 0 ? report : null;
};

/** The band's lines (option A of the approved dialog): what was connected, who needs a person, what failed, whose entry is someone else's. */
export interface BandLines {
  connected: string | null;
  byHand: string | null;
  failed: { agent: InboxAgentId; text: string }[];
  foreign: { agent: InboxAgentId; text: string }[];
}

const label = (id: InboxAgentId) => INBOX_AGENT_LABELS[id];

export const bandLines = (report: InboxConnectReport): BandLines => {
  const manual = [...new Set((report.manual_why ?? []).map((m) => m.agent))];
  return {
    connected:
      report.added.length > 0
        ? `Connected ${joinNames(report.added.map(label))} to the Inbox${report.first ? "" : " (new on this computer)"}.`
        : null,
    byHand:
      manual.length > 0
        ? `${joinNames(manual.map(label))} ${manual.length === 1 ? "needs" : "need"} connecting by hand:`
        : null,
    failed: report.failed.map((f) => ({
      agent: f.agent,
      text: `Couldn't connect ${label(f.agent)}: ${sentence(tidyReason(f.reason))}`,
    })),
    foreign: report.foreign.map((f) => ({
      agent: f.agent,
      text: `${label(f.agent)} has its own plannotator-inbox entry${hasText(f.path) ? ` in ${f.path}` : ""}; Plannotator left it alone.`,
    })),
  };
};

/**
 * A reason as one tidy clause. An agent CLI's own message rides in
 * parentheses ("codex mcp add exited with code 3 (boom: … (permission
 * denied))"); when that message ends in a parenthesis of its own, the outer
 * pair is unwrapped to a colon, so the line never ends "))".
 */
export const tidyReason = (reason: string): string => {
  const text = reason.trim();
  if (!text.endsWith("))")) {
    return text;
  }
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (text[i] === ")") {
      depth += 1;
    } else if (text[i] === "(") {
      depth -= 1;
      if (depth !== 0) {
        continue;
      }
      if (i === 0 || text[i - 1] !== " ") {
        return text;
      }
      return `${text.slice(0, i - 1)}: ${text.slice(i + 1, -1)}`;
    }
  }
  return text;
};

/** A clause ended with one full stop (none added after ".", "!" or "?"). */
export const sentence = (text: string): string =>
  /[.!?]$/u.test(text) ? text : `${text}.`;

/** "Codex", "Codex and Gemini CLI", "Codex, Gemini CLI and Claude Code". */
export const joinNames = (names: readonly string[]): string => {
  if (names.length <= 1) {
    return names.join("");
  }
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

/** Who the primary names: up to three agents by name, "N agents" for four or more. */
export const whoLabel = (names: readonly string[]): string =>
  names.length > 3 ? `${names.length} agents` : joinNames(names);

/** The primary button: it names who it adds to; with nothing ticked it closes without adding. Never disabled. */
export const primaryAction = (
  names: readonly string[]
): {
  label: string;
  add: boolean;
} => {
  if (names.length === 0) {
    return { label: "Don't add a note", add: false };
  }
  return { label: `Add to ${whoLabel(names)}`, add: true };
};

/** Every agent in the dialog starts ticked (the owner's answer, 2026-10-13: Claude Code too). */
export const defaultPicks = (
  rows: readonly InboxAgentRow[]
): Record<string, boolean> =>
  Object.fromEntries(rows.map((row) => [row.id, true]));

/** What a note result shows in its row. */
export const noteResultLabel = (
  result: { ok: true; action: string } | { ok: false }
): "Created" | "Added" | "Not added" => {
  if (!result.ok) {
    return "Not added";
  }
  return result.action === "created" ? "Created" : "Added";
};

/**
 * A path cut in the middle: the folders (`head`) shrink with "…"; the end of
 * the file name (`tail`, its last 22 characters when the name is long) always
 * shows. The whole path stays in the DOM.
 */
export const splitPath = (path: string): { head: string; tail: string } => {
  const slash = path.lastIndexOf("/") + 1;
  const name = path.length - slash;
  const keep = name > 28 ? 22 : name;
  return {
    head: path.slice(0, path.length - keep),
    tail: path.slice(path.length - keep),
  };
};
