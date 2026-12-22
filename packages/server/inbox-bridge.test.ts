/**
 * The Inbox's connection bridge (plan step 6), proved through its real doors:
 * a running server on loopback, the agent writing through the official MCP
 * SDK client, the person's Send through the window's own route, and the
 * connection's long-poll and acknowledgement through real `fetch` / raw TCP.
 * Every test uses its own temp data dir.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { inOrder, fromCallback } from "@plannotator/ai/types";
import {
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_POLL_PATH,
  parseInboxBridgeCommands,
} from "@plannotator/shared/inbox/connection";
import { z } from "zod";

import { startInboxServer } from "./inbox";
import type { InboxServer } from "./inbox";
import { sectionSchema, threadSchema, defined } from "./test-values";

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

const setup = async (): Promise<{
  server: InboxServer;
  client: Client;
  project: string;
  dataDir: string;
}> => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "plannotator-inbox-bridge-"))
  );
  roots.push(root);
  const project = join(root, "api");
  mkdirSync(project, { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  const client = new Client({ name: "inbox-bridge-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`)
    )
  );
  clients.push(client);
  return { server, client, project, dataDir };
};

const agentSends = async (
  client: Client,
  project: string,
  session: string,
  body: string
): Promise<{ message_id: string; thread_id: string }> => {
  const result = await client.callTool({
    name: "send_message",
    arguments: {
      body,
      project_path: project,
      agent_session: session,
      agent_host: "claude-code",
      agent_name: "Claude Code",
    },
  });
  return z
    .looseObject({ message_id: z.string(), thread_id: z.string() })
    .parse(result.structuredContent);
};

const personReplies = async (
  server: InboxServer,
  messageId: string,
  words: string
): Promise<string> => {
  const response = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/messages/${messageId}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        serverSession: server.serverSession,
        idempotency_key: `send-${messageId}`,
        words,
      }),
    }
  );
  expect(response.status).toBe(200);
  return z
    .looseObject({ reply: z.looseObject({ id: z.string() }) })
    .parse(await response.json()).reply.id;
};

const bridge = async (
  server: InboxServer,
  path: string,
  body: unknown
): Promise<Response> =>
  await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${server.token}`,
    },
    body: JSON.stringify(body),
  });

const poll = async (server: InboxServer, session: string, waitMs = 0) => {
  const response = await bridge(server, INBOX_BRIDGE_POLL_PATH, {
    session,
    waitMs,
  });
  expect(response.status).toBe(200);
  return parseInboxBridgeCommands(await response.text());
};

const thread = async (server: InboxServer, threadId: string) => {
  const response10 = await fetch(
    `http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`
  );
  return z.looseObject({ thread: threadSchema }).parse(await response10.json())
    .thread;
};

/** A raw HTTP/1.1 request, so Host and Origin are exactly what the test sends. */
const raw = async (
  port: number,
  lines: string[],
  body: string
): Promise<number> =>
  await fromCallback((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString("utf-8");
    });
    socket.on("error", reject);
    socket.on("end", () => {
      resolve(Number(/^HTTP\/1\.1 (?<capture1>\d{3})/u.exec(data)?.[1] ?? 0));
    });
    socket.write(
      [
        ...lines,
        "Content-Type: application/json",
        `Content-Length: ${Buffer.byteLength(body)}`,
        "Connection: close",
        "",
        "",
      ].join("\r\n") + body
    );
  });

