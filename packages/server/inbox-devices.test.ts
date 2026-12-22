/**
 * The phone door (mobile plan step P1; adr/implementation/inbox-mobile.md
 * sections 1, 2 and 6), proved against a real Inbox. Nothing is mocked:
 *
 *  - "On the binary": `plannotator inbox --background` as a process (the
 *    compiled binary when PLANNOTATOR_INBOX_TEST_BINARY names one, as the
 *    inbox-e2e job runs it; the CLI from source otherwise) under a temp HOME
 *    and data dir. Every contract exchange of sections 1 and 2 (7.1 to 7.25,
 *    7.36, 7.37) is replayed with real fetch and the answers compared to the
 *    contract's shapes. A "phone" (this script) pairs, reads threads, picks
 *    and sends, and the agent's wait_for_reply, through `plannotator inbox
 *    mcp` and the MCP SDK's stdio client, gets the answer.
 *  - "In process": what a process cannot show without waiting ten minutes
 *    or a real tailnet: the offer's expiry (the server's clock option), and
 *    the tailnet path through a scripted `tailscale` CLI (the runner seam):
 *    serve points at a door-only listener, a spoofed Host reaches no window
 *    route there, and the mapping goes with the switch and a clean stop.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { inOrder, attempts } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { z } from "zod";

import { SimAgent } from "../../scripts/inbox-sim";
import {
  createInboxWorld,
  destroyInboxWorld,
  inboxBinary,
  registry,
  startInbox,
  stopInbox,
  removeStubbedHtml,
  stubBuiltHtml,
  worldEnv,
} from "../../tests/helpers/inbox-world";
import type { InboxWorld } from "../../tests/helpers/inbox-world";
import { startInboxServer } from "./inbox";
import { createInboxDevices, takeDownInboxTailnet } from "./inbox-devices";
import { GUIDE_BRIEF_EXAMPLE } from "./inbox-guides";
import { resetServedHostnamesForTests } from "./request-host-guard";
import { fields, defined, rows, textValue, numericValue } from "./test-values";

const { join } = nodePath;

const DEVICE_KEYS = [
  "carriage",
  "created_at",
  "id",
  "last_seen_at",
  "name",
  "platform",
  "revoked_at",
];
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

const QUESTIONS = [
  "The retry worker is ready.",
  "",
  ":::question",
  "Run the retry tests against the Stripe test clock?",
  "They take about four minutes against the test key.",
  "- Yes",
  "- No",
  "Recommended: Yes",
  ":::",
  "",
  ":::question",
  "Ship it behind a flag?",
  "- Yes",
  "- No",
  ":::",
].join("\n");

type Json = Record<string, unknown>;

describe("the device door, on the binary", () => {
  let w: InboxWorld;
  let stubs: string[] = [];
  let agent: SimAgent;
  let base = "";
  let serverSession = "";
  let token = "";
  let deviceId = "";
  let threadId = "";
  let guideMessage = "";
  const keys = (() => {
    let n = 0;
    return () =>
      `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}`;
  })();

  /** The window, as the page calls it (same origin). */
  const win = async (path: string, body?: unknown, origin = true) =>
    await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(origin ? { Origin: base } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** The phone: `/api/inbox/device/<path>` with its bearer token and no Origin. */
  const door = async (
    path: string,
    init: {
      token?: string | null;
      body?: unknown;
      headers?: Record<string, string>;
      method?: string;
    } = {}
  ) =>
    await fetch(`${base}/api/inbox/device/${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        ...(init.token === null
          ? {}
          : { Authorization: `Bearer ${init.token ?? token}` }),
        ...(init.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });

  const offer = async (): Promise<Json> => {
    const response = await win("/api/inbox/pairing", { serverSession });
    expect(response.status).toBe(201);
    return fields(await response.json());
  };

  beforeAll(async () => {
    stubs = stubBuiltHtml();
    w = createInboxWorld(
      "plannotator-inbox-devices-",
      "device-door",
      "device-door",
      { phones: true }
    );
    const entry = startInbox(w);
    base = `http://127.0.0.1:${entry.port}`;
    const response2 = await fetch(`${base}/api/inbox/health`);
    serverSession = textValue(
      z.record(z.string(), z.unknown()).parse(await response2.json())
        .serverSession
    );
    agent = await SimAgent.connect({
      binary: join(w.bin, "plannotator"),
      env: worldEnv(w),
      name: "Claude Code",
      host: "claude-code",
      cwd: w.project,
    });
    writeFileSync(
      join(w.project, "retry-plan.md"),
      "# Retry plan\n\nRetry at most three times, 2, 4 and 8 seconds apart.\n"
    );
    writeFileSync(
      join(w.project, "ticket.html"),
      '<!doctype html><html><head><title>Ticket</title></head><body><h1>Low Tide</h1><img src="sun.png"></body></html>'
    );
    writeFileSync(join(w.project, "sun.png"), ONE_PIXEL_PNG);
    const sent = await agent.send({
      project_path: w.project,
      body: QUESTIONS,
      attachments: ["retry-plan.md", "ticket.html"],
    });
    threadId = sent.thread_id;
    const guided = await agent.submitGuide({
      ...GUIDE_BRIEF_EXAMPLE,
      project_path: w.project,
      thread: "token-refresh",
      idempotency_key: "guide-1",
    });
    guideMessage = guided.message_id ?? guided.thread_id;
  }, 60_000);

  afterAll(async () => {
    await agent?.close().catch(() => {});
    if (hasValue(w)) {
      await destroyInboxWorld(w);
    }
    removeStubbedHtml(stubs);
  });

  test("7.1: the window makes an offer, with the QR link, the six digits, the computer and its addresses", async () => {
    const before = Date.now();
    const made = await offer();
    expect(Object.keys(made).toSorted()).toEqual([
      "addresses",
      "computer",
      "link",
      "offer",
      "reachable",
    ]);
    // No way switched on: the window shows no code for it (Pair a phone's step 1 is the gate).
    expect(made.reachable).toBe(false);
    expect(fields(made.offer).code).toMatch(/^\d{6}$/u);
    const ttl = Date.parse(textValue(fields(made.offer).expires_at)) - before;
    expect(ttl).toBeGreaterThan(9.9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000 + 2000);
    expect(typeof fields(made.computer).name).toBe("string");
    expect(textValue(fields(made.computer).name).length).toBeGreaterThan(0);
    expect(made.addresses).toEqual({
      tailnet: null,
      lan: null,
      fingerprint: null,
    });
    const link = new URL(
      textValue(made.link).replace("plannotator://", "https://pair.invalid/")
    );
    expect(
      textValue(made.link).startsWith("plannotator://pair?v=1&name=")
    ).toBe(true);
    expect([...link.searchParams.keys()]).toEqual([
      "v",
      "name",
      "secret",
      "code",
    ]);
    expect(link.searchParams.get("name")).toBe(
      textValue(fields(made.computer).name)
    );
    expect(link.searchParams.get("secret")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(link.searchParams.get("code")).toBe(
      textValue(fields(made.offer).code)
    );
  });

  test("7.1: the offer route keeps the window's guards: a foreign page and a stale tab are refused", async () => {
    const foreign = await fetch(`${base}/api/inbox/pairing`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(foreign.status).toBe(403);
    const payload = fields(await foreign.json());
    expect(payload.code).toBe("cross_origin");
    const stale = await win("/api/inbox/pairing", {
      serverSession: "0".repeat(32),
    });
    expect(stale.status).toBe(409);
    // Never on the door, whatever the token.
    const response3 = await door("pairing", { token: null, body: {} });
    expect(response3.status).toBe(401);
  });

  test("7.3 then 7.2: a wrong code says how many tries are left; the right one pairs once and returns the token; the same redemption again is 410", async () => {
    const made = await offer();
    const wrongCode =
      fields(made.offer).code === "000000" ? "000001" : "000000";
    const wrong = await door("pair", {
      token: null,
      body: { code: wrongCode, name: "iPhone", platform: "ios" },
    });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({
      error: "That code is not the one on your computer.",
      code: "pairing_code_wrong",
      tries_left: 4,
    });

    const paired = await door("pair", {
      token: null,
      body: { code: fields(made.offer).code, name: "iPhone", platform: "ios" },
    });
    expect(paired.status).toBe(201);
    const body = z.record(z.string(), z.unknown()).parse(await paired.json());
    expect(Object.keys(body).toSorted()).toEqual([
      "addresses",
      "computer",
      "device",
      "relay",
      "secret",
      "token",
    ]);
    expect(Object.keys(fields(body.device)).toSorted()).toEqual(DEVICE_KEYS);
    expect(body.device).toMatchObject({
      name: "iPhone",
      platform: "ios",
      revoked_at: null,
      carriage: true,
    });
    expect(fields(body.device).id).toMatch(/^dev_[0-9A-HJKMNP-TV-Z]{26}$/u);
    expect(body.token).toMatch(/^tok_[A-Za-z0-9_-]{43}$/u);
    expect(body.secret).toBe(
      new URL(
        textValue(made.link).replace("plannotator://", "https://pair.invalid/")
      ).searchParams.get("secret")
    );
    expect(body.computer).toEqual(made.computer);
    expect(body.addresses).toEqual({
      tailnet: null,
      lan: null,
      fingerprint: null,
    });
    expect(body.relay).toBeNull();
    token = textValue(body.token);
    deviceId = textValue(fields(body.device).id);

    const again = await door("pair", {
      token: null,
      body: { code: fields(made.offer).code, name: "iPhone", platform: "ios" },
    });
    expect(again.status).toBe(410);
    expect(await again.json()).toEqual({
      error:
        "This pairing code is no longer open. Make a new one on your computer.",
      code: "offer_expired",
    });
  });

  test("on disk: devices.jsonl keeps the token's SHA-256, never the token; the secret sits 0600 in a 0700 folder", () => {
    const dir = join(w.dataDir, "inbox");
    const lines = readFileSync(join(dir, "devices.jsonl"), "utf-8")
      .trim()
      .split("\n")
      .map((l) => fields(JSON.parse(l)));
    const last = lines.findLast((l) => l.id === deviceId);
    expect(Object.keys(fields(last)).toSorted()).toEqual([
      "at",
      "id",
      "record",
      "v",
    ]);
    expect(defined(last).v).toBe(1);
    expect(fields(defined(last).record).token_sha256).toBe(
      createHash("sha256").update(token).digest("hex")
    );
    expect(readFileSync(join(dir, "devices.jsonl"), "utf-8")).not.toContain(
      token
    );
    const secretFile = join(dir, "device-secrets", deviceId);
    expect(readFileSync(secretFile, "utf-8")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    if (process.platform !== "win32") {
      expect(statSync(secretFile).mode % 512).toBe(0o600);
      expect(statSync(join(dir, "device-secrets")).mode % 512).toBe(0o700);
    }
  });

  test("7.2: the QR secret redeems once; a new offer closes the old one; the sixth wrong code finds the offer closed", async () => {
    const first = await offer();
    const secret = new URL(
      textValue(first.link).replace("plannotator://", "https://pair.invalid/")
    ).searchParams.get("secret");
    const replaced = await offer();
    // The first offer was replaced: its secret no longer opens anything.
    const response4 = await door("pair", {
      token: null,
      body: { secret, name: "Old", platform: "ios" },
    });
    expect(response4.status).toBe(410);

    const bySecret = new URL(
      textValue(replaced.link).replace(
        "plannotator://",
        "https://pair.invalid/"
      )
    ).searchParams.get("secret");
    const qr = await door("pair", {
      token: null,
      body: { secret: bySecret, name: "iPad", platform: "ios" },
    });
    expect(qr.status).toBe(201);
    const qrDevice = fields(fields(await qr.json()).device).id;
    const response5 = await door("pair", {
      token: null,
      body: { secret: bySecret, name: "iPad", platform: "ios" },
    });
    expect(response5.status).toBe(410);

    const tries = await offer();
    const wrongCode =
      fields(tries.offer).code === "000000" ? "000001" : "000000";
    const left: number[] = [];
    for await (const _ of attempts((i) => i < 5)) {
      const response = await door("pair", {
        token: null,
        body: { code: wrongCode, name: "x", platform: "ios" },
      });
      expect(response.status).toBe(401);
      left.push(
        numericValue(
          z.record(z.string(), z.unknown()).parse(await response.json())
            .tries_left
        )
      );
    }
    expect(left).toEqual([4, 3, 2, 1, 0]);
    const sixth = await door("pair", {
      token: null,
      body: { code: fields(tries.offer).code, name: "x", platform: "ios" },
    });
    expect(sixth.status).toBe(410);

    // Validation: one of secret or code, a name, a platform.
    const open = await offer();
    const response6 = await door("pair", {
      token: null,
      body: { name: "x", platform: "ios" },
    });
    expect(response6.status).toBe(422);
    const response7 = await door("pair", {
      token: null,
      body: { code: fields(open.offer).code, name: "", platform: "ios" },
    });
    expect(response7.status).toBe(422);
    const response8 = await door("pair", {
      token: null,
      body: {
        code: fields(open.offer).code,
        name: "line\nbreak",
        platform: "ios",
      },
    });
    expect(response8.status).toBe(422);
    const response9 = await win(
      `/api/inbox/devices/${String(qrDevice)}/revoke`,
      {
        serverSession,
      }
    );
    expect(response9.status).toBe(200);
  });

  test("7.4 and every door route: no token, a wrong token, an Origin are refused before anything runs", async () => {
    const routes: [string, string][] = [
      ["GET", "health"],
      ["GET", "threads"],
      ["GET", "projects"],
      ["GET", `threads/${threadId}`],
      ["POST", `threads/${threadId}/seen`],
      ["POST", `threads/${threadId}/read`],
      ["POST", `threads/${threadId}/unread`],
      ["GET", "events"],
      ["POST", `messages/${threadId}/picks`],
      ["POST", `messages/${threadId}/reply`],
      ["POST", `messages/${threadId}/resolve`],
      ["POST", `threads/${threadId}/delete`],
      ["GET", `threads/${threadId}/attachments`],
      ["GET", "attachments/att_x/view"],
      ["GET", "html-assets/0000000000000001/sun.png"],
      ["POST", "annotations"],
      ["POST", "annotations/ann-1/remove"],
      ["GET", `messages/${threadId}/guide`],
      ["POST", `messages/${threadId}/guide/reviewed`],
      ["POST", `messages/${threadId}/decision`],
      ["GET", "decisions"],
      ["GET", `threads/${threadId}/sessions`],
      ["POST", `threads/${threadId}/message`],
      ["POST", "revoke"],
    ];
    for await (const [method, path] of inOrder(routes)) {
      const body = method === "POST" ? { idempotency_key: keys() } : undefined;
      const none = await door(path, { method, token: null, body });
      expect([
        path,
        none.status,
        z.record(z.string(), z.unknown()).parse(await none.json()).code,
      ]).toEqual([path, 401, "device_token_missing"]);
      const wrong = await door(path, {
        method,
        token: "tok_exampleaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        body,
      });
      expect([
        path,
        wrong.status,
        z.record(z.string(), z.unknown()).parse(await wrong.json()).code,
      ]).toEqual([path, 401, "device_token_invalid"]);
      const browser = await door(path, {
        method,
        body,
        headers: { Origin: base },
      });
      expect([
        path,
        browser.status,
        z.record(z.string(), z.unknown()).parse(await browser.json()).code,
      ]).toEqual([path, 403, "origin_not_allowed"]);
    }
    const pairFromPage = await door("pair", {
      token: null,
      body: { code: "000000", name: "x", platform: "ios" },
      headers: { Origin: base },
    });
    expect(pairFromPage.status).toBe(403);

    const health = await door("health");
    expect(health.status).toBe(200);
    const h = z.record(z.string(), z.unknown()).parse(await health.json());
    expect(Object.keys(h).toSorted()).toEqual([
      "app",
      "ok",
      "pid",
      "serverSession",
      "update",
      "version",
    ]);
    expect(h).toMatchObject({
      ok: true,
      app: "plannotator-inbox",
      serverSession,
    });
    const response10 = await door("health", { token: null });
    expect(await response10.json()).toEqual({
      error: "This request needs the phone's token.",
      code: "device_token_missing",
    });
  });

  test("what the door never answers: settings, restart, /mcp, the bridge, control, raw bytes, project delete, decision retire, pairing, the device list, search", async () => {
    for await (const [method, path] of inOrder([
      ["GET", "settings"],
      // Search is the window's only (the approved brief's D6): the iPhone app needs its own search design first.
      ["GET", "search"],
      ["POST", "search/recent"],
      ["POST", "restart"],
      ["POST", "mcp"],
      ["POST", "bridge/poll"],
      ["POST", "control/stop"],
      ["GET", "attachments/att_x"],
      ["POST", "projects/prj_x/delete"],
      ["POST", "decisions/dec_x/retire"],
      ["POST", "decisions/dec_x/replace"],
      ["POST", "pairing"],
      ["GET", "devices"],
      ["GET", "messages/x/picks"],
      ["GET", ""],
    ] as const)) {
      const response = await door(path, {
        method,
        body: method === "POST" ? { idempotency_key: keys() } : undefined,
      });
      expect([path, response.status]).toEqual([path, 404]);
      expect(await response.json()).toEqual({
        error: "Not a phone route.",
        code: "device_route_not_found",
      });
    }
    // The bridge and control keep their own guard: a device token is just a wrong token there.
    for await (const path of inOrder([
      "/api/inbox/bridge/poll",
      "/api/inbox/bridge/event",
      "/api/inbox/control/stop",
    ])) {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: "{}",
      });
      expect([
        path,
        response.status,
        z.record(z.string(), z.unknown()).parse(await response.json()).code,
      ]).toEqual([path, 401, "unauthorized"]);
    }
  });

  test("7.5 to 7.9: the list, projects, a thread, seen (key required), the event stream", async () => {
    const response11 = await door("threads");
    const list = z
      .record(z.string(), z.unknown())
      .parse(await response11.json());
    expect(Object.keys(list).toSorted()).toEqual([
      "cursor",
      "decisions_waiting",
      "notice",
      "project",
      "projects",
      "sections",
      "serverSession",
      "update",
      "updated",
      "version",
    ]);
    expect(rows(list.sections).map((s: Json) => s.id)).toEqual([
      "stopped",
      "holding",
      "waiting",
      "new",
      "sent",
      "quiet",
    ]);
    const row = rows(list.sections)
      .flatMap((s: Json) => rows(s.threads))
      .find((t: Json) => t.thread_id === threadId);
    expect(row).toMatchObject({
      section: "waiting",
      unread: true,
      questions: { open: 2 },
    });
    const response12 = await door(
      `threads?project=${String(fields(row).project_id)}`
    );
    const filtered = z
      .record(z.string(), z.unknown())
      .parse(await response12.json());
    expect(filtered.project).toBe(fields(row).project_id);

    const response13 = await door("projects");
    const projects = z
      .record(z.string(), z.unknown())
      .parse(await response13.json());
    expect(Object.keys(projects).toSorted()).toEqual([
      "cursor",
      "projects",
      "serverSession",
    ]);
    expect(Object.keys(defined(rows(projects.projects)[0])).toSorted()).toEqual(
      ["created_at", "id", "key", "name", "root", "threads", "unread"]
    );

    const response14 = await door(`threads/${threadId}`);
    const thread = z
      .record(z.string(), z.unknown())
      .parse(await response14.json());
    expect(Object.keys(thread).toSorted()).toEqual([
      "cursor",
      "decisions",
      "row",
      "serverSession",
      "thread",
    ]);
    expect(
      defined(rows(fields(thread.thread).messages)[0]).questions
    ).toHaveLength(2);
    expect(
      rows(defined(rows(fields(thread.thread).messages)[0]).questions)[0]
    ).toMatchObject({
      kind: "single",
      state: "open",
      revision: 0,
      recommendation: "Yes",
    });

    const noKey = await door(`threads/${threadId}/seen`, { body: {} });
    expect(noKey.status).toBe(422);
    expect(await noKey.json()).toEqual({
      error: "idempotency_key: required on a phone's command.",
      code: "validation_error",
      field: "idempotency_key",
    });
    // through_seq (seen on sight) passes the door unchanged: a cap below every message covers nothing; a bad one is refused.
    expect(fields(row).unseen).toBeGreaterThan(0);
    const capped = await door(`threads/${threadId}/seen`, {
      body: { idempotency_key: keys(), through_seq: 0 },
    });
    expect(capped.status).toBe(200);
    expect(
      z.record(z.string(), z.unknown()).parse(await capped.json()).thread
    ).toMatchObject({
      thread_id: threadId,
      unseen: fields(row).unseen,
    });
    const badCap = await door(`threads/${threadId}/seen`, {
      body: { idempotency_key: keys(), through_seq: "all" },
    });
    expect(badCap.status).toBe(422);
    expect(
      z.record(z.string(), z.unknown()).parse(await badCap.json())
    ).toMatchObject({
      code: "validation_error",
      field: "through_seq",
    });
    const seen = await door(`threads/${threadId}/seen`, {
      body: { idempotency_key: keys() },
    });
    expect(seen.status).toBe(200);
    expect(
      z.record(z.string(), z.unknown()).parse(await seen.json()).thread
    ).toMatchObject({
      thread_id: threadId,
      unseen: 0,
    });

    // The stream from a cursor: hello, then the store lines after it.
    const abort = new AbortController();
    const stream = await door(
      `events?cursor=${numericValue(thread.cursor) - 1}`,
      {
        headers: {},
      }
    );
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = defined(stream.body).getReader();
    let text = "";
    const deadline = Date.now() + 10_000;
    for await (const _ of attempts(
      () => !text.includes("event: record") && Date.now() < deadline
    )) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      text += new TextDecoder().decode(value);
    }
    abort.abort();
    await reader.cancel();
    expect(text).toContain("retry: 2000\nevent: hello\n");
    expect(text).toMatch(
      new RegExp(
        `id: ${String(thread.cursor)}\\nevent: record\\ndata: \\{"seq":${String(thread.cursor)},`,
        "u"
      )
    );
  });

  test("7.10 and 7.11: a pick (replayed by its key, a stale revision refused), then Send, and the agent's wait_for_reply gets the answer", async () => {
    const response15 = await door(`threads/${threadId}`);
    const thread = z
      .record(z.string(), z.unknown())
      .parse(await response15.json());
    const q = defined(
      rows(defined(rows(fields(thread.thread).messages)[0]).questions)[0]
    );
    const pickKey = keys();
    const pickBody = {
      idempotency_key: pickKey,
      questions: [
        {
          key: q.key,
          revision: 0,
          answer: {
            v: 1,
            key: q.key,
            kind: "single",
            prompt: q.prompt,
            selected: ["Yes"],
          },
        },
      ],
    };
    const pick = await door(`messages/${threadId}/picks`, { body: pickBody });
    expect(pick.status).toBe(200);
    expect(pick.headers.get("idempotent-replayed")).toBeNull();
    const picked = z.record(z.string(), z.unknown()).parse(await pick.json());
    expect(Object.keys(picked).toSorted()).toEqual([
      "message_id",
      "questions",
      "reply",
    ]);
    expect(rows(picked.questions)[0]).toMatchObject({
      key: q.key,
      state: "picked",
      revision: 1,
    });

    const replay = await door(`messages/${threadId}/picks`, { body: pickBody });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(picked);
    const stale = await door(`messages/${threadId}/picks`, {
      body: { ...pickBody, idempotency_key: keys() },
    });
    expect(stale.status).toBe(409);
    expect(
      z.record(z.string(), z.unknown()).parse(await stale.json()).code
    ).toBe("question_revision_conflict");
    const reused = await door(`threads/${threadId}/seen`, {
      body: { idempotency_key: pickKey },
    });
    expect(reused.status).toBe(409);
    expect(
      z.record(z.string(), z.unknown()).parse(await reused.json()).code
    ).toBe("idempotency_key_reused");

    const waiting = agent.waitForReply(threadId, 50);
    const sendKey = keys();
    const send = await door(`messages/${threadId}/reply`, {
      body: {
        idempotency_key: sendKey,
        words: "Go ahead.",
        questions: [{ key: q.key, revision: 1 }],
      },
    });
    expect(send.status).toBe(200);
    const sent = z.record(z.string(), z.unknown()).parse(await send.json());
    expect(Object.keys(sent).toSorted()).toEqual([
      "decisions",
      "decisions_refused",
      "message_id",
      "questions",
      "replayed",
      "reply",
    ]);
    expect(sent).toMatchObject({
      message_id: threadId,
      replayed: false,
      reply: { author: { kind: "person" }, idempotency_key: sendKey },
    });
    expect(rows(sent.questions)[0]).toMatchObject({
      key: q.key,
      state: "sent",
      sent_revision: 1,
    });
    const reply = await waiting;
    expect(JSON.stringify(reply)).toContain("Go ahead.");
    expect(JSON.stringify(reply)).toContain("Yes");
    // A retry of the same Send over another path writes nothing.
    const again = await door(`messages/${threadId}/reply`, {
      body: {
        idempotency_key: sendKey,
        words: "Go ahead.",
        questions: [{ key: q.key, revision: 1 }],
      },
    });
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(
      fields(z.record(z.string(), z.unknown()).parse(await again.json()).reply)
        .id
    ).toBe(fields(sent.reply).id);
  }, 60_000);

  test("7.14 to 7.18: attachments, a view, an HTML asset, an annotation saved and removed", async () => {
    const response16 = await door(`threads/${threadId}/attachments`);
    const listed = z
      .record(z.string(), z.unknown())
      .parse(await response16.json());
    expect(Object.keys(listed).toSorted()).toEqual([
      "annotations",
      "attachments",
      "serverSession",
    ]);
    expect(
      rows(listed.attachments)
        .map((a: Json) => a.name)
        .toSorted((a, b) => String(a).localeCompare(String(b)))
    ).toEqual(["retry-plan.md", "ticket.html"]);
    const md = rows(listed.attachments).find(
      (a: Json) => a.name === "retry-plan.md"
    );
    const html = rows(listed.attachments).find(
      (a: Json) => a.name === "ticket.html"
    );
    expect(Object.keys(defined(md)).toSorted()).toEqual(
      [
        "changed_since_sent",
        "current",
        "id",
        "kind",
        "message_id",
        "name",
        "named_path",
        "path",
        "sent_at",
        "sent_mtime",
        "sent_sha256",
        "size",
        "unavailable",
      ].toSorted()
    );

    const response17 = await door(
      `attachments/${String(defined(html).id)}/view`
    );
    const view = z
      .record(z.string(), z.unknown())
      .parse(await response17.json());
    expect(Object.keys(view).toSorted()).toEqual([
      "attachment",
      "html",
      "serverSession",
      "text",
      "version",
    ]);
    const assetBase =
      /<base href="(?<capture1>\/api\/html-assets\/[^"]+\/)">/u.exec(
        textValue(view.html)
      )?.[1];
    expect(assetBase).toBeTruthy();
    const asset = await door(
      `html-assets/${defined(assetBase).slice("/api/html-assets/".length)}sun.png`
    );
    expect(asset.status).toBe(200);
    expect(Buffer.from(await asset.arrayBuffer()).equals(ONE_PIXEL_PNG)).toBe(
      true
    );

    const annotation = {
      id: "ann-1",
      blockId: "block-1",
      startOffset: 0,
      endOffset: 5,
      type: "COMMENT",
      text: "Why three?",
      originalText: "Retry",
      createdA: 1_791_460_320_000,
    };
    const saved = await door("annotations", {
      body: {
        idempotency_key: keys(),
        attachment_id: defined(md).id,
        version: "current",
        annotation,
      },
    });
    expect(saved.status).toBe(200);
    const record = z
      .record(z.string(), z.unknown())
      .parse(await saved.json()).annotation;
    expect(record).toMatchObject({
      id: "ann-1",
      attachment_id: defined(md).id,
      version: "current",
      removed_at: null,
      sent_reply_id: null,
      annotation,
    });
    const removed = await door("annotations/ann-1/remove", {
      body: { idempotency_key: keys() },
    });
    expect(
      fields(
        z.record(z.string(), z.unknown()).parse(await removed.json()).annotation
      ).removed_at
    ).toBeTruthy();
  });

  test("7.19 to 7.24: the guide and a tick, the decision switch, decisions, live sessions, New message", async () => {
    const guide = await door(`messages/${guideMessage}/guide`);
    expect(guide.status).toBe(200);
    const g = z.record(z.string(), z.unknown()).parse(await guide.json());
    expect(Object.keys(g).toSorted()).toEqual([
      "guide",
      "message_id",
      "snapshot",
    ]);
    expect(fields(g.guide).title).toBe("Token refresh");
    const tick = await door(`messages/${guideMessage}/guide/reviewed`, {
      body: { idempotency_key: keys(), reviewed: [true] },
    });
    expect(await tick.json()).toEqual({
      message_id: guideMessage,
      reviewed: [true],
    });
    const response18 = await door(`messages/${threadId}/guide`);
    expect(response18.status).toBe(404);

    const response19 = await door(`threads/${threadId}`);
    const thread = z
      .record(z.string(), z.unknown())
      .parse(await response19.json());
    const open = defined(
      rows(defined(rows(fields(thread.thread).messages)[0]).questions)[1]
    );
    const decision = await door(`messages/${threadId}/decision`, {
      body: {
        idempotency_key: keys(),
        key: open.key,
        recording: true,
        draft: { text: "Ship behind a flag.", reason: null },
      },
    });
    expect(decision.status).toBe(200);
    expect(
      z.record(z.string(), z.unknown()).parse(await decision.json()).question
    ).toMatchObject({
      key: open.key,
      decision_recording: true,
      decision_draft: { text: "Ship behind a flag.", reason: null },
    });
    const response20 = await door(
      `decisions?project=${String(fields(fields(thread.thread).project).id)}`
    );
    const decisions = z
      .record(z.string(), z.unknown())
      .parse(await response20.json());
    expect(Object.keys(decisions).toSorted()).toEqual([
      "cursor",
      "decisions",
      "project_counts",
      "project_id",
      "serverSession",
      "waiting",
    ]);
    expect(rows(decisions.waiting).map((d: Json) => d.prompt)).toContain(
      "Ship it behind a flag?"
    );

    // No live session yet: New message writes nothing.
    const writer = z
      .string()
      .parse(
        fields(defined(rows(fields(thread.thread).messages)[0]).author).session
      );
    const none = await door(`threads/${threadId}/message`, {
      body: {
        idempotency_key: keys(),
        session: writer,
        body: "Also the EU account.",
      },
    });
    expect(none.status).toBe(409);
    expect(
      z.record(z.string(), z.unknown()).parse(await none.json()).code
    ).toBe("session_not_live");
    // The agent's connection polls once, saying where it works: now it is live.
    const poll = await fetch(`${base}/api/inbox/bridge/poll`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${registry(w).token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session: writer,
        host: "claude-code",
        waitMs: 0,
        project_path: w.project,
      }),
    });
    expect(poll.status).toBe(200);
    const response21 = await door(`threads/${threadId}/sessions`);
    const sessions = z
      .record(z.string(), z.unknown())
      .parse(await response21.json());
    expect(Object.keys(sessions).toSorted()).toEqual([
      "home",
      "project",
      "serverSession",
      "sessions",
    ]);
    expect(rows(sessions.sessions).map((s: Json) => s.session)).toContain(
      writer
    );
    const key = keys();
    const message = await door(`threads/${threadId}/message`, {
      body: {
        idempotency_key: key,
        session: writer,
        body: "Also the EU account.",
      },
    });
    expect(message.status).toBe(200);
    expect(
      z.record(z.string(), z.unknown()).parse(await message.json())
    ).toMatchObject({
      replayed: false,
      message: {
        author: { kind: "person" },
        to: { host: "claude-code", session: writer },
        idempotency_key: key,
      },
    });
  });

  test("7.12 and 7.13: resolve, then delete the thread", async () => {
    const resolved = await door(`messages/${threadId}/resolve`, {
      body: { idempotency_key: keys(), resolved: true },
    });
    expect(
      fields(
        z.record(z.string(), z.unknown()).parse(await resolved.json()).thread
      ).resolved_at
    ).toBeTruthy();
    // The window moved archived threads out of its list (Settings lists them);
    // the phone's list is unchanged unless it asks: the thread stays in Quiet.
    const response22 = await door("threads");
    const list = z
      .record(z.string(), z.unknown())
      .parse(await response22.json());
    const quiet = rows(
      defined(rows(list.sections).find((s) => s.id === "quiet")).threads
    ).map((t) => t.thread_id);
    expect(quiet).toContain(threadId);
    const response23 = await door("threads?archived=exclude");
    const apart = z
      .record(z.string(), z.unknown())
      .parse(await response23.json());
    expect(
      rows(apart.sections)
        .flatMap((s: Json) => rows(s.threads))
        .map((t: Json) => t.thread_id)
    ).not.toContain(threadId);
    const response24 = await door("threads/archived");
    const archived = z
      .record(z.string(), z.unknown())
      .parse(await response24.json());
    expect(rows(archived.threads).map((t: Json) => t.thread_id)).toContain(
      threadId
    );
    const deleted = await door(`threads/${threadId}/delete`, {
      body: { idempotency_key: keys() },
    });
    expect(deleted.status).toBe(200);
    const body = z.record(z.string(), z.unknown()).parse(await deleted.json());
    expect(body.ok).toBe(true);
    expect(Object.keys(fields(body.store)).toSorted()).toEqual([
      "bytes",
      "dir",
      "projects",
    ]);
    const response25 = await door(`threads/${threadId}`);
    expect(response25.status).toBe(404);
  });

  test("the answers survive a restart: a key sent before it replays after it", async () => {
    const key = keys();
    const first = await door(`messages/${guideMessage}/guide/reviewed`, {
      body: { idempotency_key: key, reviewed: [false] },
    });
    expect(first.status).toBe(200);
    await stopInbox(w);
    const entry = startInbox(w);
    base = `http://127.0.0.1:${entry.port}`;
    const response26 = await fetch(`${base}/api/inbox/health`);
    serverSession = textValue(
      z.record(z.string(), z.unknown()).parse(await response26.json())
        .serverSession
    );
    const again = await door(`messages/${guideMessage}/guide/reviewed`, {
      body: { idempotency_key: key, reviewed: [false] },
    });
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await again.json()).toEqual({
      message_id: guideMessage,
      reviewed: [false],
    });
  }, 30_000);

  test("7.36 and 7.37: the window lists phones newest first with last seen; Remove revokes, closes the phone's stream, and its next call is 401", async () => {
    const made = await offer();
    const response27 = await door("pair", {
      token: null,
      body: {
        code: fields(made.offer).code,
        name: "Work iPhone",
        platform: "ios",
      },
    });
    const second = z
      .record(z.string(), z.unknown())
      .parse(await response27.json());
    const response28 = await win("/api/inbox/devices");
    const listed = z
      .record(z.string(), z.unknown())
      .parse(await response28.json());
    expect(Object.keys(listed)).toEqual(["devices"]);
    expect(rows(listed.devices).map((d: Json) => d.name)).toEqual([
      "Work iPhone",
      "iPhone",
    ]);
    for (const device of rows(listed.devices)) {
      expect(Object.keys(device).toSorted()).toEqual(DEVICE_KEYS);
    }
    const mine = rows(listed.devices).find((d: Json) => d.id === deviceId);
    expect(Date.parse(textValue(defined(mine).last_seen_at))).toBeGreaterThan(
      Date.parse(textValue(defined(mine).created_at))
    );

    const stream = await door("events", { token: textValue(second.token) });
    const reader = defined(stream.body).getReader();
    await reader.read();
    const removed = await win(
      `/api/inbox/devices/${String(fields(second.device).id)}/revoke`,
      {
        serverSession,
      }
    );
    expect(removed.status).toBe(200);
    const r = z
      .record(z.string(), z.unknown())
      .parse(await removed.json()).device;
    expect(Object.keys(fields(r)).toSorted()).toEqual(DEVICE_KEYS);
    expect(fields(r).revoked_at).toBeTruthy();
    // The open stream ends.
    let ended = false;
    const deadline = Date.now() + 5000;
    for await (const _ of attempts(() => !ended && Date.now() < deadline)) {
      const result = await reader.read();
      ended = result.done;
    }
    expect(ended).toBe(true);
    expect(
      existsSync(
        join(
          w.dataDir,
          "inbox",
          "device-secrets",
          textValue(fields(second.device).id)
        )
      )
    ).toBe(false);
    const after = await door("threads", { token: textValue(second.token) });
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual({
      error: "This phone was removed from the Inbox. Pair it again.",
      code: "device_revoked",
    });
    const response29 = await win("/api/inbox/devices");
    expect(
      rows(fields(await response29.json()).devices).map((d) => d.id)
    ).toEqual([deviceId]);
    const response30 = await win("/api/inbox/devices/dev_nope/revoke", {
      serverSession,
    });
    expect(response30.status).toBe(404);
  });

  test("7.25: the phone removes itself; twice changes nothing; every later request is device_revoked", async () => {
    const first = await door("revoke", { body: {} });
    expect(first.status).toBe(200);
    const { device } = z
      .record(z.string(), z.unknown())
      .parse(await first.json());
    expect(device).toMatchObject({ id: deviceId, name: "iPhone" });
    expect(fields(device).revoked_at).toBeTruthy();
    for await (const path of inOrder(["health", "threads", "revoke"])) {
      const response = await door(path, {
        method: path === "revoke" ? "POST" : "GET",
        body: path === "revoke" ? {} : undefined,
      });
      expect([
        path,
        response.status,
        z.record(z.string(), z.unknown()).parse(await response.json()).code,
      ]).toEqual([path, 401, "device_revoked"]);
    }
    const response31 = await win("/api/inbox/devices");
    expect(
      z.record(z.string(), z.unknown()).parse(await response31.json()).devices
    ).toEqual([]);
    if (hasValue(inboxBinary())) {
      w.proof("door proof ran against the compiled binary");
    }
  });
});

