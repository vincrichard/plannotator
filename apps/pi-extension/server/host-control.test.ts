/**
 * Pi mirror of packages/server/host-control.test.ts: host-only session
 * control on the node:http servers (`/api/host/status`, `/api/host/close`,
 * and the in-process `hostControl` Pi itself calls).
 *
 * What regresses if this fails: closing a Pi-hosted review deletes the
 * reviewer's unsent comments or reports it as the reviewer's own close, the
 * endpoints answer without the launch token, or a plan review can be closed.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { inOrder } from "../generated/ai/types.ts";
import { jsonRecord } from "../test-support.ts";
import { required } from "../values.ts";
import { resolveHostControlToken } from "./host-control.ts";
import { startAnnotateServer } from "./server-annotate.ts";
import { startPlanReviewServer } from "./server-plan.ts";
import { startReviewServer } from "./server-review.ts";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const TOKEN = "p".repeat(40);
const ENV_KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_FEEDBACK_HISTORY",
  "PLANNOTATOR_ANNOTATE_HISTORY",
] as const;

const sandboxed = async (run: () => Promise<void>): Promise<void> => {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
  }
  const dataDir = mkdtempSync(
    path.join(tmpdir(), "plannotator-pi-host-control-")
  );
  try {
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.PLANNOTATOR_AI = "disabled";
    process.env.PLANNOTATOR_REMOTE = "0";
    process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
    process.env.PLANNOTATOR_ANNOTATE_HISTORY = "0";
    delete process.env.PLANNOTATOR_PORT;
    await run();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = required(saved[key]);
      }
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
};

const auth = { Authorization: `Bearer ${TOKEN}` };
const saveDraft = async (url: string, draft: Record<string, unknown>) =>
  await fetch(`${url}/api/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });

describe("Pi host control", () => {
  test("durable lifecycle requests explicitly refuse without saving or deciding", async () => {
    await sandboxed(async () => {
      const server = await startReviewServer({
        rawPatch: "",
        gitRef: "HEAD",
        htmlContent: MINIMAL_HTML,
        hostControlToken: TOKEN,
      });
      try {
        for await (const { pathname, method } of inOrder([
          { pathname: "/api/host/suspend", method: "POST" },
          { pathname: "/api/review-lifecycle/drafts", method: "GET" },
          { pathname: "/api/review-lifecycle/activity", method: "POST" },
          { pathname: "/api/review-lifecycle/refresh", method: "POST" },
        ])) {
          const response = await fetch(`${server.url}${pathname}`, {
            method,
            headers: auth,
          });
          expect(response.status).toBe(404);
          const body = await jsonRecord(response);
          expect(body.code).toBe("review_lifecycle_unsupported");
          expect(body.saved).toBeUndefined();
        }
        const nextResponse = await fetch(`${server.url}/api/diff`);
        const nextBody = await jsonRecord(nextResponse);
        expect(nextBody.reviewLifecycle).toBeUndefined();
        expect(server.hostControl.status().decided).toBe(false);
      } finally {
        server.stop();
      }
    });
  });

  test("annotate: guarded endpoints; close keeps the draft and settles as an agent dismissal", async () => {
    await sandboxed(async () => {
      const server = await startAnnotateServer({
        markdown: `# Pi host control ${Math.random()}`,
        filePath: path.join(tmpdir(), "notes.md"),
        htmlContent: MINIMAL_HTML,
        hostControlToken: TOKEN,
      });
      try {
        const response = await fetch(`${server.url}/api/host/status`);
        expect(response.status).toBe(401);
        const nextResponse = await fetch(`${server.url}/api/host/status`, {
          headers: { ...auth, Origin: server.url },
        });
        expect(nextResponse.status).toBe(403);
        await saveDraft(server.url, {
          annotations: [{ id: "a1" }],
          codeAnnotations: [],
          globalAttachments: [],
        });
        const thirdResponse = await fetch(`${server.url}/api/host/status`, {
          headers: auth,
        });
        const status = await jsonRecord(thirdResponse);
        expect(status).toMatchObject({
          kind: "annotate",
          unsentAnnotations: 1,
          decided: false,
        });

        const closed = await fetch(`${server.url}/api/host/close`, {
          method: "POST",
          headers: auth,
        });
        expect(await jsonRecord(closed)).toEqual({ unsentAnnotations: 1 });
        expect(await server.waitForDecision()).toMatchObject({
          exit: true,
          closedBy: "agent",
          unsentAnnotations: 1,
        });
        const fourthResponse = await fetch(`${server.url}/api/draft`);
        const draft = await jsonRecord(fourthResponse);
        expect(draft.annotations).toHaveLength(1);
        expect(server.hostControl.close?.()).toEqual({
          closed: false,
          reason: "decided",
        });
      } finally {
        server.stop();
      }
    });
  });

  test("without a token the endpoints are off, and Pi still closes in-process", async () => {
    await sandboxed(async () => {
      const server = await startReviewServer({
        rawPatch: "diff --git a/a b/a\n@@ -1 +1 @@\n-a\n+b\n",
        gitRef: "HEAD",
        htmlContent: MINIMAL_HTML,
      });
      try {
        const off = await fetch(`${server.url}/api/host/close`, {
          method: "POST",
          headers: auth,
        });
        expect(off.status).toBe(404);
        // Coded, so a host does not mistake it for an older CLI and TERM it.
        const nextBody = await jsonRecord(off);
        expect(nextBody.code).toBe("host_control_disabled");
        await saveDraft(server.url, {
          annotations: [],
          codeAnnotations: [{ id: "c1" }],
          globalAttachments: [],
        });
        expect(server.hostControl.close?.()).toEqual({
          closed: true,
          unsentAnnotations: 1,
        });
        expect(await server.waitForDecision()).toMatchObject({
          exit: true,
          closedBy: "agent",
        });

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
        const response = await fetch(`${server.url}/api/exit`, {
          method: "POST",
        });
        expect(response.status).toBe(409);
        const nextResponse = await fetch(`${server.url}/api/draft`);
        const thirdBody = await jsonRecord(nextResponse);
        expect(thirdBody.codeAnnotations).toHaveLength(1);
      } finally {
        server.stop();
      }
    });
  });

  // The failure: a remote session (reachable beyond loopback) answers host
  // control with the caller's token.
  test("remote mode turns the endpoints off even with a token", async () => {
    await sandboxed(async () => {
      process.env.PLANNOTATOR_REMOTE = "1";
      expect(resolveHostControlToken(TOKEN)).toBeUndefined();
      process.env.PLANNOTATOR_REMOTE = "0";
      expect(resolveHostControlToken(TOKEN)).toBe(TOKEN);
      await Promise.resolve();
    });
  });

  test("plan: status only, never closable", async () => {
    await sandboxed(async () => {
      const server = await startPlanReviewServer({
        plan: `# Pi plan ${Math.random()}\n`,
        htmlContent: MINIMAL_HTML,
        hostControlToken: TOKEN,
      });
      try {
        const response = await fetch(`${server.url}/api/host/status`, {
          headers: auth,
        });
        expect(await jsonRecord(response)).toMatchObject({
          kind: "plan",
          decided: false,
        });
        const nextResponse = await fetch(`${server.url}/api/host/close`, {
          method: "POST",
          headers: auth,
        });
        expect(nextResponse.status).toBe(409);
        expect(server.hostControl.close).toBeUndefined();
      } finally {
        server.stop();
      }
    });
  });
});
