/**
 * `plannotator inbox` as real processes: `--background` starts a detached
 * Inbox (no browser), the registry tells running from stopped (a dead pid, a
 * port answering for another Inbox, a live pid with no answer), a restart
 * takes the last port and rotates the token, `plannotator inbox mcp` is driven
 * by the official MCP SDK's stdio client and starts a stopped Inbox itself, a
 * person's `plannotator inbox` opens the browser, and uninstall --purge stops
 * a running Inbox before deleting its data. Every process gets a temp HOME and
 * data dir.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { startInboxServer } from "@plannotator/server/inbox";
import { INBOX_MCP_TOOLS } from "@plannotator/server/inbox-mcp";
import { runPlannotatorUninstall } from "@plannotator/server/uninstall";
import {
  INBOX_MAX_REQUEST_BYTES,
  INBOX_BRIDGE_POLL_PATH,
  parseInboxBridgeCommands,
} from "@plannotator/shared/inbox/connection";
import {
  inboxStatus,
  isPidAlive,
  readInboxRegistry,
  writeInboxRegistry,
} from "@plannotator/shared/inbox/registry";

import { GUIDE_BRIEF_EXAMPLE } from "../../../packages/server/inbox-guides";
import {
  removeStubbedHtml,
  stubHookDistHtml,
} from "../../../tests/helpers/hook-dist-stub";
import {
  inboxEntryOf,
  mustSignalInbox,
  signalProvenInbox,
  stopProvenInboxes,
} from "../../../tests/helpers/inbox-process";
import type { InboxEntry } from "../../../tests/helpers/inbox-process";
import {
  OPENCODE_INBOX_AGENT_NAME,
  OPENCODE_INBOX_HOST,
} from "../../opencode-plugin/inbox";
import { INBOX_AGENT_NAME, INBOX_HOST } from "../hooks/mod/inbox";
import { inOrder } from "../hooks/mod/values";
import {
  at,
  holdsWithin,
  listOf,
  namesIn,
  parseRecord,
  recordFrom,
  recordOf,
  rejectionMessage,
  required,
  textOf,
} from "../testing/helpers";
import {
  fillInboxToolArguments,
  inboxHostSessionFromEnv,
  INBOX_SESSION_HOST_NAMES,
  runInboxMcpShim,
} from "./inbox-mcp-shim";

const entry = nodePath.resolve(import.meta.dir, "index.ts");
const roots: string[] = [];
let stubs: string[] = [];
/** Each Inbox a test started, with its sandbox: killed after only when still provably that Inbox. */
const started: { entry: InboxEntry; root: string }[] = [];
const cleanups: (() => void | Promise<void>)[] = [];

