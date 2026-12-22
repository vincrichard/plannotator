import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { inOrder } from "@plannotator/ai/types";
import { contentHash } from "@plannotator/shared/draft";
import {
  getGitContext,
  MAX_REVIEW_FILE_CONTENT_BYTES,
  runGitDiff,
} from "@plannotator/shared/review-core";
import {
  captureReviewProgress,
  loadReviewProgress,
  reviewFileFingerprints,
  saveReviewProgress,
} from "@plannotator/shared/review-progress";
import { z } from "zod";

import { startReviewServer as startPi } from "../../apps/pi-extension/server/server-review";
import { startReviewServer as startBun } from "./review";
import {
  registerCases,
  textValue,
  strings,
  defined,
  fields,
} from "./test-values";
import { gitRuntime } from "./vcs";

const { join } = nodePath;

let root: string;
let cwd: string;
let restoreEnv: () => void;
const servers: { stop: () => void }[] = [];

const git = (...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (result.status !== 0) {
    throw new Error(result.stderr);
  }
  return result.stdout.trim();
};

beforeEach(() => {
  const env = { ...process.env };
  restoreEnv = () => {
    for (const key of [
      "PLANNOTATOR_DATA_DIR",
      "PLANNOTATOR_AI",
      "PLANNOTATOR_REMOTE",
      "PLANNOTATOR_PORT",
      "PLANNOTATOR_REVIEW_PROGRESS",
    ]) {
      if (env[key] === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = env[key];
      }
    }
  };
  root = mkdtempSync(join(tmpdir(), "review-progress-"));
  cwd = join(root, "repo");
  mkdirSync(cwd);
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  process.env.PLANNOTATOR_AI = "disabled";
  process.env.PLANNOTATOR_REMOTE = "0";
  delete process.env.PLANNOTATOR_PORT;
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  for (const file of ["a.txt", "b.txt"]) {
    writeFileSync(join(cwd, file), "before\n");
  }
  git("add", ".");
  git("commit", "-m", "base");
  git("switch", "-c", "feature");
  for (const file of ["a.txt", "b.txt"]) {
    writeFileSync(join(cwd, file), "after\n");
  }
});

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop();
  }
  restoreEnv();
  rmSync(root, { recursive: true, force: true });
});

const snapshot = async () => {
  const result = await runGitDiff(gitRuntime, "since-base", "main", cwd, {
    captureFileIdentities: true,
  });
  const value = await captureReviewProgress(
    {
      patch: result.patch,
      ...(result.fileIdentities === undefined
        ? {}
        : { fileIdentities: result.fileIdentities }),
      diffType: "since-base",
      base: "main",
      cwd,
    },
    gitRuntime.runGit
  );
  if (!value) {
    throw new Error("Missing progress identity");
  }
  return value;
};

const progress = async (url: string) => {
  const response2 = await fetch(`${url}/api/diff`);
  const diff = fields(await response2.json());
  const endpoint = `${url}/api/review-progress?snapshot=${encodeURIComponent(textValue(diff.snapshotId))}`;
  const response = await fetch(endpoint);
  expect(response.status).toBe(200);
  return { endpoint, data: fields(await response.json()) };
};

const mark = async (
  p: Awaited<ReturnType<typeof progress>>,
  paths: string[],
  viewed = true
) =>
  await fetch(p.endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key: p.data.key,
      changes: paths.map((path) => ({
        path,
        viewed,
        fingerprint: fields(p.data.fingerprints)[path],
      })),
    }),
  });