const refused = async (response: Response) => [
  response.status,
  z.record(z.string(), z.unknown()).parse(await response.json()).code,
];

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

describe("the device door, in process", () => {
  const roots: string[] = [];
  afterAll(() => {
    resetServedHostnamesForTests();
    for (const root of roots) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an offer expires with its window: 10 minutes after it was made, its code is 410", async () => {
    const dataDir = mkdtempSync(
      join(tmpdir(), "plannotator-inbox-devices-clock-")
    );
    roots.push(dataDir);
    let clock = Date.parse("2026-10-08T10:00:00.000Z");
    const inbox = await startInboxServer({
      dataDir,
      binaryPath: null,
      phones: true,
      now: () => new Date(clock),
    });
    try {
      const base = `http://127.0.0.1:${inbox.port}`;
      const response32 = await fetch(`${base}/api/inbox/pairing`, {
        method: "POST",
        body: "{}",
      });
      const made = z
        .record(z.string(), z.unknown())
        .parse(await response32.json());
      expect(fields(made.offer).expires_at).toBe("2026-10-08T10:10:00.000Z");
      clock += 10 * 60_000;
      const late = await fetch(`${base}/api/inbox/device/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: fields(made.offer).code,
          name: "iPhone",
          platform: "ios",
        }),
      });
      expect(late.status).toBe(410);
      expect(
        z.record(z.string(), z.unknown()).parse(await late.json()).code
      ).toBe("offer_expired");
    } finally {
      inbox.stop();
    }
  });

  test("the tailnet reaches only the door: tailscale serve points at a door-only listener, so a spoofed Host reaches no window route; the mapping and the listener go when the switch goes off and at a clean stop or restart", async () => {
    const dataDir = mkdtempSync(
      join(tmpdir(), "plannotator-inbox-devices-tailnet-")
    );
    roots.push(dataDir);
    // Tailscale's serve config, kept by a scripted CLI through the seam the Inbox runs the real one with.
    const serve = new Map<number, string>();
    // Tailscale failing to answer status, or to publish (stopped, signed out).
    const down = { status: false, serve: false };
    const calls: string[][] = [];

    const tailscale: TailscaleRunner = (args) => {
      calls.push(args);
      const fail = { status: 1, stdout: "", stderr: "Tailscale is stopped." };
      if (args[1] === "status" && down.status) {
        return fail;
      }
      if (args[1] !== "status" && !args.includes("off") && down.serve) {
        return fail;
      }
      if (args[1] === "status") {
        if (serve.size === 0) {
          return ok("{}");
        }
        const TCP = Object.fromEntries(
          [...serve.keys()].map((p) => [String(p), { HTTPS: true }])
        );
        const Web = Object.fromEntries(
          [...serve].map(([p, proxy]) => [
            `macbook-pro.tail0000.ts.net:${p}`,
            { Handlers: { "/": { Proxy: proxy } } },
          ])
        );
        return ok(JSON.stringify({ TCP, Web }));
      }
      const httpsPort = Number(
        defined(/--https=(?<capture1>\d+)/u.exec(args.join(" ")))[1]
      );
      if (args.includes("off")) {
        serve.delete(httpsPort);
        return ok();
      }
      serve.set(httpsPort, defined(args.at(-1)));
      return ok(
        `Available within your tailnet:\n\nhttps://macbook-pro.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`
      );
    };

    try {
      const inbox = await startInboxServer({
        dataDir,
        binaryPath: null,
        phones: true,
        tailscale,
      });
      const main = `http://127.0.0.1:${inbox.port}`;
      const on = await fetch(`${main}/api/inbox/tailnet`, {
        method: "POST",
        body: JSON.stringify({ on: true }),
      });
      expect(
        z.record(z.string(), z.unknown()).parse(await on.json()).tailnet
      ).toMatchObject({
        on: true,
        address: "macbook-pro.tail0000.ts.net:8443",
      });
      // What tailscale serve forwards to: the door listener, never the window's port.
      const target = defined(serve.get(8443));
      const doorPort = Number(new URL(target).port);
      expect(target).toBe(`http://127.0.0.1:${doorPort}`);
      expect(doorPort).not.toBe(inbox.port);
      expect(
        fields(
          JSON.parse(
            readFileSync(join(dataDir, "inbox", "inbox.json"), "utf-8")
          )
        ).tailnet
      ).toEqual({ https_port: 8443, door_port: doorPort });
      const tailnetDoor = `http://127.0.0.1:${doorPort}`;

      // A tailnet peer through serve: the door works there.
      const response33 = await fetch(`${main}/api/inbox/pairing`, {
        method: "POST",
        body: "{}",
      });
      const made = z
        .record(z.string(), z.unknown())
        .parse(await response33.json());
      const paired = await fetch(`${tailnetDoor}/api/inbox/device/pair`, {
        method: "POST",
        headers: {
          Host: "macbook-pro.tail0000.ts.net:8443",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          code: fields(made.offer).code,
          name: "iPhone",
          platform: "ios",
        }),
      });
      expect(paired.status).toBe(201);
      const { token } = z
        .record(z.string(), z.unknown())
        .parse(await paired.json());
      const response34 = await fetch(
        `${tailnetDoor}/api/inbox/device/threads`,
        {
          headers: { Authorization: `Bearer ${String(token)}` },
        }
      );
      expect(response34.status).toBe(200);

      // The same peer spoofing a loopback Host (serve passes it through) reaches no window route there.
      for await (const host of inOrder([
        "localhost",
        "127.0.0.1",
        `127.0.0.1:${inbox.port}`,
        "macbook-pro.tail0000.ts.net:8443",
      ])) {
        for await (const [method, path] of inOrder([
          ["GET", "/"],
          ["GET", "/api/inbox/threads"],
          ["POST", "/api/inbox/pairing"],
          ["POST", "/mcp"],
          ["GET", "/api/inbox/settings"],
          ["POST", "/api/inbox/settings"],
          ["POST", "/api/inbox/restart"],
          ["POST", "/api/inbox/projects/prj_x/delete"],
          ["POST", "/api/inbox/bridge/poll"],
          ["POST", "/api/inbox/control/stop"],
          ["GET", "/api/inbox/devices"],
          ["POST", "/api/inbox/tailnet"],
        ] as const)) {
          const response = await fetch(`${tailnetDoor}${path}`, {
            method,
            headers: { Host: host },
            ...(method === "POST" ? { body: "{}" } : {}),
          });
          expect([host, path, ...(await refused(response))]).toEqual([
            host,
            path,
            404,
            "device_route_not_found",
          ]);
        }
      }
      // The window's port never learns the tailnet name (phones use their own listener).
      const response35 = await fetch(`${main}/api/inbox/threads`, {
        headers: { Host: "macbook-pro.tail0000.ts.net:8443" },
      });
      expect(response35.status).toBe(403);
      // The window's own port is unchanged: a loopback client with no Origin is served as before.
      const response36 = await fetch(`${main}/api/inbox/threads`, {
        headers: { Host: "localhost" },
      });
      expect(response36.status).toBe(200);
      const response37 = await fetch(`${main}/api/inbox/pairing`, {
        method: "POST",
        headers: { Host: "localhost" },
        body: "{}",
      });
      expect(response37.status).toBe(201);

      // Off while Tailscale cannot answer: nothing changes and the window is told, so door_port still names the mapping to take down.
      down.status = true;
      const stuck = await fetch(`${main}/api/inbox/tailnet`, {
        method: "POST",
        body: JSON.stringify({ on: false }),
      });
      expect(await refused(stuck)).toEqual([409, "tailnet_unavailable"]);
      expect(serve.get(8443)).toBe(target);
      expect(
        fields(
          JSON.parse(
            readFileSync(join(dataDir, "inbox", "inbox.json"), "utf-8")
          )
        ).tailnet
      ).toEqual({ https_port: 8443, door_port: doorPort });
      const response38 = await fetch(`${tailnetDoor}/api/inbox/device/health`, {
        headers: { Authorization: `Bearer ${String(token)}` },
      });
      expect(response38.status).toBe(200);
      down.status = false;

      // Off: the mapping and the listener are gone; the switch is cleared.
      await fetch(`${main}/api/inbox/tailnet`, {
        method: "POST",
        body: JSON.stringify({ on: false }),
      });
      expect(serve.has(8443)).toBe(false);
      expect(
        await fetch(`${tailnetDoor}/api/inbox/device/health`)
          .then(() => "answered")
          .catch(() => "closed")
      ).toBe("closed");
      expect(
        fields(
          JSON.parse(
            readFileSync(join(dataDir, "inbox", "inbox.json"), "utf-8")
          )
        ).tailnet
      ).toBeUndefined();

      // On again, then a clean stop: both go, the switch stays on for the next start, which publishes again.
      await fetch(`${main}/api/inbox/tailnet`, {
        method: "POST",
        body: JSON.stringify({ on: true }),
      });
      expect(serve.has(8443)).toBe(true);
      inbox.stop();
      expect(serve.has(8443)).toBe(false);
      expect(
        fields(
          fields(
            JSON.parse(
              readFileSync(join(dataDir, "inbox", "inbox.json"), "utf-8")
            )
          ).tailnet
        ).https_port
      ).toBe(8443);
      let atRestart: string | undefined = "not called";
      const next = await startInboxServer({
        dataDir,
        binaryPath: null,
        phones: true,
        tailscale,
        onRestartRequested: () => {
          atRestart = serve.get(8443);
        },
      });
      expect(serve.get(8443)).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
      expect(serve.get(8443)).not.toBe(`http://127.0.0.1:${next.port}`);
      // Restart to update takes the mapping down before the new run starts (no race with its publish).
      const response39 = await fetch(
        `http://127.0.0.1:${next.port}/api/inbox/restart`,
        {
          method: "POST",
          body: "{}",
        }
      );
      expect(response39.status).toBe(200);
      await Bun.sleep(150);
      expect(atRestart).toBeUndefined();

      // After a crash (kill -9): the mapping still points at the dead run's door listener.
      const crashed = await startInboxServer({
        dataDir,
        binaryPath: null,
        phones: true,
        tailscale,
      });
      const deadDoor = defined(serve.get(8443));
      crashed.stop();
      serve.set(8443, deadDoor);
      // The next start that cannot publish takes that leftover down rather than leave it.
      down.serve = true;
      const unpublished = await startInboxServer({
        dataDir,
        binaryPath: null,
        phones: true,
        tailscale,
      });
      expect(serve.has(8443)).toBe(false);
      unpublished.stop();
      down.serve = false;
      // With the Inbox stopped, uninstall --purge's take-down finds it by door_port.
      const leftover = `http://127.0.0.1:${String(fields(fields(JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf-8"))).tailnet).door_port)}`;
      serve.set(8443, leftover);
      expect(takeDownInboxTailnet(dataDir, tailscale)).toBe("removed");
      expect(serve.has(8443)).toBe(false);
      expect(takeDownInboxTailnet(dataDir, tailscale)).toBe("none");

      // A mapping someone else put on 8443 is never taken down.
      const third = await startInboxServer({
        dataDir,
        binaryPath: null,
        phones: true,
        tailscale,
      });
      serve.set(8443, "http://127.0.0.1:3000");
      third.stop();
      expect(serve.get(8443)).toBe("http://127.0.0.1:3000");
      expect(takeDownInboxTailnet(dataDir, tailscale)).toBe("none");
      // A data dir whose switch was never on spawns no tailscale at all.
      const before = calls.length;
      expect(
        takeDownInboxTailnet(
          mkdtempSync(join(tmpdir(), "plannotator-inbox-devices-none-")),
          tailscale
        )
      ).toBe("none");
      expect(calls.length).toBe(before);
    } finally {
      resetServedHostnamesForTests();
    }
  });
  test("one command sent twice at once is applied once: the second waits for the first and replays its answer", async () => {
    const dataDir = mkdtempSync(
      join(tmpdir(), "plannotator-inbox-devices-race-")
    );
    roots.push(dataDir);
    // The window's handler, counted: the door hands each allowed request to it.
    let applied = 0;
    const phones = createInboxDevices({
      dataDir,
      serverSession: "0".repeat(32),
      port: () => 1,
      registry: () => ({
        v: 1,
        pid: process.pid,
        port: 1,
        url: "",
        version: "dev",
        token: "t".repeat(64),
        serverSession: "0".repeat(32),
        startedAt: "",
      }),
      readBody: async (req) =>
        z.record(z.string(), z.unknown()).parse(await req.json()),
      dispatch: async () => {
        applied += 1;
        await Bun.sleep(20);
        return Response.json({ thread: { thread_id: "msg_x" } });
      },
    });
    const made = z.record(z.string(), z.unknown()).parse(
      await defined(
        await phones.windowRoute(
          new Request("http://127.0.0.1/api/inbox/pairing", {
            method: "POST",
            body: "{}",
          }),
          new URL("http://127.0.0.1/api/inbox/pairing")
        )
      ).json()
    );
    const pairUrl = new URL("http://127.0.0.1/api/inbox/device/pair");
    const response40 = await phones.door(
      new Request(pairUrl, {
        method: "POST",
        body: JSON.stringify({
          code: fields(made.offer).code,
          name: "iPhone",
          platform: "ios",
        }),
      }),
      pairUrl
    );
    const paired = z
      .record(z.string(), z.unknown())
      .parse(await response40.json());
    const url = new URL("http://127.0.0.1/api/inbox/device/threads/msg_x/seen");
    const send = async () =>
      await phones.door(
        new Request(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${String(paired.token)}` },
          body: JSON.stringify({ idempotency_key: "same-tap" }),
        }),
        url
      );
    // Both bodies are already in memory, so both requests reach the key check in the same turn.
    const [a, b] = await Promise.all([send(), send()]);
    expect(applied).toBe(1);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([
      a.headers.get("idempotent-replayed"),
      b.headers.get("idempotent-replayed"),
    ]).toEqual([null, "true"]);
  });
});
