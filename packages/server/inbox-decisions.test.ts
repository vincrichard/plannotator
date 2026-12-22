/**
 * Plannotator Inbox decisions (step 3), proved through the server's real
 * doors: a running server on loopback, real `fetch`, the MCP SDK client over
 * streamable HTTP, and the files on disk. What the browser proof
 * (tests/e2e/inbox-decisions.spec.ts) cannot reach lives here: a decision
 * that cannot be written never undoes the sent answer, the records come back
 * after a restart, and the refusals. Every test uses its own temp data dir.
 */
import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { inOrder } from "@plannotator/ai/types";
import { z } from "zod";

import { startInboxServer } from "./inbox";
import type { InboxServer } from "./inbox";
import {
  decisionProjectCounts,
  recordAgentDecision,
  replaceDecision,
  retireDecision,
  setQuestionDecision,
  waitingDecisionCount,
  waitingDecisions,
} from "./inbox-decisions";
import {
  questionSchema,
  defined,
  fields,
  rows,
  textValue,
} from "./test-values";

const { join } = nodePath;

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for await (const client of inOrder(clients.splice(0))) {
    await client.close().catch(() => {});
  }
  for (const server of servers.splice(0)) {
    server.stop();
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const world = (): { dataDir: string; project: string } => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "plannotator-inbox-decisions-"))
  );
  roots.push(root);
  const project = join(root, "billing-svc");
  mkdirSync(project);
  Bun.spawnSync(["git", "init", "-q"], {
    cwd: project,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  return { dataDir: join(root, "data"), project };
};

const start = async (dataDir: string): Promise<InboxServer> => {
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  return server;
};

const agent = async (server: InboxServer) => {
  const client = new Client({ name: "inbox-decisions-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`)
    )
  );
  clients.push(client);
  return async (name: string, args: Record<string, unknown>) => {
    const result = z
      .looseObject({
        isError: z.boolean().optional(),
        content: z.looseObject({ text: z.string() }).array(),
        structuredContent: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(await client.callTool({ name, arguments: args }));
    return result.isError === true
      ? { error: defined(result.content[0]).text }
      : result.structuredContent;
  };
};

const post = async (
  server: InboxServer,
  path: string,
  body: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> => {
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, serverSession: server.serverSession }),
  });
  return { status: response.status, body: fields(await response.json()) };
};

const thread = async (
  server: InboxServer,
  threadId: string
): Promise<Record<string, unknown>> => {
  const response10 = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`
  );
  return fields(await response10.json());
};

const ASK = [
  ":::question",
  "Which way should the worker go on a Stripe 409?",
  "Decision: when answered",
  "",
  "- [ ] Retry with the same idempotency key",
  "- [ ] Fail the job",
  ":::",
].join("\n");

/** An agent asks; the person picks the first choice. Returns the ids and the picked question. */
const askAndPick = async (server: InboxServer, project: string) => {
  const call = await agent(server);
  const sent = await call("send_message", {
    project_path: project,
    body: ASK,
    agent_name: "Claude Code",
    agent_host: "claude-code",
  });
  const key = z.string().parse(defined(rows(defined(sent).questions)[0]).key);
  const result2 = await thread(server, textValue(defined(sent).thread_id));
  const before = defined(
    questionSchema
      .array()
      .nonempty()
      .parse(defined(rows(fields(result2.thread).messages)[0]).questions)[0]
  );
  const answer = {
    v: 1,
    key,
    kind: before.kind,
    prompt: before.prompt,
    selected: ["Retry with the same idempotency key"],
  };
  const picked = await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/picks`,
    { questions: [{ key, revision: 0, answer }] }
  );
  expect(picked.status).toBe(200);
  return { call, sent, key };
};

const decisionsFile = (dataDir: string): string => {
  const projects = join(dataDir, "inbox", "projects");
  return join(projects, defined(readdirSync(projects)[0]), "decisions.jsonl");
};

