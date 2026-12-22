/**
 * `plannotator inbox`: the Plannotator Inbox subcommand.
 *
 *   plannotator inbox               start the Inbox here and open it in the
 *                                   browser, or open the one already running
 *   plannotator inbox --background  start it detached (no browser), print the
 *                                   URL, exit 0; what agents and the shim run
 *   plannotator inbox --no-open     run here without opening a browser
 *   plannotator inbox --tailscale   also publish it over the tailnet for this
 *                                   run (with any of the above; a running
 *                                   Inbox is asked to publish), for the
 *                                   Tailscale login that owns this machine
 *   plannotator inbox mcp           the stdio MCP entry for any agent
 *
 * On demand never pops a tab mid-work: only a person running `plannotator
 * inbox` opens one. The Inbox never registers in `sessions/` (it would hold
 * auto-update back forever); its own registry is `inbox/inbox.json`.
 */

import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import nodePath from "node:path";

import {
  INBOX_AGENT_LABELS,
  INBOX_NOTE_AGENT_IDS,
} from "@plannotator/core/inbox-types";
import type {
  InboxConnectReport,
  InboxNoteAgentId,
} from "@plannotator/core/inbox-types";
import { openBrowser } from "@plannotator/server/browser";
import {
  handleInboxServerReady,
  startInboxServer,
} from "@plannotator/server/inbox";
import {
  addInboxNote,
  inboxNotesDisabled,
  markNotesAsked,
} from "@plannotator/server/inbox-agent-notes";
import {
  agentSpec,
  createAgentEnvironment,
  formatConnectReport,
  inboxConnectDisabled,
} from "@plannotator/server/inbox-agents";
import { exposureWarning } from "@plannotator/server/inbox-tailscale";
import type { InboxTailscaleState } from "@plannotator/server/inbox-tailscale";
import { writeUrlQr } from "@plannotator/server/qr";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import {
  acquireInboxStartLock,
  inboxStatus,
  readInboxRegistry,
  waitForInbox,
} from "@plannotator/shared/inbox/registry";
import type { InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { inboxDir } from "@plannotator/shared/inbox/schema";

import { hasText, ignore, isRecord, messageOf } from "../hooks/mod/values";
import { getCliVersion } from "./cli";
import { inboxHostSessionFromEnv, runInboxMcpShim } from "./inbox-mcp-shim";

type InboxServer = Awaited<ReturnType<typeof startInboxServer>>;

/** The running Inbox's own answers; the same program wrote them, so only the shape's outline is checked. */
const isTailscaleAnswer = (
  value: unknown
): value is { tailscale: InboxTailscaleState } =>
  isRecord(value) && isRecord(value.tailscale);

const isConnectAnswer = (
  value: unknown
): value is { connect: InboxConnectReport } =>
  isRecord(value) && isRecord(value.connect);

export const INBOX_LOG_FILE = "inbox.log";
/** Set by a starter that holds the start lock for the detached Inbox it spawns. */
const LOCK_HELD_ENV = "PLANNOTATOR_INBOX_LOCK_HELD";
/**
 * Set on an Inbox started detached (`--background`, a connection or the shim
 * starting a stopped one, the window's Restart): such a start never connects
 * agents, which only a person's `plannotator inbox` does. Scrubbed at start.
 * LOCK_HELD_ENV alone means the same (an older Inbox's spawn, which predates
 * this marker; see runInboxCommand).
 */
const DETACHED_ENV = "PLANNOTATOR_INBOX_DETACHED";
/** How long a starter waits for a detached Inbox to answer its health check. */
const START_TIMEOUT_MS = 20_000;

/**
 * The argv that runs this same CLI: the compiled binary alone, or bun plus the
 * entry script. Exported for `plannotator inbox --help`, whose agent guide
 * names it, as the window's connect snippets do (`mcp_command`).
 */
export const selfCommand = (): [string, ...string[]] => {
  const [, script] = process.argv;
  if (
    hasText(script) &&
    /\.(?:[cm]?[jt]s)$/u.test(script) &&
    existsSync(script)
  ) {
    return [process.execPath, script];
  }
  return [process.execPath];
};

/** Spawn `plannotator inbox --no-open` in its own session, output to inbox/inbox.log. */
const spawnDetachedInbox = (dataDir: string, tailscale: boolean): void => {
  const dir = inboxDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = openSync(nodePath.join(dir, INBOX_LOG_FILE), "a", 0o600);
  const [command, ...rest] = selfCommand();
  const child = spawn(
    command,
    [...rest, "inbox", "--no-open", ...(tailscale ? ["--tailscale"] : [])],
    {
      detached: true,
      // Never the starter's folder: a long-lived process would hold the agent's
      // project as its working directory (on Windows that blocks deleting or
      // renaming it). Everything the Inbox reads is an absolute path.
      cwd: dir,
      windowsHide: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        PLANNOTATOR_DATA_DIR: dataDir,
        [LOCK_HELD_ENV]: "1",
        [DETACHED_ENV]: "1",
      },
    }
  );
  child.unref();
  closeSync(log);
};

