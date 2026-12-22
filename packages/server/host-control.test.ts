/**
 * Host-only session control on the real Bun servers (`/api/host/status`,
 * `/api/host/close`; packages/shared/host-control.ts).
 *
 * What regresses if this fails: an agent closing a review deletes the
 * reviewer's unsent comments, delivers a decision it should not, reaches a
 * server without its launch token or from a browser page, or closes a plan
 * review; or the tab never learns the review was closed.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { attempts } from "@plannotator/ai/types";
import { z } from "zod";

import { startAnnotateServer } from "./annotate";
import { resolveHostControlToken } from "./host-control";
import { startPlannotatorServer } from "./index";
import { startReviewServer } from "./review";
import { fields, defined } from "./test-values";

const { join } = nodePath;

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const TOKEN = "t".repeat(40);
const ENV_KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_FEEDBACK_HISTORY",
  "PLANNOTATOR_ANNOTATE_HISTORY",
] as const;
const saved: Record<string, string | undefined> = {};
const tempDirs: string[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
  }
  const dir = mkdtempSync(join(tmpdir(), "plannotator-host-control-"));
  tempDirs.push(dir);
  process.env.PLANNOTATOR_DATA_DIR = dir;
  process.env.PLANNOTATOR_AI = "disabled";
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
  process.env.PLANNOTATOR_ANNOTATE_HISTORY = "0";
  delete process.env.PLANNOTATOR_PORT;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = defined(saved[key]);
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const auth = { Authorization: `Bearer ${TOKEN}` };
const status = async (url: string, headers: Record<string, string> = auth) =>
  await fetch(`${url}/api/host/status`, { headers });
const close = async (url: string, headers: Record<string, string> = auth) =>
  await fetch(`${url}/api/host/close`, { method: "POST", headers });
const saveDraft = async (url: string, draft: Record<string, unknown>) =>
  await fetch(`${url}/api/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
const loadDraft = async (url: string) => await fetch(`${url}/api/draft`);

/** Read SSE `data:` events from the external-annotation stream until `want` matches one. */
const waitForEvent = async (
  url: string,
  want: (event: Record<string, unknown>) => boolean,
  act: () => Promise<void>
) => {
  const response = await fetch(`${url}/api/external-annotations/stream`);
  const reader = defined(response.body).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // The first event (snapshot) proves the stream is subscribed before we act.
  let acted = false;
  const deadline = Date.now() + 3000;
  try {
    for await (const _ of attempts(() => Date.now() < deadline)) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (!chunk.startsWith("data: ")) {
          continue;
        }
        const event = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(chunk.slice(6)));
        if (want(event)) {
          return event;
        }
      }
      if (!acted) {
        acted = true;
        await act();
      }
    }
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
};

const start = async (
  options: Partial<Parameters<typeof startAnnotateServer>[0]> = {},
  withToken = true
) =>
  await startAnnotateServer({
    markdown: `# Host control ${Math.random()}`,
    filePath: join(tmpdir(), "notes.md"),
    htmlContent: MINIMAL_HTML,
    ...(withToken ? { hostControlToken: TOKEN } : {}),
    ...options,
  });

