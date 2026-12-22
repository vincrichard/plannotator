/**
 * `plannotator inbox mcp`: the stdio MCP entry for any agent.
 *
 * A thin JSON-RPC proxy, not a second MCP server: each newline-delimited
 * message on stdin is POSTed to the running Inbox's `/mcp` and every message
 * it answers with goes to stdout, so the tool list and its rules live once, in
 * the server. On every message the shim re-reads `inbox/inbox.json` (never
 * caching the port) and, when the Inbox is stopped, starts it detached with
 * `plannotator inbox --background` semantics: no browser tab.
 *
 * Two arguments are filled on the Inbox's own tools when the agent left them
 * out: `project_path` (this shim's working folder, the agent's project) and
 * `agent_session`, so `asked_by: "me"` and a thread-less `wait_for_reply` mean
 * this agent session. The session is the agent host's own when the shim runs
 * inside one (`inboxHostSessionFromEnv`: a Claude Code session's
 * `PLANNOTATOR_SESSION_TAG`, a Pi bash call's `PI_SESSION_ID`), so a script or
 * command the session runs sends as that session, exactly as its
 * `plannotator_inbox` tool does: the same author, the same default thread, and
 * the person's reply wakes it. Otherwise it is one `ses_` id per shim process,
 * and an MCP client that wants its threads across restarts passes
 * `agent_session` itself.
 *
 * stdout carries JSON-RPC only; anything else goes to stderr.
 */

import { inboxId } from "@plannotator/core/inbox-types";
import {
  INBOX_MAX_REQUEST_BYTES,
  inboxRequestTooLargeMessage,
} from "@plannotator/shared/inbox/connection";
import { inboxStatus } from "@plannotator/shared/inbox/registry";
import type { InboxRegistryEntry } from "@plannotator/shared/inbox/registry";

import {
  hasText,
  ignore,
  isList,
  isRecord,
  messageOf,
} from "../hooks/mod/values";

const FILLED_TOOLS = new Set([
  "send_message",
  "read_thread",
  "wait_for_reply",
  "list_decisions",
  "record_decision",
  "submit_guide",
]);
/** The tools that record an author, and so take `agent_host` / `agent_name` (their schemas are strict). */
const AUTHOR_TOOLS = new Set([
  "send_message",
  "record_decision",
  "submit_guide",
]);

/**
 * The hosts whose connections wake a session, with the name each one's
 * `plannotator_inbox` tool sends (`INBOX_AGENT_NAME` in the Claude Code mod,
 * `PI_INBOX_AGENT_NAME`, `OPENCODE_INBOX_AGENT_NAME`).
 */
export const INBOX_SESSION_HOST_NAMES: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  pi: "Pi",
  opencode: "OpenCode",
};

/** A host session id: what Claude Code, Pi and OpenCode use (UUIDs, `ses_` ids), and nothing that could carry anything else. */
const HOST_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** The agent host session a shim process runs inside. */
export interface InboxHostSession {
  host: string;
  session: string;
  name: string;
}

/**
 * The agent session this process belongs to, from the environment it
 * inherited, or null. `PLANNOTATOR_SESSION_TAG` (`<host>:<session id>`, set by
 * the Claude Code mod in every process its session starts) comes first; then
 * `PI_SESSION_ID`, which Pi sets on each bash tool call. Anything malformed or
 * naming another host is ignored, never guessed at.
 */
export const inboxHostSessionFromEnv = (
  env: Record<string, string | undefined>
): InboxHostSession | null => {
  const tag = env.PLANNOTATOR_SESSION_TAG;
  if (typeof tag === "string") {
    const colon = tag.indexOf(":");
    const host = colon > 0 ? tag.slice(0, colon) : "";
    const session = tag.slice(colon + 1);
    const hostName = Object.hasOwn(INBOX_SESSION_HOST_NAMES, host)
      ? INBOX_SESSION_HOST_NAMES[host]
      : undefined;
    if (hostName !== undefined && HOST_SESSION_ID.test(session)) {
      return { host, session, name: hostName };
    }
  }
  const pi = env.PI_SESSION_ID;
  const piName = INBOX_SESSION_HOST_NAMES.pi;
  if (
    typeof pi === "string" &&
    HOST_SESSION_ID.test(pi) &&
    piName !== undefined
  ) {
    return { host: "pi", session: pi, name: piName };
  }
  return null;
};
/** The 2026-07-28 per-request envelope's protocol-version key. */
const PROTOCOL_VERSION_META_KEY = "io.modelcontextprotocol/protocolVersion";