beforeAll(() => {
  // The CLI imports the built HTML; these tests never read the pages.
  stubs = stubHookDistHtml();
});
afterAll(() => {
  removeStubbedHtml(stubs);
});
afterEach(async () => {
  await inOrder(cleanups.splice(0), async (cleanup) => {
    await cleanup();
  });
  await stopProvenInboxes(started.splice(0), { signal: "SIGKILL" });
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Sandbox {
  root: string;
  home: string;
  dataDir: string;
  browserMarker: string;
  env: Record<string, string>;
}

/** Remember the Inbox the sandbox's registry names now, for the teardown. */
const track = (box: Sandbox): void => {
  const running = inboxEntryOf(box.dataDir);
  if (running) {
    started.push({ entry: running, root: box.root });
  }
};

const sandbox = (): Sandbox => {
  const root = realpathSync(
    mkdtempSync(nodePath.join(tmpdir(), "plannotator-inbox-cli-"))
  );
  roots.push(root);
  const home = nodePath.join(root, "home");
  const dataDir = nodePath.join(home, ".plannotator");
  mkdirSync(home, { recursive: true });
  const browserMarker = nodePath.join(root, "browser-opened");
  const browser = nodePath.join(root, "fake-browser.sh");
  writeFileSync(browser, `#!/bin/sh\necho "$1" >> '${browserMarker}'\n`);
  chmodSync(browser, 0o755);
  return {
    root,
    home,
    dataDir,
    browserMarker,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      TMPDIR: tmpdir(),
      PLANNOTATOR_DATA_DIR: dataDir,
      // Both are ignored by the Inbox: local only, never 19432.
      PLANNOTATOR_REMOTE: "1",
      PLANNOTATOR_PORT: "19432",
      PLANNOTATOR_BROWSER: browser,
      BROWSER: browser,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      // A person's `plannotator inbox` runs the agents' own CLIs from PATH;
      // these tests never do (inbox-connect-cli.test.ts proves it with fakes).
      PLANNOTATOR_INBOX_CONNECT: "0",
    },
  };
};

const gitProject = (box: Sandbox): string => {
  const dir = nodePath.join(box.root, "projects", "billing");
  mkdirSync(nodePath.join(dir, "worker"), { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir, env: box.env });
  return dir;
};

const cli = async (
  box: Sandbox,
  args: string[],
  cwd = box.root
): Promise<{ code: number; stdout: string; stderr: string; pid: number }> => {
  const proc = Bun.spawn([process.execPath, "run", entry, ...args], {
    cwd,
    env: box.env,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr, pid: proc.pid };
};

const background = async (box: Sandbox) => {
  const result = await cli(box, ["inbox", "--background"]);
  const registry = readInboxRegistry(box.dataDir);
  track(box);
  return { ...result, registry };
};

/** Starts the sandbox's Inbox and answers what its registry says. */
const startInbox = async (box: Sandbox) => {
  const { registry } = await background(box);
  return required(registry);
};

const registryOf = (box: Sandbox) => required(readInboxRegistry(box.dataDir));

const waitDead = async (pid: number): Promise<void> => {
  await holdsWithin(() => !isPidAlive(pid), 5000);
};

const closing = (client: Client) => async (): Promise<void> => {
  await client.close();
};

/** What a tool call answers, as its structured content. */
const toolAnswer = async (
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
  timeout = 60_000
): Promise<Record<string, unknown>> => {
  const result = await client.callTool({ name, arguments: args }, { timeout });
  expect(result.isError).not.toBe(true);
  return recordOf(result.structuredContent);
};

const sendMessage = async (
  client: Client,
  args: Record<string, unknown>,
  timeout?: number
): Promise<{ messageId: string; threadId: string; root: unknown }> => {
  const sent = await toolAnswer(client, "send_message", args, timeout);
  return {
    messageId: textOf(sent.message_id),
    threadId: textOf(sent.thread_id),
    root: at(sent, "project", "root"),
  };
};

/** The threads the client's own session sent in. */
const ownThreadIds = async (client: Client): Promise<unknown[]> => {
  const { threads } = await toolAnswer(client, "read_thread");
  return listOf(threads).map((item) => at(item, "thread_id"));
};

/** One message of a thread, as the window reads it. */
const messageAt = async (
  port: number,
  threadId: string,
  index: number
): Promise<unknown> => {
  const answer = await recordFrom(
    await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${threadId}`)
  );
  return at(answer, "thread", "messages", index);
};

describe("plannotator inbox --background", () => {
  test("starts a detached, loopback-only Inbox without a browser and without a sessions/ entry", async () => {
    const box = sandbox();
    const first = await background(box);
    expect(first.code).toBe(0);
    const registry = required(first.registry);
    expect(first.stdout.trim()).toBe(registry.url);
    expect(registry.port).not.toBe(19_432);
    expect(registry.pid).not.toBe(first.pid);
    // The starter has exited; the Inbox it started lives on.
    expect(isPidAlive(registry.pid)).toBe(true);
    expect(await inboxStatus(box.dataDir)).toMatchObject({
      state: "running",
    });
    const health = await recordFrom(
      await fetch(`http://127.0.0.1:${registry.port}/api/inbox/health`)
    );
    expect(health).toMatchObject({
      app: "plannotator-inbox",
      pid: registry.pid,
      serverSession: registry.serverSession,
    });
    expect(existsSync(box.browserMarker)).toBe(false);
    const sessions = nodePath.join(box.dataDir, "sessions");
    expect(existsSync(sessions) ? readdirSync(sessions) : []).toEqual([]);

    // A second start finds it and starts nothing.
    const second = await background(box);
    expect(second.code).toBe(0);
    expect(second.stdout.trim()).toBe(registry.url);
    expect(required(second.registry).pid).toBe(registry.pid);
    expect(required(second.registry).token).toBe(registry.token);
  }, 60_000);

  test("two starters at once make one Inbox", async () => {
    const box = sandbox();
    const [a, b] = await Promise.all([background(box), background(box)]);
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(a.stdout.trim()).toBe(b.stdout.trim());
    const live = registryOf(box);
    expect(isPidAlive(live.pid)).toBe(true);
    // Every detached Inbox writes its ready line to inbox/inbox.log: one start, one line.
    const log = readFileSync(
      nodePath.join(box.dataDir, "inbox", "inbox.log"),
      "utf-8"
    );
    expect(
      log.split("\n").filter((line) => line.startsWith("Plannotator Inbox: "))
    ).toEqual([`Plannotator Inbox: ${live.url}`]);
  }, 60_000);

  test("a killed Inbox reads as stopped; the next start takes the last port and rotates token and serverSession", async () => {
    const box = sandbox();
    const first = await startInbox(box);
    await mustSignalInbox(first, box.root, "SIGKILL");
    await waitDead(first.pid);
    const stopped = await inboxStatus(box.dataDir);
    expect(stopped).toMatchObject({ state: "stopped", reason: "dead_pid" });
    // The registry stays after exit, so agents still find the Inbox.
    expect(registryOf(box).pid).toBe(first.pid);

    const restarted = await background(box);
    expect(restarted.code).toBe(0);
    const second = required(restarted.registry);
    expect(second.pid).not.toBe(first.pid);
    expect(second.port).toBe(first.port);
    expect(second.token).not.toBe(first.token);
    expect(second.serverSession).not.toBe(first.serverSession);
  }, 60_000);

  test("a port answering for a different Inbox reads as stopped; the restart moves to a new port", async () => {
    const box = sandbox();
    const first = await startInbox(box);
    await mustSignalInbox(first, box.root, "SIGKILL");
    await waitDead(first.pid);
    // Another Inbox (another data dir) now holds that port.
    const otherDir = nodePath.join(box.root, "other-data");
    writeInboxRegistry(otherDir, {
      ...first,
      pid: 1,
      serverSession: "x".repeat(32),
    });
    const other = await startInboxServer({ dataDir: otherDir });
    cleanups.push(() => {
      other.stop();
    });
    expect(other.port).toBe(first.port);
    expect(await inboxStatus(box.dataDir)).toMatchObject({
      state: "stopped",
      reason: "other_session",
    });

    const restarted = await background(box);
    expect(restarted.code).toBe(0);
    expect(required(restarted.registry).port).not.toBe(first.port);
    expect(required(restarted.registry).serverSession).not.toBe(
      other.serverSession
    );
  }, 60_000);

  test("a busy Inbox (paused: the port takes the request, no answer) is waited for, never replaced by a second writer", async () => {
    const box = sandbox();
    const first = await startInbox(box);
    await mustSignalInbox(first, box.root, "SIGSTOP");
    let resumed = false;
    try {
      expect(await inboxStatus(box.dataDir, 500)).toMatchObject({
        state: "busy",
      });
      const starting = background(box);
      await Bun.sleep(3000);
      await mustSignalInbox(first, box.root, "SIGCONT");
      resumed = true;
      const again = await starting;
      expect(again.code).toBe(0);
      expect(again.stdout.trim()).toBe(first.url);
      expect(required(again.registry).pid).toBe(first.pid);
      expect(required(again.registry).token).toBe(first.token);
      // One Inbox ever started on this store: one ready line in its log.
      const log = readFileSync(
        nodePath.join(box.dataDir, "inbox", "inbox.log"),
        "utf-8"
      );
      expect(
        log.split("\n").filter((line) => line.startsWith("Plannotator Inbox: "))
      ).toHaveLength(1);
    } finally {
      if (!resumed) {
        await signalProvenInbox(first, box.root, "SIGCONT");
      }
    }
  }, 60_000);

  test("a live pid with nothing on the port reads as stopped", async () => {
    const box = sandbox();
    const probe = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(""),
    });
    const deadPort = required(probe.port);
    await probe.stop(true);
    writeInboxRegistry(box.dataDir, {
      v: 1,
      pid: process.pid,
      port: deadPort,
      url: `http://localhost:${deadPort}/`,
      version: "dev",
      token: "t".repeat(64),
      serverSession: "s".repeat(32),
      startedAt: new Date().toISOString(),
    });
    expect(await inboxStatus(box.dataDir)).toMatchObject({
      state: "stopped",
      reason: "no_answer",
    });
    const next = await background(box);
    expect(next.code).toBe(0);
    expect(required(next.registry).pid).not.toBe(process.pid);
  }, 60_000);
});

