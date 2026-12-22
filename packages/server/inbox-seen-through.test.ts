/**
 * The look capped at what the window showed (design record
 * "inbox-new-in-open-thread", approved 2026-10-12; not in this repo):
 * `POST /api/inbox/threads/:id/seen` takes an optional `through_seq`, the seq
 * of the newest message the window actually showed, and the look stops there.
 * Through the server's real doors: a running Inbox on loopback, the MCP SDK
 * client for the agent, real `fetch` for the window. The window's side is
 * proved in packages/inbox/seen-on-sight.test.tsx and
 * tests/e2e/inbox-seen-on-sight.spec.ts.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
import { rowSchema, threadSchema, defined } from "./test-values";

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
    mkdtempSync(join(tmpdir(), "plannotator-inbox-seen-through-"))
  );
  roots.push(root);
  const project = join(root, "billing-svc");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const client = new Client({
    name: "inbox-seen-through-test",
    version: "1.0.0",
  });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`)
    )
  );
  clients.push(client);
  const send = async (body: string) => {
    const result = z
      .looseObject({
        isError: z.boolean().optional(),
        content: z.looseObject({ text: z.string() }).array(),
        structuredContent: z.looseObject({
          thread_id: z.string(),
          message_id: z.string(),
          cursor: z.number(),
        }),
      })
      .parse(
        await client.callTool({
          name: "send_message",
          arguments: { project_path: project, body, agent_session: "ses_A" },
        })
      );
    if (result.isError === true) {
      throw new TypeError(defined(result.content[0]).text);
    }
    return result.structuredContent;
  };
  return { server, send };
};

const seen = async (
  server: InboxServer,
  threadId: string,
  body: Record<string, unknown>
): Promise<Response> =>
  await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}/seen`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );

const row = async (server: InboxServer, threadId: string) => {
  const response = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`
  );
  return z.looseObject({ row: rowSchema }).parse(await response.json()).row;
};

const windowThread = async (server: InboxServer, threadId: string) => {
  const response = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`
  );
  return z
    .looseObject({ thread: threadSchema, cursor: z.number() })
    .parse(await response.json());
};

test("through_seq stops the look at that message: a later agent message stays new", async () => {
  const { server, send } = await world();
  const first = await send("The refund webhook is wired.");
  await send("Retries are on, three attempts.");
  const capped = await seen(server, first.thread_id, {
    through_seq: first.cursor,
  });
  expect(capped.status).toBe(200);
  expect(
    z.looseObject({ thread: rowSchema }).parse(await capped.json()).thread
  ).toMatchObject({ section: "new", unseen: 1, unread: true });
});

test("the race: a message that lands after the window read the thread is not marked seen by the look", async () => {
  const { server, send } = await world();
  const first = await send("The refund webhook is wired.");
  const read = await windowThread(server, first.thread_id);
  const shown = Math.max(...read.thread.messages.map((m) => m.seq ?? 0));
  // The agent writes between the window's read and its look.
  await send("One more thing: the 409 path retries.");
  const response2 = await seen(server, first.thread_id, { through_seq: shown });
  expect(response2.status).toBe(200);
  expect(await row(server, first.thread_id)).toMatchObject({
    section: "new",
    unseen: 1,
  });
  // Seen on sight: the window shows it and records the look up to it.
  const after = await windowThread(server, first.thread_id);
  const newest = Math.max(...after.thread.messages.map((m) => m.seq ?? 0));
  const response3 = await seen(server, first.thread_id, {
    through_seq: newest,
  });
  expect(response3.status).toBe(200);
  expect(await row(server, first.thread_id)).toMatchObject({
    section: "quiet",
    unseen: 0,
    unread: false,
  });
});

test("without through_seq (an older window, the phone door): every agent message so far, as before", async () => {
  const { server, send } = await world();
  const first = await send("The refund webhook is wired.");
  await send("Retries are on.");
  const response4 = await seen(server, first.thread_id, {});
  expect(response4.status).toBe(200);
  expect(await row(server, first.thread_id)).toMatchObject({
    section: "quiet",
    unseen: 0,
  });
  // null counts as absent.
  await send("And the dashboard shows them.");
  const response5 = await seen(server, first.thread_id, { through_seq: null });
  expect(response5.status).toBe(200);
  expect(await row(server, first.thread_id)).toMatchObject({ unseen: 0 });
});

test("a through_seq behind the recorded look never lowers it and writes nothing", async () => {
  const { server, send } = await world();
  const first = await send("The refund webhook is wired.");
  await send("Retries are on.");
  const response6 = await seen(server, first.thread_id, {});
  expect(response6.status).toBe(200);
  const before = await windowThread(server, first.thread_id);
  const response7 = await seen(server, first.thread_id, {
    through_seq: first.cursor,
  });
  expect(response7.status).toBe(200);
  const after = await windowThread(server, first.thread_id);
  expect(after.cursor).toBe(before.cursor);
  expect(await row(server, first.thread_id)).toMatchObject({ unseen: 0 });
  // Zero is a valid seq and covers nothing.
  const response8 = await seen(server, first.thread_id, { through_seq: 0 });
  expect(response8.status).toBe(200);
  const result2 = await windowThread(server, first.thread_id);
  expect(result2.cursor).toBe(before.cursor);
});

test("a through_seq past the newest message is the newest message", async () => {
  const { server, send } = await world();
  const first = await send("The refund webhook is wired.");
  await send("Retries are on.");
  const response9 = await seen(server, first.thread_id, {
    through_seq: 9_000_000,
  });
  expect(response9.status).toBe(200);
  expect(await row(server, first.thread_id)).toMatchObject({
    section: "quiet",
    unseen: 0,
  });
});

test("a through_seq that is not a whole number of 0 or more is refused and writes nothing", async () => {
  const { server, send } = await world();
  const first = await send("The refund webhook is wired.");
  const result3 = await windowThread(server, first.thread_id);
  const before = result3.cursor;
  for await (const bad of inOrder(["12", -1, 1.5, true, [3]])) {
    const response = await seen(server, first.thread_id, { through_seq: bad });
    expect(response.status).toBe(422);
    expect(
      z
        .looseObject({ code: z.string(), field: z.string() })
        .parse(await response.json())
    ).toMatchObject({ code: "validation_error", field: "through_seq" });
  }
  const result4 = await windowThread(server, first.thread_id);
  expect(result4.cursor).toBe(before);
  expect(await row(server, first.thread_id)).toMatchObject({ unseen: 1 });
});
