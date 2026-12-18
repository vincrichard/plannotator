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
    cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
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

describe("resolvePatchBacking ties the patch to its paths", () => {
  const kindOf = async (patch: string, root: string) => (await resolvePatchBacking(git, patch, root)).kind;

  test("refuses the same file under another name", async () => {
    const { patch } = repoWithPatch({ "a.ts": numbered(9) }, (dir) => write(dir, { "a.ts": numbered(9, { 4: "changed" }) }));
    const { root } = repoWithPatch({ "different.ts": numbered(9) }, () => {});
    expect(await kindOf(patch, root)).toBe("none");
  });

  test("refuses a patch whose paths start below a folder, even when the root has a file of that name", async () => {
    for (const extra of [{}, { "a.ts": "another file\n" }]) {
      const { source, root, patch } = repoWithPatch(
        { "sub/a.ts": numbered(9), ...extra },
        (dir) => write(dir, { "sub/a.ts": numbered(9, { 4: "changed" }) }),
      );
      const relative = run(join(source, "sub"), "diff", "--cached", "--relative", "HEAD");
      expect(relative).toContain("a/a.ts");
      expect([await kindOf(relative, root), await kindOf(relative, source)]).toEqual(["none", "none"]);
      expect(await kindOf(patch, root)).toBe("checkout");
    }
  });

  test("accepts a checkout where the patch is committed, and one that has moved on since", async () => {
    const { source, root, patch } = repoWithPatch(
      { "a.ts": numbered(20), "old-name.ts": numbered(30), "gone.ts": "bye\n" },
      (dir) => {
        write(dir, { "a.ts": numbered(20, { 10: "changed" }), "new-name.ts": numbered(30, { 9: "nine" }) });
        for (const path of ["old-name.ts", "gone.ts"]) rmSync(join(dir, path));
      },
    );
    run(source, "commit", "-q", "-m", "applied");
    expect(await kindOf(patch, source)).toBe("checkout");
    for (const dir of [source, root]) {
      write(dir, { "a.ts": `above\n${numbered(20)}`, "new-name.ts": "rewritten\n" });
      run(dir, "add", "-A");
      run(dir, "commit", "-q", "-m", "later");
      expect(await kindOf(patch, dir)).toBe("checkout");
    }
  });

  test("never downloads what a partial clone lacks", async () => {
    const { source, patch } = repoWithPatch({ "a.ts": numbered(9) }, (dir) => write(dir, { "a.ts": numbered(9, { 4: "changed" }) }), ["--full-index"]);
    run(source, "config", "uploadpack.allowFilter", "true");
    const partial = join(tempDir(), "partial");
    run(source, "clone", "-q", "--no-checkout", "--filter=blob:none", `file://${source}`, partial);
    const missing = () => run(partial, "rev-list", "--objects", "--missing=print", "HEAD").split("\n").filter((line) => line.startsWith("?"));
    expect(missing()).toHaveLength(1);
    expect(await kindOf(patch, partial)).toBe("none");
    expect(await readPatchBackedFile(git, partial, patch, "a.ts")).toEqual({ oldContent: null, newContent: null });
    expect(missing()).toHaveLength(1);
  });
});