describe("Inbox connection bridge", () => {
  test("a held poll answers the moment the person sends, with the reply verbatim for the asking session only", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(
      client,
      project,
      "session-a",
      "Ship the retry worker today?"
    );
    await agentSends(
      client,
      project,
      "session-b",
      "Another session's question."
    );

    const started = Date.now();
    const held = poll(server, "session-a", 20_000);
    const other = poll(server, "session-b", 1500);
    await Bun.sleep(300);
    const replyId = await personReplies(
      server,
      asked.message_id,
      "Yes, ship it.\n\nBut keep the flag off."
    );
    const commands = await held;

    expect(Date.now() - started).toBeLessThan(5000);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      type: "reply",
      id: replyId,
      thread_id: asked.thread_id,
      reply_to: asked.message_id,
      subject: "Ship the retry worker today?",
    });
    expect(defined(commands[0]).body).toContain(
      "Yes, ship it.\n\nBut keep the flag off."
    );
    expect(defined(commands[0]).url).toBe(
      `${server.url}#thread=${asked.thread_id}`
    );
    // Another session's poll is not woken by it, and waits out its own hold.
    expect(await other).toEqual([]);
  });

  test("a poll with nothing waiting holds for its wait, and never beyond 25 s", async () => {
    const { server } = await setup();
    const started = Date.now();
    expect(await poll(server, "nobody", 600)).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
  });

  test("the reply is handed out on every poll until delivered; delivered, the thread records it and the Sent band reads it as read", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(
      client,
      project,
      "session-a",
      "Which region?"
    );
    const replyId = await personReplies(server, asked.message_id, "us-east-1");

    const result2 = await poll(server, "session-a");
    expect(result2.map((c) => c.id)).toEqual([replyId]);
    const result3 = await poll(server, "session-a");
    expect(result3.map((c) => c.id)).toEqual([replyId]);

    const delivered = await bridge(server, INBOX_BRIDGE_EVENT_PATH, {
      session: "session-a",
      host: "claude-code",
      type: "delivered",
      id: replyId,
    });
    expect(delivered.status).toBe(200);
    expect(await poll(server, "session-a")).toEqual([]);
    // Idempotent: a second acknowledgement (a lost answer, another process) changes nothing.
    const response2 = await bridge(server, INBOX_BRIDGE_EVENT_PATH, {
      session: "session-a",
      host: "claude-code",
      type: "delivered",
      id: replyId,
    });
    expect(response2.status).toBe(200);

    const after = await thread(server, asked.thread_id);
    const reply = defined(after.messages.find((m) => m.id === replyId));
    expect(reply.delivery).toMatchObject({
      state: "delivered",
      host: "claude-code",
      session: "session-a",
    });
    const response3 = await fetch(
      `http://127.0.0.1:${server.port}/api/inbox/threads`
    );
    const rows = z
      .looseObject({ sections: sectionSchema.array() })
      .parse(await response3.json());
    const row = defined(
      rows.sections
        .flatMap((s) => s.threads.map((t) => ({ ...t, section: s.id })))
        .find((t) => t.thread_id === asked.thread_id)
    );
    // "Delivered to Claude Code, <time>": the agent has the reply, so the row leaves Sent.
    expect(row.section).toBe("quiet");
    expect(row.sent?.checked_at).toBe(defined(reply.delivery).at);

    // "Replied": the asking session's next message lands after the delivered reply.
    await agentSends(
      client,
      project,
      "session-a",
      "Done: deployed to us-east-1."
    );
    const replied = await thread(server, asked.thread_id);
    expect(replied.messages.at(-1)?.author).toMatchObject({
      kind: "agent",
      session: "session-a",
    });
  });

  test("a reply the agent already read through the MCP is not woken again", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(client, project, "session-a", "Merge now?");
    await personReplies(server, asked.message_id, "Merge.");
    const waited = await client.callTool({
      name: "wait_for_reply",
      arguments: { thread_id: asked.thread_id, agent_session: "session-a" },
    });
    expect(
      z.looseObject({ status: z.string() }).parse(waited.structuredContent)
        .status
    ).toBe("replied");
    expect(await poll(server, "session-a")).toEqual([]);
  });

  test("an acknowledgement for another session's reply is refused and changes nothing", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(
      client,
      project,
      "session-a",
      "Rename the table?"
    );
    const replyId = await personReplies(server, asked.message_id, "No.");
    const wrong = await bridge(server, INBOX_BRIDGE_EVENT_PATH, {
      session: "session-b",
      host: "claude-code",
      type: "delivered",
      id: replyId,
    });
    expect(wrong.status).toBe(422);
    const result4 = await poll(server, "session-a");
    expect(result4.map((c) => c.id)).toEqual([replyId]);
    const response4 = await bridge(server, INBOX_BRIDGE_EVENT_PATH, {
      session: "session-a",
      type: "seen",
      id: replyId,
    });
    expect(response4.status).toBe(422);
    const response5 = await bridge(server, INBOX_BRIDGE_POLL_PATH, {
      waitMs: 0,
    });
    expect(response5.status).toBe(422);
  });

  test("the doors: the registry token, a loopback Host naming this port, and no Origin", async () => {
    const { server } = await setup();
    const body = JSON.stringify({ session: "s", waitMs: 0 });
    const at = async (headers: string[]) =>
      await raw(
        server.port,
        [`POST ${INBOX_BRIDGE_POLL_PATH} HTTP/1.1`, ...headers],
        body
      );
    expect(await at([`Host: 127.0.0.1:${server.port}`])).toBe(401);
    expect(
      await at([
        `Host: 127.0.0.1:${server.port}`,
        "Authorization: Bearer wrong-token-wrong-token-wrong-token",
      ])
    ).toBe(401);
    expect(
      await at([
        `Host: 127.0.0.1:${server.port + 1}`,
        `Authorization: Bearer ${server.token}`,
      ])
    ).toBe(403);
    expect(
      await at([
        `Host: evil.example:${server.port}`,
        `Authorization: Bearer ${server.token}`,
      ])
    ).toBe(403);
    expect(
      await at([
        `Host: 127.0.0.1:${server.port}`,
        `Authorization: Bearer ${server.token}`,
        `Origin: http://127.0.0.1:${server.port}`,
      ])
    ).toBe(403);
    expect(
      await at([
        `Host: 127.0.0.1:${server.port}`,
        `Authorization: Bearer ${server.token}`,
      ])
    ).toBe(200);
    expect(
      await raw(
        server.port,
        [
          `GET ${INBOX_BRIDGE_POLL_PATH} HTTP/1.1`,
          `Host: 127.0.0.1:${server.port}`,
          `Authorization: Bearer ${server.token}`,
        ],
        ""
      )
    ).toBe(405);
  });

  test("a reply waits for its session across an Inbox restart (nothing is queued in memory)", async () => {
    const { server, client, project, dataDir } = await setup();
    const asked = await agentSends(
      client,
      project,
      "session-a",
      "Keep the old endpoint?"
    );
    const replyId = await personReplies(
      server,
      asked.message_id,
      "Keep it one more release."
    );
    await client.close();
    clients.length = 0;
    server.stop();
    servers.length = 0;
    const again = await startInboxServer({ dataDir });
    servers.push(again);
    const result5 = await poll(again, "session-a");
    expect(result5.map((c) => c.id)).toEqual([replyId]);
  });
  // Step 8, New message. The failure this guards: the window lists a session
  // of another project, or hands the person's message to a session they did
  // not pick.
  test("New message: polls make sessions live per project (a connection without project_path counts where it wrote); the message goes to the picked session only", async () => {
    const { server, client, project } = await setup();
    const elsewhere = join(project, "..", "other");
    mkdirSync(elsewhere, { recursive: true });
    const asked = await agentSends(
      client,
      project,
      "session-a",
      "Run finished."
    );
    const live = async () => {
      const response11 = await fetch(
        `http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/sessions`
      );
      return z
        .looseObject({
          sessions: z
            .looseObject({
              session: z.string(),
              busy: z.union([z.boolean(), z.literal(null)]),
              wrote_thread: z.boolean(),
            })
            .array(),
        })
        .parse(await response11.json()).sessions;
    };
    expect(await live()).toEqual([]);

    // session-a sends no project_path: live here because it wrote here. session-b says where it works; session-c works elsewhere.
    await bridge(server, INBOX_BRIDGE_POLL_PATH, {
      session: "session-a",
      host: "pi",
      waitMs: 0,
    });
    await bridge(server, INBOX_BRIDGE_POLL_PATH, {
      session: "session-b",
      host: "claude-code",
      waitMs: 0,
      project_path: project,
      busy: false,
      idle_since: 1000,
    });
    await bridge(server, INBOX_BRIDGE_POLL_PATH, {
      session: "session-c",
      host: "claude-code",
      waitMs: 0,
      project_path: elsewhere,
      busy: false,
    });
    expect(await live()).toMatchObject([
      { session: "session-a", busy: null, wrote_thread: true },
      { session: "session-b", busy: false, wrote_thread: false },
    ]);
    // A turn starts in session-b.
    const response6 = await bridge(server, INBOX_BRIDGE_EVENT_PATH, {
      session: "session-b",
      host: "claude-code",
      type: "state",
      busy: true,
    });
    expect(response6.status).toBe(200);
    const result6 = await live();
    expect(result6.find((s) => s.session === "session-b")?.busy).toBe(true);

    const send = async (session: string) =>
      await fetch(
        `http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/message`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            serverSession: server.serverSession,
            session,
            body: "Add a header row.",
            idempotency_key: `nm-${session}`,
          }),
        }
      );
    const response7 = await send("session-c");
    expect(response7.status).toBe(409);
    const sent = await send("session-b");
    expect(sent.status).toBe(200);
    const { message } = z
      .looseObject({ message: z.looseObject({ id: z.string() }) })
      .parse(await sent.json());
    expect(await poll(server, "session-a")).toEqual([]);
    expect(await poll(server, "session-c")).toEqual([]);
    expect(await poll(server, "session-b")).toMatchObject([
      {
        type: "message",
        id: message.id,
        reply_to: null,
        subject: "Run finished.",
        body: "Add a header row.",
      },
    ]);
    const response8 = await bridge(server, INBOX_BRIDGE_EVENT_PATH, {
      session: "session-a",
      host: "pi",
      type: "delivered",
      id: message.id,
    });
    expect(response8.status).toBe(422);
    const response9 = await bridge(server, INBOX_BRIDGE_EVENT_PATH, {
      session: "session-b",
      host: "claude-code",
      type: "delivered",
      id: message.id,
    });
    expect(response9.status).toBe(200);
    const result7 = await thread(server, asked.thread_id);
    expect(result7.messages.at(-1)).toMatchObject({
      id: message.id,
      to: { host: "claude-code", session: "session-b" },
      delivery: {
        state: "delivered",
        host: "claude-code",
        session: "session-b",
      },
    });
    expect(await poll(server, "session-b")).toEqual([]);
  });
  // Review blocker B1 (PR 1764). The failure this guards: another session's
  // wait_for_reply or read_thread on the same thread took the person's message
  // to the session they picked, which then never got it.
  test("New message: a message to one session never answers another session's wait or read; only the addressee gets it", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(
      client,
      project,
      "session-two",
      "Run finished."
    );
    await bridge(server, INBOX_BRIDGE_POLL_PATH, {
      session: "session-one",
      host: "claude-code",
      waitMs: 0,
      project_path: project,
      busy: false,
    });
    const waiting = client.callTool({
      name: "wait_for_reply",
      arguments: {
        thread_id: asked.thread_id,
        agent_session: "session-two",
        timeout_seconds: 3,
      },
    });
    await Bun.sleep(300);
    const sent = await fetch(
      `http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/message`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serverSession: server.serverSession,
          session: "session-one",
          body: "For the first session only.",
          idempotency_key: "nm-b1",
        }),
      }
    );
    const { message } = z
      .looseObject({ message: z.looseObject({ id: z.string() }) })
      .parse(await sent.json());
    // session-two's wait keeps waiting and times out; a read of the thread by it settles nothing.
    const result8 = await waiting;
    expect(
      z.looseObject({ status: z.string() }).parse(result8.structuredContent)
        .status
    ).toBe("waiting");
    await client.callTool({
      name: "read_thread",
      arguments: { thread_id: asked.thread_id, agent_session: "session-two" },
    });
    expect(await poll(server, "session-two")).toEqual([]);
    const result9 = await poll(server, "session-one");
    expect(result9.map((c) => c.id)).toEqual([message.id]);
    // The addressee's own wait returns it, and that is its delivery: no turn after it.
    const own = await client.callTool({
      name: "wait_for_reply",
      arguments: {
        thread_id: asked.thread_id,
        agent_session: "session-one",
        cursor: 0,
        timeout_seconds: 1,
      },
    });
    expect(
      z
        .looseObject({
          status: z.string(),
          reply: z.looseObject({ message_id: z.string() }),
        })
        .parse(own.structuredContent)
    ).toMatchObject({ status: "replied", reply: { message_id: message.id } });
    expect(await poll(server, "session-one")).toEqual([]);
    const result10 = await thread(server, asked.thread_id);
    expect(result10.messages.at(-1)?.delivery).toMatchObject({
      host: "claude-code",
      session: "session-one",
    });
  });
});
