import { spawn as spawnChild } from "node:child_process";
/**
 * Connecting the agents on this computer to the Plannotator Inbox (the
 * approved "inbox-agent-awareness" design, decisions 1, 2, 3, 7).
 *
 * `plannotator inbox` (never `--background`, never the shim or a connection
 * that starts a stopped Inbox) runs `connectInboxAgents` once per run: every
 * terminal agent found (its command on PATH, or its settings folder, the
 * install script's rules) gets a `plannotator-inbox` MCP server running
 * `<this CLI> inbox mcp`:
 *
 *  - through the agent's own `mcp add` command where it has one (Codex,
 *    Gemini CLI, Windsurf/Devin, Amp, Cline, Pi without Plannotator's
 *    extension), so Plannotator never edits TOML or JSONC itself;
 *  - else as one key in a plain-JSON file, after a strict parse (Cursor,
 *    Kiro, the Claude desktop app);
 *  - Pi and OpenCode with Plannotator's extension or plugin: `inboxTool` on in
 *    config.json (the same write as the Settings switch);
 *  - Claude Code: nothing (its plugin's mod has the tool).
 *
 * `inbox/agents.json` records what was found or added. An agent with a record
 * is never added again by itself: an entry the person turned off in Settings,
 * or removed outside Plannotator, stays off. An entry named
 * `plannotator-inbox` that runs something else is never replaced.
 *
 * `plannotator uninstall` (plain and --purge) removes what this added
 * (`removeInboxAgentEntries`): recorded entries that still run Plannotator,
 * then a scan of the known files for one whose record is gone.
 *
 * Every process and file access goes through `AgentEnvironment`, so tests
 * point HOME, PATH and the agents' own variables at temp folders and fake
 * CLIs; the real agent CLIs are never run by a test.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import nodePath from "node:path";

import { fromCallback } from "@plannotator/ai/types";
import { cutText } from "@plannotator/core/inbox-questions";
import {
  INBOX_AGENT_IDS,
  INBOX_AGENT_LABELS,
  inboxAgentList,
} from "@plannotator/core/inbox-types";
import type {
  InboxAgentId,
  InboxConnectReport,
} from "@plannotator/core/inbox-types";
import {
  hasValue,
  requireRecord,
  required,
  isRecord,
} from "@plannotator/core/project";
import {
  configuredInboxTool,
  loadConfig,
  parseInboxToolEnv,
  resolveInboxTool,
  saveConfig,
} from "@plannotator/shared/config";
import type { InboxToolHost } from "@plannotator/shared/config";
import { inboxDir } from "@plannotator/shared/inbox/schema";

import {
  describeFsError,
  readAgentFile,
  stripJsonComments,
  withBom,
  writeAgentFileAtomic,
} from "./agent-files";
import { addJsonMember, removeJsonMember } from "./json-edit";

const { basename, isAbsolute, join, resolve, sep } = nodePath;

/** The server name every connect snippet uses (`packages/inbox/harnesses.ts`). */
export const INBOX_MCP_SERVER_NAME = "plannotator-inbox";
/** One agent's `mcp add` may take this long. */
export const INBOX_CONNECT_AGENT_TIMEOUT_MS = 10_000;
/** The whole step may take this long; agents still going are tried again at the next run. */
export const INBOX_CONNECT_TOTAL_TIMEOUT_MS = 30_000;
export const INBOX_AGENTS_FILE = "agents.json";
/** `PLANNOTATOR_INBOX_CONNECT=0` skips the step (dotfiles, managed setups). */
export const INBOX_CONNECT_ENV = "PLANNOTATOR_INBOX_CONNECT";

