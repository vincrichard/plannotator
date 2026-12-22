/**
 * The Claude Code connection to the Plannotator Inbox, proved against a REAL
 * Inbox: `plannotator inbox --background` under a temp data dir (the compiled
 * binary when PLANNOTATOR_INBOX_TEST_BINARY names one, as the Inbox e2e job
 * runs it; otherwise the CLI from source), the mod's own code on a Host of
 * real processes, HTTP and files (testing/claude-session.ts), and the
 * person's Send through the window's own route. No mocks.
 *
 * Set INBOX_PROOF_DIR to keep a transcript of each proof there.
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
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  inboxEntryOf,
  isAlive,
  mustSignalInbox,
  stopProvenInboxes,
} from "../../../../tests/helpers/inbox-process";
import {
  removeStubbedHtml,
  stubBuiltHtml,
} from "../../../../tests/helpers/inbox-world";
import {
  at,
  listOf,
  numberOf,
  parseRecord,
  readRecord,
  recordFrom,
  recordOf,
  required,
  textOf,
} from "../../testing/helpers";
import { INBOX_DISCOVER_TIMEOUT_MS, STORE_INBOX_TOOLS } from "./inbox";
import {
  inboxAgentTool,
  INBOX_MESSAGE_INSTRUCTION,
  INBOX_TOOL_ACTIONS,
  INBOX_WAKE_INSTRUCTION,
  inboxRedirectedLine,
  inboxWakeText,
  mcpAnswerOf,
} from "./inbox-contract";
import { ClaudeSession } from "./testing/claude-session";
import { hasText, inOrder, isRecord, untilAnswered } from "./values";

const cliEntry = nodePath.resolve(import.meta.dir, "../../server/index.ts");
const binary = process.env.PLANNOTATOR_INBOX_TEST_BINARY;
const proofDir = process.env.INBOX_PROOF_DIR;
let stubs: string[] = [];
const roots: string[] = [];
const sessions: ClaudeSession[] = [];

beforeAll(() => {
  // The CLI from source imports the built HTML; the Inbox never serves it.
  stubs = stubBuiltHtml();
});
afterAll(() => {
  removeStubbedHtml(stubs);
});
afterEach(async () => {
  for (const session of sessions.splice(0)) {
    session.quit();
  }
  await inOrder(roots.splice(0), async (root) => {
    // Only an Inbox proven to be the one this world started (tests/helpers/inbox-process.ts).
    const entry = inboxEntryOf(nodePath.join(root, "home", ".plannotator"));
    if (entry) {
      await stopProvenInboxes([{ entry, root }], { signal: "SIGKILL" });
    }
    rmSync(root, { recursive: true, force: true });
  });
});

interface World {
  root: string;
  dataDir: string;
  project: string;
  browserMarker: string;
  env: Record<string, string>;
  store: Map<string, unknown>;
  proof: (line: string) => void;
}

const world = (name: string): World => {
  const root = realpathSync(
    mkdtempSync(nodePath.join(tmpdir(), "plannotator-inbox-mod-"))
  );
  roots.push(root);
  const home = nodePath.join(root, "home");
  const dataDir = nodePath.join(home, ".plannotator");
  const project = nodePath.join(root, "refund-service");
  const bin = nodePath.join(root, "bin");
  mkdirSync(project, { recursive: true });
  mkdirSync(bin, { recursive: true });
  // `plannotator` on PATH, as the mod runs it.
  const plannotator = nodePath.join(bin, "plannotator");
  writeFileSync(
    plannotator,
    hasText(binary)
      ? `#!/bin/sh\nexec '${binary}' "$@"\n`
      : `#!/bin/sh\nexec '${process.execPath}' '${cliEntry}' "$@"\n`
  );
  chmodSync(plannotator, 0o755);
  const browserMarker = nodePath.join(root, "browser-opened");
  const browser = nodePath.join(root, "fake-browser.sh");
  writeFileSync(browser, `#!/bin/sh\necho "$1" >> '${browserMarker}'\n`);
  chmodSync(browser, 0o755);
  const proofFile = hasText(proofDir)
    ? nodePath.join(proofDir, `${name}.txt`)
    : null;
  if (proofFile !== null) {
    mkdirSync(nodePath.dirname(proofFile), { recursive: true });
    writeFileSync(
      proofFile,
      `# ${name}\n# Inbox: ${hasText(binary) ? `compiled binary ${binary}` : "CLI from source"}\n\n`
    );
  }
  return {
    root,
    dataDir,
    project,
    browserMarker,
    store: new Map(),
    env: {
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: home,
      TMPDIR: tmpdir(),
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_BROWSER: browser,
    },
    proof: (line) => {
      if (proofFile !== null) {
        appendFileSync(proofFile, `${line}\n`);
      }
    },
  };
};

interface Registry {
  pid: number;
  port: number;
  url: string;
  token: string;
}

const registry = (w: World): Registry => {
  const { pid, port, url, token } = readRecord(
    nodePath.join(w.dataDir, "inbox", "inbox.json")
  );
  return {
    pid: numberOf(pid),
    port: numberOf(port),
    url: textOf(url),
    token: textOf(token),
  };
};

const waitFor = async <T>(
  what: string,
  check: () =>
    | T
    | null
    | undefined
    | false
    | Promise<T | null | undefined | false>,
  timeoutMs = 20_000
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  return await untilAnswered(async () => {
    const value = await check();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(100);
    return null;
  });
};

/** SIGKILL the world's Inbox, once proven to be the one it started, and wait for it to die. */
const killInbox = async (w: World): Promise<number> => {
  const { pid } = await mustSignalInbox(
    inboxEntryOf(w.dataDir),
    w.root,
    "SIGKILL"
  );
  await waitFor("the Inbox to die", () => !isAlive(pid));
  return pid;
};

