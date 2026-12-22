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

import { McpServer } from "@modelcontextprotocol/server";
import { fromCallback } from "@plannotator/ai/types";
import type { InboxLine, InboxMessage } from "@plannotator/core/inbox-types";
import { hasValue, required } from "@plannotator/core/project";
import { InboxError } from "@plannotator/shared/inbox/schema";
import * as z from "zod";

import { recordAgentDecision } from "./inbox-decisions";
import { registerInboxGuideTools } from "./inbox-guides";
import type { InboxMcpContext } from "./inbox-mcp-tools";
import {
  INBOX_WAIT_DEFAULT_MS,
  INBOX_WAIT_MAX_SECONDS,
  INBOX_MCP_INSTRUCTIONS,
  SEND_MESSAGE_DESCRIPTION,
  PROJECT_PATH_DESCRIPTION,
  AGENT_SESSION_DESCRIPTION,
  SEND_ROUTING_FIELDS,
  callerWakes,
  INBOX_REPLY_ARRIVES_TEXT,
  ok,
  guarded,
  threadUrl,
  threadOf,
  lastAgentCursor,
  replyResult,
  sendProject,
  sendAgentMessage,
} from "./inbox-mcp-tools";
import { nonEmpty } from "./path-utils";

export {
  INBOX_WAIT_DEFAULT_MS,
  INBOX_WAIT_MAX_SECONDS,
  INBOX_MCP_TOOLS,
  INBOX_MCP_INSTRUCTIONS,
  SEND_MESSAGE_DESCRIPTION,
  SUPERSEDES_DESCRIPTION,
  SEND_ROUTING_FIELDS,
  callerWakes,
  INBOX_REPLY_ARRIVES_TEXT,
  ok,
  fail,
  guarded,
  sendProject,
  sendAgentMessage,
} from "./inbox-mcp-tools";
export type {
  InboxMcpContext,
  ToolResult,
  AgentSendInput,
} from "./inbox-mcp-tools";
export const createInboxMcpServer = (context: InboxMcpContext): McpServer => {
  const { store } = context;
  const server = new McpServer(
    { name: "plannotator-inbox", version: "1.0.0" },
    { instructions: INBOX_MCP_INSTRUCTIONS, capabilities: { tools: {} } }
  );

  server.registerTool(
    "send_message",
    {
      title: "Send a message to the person",
      description: SEND_MESSAGE_DESCRIPTION,
      inputSchema: z
        .object({
          body: z
            .string()
            .min(1)
            .describe(
              "The message, markdown. Question blocks render as answerable cards. In a block, add `Stopped: <why>` only for a question that leaves you nothing else to work on (otherwise leave the line out, never `Stopped: no`); `Holds up: <work>; <work>` names the work that waits while you go on."
            ),
          ...SEND_ROUTING_FIELDS,
          attachments: z
            .array(z.string())
            .optional()
            .describe(
              'Files to show the person beside your message, e.g. ["docs/plan.md", "/tmp/checkout.png", "src/retry.mjs"]: absolute (anywhere you can read) or relative to project_path. Any regular file, any size. Markdown, plain text, config and data files, Mermaid and Graphviz sources and HTML (its relative images and frames load from its folder) open in Plannotator\'s viewers; images (PNG, JPEG, GIF, WebP, SVG, AVIF, BMP, ICO) show in the message; source code, scripts and other text open as code with line comments; PDFs and anything else are offered as a download. Folders and .env files are refused. The Inbox keeps the version you sent and shows the file as it is now, saying when it changed. The person\'s annotations, including comments on images and code lines, come back in their reply. Each attachment\'s kind in the result is markdown, text, html, mermaid, graphviz, code, image, pdf or file; treat any other as file. A markdown link to an attached file in the body, e.g. [the mock](proto/admin.html), opens it beside the thread.'
            ),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input, ctx) =>
      await guarded(async () => {
        const project = await sendProject(context, input);
        const sent = await sendAgentMessage(
          context,
          project,
          input,
          undefined,
          callerWakes(ctx)
        );
        const asked =
          (sent.questions > 0
            ? ` asking ${sent.questions} question${sent.questions === 1 ? "" : "s"}`
            : "") +
          (sent.attachments > 0
            ? ` with ${sent.attachments} attachment${sent.attachments === 1 ? "" : "s"}`
            : "") +
          (sent.superseded > 0
            ? `, superseding ${sent.superseded} earlier question${sent.superseded === 1 ? "" : "s"}`
            : "");
        return ok(
          `${sent.replayed ? "Already sent" : "Sent"} to the Plannotator Inbox${asked} (thread ${String(sent.structured.thread_id)}, ${String(sent.structured.url)}). ${callerWakes(ctx) ? INBOX_REPLY_ARRIVES_TEXT : "Call wait_for_reply with this thread_id for the answer, or go on and read_thread later."}`,
          sent.structured
        );
      })
  );

  server.registerTool(
    "read_thread",
    {
      title: "Read a thread, or list your threads",
      description:
        "Read one Inbox thread (thread_id or message_id): every message with its questions and the person's answers. Without an id, list this project's threads, newest activity first, each with its section in the person's list: only the ones you sent in unless asked_by is \"anyone\", and only open ones unless include_resolved.",
      inputSchema: z
        .object({
          thread_id: z.string().optional(),
          message_id: z.string().optional(),
          project_path: z
            .string()
            .optional()
            .describe(PROJECT_PATH_DESCRIPTION),
          asked_by: z
            .enum(["me", "anyone"])
            .optional()
            .describe('Default "me" when your session is known.'),
          include_resolved: z.boolean().optional(),
          limit: z
            .number()
            .int()
            .min(1)
            .max(100)
            .optional()
            .describe("Threads to list (default 20)."),
          agent_session: z
            .string()
            .optional()
            .describe(AGENT_SESSION_DESCRIPTION),
        })
        .strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) =>
      await guarded(async () => {
        const threadId = threadOf(store, input);
        if (hasValue(threadId)) {
          store.markAgentChecked(threadId);
          const thread = required(store.thread(threadId));
          const replies = thread.messages.filter(
            (m) => m.author.kind === "person"
          ).length;
          return ok(
            `Thread ${threadId}${hasValue(thread.subject) ? ` (${thread.subject})` : ""}: ${thread.messages.length} message${thread.messages.length === 1 ? "" : "s"}, ${replies} from the person${hasValue(thread.resolved_at) ? ", resolved" : ""}.`,
            { thread, url: threadUrl(context.baseUrl(), threadId) }
          );
        }
        if (!hasValue(input.project_path)) {
          throw new InboxError(
            "validation_error",
            "project_path: required to list threads (or pass thread_id)."
          );
        }
        const project = await context.resolveProject(input.project_path);
        const session = nonEmpty(input.agent_session?.trim()) ?? null;
        const askedBy = input.asked_by ?? (hasValue(session) ? "me" : "anyone");
        if (askedBy === "me" && !hasValue(session)) {
          throw new InboxError(
            "validation_error",
            'asked_by: "me" needs agent_session.'
          );
        }
        let threads = store.listRows({
          projectId: project.id,
          session: askedBy === "me" ? session : null,
        });
        // A thread an agent wrote in after its archive line still takes a reply: listed like an open one.
        if (!(input.include_resolved === true)) {
          threads = threads.filter(
            (t) => t.resolved_at === null || t.agent_after_archive === true
          );
        }
        const limit = input.limit ?? 20;
        const total = threads.length;
        threads = threads.slice(0, limit);
        return ok(
          `${total} thread${total === 1 ? "" : "s"} in ${project.name}${total > limit ? `, showing ${limit}` : ""}.`,
          {
            project: { id: project.id, name: project.name, root: project.root },
            threads,
            total,
          }
        );
      })
  );

  server.registerTool(
    "resolve_message",
    {
      title: "Resolve a thread",
      description:
        "Archive the thread a message belongs to for the person; use it only when nothing in it is left for them to read or answer. resolved: false reopens it. Its questions read as closed; the person sees the thread as Archived.",
      inputSchema: z
        .object({
          message_id: z
            .string()
            .describe("Any message id in the thread, or the thread id."),
          resolved: z.boolean().optional().describe("Default true."),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) =>
      await guarded(() => {
        const summary = store.resolveThread(
          input.message_id,
          input.resolved ?? true
        );
        return ok(
          `Thread ${summary.thread_id} is ${hasValue(summary.resolved_at) ? "resolved" : "open"}.`,
          { thread: summary }
        );
      })
  );

  server.registerTool(
    "wait_for_reply",
    {
      title: "Wait for the person's reply",
      description:
        'Wait for the person\'s reply in a thread (thread_id or message_id), or in any open thread you asked when neither is given. Returns the reply as soon as it lands, or { status: "waiting", cursor } after about 50 seconds: call again with that cursor to keep waiting. Without a cursor, any reply after your last message in the thread counts.',
      inputSchema: z
        .object({
          thread_id: z.string().optional(),
          message_id: z.string().optional(),
          cursor: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe("The cursor a previous call returned."),
          timeout_seconds: z
            .number()
            .int()
            .min(1)
            .max(INBOX_WAIT_MAX_SECONDS)
            .optional()
            .describe("Wait at most this long (default 50)."),
          project_path: z
            .string()
            .optional()
            .describe(PROJECT_PATH_DESCRIPTION),
          agent_session: z
            .string()
            .optional()
            .describe(AGENT_SESSION_DESCRIPTION),
        })
        .strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input, ctx) =>
      await guarded(async () => {
        // An open wait is presence: the session that asked is not "ended" while it waits here.
        const holder = input.agent_session?.trim();
        const holdPresence = () =>
          hasValue(holder) ? context.presence?.hold(holder) : undefined;
        const release = holdPresence();
        try {
          const single = threadOf(store, input);
          let threadIds: string[];
          if (hasValue(single)) {
            threadIds = [single];
          } else {
            const session = input.agent_session?.trim();
            if (!hasValue(session)) {
              throw new InboxError(
                "validation_error",
                "thread_id: required (or agent_session, to wait on every thread you asked)."
              );
            }
            const project = hasValue(input.project_path)
              ? await context.resolveProject(input.project_path)
              : null;
            const projectId = project?.id ?? null;
            threadIds = store
              .listRows({ projectId, session })
              .filter(
                (t) => t.resolved_at === null || t.agent_after_archive === true
              )
              .map((t) => t.thread_id);
          }
          const caller = nonEmpty(input.agent_session?.trim()) ?? null;
          const thresholds = new Map(
            threadIds.map((id) => [
              id,
              input.cursor ?? lastAgentCursor(store, id, caller),
            ])
          );
          // A New message (step 8) belongs to the session the person picked: it
          // never answers another session's wait.
          const forCaller = (message: InboxMessage) =>
            !message.to || message.to.session === caller;

          const findExisting = (): InboxMessage | null => {
            let best: { message: InboxMessage; seq: number } | null = null;
            for (const [threadId, threshold] of thresholds) {
              for (const message of store.thread(threadId)?.messages ?? []) {
                if (message.author.kind !== "person" || !forCaller(message)) {
                  continue;
                }
                const seq = store.messageCursor(message.id) ?? 0;
                if (seq > threshold && (!best || seq < best.seq)) {
                  best = { message, seq };
                }
              }
            }
            return best?.message ?? null;
          };

          const existing = findExisting();
          if (existing) {
            return replyResult(store, existing, context.baseUrl());
          }
          // A resolved thread takes no reply: say so now instead of holding the call.
          // (An agent that wrote after the archive line can still get a reply there.)
          const isResolved = () =>
            hasValue(single) &&
            store.message(single)?.resolved_at !== undefined &&
            store.message(single)?.resolved_at !== null &&
            !store.agentAfterArchive(single);
          if (isResolved()) {
            return ok(`Thread ${single} is resolved; no reply will come.`, {
              status: "resolved",
              thread_id: single,
              cursor: store.cursor(),
            });
          }

          const waitMs = hasValue(input.timeout_seconds)
            ? input.timeout_seconds * 1000
            : (context.waitDefaultMs ?? INBOX_WAIT_DEFAULT_MS);
          const signal: AbortSignal | undefined = ctx?.mcpReq?.signal;
          const outcome = await fromCallback<
            | { kind: "reply"; message: InboxMessage }
            | { kind: "resolved"; threadId: string }
            | { kind: "timeout" }
          >((resolve) => {
            let done = false;
            const finish = (value: Parameters<typeof resolve>[0]) => {
              if (done) {
                return;
              }
              done = true;
              clearTimeout(timer);
              unsubscribe();
              signal?.removeEventListener("abort", onAbort);
              resolve(value);
            };
            const onAbort = () => {
              finish({ kind: "timeout" });
            };
            const timer = setTimeout(() => {
              finish({ kind: "timeout" });
            }, waitMs);
            const unsubscribe = store.subscribe((line: InboxLine) => {
              if (line.kind !== "message") {
                return;
              }
              const message = line.record;
              const threshold = thresholds.get(message.thread_id);
              if (threshold === undefined) {
                return;
              }
              if (
                message.author.kind === "person" &&
                forCaller(message) &&
                line.seq > threshold &&
                store.messageCursor(message.id) === line.seq
              ) {
                finish({ kind: "reply", message });
              } else if (
                message.id === message.thread_id &&
                message.resolved_at !== null &&
                threadIds.length === 1 &&
                !store.agentAfterArchive(message.id)
              ) {
                finish({ kind: "resolved", threadId: message.id });
              }
            });
            signal?.addEventListener("abort", onAbort);
          });
          if (outcome.kind === "reply") {
            return replyResult(store, outcome.message, context.baseUrl());
          }
          const cursor = store.cursor();
          if (outcome.kind === "resolved") {
            return ok(
              `The person resolved thread ${outcome.threadId} without a reply.`,
              { status: "resolved", thread_id: outcome.threadId, cursor }
            );
          }
          return ok(
            `No reply yet. Call wait_for_reply again with cursor ${cursor} to keep waiting, or go on and check later.`,
            { status: "waiting", cursor, thread_ids: threadIds }
          );
        } finally {
          release?.();
        }
      })
  );

  // ── Step 3: decisions (the rules: packages/server/inbox-decisions.ts) ──

  server.registerTool(
    "list_decisions",
    {
      title: "List the project's decisions",
      description:
        "List the decisions that hold in this project (state \"current\", the default), or the replaced, retired or all of them, oldest first. Each has text, reason, source (an answer the person sent, an agent's record_decision, or the person's own words), state, version and, for a replaced one, replacement_id.",
      inputSchema: z
        .object({
          project_path: z
            .string()
            .optional()
            .describe(PROJECT_PATH_DESCRIPTION),
          state: z
            .enum(["current", "replaced", "retired", "all"])
            .optional()
            .describe('Default "current".'),
          agent_session: z
            .string()
            .optional()
            .describe(AGENT_SESSION_DESCRIPTION),
        })
        .strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) =>
      await guarded(async () => {
        if (!hasValue(input.project_path)) {
          throw new InboxError(
            "validation_error",
            "project_path: required (the shim fills it from its folder)."
          );
        }
        const project = await context.resolveProject(input.project_path);
        const state = input.state ?? "current";
        const decisions = store
          .decisionsOf(project.id)
          .filter((d) => state === "all" || d.state === state);
        const label = state === "all" ? "" : ` ${state}`;
        return ok(
          `${decisions.length}${label} decision${decisions.length === 1 ? "" : "s"} in ${project.name}.`,
          {
            project: { id: project.id, name: project.name, root: project.root },
            decisions,
          }
        );
      })
  );

  server.registerTool(
    "record_decision",
    {
      title: "Record a decision in the project",
      description:
        'Record a decision that now holds in this project, one you settled with the person (it shows on their Decisions page as recorded by you). text is the decision as one statement, e.g. "Webhooks are verified before any database write."; reason says why. To have the person\'s answer to a question recorded instead, write `Decision: when answered` in the question block.',
      inputSchema: z
        .object({
          text: z.string().min(1).describe("The decision, one statement."),
          reason: z.string().optional().describe("Why it holds."),
          project_path: z
            .string()
            .optional()
            .describe(PROJECT_PATH_DESCRIPTION),
          idempotency_key: z
            .string()
            .optional()
            .describe(
              "Any unique string; recording again with the same key answers the first decision."
            ),
          agent_session: z
            .string()
            .optional()
            .describe(AGENT_SESSION_DESCRIPTION),
          agent_name: z
            .string()
            .optional()
            .describe('How the person sees you, e.g. "Claude Code".'),
          agent_host: z
            .string()
            .optional()
            .describe("Your agent host, e.g. claude-code, codex, cursor."),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) =>
      await guarded(async () => {
        if (!hasValue(input.project_path)) {
          throw new InboxError(
            "validation_error",
            "project_path: required (the shim fills it from its folder)."
          );
        }
        const project = await context.resolveProject(input.project_path);
        const { decision, replayed } = recordAgentDecision(store, {
          project_id: project.id,
          text: input.text,
          reason: input.reason ?? null,
          agent: {
            host: nonEmpty(input.agent_host?.trim()) ?? null,
            session: nonEmpty(input.agent_session?.trim()) ?? null,
            name: nonEmpty(input.agent_name?.trim()) ?? null,
          },
          idempotency_key: input.idempotency_key ?? null,
        });
        return ok(
          `${replayed ? "Already recorded" : "Recorded"} in ${project.name}'s decisions (${decision.id}).`,
          {
            decision,
            project: { id: project.id, name: project.name, root: project.root },
            replayed,
            url: `${context.baseUrl()}#decisions=${project.id}&decision=${decision.id}`,
          }
        );
      })
  );

  // Guided reviews (step 5): packages/server/inbox-guides.ts.
  registerInboxGuideTools(server, context);

  return server;
};
