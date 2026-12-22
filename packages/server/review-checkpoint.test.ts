import { expect, test } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { saveReviewProgress } from "@plannotator/shared/review-progress";

import { startReviewServer } from "./review";
import { fields, defined, rows, textValue } from "./test-values";
import { getVcsContext, runVcsDiff } from "./vcs";

const { join } = nodePath;

// Guards against resuming old comments on new code, stale-tab writes, and unsafe suspension.
test("durable review checkpoints restore exact text, drafts, viewed identity and discussions with a fresh transport nonce", async () => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-checkpoint-"));
  const before = { ...process.env };
  let server: Awaited<ReturnType<typeof startReviewServer>> | undefined;
  try {
    const data = join(root, "data");
    mkdirSync(data, { mode: 0o700 });
    process.env.PLANNOTATOR_DATA_DIR = data;
    process.env.PLANNOTATOR_REVIEW_ID = "a".repeat(32);
    process.env.PLANNOTATOR_REVIEW_CHECKPOINT = join(root, "checkpoint.json");
    process.env.PLANNOTATOR_REMOTE = "0";
    process.env.PLANNOTATOR_AI = "1";
    process.env.PLANNOTATOR_DISCUSSION_PROVIDER = "codex";
    process.env.PLANNOTATOR_DISCUSSION_SESSION_ID =
      "11111111-1111-4111-8111-111111111111";
    delete process.env.PLANNOTATOR_PORT;
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", ...args], { cwd: root });
      if (result.exitCode) {
        throw new Error(result.stderr.toString());
      }
      return result.stdout.toString();
    };
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.test");
    writeFileSync(
      join(root, ".gitignore"),
      "data/\ncheckpoint.json\nactivity.json\ncomposer-drafts.json\n"
    );
    writeFileSync(join(root, "a.txt"), "old\n");
    git("add", ".");
    git("commit", "-qm", "initial");
    writeFileSync(join(root, "a.txt"), "reviewed\n");
    const start = async () => {
      process.env.PLANNOTATOR_REVIEW_ID = "a".repeat(32);
      process.env.PLANNOTATOR_REVIEW_CHECKPOINT = join(root, "checkpoint.json");
      process.env.PLANNOTATOR_REVIEW_CONTROL_TOKEN = "c".repeat(64);
      const context = await getVcsContext(root, "git");
      const diff = await runVcsDiff("uncommitted", "HEAD", root);
      return await startReviewServer({
        rawPatch: diff.patch,
        gitRef: "HEAD",
        diffType: "uncommitted",
        gitContext: context,
        initialBase: "HEAD",
        initialBaseExplicit: true,
        initialFileIdentities: { "a.txt": "original-file" },
        htmlContent: "<html></html>",
        gitRemoteCheck: false,
        origin: "codex",
      });
    };
    server = await start();
    const request = async (
      path: string,
      method = "GET",
      body?: unknown,
      headers: Record<string, string> = {}
    ) =>
      await fetch(`${defined(server).url}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const response = await request("/api/diff");
    const payload = fields(await response.json());
    const auth = { Authorization: `Bearer ${"c".repeat(64)}` };
    expect(process.env.PLANNOTATOR_REVIEW_CONTROL_TOKEN).toBeUndefined();
    const response2 = await request("/api/host/suspend", "POST");
    expect(response2.status).toBe(401);
    const response3 = await request(
      "/api/host/suspend",
      "POST",
      {},
      { ...auth, Origin: server.url }
    );
    expect(response3.status).toBe(403);
    const response4 = await request(
      "/api/draft",
      "POST",
      { codeAnnotations: [{ id: "comment", text: "keep this comment" }] },
      { "X-Plannotator-Session": textValue(payload.serverSession) }
    );
    expect(response4.status).toBe(200);
    const response5 = await request("/api/review-lifecycle/drafts", "PUT", {
      serverSession: payload.serverSession,
      revision: 0,
      drafts: { lines: [["line", { commentText: "unfinished" }]] },
    });
    expect(response5.status).toBe(200);
    const staleDraft = await request("/api/review-lifecycle/drafts", "PUT", {
      serverSession: payload.serverSession,
      revision: 0,
      drafts: {},
    });
    expect(staleDraft.status).toBe(409);
    expect(await staleDraft.json()).toMatchObject({
      code: "draft_conflict",
      revision: 1,
    });
    const response6 = await request(
      `/api/review-progress?snapshot=${encodeURIComponent(textValue(payload.snapshotId))}`
    );
    let progress = fields(await response6.json());
    const response7 = await request(
      `/api/review-progress?snapshot=${encodeURIComponent(textValue(payload.snapshotId))}`,
      "POST",
      {
        key: progress.key,
        changes: [
          {
            path: "a.txt",
            fingerprint: fields(progress.fingerprints)["a.txt"],
            viewed: true,
          },
        ],
      },
      { "X-Plannotator-Session": textValue(payload.serverSession) }
    );
    expect(response7.status).toBe(200);
    const response8 = await request(
      `/api/review-progress?snapshot=${encodeURIComponent(textValue(payload.snapshotId))}`
    );
    progress = fields(await response8.json());
    expect(progress.viewedFiles).toEqual(["a.txt"]);
    const opener = {
      serverSession: payload.serverSession,
      snapshotId: payload.snapshotId,
      id: "opening",
      role: "assistant",
      text: "Saved explanation",
      anchor: { filePath: "a.txt", lineStart: 1, lineEnd: 1, side: "new" },
    };
    const response9 = await request("/api/review-discussions", "POST", opener);
    expect(response9.status).toBe(201);
    const response10 = await request(
      "/api/host/suspend",
      "POST",
      { lastActivityAt: 0 },
      auth
    );
    expect(response10.status).toBe(409);
    writeFileSync(
      join(root, "activity.json"),
      JSON.stringify({ last_activity_at: Date.now() / 1000 - 5 })
    );
    writeFileSync(join(root, "a.txt"), "unreviewed change\n");
    const response11 = await request("/api/host/suspend", "POST", {}, auth);
    expect(response11.status).toBe(409);
    const response12 = await request(
      "/api/review-lifecycle/activity",
      "POST",
      {},
      { "X-Plannotator-Session": textValue(payload.serverSession) }
    );
    expect(response12.status).toBe(200);
    writeFileSync(join(root, "a.txt"), "reviewed\n");
    const response13 = await request("/api/host/suspend", "POST", {}, auth);
    expect(response13.status).toBe(409);
    writeFileSync(
      join(root, "activity.json"),
      JSON.stringify({ last_activity_at: Date.now() / 1000 - 5 })
    );
    const suspended = await request("/api/host/suspend", "POST", {}, auth);
    const suspendedBody = fields(await suspended.json());
    expect(suspendedBody).toMatchObject({
      saved: true,
      snapshotId: payload.snapshotId,
    });
    expect(statSync(join(root, "checkpoint.json")).mode % 64).toBe(0);
    const response14 = await request("/api/draft", "POST", {
      codeAnnotations: [],
    });
    expect(response14.status).toBe(409);
    server.stop();
    server = undefined;
    // A later review overwrites the shared file record; the saved review keeps its own marks.
    const checkpoint = fields(
      JSON.parse(readFileSync(join(root, "checkpoint.json"), "utf-8"))
    );
    rows(fields(fields(checkpoint.payload).gitContext).diffOptions).push({
      id: `commit:${"f".repeat(40)}`,
      label: "Last turn changes",
    });
    writeFileSync(join(root, "checkpoint.json"), JSON.stringify(checkpoint));
    saveReviewProgress(
      {
        key: textValue(fields(checkpoint.progress).key),
        fingerprints: { "a.txt": "another-review-version" },
      },
      [{ path: "a.txt", fingerprint: "another-review-version", viewed: false }]
    );
    writeFileSync(join(root, "a.txt"), "changed after suspension\n");
    server = await start();
    const response15 = await request("/api/diff");
    const resumed = fields(await response15.json());
    expect(resumed.rawPatch).toBe(payload.rawPatch);
    expect(resumed.snapshotId).toBe(payload.snapshotId);
    expect(resumed.serverSession).not.toBe(payload.serverSession);
    expect(fields(resumed.reviewLifecycle).frozen).toBe(true);
    const response16 = await request("/api/agents/jobs", "POST", {});
    expect(response16.status).toBe(409);
    const response17 = await request(
      "/api/draft",
      "POST",
      { codeAnnotations: [] },
      { "X-Plannotator-Session": textValue(payload.serverSession) }
    );
    expect(response17.status).toBe(409);
    const response18 = await request(
      "/api/review-progress",
      "POST",
      {},
      { "X-Plannotator-Session": textValue(payload.serverSession) }
    );
    expect(response18.status).toBe(409);
    const response19 = await request(
      `/api/file-content?path=a.txt&snapshot=${encodeURIComponent(textValue(payload.snapshotId))}`
    );
    expect(await response19.json()).toEqual({
      oldContent: "old\n",
      newContent: "reviewed\n",
    });
    const response20 = await request("/api/file-content?path=.gitignore");
    expect(response20.status).toBe(404);
    const response21 = await request("/api/code-nav/file?path=a.txt");
    expect(response21.status).toBe(409);
    const response22 = await request("/api/diff/switch", "POST", {
      diffType: "uncommitted",
    });
    expect(response22.status).toBe(409);
    const response23 = await request(
      `/api/review-progress?snapshot=${encodeURIComponent(textValue(payload.snapshotId))}`
    );
    expect(await response23.json()).toEqual(progress);
    const response24 = await request(
      `/api/review-progress?snapshot=${encodeURIComponent(textValue(payload.snapshotId))}`,
      "POST",
      {
        key: progress.key,
        changes: [
          {
            path: "a.txt",
            fingerprint: fields(progress.fingerprints)["a.txt"],
            viewed: false,
          },
        ],
      },
      { "X-Plannotator-Session": textValue(resumed.serverSession) }
    );
    expect(response24.status).toBe(200);
    expect(
      fields(JSON.parse(readFileSync(join(root, "checkpoint.json"), "utf-8")))
        .viewedState
    ).toEqual({ viewedFiles: [], suppressedFiles: ["a.txt"] });
    const response25 = await request("/api/draft");
    expect(JSON.stringify(await response25.json())).toContain(
      "keep this comment"
    );
    const response26 = await request("/api/review-lifecycle/drafts");
    expect(JSON.stringify(await response26.json())).toContain("unfinished");
    const response27 = await request("/api/review-discussions");
    const payload2 = fields(await response27.json());
    expect(
      defined(rows(defined(rows(payload2.threads)[0]).messages)[0]).text
    ).toBe("Saved explanation");
    const response28 = await request("/api/review-discussions", "POST", {
      ...opener,
      id: "stale",
    });
    expect(response28.status).toBe(503);
    const response29 = await request("/api/review-discussions");
    const payload3 = fields(await response29.json());
    expect(payload3.available).toBe(false);
    const response30 = await request(
      "/api/review-discussions/opening/messages",
      "POST",
      {
        serverSession: resumed.serverSession,
        id: "followup",
        text: "Read the current file",
      }
    );
    expect(response30.status).toBe(503);
    const response31 = await request("/api/review-discussions", "POST", {
      ...opener,
      serverSession: resumed.serverSession,
      id: "blocked",
    });
    expect(response31.status).toBe(503);
    const response32 = await request(
      "/api/review-discussions/opening",
      "PATCH",
      {
        serverSession: payload.serverSession,
        action: "resolve",
      }
    );
    expect(response32.status).toBe(409);
    const response33 = await request(
      "/api/review-discussions/opening",
      "PATCH",
      {
        serverSession: resumed.serverSession,
        action: "resolve",
      }
    );
    expect(response33.status).toBe(200);
    const response34 = await request("/api/review-discussions");
    const payload4 = fields(await response34.json());
    expect(defined(rows(payload4.threads)[0]).status).toBe("resolved");
    const response35 = await request(
      "/api/review-discussions/opening",
      "PATCH",
      {
        serverSession: resumed.serverSession,
        action: "reopen",
      }
    );
    expect(response35.status).toBe(200);
    const response36 = await request("/api/review-lifecycle/refresh", "POST", {
      serverSession: payload.serverSession,
    });
    expect(response36.status).toBe(409);
    const response37 = await request("/api/review-lifecycle/refresh", "POST", {
      serverSession: resumed.serverSession,
    });
    expect(response37.status).toBe(200);
    const refreshHeaders = {
      "X-Plannotator-Session": textValue(resumed.serverSession),
    };
    const response38 = await request(
      "/api/diff/switch",
      "POST",
      {},
      refreshHeaders
    );
    expect(response38.status).toBe(400);
    const response39 = await request("/api/diff");
    const payload5 = fields(await response39.json());
    expect(fields(payload5.reviewLifecycle).frozen).toBe(true);
    expect(statSync(join(root, "checkpoint.json")).size).toBeGreaterThan(0);
    const response40 = await request("/api/review-lifecycle/refresh", "POST", {
      serverSession: resumed.serverSession,
    });
    expect(response40.status).toBe(200);
    const response41 = await request(
      "/api/diff/switch",
      "POST",
      { diffType: "uncommitted", base: "HEAD" },
      refreshHeaders
    );
    expect(response41.status).toBe(200);
    const response42 = await request("/api/diff");
    const payload6 = fields(await response42.json());
    expect(payload6.rawPatch).toContain("changed after suspension");
    const response43 = await request("/api/review-discussions", "POST", {
      ...opener,
      id: "stale",
    });
    expect(response43.status).toBe(409);
  } finally {
    server?.stop();
    for (const key of Object.keys(process.env)) {
      if (!(key in before)) {
        Reflect.deleteProperty(process.env, key);
      }
    }
    Object.assign(process.env, before);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
