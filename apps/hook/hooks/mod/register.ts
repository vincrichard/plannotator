/**
 * The Plannotator mod: non-blocking plan review, annotate, code review and
 * annotate-last for Claude Code, plus "Ask this session".
 *
 * ON BY DEFAULT (enabled.ts). With `PLANNOTATOR_CLAUDE_MOD=0` (or
 * `{ "claudeCodeMod": false }` in config.json) every hook below passes straight
 * through and nothing is registered or set, so the classic hook and skills
 * run exactly as they do without mods.
 *
 * Loaded from `hooks/hooks.json` ("modules") only where Claude Code runs
 * hooks modules (function hooks, 2.1.287+, CLI). Elsewhere the same plugin's
 * classic command hooks and the `/plannotator-*` skills behave exactly as
 * before; the mod also stands down in `-p`/SDK sessions and where there is no
 * `/bin/sh` (Windows), leaving those classic paths in place.
 *
 * What it does:
 * - ExitPlanMode (`tool.call`): answers `deny` with "waiting for review" text
 *   at once and starts `plannotator claude-mod-plan` detached. A revision
 *   while the review is open goes into the same tab. The decision arrives
 *   later as a plugin turn (`$.prompt.submit`, origin `plannotator`). On
 *   approval Claude calls ExitPlanMode again; the call whose plan matches the
 *   approved text passes, and `classic.PermissionRequest` allows it with the
 *   reviewer's permission mode. Because modules sit above the settings hooks
 *   in that chain, the plugin's classic PermissionRequest command hook is
 *   never reached for it: no second review.
 * - `/plannotator-review`, `/plannotator-annotate`, `/plannotator-last`
 *   (`command.run`): the user's skills keep their names; the mod answers the
 *   command itself, starting the CLI detached with the same arguments, and
 *   returns the "Opened …" line. It registers a name only where no skill holds it.
 * - The `plannotator` tool (`$.tool.register`, tool.ts): when Claude itself is
 *   asked to open something in Plannotator it calls this tool instead of the
 *   CLI; the call goes through the same detached launch and returns at once.
 *   Not registered when the user turned the agent tool off
 *   (`PLANNOTATOR_AGENT_TOOL=0` / `{ "agentTool": false }`, read once with the
 *   mod switch). A main-loop Bash call that runs the CLI in a form the tool
 *   can represent (`plannotator annotate|review|last ...`, take-over.ts) is
 *   answered the same way instead of running, with or without the tool: the
 *   take-over adds nothing to Claude's context, it only changes what a
 *   command Claude already chose to run does.
 * - "Ask this session": each launched server gets a pull-bridge token; the
 *   mod polls it and runs the reviewer's questions as turns (bridge.ts).
 * - The Plannotator Inbox (inbox.ts): where the inbox tool switch allows it
 *   (on by default, `PLANNOTATOR_INBOX_TOOL=0` / `{ "inboxTool": false }`),
 *   the `plannotator_inbox` tool, whose actions are the Inbox's own MCP tools
 *   (read once from its `/mcp`, else the list it last answered with, else the
 *   list bundled with the mod, so the tool is there before the Inbox ever
 *   ran; the first call starts it), and the reply wake: the person's Send in
 *   the Inbox reaches the session that asked as a turn once it is idle. With
 *   the tool, and once the Inbox has run here (`inbox/inbox.json` at session
 *   start), a one-line reminder naming the tool's full name rides the
 *   conversation's first message as a `prompt.context` block, unless
 *   `{ "inboxReminder": false }` turns it off.
 * - `PLANNOTATOR_SESSION_TAG=claude-code:<session id>` in the environment
 *   every process the session starts inherits, so a Plannotator server can be
 *   matched to the session that started it.
 *
 * Every `$` call is in this file (`claude plugin validate` follows `$`); the
 * logic lives behind `Host` in controller.ts.
 */

