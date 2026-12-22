/**
 * Archived threads out of the window's list (owner ruling 2026-10-12), through
 * the Inbox's real doors on a running Inbox (temp data dir, loopback), the
 * agent side over the official MCP client:
 *
 * - `GET /api/inbox/threads` without `archived` keeps them in Quiet, so an
 *   older window and the phone read what they read before;
 * - `?archived=exclude` (the window) leaves them out of every section;
 * - `GET /api/inbox/threads/archived` lists them newest archived first, a
 *   page at a time, with a project filter and per-project counts;
 * - Unarchive brings a thread back to the list and out of the archived set;
 * - a thread's own read carries its row, an archived thread's too;
 * - a thread that came back (an agent's reply_to after the archive line) is
 *   answerable without unarchiving: the answer reaches the agent's
 *   wait_for_reply, the event stream says its question is open, the
 *   Decisions count includes it, and once handled it is archived again.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { inOrder, attempts } from "@plannotator/ai/types";
import { z } from "zod";

import { startInboxServer } from "./inbox";
import type { InboxServer } from "./inbox";
import {
  threadSchema,
  sectionSchema,
  rowSchema,
  fields,
  defined,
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

const ListModelSchema = z.looseObject({
  sections: sectionSchema.array(),
  projects: z
    .looseObject({ id: z.string(), threads: z.number(), unread: z.number() })
    .array(),
});

const ArchivedModelSchema = z.looseObject({
  project: z.union([z.string(), z.literal(null)]),
  projects: z
    .looseObject({ id: z.string(), name: z.string(), archived: z.number() })
    .array(),
  total: z.number(),
  offset: z.number(),
  limit: z.number(),
  threads: rowSchema.array(),
});

const setup = async () => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "plannotator-inbox-archived-"))
  );
  roots.push(root);
  const billing = join(root, "billing");
  const docs = join(root, "docs");
  mkdirSync(billing, { recursive: true });
  mkdirSync(docs, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const client = new Client({ name: "inbox-archived-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`)
    )
  );
  clients.push(client);
  let n = 0;
  /** A new thread (each send names its own thread). */
  const send = async (
    projectPath: string,
    subject: string,
    body = "A note."
  ) => {
    n += 1;
    const sent = z
      .looseObject({
        structuredContent: z.looseObject({ thread_id: z.string() }),
      })
      .parse(
        await client.callTool({
          name: "send_message",
          arguments: {
            project_path: projectPath,
            agent_session: "ses_arch",
            agent_name: "Claude Code",
            thread: `t${n}`,
            subject,
            body,
          },
        })
      );
    const threadId = sent.structuredContent.thread_id;
    return {
      thread_id: threadId,
      project_id: defined(server.store.thread(threadId)).project.id,
    };
  };
  /** An agent's reply_to reply into a thread (archived or not). */
  const reply = async (
    projectPath: string,
    messageId: string,
    body: string
  ) => {
    const sent = z
      .looseObject({
        structuredContent: z.looseObject({ thread_id: z.string() }),
        isError: z.boolean().optional(),
      })
      .parse(
        await client.callTool({
          name: "send_message",
          arguments: {
            project_path: projectPath,
            agent_session: "ses_arch",
            agent_name: "Claude Code",
            reply_to: messageId,
            body,
          },
        })
      );
    expect(sent.isError ?? false).toBe(false);
    return sent.structuredContent;
  };
  return { server, client, billing, docs, send, reply };
};

const url = (server: InboxServer, path: string) =>
  `http://127.0.0.1:${server.port}${path}`;
const getJson = async (server: InboxServer, path: string): Promise<unknown> => {
  const response2 = await fetch(url(server, path));
  return await response2.json();
};
const resolve = async (
  server: InboxServer,
  threadId: string,
  resolved: boolean
) => {
  const res = await fetch(
    url(server, `/api/inbox/messages/${threadId}/resolve`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, resolved }),
    }
  );
  expect(res.status).toBe(200);
  // resolved_at has millisecond resolution: keep archive times apart so the order is the order archived.
  await Bun.sleep(5);
};
const ids = (rows: readonly { thread_id: string }[]) =>
  rows.map((r) => r.thread_id);
