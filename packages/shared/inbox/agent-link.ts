import { spawn } from "node:child_process";
/**
 * Plannotator Inbox: the agent connection for hosts whose plugins run in a
 * JavaScript runtime with `node:` modules (plan step 7): the Pi extension
 * (vendored into `apps/pi-extension/generated/inbox/` by `vendor.sh`) and the
 * OpenCode plugin. The Claude Code mod has its own copy of this logic over the
 * engine's `$` (`apps/hook/hooks/mod/inbox.ts`); the contract, the wake text
 * and the tool shape are shared through `./connection`, never re-written.
 *
 *  - `discoverInboxTools`: read once at session start, and only where
 *    `inbox/inbox.json` exists: the running Inbox's `tools/list`, bounded so a
 *    wedged Inbox cannot hold the host's start; a stopped Inbox is described
 *    by the list it last answered with (`inbox/connection-tools.json`).
 *  - `InboxAgentConnection`: the `plannotator_inbox` tool. Each call re-reads
 *    the registry, starts a stopped Inbox with `plannotator inbox --background`
 *    (detached, never a browser tab), and proxies to the Inbox's `/mcp` with
 *    the filled arguments. No `plannotator` on PATH: the result says to
 *    install Plannotator, once per connection.
 *  - `InboxWake`: one per agent session. A 1 s tick long-polls the bridge for
 *    the person's replies to that session's messages (5 to 60 s backoff, never
 *    giving up), holds a reply until the session has been idle for two ticks,
 *    checks it once more with the Inbox, claims it once across processes
 *    (mkdir of `inbox/claims/<reply id>`), hands the wake text to the host,
 *    and acknowledges `delivered`. It never interrupts a turn: a prompt typed
 *    into the wake's turn takes it over, and the reply is never sent again.
 *    Two host processes on one session (`pi -c` or `--session` twice): only
 *    the holder of the session's lease (`inbox/leases/<host>-<session>.json`)
 *    polls and delivers, and the process the person used last holds it (the
 *    Claude Code mod's rule); the claim keeps a delivery once whatever the
 *    lease says.
 *
 * Imports: `./connection` and `node:` modules only, so the vendored copy
 * resolves inside `generated/inbox/`.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import nodePath from "node:path";

import { requireRecord, hasValue, isRecord } from "../project.ts";
import { fromCallback, sequential } from "../single-flight";
import {
  inboxToolCall,
  inboxToolCallParams,
  inboxToolResultText,
  mcpAnswerOfResponse,
  parseInboxRegistry,
  parseInboxToolList,
} from "./connection";
import type { InboxRegistryView, InboxToolInfo } from "./connection";

/** The longest a host's start waits for a running Inbox's `tools/list` (the mod's bound). */
export const INBOX_DISCOVER_TIMEOUT_MS = 2000;
/** `plannotator inbox --background` waits up to 20 s for the Inbox to answer. */
const START_TIMEOUT_MS = 30_000;

/** The first time a call finds no `plannotator` to start the Inbox with. */
export const INBOX_INSTALL_TEXT =
  "The Plannotator Inbox is not running, and there is no plannotator command on this machine to start it: install Plannotator (https://plannotator.ai/docs/getting-started/installation/), then call again.";
/** Every later call that finds none, in the same session. */
export const INBOX_STILL_MISSING_TEXT =
  "The Plannotator Inbox is not running (no plannotator command on PATH).";

export const inboxRegistryFileOf = (dataDir: string): string =>
  nodePath.join(dataDir, "inbox", "inbox.json");

const rememberedToolsFileOf = (dataDir: string): string =>
  nodePath.join(dataDir, "inbox", "connection-tools.json");

const claimDirOf = (dataDir: string, replyId: string): string =>
  nodePath.join(dataDir, "inbox", "claims", replyId);

/** One session's lease on one host: which of its processes polls and delivers. */
export const inboxLeaseFileOf = (
  dataDir: string,
  host: string,
  sessionId: string
): string =>
  nodePath.join(
    dataDir,
    "inbox",
    "leases",
    `${host}-${sessionId.replaceAll(/[^A-Za-z0-9._-]/gu, "_")}.json`
  );

interface InboxLease {
  owner: string | null;
  at: number;
  touchedAt: number;
}

const parseLease = (text: string | null): InboxLease | null => {
  try {
    const value = requireRecord(JSON.parse(text ?? ""));
    if (typeof value.at !== "number") {
      return null;
    }
    return {
      owner:
        typeof value.owner === "string" && value.owner ? value.owner : null,
      at: value.at,
      touchedAt: typeof value.touchedAt === "number" ? value.touchedAt : 0,
    };
  } catch {
    return null;
  }
};

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
};

const readRegistry = (dataDir: string): InboxRegistryView | null =>
  parseInboxRegistry(readText(inboxRegistryFileOf(dataDir)));

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const mcpCall = async (
  port: number,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ result?: unknown; error?: { message?: string } } | null> => {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    ...(signal ? { signal } : {}),
  });
  return mcpAnswerOfResponse(response.status, await response.text());
};

