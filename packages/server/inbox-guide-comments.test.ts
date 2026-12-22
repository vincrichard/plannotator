/**
 * Comments on a guided review's diffs in the Plannotator Inbox, proved through
 * the server's real doors: a running Inbox on loopback, the MCP SDK client
 * over streamable HTTP for the agent (submit_guide, wait_for_reply), and real
 * `fetch` for the window. Every test has its own temp data dir. The browser
 * side (the guide reader's line comments, the panel, the chip, Send) is
 * proved in tests/e2e/inbox-guides.spec.ts.
 */
import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { inOrder } from "@plannotator/ai/types";
import { FIXTURE_V1_FOCUSED } from "@plannotator/core/guide-format-fixtures";
import { z } from "zod";

import { attachmentFeedback } from "../inbox/attachments";
import { startInboxServer } from "./inbox";
import type { InboxServer } from "./inbox";
import { GUIDE_BRIEF_EXAMPLE } from "./inbox-guides";
import {
  annotationSchema,
  fields,
  defined,
  textValue,
  rows,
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

const world = () => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "plannotator-inbox-guide-comments-"))
  );
  roots.push(root);
  const project = join(root, "ledger");
  mkdirSync(project, { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], {
    cwd: project,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  writeFileSync(join(project, "notes.md"), "# Notes\n");
  return { root, project, dataDir: join(root, "data") };
};

const start = async (dataDir: string): Promise<InboxServer> => {
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  return server;
};

const agent = async (server: InboxServer): Promise<Client> => {
  const client = new Client({
    name: "inbox-guide-comments-test",
    version: "1.0.0",
  });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`)
    )
  );
  clients.push(client);
  return client;
};

const call = async (
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const result = z
    .looseObject({
      isError: z.boolean().optional(),
      content: z.looseObject({ text: z.string() }).array(),
      structuredContent: z.record(z.string(), z.unknown()),
    })
    .parse(await client.callTool({ name, arguments: args }));
  if (result.isError === true) {
    throw new TypeError(defined(result.content[0]).text);
  }
  return result.structuredContent;
};

const post = async (
  server: InboxServer,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Response> =>
  await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const pending = async (server: InboxServer, threadId: string) => {
  const response = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}/attachments`
  );
  const model = z
    .looseObject({ annotations: annotationSchema.array() })
    .parse(await response.json());
  const pendingRecords = server.store.pendingAnnotations(threadId);
  const returnedAnnotations: readonly unknown[] = model.annotations;
  expect(returnedAnnotations).toEqual(pendingRecords);
  return pendingRecords;
};

/** A line comment as the guide reader makes it (the review app's CodeAnnotation). */
const comment = (overrides: Record<string, unknown> = {}) => ({
  id: "ann-guide-1",
  type: "comment",
  scope: "line",
  filePath: "src/auth.ts",
  lineStart: 1,
  lineEnd: 1,
  side: "new",
  text: "Refresh before it expires, not after.",
  selectedText: "new",
  createdAt: 1,
  ...overrides,
});

const sendGuide = async (client: Client, project: string) =>
  await call(client, "submit_guide", {
    project_path: project,
    ...GUIDE_BRIEF_EXAMPLE,
    agent_session: "ses_guide",
    agent_name: "Pi",
    agent_host: "pi",
  });