/** The person runs the Inbox once: `plannotator inbox --background` (no tab). */
const startInbox = (w: World): { pid: number; port: number; url: string } => {
  const run = Bun.spawnSync(
    [nodePath.join(w.root, "bin", "plannotator"), "inbox", "--background"],
    { env: w.env, cwd: w.root }
  );
  if (run.exitCode !== 0) {
    throw new Error(`inbox --background failed: ${run.stderr.toString()}`);
  }
  return registry(w);
};

const open = async (w: World, sessionId: string): Promise<ClaudeSession> => {
  const session = await ClaudeSession.start({
    env: w.env,
    cwd: w.project,
    store: w.store,
    sessionId,
    dataDir: w.dataDir,
  });
  sessions.push(session);
  return session;
};

interface ThreadMessage {
  id: string;
  body: string;
  author: Record<string, unknown>;
  delivery: Record<string, unknown> | null;
}

const messageFrom = (value: unknown): ThreadMessage => {
  const { id, body, author, delivery } = recordOf(value);
  return {
    id: textOf(id),
    body: textOf(body),
    author: recordOf(author),
    delivery: isRecord(delivery) ? delivery : null,
  };
};

interface Thread {
  subject: string;
  root: string;
  messages: ThreadMessage[];
}

const inboxUrl = (w: World, path: string): string =>
  `http://127.0.0.1:${registry(w).port}${path}`;

/** GET one of the window's JSON routes. */
const readInbox = async (
  w: World,
  path: string
): Promise<Record<string, unknown>> =>
  await recordFrom(await fetch(inboxUrl(w, path)));

const thread = async (w: World, threadId: string): Promise<Thread> => {
  const { thread: read } = await readInbox(w, `/api/inbox/threads/${threadId}`);
  const { subject, project, messages } = recordOf(read);
  return {
    subject: textOf(subject),
    root: textOf(at(project, "root")),
    messages: listOf(messages).map(messageFrom),
  };
};

/** The delivery record of one message, null until the session got it. */
const deliveryOf = async (
  w: World,
  threadId: string,
  messageId: string
): Promise<Record<string, unknown> | null> => {
  const { messages } = await thread(w, threadId);
  return messages.find((message) => message.id === messageId)?.delivery ?? null;
};

const liveSessions = async (w: World, threadId: string): Promise<unknown[]> => {
  const { sessions: live } = await readInbox(
    w,
    `/api/inbox/threads/${threadId}/sessions`
  );
  return listOf(live);
};

/** The session nonce the window echoes on every write. */
const serverSessionOf = async (w: World): Promise<string> => {
  const { serverSession } = await readInbox(w, "/api/inbox/health");
  return textOf(serverSession);
};

/** The window's own POST: same origin, JSON. */
const windowPosts = async (
  w: World,
  path: string,
  body: Record<string, unknown>
): Promise<Response> => {
  const { port } = registry(w);
  return await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: `http://127.0.0.1:${port}`,
    },
    body: JSON.stringify(body),
  });
};

/** The text of a tool answer; a refusal fails the test. */
const answered = (answer: { text: string } | { deny: string }): string => {
  if ("deny" in answer) {
    throw new Error(answer.deny);
  }
  return answer.text;
};

/** The structured part of a tool answer's text. */
const structured = (text: string): Record<string, unknown> =>
  parseRecord(text.slice(text.indexOf("{")));

const send = async (
  session: ClaudeSession,
  w: World,
  body: string
): Promise<{ message_id: string; thread_id: string }> => {
  const answer = await session.callInbox(
    { action: "send_message", body },
    w.project
  );
  const text = answered(answer);
  w.proof(
    `> plannotator_inbox send_message (session ${session.sessionId})\n${text}\n`
  );
  const sent = structured(text);
  return {
    message_id: textOf(sent.message_id),
    thread_id: textOf(sent.thread_id),
  };
};

