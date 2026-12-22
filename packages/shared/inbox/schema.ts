/**
 * Plannotator Inbox store: the on-disk layout and the line reader.
 *
 *   inbox/
 *     inbox.json                       the registry (registry.ts)
 *     projects/<key>/project.json      one line: the project snapshot
 *     projects/<key>/messages.jsonl    messages and replies
 *     projects/<key>/questions.jsonl   one record per question block
 *     projects/<key>/decisions.jsonl   the project's decisions (step 3)
 *     projects/<key>/annotations.jsonl the person's annotations on attachments
 *     blobs/<sha256>                   the bytes of each attachment as sent
 *     seq.json                         the highest seq ever written (kept
 *                                      across a deletion, so seq never repeats)
 *
 * Every line is `{ v, seq, at, kind, id, record }`: a full snapshot of one
 * record. The last line per id is current; nothing is rewritten in place.
 * `seq` is one counter across the whole Inbox, recovered at start as the
 * highest seen, so the union of all lines ordered by seq is the event log.
 * Fields are only ever added; readers ignore what they do not know and skip a
 * line that does not parse (a torn last line after a crash).
 */

import nodePath from "node:path";

import type { InboxLine } from "@plannotator/core/inbox-types";

import { isRecord } from "../project.ts";

export const INBOX_DIR_NAME = "inbox";
export const INBOX_PROJECTS_DIR = "projects";
export const PROJECT_FILE = "project.json";
export const MESSAGES_FILE = "messages.jsonl";
export const QUESTIONS_FILE = "questions.jsonl";
export const DECISIONS_FILE = "decisions.jsonl";
export const ANNOTATIONS_FILE = "annotations.jsonl";
export const SEQ_FLOOR_FILE = "seq.json";

export const inboxDir = (dataDir: string): string =>
  nodePath.join(dataDir, INBOX_DIR_NAME);

const KINDS: ReadonlySet<string> = new Set([
  "project",
  "message",
  "question",
  "decision",
  "annotation",
]);

/**
 * One line of a store file, or null when it is not a line this reader can
 * use: not JSON, no numeric `v`, no positive integer `seq`, an unknown kind, or
 * a record whose id is not the line's id.
 */
export const parseInboxLine = (text: string): InboxLine | null => {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  return isInboxLine(value) ? value : null;
};
const isInboxLine = (value: unknown): value is InboxLine => {
  if (!isRecord(value) || Array.isArray(value)) {
    return false;
  }
  const line = value;
  if (typeof line.v !== "number") {
    return false;
  }
  if (
    typeof line.seq !== "number" ||
    !Number.isSafeInteger(line.seq) ||
    line.seq < 1
  ) {
    return false;
  }
  if (typeof line.at !== "string") {
    return false;
  }
  if (typeof line.kind !== "string" || !KINDS.has(line.kind)) {
    return false;
  }
  if (typeof line.id !== "string" || !line.id) {
    return false;
  }
  const { record } = line;
  if (!isRecord(record) || Array.isArray(record)) {
    return false;
  }
  if (record.id !== line.id) {
    return false;
  }
  return true;
};

/** An expected refusal from a store operation, with a stable snake_case code. */
export class InboxError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(
    code: string,
    message: string,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "InboxError";
  }
}