test("a decision that cannot be written never undoes the sent answer, and the Send's retry records it", async () => {
  const { dataDir, project } = world();
  const server = await start(dataDir);
  const { sent, key } = await askAndPick(server, project);
  // A folder where the decisions file goes: the append fails, as a full or read-only disk would.
  mkdirSync(decisionsFile(dataDir));

  const send = await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/reply`,
    { idempotency_key: "send-1", questions: [{ key, revision: 1 }] }
  );
  expect(send.status).toBe(200);
  expect(send.body.decisions).toEqual([]);
  expect(send.body.decisions_refused).toHaveLength(1);
  expect(defined(rows(send.body.decisions_refused)[0]).key).toBe(key);
  const question = defined(
    questionSchema.array().nonempty().parse(send.body.questions)[0]
  );
  expect(question.state).toBe("sent");
  expect(question.decision_id).toBeNull();
  const result3 = await thread(server, textValue(defined(sent).thread_id));
  expect(
    fields(defined(rows(fields(result3.thread).messages).at(-1)).author).kind
  ).toBe("person");

  // The window keeps its idempotency key for a retry: the reply is not sent twice, the decision is filled in.
  rmSync(decisionsFile(dataDir), { recursive: true });
  const retry = await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/reply`,
    { idempotency_key: "send-1", questions: [{ key, revision: 1 }] }
  );
  expect(retry.body.replayed).toBe(true);
  expect(retry.body.decisions).toHaveLength(1);
  expect(defined(rows(retry.body.decisions)[0]).text).toBe(
    "Retry with the same idempotency key."
  );
  expect(defined(rows(retry.body.questions)[0]).decision_id).toBe(
    defined(rows(retry.body.decisions)[0]).id
  );
  const result4 = await thread(server, textValue(defined(sent).thread_id));
  expect(
    rows(fields(result4.thread).messages).filter(
      (m: Record<string, unknown>) => fields(m.author).kind === "person"
    )
  ).toHaveLength(1);
  // A third replay records nothing more.
  const again = await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/reply`,
    { idempotency_key: "send-1", questions: [{ key, revision: 1 }] }
  );
  expect(again.body.decisions).toEqual([]);
  expect(
    readFileSync(decisionsFile(dataDir), "utf-8").trim().split("\n")
  ).toHaveLength(1);
});

test("the switch, the card's words and the decisions come back after a restart", async () => {
  const { dataDir, project } = world();
  const server = await start(dataDir);
  const { call, sent, key } = await askAndPick(server, project);
  const kept = await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/decision`,
    {
      key,
      recording: true,
      draft: { text: "Retry a 409 with the same key.", reason: null },
    }
  );
  expect(fields(kept.body.question).decision_draft).toEqual({
    text: "Retry a 409 with the same key.",
    reason: null,
  });
  await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/reply`,
    {
      idempotency_key: "s",
      questions: [{ key, revision: 1 }],
    }
  );
  await call("record_decision", {
    project_path: project,
    text: "Webhooks are verified first.",
    agent_name: "Codex",
  });
  server.stop();
  servers.splice(servers.indexOf(server), 1);

  const again = await start(dataDir);
  const result5 = await thread(again, textValue(defined(sent).thread_id));
  const q = defined(
    questionSchema
      .array()
      .nonempty()
      .parse(defined(rows(fields(result5.thread).messages)[0]).questions)[0]
  );
  expect(q.decision_draft).toEqual({
    text: "Retry a 409 with the same key.",
    reason: null,
  });
  expect(q.decision_recording).toBe(true);
  const listed = await (
    await agent(again)
  )("list_decisions", { project_path: project });
  expect(
    rows(defined(listed).decisions).map((d: Record<string, unknown>) => [
      d.text,
      fields(d.source).kind,
    ])
  ).toEqual([
    ["Retry a 409 with the same key.", "answer"],
    ["Webhooks are verified first.", "agent"],
  ]);
  expect(defined(rows(defined(listed).decisions)[0]).id).toBe(q.decision_id);
});

test("refusals: a stale version, an ended decision, a reused key with other words, a switch on a sent answer, a stale tab", async () => {
  const { dataDir, project } = world();
  const server = await start(dataDir);
  const { call, sent, key } = await askAndPick(server, project);
  const recorded = await call("record_decision", {
    project_path: project,
    text: "Refunds stay a person's call.",
    idempotency_key: "k1",
  });
  const id = z.string().parse(fields(defined(recorded).decision).id);

  const response2 = await post(server, `/api/inbox/decisions/${id}/retire`, {
    version: 0,
  });
  expect(response2.body.code).toBe("decision_version_conflict");
  const response3 = await post(server, `/api/inbox/decisions/${id}/replace`, {
    version: 1,
    text: "Refunds stay a person's call.",
  });
  expect(response3.body.code).toBe("validation_error");
  const response4 = await post(server, `/api/inbox/decisions/${id}/retire`, {
    version: 1,
  });
  expect(response4.status).toBe(200);
  const ended = await post(server, `/api/inbox/decisions/${id}/replace`, {
    version: 2,
    text: "Something else.",
  });
  expect([ended.status, ended.body.code]).toEqual([
    409,
    "decision_not_current",
  ]);

  const result6 = await call("record_decision", {
    project_path: project,
    text: "Other words.",
    idempotency_key: "k1",
  });
  expect(defined(result6).error).toStartWith("idempotency_key_reused:");
  const result7 = await call("record_decision", {
    project_path: project,
    text: "  ",
  });
  expect(defined(result7).error).toStartWith("validation_error:");

  await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/reply`,
    {
      idempotency_key: "s",
      questions: [{ key, revision: 1 }],
    }
  );
  const late = await post(
    server,
    `/api/inbox/messages/${String(defined(sent).message_id)}/decision`,
    { key, recording: false }
  );
  expect([late.status, late.body.code]).toEqual([409, "question_already_sent"]);

  const stale = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/decisions/${id}/retire`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 2, serverSession: "an-older-inbox" }),
    }
  );
  expect(stale.status).toBe(409);
  const crossSite = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/messages/${String(defined(sent).message_id)}/decision`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://example.com",
      },
      body: JSON.stringify({ key, recording: true }),
    }
  );
  expect(crossSite.status).toBe(403);
});