registerCases(
  [
    ["Bun", startBun],
    ["Pi", startPi],
  ] as const,
  ([name, start]) => {
    const open = async () => {
      const gitContext = await getGitContext(gitRuntime, cwd);
      const diff = await runGitDiff(gitRuntime, "since-base", "main", cwd, {
        captureFileIdentities: true,
      });
      const server = await start({
        rawPatch: diff.patch,
        gitRef: diff.label,
        diffType: "since-base",
        initialBase: "main",
        ...(diff.fileIdentities === undefined
          ? {}
          : { initialFileIdentities: diff.fileIdentities }),
        gitContext,
        htmlContent: "<!doctype html><title>Review</title>",
      });
      servers.push(server);
      return server;
    };

    describe(`${name} durable review progress`, () => {
      test("PLANNOTATOR_REVIEW_PROGRESS=0 neither reads nor writes progress", async () => {
        // A record from an earlier session must not be served while the opt-out is on.
        const earlier = await snapshot();
        saveReviewProgress(earlier, [
          {
            path: "a.txt",
            viewed: true,
            fingerprint: defined(earlier.fingerprints["a.txt"]),
          },
        ]);
        const store = join(root, "data", "review-progress");
        process.env.PLANNOTATOR_REVIEW_PROGRESS = "0";
        const server = await open();
        const response3 = await fetch(`${server.url}/api/diff`);
        const diff = fields(await response3.json());
        const endpoint = `${server.url}/api/review-progress?snapshot=${encodeURIComponent(textValue(diff.snapshotId))}`;
        const response4 = await fetch(endpoint);
        expect(await response4.json()).toEqual({
          available: false,
        });
        const post = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            key: "x",
            changes: [{ path: "a.txt", viewed: true, fingerprint: "x" }],
          }),
        });
        expect(await post.json()).toEqual({ available: false });
        expect(
          readdirSync(store, { recursive: true }).filter((entryName) =>
            String(entryName).endsWith(".json")
          )
        ).toHaveLength(1);
      });

      test("submit, stop, edit one file and reopen: only the changed file is unviewed", async () => {
        const first = await open();
        const p = await progress(first.url);
        expect(p.data.available).toBe(true);
        const response5 = await mark(p, ["a.txt", "b.txt"]);
        expect(response5.status).toBe(200);
        // Annotation drafts retain their existing decision-time deletion.
        await fetch(`${first.url}/api/draft`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            codeAnnotations: [{ id: "note" }],
            ts: Date.now(),
          }),
        });
        const response6 = await fetch(`${first.url}/api/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            feedback: "Please adjust B",
            annotations: [],
          }),
        });
        expect(response6.status).toBe(200);
        await first.waitForDecision();
        first.stop();
        servers.splice(servers.indexOf(first), 1);
        writeFileSync(join(cwd, "b.txt"), "adjusted\n");
        const second = await open();
        const restored = await progress(second.url);
        expect(restored.data.viewedFiles).toEqual(["a.txt"]);
        const response7 = await mark(restored, ["a.txt"], false);
        expect(response7.status).toBe(200);
        const result2 = await progress(second.url);
        expect(result2.data).toMatchObject({
          viewedFiles: [],
          suppressedFiles: ["a.txt"],
        });
        const third = await open();
        const result3 = await progress(third.url);
        expect(result3.data.viewedFiles).toEqual([]);
      });

      test("view switches preserve their own progress and reject stale writes", async () => {
        git("add", "a.txt");
        const server = await open();
        const initial = await progress(server.url);
        await mark(initial, ["a.txt", "b.txt"]);
        const switchTo = async (diffType: string, hideWhitespace = false) =>
          await fetch(`${server.url}/api/diff/switch`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ diffType, base: "main", hideWhitespace }),
          });
        const response8 = await switchTo("staged");
        expect(response8.status).toBe(200);
        const result4 = await progress(server.url);
        expect(result4.data.viewedFiles).toEqual([]);
        const response9 = await mark(initial, ["a.txt"]);
        expect(response9.status).toBe(409);
        const response10 = await switchTo("since-base", true);
        expect(response10.status).toBe(200);
        const result5 = await progress(server.url);
        expect(strings(result5.data.viewedFiles).toSorted()).toEqual([
          "a.txt",
          "b.txt",
        ]);
        writeFileSync(join(cwd, "a.txt"), "new content\n");
        await switchTo("since-base");
        const result6 = await progress(server.url);
        expect(result6.data.viewedFiles).toEqual(["b.txt"]);
        const p = await progress(server.url);
        const invalid = await fetch(p.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            key: p.data.key,
            changes: [{ path: "../escape", fingerprint: "x", viewed: true }],
          }),
        });
        expect(invalid.status).toBe(400);
      });
    });
  }
);

test("committing preserves identities; another branch/worktree does not inherit marks", async () => {
  const before = await snapshot();
  saveReviewProgress(before, [
    {
      path: "a.txt",
      fingerprint: defined(before.fingerprints["a.txt"]),
      viewed: true,
    },
  ]);
  git("add", ".");
  git("commit", "-m", "changes");
  const committed = await snapshot();
  expect(committed).toEqual(before);
  expect(loadReviewProgress(committed).viewedFiles).toEqual(["a.txt"]);
  const subdir = join(cwd, "subdir");
  mkdirSync(subdir);
  const fromSubdir = await captureReviewProgress(
    {
      patch: "",
      fileIdentities: {},
      diffType: "since-base",
      base: "main",
      cwd: subdir,
    },
    gitRuntime.runGit
  );
  expect(fromSubdir?.key).toBe(before.key);
  git("switch", "-c", "another");
  expect(loadReviewProgress(await snapshot()).viewedFiles).toEqual([]);
  const other = join(root, "other");
  git("worktree", "add", "--detach", other, "feature");
  const otherSnapshot = await captureReviewProgress(
    {
      patch: "",
      fileIdentities: {},
      diffType: `worktree:${other}:since-base`,
      base: "main",
      cwd,
    },
    gitRuntime.runGit
  );
  expect(otherSnapshot?.key).not.toBe(before.key);
});

test("untracked, binary, mode and rename changes have content-sensitive identities", async () => {
  writeFileSync(join(cwd, "new.txt"), "one\n");
  writeFileSync(join(cwd, "binary.bin"), Buffer.from([0, 1, 2]));
  const before = await snapshot();
  expect(before.fingerprints["new.txt"]).toBeDefined();
  expect(before.fingerprints["binary.bin"]).toBeDefined();
  writeFileSync(join(cwd, "new.txt"), "two\n");
  writeFileSync(join(cwd, "binary.bin"), Buffer.from([0, 2, 2]));
  const after = await snapshot();
  expect(after.fingerprints["new.txt"]).not.toBe(
    before.fingerprints["new.txt"]
  );
  expect(after.fingerprints["binary.bin"]).not.toBe(
    before.fingerprints["binary.bin"]
  );
  git("add", ".");
  git("update-index", "--chmod=+x", "a.txt");
  const staged = await runGitDiff(gitRuntime, "staged", "main", cwd, {
    captureFileIdentities: true,
  });
  expect(
    reviewFileFingerprints(staged.patch, staged.fileIdentities)["a.txt"]
  ).not.toBe(before.fingerprints["a.txt"]);
  git("mv", "a.txt", "renamed.txt");
  const renamed = await snapshot();
  // A complete rewrite can render as delete + add instead of a rename; either
  // way the old mark must not cover the deletion or the destination.
  expect(renamed.fingerprints["a.txt"]).not.toBe(before.fingerprints["a.txt"]);
  expect(renamed.fingerprints["renamed.txt"]).toBeDefined();
});

test("local unchecked/stale records override platform seeds; different file writes merge", async () => {
  const s = await snapshot();
  saveReviewProgress(s, [
    {
      path: "a.txt",
      fingerprint: defined(s.fingerprints["a.txt"]),
      viewed: false,
    },
  ]);
  saveReviewProgress(s, [
    {
      path: "b.txt",
      fingerprint: defined(s.fingerprints["b.txt"]),
      viewed: true,
    },
  ]);
  expect(loadReviewProgress(s, ["a.txt", "b.txt"])).toEqual({
    viewedFiles: ["b.txt"],
    suppressedFiles: ["a.txt"],
  });
  writeFileSync(join(cwd, "b.txt"), "changed\n");
  expect(
    loadReviewProgress(await snapshot(), ["a.txt", "b.txt"]).viewedFiles
  ).toEqual([]);
});

test("identity capture preserves rendered bytes and existing annotation draft keys", async () => {
  writeFileSync(join(cwd, "untracked.txt"), "new\n");
  for await (const abbreviation of inOrder(["7", "12"])) {
    git("config", "core.abbrev", abbreviation);
    for await (const hideWhitespace of inOrder([false, true])) {
      const legacy = await runGitDiff(gitRuntime, "since-base", "main", cwd, {
        hideWhitespace,
      });
      const captured = await runGitDiff(gitRuntime, "since-base", "main", cwd, {
        hideWhitespace,
        captureFileIdentities: true,
      });
      expect(captured.patch).toBe(legacy.patch);
      expect(contentHash(captured.patch)).toBe(contentHash(legacy.patch));
      expect(Object.keys(defined(captured.fileIdentities))).toEqual([
        "a.txt",
        "b.txt",
        "untracked.txt",
      ]);
    }
  }
  writeFileSync(join(cwd, "a.txt"), "before  \n");
  const legacy = await runGitDiff(gitRuntime, "since-base", "main", cwd, {
    hideWhitespace: true,
  });
  const captured = await runGitDiff(gitRuntime, "since-base", "main", cwd, {
    hideWhitespace: true,
    captureFileIdentities: true,
  });
  expect(captured.patch).toBe(legacy.patch);
  expect(captured.patch).not.toContain("\0");
});

test("rebasing unchanged mode/rename patches over new base content invalidates marks", async () => {
  git("restore", ".");
  chmodSync(join(cwd, "a.txt"), 0o755);
  git("mv", "b.txt", "renamed.txt");
  git("add", ".");
  git("commit", "-m", "metadata only");
  const before = await snapshot();
  const result7 = await runGitDiff(gitRuntime, "since-base", "main", cwd);
  const beforePatch = result7.patch;
  expect(before.fingerprints["a.txt"]).toBeDefined();
  expect(before.fingerprints["renamed.txt"]).toBeDefined();
  saveReviewProgress(
    before,
    Object.entries(before.fingerprints).map(([path, fingerprint]) => ({
      path,
      fingerprint,
      viewed: true,
    }))
  );
  git("switch", "main");
  for (const file of ["a.txt", "b.txt"]) {
    writeFileSync(join(cwd, file), "different base content\n");
  }
  git("add", ".");
  git("commit", "-m", "base changed");
  git("switch", "feature");
  git("rebase", "main");
  const after = await snapshot();
  const result8 = await runGitDiff(gitRuntime, "since-base", "main", cwd);
  expect(result8.patch).toBe(beforePatch);
  expect(after.fingerprints["a.txt"]).not.toBe(before.fingerprints["a.txt"]);
  expect(after.fingerprints["renamed.txt"]).not.toBe(
    before.fingerprints["renamed.txt"]
  );
  expect(loadReviewProgress(after).viewedFiles).toEqual([]);
});

test("oversized untracked files stay bounded and cannot restore viewed marks", async () => {
  writeFileSync(
    join(cwd, "large.bin"),
    Buffer.alloc(MAX_REVIEW_FILE_CONTENT_BYTES + 1)
  );
  const hashCalls: string[][] = [];
  const runtime = {
    ...gitRuntime,
    runGit: async (...args: Parameters<typeof gitRuntime.runGit>) => {
      if (args[0][0] === "hash-object") {
        hashCalls.push(args[0]);
      }
      return await gitRuntime.runGit(...args);
    },
  };
  const result = await runGitDiff(runtime, "since-base", "main", cwd, {
    captureFileIdentities: true,
  });
  expect(result.patch).toContain("large.bin");
  expect(defined(result.fileIdentities)["large.bin"]).toBeUndefined();
  expect(
    hashCalls.some((args) => args.some((arg) => arg.includes("large.bin")))
  ).toBe(false);
});

test("an edit between diff rendering and worktree identity capture cannot restore a newer version", async () => {
  const runtime = {
    ...gitRuntime,
    runGit: async (...args: Parameters<typeof gitRuntime.runGit>) => {
      if (args[0][0] === "hash-object" && args[0].includes("--stdin-paths")) {
        writeFileSync(join(cwd, "a.txt"), "edited after rendering\n");
      }
      return await gitRuntime.runGit(...args);
    },
  };
  const result = await runGitDiff(runtime, "since-base", "main", cwd, {
    captureFileIdentities: true,
  });
  expect(result.patch).toContain("+after");
  expect(defined(result.fileIdentities)["a.txt"]).toBeUndefined();
  expect(defined(result.fileIdentities)["b.txt"]).toBeDefined();
});

// Guards the batched identity capture (one `hash-object --stdin-paths` per
// snapshot): unusual paths, symlinks and clean filters must still produce the
// identity the displayed patch's index line names, and a path the line-based
// protocol cannot carry must be left out rather than mis-hashed.
test("worktree identities are hashed in one batch and match the displayed index lines", async () => {
  if (process.platform === "win32") {
    return;
  }
  writeFileSync(join(cwd, ".gitattributes"), "*.crlf text eol=crlf\n");
  writeFileSync(join(cwd, "with space.txt"), "x\n");
  writeFileSync(join(cwd, "ünïcode.txt"), "x\n");
  writeFileSync(join(cwd, "tab\there.txt"), "x\n");
  writeFileSync(join(cwd, "line.crlf"), "one\r\ntwo\r\n");
  writeFileSync(join(cwd, "new\nline.txt"), "x\n");
  spawnSync("ln", ["-s", "a.txt", "link"], { cwd });
  const calls: string[][] = [];
  const runtime = {
    ...gitRuntime,
    runGit: async (...args: Parameters<typeof gitRuntime.runGit>) => {
      if (args[0][0] === "hash-object" || args[0][0] === "rev-parse") {
        calls.push(args[0]);
      }
      return await gitRuntime.runGit(...args);
    },
  };
  const result = await runGitDiff(runtime, "uncommitted", "main", cwd, {
    captureFileIdentities: true,
  });
  const ids = defined(result.fileIdentities);
  for (const path of [
    "a.txt",
    "b.txt",
    ".gitattributes",
    "with space.txt",
    "ünïcode.txt",
    "tab\there.txt",
    "line.crlf",
    "link",
  ]) {
    expect(ids[path]).toBeDefined();
  }
  // Same identity a plain `git hash-object` (filters applied) gives the file.
  const crlfId = git("hash-object", "line.crlf");
  expect(
    z.array(z.unknown()).parse(JSON.parse(defined(ids["line.crlf"])))[5]
  ).toBe(crlfId);
  expect(ids["new\nline.txt"]).toBeUndefined();
  expect(result.patch).toContain("new\\nline.txt");
  expect(calls.filter((args) => args.includes("--stdin-paths"))).toHaveLength(
    2
    // tracked + untracked
  );
  // the symlink
  expect(calls.filter((args) => args.includes("--stdin"))).toHaveLength(1);
  expect(
    calls.filter(
      (args) => args[0] === "rev-parse" && args.includes("--show-toplevel")
    ).length
  ).toBeLessThanOrEqual(3);
});

test("workspace and non-Git reviews retain legacy draft persistence", async () => {
  const input = {
    patch: "",
    fileIdentities: {},
    diffType: "uncommitted",
    base: "main",
    cwd,
  };
  for await (const vcsType of inOrder(["jj", "p4", "gitbutler"])) {
    expect(
      await captureReviewProgress({ ...input, vcsType }, gitRuntime.runGit)
    ).toBeNull();
  }
  expect(
    await captureReviewProgress(
      { ...input, workspaceRoot: cwd },
      gitRuntime.runGit
    )
  ).toBeNull();
});