/** Wait for the Inbox to answer as running; null on timeout. */
const waitUntilRunning = async (
  dataDir: string
): Promise<InboxRegistryEntry | null> =>
  await waitForInbox(async () => {
    const next = await inboxStatus(dataDir, 1000);
    return next.state === "running" ? next.entry : null;
  }, START_TIMEOUT_MS);

/**
 * A busy Inbox (live pid, port taking the request, no answer yet) is waited
 * for, never replaced: a second process would be a second writer on the store.
 */
const waitForBusyInbox = async (
  dataDir: string,
  pid: number
): Promise<InboxRegistryEntry> => {
  const running = await waitUntilRunning(dataDir);
  if (!running) {
    throw new Error(
      `The Plannotator Inbox (pid ${pid}) is running but not answering; quit it and try again.`
    );
  }
  return running;
};

/**
 * The running Inbox's registry entry, starting a stopped one detached when
 * needed. Never opens a browser. Throws when it cannot be started.
 */
export const ensureInboxRunning = async (
  dataDir: string,
  options: { tailscale?: boolean } = {}
): Promise<InboxRegistryEntry> => {
  const status = await inboxStatus(dataDir);
  if (status.state === "running") {
    return status.entry;
  }
  if (status.state === "busy") {
    return await waitForBusyInbox(dataDir, status.entry.pid);
  }
  const release = acquireInboxStartLock(dataDir);
  if (release) {
    try {
      spawnDetachedInbox(dataDir, options.tailscale === true);
    } catch (error) {
      release();
      throw error;
    }
  }
  try {
    const running = await waitUntilRunning(dataDir);
    if (!running) {
      throw new Error(
        `The Plannotator Inbox did not start; see ${nodePath.join(inboxDir(dataDir), INBOX_LOG_FILE)}.`
      );
    }
    return running;
  } finally {
    release?.();
  }
};

/** Where the Inbox is on the tailnet, or why it is not there; the Inbox runs locally either way. Stderr only. */
const reportTailnet = (
  state:
    | (Partial<InboxTailscaleState> & {
        url: string | null;
        error: string | null;
      })
    | undefined,
  requested: boolean
): void => {
  if (!state) {
    if (requested) {
      process.stderr.write("Over your tailnet: not published.\n");
    }
    return;
  }
  if (state.exposed !== undefined && state.exposed.length > 0) {
    process.stderr.write(
      `Warning: ${exposureWarning(state.exposed)} Open Settings > Over your tailnet to replace it.\n`
    );
  }
  if (requested && state.on === false && state.source === "env") {
    process.stderr.write(
      "Not published over your tailnet: PLANNOTATOR_INBOX_TAILSCALE turns it off in the Inbox's environment.\n"
    );
    return;
  }
  if (hasText(state.url)) {
    const allowed = state.allowed ?? [];
    const who = allowed.length > 0 ? ` (only ${allowed.join(", ")})` : "";
    process.stderr.write(`Over your tailnet: ${state.url}${who}\n`);
    writeUrlQr(state.url);
    return;
  }
  if (hasText(state.error)) {
    process.stderr.write(
      `Not published over your tailnet: ${state.error} The Inbox runs on this computer as usual.\n`
    );
  }
};

/** `--tailscale` is for this run; say how to keep it. */
const reportFlagScope = (): void => {
  process.stderr.write(
    'Published for this run. To publish at every start, turn on "Over your tailnet" in the Inbox\'s Settings (or set PLANNOTATOR_INBOX_TAILSCALE=1).\n'
  );
};

/**
 * `--tailscale` with an Inbox already running: ask it to publish for this
 * run, through its token-guarded connection route. An Inbox that predates
 * the route answers 404.
 */
