/**
 * `GET /api/inbox/search` and `POST /api/inbox/search/recent` on a running
 * Inbox (temp data dir, loopback), the agent side over the official MCP
 * client:
 *
 * - the first search builds the index; a build still running answers
 *   `indexing: true` with the thread count and no groups, and every other
 *   route keeps answering meanwhile;
 * - the answer's shape (groups, totals, terms, marks), its validation (bad
 *   status, unknown project, limit out of range) and the empty query's
 *   `recent` and `recent_searches`;
 * - a message an agent sends after the build is found by the next search;
 * - many searches at once agree;
 * - recent searches: written only by the POST, the last 6, newest first,
 *   case-insensitive duplicates once, Clear; the same-origin and
 *   serverSession guards; nothing written by a GET.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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
import { inOrder, fromCallback, attempts } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import { z } from "zod";

import { startInboxServer } from "./inbox";
import type { InboxServer } from "./inbox";
import { INBOX_RECENT_SEARCHES_FILE } from "./inbox-search";
import { defined, rows, fields } from "./test-values";

const { join } = nodePath;

type Json = Record<string, unknown>;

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

const setup = async (extra: Parameters<typeof startInboxServer>[0] = {}) => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "plannotator-inbox-search-route-"))
  );
  roots.push(root);
  const api = join(root, "api");
  mkdirSync(api, { recursive: true });
  const server = await startInboxServer({
    dataDir: join(root, "data"),
    binaryPath: null,
    phones: false,
    ...extra,
  });
  servers.push(server);
  const client = new Client({ name: "inbox-search-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`)
    )
  );
  clients.push(client);
  let n = 0;
  const send = async (subject: string, body: string) => {
    n += 1;
    const sent = z
      .looseObject({
        structuredContent: z.looseObject({ thread_id: z.string() }),
      })
      .parse(
        await client.callTool({
          name: "send_message",
          arguments: {
            project_path: api,
            agent_session: "ses_search",
            agent_name: "Claude Code",
            thread: `t${n}`,
            subject,
            body,
          },
        })
      );
    return sent.structuredContent.thread_id;
  };
  const base = `http://127.0.0.1:${server.port}`;
  const get = async (query: string) => {
    const response = await fetch(`${base}/api/inbox/search?${query}`);
    return {
      status: response.status,
      body: z.record(z.string(), z.unknown()).parse(await response.json()),
    };
  };
  /** A search, asked again while the index reports it is still building. */
  const searchSettled = async (query: string) => {
    for await (const _ of attempts((i) => i < 200)) {
      const answer = await get(query);
      if (answer.status !== 200 || !hasValue(answer.body.indexing)) {
        return answer;
      }
      await fromCallback((r) => {
        setTimeout(r, 25);
      });
    }
    throw new Error("the index never finished");
  };
  const post = async (body: unknown, headers: Record<string, string> = {}) =>
    await fetch(`${base}/api/inbox/search/recent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  return {
    root,
    server,
    base,
    send,
    get,
    searchSettled,
    post,
    project: () => defined(server.store.listProjects()[0]).id,
  };
};

describe("GET /api/inbox/search", () => {
  test("answers groups, totals, terms and marks; validates its parameters", async () => {
    const w = await setup();
    const relay = await w.send(
      "Relay: rate limit on mailbox creation",
      "The relay brakes one thing: creating a mailbox, 20 a minute per IP."
    );
    await w.send(
      "Retry storm",
      "Every phone reconnected at once after the deploy; under the rate limit now."
    );
    const { status, body } = await w.searchSettled("q=rate%20lim");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      q: "rate lim",
      terms: ["rate", "lim"],
      indexing: false,
      recent: null,
      serverSession: w.server.serverSession,
    });
    expect(body.totals).toEqual({
      threads: 1,
      messages: 1,
      files: 0,
      decisions: 0,
      projects: 0,
    });
    expect(rows(fields(body.groups).threads)[0]).toMatchObject({
      type: "thread",
      id: relay,
      thread_id: relay,
      section: "new",
      archived: false,
    });
    const [thread] = rows(fields(body.groups).threads);
    expect(
      z
        .array(z.tuple([z.number(), z.number()]))
        .parse(defined(thread).title_marks)
        .map(([a, l]: [number, number]) =>
          z
            .string()
            .parse(defined(thread).title)
            .slice(a, a + l)
        )
    ).toEqual(["rate", "lim"]);
    expect(typeof body.took_ms).toBe("number");
    const response2 = await w.get("q=x&status=soon");
    expect(response2.status).toBe(422);
    const response3 = await w.get("q=x&from=them");
    expect(response3.status).toBe(422);
    const response4 = await w.get("q=x&limit=500");
    expect(response4.status).toBe(422);
    const response5 = await w.get("q=x&project=bogus");
    expect(response5.status).toBe(422);
    const response6 = await w.get("q=x&project=prj_01M4V7JERHR0Y3XQERK1MR604E");
    expect(response6.status).toBe(404);
    const response7 = await fetch(`${w.base}/api/inbox/search`, {
      method: "POST",
    });
    expect(response7.status).toBe(405);
    // Filters: the project, and Status.
    const scoped = await w.get(`q=rate&project=${w.project()}&status=new`);
    expect(fields(scoped.body.totals).threads).toBe(1);
  });

  test("the first search builds in slices: indexing answers carry the thread count, other routes keep answering, and a later search finds a message sent after the build", async () => {
    // Slow slices: every thread is a slice and each yield waits 30 ms, so the build of 60 threads outlasts the route's wait.
    let clock = 0;
    const w = await setup({
      searchIndex: {
        sliceMs: 1,
        now: () => (clock += 1),
        yieldNow: async () => {
          await fromCallback((r) => {
            setTimeout(r, 30);
          });
        },
      },
    });
    for await (const i of attempts((indexLimit) => indexLimit < 60)) {
      await w.send(`Thread ${i}`, `Notes number ${i} about the relay.`);
    }
    const first = await w.get("q=relay");
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      indexing: true,
      threads: 60,
      groups: null,
      totals: null,
    });
    // Health, the list and a thread answer while the index builds.
    const started = performance.now();
    const response8 = await fetch(`${w.base}/api/inbox/health`);
    expect(response8.status).toBe(200);
    const response9 = await fetch(`${w.base}/api/inbox/threads`);
    expect(response9.status).toBe(200);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(w.server.search.ready()).toBe(false);
    const settled = await w.searchSettled("q=relay");
    expect(fields(settled.body.totals).messages).toBe(60);
    const stats = defined(w.server.search.lastBuildStats());
    expect(stats.slices).toBeGreaterThan(5);
    const late = await w.send(
      "Late arrival",
      "Sent after the index was built."
    );
    const found = await w.get("q=late%20arrival");
    expect(
      rows(fields(found.body.groups).threads).map((t: Json) => t.id)
    ).toEqual([late]);
  }, 30_000);

  test("another site or another localhost port is refused before anything is searched; the window's own page is answered", async () => {
    const w = await setup();
    await w.send(
      "Relay rate limit",
      "The relay allows 20 mailbox creates a minute."
    );
    await w.searchSettled("q=relay");
    const path = `${w.base}/api/inbox/search?q=relay`;
    const searchedBefore = w.server.search.lastBuildStats();
    for await (const headers of inOrder<Record<string, string>>([
      { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" },
      { "Sec-Fetch-Site": "cross-site" },
      // Another localhost port is the same site: a page there must not time our searches either.
      { "Sec-Fetch-Site": "same-site", Origin: "http://localhost:5173" },
      // A browser without Fetch Metadata: the Origin alone decides.
      { Origin: "https://evil.example" },
      { Origin: "null" },
    ])) {
      const response = await fetch(path, { headers });
      expect([
        JSON.stringify(headers),
        response.status,
        z.record(z.string(), z.unknown()).parse(await response.json()).code,
      ]).toEqual([JSON.stringify(headers), 403, "cross_origin"]);
    }
    // Recent searches are refused the same way.
    const response10 = await fetch(`${w.base}/api/inbox/search/recent`, {
      method: "POST",
      headers: {
        "Sec-Fetch-Site": "same-site",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ q: "x" }),
    });
    expect(response10.status).toBe(403);
    // The window's own page (same origin) and a client without browser headers are answered.
    const own = await fetch(path, {
      headers: { "Sec-Fetch-Site": "same-origin", Origin: w.base },
    });
    expect(own.status).toBe(200);
    expect(
      fields(z.record(z.string(), z.unknown()).parse(await own.json()).totals)
        .threads
    ).toBe(1);
    const response11 = await fetch(path, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    expect(response11.status).toBe(200);
    const response12 = await fetch(path, {
      headers: { "Sec-Fetch-Site": "none" },
    });
    expect(response12.status).toBe(200);
    const response13 = await fetch(path);
    expect(response13.status).toBe(200);
    expect(w.server.search.lastBuildStats()).toBe(searchedBefore);
  });

  test("many searches at once agree", async () => {
    const w = await setup();
    for await (const i of attempts((indexLimit) => indexLimit < 30)) {
      await w.send(`Deploy ${i}`, `The deploy number ${i} went out.`);
    }
    await w.searchSettled("q=deploy");
    const answers = await Promise.all(
      Array.from(
        { length: 20 },
        async () => await w.get("q=deploy&group=messages&limit=50")
      )
    );
    for (const answer of answers) {
      expect(
        rows(fields(answer.body.groups).messages).map((m: Json) => m.id)
      ).toEqual(
        rows(fields(defined(answers[0]).body.groups).messages).map(
          (m: Json) => m.id
        )
      );
    }
    expect(fields(defined(answers[0]).body.groups).messages).toHaveLength(30);
  });
});

describe("recent searches", () => {
  test("written only when the window posts them: the last 6, newest first, once each; Clear; a GET writes nothing", async () => {
    const w = await setup();
    await w.send("Relay", "notes");
    const file = join(w.server.store.dir, INBOX_RECENT_SEARCHES_FILE);
    await w.searchSettled("q=relay");
    expect(existsSync(file)).toBe(false);
    for await (const q of inOrder([
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "TWO",
    ])) {
      const response = await w.post({
        q,
        serverSession: w.server.serverSession,
      });
      expect(response.status).toBe(200);
    }
    const empty = await w.get("q=");
    expect(empty.body.recent_searches).toEqual([
      "TWO",
      "seven",
      "six",
      "five",
      "four",
      "three",
    ]);
    expect(empty.body.groups).toBeNull();
    expect(Array.isArray(empty.body.recent)).toBe(true);
    expect(
      fields(JSON.parse(readFileSync(file, "utf-8"))).searches
    ).toHaveLength(6);
    const cleared = await w.post({
      clear: true,
      serverSession: w.server.serverSession,
    });
    expect(
      z.record(z.string(), z.unknown()).parse(await cleared.json())
        .recent_searches
    ).toEqual([]);
    const response14 = await w.get("q=");
    expect(response14.body.recent_searches).toEqual([]);
  });

  test("the same-origin and serverSession guards; a body with nothing to save is refused", async () => {
    const w = await setup();
    const response15 = await w.post(
      { q: "x" },
      { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }
    );
    expect(response15.status).toBe(403);
    const response16 = await w.post({ q: "x", serverSession: "another" });
    expect(response16.status).toBe(409);
    const response17 = await w.post({ serverSession: w.server.serverSession });
    expect(response17.status).toBe(422);
    const response18 = await fetch(`${w.base}/api/inbox/search/recent`);
    expect(response18.status).toBe(405);
    const response19 = await w.get("q=");
    expect(response19.body.recent_searches).toEqual([]);
  });
});