describe("plannotator inbox mcp (the stdio shim)", () => {
  test("starts a stopped Inbox with no browser tab, fills project_path and the session, and carries the answer back", async () => {
    const box = sandbox();
    const project = gitProject(box);
    // An Inbox ran here once and stopped: the registry is stale.
    const old = await startInbox(box);
    await mustSignalInbox(old, box.root, "SIGKILL");
    await waitDead(old.pid);

    const client = new Client({ name: "shim-test", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["run", entry, "inbox", "mcp"],
      cwd: nodePath.join(project, "worker"),
      env: box.env,
      stderr: "pipe",
    });
    await client.connect(transport);
    cleanups.push(closing(client));

    const registry = registryOf(box);
    track(box);
    expect(registry.pid).not.toBe(old.pid);
    expect(await inboxStatus(box.dataDir)).toMatchObject({
      state: "running",
    });
    expect(existsSync(box.browserMarker)).toBe(false);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual(
      INBOX_MCP_TOOLS.toSorted()
    );
    const sent = await sendMessage(client, {
      body: ":::question\nShip the worker today?\n\n- [ ] Yes\n- [ ] No\n\nRecommended: Yes\n:::",
      idempotency_key: "ship-1",
    });
    // The shim filled project_path from its working folder: the repository.
    expect(sent.root).toBe(project);

    // The thread is the shim session's own: asked_by "me" finds it.
    const mine = await ownThreadIds(client);
    expect(mine).toEqual([sent.threadId]);

    // The person answers in the window's API (picked, then Send).
    const base = `http://127.0.0.1:${registry.port}`;
    const asked = await messageAt(registry.port, sent.threadId, 0);
    const question = recordOf(at(asked, "questions", 0));
    expect(question.asked_by_agent_id).toMatch(/^ses_[0-9A-Z]{26}$/u);
    const waiting = client.callTool({
      name: "wait_for_reply",
      arguments: { thread_id: sent.threadId, timeout_seconds: 30 },
    });
    const answer = {
      v: 1,
      key: question.key,
      kind: question.kind,
      prompt: question.prompt,
      selected: ["Yes"],
    };
    const pick = await fetch(
      `${base}/api/inbox/messages/${sent.messageId}/picks`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questions: [{ key: question.key, revision: 0, answer }],
        }),
      }
    );
    expect(pick.status).toBe(200);
    const send = await fetch(
      `${base}/api/inbox/messages/${sent.messageId}/reply`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: "send-1",
          questions: [{ key: question.key, revision: 1 }],
        }),
      }
    );
    expect(send.status).toBe(200);
    const { structuredContent: reply } = await waiting;
    expect(at(reply, "status")).toBe("replied");
    expect(at(reply, "reply", "body")).toContain(
      "Answer: Yes (your recommendation)"
    );

    // submit_guide is routed like send_message: no project_path, and it lands in the same project
    // and session (an MCP-only agent has no other way to name them).
    const guide = await toolAnswer(client, "submit_guide", {
      ...GUIDE_BRIEF_EXAMPLE,
      idempotency_key: "guide-1",
    });
    expect(at(guide, "project", "root")).toBe(project);
    const mineNow = await ownThreadIds(client);
    expect(mineNow).toContain(guide.thread_id);
  }, 90_000);
});