const publishRunningInbox = async (
  entry: InboxRegistryEntry
): Promise<void> => {
  try {
    const response = await fetch(
      `http://127.0.0.1:${entry.port}/api/inbox/control/tailscale`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${entry.token}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (response.status === 404) {
      process.stderr.write(
        "The running Inbox is an older version without --tailscale; quit it and run plannotator inbox --tailscale again.\n"
      );
      return;
    }
    if (!response.ok) {
      process.stderr.write(
        `The running Inbox did not publish over your tailnet (HTTP ${response.status}).\n`
      );
      return;
    }
    const body: unknown = await response.json();
    const state = isTailscaleAnswer(body) ? body.tailscale : undefined;
    reportTailnet(state, true);
    if (hasText(state?.url) && state.source === "flag") {
      reportFlagScope();
    }
  } catch (error) {
    process.stderr.write(
      `Could not reach the running Inbox: ${messageOf(error)}\n`
    );
  }
};

/** What connecting the agents did, on stderr (stdout is unchanged). Nothing when nothing changed. */
const reportConnect = (report: InboxConnectReport | undefined): void => {
  if (!report) {
    return;
  }
  for (const line of formatConnectReport(report)) {
    process.stderr.write(`${line}\n`);
  }
};

/**
 * `plannotator inbox` with an Inbox already running (an agent may have
 * started it with --background): ask it to connect the agents on this
 * computer, through its token-guarded connection route. An Inbox that
 * predates the route answers 404, and connects nothing.
 */
const connectRunningInbox = async (
  entry: InboxRegistryEntry
): Promise<void> => {
  try {
    const response = await fetch(
      `http://127.0.0.1:${entry.port}/api/inbox/control/connect`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${entry.token}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(40_000),
      }
    );
    if (!response.ok) {
      return;
    }
    const body: unknown = await response.json();
    reportConnect(isConnectAnswer(body) ? body.connect : undefined);
  } catch {
    // The agents are connected at the next run.
  }
};

/** `plannotator inbox` with an Inbox already running: name it, then do to it what a start would. */
const attendRunningInbox = async (
  entry: InboxRegistryEntry,
  wanted: { tailscale: boolean; open: boolean; connect: boolean }
): Promise<void> => {
  process.stderr.write(`Plannotator Inbox: ${entry.url}\n`);
  if (wanted.tailscale) {
    await publishRunningInbox(entry);
  }
  if (wanted.open) {
    await openBrowser(entry.url);
  }
  if (wanted.connect) {
    await connectRunningInbox(entry);
  }
};

/** The window's Restart: start the binary on disk detached, then end this process. */
const restartDetached = async (
  dataDir: string,
  tailscale: boolean
): Promise<void> => {
  try {
    await ensureInboxRunning(dataDir, { tailscale });
  } catch (error) {
    process.stderr.write(`Restart failed: ${messageOf(error)}\n`);
  } finally {
    process.exit(0);
  }
};

/** Connect the agents on this computer and say what that did; a failure is left to the next run. */
const connectAndReport = async (inbox: InboxServer): Promise<void> => {
  let report: InboxConnectReport;
  try {
    report = await inbox.connectAgents();
  } catch {
    return;
  }
  reportConnect(report);
};