export interface AgentRunResult {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

/**
 * The process boundary: home, environment, PATH lookup and running a CLI.
 * Tests give temp folders and fake CLIs; nothing here reads the real home
 * except `createAgentEnvironment()`.
 */
export interface AgentEnvironment {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The absolute path of `command` on the environment's PATH, or null. */
  which: (command: string) => string | null;
  /**
   * Run argv with no stdin, the environment's env, killed (with its process
   * group) after `timeoutMs`, when `signal` aborts, or when this process exits.
   */
  run: (
    argv: readonly string[],
    options: { timeoutMs: number; signal?: AbortSignal }
  ) => Promise<AgentRunResult>;
}

/** The real boundary: this process's home, environment and PATH. */
export const createAgentEnvironment = (): AgentEnvironment =>
  createAgentEnvironmentFor({
    platform: process.platform,
    homeDir: homedir(),
    env: process.env,
  });

/** A boundary over a given home and environment: PATH lookups and runs use `env` (tests: fakes first on PATH). */
export const createAgentEnvironmentFor = (input: {
  platform: NodeJS.Platform;
  homeDir: string;
  env: Readonly<Record<string, string | undefined>>;
}): AgentEnvironment => {
  const { env } = input;
  return {
    platform: input.platform,
    homeDir: input.homeDir,
    env,
    which: (command) => Bun.which(command, { PATH: env.PATH ?? "" }),
    run: async (argv, options) =>
      await runWithTimeout(argv, env, options.timeoutMs, options.signal),
  };
};

/**
 * The agent CLIs running now, each as the function that kills its process
 * group. A run is in its own group (detached), so nothing else ends it: when
 * this process exits (a quit, a restart, the end of a test run) before a
 * run's own time limit, the exit handler kills what is left, or a hung CLI
 * would run on with no parent, forever.
 */
const liveRuns = new Set<() => void>();
let exitHandlerInstalled = false;
const killLiveRuns = (): void => {
  for (const kill of liveRuns) {
    kill();
  }
};

/** How many agent CLIs this process is running now (tests). */
export const liveAgentRunCount = (): number => liveRuns.size;

const cap = (text: string) =>
  text.length > 64 * 1024 ? text.slice(0, 64 * 1024) : text;

/**
 * Run argv in its own process group (POSIX), no stdin. The answer comes when
 * the process exits, never when its output closes, so a grandchild that keeps
 * stdout open cannot hold it. On the time limit, when `signal` aborts, or when
 * this process exits first, the whole group is killed (SIGKILL), so a CLI that
 * hangs never outlives its run. A CLI that exited by itself is left alone (its
 * group may hold a daemon it started on purpose).
 */
const runWithTimeout = async (
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<AgentRunResult> =>
  await fromCallback((done) => {
    if (signal?.aborted === true) {
      done({ exitCode: 124, timedOut: true, stdout: "", stderr: "" });
      return;
    }
    let child: ReturnType<typeof spawnChild>;
    const [cmd, ...cmdArgs] = argv;
    if (cmd === undefined) {
      done({
        exitCode: 127,
        timedOut: false,
        stdout: "",
        stderr: "empty command",
      });
      return;
    }
    try {
      child = spawnChild(cmd, cmdArgs, {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...env },
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch (error) {
      done({
        exitCode: 127,
        timedOut: false,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let exited = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = cap(stdout + chunk.toString("utf-8"));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = cap(stderr + chunk.toString("utf-8"));
    });
    const kill = () => {
      liveRuns.delete(kill);
      // Once it exited, its pid (and group id) may name another process.
      if (exited) {
        return;
      }
      try {
        if (process.platform !== "win32" && hasValue(child.pid)) {
          process.kill(-child.pid, "SIGKILL");
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }
    };
    const stopRun = () => {
      kill();
      finish({ exitCode: 124, timedOut: true, stdout: "", stderr: "" });
    };
    const finish = (result: AgentRunResult) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stopRun);
      liveRuns.delete(kill);
      child.stdout?.destroy();
      child.stderr?.destroy();
      done(result);
    };
    const timer = setTimeout(stopRun, timeoutMs);
    liveRuns.add(kill);
    if (!exitHandlerInstalled) {
      exitHandlerInstalled = true;
      process.on("exit", killLiveRuns);
    }
    signal?.addEventListener("abort", stopRun, { once: true });
    child.on("error", (error) => {
      exited = true;
      finish({ exitCode: 127, timedOut: false, stdout, stderr: error.message });
    });
    // A short grace after exit for the last of its own output, then answer whatever a grandchild holds.
    child.on("exit", (code, exitSignal) => {
      exited = true;
      liveRuns.delete(kill);
      setTimeout(() => {
        finish({
          exitCode: code ?? (exitSignal ? 128 : 1),
          timedOut: false,
          stdout,
          stderr,
        });
      }, 50);
    });
  });

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * A test run (the preload marks it with PLANNOTATOR_TEST_SANDBOX) may touch
 * agents only in a scratch home: a test that forgot to point HOME at a temp
 * folder must never reach the person's real ~/.codex or ~/.cursor.
 */
export const agentHomeAllowed = (
  e: Pick<AgentEnvironment, "homeDir" | "env">
): boolean => {
  if (
    !hasValue(e.env.PLANNOTATOR_TEST_SANDBOX) &&
    !hasValue(process.env.PLANNOTATOR_TEST_SANDBOX)
  ) {
    return true;
  }
  const home = real(e.homeDir);
  return [tmpdir(), "/tmp", "/private/tmp"].some((root) => {
    const base = real(root).replace(/[\\/]+$/u, "");
    return home.startsWith(`${base}${sep}`) || home.startsWith(`${base}/`);
  });
};

/** `PLANNOTATOR_INBOX_CONNECT`: `0`/`false`/`off`/`disabled` skip the step. */
export const inboxConnectDisabled = (
  env: Readonly<Record<string, string | undefined>>
): boolean => {
  const value = env[INBOX_CONNECT_ENV]?.trim().toLowerCase();
  return (
    value === "0" ||
    value === "false" ||
    value === "off" ||
    value === "disabled"
  );
};

// ---------------------------------------------------------------------------
// Paths

const expandHome = (path: string, home: string): string => {
  if (path === "~") {
    return home;
  }
  if (path.startsWith("~/")) {
    return join(home, path.slice(2));
  }
  return path;
};

const envDir = (e: AgentEnvironment, name: string): string | null => {
  const value = e.env[name]?.trim();
  if (!hasValue(value)) {
    return null;
  }
  const path = expandHome(value, e.homeDir);
  return isAbsolute(path) ? path : null;
};

/** `$CODEX_HOME` (a relative one resolved against the working folder, as Codex does), else `~/.codex`. */
export const codexHome = (e: AgentEnvironment): string => {
  const value = e.env.CODEX_HOME?.trim();
  if (hasValue(value)) {
    return resolve(expandHome(value, e.homeDir));
  }
  return join(e.homeDir, ".codex");
};
export const claudeConfigDir = (e: AgentEnvironment): string =>
  envDir(e, "CLAUDE_CONFIG_DIR") ?? join(e.homeDir, ".claude");
export const piAgentDir = (e: AgentEnvironment): string =>
  envDir(e, "PI_CODING_AGENT_DIR") ?? join(e.homeDir, ".pi", "agent");
export const xdgConfigHome = (e: AgentEnvironment): string =>
  envDir(e, "XDG_CONFIG_HOME") ?? join(e.homeDir, ".config");
export const openCodeConfigDir = (e: AgentEnvironment): string =>
  envDir(e, "OPENCODE_CONFIG_DIR") ?? join(xdgConfigHome(e), "opencode");
/** Gemini CLI's folder: `.gemini` under `$GEMINI_CLI_HOME` when set, else under the home folder. */
export const geminiDir = (e: AgentEnvironment): string =>
  join(envDir(e, "GEMINI_CLI_HOME") ?? e.homeDir, ".gemini");
/** The Claude desktop app's settings folder on this platform. */
export const claudeAppDir = (e: AgentEnvironment): string => {
  if (e.platform === "darwin") {
    return join(e.homeDir, "Library", "Application Support", "Claude");
  }
  if (e.platform === "win32") {
    return join(
      envDir(e, "APPDATA") ?? join(e.homeDir, "AppData", "Roaming"),
      "Claude"
    );
  }
  return join(xdgConfigHome(e), "Claude");
};

/** `~/.codex/config.toml` for display: the home folder as `~`. */
export const displayPath = (
  path: string | null,
  e: Pick<AgentEnvironment, "homeDir">
): string | null => {
  if (!hasValue(path)) {
    return null;
  }
  const home = e.homeDir.replace(/[\\/]+$/u, "");
  if (path === home) {
    return "~";
  }
  if (path.startsWith(`${home}/`) || path.startsWith(`${home}\\`)) {
    return `~${path.slice(home.length)}`;
  }
  return path;
};

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The install script's Codex rule: `$CODEX_HOME` holds something besides skills/. */
const codexHomeHasUserConfig = (e: AgentEnvironment): boolean => {
  const dir = codexHome(e);
  if (!isDir(dir)) {
    return false;
  }
  try {
    return readdirSync(dir).some(
      (name) => name !== "skills" && name !== ".DS_Store"
    );
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Reading an entry

/** What a config holds under `plannotator-inbox`. */
export type InboxEntryRead =
  | { kind: "absent" }
  /** It runs this Inbox's stdio entry (or a recorded / Plannotator one; see `ownsEntry`). */
  | { kind: "ours"; argv: string[] }
  | { kind: "other"; argv: string[] | null }
  /** The file could not be read or parsed; nothing is written to it. */
  | { kind: "unreadable"; reason: string };

/**
 * Whether argv runs a Plannotator Inbox stdio entry, for uninstall's scan of
 * files whose record is gone and for "already connected": ends in `inbox
 * mcp`, and the program is a binary named exactly `plannotator` (any
 * folder), or a source checkout's entry script (`…/apps/hook/server/index.ts`
 * run by bun or node). `my-plannotator-proxy` is not.
 */
export const isPlannotatorInboxCommand = (argv: readonly string[]): boolean => {
  if (argv.length < 3) {
    return false;
  }
  if (argv.at(-2) !== "inbox" || argv.at(-1) !== "mcp") {
    return false;
  }
  const program = argv.slice(0, -2);
  const [firstProgram] = program;
  if (program.length === 1 && firstProgram !== undefined) {
    return /^plannotator(?:\.exe)?$/iu.test(
      basename(firstProgram.replaceAll("\\", "/"))
    );
  }
  const [, secondProgram] = program;
  if (
    program.length === 2 &&
    firstProgram !== undefined &&
    secondProgram !== undefined
  ) {
    return (
      /^(?:bun|node)(?:\.exe)?$/iu.test(
        basename(firstProgram.replaceAll("\\", "/"))
      ) && /[\\/]apps[\\/]hook[\\/]server[\\/]index\.ts$/u.test(secondProgram)
    );
  }
  return false;
};

/** A server entry's argv: `{ command, args }`, OpenCode's `command: [...]`, or an HTTP entry. */
export const entryArgv = (value: unknown): string[] | null => {
  if (!hasValue(value) || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = requireRecord(value);
  if (
    Array.isArray(record.command) &&
    record.command.every((w) => typeof w === "string")
  ) {
    return record.command;
  }
  if (typeof record.command === "string") {
    const args = Array.isArray(record.args)
      ? record.args.filter((w): w is string => typeof w === "string")
      : [];
    return [record.command, ...args];
  }
  return null;
};

const sameArgv = (a: readonly string[] | null, b: readonly string[] | null) =>
  !!a && !!b && a.length === b.length && a.every((w, i) => w === b[i]);

/**
 * Whether an entry is ours: exactly the command this CLI writes (or the one a
 * record says it wrote), else, with `heuristic`, any Plannotator Inbox entry
 * (`isPlannotatorInboxCommand`).
 */
export const ownsEntry = (
  argv: readonly string[] | null,
  ours: readonly (readonly string[])[],
  heuristic: boolean
): boolean => {
  if (!argv) {
    return false;
  }
  if (ours.some((command) => sameArgv(argv, command))) {
    return true;
  }
  return heuristic && isPlannotatorInboxCommand(argv);
};

/** The value at a key path (a key may hold dots, as Amp's `amp.mcpServers`). */
const at = (root: unknown, keys: readonly string[]): unknown => {
  let value = root;
  for (const key of keys) {
    if (!hasValue(value) || typeof value !== "object" || Array.isArray(value)) {
      return undefined;
    }
    value = requireRecord(value)[key];
  }
  return value;
};

/** The raw `plannotator-inbox` value in a file: absent, a value, or why it cannot be read. */
type RawEntry =
  | { kind: "absent" }
  | { kind: "value"; value: unknown }
  | { kind: "unreadable"; reason: string };

const rawJsonEntry = (
  path: string,
  keys: readonly string[],
  jsonc: boolean
): RawEntry => {
  const read = readAgentFile(path);
  if (read.kind === "missing") {
    return { kind: "absent" };
  }
  if (read.kind === "refused") {
    return { kind: "unreadable", reason: read.reason };
  }
  if (!read.text.trim()) {
    return { kind: "absent" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonc ? stripJsonComments(read.text) : read.text);
  } catch {
    return { kind: "unreadable", reason: "it is not plain JSON" };
  }
  const value = at(parsed, [...keys, INBOX_MCP_SERVER_NAME]);
  return value === undefined ? { kind: "absent" } : { kind: "value", value };
};

/** Codex's config.toml, parsed as TOML (every form: tables, inline tables, dotted keys, quoted parts). */
const rawCodexEntry = (path: string): RawEntry => {
  const read = readAgentFile(path);
  if (read.kind === "missing") {
    return { kind: "absent" };
  }
  if (read.kind === "refused") {
    return { kind: "unreadable", reason: read.reason };
  }
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(read.text);
  } catch {
    return { kind: "unreadable", reason: "it is not valid TOML" };
  }
  const value = at(parsed, ["mcp_servers", INBOX_MCP_SERVER_NAME]);
  return value === undefined ? { kind: "absent" } : { kind: "value", value };
};

const classify = (
  raw: RawEntry,
  ours: readonly (readonly string[])[],
  heuristic: boolean
): InboxEntryRead => {
  if (raw.kind !== "value") {
    return raw;
  }
  const argv = entryArgv(raw.value);
  return ownsEntry(argv, ours, heuristic)
    ? { kind: "ours", argv: required(argv) }
    : { kind: "other", argv };
};

/** Codex's `plannotator-inbox` in config.toml (read only; `codex mcp` writes it). `ours`: the commands that count as ours. */
export const readCodexEntry = (
  path: string,
  ours: readonly (readonly string[])[] = [],
  heuristic = true
): InboxEntryRead => classify(rawCodexEntry(path), ours, heuristic);

// ---------------------------------------------------------------------------
// The agents

/** How a found agent is connected. */
type ConnectWay =
  /** Run the agent's own `mcp add`; remove with its `mcp remove`. */
  | {
      kind: "cli";
      bin: string;
      add: (command: readonly string[]) => string[];
      remove: string[];
    }
  /** One key in a plain-JSON file. */
  | { kind: "json"; keys: readonly string[] }
  /** `inboxTool` on for Plannotator's own extension/plugin. */
  | { kind: "tool"; host: InboxToolHost }
  /** Only a person can connect it; `why` says how. */
  | { kind: "manual"; why: string }
  /** Nothing to do (Claude Code). */
  | { kind: "none" };

interface AgentSpec {
  id: InboxAgentId;
  /** Found on this computer. */
  detect: (e: AgentEnvironment) => boolean;
  /**
   * How it is connected, once found. `probe`: ask the CLI its `--version`
   * first (before writing anything); without it (the Settings model, a read)
   * nothing is run.
   */
  way: (e: AgentEnvironment, probe?: boolean) => Promise<ConnectWay>;
  /** Where its `plannotator-inbox` entry lives (null: unknown, or not a file). */
  file: (e: AgentEnvironment) => string | null;
  /** The raw entry, read only. Null: the agent's file is not known; the record decides. */
  raw: (e: AgentEnvironment) => RawEntry | null;
  /** How uninstall removes it, when not a JSON key. */
  remove?: { bin: string; args: string[] };
}

const NAME = INBOX_MCP_SERVER_NAME;

/** Whether Plannotator's Pi extension is installed (Pi's settings.json `packages`). */
export const piExtensionInstalled = (e: AgentEnvironment): boolean => {
  const read = readAgentFile(join(piAgentDir(e), "settings.json"));
  if (read.kind !== "file") {
    return false;
  }
  try {
    const { packages } = requireRecord(
      JSON.parse(stripJsonComments(read.text))
    );
    if (!Array.isArray(packages)) {
      return false;
    }
    return packages.some((entry) => {
      const source = (() => {
        if (typeof entry === "string") {
          return entry;
        }
        if (hasValue(entry) && typeof entry === "object") {
          return requireRecord(entry).source;
        }
        return null;
      })();
      return (
        typeof source === "string" &&
        /@plannotator\/pi-extension|plannotator[\\/]+apps[\\/]+pi-extension/u.test(
          source
        )
      );
    });
  } catch {
    return false;
  }
};

const isOurs = (item: unknown) => {
  const spec = (() => {
    if (typeof item === "string") {
      return item;
    }
    if (Array.isArray(item) && typeof item[0] === "string") {
      return item[0];
    }
    if (
      hasValue(item) &&
      typeof item === "object" &&
      "package" in item &&
      typeof item.package === "string"
    ) {
      return item.package;
    }
    return null;
  })();
  return spec !== null && /^@plannotator\/opencode(?:@|$)/u.test(spec);
};

/** Whether Plannotator's OpenCode plugin is listed in the global opencode config: `plugin` (OpenCode 1) or `plugins` (OpenCode 2, strings or `{ package }`). */
export const openCodePluginInstalled = (e: AgentEnvironment): boolean => {
  const dir = openCodeConfigDir(e);
  for (const name of ["opencode.json", "opencode.jsonc", "config.json"]) {
    const read = readAgentFile(join(dir, name));
    if (read.kind !== "file") {
      continue;
    }
    try {
      const parsed = requireRecord(JSON.parse(stripJsonComments(read.text)));
      const lists = [parsed.plugin, parsed.plugins].filter(
        (list): list is unknown[] => Array.isArray(list)
      );
      if (lists.some((list) => list.some(isOurs))) {
        return true;
      }
    } catch {
      // Unreadable: not found here.
    }
  }
  return false;
};

/** Whether Plannotator's Claude Code plugin is enabled (`enabledPlugins` in Claude Code's settings). */
export const claudeCodePluginEnabled = (e: AgentEnvironment): boolean => {
  const read = readAgentFile(join(claudeConfigDir(e), "settings.json"));
  if (read.kind !== "file") {
    return false;
  }
  try {
    const enabled = requireRecord(JSON.parse(read.text)).enabledPlugins;
    return (
      isRecord(enabled) &&
      Object.entries(enabled).some(
        ([id, on]) => on === true && id.startsWith("plannotator@")
      )
    );
  } catch {
    return false;
  }
};

/**
 * Each CLI's own `--version` line, so a program that only shares the name
 * (cln's `pi` printing digits, amp.rs) is never handed an `mcp add`, and a
 * build older than its `mcp add` is left to the person: Pi before 0.99 (no
 * `pi mcp`: it would read the words as a chat prompt and run a model turn),
 * Codex CLI before 0.35.0 (`codex mcp add` landed in rust-v0.35.0, Sep 2025)
 * and Gemini CLI before 0.1.19 (`gemini mcp add`, Aug 2025). Read with no
 * stdin, under the limit.
 */
const VERSION_SHAPES: Record<
  string,
  {
    line: RegExp;
    min?: [number, number, number];
    older?: string;
    manual: string;
  }
> = {
  codex: {
    line: /^codex-cli (?<capture1>\d+)\.(?<capture2>\d+)\.(?<capture3>\d+)\b/u,
    min: [0, 35, 0],
    older:
      "Codex CLI before 0.35 has no `codex mcp add`; update Codex, or add plannotator-inbox to its config.toml by hand",
    manual: "this codex did not answer like Codex CLI",
  },
  gemini: {
    line: /^(?<capture1>\d+)\.(?<capture2>\d+)\.(?<capture3>\d+)(?:-[\w.]+)?$/u,
    min: [0, 1, 19],
    older:
      "Gemini CLI before 0.1.19 has no `gemini mcp add`; update Gemini CLI, or add plannotator-inbox to its settings.json by hand",
    manual: "this gemini did not answer like Gemini CLI",
  },
  devin: {
    line: /^devin (?<capture1>\d+)\.(?<capture2>\d+)\.(?<capture3>\d+)\b/u,
    manual: "this devin did not answer like Devin",
  },
  amp: {
    line: /^(?<capture1>\d+)\.(?<capture2>\d+)\.(?<capture3>\d+)-g[0-9a-f]+\b/u,
    manual: "this amp did not answer like Sourcegraph Amp",
  },
  pi: {
    line: /^(?<capture1>\d+)\.(?<capture2>\d+)\.(?<capture3>\d+)(?:-[\w.]+)?$/u,
    min: [0, 99, 0],
    manual:
      "Pi before 0.99 has no `pi mcp`; update Pi, or add plannotator-inbox to ~/.pi/agent/mcp.json by hand",
  },
};

const cliWay = async (
  e: AgentEnvironment,
  bin: string,
  add: (command: readonly string[]) => string[],
  remove: string[],
  timeoutMs: number,
  probe: boolean
): Promise<ConnectWay> => {
  const path = e.which(bin);
  if (!hasValue(path)) {
    return { kind: "manual", why: `${bin} is not on PATH` };
  }
  const shape = VERSION_SHAPES[bin];
  if (shape && probe) {
    const ran = await e.run([path, "--version"], {
      timeoutMs: Math.min(timeoutMs, 5000),
    });
    const line =
      ran.stdout
        .split(/\r?\n/u)
        .map((l) => l.trim())
        .find(Boolean) ?? "";
    const match =
      ran.exitCode === 0 && !ran.timedOut ? shape.line.exec(line) : null;
    if (!match) {
      return { kind: "manual", why: shape.manual };
    }
    if (shape.min) {
      const v0 = Number(match[1]);
      const v1 = Number(match[2]);
      const v2 = Number(match[3]);
      const [a, b, c] = shape.min;
      const older = v0 < a || (v0 === a && (v1 < b || (v1 === b && v2 < c)));
      if (older) {
        return { kind: "manual", why: shape.older ?? shape.manual };
      }
    }
  }
  return { kind: "cli", bin, add, remove };
};

export const AGENT_SPECS: readonly AgentSpec[] = [
  {
    id: "claude-code",
    detect: (e) => claudeCodePluginEnabled(e),
    way: async () => await Promise.resolve({ kind: "none" }),
    file: () => null,
    raw: () => null,
  },
  {
    id: "codex",
    detect: (e) => hasValue(e.which("codex")) || codexHomeHasUserConfig(e),
    way: async (e, probe) =>
      await cliWay(
        e,
        "codex",
        (cmd) => ["mcp", "add", NAME, "--", ...cmd],
        ["mcp", "remove", NAME],
        INBOX_CONNECT_AGENT_TIMEOUT_MS,
        probe === true
      ),
    file: (e) => join(codexHome(e), "config.toml"),
    raw: (e) => rawCodexEntry(join(codexHome(e), "config.toml")),
    remove: { bin: "codex", args: ["mcp", "remove", NAME] },
  },
  {
    id: "gemini",
    detect: (e) => hasValue(e.which("gemini")) || isDir(geminiDir(e)),
    way: async (e, probe) =>
      await cliWay(
        e,
        "gemini",
        (cmd) => ["mcp", "add", "-s", "user", NAME, ...cmd],
        ["mcp", "remove", "-s", "user", NAME],
        INBOX_CONNECT_AGENT_TIMEOUT_MS,
        probe === true
      ),
    file: (e) => join(geminiDir(e), "settings.json"),
    raw: (e) =>
      rawJsonEntry(join(geminiDir(e), "settings.json"), ["mcpServers"], true),
    remove: { bin: "gemini", args: ["mcp", "remove", "-s", "user", NAME] },
  },
  {
    id: "cursor",
    detect: (e) =>
      isDir(join(e.homeDir, ".cursor")) ||
      hasValue(e.which("cursor")) ||
      hasValue(e.which("cursor-agent")),
    way: async () =>
      await Promise.resolve({ kind: "json", keys: ["mcpServers"] }),
    file: (e) => join(e.homeDir, ".cursor", "mcp.json"),
    raw: (e) =>
      rawJsonEntry(
        join(e.homeDir, ".cursor", "mcp.json"),
        ["mcpServers"],
        false
      ),
  },
  {
    id: "windsurf",
    detect: (e) => hasValue(e.which("devin")),
    way: async (e, probe) =>
      await cliWay(
        e,
        "devin",
        (cmd) => ["mcp", "add", "-s", "user", NAME, "--", ...cmd],
        ["mcp", "remove", "-s", "user", NAME],
        INBOX_CONNECT_AGENT_TIMEOUT_MS,
        probe === true
      ),
    file: (e) => join(xdgConfigHome(e), "devin", "config.json"),
    raw: (e) =>
      rawJsonEntry(
        join(xdgConfigHome(e), "devin", "config.json"),
        ["mcpServers"],
        true
      ),
    remove: { bin: "devin", args: ["mcp", "remove", "-s", "user", NAME] },
  },
  {
    id: "amp",
    detect: (e) => hasValue(e.which("amp")),
    way: async (e, probe) =>
      await cliWay(
        e,
        "amp",
        (cmd) => ["mcp", "add", NAME, "--", ...cmd],
        ["mcp", "remove", NAME],
        INBOX_CONNECT_AGENT_TIMEOUT_MS,
        probe === true
      ),
    file: (e) => join(xdgConfigHome(e), "amp", "settings.json"),
    raw: (e) =>
      rawJsonEntry(
        join(xdgConfigHome(e), "amp", "settings.json"),
        ["amp.mcpServers"],
        true
      ),
    remove: { bin: "amp", args: ["mcp", "remove", NAME] },
  },
  {
    id: "cline",
    detect: (e) => hasValue(e.which("cline")),
    // Cline CLI's `mcp add` and its config file are not verified (and a positional word can start a task), so a person adds it.
    way: async () =>
      await Promise.resolve({
        kind: "manual",
        why: "Cline's MCP command is not verified; add it in Cline's MCP settings",
      }),
    file: () => null,
    raw: () => null,
  },
  {
    id: "kiro",
    detect: (e) =>
      hasValue(e.which("kiro-cli")) || isDir(join(e.homeDir, ".kiro")),
    way: async () =>
      await Promise.resolve({ kind: "json", keys: ["mcpServers"] }),
    file: (e) => join(e.homeDir, ".kiro", "settings", "mcp.json"),
    raw: (e) =>
      rawJsonEntry(
        join(e.homeDir, ".kiro", "settings", "mcp.json"),
        ["mcpServers"],
        false
      ),
  },
  {
    id: "pi",
    detect: (e) => piExtensionInstalled(e) || hasValue(e.which("pi")),
    way: async (e, probe) =>
      piExtensionInstalled(e)
        ? await Promise.resolve({
            kind: "tool",
            host: "pi",
          } satisfies ConnectWay)
        : await cliWay(
            e,
            "pi",
            (cmd) => ["mcp", "add", NAME, "--", ...cmd],
            ["mcp", "remove", NAME],
            INBOX_CONNECT_AGENT_TIMEOUT_MS,
            probe === true
          ),
    file: (e) => join(piAgentDir(e), "mcp.json"),
    raw: (e) =>
      rawJsonEntry(join(piAgentDir(e), "mcp.json"), ["mcpServers"], true),
    remove: { bin: "pi", args: ["mcp", "remove", NAME] },
  },
  {
    id: "opencode",
    detect: (e) =>
      openCodePluginInstalled(e) ||
      hasValue(e.which("opencode")) ||
      hasValue(e.which("opencode2")),
    // Without the plugin: opencode.json may be JSONC and per project, so a person adds it.
    way: async (e) =>
      await Promise.resolve(
        openCodePluginInstalled(e)
          ? { kind: "tool", host: "opencode" }
          : {
              kind: "manual",
              why: "add Plannotator's OpenCode plugin, or the server to opencode.json",
            }
      ),
    file: () => null,
    raw: () => null,
  },
  {
    id: "claude-app",
    detect: (e) => isDir(claudeAppDir(e)),
    way: async () =>
      await Promise.resolve({ kind: "json", keys: ["mcpServers"] }),
    file: (e) => join(claudeAppDir(e), "claude_desktop_config.json"),
    raw: (e) =>
      rawJsonEntry(
        join(claudeAppDir(e), "claude_desktop_config.json"),
        ["mcpServers"],
        false
      ),
  },
];

export const agentSpec = (id: InboxAgentId): AgentSpec =>
  required(AGENT_SPECS.find((spec) => spec.id === id));

/** One agent's entry, read only, judged against the commands that count as ours. */
export const readAgentEntry = (
  id: InboxAgentId,
  e: AgentEnvironment,
  ours: readonly (readonly string[])[],
  heuristic = false
): InboxEntryRead | null => {
  const raw = agentSpec(id).raw(e);
  return raw === null ? null : classify(raw, ours, heuristic);
};

// ---------------------------------------------------------------------------
// Writing one JSON key

/**
 * What an add changed, as text: the file was `prefix + before + suffix` and
 * became `prefix + after + suffix`. Kept on the record so removal gives the
 * file back byte for byte (an empty file stays empty, a final newline or its
 * absence stays, a container Plannotator created goes) while `after` is
 * still in the file untouched.
 */
export interface JsonEntryUndo {
  before: string;
  after: string;
}

type WriteOutcome =
  | { ok: true; changed: boolean; undo?: JsonEntryUndo }
  | { ok: false; reason: string };

/** Delete a file Plannotator created once it holds nothing but the empty containers along `keys`. */
const deleteIfOnlyOurs = (path: string, keys: readonly string[]): void => {
  const read = readAgentFile(path);
  if (read.kind !== "file") {
    return;
  }
  let skeleton: unknown = {};
  for (const key of [...keys].toReversed()) {
    skeleton = { [key]: skeleton };
  }
  try {
    if (
      read.text.trim() &&
      JSON.stringify(JSON.parse(read.text)) !== JSON.stringify(skeleton)
    ) {
      return;
    }
    rmSync(read.target, { force: true });
  } catch {
    // Not plain JSON any more, or not removable: left as it is.
  }
};

/** The smallest middle span that differs between two texts. */
const textChange = (original: string, next: string): JsonEntryUndo => {
  let start = 0;
  while (
    start < original.length &&
    start < next.length &&
    original[start] === next[start]
  ) {
    start += 1;
  }
  let end = 0;
  while (
    end < original.length - start &&
    end < next.length - start &&
    original[original.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end += 1;
  }
  return {
    before: original.slice(start, original.length - end),
    after: next.slice(start, next.length - end),
  };
};

/**
 * Undo an add exactly: `after` appears once in `text` (the entry as written,
 * untouched) and putting `before` back leaves a file without the entry. Null
 * when that cannot be done; the caller then cuts the entry alone.
 */
const undoJsonEntry = (
  text: string,
  undo: JsonEntryUndo | undefined,
  keys: readonly string[]
): string | null => {
  if (!undo || !undo.after || !undo.after.includes(JSON.stringify(NAME))) {
    return null;
  }
  const first = text.indexOf(undo.after);
  if (first === -1 || text.includes(undo.after, first + 1)) {
    return null;
  }
  const restored =
    text.slice(0, first) + undo.before + text.slice(first + undo.after.length);
  if (!restored.trim()) {
    return restored;
  }
  try {
    return at(JSON.parse(restored), [...keys, NAME]) === undefined
      ? restored
      : null;
  } catch {
    return null;
  }
};

/**
 * Add (`value`) or remove (`undefined`) `plannotator-inbox` at `keys` in a
 * plain-JSON file, losslessly (json-edit.ts: only that member's text
 * changes; anything else is refused, with the reason), atomically, written at
 * a symlink's target, a no-op when nothing changes. `ours`: the commands a
 * removal may take away; an entry running anything else is never replaced or
 * removed.
 */
export const writeJsonEntry = (
  path: string,
  keys: readonly string[],
  value: { command: string; args: string[] } | undefined,
  ours: readonly (readonly string[])[] = value
    ? [[value.command, ...value.args]]
    : [],
  undo?: JsonEntryUndo
): WriteOutcome => {
  const read = readAgentFile(path);
  if (read.kind === "refused") {
    return { ok: false, reason: `${path} can't be edited (${read.reason})` };
  }
  if (read.kind === "missing" && value === undefined) {
    return { ok: true, changed: false };
  }
  const original = read.kind === "file" ? read.text : "";
  const parseEntry = (): WriteOutcome | null => {
    if (original.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(original);
      } catch {
        return {
          ok: false,
          reason: `${path} is not plain JSON, so Plannotator left it as it was`,
        };
      }
      const current = at(parsed, [...keys, NAME]);
      if (current !== undefined) {
        const owned = ownsEntry(entryArgv(current), ours, false);
        if (value !== undefined) {
          return owned
            ? { ok: true, changed: false }
            : { ok: false, reason: `${path} has its own ${NAME} entry` };
        }
        if (!owned) {
          return {
            ok: false,
            reason: `${path} has a ${NAME} entry Plannotator did not write`,
          };
        }
      } else if (value === undefined) {
        return { ok: true, changed: false };
      }
    }
    return null;
  };
  const refusal2 = parseEntry();
  if (refusal2 !== null) {
    return refusal2;
  }
  const undone =
    value === undefined ? undoJsonEntry(original, undo, keys) : null;
  const edit = (() => {
    if (undone === null) {
      if (value === undefined) {
        return removeJsonMember(original, keys, NAME);
      }
      return addJsonMember(original, keys, NAME, value);
    }
    return { ok: true as const, changed: true, text: undone };
  })();
  if (!edit.ok) {
    return {
      ok: false,
      reason: `${path} can't be edited without reshaping it (${edit.reason}), so Plannotator left it as it was`,
    };
  }
  if (!edit.changed) {
    return { ok: true, changed: false };
  }
  try {
    writeAgentFileAtomic(
      read.target,
      withBom(edit.text, read.kind === "file" && read.bom),
      read.kind === "file" ? read.mode : 0o600
    );
  } catch (error) {
    return {
      ok: false,
      reason: `${path} can't be written (${describeFsError(error)})`,
    };
  }
  // A file Plannotator created holds nothing else once the entry goes: its undo is "no file".
  return value === undefined || read.kind !== "file"
    ? { ok: true, changed: true }
    : { ok: true, changed: true, undo: textChange(original, edit.text) };
};

// ---------------------------------------------------------------------------
// Records: inbox/agents.json

export interface InboxAgentRecord {
  /**
   * added: Plannotator connected it. found: it already reached the Inbox.
   * foreign: its `plannotator-inbox` runs something else. off: the person
   * turned it off (Settings, or `inboxTool` false).
   */
  state: "added" | "found" | "foreign" | "off";
  reach: "mcp" | "tool";
  /** The file the entry is in (null: the tool switch, or a file Plannotator does not know). */
  path: string | null;
  /** The argv written, for an entry Plannotator added. */
  command?: string[];
  /** A JSON add's exact change, so removal gives the file back byte for byte (writeJsonEntry). */
  undo?: JsonEntryUndo;
  /** Plannotator created the JSON file: removal deletes it when nothing but the empty containers is left. */
  created?: boolean;
  at: string;
  /** An `added`/`found` entry that is no longer there: never added back by itself. */
  removed_outside_at?: string;
}

export interface InboxAgentsFile {
  v: 1;
  /** When the first run connected something. */
  first_connected_at?: string;
  agents: Partial<Record<InboxAgentId, InboxAgentRecord>>;
  /** The last run's report, for the window's one-line card. `seen` once the person closed it. */
  last_report?: InboxConnectReport & { seen?: boolean };
  /** Each agent's last failure reason, so a lasting one is said once (the run still tries again). */
  failures?: Partial<Record<InboxAgentId, string>>;
  /** Each agent's last "connect it by hand" reason, so it is said once (said again when it changes). */
  manual_said?: Partial<Record<InboxAgentId, string>>;
}

export const inboxAgentsPath = (dataDir: string): string =>
  join(inboxDir(dataDir), INBOX_AGENTS_FILE);

export const readInboxAgents = (dataDir: string): InboxAgentsFile => {
  try {
    const parsed = requireRecord(
      JSON.parse(readFileSync(inboxAgentsPath(dataDir), "utf-8"))
    );
    if (parsed.v === 1 && isRecord(parsed.agents)) {
      const agents: InboxAgentsFile["agents"] = {};
      for (const id of INBOX_AGENT_IDS) {
        const record = parsed.agents[id];
        if (isAgentRecord(record)) {
          agents[id] = record;
        }
      }
      return { ...parsed, v: 1, agents };
    }
  } catch {
    // Missing or damaged: start over (nothing in it is the only copy of anything).
  }
  return { v: 1, agents: {} };
};

export const writeInboxAgents = (
  dataDir: string,
  file: InboxAgentsFile
): void => {
  const dir = inboxDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeAgentFileAtomic(
    inboxAgentsPath(dataDir),
    `${JSON.stringify(file, null, 2)}\n`,
    0o600
  );
};

// ---------------------------------------------------------------------------
// The connect step

export interface ConnectOptions {
  dataDir: string;
  /** The stdio entry's argv without `inbox mcp`: `selfCommand()`. */
  selfCommand: readonly string[];
  environment: AgentEnvironment;
  now?: () => Date;
  agentTimeoutMs?: number;
  totalTimeoutMs?: number;
  /**
   * The caller is going away (the Inbox stops): agent CLIs still running are
   * killed and left for the next run, as at the step's time limit, and
   * nothing is written.
   */
  signal?: AbortSignal;
}

const firstLine = (text: string): string => {
  const line =
    text
      .split(/\r?\n/u)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  return cutText(line, 200);
};

/** A time limit as people read it: "10 s", "1.5 s" (never rounded up to a limit it was not). */
export const formatSeconds = (ms: number): string => {
  const seconds = Math.floor(ms / 100) / 10;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
};

type AgentOutcome =
  | { kind: "added"; record: InboxAgentRecord }
  | { kind: "already"; record: InboxAgentRecord | null }
  | { kind: "foreign"; record: InboxAgentRecord; path: string | null }
  | { kind: "failed"; reason: string; path: string | null }
  | { kind: "manual"; why: string }
  | { kind: "off"; record: InboxAgentRecord }
  | { kind: "none" };

/** The commands that count as this CLI's entry: what it writes now, and what a record says it wrote. */
const ourCommands = (
  options: ConnectOptions,
  record?: InboxAgentRecord
): string[][] => {
  const commands = [[...options.selfCommand, "inbox", "mcp"]];
  if (record?.command) {
    commands.push(record.command);
  }
  return commands;
};

/**
 * Connect one agent. `force`: the person's own switch (Settings), which adds
 * the entry whatever the record says; the run itself only reaches agents with
 * no record. Never replaces an entry it did not write.
 */
const connectOne = async (
  spec: AgentSpec,
  options: ConnectOptions,
  location: string
): Promise<AgentOutcome> => {
  const e = options.environment;
  const timeoutMs = options.agentTimeoutMs ?? INBOX_CONNECT_AGENT_TIMEOUT_MS;
  const way = await spec.way(e, true);
  const file = spec.file(e);
  const command = [...options.selfCommand, "inbox", "mcp"];
  if (way.kind === "none") {
    return { kind: "none" };
  }
  if (way.kind === "manual") {
    return { kind: "manual", why: way.why };
  }
  if (way.kind === "tool") {
    const connectTool = (): AgentOutcome => {
      // The env var decides (and locks the switch): nothing to write.
      if (parseInboxToolEnv(e.env) !== undefined) {
        return resolveInboxTool(loadConfig(), e.env, way.host)
          ? { kind: "already", record: null }
          : { kind: "none" };
      }
      const configured = configuredInboxTool(loadConfig(), way.host);
      if (configured === true) {
        return {
          kind: "already",
          record: { state: "found", reach: "tool", path: null, at: location },
        };
      }
      if (configured === false) {
        return {
          kind: "off",
          record: { state: "off", reach: "tool", path: null, at: location },
        };
      }
      const current = loadConfig().inboxTool;
      const next: Partial<Record<InboxToolHost, boolean>> = {};
      for (const host of ["claude-code", "pi", "opencode"] as const) {
        const value = typeof current === "boolean" ? current : current?.[host];
        if (typeof value === "boolean") {
          next[host] = value;
        }
      }
      next[way.host] = true;
      saveConfig({ inboxTool: next });
      if (configuredInboxTool(loadConfig(), way.host) !== true) {
        return {
          kind: "failed",
          reason: "Plannotator's config.json can't be written",
          path: null,
        };
      }
      return {
        kind: "added",
        record: { state: "added", reach: "tool", path: null, at: location },
      };
    };
    return connectTool();
  }
  const before = classify(
    spec.raw(e) ?? { kind: "absent" },
    ourCommands(options),
    true
  );
  if (before.kind === "unreadable") {
    return {
      kind: "failed",
      reason: `${displayPath(file, e)} can't be read (${before.reason}), so Plannotator left it as it was`,
      path: file,
    };
  }
  if (before.kind === "ours") {
    return {
      kind: "already",
      record: { state: "found", reach: "mcp", path: file, at: location },
    };
  }
  if (before.kind === "other") {
    return {
      kind: "foreign",
      record: { state: "foreign", reach: "mcp", path: file, at: location },
      path: file,
    };
  }
  if (way.kind === "json") {
    const connectJson = (): AgentOutcome => {
      const [cmd, ...args] = command;
      if (cmd === undefined) {
        return { kind: "failed", reason: "empty command", path: file };
      }
      const created = readAgentFile(required(file)).kind === "missing";
      const result = writeJsonEntry(required(file), way.keys, {
        command: cmd,
        args,
      });
      if (!result.ok) {
        return {
          kind: "failed",
          reason: result.reason.split(e.homeDir).join("~"),
          path: file,
        };
      }
      return {
        kind: "added",
        record: {
          state: "added",
          reach: "mcp",
          path: file,
          command,
          at: location,
          ...(result.undo ? { undo: result.undo } : {}),
          ...(created ? { created: true } : {}),
        },
      };
    };
    return connectJson();
  }
  const bin = e.which(way.bin);
  if (!hasValue(bin)) {
    return { kind: "manual", why: `${way.bin} is not on PATH` };
  }
  const ran = await e.run([bin, ...way.add(command)], { timeoutMs });
  if (ran.timedOut) {
    return {
      kind: "failed",
      reason: `${way.bin} mcp add did not finish within ${formatSeconds(timeoutMs)}`,
      path: file,
    };
  }
  if (ran.exitCode !== 0) {
    const why = firstLine(ran.stderr) || firstLine(ran.stdout);
    return {
      kind: "failed",
      reason: `${way.bin} mcp add exited with code ${ran.exitCode}${why ? ` (${why})` : ""}`,
      path: file,
    };
  }
  const after = classify(spec.raw(e) ?? { kind: "absent" }, [command], false);
  if (after.kind !== "ours") {
    return {
      kind: "failed",
      reason: `${way.bin} mcp add ran, but ${displayPath(file, e)} does not have the entry`,
      path: file,
    };
  }
  return {
    kind: "added",
    record: { state: "added", reach: "mcp", path: file, command, at: location },
  };
};

/**
 * Whether a recorded MCP entry is still there (read only). Null: the agent's
 * file is not known or not readable, so nothing can be said.
 */
export const entryStillThere = (
  id: InboxAgentId,
  e: AgentEnvironment,
  ours: readonly (readonly string[])[]
): boolean | null => {
  const read = readAgentEntry(id, e, ours, true);
  if (!read || read.kind === "unreadable") {
    return null;
  }
  return read.kind === "ours";
};

/**
 * Connect every agent found that has no record yet. Never throws: a failure
 * is reported per agent and tried again at the next run (said again only
 * when its reason changes).
 */
export const connectInboxAgents = async (
  options: ConnectOptions
): Promise<InboxConnectReport> => {
  const now = options.now ?? (() => new Date());
  const location = now().toISOString();
  const e = options.environment;
  const empty: InboxConnectReport = {
    at: location,
    first: false,
    added: [],
    already: [],
    failed: [],
    foreign: [],
    manual: [],
    unfinished: [],
    claude_code: false,
  };
  if (inboxConnectDisabled(e.env)) {
    return { ...empty, skipped: "env" };
  }
  if (!agentHomeAllowed(e)) {
    return { ...empty, skipped: "sandbox" };
  }
  const file = readInboxAgents(options.dataDir);
  const report: InboxConnectReport = {
    ...empty,
    first: !hasValue(file.first_connected_at),
    claude_code:
      claudeCodePluginEnabled(e) &&
      resolveInboxTool(loadConfig(), e.env, "claude-code"),
  };

  const pending = AGENT_SPECS.filter(
    (spec) => spec.id !== "claude-code" && spec.detect(e)
  );
  // An agent with a record is never added again by itself; an MCP entry it
  // had is checked (read only) so Settings can say it was removed outside.

  const collectCandidates = () => {
    for (const spec of pending) {
      const record = file.agents[spec.id];
      if (
        !record ||
        record.reach !== "mcp" ||
        (record.state !== "added" && record.state !== "found") ||
        hasValue(record.removed_outside_at)
      ) {
        continue;
      }
      if (entryStillThere(spec.id, e, ourCommands(options, record)) === false) {
        record.removed_outside_at = location;
      }
    }
  };
  collectCandidates();

  const toConnect = pending.filter((spec) => !file.agents[spec.id]);
  const deadline = options.totalTimeoutMs ?? INBOX_CONNECT_TOTAL_TIMEOUT_MS;
  const results = new Map<InboxAgentId, AgentOutcome>();
  // Every agent CLI this step runs ends with the step: past its time limit, or
  // when the caller goes away, the ones still running are killed, never left
  // behind (a hung CLI in its own process group would otherwise outlive us).
  const runs = new AbortController();
  const scoped: AgentEnvironment = {
    ...e,
    run: async (argv, runOptions) =>
      await e.run(argv, { ...runOptions, signal: runs.signal }),
  };
  const stepOptions: ConnectOptions = { ...options, environment: scoped };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  await Promise.race([
    Promise.all(
      toConnect.map(async (spec) => {
        let outcome: AgentOutcome;
        try {
          outcome = await connectOne(spec, stepOptions, location);
        } catch (error) {
          outcome = {
            kind: "failed",
            reason: error instanceof Error ? error.message : String(error),
            path: spec.file(e),
          };
        }
        if (!runs.signal.aborted) {
          results.set(spec.id, outcome);
        }
      })
    ),
    fromCallback((done) => {
      timer = setTimeout(done, deadline);
      onAbort = () => {
        done();
      };
      if (options.signal?.aborted === true) {
        done();
      } else {
        options.signal?.addEventListener("abort", onAbort, { once: true });
      }
    }),
  ]);
  if (timer) {
    clearTimeout(timer);
  }
  if (onAbort) {
    options.signal?.removeEventListener("abort", onAbort);
  }
  // What finished in time; the rest is unfinished, and its CLIs are stopped now.
  const settled = new Map(results);
  runs.abort();
  if (options.signal?.aborted === true) {
    return {
      ...report,
      unfinished: toConnect
        .filter((spec) => !settled.has(spec.id))
        .map((spec) => spec.id),
    };
  }

  const failures = { ...file.failures };
  const manualSaid = { ...file.manual_said };

  const connectDetectedAgents = () => {
    for (const spec of toConnect) {
      const outcome = settled.get(spec.id);
      if (!outcome) {
        report.unfinished.push(spec.id);
        continue;
      }
      if (outcome.kind !== "failed") {
        Reflect.deleteProperty(failures, spec.id);
      }
      if (outcome.kind !== "manual") {
        Reflect.deleteProperty(manualSaid, spec.id);
      }
      switch (outcome.kind) {
        case "added": {
          report.added.push(spec.id);
          file.agents[spec.id] = outcome.record;
          break;
        }
        case "already": {
          report.already.push(spec.id);
          if (outcome.record) {
            file.agents[spec.id] = outcome.record;
          }
          break;
        }
        case "foreign": {
          report.foreign.push({
            agent: spec.id,
            path: displayPath(outcome.path, e),
          });
          file.agents[spec.id] = outcome.record;
          break;
        }
        case "off": {
          file.agents[spec.id] = outcome.record;
          break;
        }
        case "failed": {
          // A lasting failure is said once; tried again every run.
          if (failures[spec.id] !== outcome.reason) {
            report.failed.push({
              agent: spec.id,
              reason: outcome.reason,
              path: displayPath(outcome.path, e),
            });
          }
          failures[spec.id] = outcome.reason;
          break;
        }
        case "manual": {
          report.manual.push(spec.id);
          // Why only a person can connect it (Pi before 0.99, no CLI on PATH): said once.
          if (manualSaid[spec.id] !== outcome.why) {
            (report.manual_why ??= []).push({
              agent: spec.id,
              why: outcome.why,
            });
          }
          manualSaid[spec.id] = outcome.why;
          break;
        }
        case "none": {
          break;
        }
        default: {
          break;
        }
      }
    }
  };
  connectDetectedAgents();

  file.failures = failures;
  file.manual_said = manualSaid;

  const collectMissingAgents = () => {
    for (const spec of pending) {
      if (toConnect.includes(spec)) {
        continue;
      }
      const record = file.agents[spec.id];
      if (
        record &&
        (record.state === "added" || record.state === "found") &&
        !hasValue(record.removed_outside_at)
      ) {
        report.already.push(spec.id);
      }
    }
  };
  collectMissingAgents();

  if (report.added.length > 0 && !hasValue(file.first_connected_at)) {
    file.first_connected_at = location;
  }
  const news =
    report.added.length > 0 ||
    report.failed.length > 0 ||
    report.foreign.length > 0;
  if (news) {
    file.last_report = { ...report, seen: false };
  }
  try {
    writeInboxAgents(options.dataDir, file);
  } catch {
    // The records could not be kept: this run's adds are found again next time ("found").
  }
  return report;
};

/**
 * The terminal's lines for a run (stderr; stdout is unchanged). Nothing when
 * nothing changed.
 */
export const formatConnectReport = (report: InboxConnectReport): string[] => {
  if (report.skipped) {
    return [];
  }
  const lines: string[] = [];
  if (report.added.length > 0) {
    if (report.first) {
      const claude = report.claude_code ? " (Claude Code was already on)" : "";
      lines.push(
        `Connected ${inboxAgentList(report.added)} to the Inbox${claude}.`
      );
    } else {
      lines.push(
        `Connected ${inboxAgentList(report.added)} to the Inbox (new on this computer).`
      );
    }
    if (report.added.includes("claude-app")) {
      lines.push("Restart the Claude app to use it there.");
    }
  }
  for (const failure of report.failed) {
    lines.push(
      `Couldn't connect ${INBOX_AGENT_LABELS[failure.agent]}: ${failure.reason}. Plannotator tries again at the next plannotator inbox.`
    );
  }
  for (const manual of report.manual_why ?? []) {
    lines.push(
      `${INBOX_AGENT_LABELS[manual.agent]} needs connecting by hand: ${manual.why}.`
    );
  }
  for (const foreign of report.foreign) {
    lines.push(
      `${INBOX_AGENT_LABELS[foreign.agent]} has its own ${INBOX_MCP_SERVER_NAME} entry${hasValue(foreign.path) ? ` in ${foreign.path}` : ""}; left alone.`
    );
  }
  if (report.added.length > 0 && report.first) {
    lines.push(
      `Agents use it from their next session. ${INBOX_CONNECT_ENV}=0 skips this step; plannotator uninstall removes what it added.`
    );
  }
  return lines;
};

// ---------------------------------------------------------------------------
// Removal (plannotator uninstall)

export interface RemovalPlanItem {
  agent: InboxAgentId;
  /** What the dry run and the result say. */
  describe: string;
  /** Perform it; returns an error reason, or null. */
  apply: () => Promise<string | null>;
}

export interface RemovalPlan {
  items: RemovalPlanItem[];
  /** Entries left with a reason: one Plannotator added that runs something else now, or one no record says it added. */
  skipped: string[];
}

/**
 * What uninstall removes: only entries Plannotator ADDED (recorded in
 * agents.json) and that still run the command it wrote. An entry it merely
 * found (the person added it) is left. An entry with no record at all
 * (agents.json lost, or never written) is left too, even when it runs exactly
 * `ourCommand` (this binary's `inbox mcp`), because the person may have
 * added that by hand; it is named in `skipped` with how to remove it. Pi's
 * and OpenCode's `inboxTool` live in config.json, which a plain uninstall
 * keeps and --purge removes.
 */
export const planInboxAgentRemoval = (
  dataDir: string,
  e: AgentEnvironment,
  ourCommand: readonly string[]
): RemovalPlan => {
  const file = readInboxAgents(dataDir);
  const items: RemovalPlanItem[] = [];
  const skipped: string[] = [];
  if (!agentHomeAllowed(e)) {
    return { items, skipped };
  }
  for (const spec of AGENT_SPECS) {
    const record = file.agents[spec.id];
    const wasManaged = () =>
      record && (record.reach !== "mcp" || record.state !== "added");
    if (wasManaged() === true) {
      continue;
    }
    const raw = spec.raw(e);
    const label = INBOX_AGENT_LABELS[spec.id];
    if (!record) {
      // No record says Plannotator added it: never removed, only named when it runs this binary.
      const unrecorded =
        raw === null ? null : classify(raw, [[...ourCommand]], false);
      if (unrecorded?.kind === "ours") {
        const location = displayPath(spec.file(e), e);
        const how = (() => {
          if (jsonKeysFor(spec.id)) {
            return "delete that entry by hand";
          }
          if (spec.remove) {
            return `run \`${spec.remove.bin} ${spec.remove.args.join(" ")}\``;
          }
          return "remove it in the agent's settings";
        })();
        skipped.push(
          `${label}'s "${NAME}"${hasValue(location) ? ` in ${location}` : ""} runs this Plannotator, but no record says Plannotator added it, so it may be yours (to remove it, ${how})`
        );
      }
      continue;
    }
    const ours = record.command ? [record.command] : [];
    const read = raw === null ? null : classify(raw, ours, false);
    if (read?.kind === "other") {
      skipped.push(
        `${label}'s "${NAME}" now runs something else (changed by hand), so it is yours`
      );
      continue;
    }
    if (read && read.kind !== "ours") {
      continue;
    }
    const removalPath = () => spec.file(e) ?? record.path ?? null;
    const path = removalPath();
    const shown = displayPath(path, e);
    const jsonKeys = jsonKeysFor(spec.id);
    if (jsonKeys && hasValue(path)) {
      items.push({
        agent: spec.id,
        describe: `MCP server ${NAME} from ${label} (${shown}, that entry only)`,
        apply: async () => {
          const result = writeJsonEntry(
            path,
            jsonKeys,
            undefined,
            ours,
            record.undo
          );
          if (result.ok && record.created === true) {
            deleteIfOnlyOurs(path, jsonKeys);
          }
          return await Promise.resolve(result.ok ? null : result.reason);
        },
      });
      continue;
    }
    const { remove } = spec;
    if (!remove) {
      continue;
    }
    const bin = e.which(remove.bin);
    if (!hasValue(bin)) {
      skipped.push(
        `${label}'s "${NAME}"${hasValue(shown) ? ` in ${shown}` : ""}: ${remove.bin} is not on PATH; run \`${remove.bin} ${remove.args.join(" ")}\``
      );
      continue;
    }
    items.push({
      agent: spec.id,
      describe: `MCP server ${NAME} from ${label} (${remove.bin} ${remove.args.join(" ")})`,
      apply: async () => {
        const ran = await e.run([bin, ...remove.args], {
          timeoutMs: INBOX_CONNECT_AGENT_TIMEOUT_MS,
        });
        if (ran.timedOut) {
          return `${remove.bin} mcp remove did not finish`;
        }
        if (ran.exitCode !== 0) {
          return `${remove.bin} mcp remove exited with code ${ran.exitCode}`;
        }
        return null;
      },
    });
  }
  return { items, skipped };
};

const jsonKeysFor = (id: InboxAgentId): readonly string[] | null =>
  id === "cursor" || id === "kiro" || id === "claude-app"
    ? ["mcpServers"]
    : null;

// ---------------------------------------------------------------------------
// Settings → Agents: one agent's reach, and the person's switch

export interface InboxAgentReachState {
  /** tool: Plannotator's plugin/extension (`inboxTool`); mcp: a plannotator-inbox entry; manual: only a person can add it; none: nothing to switch. */
  kind: "tool" | "mcp" | "manual" | "none";
  on: boolean;
  state:
    | "connected"
    | "off"
    | "removed"
    | "foreign"
    | "not_connected"
    | "manual"
    | "unreadable";
  /** Where the entry is (`~` for home). */
  path: string | null;
  /** PLANNOTATOR_INBOX_TOOL decides the tool switch. */
  locked: boolean;
  /** Why it is unreadable or left to the person. */
  reason: string | null;
}

/** How one agent reaches the Inbox now (read only; may ask a CLI its version). */
export const inboxAgentReach = async (
  id: InboxAgentId,
  options: ConnectOptions
): Promise<InboxAgentReachState> => {
  const e = options.environment;
  const spec = agentSpec(id);
  const way: ConnectWay =
    id === "claude-code"
      ? { kind: "tool", host: "claude-code" }
      : await spec.way(e);
  const path = displayPath(spec.file(e), e);
  const record = readInboxAgents(options.dataDir).agents[id];
  if (way.kind === "tool") {
    const locked = parseInboxToolEnv(e.env) !== undefined;
    const on = resolveInboxTool(loadConfig(), e.env, way.host);
    return {
      kind: "tool",
      on,
      state: on ? "connected" : "off",
      path: null,
      locked,
      reason: null,
    };
  }
  if (way.kind === "manual") {
    return {
      kind: "manual",
      on: false,
      state: "manual",
      path,
      locked: false,
      reason: way.why,
    };
  }
  if (way.kind === "none") {
    return {
      kind: "none",
      on: false,
      state: "manual",
      path,
      locked: false,
      reason: null,
    };
  }
  const read = readAgentEntry(id, e, ourCommands(options, record), true);
  if (read?.kind === "ours") {
    return {
      kind: "mcp",
      on: true,
      state: "connected",
      path,
      locked: false,
      reason: null,
    };
  }
  if (read?.kind === "other") {
    return {
      kind: "mcp",
      on: false,
      state: "foreign",
      path,
      locked: false,
      reason: null,
    };
  }
  if (read?.kind === "unreadable") {
    return {
      kind: "mcp",
      on: false,
      state: "unreadable",
      path,
      locked: false,
      reason: read.reason,
    };
  }
  const wasRemoved = () =>
    read === null &&
    record &&
    (record.state === "added" || record.state === "found");
  if (wasRemoved() === true) {
    return {
      kind: "mcp",
      on: true,
      state: "connected",
      path,
      locked: false,
      reason: null,
    };
  }
  if (record?.state === "off") {
    return {
      kind: "mcp",
      on: false,
      state: "off",
      path,
      locked: false,
      reason: null,
    };
  }
  if (record && (record.state === "added" || record.state === "found")) {
    return {
      kind: "mcp",
      on: false,
      state: "removed",
      path,
      locked: false,
      reason: null,
    };
  }
  return {
    kind: "mcp",
    on: false,
    state: "not_connected",
    path,
    locked: false,
    reason: null,
  };
};

/** Turn a host's `plannotator_inbox` tool on or off in config.json (the old Settings switch). Returns an error reason, or null. */
export const setInboxTool = (
  host: InboxToolHost,
  on: boolean,
  e: AgentEnvironment
): string | null => {
  if (parseInboxToolEnv(e.env) !== undefined) {
    return "PLANNOTATOR_INBOX_TOOL decides this";
  }
  const current = loadConfig().inboxTool;
  const next: Partial<Record<InboxToolHost, boolean>> = {};
  for (const name of ["claude-code", "pi", "opencode"] as const) {
    const value = typeof current === "boolean" ? current : current?.[name];
    if (typeof value === "boolean") {
      next[name] = value;
    }
  }
  next[host] = on;
  saveConfig({ inboxTool: next });
  return configuredInboxTool(loadConfig(), host) === on
    ? null
    : "Plannotator's config.json can't be written";
};

/**
 * The person's switch in Settings: on adds the entry (or turns the tool on)
 * whatever the record says; off removes Plannotator's entry (never one that
 * runs something else) and records `off`, so no later run adds it back. On
 * success the agent's failure leaves the last report, so the note dialog's
 * band stops naming it. Returns an error reason, or null.
 */
export const setInboxAgentReach = async (
  id: InboxAgentId,
  on: boolean,
  options: ConnectOptions
): Promise<string | null> => {
  const e = options.environment;
  if (!agentHomeAllowed(e)) {
    return "not in a test's scratch home";
  }
  const location = (options.now ?? (() => new Date()))().toISOString();
  const spec = agentSpec(id);
  const way: ConnectWay =
    id === "claude-code"
      ? { kind: "tool", host: "claude-code" }
      : await spec.way(e, true);
  const file = readInboxAgents(options.dataDir);
  if (way.kind === "manual") {
    return `${INBOX_AGENT_LABELS[id]} is connected by hand: ${way.why}`;
  }
  if (way.kind === "none") {
    return `${INBOX_AGENT_LABELS[id]} is connected by hand`;
  }
  if (way.kind === "tool") {
    const problem = setInboxTool(way.host, on, e);
    if (hasValue(problem)) {
      return problem;
    }
    file.agents[id] = {
      state: on ? "added" : "off",
      reach: "tool",
      path: null,
      at: location,
    };
  } else if (on) {
    const connectAgent = async () => {
      const previous = file.agents[id];
      const outcome = await connectOne(spec, options, location);
      if (outcome.kind === "failed") {
        return outcome.reason;
      }
      if (outcome.kind === "foreign") {
        return `${displayPath(outcome.path, e) ?? INBOX_AGENT_LABELS[id]} has its own ${NAME} entry`;
      }
      if (outcome.kind === "manual") {
        return `${INBOX_AGENT_LABELS[id]} is connected by hand: ${outcome.why}`;
      }
      if ("record" in outcome && outcome.record) {
        file.agents[id] = outcome.record;
      } else if (previous) {
        Reflect.deleteProperty(file.agents, id);
      }
      return null;
    };
    const refusal = await connectAgent();
    if (refusal !== null) {
      return refusal;
    }
  } else {
    const record = file.agents[id];
    const ours = ourCommands(options, record);
    const [firstCommand] = ours;
    const item = firstCommand
      ? planInboxAgentRemoval(options.dataDir, e, firstCommand).items.find(
          (candidate) => candidate.agent === id
        )
      : undefined;
    if (item) {
      const problem = await item.apply();
      if (hasValue(problem)) {
        return problem;
      }
    }
    file.agents[id] = {
      state: "off",
      reach: "mcp",
      path: spec.file(e),
      at: location,
    };
  }
  if (file.failures) {
    Reflect.deleteProperty(file.failures, id);
  }
  if (file.last_report) {
    file.last_report = {
      ...file.last_report,
      failed: file.last_report.failed.filter((failure) => failure.agent !== id),
    };
  }
  writeInboxAgents(options.dataDir, file);
  return null;
};

/** After a plain uninstall removed entries: forget their records, so a reinstall connects them again. */
export const forgetInboxAgents = (
  dataDir: string,
  ids: readonly InboxAgentId[]
): void => {
  if (ids.length === 0 || !existsSync(inboxAgentsPath(dataDir))) {
    return;
  }
  const file = readInboxAgents(dataDir);
  for (const id of ids) {
    Reflect.deleteProperty(file.agents, id);
  }
  try {
    writeInboxAgents(dataDir, file);
  } catch {
    // Best effort.
  }
};

const isAgentRecord = (value: unknown): value is InboxAgentRecord =>
  isRecord(value) &&
  ["added", "found", "foreign", "off"].some((state) => value.state === state) &&
  (value.reach === "mcp" || value.reach === "tool") &&
  (value.path === null || typeof value.path === "string") &&
  typeof value.at === "string" &&
  (value.command === undefined ||
    (Array.isArray(value.command) &&
      value.command.every((item) => typeof item === "string"))) &&
  (value.created === undefined || typeof value.created === "boolean") &&
  (value.removed_outside_at === undefined ||
    typeof value.removed_outside_at === "string") &&
  (value.undo === undefined || isRecord(value.undo));