const CLAUDE_SESSION = "0f3c2a51-7d4e-4b8a-9e21-5c6d7e8f9a0b";

const shim = async (
  box: Sandbox,
  cwd: string,
  extraEnv: Record<string, string>
): Promise<Client> => {
  const client = new Client({ name: "shim-session", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["run", entry, "inbox", "mcp"],
      cwd,
      env: { ...box.env, ...extraEnv },
      stderr: "pipe",
    })
  );
  cleanups.push(closing(client));
  return client;
};

const author = async (
  port: number,
  threadId: string,
  index: number
): Promise<Record<string, unknown>> =>
  recordOf(at(await messageAt(port, threadId, index), "author"));

describe("plannotator inbox mcp inside an agent session", () => {
  test("the names it fills are the ones each host's own plannotator_inbox tool sends", () => {
    expect(INBOX_SESSION_HOST_NAMES[INBOX_HOST]).toBe(INBOX_AGENT_NAME);
    expect(INBOX_SESSION_HOST_NAMES[OPENCODE_INBOX_HOST]).toBe(
      OPENCODE_INBOX_AGENT_NAME
    );
    // Pi's constants, read from source: apps/pi-extension/inbox.ts imports its generated/ folder, which exists only after vendor.sh.
    const piSource = readFileSync(
      nodePath.resolve(import.meta.dir, "../../pi-extension/inbox.ts"),
      "utf-8"
    );
    const [piHost] = namesIn(
      piSource,
      /export const PI_INBOX_HOST = "(?<name>[^"]+)";/gu
    );
    const [piName] = namesIn(
      piSource,
      /export const PI_INBOX_AGENT_NAME = "(?<name>[^"]+)";/gu
    );
    expect(piHost).toBe("pi");
    expect(piName).toBeDefined();
    expect(INBOX_SESSION_HOST_NAMES[required(piHost)]).toBe(piName);
    expect(Object.keys(INBOX_SESSION_HOST_NAMES).toSorted()).toEqual([
      "claude-code",
      "opencode",
      "pi",
    ]);
  });

  test("the session tag is read strictly; anything malformed is ignored", () => {
    expect(
      inboxHostSessionFromEnv({
        PLANNOTATOR_SESSION_TAG: `claude-code:${CLAUDE_SESSION}`,
      })
    ).toEqual({
      host: "claude-code",
      session: CLAUDE_SESSION,
      name: "Claude Code",
    });
    expect(
      inboxHostSessionFromEnv({ PLANNOTATOR_SESSION_TAG: "opencode:ses_01ABC" })
    ).toEqual({ host: "opencode", session: "ses_01ABC", name: "OpenCode" });
    expect(
      inboxHostSessionFromEnv({
        PI_SESSION_ID: "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b",
      })
    ).toEqual({
      host: "pi",
      session: "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b",
      name: "Pi",
    });
    // The Plannotator tag wins over Pi's own variable.
    expect(
      inboxHostSessionFromEnv({
        PLANNOTATOR_SESSION_TAG: `claude-code:${CLAUDE_SESSION}`,
        PI_SESSION_ID: "abc",
      })?.host
    ).toBe("claude-code");
    for (const tag of [
      "",
      "claude-code",
      "claude-code:",
      ":abc",
      "codex:abc",
      "Claude-Code:abc",
      "claude-code:a b",
      "claude-code:../x",
      "claude-code:a/b",
      "claude-code:-abc",
      "claude-code:abc\n",
      "claude-code:a:b",
      `claude-code:${"a".repeat(129)}`,
      "__proto__:abc",
      "constructor:abc",
      "toString:abc",
    ]) {
      expect(
        inboxHostSessionFromEnv({ PLANNOTATOR_SESSION_TAG: tag })
      ).toBeNull();
    }
    expect(inboxHostSessionFromEnv({ PI_SESSION_ID: "" })).toBeNull();
    expect(inboxHostSessionFromEnv({ PI_SESSION_ID: "a;b" })).toBeNull();
    expect(inboxHostSessionFromEnv({})).toBeNull();
  });

  test("host and name are filled only on the tools that record an author, and only when the agent left them out", () => {
    const hostSession = {
      host: "claude-code",
      session: CLAUDE_SESSION,
      name: "Claude Code",
    };
    const call = (name: string, args: Record<string, unknown>) =>
      recordOf(
        at(
          fillInboxToolArguments(
            {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: args },
            },
            "/work",
            "ses_OWN",
            hostSession
          ),
          "params",
          "arguments"
        )
      );
    expect(call("send_message", { body: "hi" })).toEqual({
      body: "hi",
      project_path: "/work",
      agent_session: CLAUDE_SESSION,
      agent_host: "claude-code",
      agent_name: "Claude Code",
    });
    // read_thread and wait_for_reply have strict schemas without agent_host.
    expect(call("read_thread", {})).toEqual({
      project_path: "/work",
      agent_session: CLAUDE_SESSION,
    });
    expect(call("wait_for_reply", {})).toEqual({
      project_path: "/work",
      agent_session: CLAUDE_SESSION,
    });
    // The agent's own choices stand.
    expect(call("send_message", { body: "hi", agent_session: "mine" })).toEqual(
      { body: "hi", project_path: "/work", agent_session: "mine" }
    );
    // An agent that names another host is not this session: it gets the shim's own id, so a reply to it never wakes the session.
    expect(call("send_message", { body: "hi", agent_host: "codex" })).toEqual({
      body: "hi",
      project_path: "/work",
      agent_session: "ses_OWN",
      agent_host: "codex",
    });
    expect(
      call("send_message", { body: "hi", agent_host: "claude-code" })
    ).toEqual({
      body: "hi",
      project_path: "/work",
      agent_session: CLAUDE_SESSION,
      agent_host: "claude-code",
      agent_name: "Claude Code",
    });
    expect(call("read_thread", { agent_host: "codex" })).toEqual({
      project_path: "/work",
      agent_session: "ses_OWN",
      agent_host: "codex",
    });
    // Without a host session, the shim's own id.
    expect(
      at(
        fillInboxToolArguments(
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "send_message", arguments: { body: "hi" } },
          },
          "/work",
          "ses_OWN",
          null
        ),
        "params",
        "arguments"
      )
    ).toEqual({ body: "hi", project_path: "/work", agent_session: "ses_OWN" });
    expect(
      call("send_message", { body: "hi", agent_name: "Helper" })
    ).toMatchObject({ agent_host: "claude-code", agent_name: "Helper" });
  });

  test("a command a Claude Code session runs sends as that session: the tool's author, its thread, and the reply wakes it", async () => {
    const box = sandbox();
    const project = gitProject(box);
    const registry = await startInbox(box);
    const tag = { PLANNOTATOR_SESSION_TAG: `claude-code:${CLAUDE_SESSION}` };

    const first = await shim(box, project, tag);
    const sent = await sendMessage(first, {
      body: "Ship the worker today?",
      idempotency_key: "tag-1",
    });
    expect(await author(registry.port, sent.threadId, 0)).toEqual({
      kind: "agent",
      host: "claude-code",
      session: CLAUDE_SESSION,
      name: "Claude Code",
    });

    // The mod's plannotator_inbox tool fills exactly these (apps/hook/hooks/mod/inbox.ts): its message joins the
    // same default thread with a byte-identical author, so the store reads both as one session.
    const viaTool = await fetch(`http://127.0.0.1:${registry.port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "send_message",
          arguments: {
            body: "From the tool.",
            project_path: project,
            agent_session: CLAUDE_SESSION,
            agent_host: INBOX_HOST,
            agent_name: INBOX_AGENT_NAME,
          },
        },
      }),
    });
    expect(viaTool.status).toBe(200);
    expect(await viaTool.text()).toContain(sent.threadId);

    // A second process with the same tag (another command of the same session) joins the same thread.
    const second = await shim(box, nodePath.join(project, "worker"), tag);
    const again = await sendMessage(second, {
      body: "And the migration?",
      idempotency_key: "tag-2",
    });
    expect(again.threadId).toBe(sent.threadId);
    const authors = await Promise.all(
      [0, 1, 2].map(async (i) => await author(registry.port, sent.threadId, i))
    );
    expect(authors[1]).toEqual(authors[0]);
    expect(authors[2]).toEqual(authors[0]);
    const mine = await ownThreadIds(second);
    expect(mine).toEqual([sent.threadId]);

    // The person replies; the session's wake (the bridge poll for that session id) gets it, another session's does not.
    const reply = await fetch(
      `http://127.0.0.1:${registry.port}/api/inbox/messages/${again.messageId}/reply`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: "person-1",
          words: "Ship it.",
        }),
      }
    );
    expect(reply.status).toBe(200);
    const replyId = at(await reply.json(), "reply", "id");
    const poll = async (session: string) => {
      const response = await fetch(
        `http://127.0.0.1:${registry.port}${INBOX_BRIDGE_POLL_PATH}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${registry.token}`,
          },
          body: JSON.stringify({ session, host: "claude-code", waitMs: 0 }),
        }
      );
      expect(response.status).toBe(200);
      return parseInboxBridgeCommands(await response.text());
    };
    const commands = await poll(CLAUDE_SESSION);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      type: "reply",
      id: replyId,
      reply_to: again.messageId,
      thread_id: sent.threadId,
    });
    expect(await poll("another-session")).toEqual([]);
  }, 90_000);

  test("an explicit agent_session wins; a malformed tag is ignored (one fresh id per process); Pi's PI_SESSION_ID is that session", async () => {
    const box = sandbox();
    const project = gitProject(box);
    const registry = await startInbox(box);

    const tagged = await shim(box, project, {
      PLANNOTATOR_SESSION_TAG: `claude-code:${CLAUDE_SESSION}`,
    });
    const explicit = await sendMessage(tagged, {
      body: "Mine.",
      agent_session: "my-own-session",
      idempotency_key: "own-1",
    });
    expect(await author(registry.port, explicit.threadId, 0)).toEqual({
      kind: "agent",
      host: null,
      session: "my-own-session",
      name: null,
    });

    const malformed = await shim(box, project, {
      PLANNOTATOR_SESSION_TAG: "claude-code:../../etc",
    });
    const fresh = await sendMessage(malformed, {
      body: "Who am I?",
      idempotency_key: "bad-1",
    });
    const freshAuthor = await author(registry.port, fresh.threadId, 0);
    expect(freshAuthor.session).toMatch(/^ses_[0-9A-Z]{26}$/u);
    expect(freshAuthor.host).toBeNull();
    expect(fresh.threadId).not.toBe(explicit.threadId);

    const piSession = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
    const pi = await shim(box, project, { PI_SESSION_ID: piSession });
    const fromPi = await sendMessage(pi, {
      body: "From Pi's bash.",
      idempotency_key: "pi-1",
    });
    expect(await author(registry.port, fromPi.threadId, 0)).toEqual({
      kind: "agent",
      host: "pi",
      session: piSession,
      name: "Pi",
    });
  }, 90_000);
});

