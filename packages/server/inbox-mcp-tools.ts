import { realpathSync } from "node:fs";
/**
 * Plannotator Inbox: the MCP tools, served statelessly on the Inbox's `/mcp`
 * (packages/server/inbox.ts) and reached by agents through the stdio shim
 * `plannotator inbox mcp`, which fills `project_path` from its working folder
 * and `agent_session` with the agent host session it runs inside, else its own
 * `ses_` id.
 *
 * The tool list is fixed. Success is `structuredContent` plus one line of
 * text (the reply's text in full for wait_for_reply); a refusal is `isError`
 * with `<snake_code>: <message>`. Agents ask, people decide: no tool answers a
 * question, approves or sends on the person's behalf.
 */
import nodePath from "node:path";

import { INBOX_THREAD_NAME_MAX } from "@plannotator/core/inbox-types";
import type {
  InboxGuideRef,
  InboxMessage,
  InboxProject,
  InboxAttachment,
} from "@plannotator/core/inbox-types";
import { hasValue, required } from "@plannotator/core/project";
import { QUESTION_AUTHORING_GUIDE } from "@plannotator/core/question-block";
import { INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import * as z from "zod";

import { nonEmpty } from "./path-utils";

const { isAbsolute, sep } = nodePath;

/** wait_for_reply's default hold: inside the 45-55 s window hosts' own tool timeouts allow. */
export const INBOX_WAIT_DEFAULT_MS = 50_000;
export const INBOX_WAIT_MAX_SECONDS = 50;

export const INBOX_MCP_TOOLS = [
  "send_message",
  "read_thread",
  "resolve_message",
  "wait_for_reply",
  "list_decisions",
  "record_decision",
  "get_guide_brief",
  "submit_guide",
] as const;

/** Under Claude Code's 2,048-character cap on server instructions. */
export const INBOX_MCP_INSTRUCTIONS = [
  "Plannotator Inbox: a local window on this machine where the person reads what you send and answers when they can, without holding your session open.",
  "",
  "Use it when the person may not be watching this chat: a decision only they can make (ask it as a :::question block, then go on with other work), finished long work to hand over (a short summary, the files to look at in `attachments`), or when they ask you to. Ask in the chat instead when they are there; do not send routine progress.",
  "",
  "- send_message posts markdown. Your messages join your session's thread until the person resolves it; pass `thread` (a short name) to keep separate work apart, or reply_to to answer a message. Pass an idempotency_key so a retry never posts twice. The question syntax is in send_message's description.",
  "- attachments: paths of files to show the person (a plan, a screenshot, an HTML mock, any file), absolute or relative to project_path. Link one from the body (`[the mock](mock.html)`) to open it beside the thread. The person's annotations come back in their reply.",
  '- wait_for_reply (thread_id) returns the reply as soon as it lands, or { status: "waiting", cursor } after about 50 seconds: call it again with that cursor. Call it when you need the answer, after the work that does not depend on it.',
  "- read_thread reads one thread (thread_id) or lists yours. When an open question of yours no longer fits, send with reply_to into its thread with `supersedes` instead of leaving it open. resolve_message archives the thread for the person; use it only when nothing in it is left for them to read or answer.",
  "- list_decisions reads what holds in this project; record_decision records one you settled with the person. `Decision: when answered` in a question block records its answer.",
  "- To walk the person through a code change: get_guide_brief, write the guide, then submit_guide with the exact patch.",
  "",
  "The reply is the person's answer, framed as theirs: their words, then \"Answers to your questions\". No tool answers or approves on the person's behalf.",
].join("\n");

/**
 * Claude Code passes an MCP description to the model up to its first 2,048
 * characters, and the question guide alone is longer, so the lead stays this
 * short: the routing rules live in the server instructions and in `thread`'s
 * own description, and the guide's rules on WHAT to ask still reach the model.
 */
export const SEND_MESSAGE_DESCRIPTION = [
  "Message the person in the Plannotator Inbox (markdown), in your session's open thread (see `thread`). One message per real need.",
  "",
  QUESTION_AUTHORING_GUIDE,
].join("\n");

/**
 * `supersedes`, as an agent reads it (a field description reaches the model
 * whole; send_message's own description is cut at 2,048 characters).
 */
export const SUPERSEDES_DESCRIPTION =
  "Earlier questions in this thread that no longer apply, so the person cannot answer them any more. Withdraw your own questions that are still open (read_thread state open or picked; a sent, skipped or closed one is refused) this way as the thread moves on: when this message replaces them, makes them moot or follows up on them, or the person's reply settled them in words, so they stop keeping the thread at the top of the person's list. \"<message id>/<key>\" for one question (read_thread gives each question's key) or \"<message id>\" for every open question of that message. With exactly one question in this message, it replaces them; otherwise they read \"No longer applies\". To replace one with a particular new question, put `Replaces: <message id>/<key>` in that question's block instead. The person's pick on a superseded question is never sent. Every id must name an open question of the thread this message lands in (use reply_to); otherwise nothing is sent and the refusal, invalid_supersedes, lists the thread's open questions.";

export const PROJECT_PATH_DESCRIPTION =
  "Absolute path of the repository or folder you work in; the thread lands in that project's row. The `plannotator inbox mcp` shim fills it from its working folder.";
export const AGENT_SESSION_DESCRIPTION =
  "Your session id. The `plannotator inbox mcp` shim fills it. send_message joins your session's thread by it; read_thread's asked_by \"me\" and wait_for_reply without a thread match on it.";

/**
 * The fields every sending tool takes beside its content (send_message and
 * submit_guide): where the message lands and who sent it.
 */
export const SEND_ROUTING_FIELDS = {
  project_path: z.string().optional().describe(PROJECT_PATH_DESCRIPTION),
  subject: z
    .string()
    .optional()
    .describe(
      "A short subject when this starts a thread (ignored when it joins one). Default: the first question's prompt, else the first line."
    ),
  thread: z
    .string()
    .optional()
    .describe(
      `A short thread name (1-${INBOX_THREAD_NAME_MAX} characters, one line). Without it, your messages join your session's open thread in this project (a new one the first time, or once the person resolved it; a thread keeps its first subject). With it, the same name in this project is the same open thread, across sessions (compared without case, spacing or invisible characters). Use it to split separate work, or to join another session's thread. Ignored with reply_to.`
    ),
  reply_to: z
    .string()
    .optional()
    .describe("A message id: post this as a reply in that message's thread."),
  supersedes: z.array(z.string()).optional().describe(SUPERSEDES_DESCRIPTION),
  idempotency_key: z
    .string()
    .optional()
    .describe(
      "Any unique string; sending again with the same key answers the first message instead of posting twice."
    ),
  agent_session: z.string().optional().describe(AGENT_SESSION_DESCRIPTION),
  agent_name: z
    .string()
    .optional()
    .describe('How the person sees you, e.g. "Claude Code".'),
  agent_host: z
    .string()
    .optional()
    .describe("Your agent host, e.g. claude-code, codex, cursor."),
};

export interface InboxMcpContext {
  store: InboxStore;
  /** The Inbox's base URL, `http://localhost:<port>/`. */
  baseUrl: () => string;
  /** The project for a path an agent named (realpath, git toplevel), created on first use. */
  resolveProject: (path: string) => Promise<InboxProject>;
  /**
   * Record the files a message attaches (realpath, from anywhere on disk, the
   * file rules, a blob of the bytes): `base` resolves relative paths. Absent:
   * attachments are refused.
   */
  recordAttachments?: (
    paths: readonly string[],
    project: InboxProject,
    base: string
  ) => Promise<InboxAttachment[]>;
  /** wait_for_reply's default hold in ms (tests pass a shorter one only through timeout_seconds). */
  waitDefaultMs?: number;
  /**
   * Presence from MCP activity, for "the session that asked has ended": a
   * tool call naming an `agent_session` counts as seen, and an open
   * wait_for_reply holds the session present while it waits
   * (packages/server/inbox-sessions.ts).
   */
  presence?: {
    seen: (session: string) => void;
    hold: (session: string) => () => void;
  };
}

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/**
 * Whether the caller's connection delivers the person's reply into its
 * session as a turn (`INBOX_WAKES_META_KEY` on the `tools/call`): the
 * Claude Code mod, Pi and OpenCode 2 while their wake runs. The stdio shim,
 * raw MCP clients, OpenCode 1 and older connections do not say so.
 */
export const callerWakes = (ctx: unknown): boolean => {
  const meta = z
    .looseObject({
      mcpReq: z
        .looseObject({ _meta: z.record(z.string(), z.unknown()).optional() })
        .optional(),
    })
    .safeParse(ctx).data?.mcpReq?._meta;
  return meta?.[INBOX_WAKES_META_KEY] === true;
};

/** The send tools' last sentence for a caller whose reply arrives by itself. */
export const INBOX_REPLY_ARRIVES_TEXT =
  "The person's reply arrives in this session by itself, as a new message once the session is idle: end your turn, or go on with other work; do not call wait_for_reply.";

export const ok = (
  line: string,
  structured: Record<string, unknown>
): ToolResult => ({
  content: [{ type: "text", text: line }],
  structuredContent: structured,
});

export const fail = (code: string, message: string): ToolResult => ({
  content: [{ type: "text", text: `${code}: ${message}` }],
  isError: true,
});

export const guarded = async (
  run: () => Promise<ToolResult> | ToolResult
): Promise<ToolResult> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof InboxError) {
      return fail(error.code, error.message);
    }
    return fail(
      "internal_error",
      error instanceof Error ? error.message : String(error)
    );
  }
};