const allRows = (model: z.infer<typeof ListModelSchema>) =>
  model.sections.flatMap((s) => s.threads);

describe("archived threads", () => {
  test("the default list keeps them in Quiet; ?archived=exclude leaves them out of every section", async () => {
    const { server, billing, send } = await setup();
    const kept = await send(billing, "Kept");
    const gone = await send(billing, "Archived one");
    await resolve(server, gone.thread_id, true);

    const before = ListModelSchema.parse(
      await getJson(server, "/api/inbox/threads")
    );
    expect(
      defined(before.sections.find((s) => s.id === "quiet")).threads.map(
        (r) => r.thread_id
      )
    ).toContain(gone.thread_id);

    const model = ListModelSchema.parse(
      await getJson(server, "/api/inbox/threads?archived=exclude")
    );
    expect(model.sections.map((s) => s.id)).toEqual(
      before.sections.map((s) => s.id)
    );
    expect(ids(allRows(model))).toEqual([kept.thread_id]);
    // The sidebar's folder counts are the same either way.
    expect(model.projects).toEqual(before.projects);

    const bad = await fetch(url(server, "/api/inbox/threads?archived=hide"));
    expect(bad.status).toBe(422);
  });

  test("the archived set: newest archived first, per-project counts, a project filter", async () => {
    const { server, billing, docs, send } = await setup();
    const a = await send(billing, "First archived");
    const b = await send(docs, "Second archived");
    const c = await send(billing, "Third archived");
    await send(docs, "Still open");
    await resolve(server, a.thread_id, true);
    await resolve(server, b.thread_id, true);
    await resolve(server, c.thread_id, true);

    const all = ArchivedModelSchema.parse(
      await getJson(server, "/api/inbox/threads/archived")
    );
    expect(ids(all.threads)).toEqual([c.thread_id, b.thread_id, a.thread_id]);
    expect(all.total).toBe(3);
    expect(all.threads.every((r) => r.resolved_at !== null)).toBe(true);
    expect(all.projects).toEqual([
      { id: a.project_id, name: "billing", archived: 2 },
      { id: b.project_id, name: "docs", archived: 1 },
    ]);

    const onlyBilling = ArchivedModelSchema.parse(
      await getJson(
        server,
        `/api/inbox/threads/archived?project=${a.project_id}`
      )
    );
    expect(onlyBilling.project).toBe(a.project_id);
    expect(ids(onlyBilling.threads)).toEqual([c.thread_id, a.thread_id]);
    expect(onlyBilling.total).toBe(2);
    // The filter's choices stay every project with archived threads.
    expect(onlyBilling.projects).toHaveLength(2);
  });

  test("a page at a time: offset and limit, with the total beyond the page", async () => {
    const { server, billing, send } = await setup();
    const sent = [];
    for await (const i of attempts((indexLimit) => indexLimit < 5)) {
      sent.push(await send(billing, `Archived ${i}`));
    }
    for await (const s of inOrder(sent)) {
      await resolve(server, s.thread_id, true);
    }
    const newestFirst = [...sent].toReversed().map((s) => s.thread_id);

    const first = ArchivedModelSchema.parse(
      await getJson(server, "/api/inbox/threads/archived?limit=2")
    );
    expect(first).toMatchObject({ total: 5, offset: 0, limit: 2 });
    expect(ids(first.threads)).toEqual(newestFirst.slice(0, 2));
    const last = ArchivedModelSchema.parse(
      await getJson(server, "/api/inbox/threads/archived?offset=4&limit=2")
    );
    expect(ids(last.threads)).toEqual(newestFirst.slice(4));

    for await (const bad of inOrder([
      "limit=0",
      "limit=201",
      "limit=two",
      "offset=-1",
      "project=nope",
    ])) {
      const response = await fetch(
        url(server, `/api/inbox/threads/archived?${bad}`)
      );
      expect(response.status).toBe(422);
    }
  });

  test("Unarchive takes it out of the archived set and puts it back in the window's list", async () => {
    const { server, billing, send } = await setup();
    const t = await send(billing, "Comes back");
    await resolve(server, t.thread_id, true);
    const result = ArchivedModelSchema.parse(
      await getJson(server, "/api/inbox/threads/archived")
    );
    expect(result.total).toBe(1);

    await resolve(server, t.thread_id, false);
    const archived = ArchivedModelSchema.parse(
      await getJson(server, "/api/inbox/threads/archived")
    );
    expect(archived).toMatchObject({ total: 0, threads: [], projects: [] });
    const model = ListModelSchema.parse(
      await getJson(server, "/api/inbox/threads?archived=exclude")
    );
    const row = defined(
      allRows(model).find((r) => r.thread_id === t.thread_id)
    );
    expect(row.resolved_at).toBeNull();
    expect(row.section).not.toBe("quiet");
  });

  test("an agent's reply into an archived thread brings it back to the list and out of the archived set; it stays resolved", async () => {
    const { server, billing, send, reply } = await setup();
    const t = await send(billing, "Release notes");
    await resolve(server, t.thread_id, true);
    expect(
      ids(
        allRows(
          ListModelSchema.parse(
            await getJson(server, "/api/inbox/threads?archived=exclude")
          )
        )
      )
    ).not.toContain(t.thread_id);

    const back = await reply(
      billing,
      t.thread_id,
      "One more call.\n\n:::question\nShip it today?\n\n- [ ] Yes\n- [ ] No\n:::"
    );
    expect(back.thread_id).toBe(t.thread_id);
    const model = ListModelSchema.parse(
      await getJson(server, "/api/inbox/threads?archived=exclude")
    );
    const row = defined(
      allRows(model).find((r) => r.thread_id === t.thread_id)
    );
    // News again, placed by its question; still resolved until the person acts.
    expect(row).toMatchObject({
      section: "waiting",
      unread: true,
      agent_after_archive: true,
      back_from_archive: true,
    });
    expect(row.resolved_at).not.toBeNull();
    const result2 = ArchivedModelSchema.parse(
      await getJson(server, "/api/inbox/threads/archived")
    );
    expect(result2.total).toBe(0);
    // The default list (the phone) places it the same way.
    const phone = ListModelSchema.parse(
      await getJson(server, "/api/inbox/threads")
    );
    expect(
      defined(phone.sections.find((s) => s.id === "waiting")).threads.map(
        (r) => r.thread_id
      )
    ).toContain(t.thread_id);
    // Its read still says archived.
    const read = z
      .looseObject({
        thread: z.looseObject({
          resolved_at: z.union([z.string(), z.literal(null)]),
        }),
      })
      .parse(await getJson(server, `/api/inbox/threads/${t.thread_id}`));
    expect(read.thread.resolved_at).not.toBeNull();
  });

  test("a thread's read carries its row, an archived thread's too", async () => {
    const { server, billing, send } = await setup();
    const t = await send(billing, "Read me");
    await resolve(server, t.thread_id, true);
    const read = z
      .looseObject({ row: z.union([rowSchema, z.literal(null)]) })
      .parse(await getJson(server, `/api/inbox/threads/${t.thread_id}`));
    expect(read.row).toMatchObject({
      thread_id: t.thread_id,
      section: "quiet",
    });
    expect(defined(read.row).resolved_at).not.toBeNull();
  });

  test("a came-back thread is answerable without unarchiving; the answer reaches wait_for_reply; events and Decisions see the question open; handled, it is archived again", async () => {
    const { server, client, billing, send } = await setup();
    const t = await send(billing, "Release notes");
    await resolve(server, t.thread_id, true);
    const asked = z
      .looseObject({
        structuredContent: z.looseObject({ message_id: z.string() }),
      })
      .parse(
        await client.callTool({
          name: "send_message",
          arguments: {
            project_path: billing,
            agent_session: "ses_arch",
            agent_name: "Claude Code",
            reply_to: t.thread_id,
            body: ":::question\nShip it today?\n\nDecision: when answered\n\n- [ ] Yes\n- [ ] No\n:::",
          },
        })
      );
    const messageId = asked.structuredContent.message_id;

    // The event stream's question line, replayed from the start: open, so notifications and the sound fire.
    const controller = new AbortController();
    const events = await fetch(url(server, "/api/inbox/events?cursor=0"), {
      signal: controller.signal,
    });
    const reader = defined(events.body).getReader();
    let text = "";
    for await (const _ of attempts(
      () => !text.includes(messageId) || !text.includes('"kind":"question"')
    )) {
      const result3 = await reader.read();
      text += new TextDecoder().decode(result3.value);
    }
    controller.abort();
    const questionEvent = defined(
      text
        .split("\n")
        .find(
          (line) =>
            line.startsWith("data:") &&
            line.includes('"kind":"question"') &&
            line.includes(messageId)
        )
    );
    expect(
      fields(fields(JSON.parse(questionEvent.slice(5))).question).state
    ).toBe("open");

    // The Decisions count includes the came-back question.
    const list = z
      .looseObject({
        sections: sectionSchema.array(),
        projects: z
          .looseObject({
            id: z.string(),
            threads: z.number(),
            unread: z.number(),
          })
          .array(),
      })
      .and(z.looseObject({ decisions_waiting: z.number() }))
      .parse(await getJson(server, "/api/inbox/threads?archived=exclude"));
    expect(list.decisions_waiting).toBe(1);

    // The agent waits; the person answers without unarchiving.
    const waiting = client.callTool({
      name: "wait_for_reply",
      arguments: {
        thread_id: t.thread_id,
        agent_session: "ses_arch",
        timeout_seconds: 20,
      },
    });
    const thread = z
      .object({ thread: threadSchema })
      .parse(await getJson(server, `/api/inbox/threads/${t.thread_id}`));
    const [q] = defined(
      defined(thread.thread.messages.find((m) => m.id === messageId)).questions
    );
    const picked = await fetch(
      url(server, `/api/inbox/messages/${messageId}/picks`),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serverSession: server.serverSession,
          questions: [
            {
              key: defined(q).key,
              revision: defined(q).revision,
              answer: {
                v: 1,
                key: defined(q).key,
                kind: "single",
                prompt: "Ship it today?",
                selected: ["Yes"],
              },
            },
          ],
        }),
      }
    );
    expect(picked.status).toBe(200);
    const sent = await fetch(
      url(server, `/api/inbox/messages/${messageId}/reply`),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serverSession: server.serverSession,
          idempotency_key: "k-came-back",
          words: "Ship it.",
          questions: [
            { key: defined(q).key, revision: defined(q).revision + 1 },
          ],
        }),
      }
    );
    expect(sent.status).toBe(200);
    const got = z
      .looseObject({
        structuredContent: z.looseObject({
          status: z.string().optional(),
          reply: z.looseObject({ body: z.string() }).optional(),
        }),
      })
      .parse(await waiting);
    expect(got.structuredContent.reply?.body).toContain("Ship it.");
    // The agent has the reply, nothing waits: the thread is archived again, by itself, still resolved.
    const archived = ArchivedModelSchema.parse(
      await getJson(server, "/api/inbox/threads/archived")
    );
    expect(ids(archived.threads)).toContain(t.thread_id);
    expect(
      ids(
        allRows(
          ListModelSchema.parse(
            await getJson(server, "/api/inbox/threads?archived=exclude")
          )
        )
      )
    ).not.toContain(t.thread_id);
  });
});