describe("plannotator inbox mcp: large messages", () => {
  test("a send_message past 4 MiB through the stdio shim lands whole, quickly", async () => {
    const box = sandbox();
    const project = gitProject(box);
    const client = new Client({ name: "shim-large", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["run", entry, "inbox", "mcp"],
      cwd: project,
      env: box.env,
      stderr: "pipe",
    });
    await client.connect(transport);
    cleanups.push(closing(client));
    const registry = registryOf(box);
    track(box);

    // Past 4 MiB (the MCP SDK's default request bound), with multi-byte text so
    // stdin chunks split characters.
    const line = "The worker drains the queue — résumé ✓ 测试\n";
    const body = line.repeat(
      Math.ceil((4 * 1024 * 1024) / Buffer.byteLength(line)) + 1
    );
    expect(Buffer.byteLength(body)).toBeGreaterThan(4 * 1024 * 1024);
    const { threadId } = await sendMessage(
      client,
      { body, idempotency_key: "large-1" },
      30_000
    );
    const landed = await messageAt(registry.port, threadId, 0);
    expect(at(landed, "body")).toBe(body);
  }, 90_000);

  test("a message over the Inbox's request bound is refused at once, with an error naming the bound", async () => {
    const box = sandbox();
    const project = gitProject(box);
    const client = new Client({ name: "shim-too-large", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["run", entry, "inbox", "mcp"],
      cwd: project,
      env: box.env,
      stderr: "pipe",
    });
    await client.connect(transport);
    cleanups.push(closing(client));
    track(box);

    const calledAt = Date.now();
    const refused = await rejectionMessage(
      client.callTool(
        {
          name: "send_message",
          arguments: {
            body: "x".repeat(INBOX_MAX_REQUEST_BYTES),
            idempotency_key: "huge-1",
          },
        },
        { timeout: 30_000 }
      )
    );
    expect(refused).toContain(`at most ${INBOX_MAX_REQUEST_BYTES} bytes`);
    expect(Date.now() - calledAt).toBeLessThan(20_000);
    // The shim is still serving.
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
  }, 90_000);

  test("an HTTP refusal from the Inbox answers the request that caused it, never with id null", async () => {
    // The MCP SDK's own refusals (413, 400, 406) carry `id: null`; Bun's 413 has no body at all.
    const answers = [
      () =>
        Response.json(
          {
            jsonrpc: "2.0",
            error: {
              code: -32_000,
              message:
                "Payload Too Large: Request body must not exceed 4194304 bytes",
            },
            id: null,
          },
          { status: 413 }
        ),
      () => new Response(null, { status: 413 }),
    ];
    await inOrder(answers, async (answer) => {
      const fake = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
      cleanups.push(async () => {
        await fake.stop(true);
      });
      const lines: string[] = [];
      const request = JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "send_message", arguments: { body: "hi" } },
      });
      await runInboxMcpShim({
        dataDir: sandbox().dataDir,
        cwd: tmpdir(),
        ensureRunning: async () =>
          await Promise.resolve({
            v: 1,
            pid: process.pid,
            port: required(fake.port),
            url: "",
            version: "test",
            token: "t",
            serverSession: "s",
            startedAt: "",
          }),
        input: new Blob([`${request}\n`]).stream(),
        write: (line) => {
          lines.push(line);
        },
      });
      expect(lines).toHaveLength(1);
      const reply = parseRecord(required(lines[0]));
      expect(reply.id).toBe(7);
      expect(textOf(at(reply, "error", "message"))).toMatch(
        /Payload Too Large|at most \d+ bytes/u
      );
    });
  });
});