export const threadUrl = (base: string, threadId: string): string =>
  `${base}#thread=${threadId}`;

export const threadOf = (
  store: InboxStore,
  input: { thread_id?: string | undefined; message_id?: string | undefined }
): string | null => {
  if (hasValue(input.thread_id)) {
    const root = store.message(input.thread_id);
    if (!root || root.thread_id !== root.id) {
      throw new InboxError("thread_not_found", `No thread ${input.thread_id}.`);
    }
    return root.id;
  }
  if (hasValue(input.message_id)) {
    const message = store.message(input.message_id);
    if (!message) {
      throw new InboxError(
        "message_not_found",
        `No message ${input.message_id}.`
      );
    }
    return message.thread_id;
  }
  return null;
};

/**
 * The seq of the waiting agent's last message in a thread: replies after it
 * are new to it. A thread can hold several sessions' messages (a named thread,
 * a reply_to into another session's thread), so it is the CALLER's last
 * message when its session wrote in the thread; another session writing after
 * the person replied must not hide that reply. Without a session, or when the
 * session never wrote there, the last agent message of any session.
 */
export const lastAgentCursor = (
  store: InboxStore,
  threadId: string,
  session: string | null
): number => {
  const thread = store.thread(threadId);
  let any = 0;
  let mine = 0;
  for (const message of thread?.messages ?? []) {
    if (message.author.kind !== "agent") {
      continue;
    }
    const seq = store.messageCursor(message.id) ?? 0;
    any = Math.max(any, seq);
    if (hasValue(session) && message.author.session === session) {
      mine = Math.max(mine, seq);
    }
  }
  return mine || any;
};

