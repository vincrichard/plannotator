/** Whole Inbox records with quiet defaults: a test names only the fields it is about. */
import type {
  InboxAnnotationRecord,
  InboxAttachmentState,
  InboxListRow,
  InboxMessageWire,
  InboxQuestion,
} from "@plannotator/core/inbox-types";

const SENT_AT = "2026-10-10T10:42:00.000Z";

export const messageWith = (
  over: Partial<InboxMessageWire>
): InboxMessageWire => ({
  id: "msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  thread_id: "msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  project_id: "prj_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  reply_to: null,
  author: {
    kind: "agent",
    host: "claude-code",
    session: "ses_a",
    name: "Claude",
  },
  subject: null,
  body: "",
  created_at: SENT_AT,
  resolved_at: null,
  idempotency_key: null,
  ...over,
});

export const questionWith = (over: Partial<InboxQuestion>): InboxQuestion => ({
  key: "q-1",
  position: 0,
  kind: "single",
  prompt: "",
  context: null,
  choices: [],
  recommendation: null,
  suggested_text: null,
  decision_on_answer: false,
  stopped: null,
  holds_up: [],
  asked_by_agent_id: null,
  orphaned: false,
  state: "open",
  answer: null,
  revision: 0,
  sent_revision: 0,
  picked_by: null,
  picked_at: null,
  sent_reply_id: null,
  decision_id: null,
  message_id: "msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  decision_recording: false,
  decision_draft: null,
  superseded_by: null,
  ...over,
});

export const rowWith = (over: Partial<InboxListRow>): InboxListRow => ({
  thread_id: "msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  project_id: "prj_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  project: { id: "prj_01K7ZZZZZZZZZZZZZZZZZZZZZZ", name: "project" },
  subject: null,
  author: {
    kind: "agent",
    host: "claude-code",
    session: "ses_a",
    name: "Claude",
  },
  created_at: SENT_AT,
  last_at: SENT_AT,
  last_author: "agent",
  message_count: 1,
  resolved_at: null,
  questions: {
    open: 0,
    picked: 0,
    stopped: false,
    holds_up: [],
    prompt: null,
  },
  waiting_on_person: false,
  thread_name: null,
  section: "waiting",
  unread: false,
  answered_not_sent: false,
  waiting_since: null,
  unseen: 0,
  sent: null,
  guide: false,
  ...over,
});

export const attachmentWith = (
  over: Partial<InboxAttachmentState>
): InboxAttachmentState => ({
  id: "att_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  path: "/work/notes.md",
  named_path: null,
  name: "notes.md",
  kind: "markdown",
  sent_sha256: "a".repeat(64),
  size: 1000,
  sent_at: SENT_AT,
  sent_mtime: SENT_AT,
  message_id: "msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ",
  current: null,
  changed_since_sent: false,
  unavailable: null,
  ...over,
});

export const annotationWith = (
  over: Partial<InboxAnnotationRecord>
): InboxAnnotationRecord => ({
  id: "ann-1",
  project_id: "prj_x",
  thread_id: "msg_x",
  message_id: "msg_x",
  attachment_id: "",
  path: "",
  version: "current",
  annotation: {},
  created_at: SENT_AT,
  updated_at: SENT_AT,
  removed_at: null,
  sent_reply_id: null,
  ...over,
});
