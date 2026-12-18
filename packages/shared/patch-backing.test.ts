/**
 * Deciding whether a repository really is the one a patch was made for, and
 * reading the reviewed version of its files. Real git repositories: every
 * answer here depends on what git does with the ids in a patch.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runtime as git } from "../server/git";
import { applyPatchHunks, parsePatchHunks } from "./patch-hunks";
import { readPatchBackedFile, resolvePatchBacking } from "./patch-backing";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-patch-backing-")));
  dirs.push(dir);
  return dir;
}

function run(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (result.status !== 0 && !(args[0] === "diff" && result.status === 1)) throw new Error(result.stderr);
  return result.stdout;
}

type Files = Record<string, string>;
function write(root: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

/** A repository at `base`, and the patch taking it to whatever `change` does. The patch is not applied. */
function repoWithPatch(base: Files, change: (root: string) => void, diffArgs: string[] = []) {
  const root = tempDir();
  run(root, "init", "-q", "-b", "main");
  write(root, base);
  run(root, "add", "-A");
  run(root, "commit", "-q", "-m", "base");
  change(root);
  run(root, "add", "-A");
  const patch = run(root, "diff", "--cached", "-M", ...diffArgs, "HEAD");
  // A fresh clone, so the new blobs `git add` just wrote exist nowhere: the usual state of a received patch.
  const clone = join(tempDir(), "clone");
  run(root, "clone", "-q", "--no-local", root, clone);
  return { source: root, root: clone, patch };
}

const numbered = (count: number, edits: Record<number, string> = {}) =>
  Array.from({ length: count }, (_, i) => `${edits[i + 1] ?? `line ${i + 1}`}\n`).join("");

describe("resolvePatchBacking", () => {
  test("finds the repository from any of its folders, with short and full ids", async () => {
    for (const ids of [[], ["--full-index"]]) {
      const { root, patch } = repoWithPatch(
        { "src/a.ts": numbered(20), "src/b.ts": "gone\n" },
        (dir) => { write(dir, { "src/a.ts": numbered(20, { 10: "changed" }), "new.ts": "new\n" }); rmSync(join(dir, "src/b.ts")); },
        ids,
      );
      expect(await resolvePatchBacking(git, patch, root)).toEqual({ kind: "checkout", root });
      expect(await resolvePatchBacking(git, patch, join(root, "src"))).toEqual({ kind: "checkout", root });
    }
  });

  test("a pure rename and a submodule pointer do not stand in the way of the files that can be checked", async () => {
    const { root, patch } = repoWithPatch(
      { "a.ts": numbered(20), "moved.ts": "same\n" },
      (dir) => {
        write(dir, { "a.ts": numbered(20, { 10: "changed" }), "renamed.ts": "same\n" });
        rmSync(join(dir, "moved.ts"));
      },
    );
    const submodule = "diff --git a/lib b/lib\nindex 1111111..2222222 160000\n--- a/lib\n+++ b/lib\n@@ -1 +1 @@\n-Subproject commit 1111111111111111111111111111111111111111\n+Subproject commit 2222222222222222222222222222222222222222\n";
    expect(patch).toContain("similarity index 100%");
    expect((await resolvePatchBacking(git, patch + submodule, root)).kind).toBe("checkout");
  });

  test("refuses a folder that is not the patch's repository", async () => {
    const { source, patch } = repoWithPatch(
      { "a.ts": numbered(20), "b.ts": numbered(5) },
      (dir) => write(dir, { "a.ts": numbered(20, { 10: "changed" }), "b.ts": numbered(5, { 2: "changed" }) }),
    );
    const unrelated = repoWithPatch({ "a.ts": "something else\n" }, () => {}).root;
    // Holds a.ts at the patch's base, but not b.ts: an older or diverged clone.
    const stale = repoWithPatch({ "a.ts": numbered(20), "b.ts": "older\n" }, () => {}).root;
    expect((await resolvePatchBacking(git, patch, source)).kind).toBe("checkout");
    for (const elsewhere of [tempDir(), unrelated, stale, join(tempDir(), "missing")]) {
      expect(await resolvePatchBacking(git, patch, elsewhere)).toEqual({ kind: "none" });
    }
  });

  test("refuses a patch that carries no proof, even in the right repository", async () => {
    const { root, patch } = repoWithPatch(
      { "a.ts": numbered(20), "empty.ts": "", "other.ts": "unrelated text\n" },
      (dir) => write(dir, { "a.ts": numbered(20, { 10: "changed" }) }),
    );
    const other = run(root, "rev-parse", "HEAD:other.ts").trim();
    const proofless: Record<string, string> = {
      "an empty patch": "",
      "a plain diff -u without ids": patch.replace(/^index .*\n/m, ""),
      "only new files": "diff --git a/n.ts b/n.ts\nnew file mode 100644\nindex 0000000..3b18e51\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1 @@\n+hello world\n",
      // git answers for the empty blob in every repository.
      "only the empty blob": "diff --git a/empty.ts b/empty.ts\nindex e69de29..3b18e51 100644\n--- a/empty.ts\n+++ b/empty.ts\n@@ -0,0 +1 @@\n+hello world\n",
      "an id that names another file's content": patch.replace(/^index [0-9a-f]+/m, `index ${other.slice(0, 7)}`),
      "an id that names a commit": patch.replace(/^index [0-9a-f]+/m, `index ${run(root, "rev-parse", "HEAD").trim()}`),
    };
    for (const [name, text] of Object.entries(proofless)) {
      expect({ name, backing: await resolvePatchBacking(git, text, root) }).toEqual({ name, backing: { kind: "none" } });
    }
  });
});