/** The person's Send, through the route the window posts to. */
const personSends = async (
  w: World,
  messageId: string,
  words: string
): Promise<string> => {
  const response = await windowPosts(
    w,
    `/api/inbox/messages/${messageId}/reply`,
    {
      serverSession: await serverSessionOf(w),
      idempotency_key: `window-${messageId}-${words.length}`,
      words,
    }
  );
  expect(response.status).toBe(200);
  const { reply } = await recordFrom(response);
  w.proof(
    `> the person presses Send in the Inbox window on ${messageId}\n${textOf(at(reply, "body"))}\n`
  );
  return textOf(at(reply, "id"));
};

const QUESTION = [
  "The refund webhook retries forever on a 409.",
  "",
  ":::question",
  "What should the worker do on a Stripe 409?",
  "",
  "- [ ] Retry with the same idempotency key",
  "- [ ] Fail the job and alert",
  ":::",
].join("\n");

describe("Claude Code ↔ Plannotator Inbox (real Inbox, real processes)", () => {
  test("no registry: the tool from the bundled list, nothing polls or writes, and the first call starts the Inbox; once the Inbox ran, the tool carries exactly what its /mcp offers", async () => {
    const w = world("01-registry-and-tool-list");
    const silent = await open(w, "session-silent");
    // Before this computer ever ran the Inbox: the list bundled with the mod (pinned to a real Inbox by inbox-default-tools.test.ts).
    expect(silent.inboxTools?.map((tool) => tool.name)).toEqual([
      ...INBOX_TOOL_ACTIONS,
    ]);
    expect(silent.mod.inbox).not.toBeNull();
    await Bun.sleep(2500);
    expect(silent.host.fetches).toEqual([]);
    expect(
      existsSync(
        nodePath.join(w.dataDir, "claude-code-mod", "session-silent", "inbox")
      )
    ).toBe(false);
    expect(existsSync(nodePath.join(w.dataDir, "inbox"))).toBe(false);
    w.proof(
      "no inbox/inbox.json: plannotator_inbox from the bundled list, 0 HTTP requests and no files in 2.5 s"
    );

    // The first call starts the Inbox (plannotator inbox --background, no tab) and the message lands.
    const first = await send(silent, w, "Is the staging deploy green?");
    const landed = await thread(w, first.thread_id);
    expect(landed.messages[0]?.author).toMatchObject({
      host: "claude-code",
      session: "session-silent",
    });
    expect(existsSync(w.browserMarker)).toBe(false);
    // And from then on the wake polls this session's replies.
    await waitFor("the wake to poll the new Inbox", () =>
      silent.host.fetches.some((url) => url.endsWith("/api/inbox/bridge/poll"))
    );
    w.proof(
      `the first call started the Inbox (pid ${registry(w).pid}) and landed thread ${first.thread_id}; the wake polls it now`
    );
    silent.quit();
    const session = await open(w, "session-1");
    const names = session.inboxTools?.map((tool) => tool.name);
    // What this Inbox's /mcp lists, asked directly: the tool carries exactly those it can (an older
    // Inbox without record_decision gets no such action: the engine harness proves that case).
    const listed = await fetch(`http://127.0.0.1:${registry(w).port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    const offered = listOf(
      at(mcpAnswerOf(await listed.text()), "result", "tools")
    );
    expect(names).toEqual(
      INBOX_TOOL_ACTIONS.filter((action) =>
        offered.some((tool) => at(tool, "name") === action)
      )
    );
    expect(names).toContain("record_decision");
    const spec = required(inboxAgentTool(required(session.inboxTools)));
    const actions = listOf(
      at(spec.inputSchema, "properties", "action", "enum")
    );
    expect(actions).toEqual(required(names));
    // The filled arguments never reach the agent's schema, except an optional project_path; the question guide rides `body`.
    const properties = Object.keys(recordOf(spec.inputSchema.properties));
    for (const filled of ["agent_session", "agent_host", "agent_name"]) {
      expect(properties).not.toContain(filled);
    }
    expect(properties).toContain("project_path");
    expect(spec.inputSchema.required).toEqual(["action"]);
    expect(at(spec.inputSchema, "properties", "body", "description")).toContain(
      ":::question"
    );
    expect(spec.description.length).toBeLessThan(2048);
    w.proof(
      `registry present, Inbox running: plannotator_inbox actions = ${JSON.stringify(actions)}\n\n${spec.description}`
    );
  }, 60_000);

  test("send_message through the tool lands a thread in the session's project, signed by Claude Code and this session", async () => {
    const w = world("02-send-message");
    startInbox(w);
    const session = await open(w, "session-send");
    const sent = await send(session, w, QUESTION);
    const t = await thread(w, sent.thread_id);
    expect(t.root).toBe(w.project);
    expect(t.subject).toBe("What should the worker do on a Stripe 409?");
    expect(t.messages[0]?.author).toMatchObject({
      kind: "agent",
      host: "claude-code",
      name: "Claude Code",
      session: "session-send",
    });
    const bad = await session.callInbox(
      { action: "send_message", body: "x", agent_session: "someone-else" },
      w.project
    );
    expect("deny" in bad && bad.deny).toContain('takes no "agent_session"');
    // The mod's wake delivers the reply as a turn: the result says to end the turn, never to wait.
    const next = await session.callInbox(
      { action: "send_message", body: "A second note." },
      w.project
    );
    expect("text" in next && next.text).toContain(
      "arrives in this session by itself"
    );
    expect("text" in next && next.text).not.toContain(
      "wait_for_reply with this thread_id"
    );
    w.proof(
      `thread ${sent.thread_id}: project ${t.root}, author ${JSON.stringify(t.messages[0]?.author)}`
    );
  }, 60_000);

  test("the person's Send reaches the asking session once, as a turn: the stable header, the fixed line, the reply verbatim; Delivered, then Replied", async () => {
    const w = world("03-send-wakes-the-session");
    startInbox(w);
    const session = await open(w, "session-wake");
    const asked = await send(session, w, QUESTION);
    const words =
      "Retry with the same key.\n\nAnd log the 409 body so we can see why.";
    const replyId = await personSends(w, asked.message_id, words);

    const turn = await waitFor("the wake turn", () =>
      session.turns.find((t) => t.text.includes(replyId))
    );
    await Bun.sleep(3000);
    expect(session.host.submits).toHaveLength(1);
    const text = required(session.host.submits[0]);
    const lines = text.split("\n");
    expect(lines[0]).toBe(
      `Plannotator Inbox: What should the worker do on a Stripe 409? (${replyId})`
    );
    expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION);
    const { messages } = await thread(w, asked.thread_id);
    const reply = required(messages.find((m) => m.id === replyId));
    expect(text).toBe(
      inboxWakeText({
        id: replyId,
        subject: "What should the worker do on a Stripe 409?",
        body: reply.body,
      })
    );
    expect(text.endsWith(reply.body)).toBe(true);
    expect(text).toContain(words);
    w.proof(`turn.start ${turn.id}:\n${turn.text}\n`);

    const delivered = await waitFor(
      "the delivery record",
      async () => await deliveryOf(w, asked.thread_id, replyId)
    );
    expect(delivered).toMatchObject({
      state: "delivered",
      host: "claude-code",
      session: "session-wake",
    });
    const { sections } = await readInbox(w, "/api/inbox/threads");
    const row = listOf(sections)
      .flatMap((section) => listOf(at(section, "threads")))
      .find((entry) => at(entry, "thread_id") === asked.thread_id);
    expect(at(row, "sent", "checked_at")).toBe(delivered.at);
    w.proof(
      `thread shows: Delivered to Claude Code, ${textOf(delivered.at)} (reply.delivery ${JSON.stringify(delivered)})`
    );

    await send(
      session,
      w,
      "Done: retries reuse the key and the 409 body is logged."
    );
    const after = await thread(w, asked.thread_id);
    expect(after.messages.at(-1)?.author).toMatchObject({
      kind: "agent",
      session: "session-wake",
    });
    w.proof(
      "thread shows: Replied (the asking session wrote after the delivered reply)"
    );
    await Bun.sleep(2500);
    expect(session.host.submits).toHaveLength(1);
  }, 90_000);

  test("a typed prompt goes first: a reply waits while the person works, and a prompt typed into the reply turn takes it over without a second delivery or an abort", async () => {
    const w = world("04-take-over");
    startInbox(w);
    const session = await open(w, "session-busy");
    const asked = await send(session, w, QUESTION);

    await session.type("Refactor the webhook handler while you wait.");
    const replyId = await personSends(
      w,
      asked.message_id,
      "Fail the job and alert."
    );
    await Bun.sleep(3500);
    expect(session.host.submits).toEqual([]);
    // Typed into the person's own running turn: still theirs, still waiting.
    await session.type("Also rename the file.");
    await Bun.sleep(1500);
    expect(session.host.submits).toEqual([]);
    w.proof(
      "the person's turn runs: the reply waits in the mod (0 submits after 5 s)"
    );
    session.endTurn();
    // At idle the person types again before the grace passed: that turn goes first.
    await session.type("One more thing: add a test.");
    await Bun.sleep(2500);
    expect(session.host.submits).toEqual([]);
    w.proof("the person typed at idle: their turn goes first (0 submits)");

    session.holdPluginTurns = true;
    session.endTurn();
    const turn = await waitFor("the wake turn", () =>
      session.turns.find((t) => t.text.includes(replyId))
    );
    // The person types into the reply's own turn: the rest of the turn is theirs.
    await session.type("Actually, hold off on that.");
    await Bun.sleep(2500);
    session.endTurn();
    await Bun.sleep(2500);
    expect(session.host.submits).toHaveLength(1);
    expect(session.host.aborted).toEqual([]);
    const delivered = await deliveryOf(w, asked.thread_id, replyId);
    expect(delivered?.state).toBe("delivered");
    w.proof(
      `reply turn ${turn.id} taken over by a typed prompt: 1 submit, 0 aborts, delivered once at ${textOf(delivered?.at)}`
    );
  }, 90_000);

  test("/clear follows the new session id: a reply to the old session is not delivered into the new one, and the new session gets its own", async () => {
    const w = world("05-clear");
    startInbox(w);
    const session = await open(w, "session-before-clear");
    const before = await send(
      session,
      w,
      "Which branch should the hotfix go on?"
    );
    session.clear("session-after-clear");
    const oldReply = await personSends(w, before.message_id, "release/2.4");
    await Bun.sleep(4000);
    expect(session.host.submits).toEqual([]);
    w.proof(
      `after /clear: the reply ${oldReply} to session-before-clear is not delivered into session-after-clear`
    );

    const after = await send(session, w, "Ship the hotfix now or after QA?");
    const afterThread = await thread(w, after.thread_id);
    expect(afterThread.messages[0]?.author.session).toBe("session-after-clear");
    const newReply = await personSends(w, after.message_id, "After QA.");
    await waitFor(
      "the new session's wake",
      () => session.host.submits.length === 1
    );
    expect(session.host.submits[0]).toContain(`(${newReply})`);
    // The old session's reply still waits for it on the Inbox (a resume gets it).
    const poll = await fetch(
      `http://127.0.0.1:${registry(w).port}/api/inbox/bridge/poll`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${registry(w).token}`,
        },
        body: JSON.stringify({ session: "session-before-clear", waitMs: 0 }),
      }
    );
    const { commands } = await recordFrom(poll);
    expect(listOf(commands).map((command) => at(command, "id"))).toEqual([
      oldReply,
    ]);
    w.proof(
      `session-after-clear got only its own reply ${newReply}; ${oldReply} still waits for session-before-clear`
    );
  }, 90_000);

  test("two Claude Code processes on one session deliver each reply exactly once, in the process the person last worked in", async () => {
    const w = world("06-two-processes");
    startInbox(w);
    const first = await open(w, "session-twice");
    const second = await open(w, "session-twice");
    const asked = await send(first, w, QUESTION);
    const replyId = await personSends(
      w,
      asked.message_id,
      "Retry with the same key."
    );
    await waitFor(
      "one delivery",
      () => first.host.submits.length + second.host.submits.length >= 1
    );
    await Bun.sleep(4000);
    expect(first.host.submits.length + second.host.submits.length).toBe(1);
    // The tool call in `first` made it the person's process.
    expect(first.host.submits).toHaveLength(1);
    w.proof(
      `reply ${replyId}: first ${first.host.submits.length}, second ${second.host.submits.length}`
    );

    // The person moves to the second process and types there: the next reply lands there, once.
    await second.type("Continue from here.");
    second.endTurn();
    const next = await send(second, w, "And the 410 case?");
    await Bun.sleep(6000);
    const nextReply = await personSends(
      w,
      next.message_id,
      "Treat 410 as done."
    );
    await waitFor(
      "the second delivery",
      () => first.host.submits.length + second.host.submits.length >= 2
    );
    await Bun.sleep(4000);
    expect(first.host.submits).toHaveLength(1);
    expect(second.host.submits).toHaveLength(1);
    expect(second.host.submits[0]).toContain(`(${nextReply})`);
    w.proof(
      `reply ${nextReply} after the person moved to the second process: first ${first.host.submits.length}, second ${second.host.submits.length}`
    );
  }, 90_000);

  test("the agent's answer to a wake lands in the same thread: send_message with reply_to set to the id the wake's first line names (a named thread too)", async () => {
    const w = world("08-answer-after-wake");
    startInbox(w);
    const session = await open(w, "session-answer");
    const asked = await session.callInbox(
      { action: "send_message", body: QUESTION, thread: "refund-webhooks" },
      w.project
    );
    const askedText = answered(asked);
    const sent = structured(askedText);
    const threadId = textOf(sent.thread_id);
    w.proof(
      `> plannotator_inbox send_message thread "refund-webhooks"\n${askedText}\n`
    );
    const replyId = await personSends(
      w,
      textOf(sent.message_id),
      "Retry with the same key."
    );
    await waitFor("the wake turn", () => session.host.submits.length === 1);
    const wake = required(session.host.submits[0]);
    const wakeLine = required(wake.split("\n")[0]);
    // What the fixed line tells the agent to do, read from the turn as the agent reads it.
    const header = /^Plannotator Inbox: .* \((?<id>msg_[0-9A-Z]+)\)$/u.exec(
      wakeLine
    );
    expect(header?.groups?.id).toBe(replyId);
    expect(wake.split("\n")[1]).toContain(
      "reply_to set to the id in parentheses on the line above"
    );
    const answer = await session.callInbox(
      {
        action: "send_message",
        reply_to: replyId,
        body: "Done: retries reuse the key.",
      },
      w.project
    );
    const reply = structured(answered(answer));
    expect(reply.thread_id).toBe(threadId);
    expect(reply.new_thread).toBe(false);
    const t = await thread(w, threadId);
    expect(t.messages.map((m) => m.author.kind)).toEqual([
      "agent",
      "person",
      "agent",
    ]);
    w.proof(
      `wake line 1: ${wakeLine}\n> plannotator_inbox send_message reply_to ${replyId}\nlanded in ${textOf(reply.thread_id)} (the asked thread ${threadId}), new_thread ${String(reply.new_thread)}`
    );
    // Why the line says reply_to: without it the answer would start another thread.
    const loose = await session.callInbox(
      { action: "send_message", body: "An answer without reply_to." },
      w.project
    );
    expect(structured(answered(loose)).thread_id).not.toBe(threadId);
    w.proof("the same answer without reply_to lands in a different thread");
  }, 90_000);

  test("a dead Inbox is started detached by the first tool call, with no browser tab, and the message lands", async () => {
    const w = world("07-dead-inbox-started");
    const first = startInbox(w);
    const session = await open(w, "session-dead");
    expect(session.inboxTools).not.toBeNull();
    expect(await killInbox(w)).toBe(first.pid);
    w.proof(`killed the Inbox (pid ${first.pid}); inbox.json stays`);

    const sent = await send(session, w, "Is the staging deploy green?");
    const now = registry(w);
    expect(now.pid).not.toBe(first.pid);
    const landed = await thread(w, sent.thread_id);
    expect(landed.messages[0]?.body).toBe("Is the staging deploy green?");
    expect(existsSync(w.browserMarker)).toBe(false);
    w.proof(
      `the tool call started a new Inbox (pid ${now.pid}) through plannotator inbox --background; no browser opened`
    );

    // A new session whose Inbox is stopped still gets the tool, from the list the Inbox last offered.
    expect(await killInbox(w)).toBe(now.pid);
    const later = await open(w, "session-dead-2");
    expect(later.inboxTools?.map((tool) => tool.name)).toEqual(
      session.inboxTools?.map((tool) => tool.name)
    );
    w.proof(
      "a session starting while the Inbox is stopped registers the tool from the list the Inbox last offered"
    );
  }, 90_000);

  test("project_path names the project for a session working in another folder; a bad one is refused before the Inbox is reached", async () => {
    const w = world("07b-project-path");
    const first = startInbox(w);
    const notes = nodePath.join(w.root, "meeting-notes");
    mkdirSync(notes, { recursive: true });
    writeFileSync(
      nodePath.join(w.project, "replay.sh"),
      "#!/bin/sh\necho replay\n"
    );
    const session = await open(w, "session-notes");

    const named = await session.callInbox(
      {
        action: "send_message",
        body: "The script I ran.",
        project_path: "../refund-service",
        attachments: ["replay.sh"],
      },
      notes
    );
    const sent = structured(answered(named));
    const inProject = await thread(w, textOf(sent.thread_id));
    expect(inProject.root).toBe(w.project);
    expect(at(sent.attachments, 0, "kind")).toBe("code");
    const plain = await session.callInbox(
      { action: "send_message", body: "From the notes folder." },
      notes
    );
    const { thread_id: plainThread } = structured(answered(plain));
    const inNotes = await thread(w, textOf(plainThread));
    expect(inNotes.root).toBe(notes);
    w.proof(
      `project_path "../refund-service" from ${notes} landed in ${w.project}; without it, in ${notes}`
    );

    expect(await killInbox(w)).toBe(first.pid);
    const badPaths = [
      "../missing",
      nodePath.join(w.project, "replay.sh"),
      "two\nlines",
    ];
    await inOrder(badPaths, async (bad) => {
      const refused = await session.callInbox(
        { action: "send_message", body: "x", project_path: bad },
        notes
      );
      expect("deny" in refused && refused.deny, bad).toContain("project_path");
    });
    // Nothing started the stopped Inbox: the registry still names the dead one.
    expect(registry(w).pid).toBe(first.pid);
  }, 60_000);

  // The failure this guards: the person's first prompt waits for session.start,
  // and `$.http.fetch` gives up only after 30 s, so an Inbox that accepts and
  // never answers (stopped with Ctrl-Z, a port another server holds) held every
  // Claude Code start for 30 s.
  test("a wedged Inbox (accepts, never answers) does not hold session start: the list it last offered stands within the bound", async () => {
    const w = world("08-wedged-inbox");
    const wedged = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    const registryPath = nodePath.join(w.dataDir, "inbox", "inbox.json");
    // A pid that has exited: afterEach kills whatever pid the registry names.
    const exited = Bun.spawnSync(["true"]).pid;
    try {
      mkdirSync(nodePath.join(w.dataDir, "inbox"), { recursive: true });
      writeFileSync(
        registryPath,
        JSON.stringify({
          v: 1,
          pid: exited,
          port: wedged.port,
          token: "x".repeat(32),
          serverSession: "wedged",
          url: `http://127.0.0.1:${wedged.port}/`,
        })
      );
      const remembered = [
        {
          name: "send_message",
          description: "Send.",
          inputSchema: {
            type: "object",
            properties: { body: { type: "string" } },
          },
        },
      ];
      w.store.set(STORE_INBOX_TOOLS, { tools: remembered });
      const started = Date.now();
      const session = await open(w, "session-wedged");
      const took = Date.now() - started;
      expect(session.inboxTools?.map((tool) => tool.name)).toEqual([
        "send_message",
      ]);
      expect(took).toBeLessThan(INBOX_DISCOVER_TIMEOUT_MS + 2000);
      w.proof(
        `registry names a port that accepts and never answers: session start took ${took} ms and kept the remembered list`
      );
    } finally {
      rmSync(registryPath, { force: true });
      wedged.stop(true);
    }
  }, 20_000);
  // Plan step 8, record 5.x: New message. The failure this guards: the person
  // writes to a live session of the project and it never arrives, arrives
  // twice, or lands in a session the person did not pick.
  test("New message: the polls make both sessions of the project live (the writer first); the message reaches the picked session once, as a turn; a gone session is refused", async () => {
    const w = world("09-new-message");
    startInbox(w);
    const writer = await open(w, "session-writer");
    const asked = await send(
      writer,
      w,
      "Run finished. The export now streams rows to the file."
    );
    const other = await open(w, "session-other");
    const live = await waitFor("both sessions live", async () => {
      const listed = await liveSessions(w, asked.thread_id);
      return listed.length === 2 ? listed : null;
    });
    expect(
      live.map((s) =>
        ["session", "host", "wrote_thread", "busy"].map((key) => at(s, key))
      )
    ).toEqual([
      ["session-writer", "claude-code", true, false],
      ["session-other", "claude-code", false, false],
    ]);
    w.proof(
      `live sessions of the thread's project, from the mod's polls (project_path = ${w.project}):\n${JSON.stringify(live, null, 2)}\n`
    );

    const serverSession = await serverSessionOf(w);
    const post = async (session: string, body: string, key: string) =>
      await windowPosts(w, `/api/inbox/threads/${asked.thread_id}/message`, {
        serverSession,
        session,
        body,
        idempotency_key: key,
      });
    const words = "While you are in there, add a header row to the CSV export.";
    // The writer waits on the thread while the person picks the other session (review blocker B1, PR 1764).
    const writerWait = writer.callInbox(
      {
        action: "wait_for_reply",
        thread_id: asked.thread_id,
        timeout_seconds: 8,
      },
      w.project
    );
    await Bun.sleep(500);
    const response = await post("session-other", words, "nm-1");
    expect(response.status).toBe(200);
    const { message } = await recordFrom(response);
    expect(message).toMatchObject({
      reply_to: null,
      to: { host: "claude-code", session: "session-other" },
    });
    const messageId = textOf(at(message, "id"));
    // A double press of Send writes nothing new.
    const pressedAgain = await post("session-other", words, "nm-1");
    expect(await recordFrom(pressedAgain)).toMatchObject({
      replayed: true,
      message: { id: messageId },
    });

    const turn = await waitFor("the New message turn", () =>
      other.turns.find((t) => t.text.includes(messageId))
    );
    await Bun.sleep(3000);
    expect(other.host.submits).toEqual([
      inboxWakeText({
        type: "message",
        id: messageId,
        subject: "Run finished. The export now streams rows to the file.",
        body: words,
      }),
    ]);
    const lines = required(other.host.submits[0]).split("\n");
    expect(lines[0]).toBe(
      `Plannotator Inbox: Run finished. The export now streams rows to the file. (${messageId})`
    );
    expect(lines[1]).toBe(INBOX_MESSAGE_INSTRUCTION);
    expect(other.host.submits[0]?.endsWith(`\n\n${words}`)).toBe(true);
    expect(writer.host.submits).toEqual([]);
    const waited = await writerWait;
    expect("text" in waited && waited.text).toContain('"status": "waiting"');
    w.proof(
      `session-writer's wait_for_reply on the same thread kept waiting: ${("text" in waited ? waited.text : waited.deny).split("\n")[0]}`
    );
    w.proof(
      `turn.start ${turn.id} in session-other:\n${turn.text}\n\nsession-writer submits: ${writer.host.submits.length}`
    );

    const delivered = await waitFor(
      "the delivery record",
      async () => await deliveryOf(w, asked.thread_id, messageId)
    );
    expect(delivered).toMatchObject({
      state: "delivered",
      host: "claude-code",
      session: "session-other",
    });
    w.proof(`thread shows: Delivered to Claude Code, ${textOf(delivered.at)}`);

    // The wake's fixed line asks for reply_to set to the id it names: that answer lands in the same thread.
    const answer = await other.callInbox(
      {
        action: "send_message",
        body: "Added the header row.",
        reply_to: messageId,
      },
      w.project
    );
    answered(answer);
    const answeredThread = await thread(w, asked.thread_id);
    expect(answeredThread.messages.at(-1)).toMatchObject({
      body: "Added the header row.",
      author: { kind: "agent", session: "session-other" },
    });
    w.proof(
      "session-other answered with reply_to the id in the wake: the answer is the last message of the same thread"
    );

    // The picked session quits: it is not live once its last poll is 30 s old,
    // and a message to it is refused, nothing written.
    other.quit();
    const before = answeredThread.messages.length;
    await waitFor(
      "session-other no longer live",
      async () => {
        const listed = await liveSessions(w, asked.thread_id);
        return listed.every((s) => at(s, "session") !== "session-other");
      },
      60_000
    );
    const refused = await post("session-other", "Are you there?", "nm-2");
    expect(refused.status).toBe(409);
    const { code } = await recordFrom(refused);
    expect(code).toBe("session_not_live");
    const unchanged = await thread(w, asked.thread_id);
    expect(unchanged.messages).toHaveLength(before);
    w.proof(
      "session-other quit: gone from the live list after 30 s; a New message to it answers 409 session_not_live and writes nothing"
    );
  }, 120_000);

  test("the asking session ended and the person sent the reply to another live session: that session is woken once, with the line saying the asker ended; the asker is not", async () => {
    const w = world("10-ended-session-reply");
    startInbox(w);
    const asker = await open(w, "session-asker");
    const asked = await send(asker, w, QUESTION);
    asker.quit();
    const taker = await open(w, "session-taker");
    await waitFor("the other session live", async () => {
      const listed = await liveSessions(w, asked.thread_id);
      return listed.some((s) => at(s, "session") === "session-taker");
    });
    const words = "Retry with the same key.";
    const response = await windowPosts(
      w,
      `/api/inbox/messages/${asked.message_id}/reply`,
      {
        serverSession: await serverSessionOf(w),
        idempotency_key: "ended-1",
        words,
        to: { host: "claude-code", session: "session-taker" },
      }
    );
    expect(response.status).toBe(200);
    const { reply: sentReply } = await recordFrom(response);
    const reply = {
      id: textOf(at(sentReply, "id")),
      body: textOf(at(sentReply, "body")),
    };
    w.proof(
      `> the person picks session-taker at Send (session-asker has ended)\n${reply.body}\n`
    );

    const turn = await waitFor("the redirected reply turn", () =>
      taker.turns.find((t) => t.text.includes(reply.id))
    );
    await Bun.sleep(3000);
    expect(taker.host.submits).toEqual([
      inboxWakeText({
        id: reply.id,
        subject: "What should the worker do on a Stripe 409?",
        body: reply.body,
        redirected_from: "Claude Code",
      }),
    ]);
    const lines = required(taker.host.submits[0]).split("\n");
    expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION);
    expect(lines[2]).toBe(inboxRedirectedLine("Claude Code", reply.id));
    expect(asker.host.submits).toEqual([]);
    w.proof(`turn.start ${turn.id} in session-taker:\n${turn.text}`);

    const delivered = await waitFor(
      "the delivery record",
      async () => await deliveryOf(w, asked.thread_id, reply.id)
    );
    expect(delivered).toMatchObject({
      state: "delivered",
      host: "claude-code",
      session: "session-taker",
    });
    w.proof(
      `thread shows: Delivered to Claude Code (another session), ${textOf(delivered.at)}`
    );
  }, 120_000);
});