describe("host control: annotate", () => {
  test("guards: off without a token, refused from a browser page or with the wrong token", async () => {
    const off = await start({}, false);
    try {
      const answer = await close(off.url);
      expect(answer.status).toBe(404);
      // Coded, so the mod does not mistake it for an older CLI and TERM it.
      const payload = fields(await answer.json());
      expect(payload.code).toBe("host_control_disabled");
    } finally {
      off.stop();
    }
    const server = await start();
    try {
      const response2 = await status(server.url, {
        ...auth,
        Origin: server.url,
      });
      expect(response2.status).toBe(403);
      const response3 = await status(server.url, {
        Authorization: "Bearer wrong",
      });
      expect(response3.status).toBe(401);
      const response4 = await status(server.url, {});
      expect(response4.status).toBe(401);
      const response5 = await close(server.url, {});
      expect(response5.status).toBe(401);
      const response6 = await fetch(`${server.url}/api/host/close`, {
        headers: auth,
      });
      expect(response6.status).toBe(405);
    } finally {
      server.stop();
    }
  });

  test("status counts the draft; close keeps it, settles as an agent dismissal, and tells the tab", async () => {
    const server = await start();
    try {
      await saveDraft(server.url, {
        annotations: [{ id: "a1" }, { id: "a2" }],
        codeAnnotations: [],
        globalAttachments: [],
      });
      const response7 = await status(server.url);
      const before = fields(await response7.json());
      expect(before).toMatchObject({
        kind: "annotate",
        unsentAnnotations: 2,
        decided: false,
      });
      expect(before.documents).toEqual([join(tmpdir(), "notes.md")]);

      let closeBody: unknown;
      const event = await waitForEvent(
        server.url,
        (e) => e.type === "session-closed",
        async () => {
          const response = await close(server.url);
          expect(response.status).toBe(200);
          closeBody = await response.json();
        }
      );
      expect(closeBody).toEqual({ unsentAnnotations: 2 });
      expect(event).toEqual({
        type: "session-closed",
        by: "agent",
        unsentAnnotations: 2,
      });

      const decision = await server.waitForDecision();
      expect(decision).toMatchObject({
        exit: true,
        closedBy: "agent",
        unsentAnnotations: 2,
      });
      // The reviewer's comments survive the close.
      const response8 = await loadDraft(server.url);
      const draft = fields(await response8.json());
      expect(draft.annotations).toHaveLength(2);

      // A second close (or a late reviewer decision) loses.
      const response9 = await close(server.url);
      expect(response9.status).toBe(409);
      const payload2 = await status(server.url).then(async (r) =>
        fields(await r.json())
      );
      expect(payload2.decided).toBe(true);
      const response10 = await fetch(`${server.url}/api/exit`, {
        method: "POST",
      });
      expect(response10.status).toBe(409);
    } finally {
      server.stop();
    }
  });

  test("in-process control matches the endpoints", async () => {
    const server = await start({}, false);
    try {
      expect(server.hostControl.close?.()).toEqual({
        closed: true,
        unsentAnnotations: 0,
      });
      expect(server.hostControl.close?.()).toEqual({
        closed: false,
        reason: "decided",
      });
    } finally {
      server.stop();
    }
  });
});

describe("host control: remote mode", () => {
  // The failure: a remote session (reachable beyond loopback) answers host
  // control with the launch token.
  test("remote mode turns the endpoints off even with a token", () => {
    process.env.PLANNOTATOR_REMOTE = "1";
    expect(resolveHostControlToken(TOKEN)).toBeUndefined();
    process.env.PLANNOTATOR_REMOTE = "0";
    expect(resolveHostControlToken(TOKEN)).toBe(TOKEN);
  });
});

describe("host control: review", () => {
  test("close keeps the draft and settles as an agent dismissal", async () => {
    const server = await startReviewServer({
      rawPatch: "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n",
      gitRef: "HEAD",
      htmlContent: MINIMAL_HTML,
      origin: "claude-code",
      hostControlToken: TOKEN,
    });
    try {
      await saveDraft(server.url, {
        annotations: [],
        codeAnnotations: [{ id: "c1" }],
        globalAttachments: [],
      });
      const response11 = await status(server.url);
      expect(await response11.json()).toMatchObject({
        kind: "review",
        unsentAnnotations: 1,
        decided: false,
      });
      const response = await close(server.url);
      expect(await response.json()).toEqual({ unsentAnnotations: 1 });
      expect(await server.waitForDecision()).toMatchObject({
        approved: false,
        exit: true,
        closedBy: "agent",
      });
      const response12 = await loadDraft(server.url);
      const draft = fields(await response12.json());
      expect(draft.codeAnnotations).toHaveLength(1);
      const response13 = await close(server.url);
      expect(response13.status).toBe(409);

      // The tab still open after the close: its late decision is refused
      // rather than answered ok, and must not delete the kept draft.
      const feedback = await fetch(`${server.url}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approved: false,
          feedback: "late",
          annotations: [{ id: "c1" }],
        }),
      });
      expect(feedback.status).toBe(409);
      const response14 = await fetch(`${server.url}/api/exit`, {
        method: "POST",
      });
      expect(response14.status).toBe(409);
      const response15 = await loadDraft(server.url);
      const payload3 = fields(await response15.json());
      expect(payload3.codeAnnotations).toHaveLength(1);
    } finally {
      server.stop();
    }
  });
});

describe("host control: plan", () => {
  test("status answers; a plan review cannot be closed by the host", async () => {
    const server = await startPlannotatorServer({
      plan: `# Plan ${Math.random()}\n\n- step\n`,
      htmlContent: MINIMAL_HTML,
      origin: "claude-code",
      hostControlToken: TOKEN,
    });
    try {
      const response16 = await status(server.url);
      expect(await response16.json()).toMatchObject({
        kind: "plan",
        decided: false,
      });
      const response = await close(server.url);
      expect(response.status).toBe(409);
      const payload4 = fields(await response.json());
      expect(payload4.code).toBe("not_closable");
    } finally {
      await server.stop();
    }
  });
});