/**
 * The Inbox tools a session's `plannotator_inbox` tool carries, decided once
 * at session start; null: no tool (no registry, or nothing known about the
 * Inbox's tools).
 */
export const discoverInboxTools = async (
  dataDir: string,
  options: { timeoutMs?: number } = {}
): Promise<InboxToolInfo[] | null> => {
  if (!existsSync(inboxRegistryFileOf(dataDir))) {
    return null;
  }
  const registry = readRegistry(dataDir);
  if (registry) {
    const answer = await mcpCall(
      registry.port,
      "tools/list",
      {},
      AbortSignal.timeout(options.timeoutMs ?? INBOX_DISCOVER_TIMEOUT_MS)
    ).catch(() => null);
    const tools =
      answer && "result" in answer ? parseInboxToolList(answer.result) : [];
    if (tools.length > 0) {
      try {
        const file = rememberedToolsFileOf(dataDir);
        writeFileSync(`${file}.tmp`, JSON.stringify({ tools }), {
          mode: 0o600,
        });
        chmodSync(`${file}.tmp`, 0o600);
        renameSync(`${file}.tmp`, file);
      } catch {
        // Remembering is a convenience: the next start reads the live list again.
      }
      return tools;
    }
  }
  let remembered: unknown = null;
  try {
    remembered = JSON.parse(readText(rememberedToolsFileOf(dataDir)) ?? "null");
  } catch {
    remembered = null;
  }
  const tools = parseInboxToolList(remembered);
  return tools.length > 0 ? tools : null;
};

/** An agent's `project_path` as an existing folder's realpath (relative to `cwd` unless absolute), or null. */
export const inboxProjectDir = (cwd: string, given: string): string | null => {
  try {
    const real = realpathSync(
      nodePath.isAbsolute(given) ? given : nodePath.resolve(cwd, given)
    );
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
};

export interface InboxAgentConnectionOptions {
  dataDir: string;
  /** The host named on messages and deliveries (`pi`, `opencode`). */
  host: string;
  /** How the person sees this agent ("Pi", "OpenCode"): the thread's "Delivered to <name>". */
  agentName: string;
  tools: readonly InboxToolInfo[];
  /** The command that starts the Inbox. Default: PLANNOTATOR_BIN, else `plannotator` on PATH, else ~/.local/bin/plannotator. */
  command?: string;
}

const runOnce = async (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<{ missing: boolean; exitCode: number | null; output: string }> =>
  await fromCallback((resolve) => {
    let output = "";
    let settled = false;
    const done = (value: {
      missing: boolean;
      exitCode: number | null;
      output: string;
    }) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      resolve({
        missing: (isRecord(error) ? error : {}).code === "ENOENT",
        exitCode: null,
        output: errorText(error),
      });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      done({
        missing: false,
        exitCode: null,
        output: `${output}\n(no answer within ${START_TIMEOUT_MS / 1000} s)`,
      });
    }, START_TIMEOUT_MS);
    child.stdout?.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      output += String(chunk);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      done({
        missing: error.code === "ENOENT",
        exitCode: null,
        output: error.message,
      });
    });
    child.on("close", (code) => {
      done({ missing: false, exitCode: code, output });
    });
  });

/** The `plannotator_inbox` tool and the bridge doors, for one host process. */
export class InboxAgentConnection {
  readonly tools: readonly InboxToolInfo[];
  private saidInstall = false;

  readonly options: InboxAgentConnectionOptions;
  constructor(options: InboxAgentConnectionOptions) {
    this.options = options;
    this.tools = options.tools;
  }

  get dataDir(): string {
    return this.options.dataDir;
  }

  get host(): string {
    return this.options.host;
  }

  /** A `plannotator_inbox` call from `sessionId`, working in `cwd`; `wakes` when this session's wake runs (replies arrive as turns). */
  async callTool(
    input: unknown,
    at: { sessionId: string; cwd: string; wakes?: boolean }
  ): Promise<{ text: string; isError: boolean }> {
    const call = inboxToolCall(input, this.tools, {
      project_path: at.cwd,
      agent_session: at.sessionId,
      agent_host: this.options.host,
      agent_name: this.options.agentName,
    });
    if ("error" in call) {
      return { text: call.error, isError: true };
    }
    if (call.projectPath !== undefined) {
      // The agent named the project: an existing folder, relative to the working folder, or nothing reaches the Inbox.
      const resolved = inboxProjectDir(at.cwd, call.projectPath);
      if (!hasValue(resolved)) {
        return {
          text: `Invalid plannotator_inbox call: project_path ${call.projectPath} is not an existing folder.`,
          isError: true,
        };
      }
      call.arguments.project_path = resolved;
    }
    const running = await this.ensureRunning();
    if ("error" in running) {
      return { text: running.error, isError: true };
    }
    let answer: Awaited<ReturnType<typeof mcpCall>>;
    try {
      answer = await mcpCall(
        running.port,
        "tools/call",
        inboxToolCallParams(call, { wakes: at.wakes === true })
      );
    } catch (error) {
      return {
        text: `The Plannotator Inbox did not answer (${errorText(error)}).`,
        isError: true,
      };
    }
    if (!answer) {
      return {
        text: "The Plannotator Inbox gave an answer this session could not read.",
        isError: true,
      };
    }
    if (answer.error) {
      const message = answer.error.message ?? "unknown error";
      // An action this Inbox lost (a downgrade since session start).
      if (/not found|unknown tool/iu.test(message)) {
        return {
          text: `This Plannotator Inbox has no ${call.name}; update Plannotator. (${message})`,
          isError: true,
        };
      }
      return {
        text: `The Plannotator Inbox refused the call: ${message}`,
        isError: true,
      };
    }
    return inboxToolResultText(answer.result);
  }