import { PlannotatorMod } from "./controller";
import {
  resolveAgentToolEnabled,
  resolveClaudeModEnabled,
  resolveInboxReminderEnabled,
  resolveInboxToolEnabled,
} from "./enabled";
import type { Host, HttpResult, ProcessResult, TimerHandle } from "./host";
import {
  discoverInboxTools,
  inboxRegistryPathOf,
  withInboxReminder,
} from "./inbox";
import { inboxAgentTool } from "./inbox-contract";
import type { InboxToolInfo } from "./inbox-contract";
import { INBOX_DEFAULT_TOOLS } from "./inbox-default-tools";
import {
  COMMANDS,
  dataDirOf,
  debugAppendArgv,
  isModCommand,
  waitArgv,
} from "./launch";
import { PLAN_TOOL } from "./plan";
import { answerShellCall, SHELL_TOOL, shellTakeOver } from "./take-over";
import {
  PLANNOTATOR_TOOL_DESCRIPTION,
  PLANNOTATOR_TOOL_INPUT_SCHEMA,
  PLANNOTATOR_TOOL_NAME,
} from "./tool";
import {
  hasText,
  ignore,
  inOrder,
  isList,
  isRecord,
  messageOf,
  untilAnswered,
} from "./values";

// Minimal local types: the engine's declarations are written by `/plugin-types`
// and not vendored here.
interface Engine {
  clock: {
    now: () => Promise<number>;
    sleep: (ms: number, options?: { signal: AbortSignal }) => Promise<void>;
    every: (ms: number, fn: () => void) => TimerHandle;
  };
  command: {
    list: () => Promise<unknown>;
    register: (spec: {
      name: string;
      description: string;
      argumentHint?: string;
      immediate: boolean;
    }) => Promise<unknown>;
  };
  env: {
    get: (name: string) => Promise<string | undefined>;
    set: (name: string, value: string) => Promise<void>;
  };
  fs: {
    exists: (path: string) => Promise<boolean>;
    read: (path: string) => Promise<string>;
    stat: (path: string) => Promise<unknown>;
    write: (path: string, text: string) => Promise<void>;
  };
  http: {
    fetch: (
      url: string,
      init: { method: string; headers: Record<string, string>; body?: string }
    ) => Promise<HttpResult>;
  };
  process: {
    run: (
      argv: readonly string[],
      init?: Parameters<Host["run"]>[1]
    ) => Promise<ProcessResult>;
  };
  prompt: {
    submit: (prompt: { text: string }) => Promise<unknown>;
    suggest: (prompt: { text: string }) => Promise<unknown>;
  };
  session: {
    cwd: () => Promise<string>;
    id: () => Promise<string>;
    messages: () => Promise<unknown>;
  };
  store: {
    get: (key: string) => Promise<unknown>;
    set: (key: string, value: unknown) => Promise<void>;
  };
  tool: {
    register: (spec: {
      name: string;
      description: string;
      inputSchema: unknown;
    }) => Promise<unknown>;
  };
  turn: { abort: (turn: { turnId: string }) => Promise<void> };
  ui: {
    log: (text: string) => void;
    status: (text: string | undefined) => void;
    toast: (text: string) => void;
  };
}
/** An event as the engine sends it; each hook checks the fields it reads. */
type HookEvent = Record<string, unknown>;
/** The hooks beneath, then the engine. */
type Proceed = (e: HookEvent) => Promise<unknown>;
type StepProceed = (e: HookEvent) => AsyncGenerator<unknown, unknown>;
type On = (event: string, ...args: unknown[]) => void;

const hexOf = (bytes: Uint8Array): string => {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
};

/** Debug lines waiting to be appended; at most this many are kept while an append runs. */
const DEBUG_PENDING_MAX = 500;
let debugPending: string[] = [];
let debugAppending = false;
/** Tells this process's lines apart from another's in the shared log. */
let debugTag: string | null = null;

/** This plugin's name: what `$.prompt.submit` stamps as the origin of our prompts. */
const PLUGIN_NAME = "plannotator";

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** The name the engine gave a tool it registered; null when it named none. */
const registeredNameOf = (registered: unknown): string | null =>
  isRecord(registered) && typeof registered.tool === "string"
    ? registered.tool
    : null;

/**
 * Appends the waiting debug lines (O_APPEND, launch.ts DEBUG_APPEND_SCRIPT),
 * one batch at a time: several Claude Code processes share this log, and
 * rewriting the whole file from each one's buffer clobbered the other's lines.
 */