describe("readPatchBackedFile", () => {
  const base = { "src/a.ts": numbered(60), "src/old-name.ts": numbered(40), "gone.ts": "bye\n", "same.ts": "unchanged\n" };
  const after = { "src/a.ts": numbered(60, { 5: "five\nfive and a half", 50: "fifty" }), "src/new-name.ts": numbered(40, { 20: "twenty" }), "added.ts": "hello\nworld" };
  const fixture = () => repoWithPatch(base, (dir) => {
    rmSync(join(dir, "src/old-name.ts"));
    rmSync(join(dir, "gone.ts"));
    write(dir, after);
  });

  test("reads the reviewed versions whether or not the patch is applied, whatever is on disk", async () => {
    const { root, source, patch } = fixture();
    for (const [state, dir] of [["unapplied", root], ["applied", source]] as const) {
      const read = (path: string, oldPath?: string) => readPatchBackedFile(git, dir, patch, path, oldPath);
      const renamed = { oldContent: base["src/old-name.ts"], newContent: after["src/new-name.ts"] };
      expect({ state, file: await read("src/a.ts") }).toEqual({ state, file: { oldContent: base["src/a.ts"], newContent: after["src/a.ts"] } });
      expect(await read("src/new-name.ts", "src/old-name.ts")).toEqual(renamed);
      expect(await read("src/old-name.ts")).toEqual(renamed);
      expect(await read("added.ts")).toEqual({ oldContent: null, newContent: "hello\nworld" });
      expect(await read("gone.ts")).toEqual({ oldContent: "bye\n", newContent: null });
      expect(await read("same.ts")).toEqual({ oldContent: "unchanged\n", newContent: "unchanged\n" });
    }
    write(root, { "src/a.ts": "edited since\n" });
    expect((await readPatchBackedFile(git, root, patch, "src/a.ts")).newContent).toBe(after["src/a.ts"]);
  });

  test("gives both sides or neither: a patch edited by hand no longer describes its blob", async () => {
    const { root, patch } = fixture();
    const edited = patch.replace("+fifty", "+fifty one");
    expect(edited).not.toBe(patch);
    expect(await readPatchBackedFile(git, root, edited, "src/a.ts")).toEqual({ oldContent: null, newContent: null });
  });

  test("a whitespace-insensitive patch is still read when its result is on disk", async () => {
    const { source, root, patch } = repoWithPatch(
      { "a.ts": "if (x) {\nrun();\n}\nend\n" },
      (dir) => write(dir, { "a.ts": "if (x) {\n  run();\n}\nfinish\n" }),
      ["-w"],
    );
    const reviewed = { oldContent: "if (x) {\nrun();\n}\nend\n", newContent: "if (x) {\n  run();\n}\nfinish\n" };
    expect(await readPatchBackedFile(git, source, patch, "a.ts")).toEqual(reviewed);
    expect(await readPatchBackedFile(git, root, patch, "a.ts")).toEqual({ oldContent: null, newContent: null });
    // Uncommitted and unstaged, it is found by hashing the working tree file.
    write(root, { "a.ts": reviewed.newContent });
    expect(await readPatchBackedFile(git, root, patch, "a.ts")).toEqual(reviewed);
  });

  test("an unchanged path never leaves the repository", async () => {
    const { root, patch } = fixture();
    const outside = tempDir();
    write(outside, { "secret.ts": "secret\n" });
    symlinkSync(join(outside, "secret.ts"), join(root, "link.ts"));
    symlinkSync(outside, join(root, "linked-folder"));
    for (const path of ["link.ts", "linked-folder/secret.ts", `../${outside.split("/").at(-1)}/secret.ts`, join(outside, "secret.ts"), "absent.ts"]) {
      expect({ path, file: await readPatchBackedFile(git, root, patch, path) }).toEqual({ path, file: { oldContent: null, newContent: null } });
    }
  });
});

describe("applying a file's hunks", () => {
  const cases: [string, string, string][] = [
    ["edits far apart", numbered(60), numbered(60, { 2: "two", 30: "thirty\nmore", 58: "end" })],
    ["insertion at the top", numbered(5), `first\n${numbered(5)}`],
    ["deletion at the end", numbered(9), numbered(7)],
    ["a file created", "", "a\nb\n"],
    ["a file emptied", "a\nb\n", ""],
    ["losing the final newline", "a\nb\n", "a\nc"],
    ["gaining the final newline", "a\nb", "a\nb\n"],
    ["never having one", "a\nb\nc", "A\nb\nc"],
    ["an append after no final newline", "a", "a\nb"],
    ["CRLF and lines that look like markers", "--- x\r\n+++ y\r\n-z\r\n", "--- x\r\n+++ Y\r\n-z\r\n"],
  ];
  for (const context of [3, 0]) for (const [name, before, after] of cases) {
    test(`${name} (-U${context})`, () => {
      const dir = tempDir();
      write(dir, { before, after });
      const patch = run(dir, "diff", "--no-index", `-U${context}`, "before", "after");
      expect(applyPatchHunks(before.split("\n"), parsePatchHunks(patch))?.join("\n")).toBe(after);
    });
  }

  test("refuses a file the hunks do not fit, and ignores a mail signature after them", () => {
    const patch = "@@ -1,2 +1,2 @@\n a\n-b\n+c\n-- \n2.43.0\n";
    expect(applyPatchHunks(["a", "x", ""], parsePatchHunks(patch))).toBeNull();
    expect(applyPatchHunks(["a", "b", ""], parsePatchHunks(patch))).toEqual(["a", "c", ""]);
  });
});