test("a comment on a guide's diff is kept with the thread's annotations, edits in place, and is removed", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const client = await agent(server);
  const sent = await sendGuide(client, project);

  const saved = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/guide/annotations`,
    { annotation: comment() }
  );
  expect(saved.status).toBe(200);
  const record = z
    .looseObject({ annotation: annotationSchema })
    .parse(await saved.json()).annotation;
  expect(record).toMatchObject({
    message_id: sent.message_id,
    thread_id: sent.thread_id,
    attachment_id: "",
    path: "src/auth.ts",
    version: fields(sent.guide).sha256,
    guide: {
      title: "Token refresh",
      file: "src/auth.ts",
      side: "new",
      line_start: 1,
      line_end: 1,
    },
    sent_reply_id: null,
  });
  expect(await pending(server, textValue(sent.thread_id))).toHaveLength(1);

  // An edit (same id) replaces the text and keeps when it was made.
  const edited = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/guide/annotations`,
    { annotation: comment({ text: "Refresh a minute early." }) }
  );
  expect(edited.status).toBe(200);
  const after = z
    .looseObject({ annotation: annotationSchema })
    .parse(await edited.json()).annotation;
  expect(after.annotation.text).toBe("Refresh a minute early.");
  expect(after.created_at).toBe(record.created_at);
  expect(await pending(server, textValue(sent.thread_id))).toHaveLength(1);

  // Kept on disk as an additive annotation line.
  const projectDir = join(
    dataDir,
    "inbox",
    "projects",
    defined(readdirSync(join(dataDir, "inbox", "projects"))[0])
  );
  const lines = readFileSync(join(projectDir, "annotations.jsonl"), "utf-8")
    .trim()
    .split("\n")
    .map((line) => fields(JSON.parse(line)));
  expect(lines.map((line) => line.kind)).toEqual(["annotation", "annotation"]);
  expect(fields(fields(defined(lines[1]).record).guide).file).toBe(
    "src/auth.ts"
  );

  // Removed: no longer pending, and closed to edits.
  const response2 = await post(
    server,
    `/api/inbox/annotations/ann-guide-1/remove`,
    {}
  );
  expect(response2.status).toBe(200);
  expect(await pending(server, textValue(sent.thread_id))).toHaveLength(0);
  const reopen = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/guide/annotations`,
    { annotation: comment() }
  );
  expect(reopen.status).toBe(409);
  expect(
    z.looseObject({ code: z.string() }).parse(await reopen.json()).code
  ).toBe("annotation_closed");
});

test("a comment is refused on a file not in the guide, a bad side or range, a message with no guide, another site and a stale tab", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const client = await agent(server);
  const sent = await sendGuide(client, project);
  const plain = await call(client, "send_message", {
    project_path: project,
    body: "No guide here.",
    attachments: ["notes.md"],
    thread: "plain",
  });
  const route = `/api/inbox/messages/${String(sent.message_id)}/guide/annotations`;
  const refused = async (
    path: string,
    annotation: unknown,
    status: number,
    code: string,
    headers: Record<string, string> = {}
  ) => {
    const answer = await post(server, path, { annotation }, headers);
    expect(answer.status).toBe(status);
    expect(
      z.looseObject({ code: z.string() }).parse(await answer.json()).code
    ).toBe(code);
  };

  await refused(
    route,
    comment({ filePath: "src/nope.ts" }),
    422,
    "validation_error"
  );
  await refused(route, comment({ side: "both" }), 422, "validation_error");
  await refused(
    route,
    comment({ lineStart: 3, lineEnd: 2 }),
    422,
    "validation_error"
  );
  await refused(route, comment({ scope: "file" }), 422, "validation_error");
  // Lines the guide's patch does not show: the brief's src/auth.ts hunk is new line 1 only.
  const outside = await post(server, route, {
    annotation: comment({ lineStart: 9999, lineEnd: 100_000 }),
  });
  expect(outside.status).toBe(422);
  expect(
    z.looseObject({ error: z.string() }).parse(await outside.json()).error
  ).toContain(
    "lines 9999-100000 on the new side of src/auth.ts is not in one hunk"
  );
  await refused(
    route,
    comment({ lineStart: 2, lineEnd: 2 }),
    422,
    "validation_error"
  );
  await refused(
    route,
    comment({ side: "old", lineStart: 1, lineEnd: 2 }),
    422,
    "validation_error"
  );
  await refused(
    `/api/inbox/messages/${String(plain.message_id)}/guide/annotations`,
    comment(),
    404,
    "guide_not_found"
  );
  await refused(
    `/api/inbox/messages/msg_00000000000000000000000000/guide/annotations`,
    comment(),
    404,
    "message_not_found"
  );
  const crossSite = await post(
    server,
    route,
    { annotation: comment() },
    { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }
  );
  expect(crossSite.status).toBe(403);
  const response3 = await post(server, route, {
    serverSession: "an-older-inbox",
    annotation: comment(),
  });
  expect(response3.status).toBe(409);
  expect(await pending(server, textValue(sent.thread_id))).toHaveLength(0);

  // A guide comment's id is not an attachment annotation's, nor the other way round.
  const response4 = await post(server, route, { annotation: comment() });
  expect(response4.status).toBe(200);
  const viaAttachment = await post(server, "/api/inbox/annotations", {
    attachment_id: defined(rows(plain.attachments)[0]).id,
    version: "current",
    annotation: { id: "ann-guide-1", text: "x" },
  });
  expect(viaAttachment.status).toBe(422);
  const response5 = await post(server, "/api/inbox/annotations", {
    attachment_id: defined(rows(plain.attachments)[0]).id,
    version: "current",
    annotation: { id: "ann-file-1", text: "x" },
  });
  expect(response5.status).toBe(200);
  await refused(route, comment({ id: "ann-file-1" }), 422, "validation_error");
});

test("a resolved thread takes no new comment and no edit (409) until it is reopened", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const client = await agent(server);
  const sent = await sendGuide(client, project);
  const route = `/api/inbox/messages/${String(sent.message_id)}/guide/annotations`;
  const response6 = await post(server, route, { annotation: comment() });
  expect(response6.status).toBe(200);
  const response7 = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/resolve`,
    {
      resolved: true,
    }
  );
  expect(response7.status).toBe(200);
  for await (const annotation of inOrder([
    comment({ id: "ann-guide-new" }),
    comment({ text: "An edit." }),
  ])) {
    const answer = await post(server, route, { annotation });
    expect(answer.status).toBe(409);
    expect(
      z.looseObject({ code: z.string() }).parse(await answer.json()).code
    ).toBe("thread_resolved");
  }
  const response8 = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/resolve`,
    {
      resolved: false,
    }
  );
  expect(response8.status).toBe(200);
  const response9 = await post(server, route, {
    annotation: comment({ text: "An edit." }),
  });
  expect(response9.status).toBe(200);
});

test("Send carries the comments as the review app's export under the guided review's heading; the agent's wait_for_reply returns it, and a sent comment is closed", async () => {
  const { project, dataDir } = world();
  let server = await start(dataDir);
  let client = await agent(server);
  const sent = await sendGuide(client, project);
  const route = `/api/inbox/messages/${String(sent.message_id)}/guide/annotations`;
  const response10 = await post(server, route, { annotation: comment() });
  expect(response10.status).toBe(200);
  const response11 = await post(server, route, {
    annotation: comment({
      id: "ann-guide-2",
      filePath: "package.json",
      side: "old",
      text: "Keep the empty object.",
      selectedText: "{}",
    }),
  });
  expect(response11.status).toBe(200);

  // A restart reads them back from annotations.jsonl.
  server.stop();
  servers.splice(servers.indexOf(server), 1);
  await client.close();
  server = await start(dataDir);
  client = await agent(server);
  const records = await pending(server, textValue(sent.thread_id));
  expect(records.map((r) => r.id).toSorted()).toEqual([
    "ann-guide-1",
    "ann-guide-2",
  ]);

  // The window builds the feedback text exactly as on Send (packages/inbox/attachments.ts).
  const feedback = attachmentFeedback(records, [], new Map(), project);
  const reply = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/reply`,
    {
      idempotency_key: "send-1",
      words: "Two notes on the diff.",
      feedback,
      annotation_ids: records.map((r) => r.id),
    }
  );
  expect(reply.status).toBe(200);
  const { body } = z
    .looseObject({ reply: z.looseObject({ body: z.string() }) })
    .parse(await reply.json()).reply;
  expect(body.indexOf("Two notes on the diff.")).toBeLessThan(
    body.indexOf("# Feedback on the guided review")
  );
  for (const part of [
    "Token refresh",
    "## src/auth.ts",
    "### Line 1 (new)",
    "Refresh before it expires, not after.",
    "```\nnew\n```",
    "## package.json",
    "### Line 1 (old)",
    "Keep the empty object.",
    "```\n{}\n```",
  ]) {
    expect(body).toContain(part);
  }

  // Sent: no longer pending, closed to edits and removal.
  expect(await pending(server, textValue(sent.thread_id))).toHaveLength(0);
  const late = await post(server, route, {
    annotation: comment({ text: "late" }),
  });
  expect(late.status).toBe(409);
  const response12 = await post(
    server,
    `/api/inbox/annotations/ann-guide-1/remove`,
    {}
  );
  expect(response12.status).toBe(409);

  // The agent that sent the guide reads the reply with the comments.
  const answer = await call(client, "wait_for_reply", {
    thread_id: sent.thread_id,
    agent_session: "ses_guide",
    timeout_seconds: 5,
  });
  expect(JSON.stringify(answer)).toContain(
    "Refresh before it expires, not after."
  );
  expect(JSON.stringify(answer)).toContain("src/auth.ts");
});