const appendDebugLines = async (
  $: Engine,
  debugPath: string
): Promise<void> => {
  try {
    await untilAnswered(async () => {
      if (debugPending.length === 0) {
        // Cleared with the check, so a line added next starts a new append.
        debugAppending = false;
        return true;
      }
      const batch = debugPending;
      debugPending = [];
      await $.process
        .run(debugAppendArgv(debugPath), {
          stdin: `${batch.join("\n")}\n`,
          timeoutMs: 5000,
        })
        .catch(ignore);
      return null;
    });
  } catch {
    debugAppending = false;
  }
};

/** Every closure over `$` the logic uses. `debugPath` set: lines go to that file. */
const hostOf = ($: Engine, debugPath: string | null): Host => ({
  now: async () => await $.clock.now(),
  sleep: async (ms, signal) => {
    await $.clock.sleep(ms, signal ? { signal } : undefined);
  },
  waitForAny: async (paths, timeoutMs) => {
    await $.process
      .run(waitArgv(paths, timeoutMs), { timeoutMs: timeoutMs + 5000 })
      .catch(ignore);
  },
  repeat: (...timer) => $.clock.every(...timer),
  run: async (argv, init) => await $.process.run(argv, init),
  readFile: async (path) => await $.fs.read(path),
  writeFile: async (path, text) => {
    await $.fs.write(path, text);
  },
  exists: async (path) => await $.fs.exists(path),
  fileSize: async (path) => {
    const stat = await $.fs.stat(path);
    return isRecord(stat) && stat.kind === "file" ? Number(stat.size) : null;
  },
  storeGet: async (key) => await $.store.get(key),
  storeSet: async (key, value) => {
    await $.store.set(key, value);
  },
  submit: async (text) => {
    await $.prompt.submit({ text });
  },
  suggest: async (text) => {
    await $.prompt.suggest({ text });
  },
  status: (text) => {
    $.ui.status(text);
  },
  log: (text) => {
    $.ui.log(text);
  },
  toast: (text) => {
    $.ui.toast(text);
  },
  messages: async () => {
    const messages = await $.session.messages();
    return (isList(messages) ? messages : [])
      .filter(isRecord)
      .map((message) => ({
        role: message.role === "assistant" ? "assistant" : "user",
        text: textOf(message.text),
      }));
  },
  fetch: async (url, init) => await $.http.fetch(url, init),
  abortTurn: async (turnId) => {
    await $.turn.abort({ turnId });
  },
  randomHex: (bytes) => hexOf(crypto.getRandomValues(new Uint8Array(bytes))),
  debug: (text) => {
    if (!hasText(debugPath)) {
      return;
    }
    debugTag ??= hexOf(crypto.getRandomValues(new Uint8Array(3)));
    debugPending.push(`${new Date().toISOString()} [${debugTag}] ${text}`);
    if (debugPending.length > DEBUG_PENDING_MAX) {
      debugPending.splice(0, debugPending.length - DEBUG_PENDING_MAX);
    }
    if (!debugAppending) {
      debugAppending = true;
      void appendDebugLines($, debugPath);
    }
  },
  sha256: async (text) =>
    hexOf(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
      )
    ),
});

/** What session.start found: the mod may run in this process. Null: inert. */
interface Allowed {
  dataDir: string;
  debugPath: string | null;
  /** Register Claude's `plannotator` tool (the agent tool switch, on by default). */
  agentTool: boolean;
  /** Connect to the Plannotator Inbox (the inbox tool switch, on by default). */
  inboxTool: boolean;
  /** With the Inbox tool: the one-line reminder at the start of each conversation (`inboxReminder`, on by default). */
  inboxReminder: boolean;
}

// One plugin instance per Claude Code process.
let allowed: Allowed | null = null;
/**
 * The Inbox tools registered as `plannotator_inbox` at the first session.start
 * (fixed for the process: the tool list is part of Claude's prompt); null: no
 * Inbox connection.
 */
let inboxTools: readonly InboxToolInfo[] | null = null;
/** `mcp__<plugin server>__plannotator_inbox` as the engine registered it; null until then. */
let inboxToolName: string | null = null;
/** `inbox/inbox.json` existed at the first session.start: the person has run the Inbox here (the reminder's gate). */
let inboxRanHere = false;
let mod: PlannotatorMod | null = null;
let switching: Promise<PlannotatorMod | null> | null = null;