export interface InboxMcpShimOptions {
  dataDir: string;
  cwd: string;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  /** The agent host session the shim runs inside (`inboxHostSessionFromEnv`); absent: one `ses_` id per process. */
  hostSession?: InboxHostSession | null;
  /** Default: process stdin / stdout. */
  input?: ReadableStream<Uint8Array>;
  write?: (line: string) => void;
}

interface JsonRpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
}

const rpcError = (
  id: string | number | null | undefined,
  message: string,
  code = -32_603
): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  });

/**
 * Fill `project_path` and `agent_session` on the Inbox's tools when absent.
 * `own` is the shim's own `ses_` id; `hostSession` the agent host session the
 * shim runs inside, if any. The host session is adopted only when the agent
 * named no host or that same host (an agent that says it is another host is
 * not that session, and a reply to it must not wake the session), and then its
 * host and name are filled too on the tools that record an author.
 */
export const fillInboxToolArguments = (
  message: JsonRpc,
  cwd: string,
  own: string,
  hostSession?: InboxHostSession | null
): JsonRpc => {
  if (message.method !== "tools/call" || !message.params) {
    return message;
  }
  const { name } = message.params;
  if (typeof name !== "string" || !FILLED_TOOLS.has(name)) {
    return message;
  }
  const given = message.params.arguments;
  const args: Record<string, unknown> = isRecord(given) ? { ...given } : {};
  if (args.project_path === undefined && args.reply_to === undefined) {
    args.project_path = cwd;
  }
  if (args.agent_session === undefined) {
    if (
      hostSession &&
      (args.agent_host === undefined || args.agent_host === hostSession.host)
    ) {
      args.agent_session = hostSession.session;
      if (AUTHOR_TOOLS.has(name)) {
        args.agent_host = hostSession.host;
        if (args.agent_name === undefined) {
          args.agent_name = hostSession.name;
        }
      }
    } else {
      args.agent_session = own;
    }
  }
  return { ...message, params: { ...message.params, arguments: args } };
};

/** The JSON-RPC messages in an SSE body (`data:` lines, joined per event). */
const sseMessages = (text: string): string[] => {
  const out: string[] = [];
  for (const block of text.split(/\r?\n\r?\n/u)) {
    const data = block
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /u, ""))
      .join("\n");
    if (data.trim()) {
      out.push(data);
    }
  }
  return out;
};