export const replyResult = (
  store: InboxStore,
  reply: InboxMessage,
  base: string
): ToolResult => {
  const cursor = store.messageCursor(reply.id) ?? store.cursor();
  // A New message reached the session it was addressed to (only that session's
  // wait returns it): delivered, so its connection does not wake it again.
  if (reply.to) {
    store.recordDelivery(reply.id, {
      host: reply.to.host,
      session: reply.to.session,
    });
  }
  // The agent now has this reply (not any later one): a Sent row moves to Quiet.
  store.markAgentChecked(reply.thread_id, cursor);
  const questions = hasValue(reply.reply_to)
    ? store.questionsOf(reply.reply_to)
    : [];
  const subject = store.threadSubject(reply.thread_id);
  return {
    content: [
      {
        type: "text",
        text: `The person replied in thread ${reply.thread_id}${hasValue(subject) ? ` (${subject})` : ""}:\n\n${reply.body}`,
      },
    ],
    structuredContent: {
      status: "replied",
      thread_id: reply.thread_id,
      reply: {
        message_id: reply.id,
        reply_to: reply.reply_to,
        body: reply.body,
        created_at: reply.created_at,
      },
      questions,
      cursor,
      url: threadUrl(base, reply.thread_id),
    },
  };
};

export interface AgentSendInput {
  body: string;
  project_path?: string | undefined;
  subject?: string | undefined;
  thread?: string | undefined;
  reply_to?: string | undefined;
  idempotency_key?: string | undefined;
  /** Files to attach (send_message only): absolute, or relative to project_path. */
  attachments?: string[] | undefined;
  /** Earlier questions of the thread this message supersedes (`<message id>` or `<message id>/<key>`). */
  supersedes?: string[] | undefined;
  agent_session?: string | undefined;
  agent_name?: string | undefined;
  agent_host?: string | undefined;
}