  /** Running: the registry's port answers health with the registry's serverSession. */
  private static async isRunning(
    registry: InboxRegistryView
  ): Promise<boolean> {
    try {
      const response = await fetch(
        `http://127.0.0.1:${registry.port}/api/inbox/health`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (response.status !== 200) {
        return false;
      }
      return (
        requireRecord(await response.json()).serverSession ===
        registry.serverSession
      );
    } catch {
      return false;
    }
  }

  /** The running Inbox, starting a stopped one detached (no browser) first. */
  async ensureRunning(): Promise<InboxRegistryView | { error: string }> {
    const known = readRegistry(this.dataDir);
    if (known && (await InboxAgentConnection.isRunning(known))) {
      return known;
    }
    const started = await this.startInbox();
    if (started.missing) {
      const text = this.saidInstall
        ? INBOX_STILL_MISSING_TEXT
        : INBOX_INSTALL_TEXT;
      this.saidInstall = true;
      return { error: text };
    }
    if (started.exitCode !== 0) {
      const why = started.output.trim() || `exit ${started.exitCode}`;
      if (/unknown command/iu.test(why)) {
        return {
          error:
            "The plannotator on PATH has no Inbox (an older version); update Plannotator.",
        };
      }
      return { error: `The Plannotator Inbox did not start: ${why}` };
    }
    return (
      readRegistry(this.dataDir) ?? {
        error: "The Plannotator Inbox started but wrote no registry.",
      }
    );
  }

  /** `plannotator inbox --background`: a one-shot that detaches the Inbox into its own session and waits for it. */
  private async startInbox(): Promise<{
    missing: boolean;
    exitCode: number | null;
    output: string;
  }> {
    const candidates = (() => {
      if (hasValue(this.options.command)) {
        return [this.options.command];
      }
      if (hasValue(process.env.PLANNOTATOR_BIN?.trim())) {
        return [process.env.PLANNOTATOR_BIN.trim()];
      }
      return [
        "plannotator",
        nodePath.join(homedir(), ".local", "bin", "plannotator"),
      ];
    })();
    for await (const command of sequential(candidates)) {
      const run = await runOnce(command, ["inbox", "--background"], {
        ...process.env,
        PLANNOTATOR_DATA_DIR: this.dataDir,
      });
      if (!run.missing) {
        return run;
      }
    }
    return { missing: true, exitCode: null, output: "" };
  }

  /** One bridge request for `session` (bearer token from the registry, re-read every time); null when the Inbox did not answer. */
  async bridge(
    path: string,
    session: string,
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ status: number; text: string } | null> {
    const registry = readRegistry(this.dataDir);
    if (!registry) {
      return null;
    }
    try {
      const response = await fetch(`http://127.0.0.1:${registry.port}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${registry.token}`,
        },
        body: JSON.stringify({ session, host: this.options.host, ...body }),
        ...(signal ? { signal } : {}),
      });
      return { status: response.status, text: await response.text() };
    } catch {
      return null;
    }
  }
  leaseFor(sessionId: string) {
    const file = inboxLeaseFileOf(this.dataDir, this.host, sessionId);
    return {
      read: () => parseLease(readText(file)),
      write: (lease: InboxLease) => {
        writeLease(file, lease);
      },
    };
  }
  claimReply(id: string) {
    const claim = claimDirOf(this.dataDir, id);
    try {
      mkdirSync(nodePath.join(claim, ".."), { recursive: true, mode: 0o700 });
      mkdirSync(claim, { mode: 0o700 });
    } catch (error) {
      return isRecord(error) && error.code === "EEXIST" ? "taken" : null;
    }
    return (marker: "reported" | "delivered", text: string) => {
      writeQuietly(nodePath.join(claim, marker), text);
    };
  }
}
const writeLease = (file: string, lease: InboxLease): void => {
  try {
    mkdirSync(nodePath.join(file, ".."), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(lease), { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // Unwritable: the claim still keeps every delivery once.
  }
};

const writeQuietly = (path: string, text: string): void => {
  try {
    writeFileSync(path, text, { mode: 0o600 });
  } catch {
    // A marker only.
  }
};
export {
  InboxWake,
  INBOX_TICK_MS,
  INBOX_RETRY_MS,
  INBOX_POLL_WAIT_MS,
  INBOX_LEASE_EVERY_MS,
  INBOX_LEASE_STALE_MS,
} from "../host-control";
export type { InboxWakeTarget } from "../host-control";