/** Every JSON-RPC message in an HTTP answer, in order; text that is not JSON is left out. */
const answeredMessages = (text: string, contentType: string): unknown[] => {
  const plain = text.trim() ? [text] : [];
  const bodies = contentType.includes("text/event-stream")
    ? sseMessages(text)
    : plain;
  return bodies.flatMap((body) => {
    try {
      const parsed: unknown = JSON.parse(body);
      return isList(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  });
};

/** The protocol version an `initialize` answer settles on. */
const protocolVersionOf = (answer: unknown): string | null => {
  const result = isRecord(answer) ? answer.result : undefined;
  return isRecord(result) && typeof result.protocolVersion === "string"
    ? result.protocolVersion
    : null;
};

/**
 * An HTTP-level refusal (413, 400, 406, ...) is a JSON-RPC error the server
 * could not tie to a request, so it carries `id: null`, which a client never
 * matches: it would wait for its request until its own timeout. The error
 * answers this request, so it gets this id.
 */
const withRequestId = (answer: unknown, id: JsonRpc["id"]): unknown =>
  isRecord(answer) &&
  (answer.id === null || answer.id === undefined) &&
  "error" in answer
    ? { ...answer, id }
    : answer;

/** The headers of one POST: the message's own protocol version, else the negotiated one. */
const requestHeaders = (
  message: JsonRpc,
  negotiatedVersion: string | null
): Record<string, string> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const meta = message.params?._meta;
  const envelopeVersion = isRecord(meta)
    ? meta[PROTOCOL_VERSION_META_KEY]
    : undefined;
  if (typeof envelopeVersion === "string") {
    headers["MCP-Protocol-Version"] = envelopeVersion;
  } else if (hasText(negotiatedVersion) && message.method !== "initialize") {
    headers["MCP-Protocol-Version"] = negotiatedVersion;
  }
  return headers;
};

export const runInboxMcpShim = async (
  options: InboxMcpShimOptions
): Promise<void> => {
  const own = inboxId("ses");
  const hostSession = options.hostSession ?? null;
  const write =
    options.write ??
    ((line: string) => {
      process.stdout.write(`${line}\n`);
    });
  let negotiatedVersion: string | null = null;

  const entry = async (): Promise<InboxRegistryEntry> => {
    const status = await inboxStatus(options.dataDir, 1500);
    if (status.state === "running") {
      return status.entry;
    }
    return await options.ensureRunning();
  };

  const forward = async (raw: string): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      write(rpcError(null, "Parse error", -32_700));
      return;
    }
    const message: JsonRpc = isRecord(parsed) ? parsed : {};
    const isRequest = "id" in message && typeof message.method === "string";
    /** Answers the request itself when nothing the Inbox said can. */
    const refuse = (reason: string, code?: number) => {
      if (isRequest) {
        write(rpcError(message.id, reason, code));
      }
    };
    // Only an object can be a tool call; anything else goes on as it came.
    const outgoing = isRecord(parsed)
      ? fillInboxToolArguments(message, options.cwd, own, hostSession)
      : parsed;
    let target: InboxRegistryEntry;
    try {
      target = await entry();
    } catch (error) {
      refuse(`Plannotator Inbox is not running: ${messageOf(error)}`);
      return;
    }
    // Refused before anything is sent: the Inbox would answer 413 to it anyway.
    const body = JSON.stringify(outgoing);
    const bytes = Buffer.byteLength(body);
    if (bytes > INBOX_MAX_REQUEST_BYTES) {
      refuse(inboxRequestTooLargeMessage(bytes), -32_600);
      return;
    }

    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${target.port}/mcp`, {
        method: "POST",
        headers: requestHeaders(message, negotiatedVersion),
        body,
      });
    } catch (error) {
      refuse(`Plannotator Inbox did not answer: ${messageOf(error)}`);
      return;
    }
    if (response.status === 202) {
      return;
    }
    const answers = answeredMessages(
      await response.text(),
      response.headers.get("content-type") ?? ""
    );
    for (const answer of answers) {
      const version = protocolVersionOf(answer);
      if (message.method === "initialize" && version !== null) {
        negotiatedVersion = version;
      }
      write(
        JSON.stringify(
          isRequest && !response.ok ? withRequestId(answer, message.id) : answer
        )
      );
    }
    if (answers.length > 0) {
      return;
    }
    if (response.status === 413) {
      refuse(inboxRequestTooLargeMessage(bytes), -32_600);
    } else {
      refuse(`Plannotator Inbox answered HTTP ${response.status}.`);
    }
  };

  const input = options.input ?? Bun.stdin.stream();
  const inFlight = new Set<Promise<void>>();
  const forget = async (task: Promise<void>) => {
    await task;
    inFlight.delete(task);
  };
  const dispatch = (line: string) => {
    if (!line.trim()) {
      return;
    }
    const task = (async () => {
      try {
        await forward(line);
      } catch (error) {
        process.stderr.write(`[plannotator inbox mcp] ${messageOf(error)}\n`);
      }
    })();
    inFlight.add(task);
    forget(task).catch(ignore);
  };
  // Lines are split on bytes and decoded once each, so a line's cost is linear
  // in its length however many chunks it arrives in (a 4 MiB message is ~64
  // pipe reads; re-scanning the whole pending text on every read was quadratic).
  const decoder = new TextDecoder();
  let pending: Uint8Array[] = [];
  const takeLine = (tail: Uint8Array) => {
    pending.push(tail);
    const line = pending.length === 1 ? pending[0] : Buffer.concat(pending);
    pending = [];
    dispatch(decoder.decode(line));
  };
  for await (const chunk of input) {
    let start = 0;
    let newline: number;
    while ((newline = chunk.indexOf(0x0a, start)) !== -1) {
      takeLine(chunk.subarray(start, newline));
      start = newline + 1;
    }
    // A copy: a stream may reuse its chunk buffer.
    if (start < chunk.length) {
      pending.push(chunk.slice(start));
    }
  }
  if (pending.length > 0) {
    takeLine(new Uint8Array(0));
  }
  await Promise.all(inFlight);
};