/** The project a send lands in: reply_to's, else the one at project_path. */
export const sendProject = async (
  context: InboxMcpContext,
  input: { reply_to?: string | undefined; project_path?: string | undefined }
): Promise<InboxProject> => {
  if (hasValue(input.reply_to)) {
    const parent = context.store.message(input.reply_to);
    if (!parent) {
      throw new InboxError(
        "message_not_found",
        `No message ${input.reply_to}.`
      );
    }
    return required(context.store.project(parent.project_id));
  }
  if (!hasValue(input.project_path)) {
    throw new InboxError(
      "validation_error",
      "project_path: required for a new thread (the shim fills it from its folder)."
    );
  }
  return await context.resolveProject(input.project_path);
};

/**
 * The folder inside `project` an agent sent from, when it is not the root
 * (`InboxMessage.base_path`): relative image paths in its body start there.
 */
const sendBasePath = (
  projectPath: string | undefined,
  project: InboxProject
): string | null => {
  if (!hasValue(projectPath) || !isAbsolute(projectPath)) {
    return null;
  }
  let real: string;
  try {
    real = realpathSync(projectPath);
  } catch {
    return null;
  }
  const root = project.root.endsWith(sep)
    ? project.root
    : `${project.root}${sep}`;
  return real !== project.root && real.startsWith(root) ? real : null;
};

/** An agent's message into `project`, routed by the store (send_message, submit_guide). */
export const sendAgentMessage = async (
  context: InboxMcpContext,
  project: InboxProject,
  input: AgentSendInput,
  guide?: InboxGuideRef,
  wakes = false
): Promise<{
  structured: Record<string, unknown>;
  replayed: boolean;
  questions: number;
  attachments: number;
  superseded: number;
}> => {
  const { store } = context;
  let attachments: InboxAttachment[] | undefined;
  if (input.attachments && input.attachments.length > 0) {
    if (!context.recordAttachments) {
      throw new InboxError(
        "validation_error",
        "attachments: not taken by this Inbox."
      );
    }
    const base =
      hasValue(input.project_path) && isAbsolute(input.project_path)
        ? input.project_path
        : project.root;
    attachments = await context.recordAttachments(
      input.attachments,
      project,
      base
    );
  }
  const sendToStore = () =>
    store.sendMessage({
      project_id: project.id,
      author: {
        kind: "agent",
        host: nonEmpty(input.agent_host?.trim()) ?? null,
        session: nonEmpty(input.agent_session?.trim()) ?? null,
        name: nonEmpty(input.agent_name?.trim()) ?? null,
      },
      body: input.body,
      subject: input.subject ?? null,
      reply_to: input.reply_to ?? null,
      idempotency_key: input.idempotency_key ?? null,
      thread: input.thread ?? null,
      ...(attachments === undefined ? {} : { attachments }),
      guide: guide ?? null,
      base_path: sendBasePath(input.project_path, project),
      supersedes: input.supersedes ?? null,
      ...(wakes ? { wakes: true } : {}),
    });
  const result = sendToStore();
  const { message } = result;
  const landed = required(store.project(message.project_id));
  const questions = (message.questions ?? []).map((q) => ({
    key: q.key,
    kind: q.kind,
    prompt: q.prompt,
  }));
  const superseded = store.supersededBy(message.id);
  return {
    superseded: superseded.length,
    replayed: result.replayed,
    questions: questions.length,
    attachments: message.attachments?.length ?? 0,
    structured: {
      message_id: message.id,
      thread_id: message.thread_id,
      /** True when this message started the thread. */
      new_thread: message.thread_id === message.id,
      thread_name: store.message(message.thread_id)?.thread_name ?? null,
      project: { id: landed.id, name: landed.name, root: landed.root },
      questions,
      attachments: (message.attachments ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        kind: a.kind,
        path: a.path,
      })),
      /** The earlier questions this message superseded (`<message id>/<key>`). */
      superseded,
      replayed: result.replayed,
      cursor: store.messageCursor(message.id) ?? store.cursor(),
      url: threadUrl(context.baseUrl(), message.thread_id),
    },
  };
};