test("focused guide comments attach to captured context, including unchanged lines outside a changed file's hunks", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const client = await agent(server);
  const snapshot = structuredClone(FIXTURE_V1_FOCUSED);
  defined(snapshot.guide.sections[0]).diffs.push({
    id: "support",
    file: "src/auth.ts",
    kind: "context",
    newRange: { start: 80, end: 81 },
    source: "function support() {\n  return true;",
  });
  const sent = await call(client, "submit_guide", {
    project_path: project,
    snapshot,
  });
  const route = `/api/inbox/messages/${String(sent.message_id)}/guide/annotations`;
  const response13 = await post(server, route, {
    annotation: comment({
      id: "ann-context",
      filePath: "src/caller.ts",
      lineStart: 10,
      lineEnd: 11,
    }),
  });
  expect(response13.status).toBe(200);
  const response14 = await post(server, route, {
    annotation: comment({ id: "ann-support", lineStart: 80, lineEnd: 81 }),
  });
  expect(response14.status).toBe(200);
  const refused = [
    { filePath: "src/caller.ts", lineStart: 9, lineEnd: 11 },
    { filePath: "src/caller.ts", side: "old", lineStart: 10, lineEnd: 11 },
    { lineStart: 79, lineEnd: 81 },
    { side: "old", lineStart: 80, lineEnd: 81 },
  ];
  for await (const inputFields of inOrder(refused)) {
    const response15 = await post(server, route, {
      annotation: comment({ id: "ann-refused", ...inputFields }),
    });
    expect(response15.status).toBe(422);
  }
  const annotations = await pending(server, textValue(sent.thread_id));
  expect(annotations).toHaveLength(2);
  expect(defined(annotations[0]).guide).toMatchObject({
    file: "src/caller.ts",
    side: "new",
    line_start: 10,
    line_end: 11,
  });
});
