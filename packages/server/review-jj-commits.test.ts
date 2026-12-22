/**
 * The Commits panel in a jj session, end to end through both review servers
 * (Bun + Pi): `/api/commits` answers with the jj rail, a `jj-commit:<id>`
 * switch serves that revision's first-parent diff with its description card,
 * and hunk expansion reads the same two revisions.
 *
 * Failure caught: either runtime still gating `/api/commits` to git (the
 * reported "Commits view is gone" on jj), or one runtime drifting from the
 * other in how it answers a jj-commit switch.
 *
 * Skipped when `jj` is not installed (CI runners do not ship it).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { fromCallback } from "@plannotator/ai/types";
import { z } from "zod";

import { startReviewServer as startPiReviewServer } from "../../apps/pi-extension/server";
import { startReviewServer as startBunReviewServer } from "./review";
import { fields, defined } from "./test-values";
import { getVcsContext, runVcsDiff } from "./vcs";

const { join } = nodePath;

const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;
const originalPort = process.env.PLANNOTATOR_PORT;
const tempDirs: string[] = [];

const RUNTIMES = [
  ["Bun", startBunReviewServer],
  ["Pi", startPiReviewServer],
] as const;

const hasJj = (): boolean => {
  try {
    return spawnSync("jj", ["--version"], { encoding: "utf-8" }).status === 0;
  } catch {
    return false;
  }
};

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const jj = (cwd: string, args: string[]): string => {
  const result = spawnSync("jj", args, { cwd, encoding: "utf-8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || `jj ${args.join(" ")} failed`);
  }
  return result.stdout.trim();
};

/** base -> one -> two -> @ (blank), pure jj. */
const initJjRepo = (): { repoDir: string; one: string; two: string } => {
  const repoDir = makeTempDir("plannotator-jj-commits-repo-");
  jj(repoDir, ["git", "init", "--no-colocate", "."]);
  jj(repoDir, ["config", "set", "--repo", "user.name", "Rail Test"]);
  jj(repoDir, [
    "config",
    "set",
    "--repo",
    "user.email",
    "rail-test@example.invalid",
  ]);
  writeFileSync(join(repoDir, "base.txt"), "base\n");
  jj(repoDir, ["commit", "-m", "base"]);
  writeFileSync(join(repoDir, "one.txt"), "one\n");
  jj(repoDir, ["commit", "-m", "feature one\n\nThe body, in **markdown**.\n"]);
  const one = jj(repoDir, ["log", "--no-graph", "-r", "@-", "-T", "commit_id"]);
  writeFileSync(join(repoDir, "one.txt"), "one, revised\n");
  jj(repoDir, ["commit", "-m", "feature two"]);
  const two = jj(repoDir, ["log", "--no-graph", "-r", "@-", "-T", "commit_id"]);
  return { repoDir, one, two };
};