/**
 * The instance for the session the process is in NOW. `session.start` does
 * not fire for `/clear` or an in-process resume (the process goes on under
 * another session id), so the id is checked here and a new instance is made
 * (restoring that session's open reviews) when it changed. The old one was
 * disposed at `session.end`, so its decisions never land in another session.
 */
const currentMod = async ($: Engine): Promise<PlannotatorMod | null> => {
  const settings = allowed;
  if (!settings) {
    return null;
  }
  const sessionId = await $.session.id();
  if (mod && !mod.isDisposed && mod.session.sessionId === sessionId) {
    return mod;
  }
  if (switching) {
    return await switching;
  }
  switching = (async () => {
    mod?.dispose();
    await $.env.set("PLANNOTATOR_SESSION_TAG", `claude-code:${sessionId}`);
    const instance = new PlannotatorMod(hostOf($, settings.debugPath), {
      sessionId,
      dataDir: settings.dataDir,
      interactive: true,
      ...(inboxTools
        ? { inboxTools, cwd: async () => await $.session.cwd() }
        : {}),
    });
    mod = instance;
    await instance.restore().catch(ignore);
    return instance;
  })();
  try {
    return await switching;
  } finally {
    switching = null;
  }
};

/** Whether the mod runs here (on unless the user turned it off) and where its data dir is; null: stay inert. */
const resolveAllowed = async (
  $: Engine,
  e: HookEvent
): Promise<Allowed | null> => {
  // A person at the prompt is what makes a later plugin turn mean anything;
  // `-p` and SDK runs keep the classic, blocking flows.
  if (e.isInteractive !== true) {
    return null;
  }
  if (!(await $.fs.exists("/bin/sh"))) {
    return null;
  }
  const home = await $.env.get("HOME");
  const dataDir = dataDirOf({
    home,
    dataDir: await $.env.get("PLANNOTATOR_DATA_DIR"),
    xdgDataHome: await $.env.get("XDG_DATA_HOME"),
    legacyExists: hasText(home)
      ? await $.fs.exists(`${home.replace(/\/+$/u, "")}/.plannotator`)
      : false,
  });
  if (!hasText(dataDir)) {
    return null;
  }
  // On by default; nothing happens when the user turned the mod off.
  const read: unknown = await $.fs
    .read(`${dataDir}/config.json`)
    .catch(() => null);
  const configText = typeof read === "string" ? read : null;
  if (
    !resolveClaudeModEnabled(
      await $.env.get("PLANNOTATOR_CLAUDE_MOD"),
      configText
    )
  ) {
    return null;
  }
  const debug = await $.env.get("PLANNOTATOR_MOD_DEBUG");
  return {
    dataDir,
    debugPath:
      hasText(debug) && debug !== "0"
        ? `${dataDir}/claude-code-mod/debug.log`
        : null,
    agentTool: resolveAgentToolEnabled(
      await $.env.get("PLANNOTATOR_AGENT_TOOL"),
      configText
    ),
    inboxTool: resolveInboxToolEnabled(
      await $.env.get("PLANNOTATOR_INBOX_TOOL"),
      configText
    ),
    inboxReminder: resolveInboxReminderEnabled(
      await $.env.get("PLANNOTATOR_INBOX_TOOL"),
      configText
    ),
  };
};

/** Register the slash commands no one holds (the user's own skills keep theirs; command.run answers them). */
const registerCommands = async ($: Engine): Promise<void> => {
  const listed = await $.command.list().catch(() => []);
  const taken = new Set(
    (isList(listed) ? listed : [])
      .filter(isRecord)
      .map((command) => command.name)
  );
  await inOrder(Object.entries(COMMANDS), async ([name, spec]) => {
    if (taken.has(name)) {
      return;
    }
    await $.command
      .register({
        name,
        description: spec.description,
        ...(hasText(spec.argumentHint)
          ? { argumentHint: spec.argumentHint }
          : {}),
        immediate: true,
      })
      .catch(ignore);
  });
};