/** Run the Inbox server in this process until a signal or the stop route ends it. */
const serveInbox = async (
  dataDir: string,
  open: boolean,
  htmlContent: string | undefined,
  tailscale: boolean,
  connect: boolean
): Promise<never> => {
  // A detached Inbox runs under its starter's lock; anyone else takes it, so
  // two people (or a person and an agent) never start two writers on one store.
  const lockHeldByStarter = process.env[LOCK_HELD_ENV] === "1";
  Reflect.deleteProperty(process.env, LOCK_HELD_ENV);
  const release = lockHeldByStarter ? null : acquireInboxStartLock(dataDir);
  if (!lockHeldByStarter && !release) {
    const running = await waitUntilRunning(dataDir);
    if (!running) {
      process.stderr.write(
        "Another Plannotator Inbox is starting and did not come up; try again.\n"
      );
      process.exit(1);
    }
    await attendRunningInbox(running, { tailscale, open, connect });
    process.exit(0);
  }
  let inbox: InboxServer;
  try {
    const status = await inboxStatus(dataDir);
    if (status.state === "running" || status.state === "busy") {
      const entry =
        status.state === "running"
          ? status.entry
          : await waitForBusyInbox(dataDir, status.entry.pid);
      await attendRunningInbox(entry, { tailscale, open, connect });
      process.exit(0);
    }
    inbox = await startInboxServer({
      dataDir,
      version: getCliVersion() ?? "dev",
      ...(htmlContent === undefined ? {} : { htmlContent }),
      selfCommand: selfCommand(),
      publishTailnet: tailscale,
      // The stop route (uninstall --purge) ends the process.
      onStopRequested: () => process.exit(0),
      // Its data folder (or inbox.json) is gone or another Inbox's: nothing
      // can reach this one and it has no store, so it ends (the server has
      // stopped and said why on stderr) instead of running on headless.
      onDataGone: () => process.exit(0),
      // The window's Restart: this server has stopped listening, so the
      // registry reads stopped; start the binary on disk detached (its own
      // start lock, the last port first) and end this process. A run
      // published only by --tailscale passes it on.
      onRestartRequested: () => {
        restartDetached(dataDir, inbox.tailscale.runOnly()).catch(ignore);
      },
    });
  } finally {
    release?.();
  }
  const shutdown = (code: number) => {
    inbox.stop();
    process.exit(code);
  };
  process.once("SIGINT", () => shutdown(130));
  process.once("SIGTERM", () => shutdown(143));
  await handleInboxServerReady(inbox, { open });
  // Off the request path: the window is already open, and its note dialog shows
  // what this did once it is done (GET /api/inbox/agents).
  if (connect) {
    connectAndReport(inbox).catch(ignore);
  }
  const tailnet = inbox.tailscale.state();
  if (tailnet.on || tailscale) {
    // This process's stderr already carries the server's own exposure warning.
    reportTailnet({ ...tailnet, exposed: [] }, tailscale);
    if (hasText(tailnet.url) && tailnet.source === "flag") {
      reportFlagScope();
    }
  }
  return await Promise.withResolvers<never>().promise;
};

const isNoteAgentId = (id: string): id is InboxNoteAgentId =>
  INBOX_NOTE_AGENT_IDS.some((known) => known === id);

/**
 * `plannotator inbox --notes codex,gemini`: add the Inbox note to these
 * agents' instructions files (inbox-agent-notes.ts), for the install prompt
 * once the person agreed in chat, and mark the window's one-time question as
 * answered. Starts nothing. Exit 0 when every note is there, 1 otherwise.
 */