describe("plannotator inbox (a person)", () => {
  test("opens the browser on the Inbox it starts, and on the one already running", async () => {
    const box = sandbox();
    const proc = Bun.spawn([process.execPath, "run", entry, "inbox"], {
      cwd: box.root,
      env: box.env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    cleanups.push(() => {
      proc.kill("SIGKILL");
    });
    await holdsWithin(() => existsSync(box.browserMarker), 20_000, 50);
    const registry = registryOf(box);
    expect(registry.pid).toBe(proc.pid);
    expect(readFileSync(box.browserMarker, "utf-8").trim()).toBe(registry.url);

    rmSync(box.browserMarker);
    const again = await cli(box, ["inbox"]);
    expect(again.code).toBe(0);
    expect(readFileSync(box.browserMarker, "utf-8").trim()).toBe(registry.url);
    expect(registryOf(box).pid).toBe(proc.pid);

    proc.kill("SIGTERM");
    expect(await proc.exited).toBe(143);
  }, 60_000);
});

describe("uninstall --purge and the Inbox", () => {
  test("--dry-run lists the inbox data and the running Inbox it would stop", async () => {
    const box = sandbox();
    const registry = await startInbox(box);
    const result = await cli(box, ["uninstall", "--purge", "--dry-run"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(nodePath.join(box.dataDir, "inbox"));
    expect(result.stdout).toContain(
      `Stop the running Plannotator Inbox (pid ${registry.pid})`
    );
    expect(isPidAlive(registry.pid)).toBe(true);
  }, 60_000);

  test("purge stops the running Inbox first, then removes inbox/", async () => {
    const box = sandbox();
    const registry = await startInbox(box);
    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      {
        platform: process.platform,
        homeDir: box.home,
        tempDir: tmpdir(),
        dataDir: box.dataDir,
        execPath: nodePath.join(box.root, "not-the-real-plannotator"),
        env: {},
        which: () => null,
        runCommand: async () =>
          await Promise.resolve({ exitCode: 0, timedOut: false }),
        scheduleWindowsSelfDelete: async () => await Promise.resolve(true),
      }
    );
    expect(result.errors).toEqual([]);
    expect(result.removed).toContain(
      `Stopped the running Plannotator Inbox (pid ${registry.pid})`
    );
    await waitDead(registry.pid);
    expect(isPidAlive(registry.pid)).toBe(false);
    expect(existsSync(nodePath.join(box.dataDir, "inbox"))).toBe(false);
  }, 60_000);
});