describe("a patch of several commits", () => {
  /** `steps` committed one after another, as `git format-patch --stdout` mails them. */
  function series(base: Files, steps: ((root: string) => void)[]) {
    const { source, root } = repoWithPatch(base, () => {});
    for (const [i, step] of steps.entries()) {
      step(source);
      run(source, "add", "-A");
      run(source, "commit", "-q", "-m", `step ${i}`);
    }
    return { root, patch: run(source, "format-patch", "--stdout", "-M", "-C", `-${steps.length}`) };
  }

  test("each file reads as its last commit leaves it, though the version in between exists nowhere", async () => {
    const first = numbered(30, { 3: "three" });
    const second = numbered(30, { 3: "three again", 20: "twenty" });
    const { root, patch } = series({ "a.ts": numbered(30), "b.ts": numbered(8), "c.ts": "bye\n" }, [
      (dir) => write(dir, { "a.ts": first, "b.ts": numbered(8, { 2: "two" }), "c.ts": "soon\n" }),
      (dir) => { write(dir, { "a.ts": second, "moved.ts": numbered(8, { 2: "two" }) }); for (const path of ["b.ts", "c.ts"]) rmSync(join(dir, path)); },
    ]);
    expect(patch.match(/^diff --git a\/a.ts/gm)).toHaveLength(2);
    expect(patch).toContain("similarity index 100%");
    expect((await resolvePatchBacking(git, patch, root)).kind).toBe("checkout");
    const read = (path: string) => readPatchBackedFile(git, root, patch, path);
    expect(await read("a.ts")).toEqual({ oldContent: first, newContent: second });
    const moved = numbered(8, { 2: "two" });
    expect(await read("moved.ts")).toEqual({ oldContent: moved, newContent: moved });
    expect(await read("b.ts")).toEqual({ oldContent: moved, newContent: moved });
    expect(await read("c.ts")).toEqual({ oldContent: "soon\n", newContent: null });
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

  test("a patch edited by hand is not shown as the version the repository already holds", async () => {
    const { source, patch } = repoWithPatch({ "a.ts": "context\nbefore\nend\n" }, (dir) => write(dir, { "a.ts": "context\nafter\nend\n" }));
    const nothing = { oldContent: null, newContent: null };
    expect((await readPatchBackedFile(git, source, patch, "a.ts")).newContent).toBe("context\nafter\nend\n");
    for (const edited of [patch.replace("+after", "+manualEdit"), patch.replace("+after", "+  after"), patch.replace("-before", "-befor")]) {
      expect(edited).not.toBe(patch);
      expect(await readPatchBackedFile(git, source, edited, "a.ts")).toEqual(nothing);
    }
    // Nor with one of its changes taken out: the repository's version still has it.
    const two = repoWithPatch({ "a.ts": numbered(40) }, (dir) => write(dir, { "a.ts": numbered(40, { 3: "three", 30: "thirty" }) }));
    const withoutFirst = two.patch.replace(/@@ -1,6[\s\S]*?(?=@@ -27)/, "");
    expect(withoutFirst).not.toBe(two.patch);
    expect(await readPatchBackedFile(git, two.source, withoutFirst, "a.ts")).toEqual(nothing);
  });

  test("a file moved or copied without a change reads as what it was made from", async () => {
    const { source, root, patch } = repoWithPatch(
      { "a.ts": numbered(9), "moved.ts": "moved\n", "source.ts": numbered(20) },
      (dir) => {
        write(dir, { "a.ts": numbered(9, { 4: "changed" }), "renamed.ts": "moved\n", "copy.ts": numbered(20), "source.ts": numbered(20, { 5: "five" }) });
        rmSync(join(dir, "moved.ts"));
      },
      ["-C"],
    );
    expect(patch).toContain("rename from moved.ts");
    expect(patch).toContain("copy from source.ts");
    for (const dir of [root, source]) {
      const read = (path: string) => readPatchBackedFile(git, dir, patch, path);
      expect(await read("renamed.ts")).toEqual({ oldContent: "moved\n", newContent: "moved\n" });
      // Taken before the same commit changed its source.
      expect(await read("copy.ts")).toEqual({ oldContent: numbered(20), newContent: numbered(20) });
      expect(await read("source.ts")).toEqual({ oldContent: numbered(20), newContent: numbered(20, { 5: "five" }) });
    }
  });

  test("a file over the 5 MiB limit is not read, though the patch spells it out", async () => {
    const limit = 5 * 1024 * 1024;
    const { root, patch } = repoWithPatch({ "a.ts": "a\n" }, (dir) => write(dir, { "at.ts": "x".repeat(limit - 1) + "\n", "over.ts": "y".repeat(limit) + "\n" }));
    expect((await readPatchBackedFile(git, root, patch, "at.ts")).newContent?.length).toBe(limit);
    expect(await readPatchBackedFile(git, root, patch, "over.ts")).toEqual({ oldContent: null, newContent: null });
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

  test("refuses positions the file does not have, before copying anything", () => {
    const refused: Record<string, string> = {
      "an insertion far past the end": "@@ -1000000,0 +1000001 @@\n+x\n",
      "an insertion one line past the end": "@@ -3,0 +4 @@\n+x\n",
      "a number too large to count with": "@@ -99999999999999999999,0 +99999999999999999999 @@\n+x\n",
      "hunks out of order": "@@ -2 +2 @@\n-b\n+B\n@@ -1 +1 @@\n-a\n+A\n",
      "hunks that overlap": "@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -2 +2 @@\n-b\n+B\n",
      "a new position that does not add up": "@@ -2 +7 @@\n-b\n+B\n",
      "fewer lines than announced": "@@ -1,2 +1,2 @@\n-a\n+A\n",
    };
    for (const [name, patch] of Object.entries(refused)) {
      expect({ name, applied: applyPatchHunks(["a", "b", ""], parsePatchHunks(patch)) }).toEqual({ name, applied: null });
    }
    expect(applyPatchHunks(["a", "b", ""], parsePatchHunks("@@ -2,0 +3 @@\n+x\n"))).toEqual(["a", "b", "x", ""]);
  });

  test("refuses a file the hunks do not fit, and ignores a mail signature after them", () => {
    const patch = "@@ -1,2 +1,2 @@\n a\n-b\n+c\n-- \n2.43.0\n";
    expect(applyPatchHunks(["a", "x", ""], parsePatchHunks(patch))).toBeNull();
    expect(applyPatchHunks(["a", "b", ""], parsePatchHunks(patch))).toEqual(["a", "c", ""]);
  });
});