const reservePort = async (): Promise<number> => {
  const server = createServer();
  await fromCallback((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await fromCallback((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
};

afterEach(() => {
  if (originalDataDir === undefined) {
    delete process.env.PLANNOTATOR_DATA_DIR;
  } else {
    process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
  }
  if (originalPort === undefined) {
    delete process.env.PLANNOTATOR_PORT;
  } else {
    process.env.PLANNOTATOR_PORT = originalPort;
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Commits panel in a jj review session", () => {
  const testIfJj = hasJj() ? test : test.skip;

  for (const [runtime, startServer] of RUNTIMES) {
    testIfJj(
      `${runtime}: lists the jj rail and opens a jj-commit diff`,
      async () => {
        process.env.PLANNOTATOR_DATA_DIR = makeTempDir(
          "plannotator-jj-commits-data-"
        );
        if (runtime === "Pi") {
          process.env.PLANNOTATOR_PORT = String(await reservePort());
        }
        const { repoDir, one, two } = initJjRepo();
        const gitContext = await getVcsContext(repoDir, "jj");
        const diff = await runVcsDiff(
          "jj-current",
          gitContext.defaultBranch,
          repoDir
        );

        const server = await startServer({
          rawPatch: diff.patch,
          gitRef: diff.label,
          ...(diff.error === undefined ? {} : { error: diff.error }),
          diffType: "jj-current",
          gitContext,
          initialBase: gitContext.defaultBranch,
          origin: runtime === "Pi" ? "pi" : "claude-code",
          htmlContent: "<!doctype html><html><body>review</body></html>",
        });
        try {
          const rail = await fetch(`${server.url}/api/commits?limit=50`);
          expect(rail.status).toBe(200);
          const page = z
            .looseObject({
              commits: z
                .looseObject({ sha: z.string(), subject: z.string() })
                .array(),
              hasMore: z.boolean(),
            })
            .parse(await rail.json());
          expect(page.commits.map((c) => c.subject)).toEqual([
            "feature two",
            "feature one",
            "base",
          ]);
          expect(defined(page.commits[0]).sha).toBe(two);

          const switched = z
            .looseObject({
              diffType: z.string(),
              rawPatch: z.string(),
              commitInfo: z
                .looseObject({
                  sha: z.string(),
                  subject: z.string(),
                  body: z.string(),
                })
                .optional(),
            })
            .parse(
              await fetch(`${server.url}/api/diff/switch`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ diffType: `jj-commit:${one}` }),
              }).then(async (r) => fields(await r.json()))
            );
          expect(switched.diffType).toBe(`jj-commit:${one}`);
          expect(switched.rawPatch).toContain("+one");
          expect(switched.rawPatch).not.toContain("base.txt");
          expect(switched.commitInfo).toMatchObject({
            sha: one,
            subject: "feature one",
            body: "The body, in **markdown**.",
          });
          // Same-cwd commit switch: the context recompute is skipped, so no
          // gitContext rides the response (the client keeps its own).
          expect("gitContext" in switched).toBe(false);

          const expanded = z
            .looseObject({
              oldContent: z.union([z.string(), z.literal(null)]),
              newContent: z.union([z.string(), z.literal(null)]),
            })
            .parse(
              await fetch(`${server.url}/api/file-content?path=one.txt`).then(
                async (r) => fields(await r.json())
              )
            );
          expect(expanded).toEqual({ oldContent: null, newContent: "one\n" });

          // The auto-opened working copy must not freeze: open `@` (it has
          // changes now), edit, and the diff reads stale; Refresh (the same
          // switch the client's banner sends) lands on the rewritten `@`.
          writeFileSync(join(repoDir, "wip.txt"), "first\n");
          const atBefore = jj(repoDir, [
            "log",
            "--no-graph",
            "-r",
            "@",
            "-T",
            "commit_id",
          ]);
          const openedAt = z
            .looseObject({ diffType: z.string(), snapshotId: z.string() })
            .parse(
              await fetch(`${server.url}/api/diff/switch`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ diffType: `jj-commit:${atBefore}` }),
              }).then(async (r) => fields(await r.json()))
            );
          expect(openedAt.diffType).toBe(`jj-commit:${atBefore}`);
          const freshBefore = z
            .looseObject({ fresh: z.boolean() })
            .parse(
              await fetch(
                `${server.url}/api/diff/fresh?snapshot=${openedAt.snapshotId}`
              ).then(async (r) => fields(await r.json()))
            );
          expect(freshBefore.fresh).toBe(true);
          // The baseline is captured fire-and-forget after the switch; let it land
          // before editing, or it would record the already-rewritten state.
          await Bun.sleep(750);

          writeFileSync(join(repoDir, "wip.txt"), "second\n");
          const freshAfter = z
            .looseObject({ fresh: z.boolean() })
            .parse(
              await fetch(
                `${server.url}/api/diff/fresh?snapshot=${openedAt.snapshotId}`
              ).then(async (r) => fields(await r.json()))
            );
          expect(freshAfter.fresh).toBe(false);

          const refreshed = z
            .looseObject({ diffType: z.string(), rawPatch: z.string() })
            .parse(
              await fetch(`${server.url}/api/diff/switch`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ diffType: `jj-commit:${atBefore}` }),
              }).then(async (r) => fields(await r.json()))
            );
          const atAfter = jj(repoDir, [
            "log",
            "--no-graph",
            "-r",
            "@",
            "-T",
            "commit_id",
          ]);
          expect(atAfter).not.toBe(atBefore);
          expect(refreshed.diffType).toBe(`jj-commit:${atAfter}`);
          expect(refreshed.rawPatch).toContain("+second");

          // Leaving the detour: a normal jj diff type still switches.
          const back = z
            .looseObject({
              diffType: z.string(),
              commitInfo: z.unknown().optional(),
            })
            .parse(
              await fetch(`${server.url}/api/diff/switch`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ diffType: "jj-current" }),
              }).then(async (r) => fields(await r.json()))
            );
          expect(back.diffType).toBe("jj-current");
          expect(back.commitInfo).toBeUndefined();
        } finally {
          await fetch(`${server.url}/api/feedback`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              approved: false,
              feedback: "done",
              annotations: [],
            }),
          });
          await server.waitForDecision();
          server.stop();
        }
      },
      30_000
    );
  }
});
