/**
 * The facts the window folds a thread by (design record "Land", not in this
 * repo), through the server's real doors: a running Inbox on loopback, the
 * MCP SDK client for the agent, real `fetch` for the window. The window's
 * thread (`GET /api/inbox/threads/:id`) carries each message's `seq` and, on
 * a person's reply, how many annotations it carried; what is new since the
 * last look is read from it BEFORE `/seen` is recorded. The MCP tools return
 * the thread unchanged. The window's side is proved in
 * packages/inbox/folding.test.tsx and tests/e2e/inbox-thread-folding.spec.ts.
 */
import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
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
import { z } from "zod";

import { startInboxServer } from "./inbox";
import type { InboxServer } from "./inbox";
import {
  threadSchema,
  defined,
  rows,
  textValue,
  numericValue,
  fields,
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

const world = async () => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "plannotator-inbox-folding-"))
  );
  roots.push(root);
  const project = join(root, "docs-site");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "plan.md"),
    "# Plan\n\nBuild the index at deploy.\n"
  );
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const client = new Client({ name: "inbox-folding-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`)
    )
  );
  clients.push(client);
  return { project, server, client };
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
  body: unknown
): Promise<Response> =>
  await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const windowThread = async (server: InboxServer, threadId: string) => {
  const response = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`
  );
  expect(response.status).toBe(200);
  return z.looseObject({ thread: threadSchema }).parse(await response.json())
    .thread;
};

test("the window's thread carries each message's seq: the event-log seq it was sent at, in thread order", async () => {
  const { project, server, client } = await world();
  const first = await call(client, "send_message", {
    project_path: project,
    body: "I looked at three ways to add search.",
    agent_session: "ses_A",
  });
  const second = await call(client, "send_message", {
    project_path: project,
    body: "Pushed the fix.",
    agent_session: "ses_A",
  });
  const thread = await windowThread(server, textValue(first.thread_id));
  expect(thread.messages.map((m) => m.seq)).toEqual([
    numericValue(first.cursor),
    numericValue(second.cursor),
  ]);
  expect(defined(defined(thread.messages[1]).seq)).toBeGreaterThan(
    defined(defined(thread.messages[0]).seq)
  );
  // A later write to the root (a look) does not change the root's seq: it is the first line's.
  const response2 = await post(
    server,
    `/api/inbox/threads/${String(first.thread_id)}/seen`,
    {}
  );
  expect(response2.status).toBe(200);
  const result2 = await windowThread(server, textValue(first.thread_id));
  expect(defined(result2.messages[0]).seq).toBe(numericValue(first.cursor));
});

test("read before the look, the payload tells which agent messages are new; after /seen, none are", async () => {
  const { project, server, client } = await world();
  const first = await call(client, "send_message", {
    project_path: project,
    body: "Two calls before I start.",
    agent_session: "ses_A",
  });
  // The person looks, then replies: everything before the reply is read.
  const response3 = await post(
    server,
    `/api/inbox/threads/${String(first.thread_id)}/seen`,
    {}
  );
  expect(response3.status).toBe(200);
  const reply = await post(
    server,
    `/api/inbox/messages/${String(first.message_id)}/reply`,
    { idempotency_key: "k1", words: "Pagefind is fine." }
  );
  expect(reply.status).toBe(200);
  const later = await call(client, "send_message", {
    project_path: project,
    body: "CI is green.",
    agent_session: "ses_A",
  });

  const before = await windowThread(server, textValue(first.thread_id));
  const [root] = before.messages;
  const lastPerson = defined(
    before.messages.findLast((m) => m.author.kind === "person")
  );
  const boundary = Math.max(
    defined(root).person_seen_seq ?? 0,
    defined(lastPerson.seq)
  );
  const fresh = before.messages
    .filter((m) => m.author.kind === "agent" && defined(m.seq) > boundary)
    .map((m) => m.id);
  expect(fresh).toEqual([textValue(later.message_id)]);

  const response4 = await post(
    server,
    `/api/inbox/threads/${String(first.thread_id)}/seen`,
    {}
  );
  expect(response4.status).toBe(200);
  const after = await windowThread(server, textValue(first.thread_id));
  expect(defined(after.messages[0]).person_seen_seq).toBe(
    numericValue(later.cursor)
  );
  expect(
    after.messages.filter(
      (m) =>
        m.author.kind === "agent" &&
        defined(m.seq) > defined(defined(after.messages[0]).person_seen_seq)
    )
  ).toEqual([]);
});

test("a person's reply says how many annotations it carried; an agent message carries no such field", async () => {
  const { project, server, client } = await world();
  const sent = await call(client, "send_message", {
    project_path: project,
    body: "The plan, for a look.",
    attachments: ["plan.md"],
    agent_session: "ses_A",
  });
  const attachmentId = z.string().parse(defined(rows(sent.attachments)[0]).id);
  for await (const id of inOrder(["ann-1", "ann-2"])) {
    const saved = await post(server, "/api/inbox/annotations", {
      attachment_id: attachmentId,
      version: "current",
      annotation: {
        id,
        type: "COMMENT",
        text: "Why?",
        originalText: "Build the index at deploy.",
        blockId: "block-1",
        startOffset: 0,
        endOffset: 0,
        createdA: 1,
      },
    });
    expect(saved.status).toBe(200);
  }
  const withNotes = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/reply`,
    {
      idempotency_key: "k1",
      words: "Two notes.",
      feedback: "# Feedback on the attached files\n\nWhy?",
      annotation_ids: ["ann-1", "ann-2"],
    }
  );
  expect(withNotes.status).toBe(200);
  const plain = await post(
    server,
    `/api/inbox/messages/${String(sent.message_id)}/reply`,
    { idempotency_key: "k2", words: "And one more thing." }
  );
  expect(plain.status).toBe(200);
  const thread = await windowThread(server, textValue(sent.thread_id));
  const [agentMessage, notes, words] = thread.messages;
  expect("sent_annotations" in defined(agentMessage)).toBe(false);
  expect(defined(notes).sent_annotations).toBe(2);
  expect(defined(words).sent_annotations).toBe(0);
});

test("the MCP tools return the thread unchanged: no seq, no sent_annotations", async () => {
  const { project, client } = await world();
  const sent = await call(client, "send_message", {
    project_path: project,
    body: "Hello.",
    agent_session: "ses_A",
  });
  const read = await call(client, "read_thread", {
    thread_id: sent.thread_id,
    agent_session: "ses_A",
  });
  const message = z
    .record(z.string(), z.unknown())
    .parse(rows(fields(read.thread).messages)[0]);
  expect("seq" in message).toBe(false);
  expect("sent_annotations" in message).toBe(false);
});