const writeNotes = async (dataDir: string, list: string): Promise<number> => {
  const ids = [
    ...new Set(
      list
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ];
  const agents = ids.filter(isNoteAgentId);
  const unknown = ids.filter((id) => !isNoteAgentId(id));
  if (ids.length === 0 || unknown.length > 0) {
    process.stderr.write(
      `Unknown agent${unknown.length === 1 ? "" : "s"} for --notes: ${unknown.join(", ") || "(none)"}. Use any of: ${INBOX_NOTE_AGENT_IDS.join(", ")}.\n`
    );
    return 1;
  }
  const environment = createAgentEnvironment();
  if (inboxNotesDisabled(environment.env)) {
    process.stderr.write(
      "PLANNOTATOR_INBOX_NOTES=0 is set: notes are off, nothing was written.\n"
    );
    return 1;
  }
  let ok = true;
  const added: InboxNoteAgentId[] = [];
  for (const id of agents) {
    const label = INBOX_AGENT_LABELS[id];
    // Never a file for an agent that is not on this computer.
    if (!agentSpec(id).detect(environment)) {
      ok = false;
      process.stderr.write(
        `${label}: not added (${label} was not found on this computer).\n`
      );
      continue;
    }
    const change = addInboxNote(id, dataDir, environment);
    if (!change.ok) {
      ok = false;
      process.stderr.write(`${label}: not added (${change.reason}).\n`);
      continue;
    }
    added.push(id);
    const said = {
      added: `Added a marked section to ${change.path}`,
      created: `Created ${change.path}`,
      updated: `Updated the note in ${change.path}`,
      unchanged: `${change.path} already has the note`,
      "kept-edited": `${change.path} has the note as you edited it; left as it is`,
      shared: `${change.path} already has the note (a file another agent reads too)`,
      "kept-shared": "",
      removed: "",
      deleted: "",
    }[change.action];
    process.stderr.write(`${label}: ${said}.\n`);
  }
  // The window never asks about an agent whose note is there now; the others are still asked, once each.
  await markNotesAsked(added, {
    dataDir,
    selfCommand: selfCommand(),
    environment,
  });
  if (ok) {
    process.stderr.write(
      "Each agent reads it from its next session. Remove it in the Inbox's Settings or with plannotator uninstall.\n"
    );
  }
  return ok ? 0 : 1;
};

const usageError: (message: string) => never = (message) => {
  process.stderr.write(
    `${message}\nRun 'plannotator inbox --help' for usage.\n`
  );
  process.exit(1);
};

interface InboxRunOptions {
  background: boolean;
  noOpen: boolean;
  tailscale: boolean;
}

const parseRunOptions = (args: readonly string[]): InboxRunOptions => {
  const options: InboxRunOptions = {
    background: false,
    noOpen: false,
    tailscale: false,
  };
  for (const arg of args) {
    if (arg === "--background") {
      options.background = true;
    } else if (arg === "--no-open") {
      options.noOpen = true;
    } else if (arg === "--tailscale") {
      options.tailscale = true;
    } else if (arg === "--notes") {
      usageError(
        "--notes goes first and alone: plannotator inbox --notes codex,gemini"
      );
    } else {
      usageError(`Unknown inbox option: ${arg}`);
    }
  }
  return options;
};

/** `--background`: the Inbox started (or found) detached, its URL alone on stdout, no browser. */
const runInBackground = async (
  dataDir: string,
  tailscale: boolean
): Promise<never> => {
  try {
    const before = await inboxStatus(dataDir);
    const entry = await ensureInboxRunning(dataDir, { tailscale });
    // Stdout stays the local URL alone (agents read it); the tailnet goes to stderr.
    if (tailscale && (before.state === "running" || before.state === "busy")) {
      await publishRunningInbox(entry);
    } else {
      reportTailnet(
        readInboxRegistry(dataDir)?.tailscale ?? entry.tailscale,
        tailscale
      );
    }
    process.stdout.write(`${entry.url}\n`);
    process.exit(0);
  } catch (error) {
    process.stderr.write(`${messageOf(error)}\n`);
    process.exit(1);
  }
};

export interface InboxCommandAssets {
  /** The built window (`apps/hook/dist/inbox.html`), embedded by the binary. */
  htmlContent?: string;
}

export const runInboxCommand = async (
  args: readonly string[],
  assets: InboxCommandAssets = {}
): Promise<never> => {
  const dataDir = getPlannotatorDataDir();
  // Only a person's `plannotator inbox` connects agents, never a detached start.
  // An Inbox older than DETACHED_ENV (0.28.17 and before) spawns its detached
  // starts (its Restart into an updated binary, --background, a connection)
  // with only LOCK_HELD_ENV, which every detached start has carried since the
  // first Inbox and a person's run never does; so it counts as detached too.
  const detached =
    process.env[DETACHED_ENV] === "1" || process.env[LOCK_HELD_ENV] === "1";
  Reflect.deleteProperty(process.env, DETACHED_ENV);
  // PLANNOTATOR_INBOX_CONNECT=0 in this shell skips it, also on an Inbox an agent started.
  const connect = !detached && !inboxConnectDisabled(process.env);

  if (args[0] === "mcp") {
    if (args.length > 1) {
      usageError(`Unknown inbox mcp option: ${args[1]}`);
    }
    await runInboxMcpShim({
      dataDir,
      cwd: hasText(process.env.PLANNOTATOR_CWD)
        ? process.env.PLANNOTATOR_CWD
        : process.cwd(),
      ensureRunning: async () => await ensureInboxRunning(dataDir),
      hostSession: inboxHostSessionFromEnv(process.env),
    });
    process.exit(0);
  }

  if (args[0] === "--notes") {
    const [, agentsArg] = args;
    if (args.length !== 2 || agentsArg === undefined) {
      usageError(
        "--notes takes one list of agents, e.g. --notes codex,gemini, and no other option."
      );
    }
    process.exit(await writeNotes(dataDir, agentsArg));
  }

  const { background, noOpen, tailscale } = parseRunOptions(args);

  if (background) {
    return await runInBackground(dataDir, tailscale);
  }

  const status = await inboxStatus(dataDir);
  if (status.state === "running" || status.state === "busy") {
    let entry: InboxRegistryEntry;
    try {
      entry =
        status.state === "running"
          ? status.entry
          : await waitForBusyInbox(dataDir, status.entry.pid);
    } catch (error) {
      process.stderr.write(`${messageOf(error)}\n`);
      process.exit(1);
    }
    await attendRunningInbox(entry, { tailscale, open: !noOpen, connect });
    process.exit(0);
  }
  return await serveInbox(
    dataDir,
    !noOpen,
    assets.htmlContent,
    tailscale,
    connect
  );
};