/**
 * The `plannotator` tool's full name as the engine registered it
 * (`mcp__<plugin server>__plannotator`); null until registered, and never set
 * while the mod is off.
 */
let toolName: string | null = null;

/** Register Claude's `plannotator` tool (tool.ts): agent-initiated opens get the slash commands' launch. */
const registerTool = async ($: Engine): Promise<void> => {
  try {
    const registered = await $.tool.register({
      name: PLANNOTATOR_TOOL_NAME,
      description: PLANNOTATOR_TOOL_DESCRIPTION,
      inputSchema: PLANNOTATOR_TOOL_INPUT_SCHEMA,
    });
    toolName = registeredNameOf(registered);
  } catch (error) {
    // A session with no built-in tools, --bare, or a host without a tool
    // registrar: Claude keeps the CLI through the plannotator skill.
    toolName = null;
    $.ui.log(
      `Plannotator: the plannotator tool is not available in this session (${messageOf(error)}).`
    );
  }
};

/**
 * Register `plannotator_inbox` (inbox.ts): its actions are the tools the Inbox
 * offers, so an older Inbox gives fewer actions; before any Inbox ran here,
 * the list bundled with the mod (the first call starts the Inbox).
 */
const registerInboxTool = async (
  $: Engine,
  settings: Allowed
): Promise<void> => {
  const host = hostOf($, settings.debugPath);
  // The reminder speaks only for an Inbox that has run here; the tool is there either way.
  inboxRanHere = await host
    .exists(inboxRegistryPathOf(settings.dataDir))
    .catch(() => false);
  const tools = await discoverInboxTools(host, settings.dataDir).catch(() =>
    INBOX_DEFAULT_TOOLS.map((tool) => ({ ...tool }))
  );
  const spec = tools.length > 0 ? inboxAgentTool(tools) : null;
  if (!spec) {
    return;
  }
  try {
    const registered = await $.tool.register(spec);
    inboxToolName = registeredNameOf(registered);
    if (hasText(inboxToolName)) {
      inboxTools = tools;
    }
  } catch (error) {
    inboxToolName = null;
    $.ui.log(
      `Plannotator: the plannotator_inbox tool is not available in this session (${messageOf(error)}).`
    );
  }
};

/** A tool call's arguments: the event minus the keys the engine reserves. */
const toolArgsOf = (e: Record<string, unknown>): Record<string, unknown> => {
  const {
    tool: _tool,
    tool_use_id: _id,
    agentId: _agent,
    consent: _consent,
    ...args
  } = e;
  return args;
};

/** Claude's `plannotator` tool: the same detached launch the slash commands use. */
const answerPlannotatorTool = async ($: Engine, e: HookEvent) => {
  const instance = await currentMod($);
  if (!instance) {
    return {
      deny: "Plannotator is not available in this session; run the plannotator CLI instead.",
    };
  }
  // `last` reads the main session's transcript, so from a subagent it
  // would annotate a message the subagent never wrote.
  if (hasText(e.agentId) && e.action === "last") {
    return {
      deny: 'Invalid plannotator call: action "last" annotates the main session\'s last message and is not available to a subagent.',
    };
  }
  const answer = await instance.runTool(toolArgsOf(e));
  return "deny" in answer ? { deny: answer.deny } : { result: answer.text };
};

/**
 * `plannotator_inbox`: the Inbox tool the call names, through the Inbox's
 * /mcp, with this session's working folder and id filled in (inbox.ts).
 */
const answerInboxTool = async ($: Engine, e: HookEvent) => {
  const instance = await currentMod($);
  if (!instance?.inbox) {
    return {
      deny: "The Plannotator Inbox is not connected in this session; use the plannotator inbox mcp server instead.",
    };
  }
  const answer = await instance.inbox.callTool(
    toolArgsOf(e),
    await $.session.cwd()
  );
  return "deny" in answer ? { deny: answer.deny } : { result: answer.text };
};

/** What prompt.submit says about a prompt, without its text. */
const promptRefOf = (e: HookEvent) => {
  const origin = isRecord(e.origin) ? e.origin : {};
  return {
    fromUs: origin.kind === "plugin" && origin.name === PLUGIN_NAME,
    ...(typeof e.turnId === "string" ? { turnId: e.turnId } : {}),
    ...(typeof origin.kind === "string" ? { originKind: origin.kind } : {}),
  };
};

