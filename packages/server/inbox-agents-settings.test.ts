/**
 * Settings → Agents and the first-open card over HTTP (`/api/inbox/agents`,
 * `/agents/notes`, `/agents/seen`): each agent's reach, reminder and note,
 * the person's switches (never re-added once off), the one-time note
 * question, and the window guards. Fake agent CLIs and a scratch home
 * (tests/helpers/fake-agents.ts); config.json lives in the scratch data dir.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { loadConfig } from "@plannotator/shared/config";
import { z } from "zod";

import { createFakeAgents } from "../../tests/helpers/fake-agents";
import type { FakeAgents } from "../../tests/helpers/fake-agents";
import { startInboxServer } from "./inbox";
import type { InboxServer } from "./inbox";
import { INBOX_NOTE_START } from "./inbox-agent-notes";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { defined } from "./test-values";

const { join } = nodePath;

let fake: FakeAgents;
let server: InboxServer | null = null;
let dataDir: string;
let savedDataDir: string | undefined;

beforeEach(() => {
  fake = createFakeAgents("plannotator-agents-settings-");
  dataDir = join(fake.root, "data");
  mkdirSync(dataDir, { recursive: true });
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterEach(() => {
  server?.stop();
  server = null;
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  fake.remove();
});

const agentRow = z.looseObject({
  id: z.string(),
  detected: z.boolean(),
  reach: z.looseObject({
    kind: z.string(),
    on: z.boolean(),
    state: z.string(),
    path: z.string().nullable(),
    locked: z.boolean(),
  }),
  reminder: z
    .looseObject({
      on: z.boolean(),
      locked: z.boolean(),
      needs_tool: z.boolean(),
    })
    .nullable(),
  tool: z.looseObject({ on: z.boolean() }).nullish(),
  note: z
    .looseObject({
      state: z.string(),
      path: z.string().nullable(),
      create: z.boolean(),
      reason: z.string().nullable(),
    })
    .nullable(),
});
const agentModel = z.looseObject({
  agents: agentRow.array(),
  notes_offered: z.boolean(),
  notes_asked: z.string().array(),
  error: z.string().nullish(),
  last_report: z.looseObject({ seen: z.boolean() }).nullable(),
  results: z
    .looseObject({
      ok: z.boolean(),
      agent: z.string(),
      reason: z.string().nullish(),
      action: z.string().optional(),
    })
    .array()
    .optional(),
});

type Model = z.infer<typeof agentModel>;

const start = async (
  extraEnv: Record<string, string> = {}
): Promise<InboxServer> => {
  server = await startInboxServer({
    dataDir,
    selfCommand: ["/opt/plannotator"],
    agentEnvironment: createAgentEnvironmentFor({
      platform: "linux",
      homeDir: fake.home,
      env: { ...fake.env, ...extraEnv },
    }),
  });
  return server;
};

const url = (s: InboxServer, path: string) =>
  `http://127.0.0.1:${s.port}${path}`;
const get = async (s: InboxServer): Promise<Model> => {
  const response25 = await fetch(url(s, "/api/inbox/agents"));
  return agentModel.parse(await response25.json());
};
const post = async (
  s: InboxServer,
  path: string,
  body: Record<string, unknown>
) =>
  await fetch(url(s, path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: s.serverSession, ...body }),
  });
const row = (model: Model, id: string) =>
  defined(model.agents.find((agent) => agent.id === id));

test("each agent's reach, reminder and note, read without writing anything", async () => {
  fake.install("codex");
  mkdirSync(join(fake.home, ".claude"), { recursive: true });
  writeFileSync(
    join(fake.home, ".claude", "settings.json"),
    JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } })
  );
  const s = await start();
  const model = await get(s);
  expect(row(model, "codex")).toMatchObject({
    detected: true,
    reach: {
      kind: "mcp",
      on: false,
      state: "not_connected",
      path: "~/.codex/config.toml",
    },
    reminder: null,
    note: { state: "absent", path: "~/.codex/AGENTS.md", create: true },
  });
  expect(row(model, "claude-code")).toMatchObject({
    detected: true,
    reach: { kind: "tool", on: true },
    reminder: { on: true, locked: false },
    note: { path: "~/.claude/rules/plannotator-inbox.md" },
  });
  expect(row(model, "opencode").note).toMatchObject({ state: "unavailable" });
  expect(row(model, "amp").detected).toBe(false);
  expect(model.notes_offered).toBe(false);
  expect(fake.calls()).toEqual([]);
});

test("reach off removes Plannotator's entry and stays off at the next run; on adds it again", async () => {
  fake.install("codex");
  const s = await start();
  await s.connectAgents();
  expect(row(await get(s), "codex").reach.state).toBe("connected");

  const response = await post(s, "/api/inbox/agents", {
    agent: "codex",
    reach: false,
  });
  const off = agentModel.parse(await response.json());
  expect(off.error).toBeNull();
  expect(row(off, "codex").reach).toMatchObject({ on: false, state: "off" });
  expect(fake.calls().at(-1)?.args).toEqual([
    "mcp",
    "remove",
    "plannotator-inbox",
  ]);

  await s.connectAgents();
  expect(fake.calls().filter((c) => c.args[1] === "add")).toHaveLength(1);

  const response2 = await post(s, "/api/inbox/agents", {
    agent: "codex",
    reach: true,
  });
  const on = agentModel.parse(await response2.json());
  expect(row(on, "codex").reach.state).toBe("connected");
});

test("the reminder switch per host, and the tool switch for Pi's extension", async () => {
  mkdirSync(join(fake.home, ".pi", "agent"), { recursive: true });
  writeFileSync(
    join(fake.home, ".pi", "agent", "settings.json"),
    JSON.stringify({ packages: ["npm:@plannotator/pi-extension"] })
  );
  const s = await start();
  expect(row(await get(s), "pi").reminder).toMatchObject({
    on: false,
    needs_tool: true,
  });
  await post(s, "/api/inbox/agents", { agent: "pi", reach: true });
  expect(row(await get(s), "pi").reminder).toMatchObject({
    on: true,
    needs_tool: false,
  });
  const response3 = await post(s, "/api/inbox/agents", {
    agent: "pi",
    reminder: false,
  });
  const model = agentModel.parse(await response3.json());
  expect(row(model, "pi").reminder?.on).toBe(false);
  expect(loadConfig()).toMatchObject({
    inboxTool: { pi: true },
    inboxReminder: { pi: false },
  });
});

test("PLANNOTATOR_INBOX_TOOL locks the tool and reminder switches", async () => {
  const s = await start({ PLANNOTATOR_INBOX_TOOL: "0" });
  const response4 = await post(s, "/api/inbox/agents", {
    agent: "claude-code",
    reminder: true,
  });
  const model = agentModel.parse(await response4.json());
  expect(model.error).toBe("PLANNOTATOR_INBOX_TOOL decides this");
  expect(row(model, "claude-code").reach.locked).toBe(true);
  expect(loadConfig().inboxReminder).toBeUndefined();
});

test("the card's question: the ticked notes are added, Not now adds none, and it is never asked again", async () => {
  mkdirSync(join(fake.home, ".codex"), { recursive: true });
  writeFileSync(join(fake.home, ".codex", "AGENTS.md"), "Mine.\n");
  mkdirSync(join(fake.home, ".gemini"), { recursive: true });
  const s = await start();
  const response5 = await post(s, "/api/inbox/agents/notes", {
    add: ["codex", "gemini"],
  });
  const answer = agentModel.parse(await response5.json());
  expect(defined(answer.results).map((r) => r.action)).toEqual([
    "added",
    "created",
  ]);
  expect(answer.notes_offered).toBe(true);
  expect(
    readFileSync(join(fake.home, ".codex", "AGENTS.md"), "utf-8")
  ).toContain(INBOX_NOTE_START);
  expect(existsSync(join(fake.home, ".gemini", "GEMINI.md"))).toBe(true);
  const response6 = await post(s, "/api/inbox/agents", {
    agent: "gemini",
    note: false,
  });
  const off = agentModel.parse(await response6.json());
  expect(row(off, "gemini").note?.state).toBe("absent");
  expect(existsSync(join(fake.home, ".gemini", "GEMINI.md"))).toBe(false);
  const response7 = await post(s, "/api/inbox/agents/notes", {
    add: ["vscode"],
  });
  expect(response7.status).toBe(422);
});

test("the card's head is closed once (seen)", async () => {
  fake.install("codex");
  const s = await start();
  await s.connectAgents();
  const result = await get(s);
  expect(result.last_report?.seen).toBe(false);
  const response8 = await post(s, "/api/inbox/agents/seen", {});
  const model = agentModel.parse(await response8.json());
  expect(model.last_report?.seen).toBe(true);
});

test("the window guards: another site, an old tab", async () => {
  const s = await start();
  const cross = await fetch(url(s, "/api/inbox/agents/notes"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example",
      "Sec-Fetch-Site": "cross-site",
    },
    body: JSON.stringify({ add: ["codex"] }),
  });
  expect(cross.status).toBe(403);
  const stale = await fetch(url(s, "/api/inbox/agents/notes"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: "old", add: ["codex"] }),
  });
  expect(stale.status).toBe(409);
  expect(existsSync(join(fake.home, ".codex", "AGENTS.md"))).toBe(false);
});

test("Try again: a failure the person fixed leaves the last report, so the card's amber line goes and the agent can take a note", async () => {
  fake.install("codex");
  const failFile = join(fake.root, "fail");
  writeFileSync(failFile, "codex");
  const s = await start({ FAKE_AGENT_FAIL_FILE: failFile });
  await s.connectAgents();
  const failed = await get(s);
  expect(
    z
      .looseObject({ failed: z.looseObject({ agent: z.string() }).array() })
      .parse(failed.last_report)
      .failed.map((f) => f.agent)
  ).toEqual(["codex"]);
  const response9 = await post(s, "/api/inbox/agents", {
    agent: "codex",
    reach: true,
  });
  const still = agentModel.parse(await response9.json());
  expect(still.error).toContain("codex mcp add exited with code 3");
  writeFileSync(failFile, "");
  const response10 = await post(s, "/api/inbox/agents", {
    agent: "codex",
    reach: true,
  });
  const fixed = agentModel.parse(await response10.json());
  expect(fixed.error).toBeNull();
  expect(
    z.looseObject({ failed: z.unknown().array() }).parse(fixed.last_report)
      .failed
  ).toEqual([]);
  expect(row(fixed, "codex").reach.state).toBe("connected");
});

test("the Inbox tool switch of Claude Code, Pi and OpenCode stays in reach when the agent is not found here", async () => {
  const s = await start();
  const model = await get(s);
  for (const id of ["claude-code", "pi", "opencode"]) {
    expect(row(model, id).detected).toBe(false);
    expect(agentRow.parse(row(model, id)).tool).toBeDefined();
  }
  const response11 = await post(s, "/api/inbox/agents", {
    agent: "pi",
    tool: true,
  });
  const on = agentModel.parse(await response11.json());
  expect(defined(defined(on.agents.find((a) => a.id === "pi")).tool).on).toBe(
    true
  );
  expect(loadConfig().inboxTool).toEqual({ pi: true });
});

test("the card never writes a note for an agent not found here, and a question whose every add failed stays open", async () => {
  const s = await start();
  const response12 = await post(s, "/api/inbox/agents/notes", {
    add: ["gemini"],
  });
  const answer = agentModel.parse(await response12.json());
  expect(answer.results).toEqual([
    {
      ok: false,
      agent: "gemini",
      reason: "Gemini CLI was not found on this computer",
      path: null,
    },
  ]);
  expect(answer.notes_offered).toBe(false);
  expect(existsSync(join(fake.home, ".gemini"))).toBe(false);
});

test("Settings' note switch refuses an agent not found here too, and writes nothing", async () => {
  const s = await start();
  const response13 = await post(s, "/api/inbox/agents", {
    agent: "gemini",
    note: true,
  });
  const refused = agentModel.parse(await response13.json());
  expect(refused.error).toBe("Gemini CLI was not found on this computer");
  expect(existsSync(join(fake.home, ".gemini"))).toBe(false);
  expect(existsSync(join(dataDir, "inbox", "agent-notes.json"))).toBe(false);
});

test("PLANNOTATOR_INBOX_NOTES=0: no offer, no row for an agent without a note, a note cannot be added, and one already written is listed so it can be turned off", async () => {
  mkdirSync(join(fake.home, ".codex"), { recursive: true });
  writeFileSync(join(fake.home, ".codex", "AGENTS.md"), "Mine.\n");
  mkdirSync(join(fake.home, ".gemini"), { recursive: true });
  // A note written before the variable was set.
  const before = await start();
  await post(before, "/api/inbox/agents", { agent: "gemini", note: true });
  before.stop();
  const s = await start({ PLANNOTATOR_INBOX_NOTES: "0" });
  const model = await get(s);
  expect(row(model, "codex").note).toBeNull();
  expect(row(model, "gemini").note?.state).toBe("added");
  expect(
    z.looseObject({ notes_env_off: z.boolean() }).parse(model).notes_env_off
  ).toBe(true);
  const refused = await post(s, "/api/inbox/agents", {
    agent: "codex",
    note: true,
  });
  expect([
    refused.status,
    z.looseObject({ code: z.string() }).parse(await refused.json()).code,
  ]).toEqual([400, "notes_disabled"]);
  expect(readFileSync(join(fake.home, ".codex", "AGENTS.md"), "utf-8")).toBe(
    "Mine.\n"
  );
  const response14 = await post(s, "/api/inbox/agents", {
    agent: "gemini",
    note: false,
  });
  const off = agentModel.parse(await response14.json());
  expect(row(off, "gemini").note).toBeNull();
  // Plannotator created GEMINI.md for the note, so turning it off removes the file.
  expect(existsSync(join(fake.home, ".gemini", "GEMINI.md"))).toBe(false);
});

// The approved "inbox-agent-note-dialog" design: the question is asked once PER AGENT.

test("asked once per agent: Not now answers only for the agents the dialog showed; an agent that connects later is asked alone", async () => {
  fake.install("codex");
  const s = await start();
  await s.connectAgents();
  const first = agentModel.parse(await get(s));
  expect(first.notes_asked).toEqual([]);
  expect(row(first, "codex").note?.state).toBe("absent");
  const response15 = await post(s, "/api/inbox/agents/notes", {
    add: [],
    asked: ["codex"],
    seen: true,
  });
  const notNow = agentModel.parse(await response15.json());
  expect(notNow.notes_asked).toEqual(["codex"]);
  expect(notNow.notes_offered).toBe(true);
  expect(notNow.last_report?.seen).toBe(true);
  // Nothing written without a yes.
  expect(existsSync(join(fake.home, ".codex", "AGENTS.md"))).toBe(false);

  fake.install("codex", "gemini");
  await s.connectAgents();
  const later = agentModel.parse(await get(s));
  expect(later.notes_asked).toEqual(["codex"]);
  expect(row(later, "gemini")).toMatchObject({
    detected: true,
    reach: { on: true },
    note: { state: "absent" },
  });
  const response16 = await post(s, "/api/inbox/agents/notes", {
    add: ["gemini"],
    asked: ["gemini"],
    seen: true,
  });
  const add = agentModel.parse(await response16.json());
  expect(add.results?.map((r) => [r.agent, r.ok])).toEqual([["gemini", true]]);
  expect(add.notes_asked).toEqual(["codex", "gemini"]);
  expect(loadConfig().inboxAgentNotes).toEqual({
    offered: true,
    asked: ["codex", "gemini"],
  });
});

test("an add that failed leaves that agent unasked (it is asked again); the others shown are answered", async () => {
  mkdirSync(join(fake.home, ".codex"), { recursive: true });
  writeFileSync(join(fake.home, ".codex", "AGENTS.md"), "Mine.\n");
  const s = await start();
  // Gemini is not on this computer: its add fails.
  const response17 = await post(s, "/api/inbox/agents/notes", {
    add: ["codex", "gemini"],
    asked: ["codex", "gemini", "claude-code"],
  });
  const answer = agentModel.parse(await response17.json());
  expect(answer.results?.map((r) => [r.agent, r.ok])).toEqual([
    ["codex", true],
    ["gemini", false],
  ]);
  expect(answer.notes_asked).toEqual(["claude-code", "codex"]);
});

test("a config from 0.28.18 (offered, no list): the agents that could take a note count as asked, an agent found later does not", async () => {
  fake.install("codex");
  mkdirSync(join(fake.home, ".claude"), { recursive: true });
  writeFileSync(
    join(fake.home, ".claude", "settings.json"),
    JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } })
  );
  const s = await start();
  await s.connectAgents();
  writeFileSync(
    join(dataDir, "config.json"),
    JSON.stringify({ inboxAgentNotes: { offered: true } })
  );
  const migrated = agentModel.parse(await get(s));
  expect(migrated.notes_asked).toEqual(["claude-code", "codex"]);
  expect(loadConfig().inboxAgentNotes).toEqual({
    offered: true,
    asked: ["claude-code", "codex"],
  });

  fake.install("codex", "gemini");
  await s.connectAgents();
  const later = agentModel.parse(await get(s));
  expect(later.notes_asked).toEqual(["claude-code", "codex"]);
  expect(row(later, "gemini").note?.state).toBe("absent");
});

test("a config from 0.28.18 whose person said yes: an agent with the note counts as asked, so removing the note never asks again", async () => {
  fake.install("codex", "gemini");
  mkdirSync(join(fake.home, ".codex"), { recursive: true });
  writeFileSync(join(fake.home, ".codex", "AGENTS.md"), "Mine.\n");
  const s = await start();
  await s.connectAgents();
  // 0.28.18: the card's Add wrote Codex's note and saved only `offered`.
  await post(s, "/api/inbox/agents/notes", {
    add: ["codex"],
    asked: ["codex"],
  });
  writeFileSync(
    join(dataDir, "config.json"),
    JSON.stringify({ inboxAgentNotes: { offered: true } })
  );
  const migrated = agentModel.parse(await get(s));
  expect(migrated.notes_asked).toEqual(["codex", "gemini"]);
  const response18 = await post(s, "/api/inbox/agents", {
    agent: "codex",
    note: false,
  });
  const removed = agentModel.parse(await response18.json());
  expect(row(removed, "codex").note?.state).toBe("absent");
  expect(removed.notes_asked).toEqual(["codex", "gemini"]);
  expect(loadConfig().inboxAgentNotes?.asked).toEqual(["codex", "gemini"]);
});

test("a yes in Settings → Agents answers the dialog for that agent: removing the note later never asks again", async () => {
  fake.install("codex");
  const s = await start();
  await s.connectAgents();
  expect(agentModel.parse(await get(s)).notes_asked).toEqual([]);
  const response19 = await post(s, "/api/inbox/agents", {
    agent: "codex",
    note: true,
  });
  const on = agentModel.parse(await response19.json());
  expect(on.error).toBeNull();
  expect(on.notes_asked).toEqual(["codex"]);
  const response20 = await post(s, "/api/inbox/agents", {
    agent: "codex",
    note: false,
  });
  const off = agentModel.parse(await response20.json());
  expect(row(off, "codex").note?.state).toBe("absent");
  expect(off.notes_asked).toEqual(["codex"]);
});

test("a note already in an agent's file (written by hand or an older Inbox, no record) counts as asked", async () => {
  fake.install("codex");
  mkdirSync(join(fake.home, ".codex"), { recursive: true });
  const s = await start();
  await s.connectAgents();
  writeFileSync(
    join(fake.home, ".codex", "AGENTS.md"),
    `Mine.\n\n${z.looseObject({ note_text: z.string() }).parse(await get(s)).note_text}\n`
  );
  const model = agentModel.parse(await get(s));
  expect(row(model, "codex").note?.state).toBe("added");
  expect(model.notes_asked).toEqual(["codex"]);
  expect(loadConfig().inboxAgentNotes?.asked).toEqual(["codex"]);
});

test("a window older than the dialog (no asked list): the agents that can take a note now count as asked", async () => {
  fake.install("codex");
  const s = await start();
  await s.connectAgents();
  const response21 = await post(s, "/api/inbox/agents/notes", { add: [] });
  const answer = agentModel.parse(await response21.json());
  expect(answer.notes_asked).toEqual(["codex"]);
});

test("the answer's fields are checked", async () => {
  const s = await start();
  const response22 = await post(s, "/api/inbox/agents/notes", {
    add: [],
    asked: ["vscode"],
  });
  expect(response22.status).toBe(422);
  const response23 = await post(s, "/api/inbox/agents/notes", {
    add: [],
    asked: "codex",
  });
  expect(response23.status).toBe(422);
  const response24 = await post(s, "/api/inbox/agents/notes", {
    add: [],
    seen: "yes",
  });
  expect(response24.status).toBe(422);
  expect(loadConfig().inboxAgentNotes).toBeUndefined();
});
