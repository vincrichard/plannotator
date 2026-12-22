/**
 * Revised plans pushed into an open Pi plan review (non-blocking
 * plannotator_submit_plan).
 *
 * What regresses if this fails:
 *  - a revision the agent pushes never reaches the open tab (no new
 *    /api/plan text, no revision bump, no version diff), so the reviewer
 *    keeps reading a plan the agent has replaced;
 *  - a decision made on the older revision is accepted, approving or
 *    denying text the reviewer never saw;
 *  - the approved snapshot records the plan the server started with instead
 *    of the one that was approved;
 *  - a push after the decision silently mutates a settled review instead of
 *    telling the caller to open a new one.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateSlug, getPlanVersionPath } from "../generated/storage.ts";
import { jsonRecord, at, requireText } from "../test-support.ts";
import { required } from "../values.ts";
import { detectProjectName } from "./project.ts";
import { startPlanReviewServer } from "./server-plan.ts";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const ENV_KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_FEEDBACK_HISTORY",
] as const;

/**
 * Run one test against a temp PLANNOTATOR_DATA_DIR (version history, drafts
 * and plan snapshots all land there), restoring the environment in finally.
 * Never touches the real data dir (Testing Rules).
 */
const sandboxed = async (
  run: (dataDir: string) => Promise<void>
): Promise<void> => {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
  }
  const dataDir = mkdtempSync(
    path.join(tmpdir(), "plannotator-pi-plan-revision-")
  );
  try {
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.PLANNOTATOR_AI = "disabled";
    process.env.PLANNOTATOR_REMOTE = "0";
    process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
    delete process.env.PLANNOTATOR_PORT;
    await run(dataDir);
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

const planPair = () => {
  const title = `# Pi plan revision test ${Math.random().toString(36).slice(2, 10)}`;
  const v1 = `${title}\n\n- [ ] First step.\n`;
  const v2 = `${title}\n\n- [ ] First step, revised.\n- [ ] Second step.\n`;
  return { v1, v2 };
};

const getJson = async (url: string) => {
  const response = await fetch(url);
  return await jsonRecord(response);
};

const post = async (url: string, body: Record<string, unknown>) =>
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("pi plan server revisions", () => {
  test("a pushed revision is served with its version diff and a bumped revision", async () => {
    await sandboxed(async (dataDir) => {
      const { v1, v2 } = planPair();
      const server = await startPlanReviewServer({
        plan: v1,
        htmlContent: MINIMAL_HTML,
        origin: "pi",
        planRevisions: true,
      });
      try {
        const before = await getJson(`${server.url}/api/plan`);
        expect(before.planRevision).toBe(0);
        expect(before.plan).toBe(v1);

        const result = server.updatePlan(v2);
        expect(result).toEqual({ revision: 1, version: 2, unchanged: false });

        expect(await getJson(`${server.url}/api/plan/revision`)).toEqual({
          revision: 1,
          decided: false,
        });
        const after = await getJson(`${server.url}/api/plan`);
        expect(after.plan).toBe(v2);
        expect(after.planRevision).toBe(1);
        expect(after.previousPlan).toBe(v1);
        expect(at(after, "versionInfo", "version")).toBe(2);
        // History went to the sandbox, never the real data dir.
        expect(
          getPlanVersionPath(
            detectProjectName(),
            generateSlug(v2),
            2
          )?.startsWith(dataDir)
        ).toBe(true);
      } finally {
        server.stop();
      }
    });
  });

  test("an identical push changes nothing", async () => {
    await sandboxed(async () => {
      const { v1 } = planPair();
      const server = await startPlanReviewServer({
        plan: v1,
        htmlContent: MINIMAL_HTML,
        origin: "pi",
        planRevisions: true,
      });
      try {
        expect(server.updatePlan(v1)).toMatchObject({
          revision: 0,
          unchanged: true,
        });
        const response = await getJson(`${server.url}/api/plan`);
        expect(response.planRevision).toBe(0);
      } finally {
        server.stop();
      }
    });
  });

  test("a decision on an older revision is refused; one on the current revision settles with the current plan", async () => {
    await sandboxed(async (dataDir) => {
      const { v1, v2 } = planPair();
      const dir = path.join(dataDir, "custom-plans");
      const server = await startPlanReviewServer({
        plan: v1,
        htmlContent: MINIMAL_HTML,
        origin: "pi",
        planRevisions: true,
      });
      try {
        server.updatePlan(v2);

        const stale = await post(`${server.url}/api/approve`, {
          planRevision: 0,
          planSave: { enabled: false },
        });
        expect(stale.status).toBe(409);
        expect(await jsonRecord(stale)).toMatchObject({
          code: "plan_revised",
          planRevision: 1,
        });
        const staleDeny = await post(`${server.url}/api/deny`, {
          planRevision: 0,
          feedback: "no",
          planSave: { enabled: false },
        });
        expect(staleDeny.status).toBe(409);
        const response = await getJson(`${server.url}/api/plan/revision`);
        expect(response.decided).toBe(false);

        const ok = await post(`${server.url}/api/approve`, {
          planRevision: 1,
          planSave: { enabled: true, customPath: dir },
        });
        expect(ok.status).toBe(200);
        const { savedPath } = await jsonRecord(ok);
        expect(savedPath).toBeTruthy();
        expect(readFileSync(requireText(savedPath), "utf-8")).toContain(
          "Second step."
        );
        // The decision names the text approved: the revision on screen.
        expect(await server.waitForDecision()).toMatchObject({
          approved: true,
          plan: v2,
        });

        // Settled: a later push is the caller's cue to open a new review.
        expect(server.updatePlan(`${v2}\nMore.\n`)).toBeNull();
      } finally {
        server.stop();
      }
    });
  });

  test("a decision body without planRevision (older client) is accepted", async () => {
    await sandboxed(async () => {
      const { v1, v2 } = planPair();
      const server = await startPlanReviewServer({
        plan: v1,
        htmlContent: MINIMAL_HTML,
        origin: "pi",
        planRevisions: true,
      });
      try {
        server.updatePlan(v2);
        const response = await post(`${server.url}/api/deny`, {
          feedback: "Split it.",
          planSave: { enabled: false },
        });
        expect(response.status).toBe(200);
        expect(await server.waitForDecision()).toMatchObject({
          approved: false,
          feedback: "Split it.",
        });
      } finally {
        server.stop();
      }
    });
  });
});
