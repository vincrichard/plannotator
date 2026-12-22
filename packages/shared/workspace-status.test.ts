import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { attempts } from "./single-flight";
import {
  getGitMetadataWatchPaths,
  getWorkspaceStatusForDirectory,
  getWorkspaceStatusRelativePaths,
} from "./workspace-status";

const tempDirs: string[] = [];
const originalPath = process.env.PATH;
const originalGitTimeout = process.env.PLANNOTATOR_GIT_TIMEOUT_MS;

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const git = (cwd: string, ...args: string[]): void => {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
};

const tempRepo = (): string => {
  const dir = makeTempDir("plannotator-workspace-status-");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@test");
  git(dir, "config", "user.name", "Test");
  return dir;
};

const findGit = (): string => {
  const command = process.platform === "win32" ? "where.exe" : "which";
  const result = spawnSync(command, ["git"], { encoding: "utf-8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || "Unable to find git");
  }
  return result.stdout.split(/\r?\n/u).find(Boolean)?.trim() ?? "";
};

const waitForFile = async (path: string): Promise<void> => {
  for await (const _i of attempts(50)) {
    if (existsSync(path)) {
      return;
    }
    await Bun.sleep(20);
  }
  throw new Error(`Timed out waiting for ${path}`);
};

const installDelayedStatusGitWrapper = (
  wrapperDir: string,
  signalPath: string
): void => {
  const realGit = findGit();
  const scriptPath = nodePath.join(wrapperDir, "git-wrapper.mjs");
  const releasePath = `${signalPath}.release`;
  writeFileSync(
    scriptPath,
    [
      'import { spawnSync } from "node:child_process";',
      'import { existsSync, writeFileSync } from "node:fs";',
      `const realGit = ${JSON.stringify(realGit)};`,
      `const signal = ${JSON.stringify(signalPath)};`,
      `const release = ${JSON.stringify(releasePath)};`,
      "const args = process.argv.slice(2);",
      "const result = spawnSync(realGit, args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });",
      "if (result.error) {",
      "  process.stderr.write(result.error.message);",
      "  process.exit(1);",
      "}",
      "if (args.includes('status')) {",
      "  writeFileSync(signal, 'done');",
      "  const started = Date.now();",
      "  while (!existsSync(release) && Date.now() - started < 2000) {",
      "    await Bun.sleep(10);",
      "  }",
      "}",
      "process.stdout.write(result.stdout ?? '');",
      "process.stderr.write(result.stderr ?? '');",
      "process.exit(result.status ?? 1);",
      "",
    ].join("\n")
  );
  const gitPath = nodePath.join(wrapperDir, "git");
  writeFileSync(
    gitPath,
    [
      "#!/usr/bin/env sh",
      `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"`,
      "",
    ].join("\n")
  );
  chmodSync(gitPath, 0o755);
  writeFileSync(
    nodePath.join(wrapperDir, "git.cmd"),
    [`@echo off`, `"${process.execPath}" "${scriptPath}" %*`, ""].join("\r\n")
  );
  process.env.PATH = [wrapperDir, originalPath]
    .filter(Boolean)
    .join(nodePath.delimiter);
};

const installHangingOnceStatusGitWrapper = (
  wrapperDir: string,
  markerPath: string
): void => {
  const realGit = findGit();
  const scriptPath = nodePath.join(wrapperDir, "git-wrapper.mjs");
  writeFileSync(
    scriptPath,
    [
      'import { spawnSync } from "node:child_process";',
      'import { existsSync, writeFileSync } from "node:fs";',
      `const realGit = ${JSON.stringify(realGit)};`,
      `const marker = ${JSON.stringify(markerPath)};`,
      "const args = process.argv.slice(2);",
      "if (args.includes('status') && !existsSync(marker)) {",
      "  writeFileSync(marker, 'hung');",
      "  await new Promise(() => {});",
      "}",
      "const result = spawnSync(realGit, args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });",
      "if (result.error) {",
      "  process.stderr.write(result.error.message);",
      "  process.exit(1);",
      "}",
      "process.stdout.write(result.stdout ?? '');",
      "process.stderr.write(result.stderr ?? '');",
      "process.exit(result.status ?? 1);",
      "",
    ].join("\n")
  );
  const gitPath = nodePath.join(wrapperDir, "git");
  writeFileSync(
    gitPath,
    [
      "#!/usr/bin/env sh",
      `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"`,
      "",
    ].join("\n")
  );
  chmodSync(gitPath, 0o755);
  writeFileSync(
    nodePath.join(wrapperDir, "git.cmd"),
    [`@echo off`, `"${process.execPath}" "${scriptPath}" %*`, ""].join("\r\n")
  );
  process.env.PATH = [wrapperDir, originalPath]
    .filter(Boolean)
    .join(nodePath.delimiter);
};

afterEach(() => {
  if (originalPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = originalPath;
  }
  if (originalGitTimeout === undefined) {
    delete process.env.PLANNOTATOR_GIT_TIMEOUT_MS;
  } else {
    process.env.PLANNOTATOR_GIT_TIMEOUT_MS = originalGitTimeout;
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("workspace status", () => {
  test("reports git changes under the requested directory and clears after commit", async () => {
    const repo = tempRepo();
    const docs = nodePath.join(repo, "docs");
    mkdirSync(docs);
    writeFileSync(nodePath.join(docs, "plan.md"), "one\ntwo\n");
    writeFileSync(nodePath.join(docs, "gone.md"), "remove me\n");
    writeFileSync(nodePath.join(repo, "outside.md"), "outside\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");

    writeFileSync(nodePath.join(docs, "plan.md"), "one\nTWO\nthree\n");
    unlinkSync(nodePath.join(docs, "gone.md"));
    writeFileSync(nodePath.join(docs, "new.md"), "alpha\nbeta\n");
    writeFileSync(nodePath.join(repo, "outside.md"), "outside changed\n");

    const status = await getWorkspaceStatusForDirectory(docs);
    const realDocs = realpathSync(docs);

    expect(status.available).toBe(true);
    expect(Object.keys(status.files).toSorted()).toEqual(
      [
        nodePath.join(realDocs, "gone.md"),
        nodePath.join(realDocs, "new.md"),
        nodePath.join(realDocs, "plan.md"),
      ].toSorted()
    );
    expect(status.files[nodePath.join(realDocs, "plan.md")]?.status).toBe(
      "modified"
    );
    expect(status.files[nodePath.join(realDocs, "plan.md")]?.additions).toBe(2);
    expect(status.files[nodePath.join(realDocs, "plan.md")]?.deletions).toBe(1);
    expect(status.files[nodePath.join(realDocs, "gone.md")]?.status).toBe(
      "deleted"
    );
    expect(status.files[nodePath.join(realDocs, "gone.md")]?.deletions).toBe(1);
    expect(status.files[nodePath.join(realDocs, "new.md")]?.status).toBe(
      "untracked"
    );
    expect(status.files[nodePath.join(realDocs, "new.md")]?.additions).toBe(2);
    expect(getWorkspaceStatusRelativePaths(status, docs).toSorted()).toEqual([
      "gone.md",
      "new.md",
      "plan.md",
    ]);

    git(repo, "add", "-A");
    git(repo, "commit", "-m", "changes");

    const afterCommit = await getWorkspaceStatusForDirectory(docs);
    expect(afterCommit.available).toBe(true);
    expect(afterCommit.totals.files).toBe(0);
    expect(afterCommit.files).toEqual({});
  });

  test("keeps line counts for renamed files with edits", async () => {
    const repo = tempRepo();
    const docs = nodePath.join(repo, "docs");
    mkdirSync(docs);
    writeFileSync(nodePath.join(docs, "old.md"), "one\ntwo\nthree\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");

    git(
      repo,
      "mv",
      nodePath.join("docs", "old.md"),
      nodePath.join("docs", "new.md")
    );
    writeFileSync(nodePath.join(docs, "new.md"), "one\nTWO\nthree\nfour\n");

    const status = await getWorkspaceStatusForDirectory(docs);
    const realDocs = realpathSync(docs);
    const change = status.files[nodePath.join(realDocs, "new.md")];

    expect(status.available).toBe(true);
    expect(change?.status).toBe("renamed");
    expect(change?.oldPath).toBe(nodePath.join(realDocs, "old.md"));
    expect(change?.additions).toBe(2);
    expect(change?.deletions).toBe(1);
    expect(status.totals.additions).toBe(2);
    expect(status.totals.deletions).toBe(1);
  });

  test("uses only bounded exact git metadata targets even when refs is large", () => {
    const repo = tempRepo();
    const subdir = nodePath.join(repo, "docs", "sub");
    mkdirSync(subdir, { recursive: true });
    writeFileSync(nodePath.join(subdir, "plan.md"), "# Plan\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");
    for (let i = 0; i < 64; i += 1) {
      const refDir = nodePath.join(
        repo,
        ".git",
        "refs",
        "remotes",
        `remote-${i}`
      );
      mkdirSync(refDir, { recursive: true });
      writeFileSync(nodePath.join(refDir, "topic"), `${"0".repeat(40)}\n`);
    }

    const paths = getGitMetadataWatchPaths(subdir);
    const realRepo = realpathSync(repo);
    const gitDir = nodePath.join(realRepo, ".git");

    expect(new Set(paths)).toEqual(
      new Set([
        nodePath.join(gitDir, "HEAD"),
        nodePath.join(gitDir, "index"),
        nodePath.join(gitDir, "logs", "HEAD"),
        nodePath.join(gitDir, "packed-refs"),
        nodePath.join(gitDir, "refs", "heads", "main"),
      ])
    );
    expect(paths).not.toContain(nodePath.join(gitDir, "refs"));
    expect(
      paths.every((path) => !existsSync(path) || statSync(path).isFile())
    ).toBe(true);
  });

  test("keeps the exact current branch target when its ref is packed", () => {
    const repo = tempRepo();
    writeFileSync(nodePath.join(repo, "plan.md"), "# Plan\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");
    git(repo, "pack-refs", "--all", "--prune");

    const currentRef = nodePath.join(
      realpathSync(repo),
      ".git",
      "refs",
      "heads",
      "main"
    );
    expect(existsSync(currentRef)).toBe(false);
    expect(getGitMetadataWatchPaths(repo)).toContain(currentRef);
  });

  test("counts staged and unstaged changes when the net diff against HEAD is empty", async () => {
    const repo = tempRepo();
    const docs = nodePath.join(repo, "docs");
    mkdirSync(docs);
    writeFileSync(nodePath.join(docs, "plan.md"), "one\ntwo\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");

    writeFileSync(nodePath.join(docs, "plan.md"), "ONE\ntwo\n");
    git(repo, "add", nodePath.join("docs", "plan.md"));
    writeFileSync(nodePath.join(docs, "plan.md"), "one\ntwo\n");

    const status = await getWorkspaceStatusForDirectory(docs);
    const realDocs = realpathSync(docs);
    const change = status.files[nodePath.join(realDocs, "plan.md")];

    expect(status.available).toBe(true);
    expect(change?.status).toBe("modified");
    expect(change?.staged).toBe(true);
    expect(change?.unstaged).toBe(true);
    expect(change?.additions).toBe(2);
    expect(change?.deletions).toBe(2);
    expect(status.totals.additions).toBe(2);
    expect(status.totals.deletions).toBe(2);
  });

  test("runs a trailing status when a request arrives during an active status", async () => {
    const repo = tempRepo();
    const docs = nodePath.join(repo, "docs");
    mkdirSync(docs);
    writeFileSync(nodePath.join(docs, "plan.md"), "one\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");

    const wrapperDir = makeTempDir("plannotator-git-wrapper-");
    const signalPath = nodePath.join(wrapperDir, "status-started");
    installDelayedStatusGitWrapper(wrapperDir, signalPath);

    const first = getWorkspaceStatusForDirectory(docs);
    await waitForFile(signalPath);
    writeFileSync(nodePath.join(docs, "new.md"), "new\n");
    const second = getWorkspaceStatusForDirectory(docs);
    writeFileSync(`${signalPath}.release`, "go");

    const status = await second;
    const realDocs = realpathSync(docs);

    expect(status.files[nodePath.join(realDocs, "new.md")]?.status).toBe(
      "untracked"
    );
    expect(await first).toBe(status);
  });

  test("clears the in-flight status after git times out", async () => {
    const repo = tempRepo();
    const docs = nodePath.join(repo, "docs");
    mkdirSync(docs);
    writeFileSync(nodePath.join(docs, "plan.md"), "one\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");

    const wrapperDir = makeTempDir("plannotator-git-timeout-");
    const markerPath = nodePath.join(wrapperDir, "status-hung");
    installHangingOnceStatusGitWrapper(wrapperDir, markerPath);
    process.env.PLANNOTATOR_GIT_TIMEOUT_MS = "1000";

    const timedOut = await getWorkspaceStatusForDirectory(docs);
    expect(timedOut.available).toBe(false);
    expect(timedOut.error).toContain("git timed out");

    const retried = await getWorkspaceStatusForDirectory(docs);
    expect(retried.available).toBe(true);
    expect(retried.totals.files).toBe(0);
  });
});