/** Tells the question's turn what one chunk of its model response was. */
const noteStepChunk = (
  instance: PlannotatorMod,
  turnId: string,
  chunk: unknown
): void => {
  if (!isRecord(chunk)) {
    return;
  }
  if (chunk.kind === "text" && typeof chunk.text === "string") {
    instance.turns.onText(turnId, chunk.text);
  } else if (chunk.kind === "tool" && typeof chunk.name === "string") {
    instance.turns.onTool(turnId, chunk.name);
  } else if (chunk.kind === "stop") {
    instance.onTurnStepStop(
      turnId,
      typeof chunk.stopReason === "string" ? chunk.stopReason : null
    );
  }
};

export const register = (on: On): void => {
  on("session.start", async ($: Engine, e: HookEvent, proceed: Proceed) => {
    const result = await proceed(e);
    if (allowed) {
      return result;
    }
    allowed = await resolveAllowed($, e);
    if (!allowed) {
      return result;
    }
    // Before the instance exists: it owns the Inbox link when the tool is registered.
    if (allowed.inboxTool) {
      await registerInboxTool($, allowed);
    }
    const instance = await currentMod($);
    if (!instance) {
      return result;
    }
    await registerCommands($);
    // Decided once per process, here: the tool list is part of Claude's
    // prompt, so it never changes under a running session.
    if (allowed.agentTool) {
      await registerTool($);
    }
    return result;
  });

  // The Inbox reminder: one fixed line in the context of the conversation's
  // first message, only in a process that registered plannotator_inbox, where
  // the Inbox had run (inbox/inbox.json at the first session.start) and with
  // the switch on, all decided once then. It names the tool by its registered
  // full name, so tool search finds the deferred tool. The engine renders it
  // once per conversation, after the system prompt and the tools, so it never
  // moves a cached prefix; it is never invalidated.
  on("prompt.context", async ($: Engine, e: HookEvent, proceed: Proceed) => {
    if (
      allowed?.inboxReminder !== true ||
      !inboxRanHere ||
      !hasText(inboxToolName)
    ) {
      return await proceed(e);
    }
    return await proceed({
      ...e,
      blocks: withInboxReminder(
        isList(e.blocks) ? e.blocks : [],
        inboxToolName
      ),
    });
  });

  on("session.end", async ($: Engine, e: HookEvent, proceed: Proceed) => {
    // Stop delivering for the session that ended; its open reviews stay in
    // the store and reattach if it is resumed.
    mod?.dispose();
    return await proceed(e);
  });

  // Matched by name: an unmatched hook makes the engine credit Plannotator on every plugin's command answer.
  on(
    "command.run",
    { command: Object.keys(COMMANDS) },
    async ($: Engine, e: HookEvent, proceed: Proceed) => {
      const name = textOf(e.command);
      if (!allowed || !isModCommand(name)) {
        return await proceed(e);
      }
      const instance = await currentMod($);
      if (!instance) {
        return await proceed(e);
      }
      const spec = COMMANDS[name];
      const text = await instance.runCommand(spec.kind, textOf(e.args));
      return { text };
    }
  );

  on("tool.call", async ($: Engine, e: HookEvent, proceed: Proceed) => {
    // Our own tools are answered here: no other hook or core runs for them.
    if (allowed && hasText(toolName) && e.tool === toolName) {
      return await answerPlannotatorTool($, e);
    }
    if (allowed && hasText(inboxToolName) && e.tool === inboxToolName) {
      return await answerInboxTool($, e);
    }
    // Claude running `plannotator annotate|review|last` in Bash on the main
    // loop: the same launch and result as the tool (take-over.ts); anything
    // the tool cannot represent, and every subagent's command, runs as written.
    if (allowed && e.tool === SHELL_TOOL) {
      const input = shellTakeOver(e.command, hasText(e.agentId));
      if (!input) {
        return await proceed(e);
      }
      const instance = await currentMod($);
      if (!instance) {
        return await proceed(e);
      }
      return await answerShellCall(instance, input);
    }
    // Only the main loop's ExitPlanMode: a subagent's keeps the classic flow.
    if (!allowed || e.tool !== PLAN_TOOL || hasText(e.agentId)) {
      return await proceed(e);
    }
    const instance = await currentMod($);
    if (!instance) {
      return await proceed(e);
    }
    const answer = await instance.onPlanCall({
      tool_use_id: textOf(e.tool_use_id),
      plan: e.plan,
      planFilePath: e.planFilePath,
    });
    if ("deny" in answer) {
      return { deny: answer.deny };
    }
    try {
      return await proceed(e);
    } finally {
      instance.onPlanCallSettled(textOf(e.tool_use_id));
    }
  });

  on(
    "classic.PermissionRequest",
    async ($: Engine, e: HookEvent, proceed: Proceed) => {
      const instance = mod;
      // A subagent's ExitPlanMode keeps the classic hook (its tool.call was not ours).
      if (
        !instance ||
        instance.isDisposed ||
        e.tool_name !== PLAN_TOOL ||
        hasText(e.agent_id)
      ) {
        return await proceed(e);
      }
      const decision = instance.onPlanPermission(
        typeof e.tool_use_id === "string" ? e.tool_use_id : undefined,
        e.tool_input
      );
      // Answered here, without proceed(e): the plugin's own classic command hook
      // below never runs for this call, so it cannot open a second review.
      return decision ? { decision } : await proceed(e);
    }
  );

  on("prompt.submit", async ($: Engine, e: HookEvent, proceed: Proceed) => {
    const instance = allowed ? mod : null;
    // A prompt typed (or delivered) while a turn ran carries that turn's id:
    // when the turn is a question's and a person sent it, the rest of the turn
    // answers this prompt instead (turns.ts, take-over). Streaming stops HERE,
    // before the hooks beneath run, so a slow one cannot let the next step
    // through; it resumes if one of them drops the prompt.
    if (!instance || instance.isDisposed) {
      return await proceed(e);
    }
    const ref = promptRefOf(e);
    instance.onPromptSubmitting(ref);
    let result: unknown;
    try {
      result = await proceed(e);
    } catch (error) {
      instance.onPromptDropped(ref);
      throw error;
    }
    if (instance.isDisposed) {
      return result;
    }
    if (isRecord(result) && typeof result.text === "string") {
      // Every prompt seen here is someone else's (the engine skips our hooks
      // for prompts our own code submitted): its turn is never a question's.
      instance.onPromptEntered({ ...ref, text: result.text });
    } else {
      instance.onPromptDropped(ref);
    }
    return result;
  });

  on("turn.start", async ($: Engine, e: HookEvent, proceed: Proceed) => {
    if (allowed && typeof e.turnId === "string") {
      const instance = await currentMod($).catch(() => null);
      if (instance) {
        await instance.onTurnStart(e.turnId, textOf(e.text));
      }
    }
    return await proceed(e);
  });

  on(
    "turn.step",
    async function* step($: Engine, e: HookEvent, proceed: StepProceed) {
      const instance = allowed ? mod : null;
      const turnId = textOf(e.turnId);
      if (!instance || !instance.turns.ownsTurn(turnId)) {
        return yield* proceed(e);
      }
      // A question's turn that someone else's prompt entered settles here: this
      // request carries their prompt, so nothing it says is the question's answer.
      instance.onTurnStep(turnId);
      if (!instance.turns.ownsTurn(turnId)) {
        return yield* proceed(e);
      }
      const stream = proceed(e);
      let returned: unknown;
      const chunks: AsyncIterable<unknown> = {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            const result = await stream.next();
            if (result.done === true) {
              returned = result.value;
            }
            return result;
          },
        }),
      };
      for await (const chunk of chunks) {
        noteStepChunk(instance, turnId, chunk);
        yield chunk;
      }
      return returned;
    }
  );

  on("turn.complete", async ($: Engine, e: HookEvent, proceed: Proceed) => {
    if (
      allowed &&
      mod &&
      !mod.isDisposed &&
      !hasText(e.agentId) &&
      typeof e.turnId === "string"
    ) {
      mod.onTurnComplete(e.turnId, textOf(e.answer), e.isAborted === true);
    }
    return await proceed(e);
  });
};