test("the one-pass counts equal each project's Waiting group and current decisions, on a mixed multi-project seed", async () => {
  const { dataDir, project } = world();
  const server = await start(dataDir);
  const { store } = server;
  const author = {
    kind: "agent" as const,
    host: "claude-code",
    session: "ses_seed",
    name: "Claude Code",
  };
  const agentOf = {
    host: "claude-code",
    session: "ses_seed",
    name: "Claude Code",
  };
  const ids: string[] = [];
  for (let p = 0; p < 4; p += 1) {
    const root = join(project, `p${p}`);
    mkdirSync(root);
    const prj = store.ensureProject({ name: `p${p}`, root });
    ids.push(prj.id);
    for (let q = 0; q < p + 1; q += 1) {
      const sent = store.sendMessage({
        project_id: prj.id,
        author: { ...author, session: `ses_${p}_${q}` },
        body: ASK.replace("409?", `409 (${q})?`),
      }).message;
      // Some questions turn their switch off, some threads are resolved: neither waits.
      if (q === 1) {
        setQuestionDecision(store, sent.id, {
          key: defined(store.questionsOf(sent.id)[0]).key,
          recording: false,
        });
      }
      if (q === 2) {
        store.resolveThread(sent.thread_id, true);
      }
    }
    // A question without the decision line never waits.
    store.sendMessage({
      project_id: prj.id,
      author,
      body: [
        ":::question",
        "Plain question?",
        "",
        "- [ ] A",
        "- [ ] B",
        ":::",
      ].join("\n"),
    });
    for (let d = 0; d < p; d += 1) {
      const { decision } = recordAgentDecision(store, {
        project_id: prj.id,
        text: `p${p} decision ${d}`,
        agent: agentOf,
      });
      if (d === 1) {
        retireDecision(store, decision.id, 1);
      }
      if (d === 2) {
        replaceDecision(store, decision.id, {
          version: 1,
          text: `p${p} decision ${d}, revised`,
        });
      }
    }
  }
  const counts = decisionProjectCounts(store);
  expect(counts.map((c) => c.project_id)).toEqual(
    store.listProjects().map((p) => p.id)
  );
  for (const id of ids) {
    const one = defined(counts.find((c) => c.project_id === id));
    expect(one.waiting).toBe(waitingDecisions(store, id).length);
    expect(one.settled).toBe(
      store.decisionsOf(id).filter((d) => d.state === "current").length
    );
  }
  // Not vacuous: the seed has waiting questions and settled decisions to count, and some to leave out.
  expect(counts.map((c) => [c.waiting, c.settled])).toEqual([
    [1, 0],
    [1, 1],
    [1, 1],
    [2, 2],
  ]);
  // The sidebar's Decisions count is the same rule, in the same pass.
  expect(waitingDecisionCount(store)).toBe(waitingDecisions(store).length);
  const response5 = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads`
  );
  const list = fields(await response5.json());
  expect(list.decisions_waiting).toBe(5);
});

test("the Decisions route carries every project's waiting and settled counts, for the project switch", async () => {
  const { dataDir, project } = world();
  const server = await start(dataDir);
  const call = await agent(server);
  // billing-svc: one question waiting on a decision, two decisions recorded, one of them then retired.
  const asked = await call("send_message", {
    project_path: project,
    body: ASK,
    agent_name: "Claude Code",
    agent_host: "claude-code",
  });
  await call("record_decision", {
    project_path: project,
    text: "Webhooks are verified first.",
    idempotency_key: "a",
  });
  const retired = await call("record_decision", {
    project_path: project,
    text: "Refunds stay a person's call.",
    idempotency_key: "b",
  });
  const response6 = await post(
    server,
    `/api/inbox/decisions/${String(fields(defined(retired).decision).id)}/retire`,
    {
      version: 1,
    }
  );
  expect(response6.status).toBe(200);
  // docs: a project with nothing to decide.
  const docs = join(dataDir, "..", "docs");
  mkdirSync(docs);
  await call("send_message", {
    project_path: docs,
    body: "The docs build is green.",
  });

  const response7 = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/projects`
  );
  const payload = fields(await response7.json());
  const projects = z
    .looseObject({ id: z.string(), name: z.string() })
    .array()
    .parse(payload.projects);
  const billing = defined(projects.find((p) => p.name === "billing-svc"));
  const quiet = defined(projects.find((p) => p.name === "docs"));
  const response8 = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/decisions?project=${quiet.id}`
  );
  const model = fields(await response8.json());
  // Asked from one project, every project's counts come back, in the sidebar's order.
  expect(model.project_counts).toEqual([
    { project_id: billing.id, waiting: 1, settled: 1 },
    { project_id: quiet.id, waiting: 0, settled: 0 },
  ]);
  expect(rows(model.project_counts).map((c) => c.project_id)).toEqual(
    projects.map((p) => p.id)
  );

  // The answer sent with its switch on: no longer waiting, one more settled.
  const key = z.string().parse(defined(rows(defined(asked).questions)[0]).key);
  const result8 = await thread(server, textValue(defined(asked).thread_id));
  const before = defined(
    questionSchema
      .array()
      .nonempty()
      .parse(defined(rows(fields(result8.thread).messages)[0]).questions)[0]
  );
  const answer = {
    v: 1,
    key,
    kind: before.kind,
    prompt: before.prompt,
    selected: ["Fail the job"],
  };
  await post(
    server,
    `/api/inbox/messages/${String(defined(asked).message_id)}/picks`,
    {
      questions: [{ key, revision: 0, answer }],
    }
  );
  await post(
    server,
    `/api/inbox/messages/${String(defined(asked).message_id)}/reply`,
    {
      idempotency_key: "send",
      questions: [{ key, revision: 1 }],
    }
  );
  const response9 = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/decisions?project=${billing.id}`
  );
  const after = fields(await response9.json());
  expect(rows(after.project_counts)[0]).toEqual({
    project_id: billing.id,
    waiting: 0,
    settled: 2,
  });
});
