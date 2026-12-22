/**
 * Deciding whether a repository really is the one a patch was made for, and
 * reading the reviewed version of its files. Real git repositories: every
 * answer here depends on what git does with the ids in a patch.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runtime as git } from "../server/git";
import {
  readPatchBackedFile,
  readPatchSectionFiles,
  readPatchSections,
  resolvePatchBacking,
} from "./patch-backing";
import { applyPatchHunks, parsePatchHunks } from "./patch-hunks";
import { shownLines } from "./patch-sections";
import type { ReviewGitRuntime } from "./review-core";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const tempDir = (): string => {
  const dir = realpathSync(
    mkdtempSync(join(tmpdir(), "plannotator-patch-backing-"))
  );
  dirs.push(dir);
  return dir;
};

const run = (cwd: string, ...args: string[]): string => {
  const result = spawnSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
    {
      cwd,
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }
  );
  if (result.status !== 0 && !(args[0] === "diff" && result.status === 1)) {
    throw new Error(result.stderr);
  }
  return result.stdout;
};

type Files = Record<string, string>;
const write = (root: string, files: Files) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
};

/** A repository at `base`, and the patch taking it to whatever `change` does. The patch is not applied. */
const repoWithPatch = (
  base: Files,
  change: (root: string) => void,
  diffArgs: string[] = []
) => {
  const root = tempDir();
  run(root, "init", "-q", "-b", "main");
  write(root, base);
  run(root, "add", "-A");
  run(root, "commit", "-q", "-m", "base");
  change(root);
  run(root, "add", "-A");
  const patch = run(root, "diff", "--cached", "-M", ...diffArgs, "HEAD", "--");
  // A fresh clone, so the new blobs `git add` just wrote exist nowhere: the usual state of a received patch.
  const clone = join(tempDir(), "clone");
  run(root, "clone", "-q", "--no-local", root, clone);
  return { source: root, root: clone, patch };
};

const numbered = (count: number, edits: Record<number, string> = {}) =>
  Array.from(
    { length: count },
    (_, i) => `${edits[i + 1] ?? `line ${i + 1}`}\n`
  ).join("");

const nothing = { oldContent: null, newContent: null };

/** The git processes `use` starts. */
const counting = async (
  use: (counted: ReviewGitRuntime) => Promise<void>
): Promise<number> => {
  let calls = 0;
  await use({
    ...git,
    runGit: (...args) => {
      calls += 1;
      return git.runGit(...args);
    },
    runGitBytes: (...args) => {
      calls += 1;
      return git.runGitBytes!(...args);
    },
  });
  return calls;
};

describe("resolvePatchBacking", () => {
  test("finds the repository from any of its folders, with short and full ids", async () => {
    for (const ids of [[], ["--full-index"]]) {
      const { root, patch } = repoWithPatch(
        { "src/a.ts": numbered(20), "src/b.ts": "gone\n" },
        (dir) => {
          write(dir, {
            "src/a.ts": numbered(20, { 10: "changed" }),
            "new.ts": "new\n",
          });
          rmSync(join(dir, "src/b.ts"));
        },
        ids
      );
      expect(await resolvePatchBacking(git, patch, root)).toEqual({
        kind: "checkout",
        root,
      });
      expect(await resolvePatchBacking(git, patch, join(root, "src"))).toEqual({
        kind: "checkout",
        root,
      });
    }
  });

  test("a pure rename and a submodule pointer do not stand in the way of the files that can be checked", async () => {
    const { root, patch } = repoWithPatch(
      { "a.ts": numbered(20), "moved.ts": "same\n" },
      (dir) => {
        write(dir, {
          "a.ts": numbered(20, { 10: "changed" }),
          "renamed.ts": "same\n",
        });
        rmSync(join(dir, "moved.ts"));
      }
    );
    const submodule =
      "diff --git a/lib b/lib\nindex 1111111..2222222 160000\n--- a/lib\n+++ b/lib\n@@ -1 +1 @@\n-Subproject commit 1111111111111111111111111111111111111111\n+Subproject commit 2222222222222222222222222222222222222222\n";
    expect(patch).toContain("similarity index 100%");
    expect((await resolvePatchBacking(git, patch + submodule, root)).kind).toBe(
      "checkout"
    );
  });

  test("refuses a folder that is not the patch's repository", async () => {
    const { source, patch } = repoWithPatch(
      { "a.ts": numbered(20), "b.ts": numbered(5) },
      (dir) => {
        write(dir, {
          "a.ts": numbered(20, { 10: "changed" }),
          "b.ts": numbered(5, { 2: "changed" }),
        });
      }
    );
    const unrelated = repoWithPatch(
      { "a.ts": "something else\n" },
      () => {}
    ).root;
    // Holds a.ts at the patch's base, but not b.ts: an older or diverged clone.
    const stale = repoWithPatch(
      { "a.ts": numbered(20), "b.ts": "older\n" },
      () => {}
    ).root;
    expect((await resolvePatchBacking(git, patch, source)).kind).toBe(
      "checkout"
    );
    for (const elsewhere of [
      tempDir(),
      unrelated,
      stale,
      join(tempDir(), "missing"),
    ]) {
      expect(await resolvePatchBacking(git, patch, elsewhere)).toEqual({
        kind: "none",
      });
    }
  });

  test("refuses a patch that carries no proof, even in the right repository", async () => {
    const { root, patch } = repoWithPatch(
      { "a.ts": numbered(20), "empty.ts": "", "other.ts": "unrelated text\n" },
      (dir) => {
        write(dir, { "a.ts": numbered(20, { 10: "changed" }) });
      }
    );
    const other = run(root, "rev-parse", "HEAD:other.ts").trim();
    const proofless: Record<string, string> = {
      "an empty patch": "",
      "a plain diff -u without ids": patch.replace(/^index .*\n/mu, ""),
      "only new files":
        "diff --git a/n.ts b/n.ts\nnew file mode 100644\nindex 0000000..3b18e51\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1 @@\n+hello world\n",
      // git answers for the empty blob in every repository.
      "only the empty blob":
        "diff --git a/empty.ts b/empty.ts\nindex e69de29..3b18e51 100644\n--- a/empty.ts\n+++ b/empty.ts\n@@ -0,0 +1 @@\n+hello world\n",
      "an id that names another file's content": patch.replace(
        /^index [0-9a-f]+/mu,
        `index ${other.slice(0, 7)}`
      ),
      "an id that names a commit": patch.replace(
        /^index [0-9a-f]+/mu,
        `index ${run(root, "rev-parse", "HEAD").trim()}`
      ),
    };
    for (const [name, text] of Object.entries(proofless)) {
      expect({
        name,
        backing: await resolvePatchBacking(git, text, root),
      }).toEqual({ name, backing: { kind: "none" } });
    }
  });
});

describe("resolvePatchBacking ties the patch to its paths", () => {
  const kindOf = async (patch: string, root: string) =>
    (await resolvePatchBacking(git, patch, root)).kind;

  test("refuses the same file under another name", async () => {
    const { patch } = repoWithPatch({ "a.ts": numbered(9) }, (dir) => {
      write(dir, { "a.ts": numbered(9, { 4: "changed" }) });
    });
    const { root } = repoWithPatch({ "different.ts": numbered(9) }, () => {});
    expect(await kindOf(patch, root)).toBe("none");
  });

  test("holding what the patch produces is no proof: every repository can have the empty file", async () => {
    const { patch } = repoWithPatch({ "a.ts": numbered(9) }, (dir) => {
      write(dir, { "a.ts": "" });
    });
    const { root } = repoWithPatch(
      { "a.ts": "", "different.ts": numbered(9) },
      () => {}
    );
    expect(await kindOf(patch, root)).toBe("none");
  });

  test("accepts a base that only a merge produced, from a branch without it", async () => {
    const { source } = repoWithPatch({ "a.ts": numbered(40) }, () => {});
    const commit = (edits: Record<number, string>) => {
      write(source, { "a.ts": numbered(40, edits) });
      run(source, "commit", "-qam", "edit");
    };
    run(source, "checkout", "-qb", "side");
    commit({ 35: "side" });
    run(source, "checkout", "-q", "main");
    commit({ 3: "main" });
    run(source, "branch", "elsewhere");
    run(source, "merge", "-q", "--no-edit", "side");
    write(source, {
      "a.ts": numbered(40, { 3: "main", 35: "side", 20: "new" }),
    });
    const patch = run(source, "diff");
    run(source, "checkout", "-qf", "elsewhere");
    expect(await kindOf(patch, source)).toBe("checkout");
  });

  test("refuses a patch whose paths start below a folder, even when the root has a file of that name", async () => {
    for (const extra of [{}, { "a.ts": "another file\n" }]) {
      const { source, root, patch } = repoWithPatch(
        { "sub/a.ts": numbered(9), ...extra },
        (dir) => {
          write(dir, { "sub/a.ts": numbered(9, { 4: "changed" }) });
        }
      );
      const relative = run(
        join(source, "sub"),
        "diff",
        "--cached",
        "--relative",
        "HEAD"
      );
      expect(relative).toContain("a/a.ts");
      expect([
        await kindOf(relative, root),
        await kindOf(relative, source),
      ]).toEqual(["none", "none"]);
      expect(await kindOf(patch, root)).toBe("checkout");
    }
  });

  test("accepts a checkout where the patch is committed, and one that has moved on since", async () => {
    const { source, root, patch } = repoWithPatch(
      { "a.ts": numbered(20), "old-name.ts": numbered(30), "gone.ts": "bye\n" },
      (dir) => {
        write(dir, {
          "a.ts": numbered(20, { 10: "changed" }),
          "new-name.ts": numbered(30, { 9: "nine" }),
        });
        for (const path of ["old-name.ts", "gone.ts"]) {
          rmSync(join(dir, path));
        }
      }
    );
    run(source, "commit", "-q", "-m", "applied");
    expect(await kindOf(patch, source)).toBe("checkout");
    for (const dir of [source, root]) {
      write(dir, {
        "a.ts": `above\n${numbered(20)}`,
        "new-name.ts": "rewritten\n",
      });
      run(dir, "add", "-A");
      run(dir, "commit", "-q", "-m", "later");
      expect(await kindOf(patch, dir)).toBe("checkout");
    }
  });

  test("looks through the history the way git 2.34 allows: only paths on stdin, and a file named HEAD is no revision", async () => {
    const { source, patch } = repoWithPatch(
      { "a.ts": numbered(9), HEAD: "a file\n" },
      (dir) => {
        write(dir, { "a.ts": numbered(9, { 4: "changed" }) });
      }
    );
    run(source, "commit", "-q", "-m", "applied");
    const logs: { args: string[]; stdin?: string }[] = [];
    const recording: ReviewGitRuntime = {
      ...git,
      runGit: (args, options) => {
        if (args.includes("log")) {
          logs.push({ args, stdin: options?.stdin });
        }
        return git.runGit(args, options);
      },
    };
    expect((await resolvePatchBacking(recording, patch, source)).kind).toBe(
      "checkout"
    );
    expect(logs.map(({ stdin }) => stdin)).toEqual(["--\na.ts\n"]);
    expect(logs[0].args).toEqual(
      expect.arrayContaining(["--all", "HEAD", "--stdin"])
    );
  });

  test("never downloads what a partial clone lacks", async () => {
    const { source, patch } = repoWithPatch(
      { "a.ts": numbered(9) },
      (dir) => {
        write(dir, { "a.ts": numbered(9, { 4: "changed" }) });
      },
      ["--full-index"]
    );
    run(source, "config", "uploadpack.allowFilter", "true");
    const partial = join(tempDir(), "partial");
    run(
      source,
      "clone",
      "-q",
      "--no-checkout",
      "--filter=blob:none",
      `file://${source}`,
      partial
    );
    const missing = () =>
      run(partial, "rev-list", "--objects", "--missing=print", "HEAD")
        .split("\n")
        .filter((line) => line.startsWith("?"));
    expect(missing()).toHaveLength(1);
    expect(await kindOf(patch, partial)).toBe("none");
    expect(await readPatchBackedFile(git, partial, patch, "a.ts")).toEqual({
      oldContent: null,
      newContent: null,
    });
    expect(missing()).toHaveLength(1);
  });
});

describe("a patch of several commits", () => {
  /** `steps` committed one after another, as `git format-patch --stdout` mails them and as `git log -p` prints them. */
  function series(base: Files, steps: ((root: string) => void)[]) {
    const { source, root } = repoWithPatch(base, () => {});
    for (const [i, step] of steps.entries()) {
      step(source);
      run(source, "add", "-A");
      run(source, "commit", "-q", "-m", `step ${i}`);
    }
    return {
      source,
      root,
      patch: run(
        source,
        "format-patch",
        "--stdout",
        "-M",
        "-C",
        `-${steps.length}`
      ),
      log: run(source, "log", "-p", "-M", `-${steps.length}`),
    };
  }
  const move = (dir: string, from: string, to: string) =>
    run(dir, "mv", from, to);

  test("`git log -p` prints the newest commit first, and reads the same", async () => {
    const newest = `top\n${numbered(30, { 3: "three", 20: "twenty" })}`;
    const { source, root, patch, log } = series(
      { "a.ts": numbered(30), "b.ts": "I am B\n", "x.ts": "I am X\n" },
      [
        (dir) => {
          write(dir, { "a.ts": numbered(30, { 3: "three" }) });
          move(dir, "b.ts", "c.ts");
        },
        (dir) => {
          write(dir, { "a.ts": newest });
          move(dir, "x.ts", "b.ts");
        },
      ]
    );
    for (const text of [patch, log]) {
      for (const dir of [source, root]) {
        expect((await resolvePatchBacking(git, text, dir)).kind).toBe(
          "checkout"
        );
        const read = async (path: string) =>
          (await readPatchBackedFile(git, dir, text, path)).newContent;
        expect(await read("a.ts")).toBe(newest);
        // Both were only moved.
        expect([await read("b.ts"), await read("c.ts")]).toEqual([null, null]);
      }
    }
  });

  test("a file renamed by one commit and edited by the next is traced to its name in the base", async () => {
    const edited = numbered(30, { 5: "edit" });
    const { root, patch } = series({ "a.ts": numbered(30) }, [
      (dir) => move(dir, "a.ts", "b.ts"),
      (dir) => move(dir, "b.ts", "c.ts"),
      (dir) => {
        write(dir, { "c.ts": edited });
      },
    ]);
    expect((await resolvePatchBacking(git, patch, root)).kind).toBe("checkout");
    expect(await readPatchBackedFile(git, root, patch, "c.ts")).toEqual({
      oldContent: numbered(30),
      newContent: edited,
    });
    // The old name must be where the content was: elsewhere it is another repository's file.
    const { root: foreign } = repoWithPatch(
      { "b.ts": "else\n", "other.ts": numbered(30) },
      () => {}
    );
    expect((await resolvePatchBacking(git, patch, foreign)).kind).toBe("none");
  });

  test("a renamed file that a commit left out of the series changed is found under its new name", async () => {
    const { source, root } = repoWithPatch({ "x.ts": numbered(30) }, () => {});
    const last = numbered(30, { 5: "colleague", 20: "mine" });
    for (const [author, change] of [
      ["me", () => move(source, "x.ts", "a.ts")],
      [
        "colleague",
        () => {
          write(source, { "a.ts": numbered(30, { 5: "colleague" }) });
        },
      ],
      [
        "me",
        () => {
          write(source, { "a.ts": last });
        },
      ],
    ] as const) {
      change();
      run(source, "add", "-A");
      run(
        source,
        "commit",
        "-q",
        "-m",
        "step",
        `--author=${author} <${author}@example.invalid>`
      );
    }
    for (const series of [
      ["log", "-p"],
      ["format-patch", "--stdout"],
    ]) {
      const text = run(source, ...series, "-M", "--author=me@", "-2");
      expect(text.match(/^(?:rename to|index) /gmu)).toHaveLength(2);
      expect({
        series,
        backing: await resolvePatchBacking(git, text, source),
      }).toEqual({ series, backing: { kind: "checkout", root: source } });
      expect(await readPatchBackedFile(git, source, text, "a.ts")).toEqual({
        oldContent: numbered(30, { 5: "colleague" }),
        newContent: last,
      });
      // A clone without the commit left out, and a repository with that version under a third name.
      const { root: foreign } = repoWithPatch(
        { "other.ts": numbered(30, { 5: "colleague" }), "x.ts": "else\n" },
        () => {}
      );
      for (const dir of [root, foreign]) {
        expect((await resolvePatchBacking(git, text, dir)).kind).toBe("none");
      }
    }
  });

  test("a file that takes the old name of a renamed one stays apart from it, in either order", async () => {
    const { source, patch, log } = series(
      { "old.ts": "function original() {}\n" },
      [
        (dir) => {
          write(dir, { "old.ts": "function changed() {}\n" });
        },
        (dir) => move(dir, "old.ts", "new.ts"),
        (dir) => {
          write(dir, { "old.ts": "function original() {}\n" });
        },
      ]
    );
    for (const text of [patch, log]) {
      expect((await resolvePatchBacking(git, text, source)).kind).toBe(
        "checkout"
      );
      for (const path of ["old.ts", "new.ts"]) {
        const content = run(source, "show", `HEAD:${path}`);
        expect([
          path,
          (await readPatchBackedFile(git, source, text, path)).newContent,
        ]).toEqual([path, content]);
        expect(shownLines(readPatchSections(text).owners.get(path)!)).toEqual([
          { start: 1, lines: [content.trimEnd()] },
        ]);
      }
    }
  });

  test("an unrelated file added where a renamed one was deleted is not shown under its former name", async () => {
    const { source, root, patch, log } = series(
      { "old.ts": "function original() {}\n" },
      [
        (dir) => move(dir, "old.ts", "a.ts"),
        (dir) => {
          rmSync(join(dir, "a.ts"));
        },
        (dir) => {
          write(dir, { "a.ts": "function unrelated() {}\n" });
        },
      ]
    );
    for (const text of [patch, log]) {
      for (const dir of [source, root]) {
        expect((await resolvePatchBacking(git, text, dir)).kind).toBe(
          "checkout"
        );
        expect(await readPatchBackedFile(git, dir, text, "old.ts")).toEqual({
          oldContent: "function original() {}\n",
          newContent: null,
        });
        expect(await readPatchBackedFile(git, dir, text, "a.ts")).toEqual({
          oldContent: null,
          newContent: "function unrelated() {}\n",
        });
      }
    }
  });

  test("git runs a handful of times, however many files and commits there are", async () => {
    const files = (edit: string): Files =>
      Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [
          `f${i}.ts`,
          `${numbered(9)}${edit}${i}\n`,
        ])
      );
    const steps = Array.from({ length: 6 }, (_, step) => (dir: string) => {
      write(dir, files(`step ${step} `));
    });
    const { root, patch } = series(files("base "), steps);
    const spaced = repoWithPatch(
      files("base "),
      (dir) => {
        write(
          dir,
          Object.fromEntries(
            Object.entries(files("after ")).map(([path, text]) => [
              path,
              text.replaceAll("line", " line"),
            ])
          )
        );
      },
      ["-w"]
    );
    for (const [name, dir, text, last] of [
      ["series", root, patch, "step 5 3"],
      ["-w", spaced.source, spaced.patch, "after 3"],
    ] as const) {
      const calls = await counting(async (counted) => {
        for (let pass = 0; pass < 2; pass += 1) {
          const sections = readPatchSections(text);
          const read = new Map<string, string | null>();
          for await (const { section, file } of readPatchSectionFiles(
            counted,
            dir,
            sections,
            [...new Set(sections.owners.values())],
            1e6
          )) {
            read.set(section.file.path, file.newContent);
          }
          expect({
            name,
            files: read.size,
            last: read.get("f3.ts")?.split("\n").at(-2),
          }).toEqual({ name, files: 12, last });
        }
      });
      // One lookup for the ids (two for -w: the results as well), then one read a pass (two for -w).
      expect({ name, calls }).toEqual({ name, calls: name === "-w" ? 6 : 3 });
    }
  });

  test("each file reads as its last commit leaves it, though the version in between exists nowhere", async () => {
    const first = numbered(30, { 3: "three" });
    const second = numbered(30, { 3: "three again", 20: "twenty" });
    const { root, patch } = series(
      { "a.ts": numbered(30), "b.ts": numbered(8), "c.ts": "bye\n" },
      [
        (dir) => {
          write(dir, {
            "a.ts": first,
            "b.ts": numbered(8, { 2: "two" }),
            "c.ts": "soon\n",
          });
        },
        (dir) => {
          write(dir, { "a.ts": second, "moved.ts": numbered(8, { 2: "two" }) });
          for (const path of ["b.ts", "c.ts"]) {
            rmSync(join(dir, path));
          }
        },
      ]
    );
    expect(patch.match(/^diff --git a\/a.ts/gmu)).toHaveLength(2);
    expect(patch).toContain("similarity index 100%");
    expect((await resolvePatchBacking(git, patch, root)).kind).toBe("checkout");
    const read = (path: string) => readPatchBackedFile(git, root, patch, path);
    expect(await read("a.ts")).toEqual({
      oldContent: first,
      newContent: second,
    });
    const moved = {
      oldContent: numbered(8, { 2: "two" }),
      newContent: numbered(8, { 2: "two" }),
    };
    expect([await read("moved.ts"), await read("b.ts")]).toEqual([
      moved,
      moved,
    ]);
    expect(await read("c.ts")).toEqual({
      oldContent: "soon\n",
      newContent: null,
    });
  });
});

describe("a file an earlier commit wrote and a later one only moves", () => {
  const edited = numbered(30, { 5: "edited" });
  /** The commits `steps` make, as one `git format-patch`, read from a clone that has none of them. */
  const mailed = (steps: ((dir: string) => void)[], count = steps.length) => {
    const { source, root } = repoWithPatch(
      { "a.ts": numbered(30), "b.ts": "before\n" },
      () => {}
    );
    for (const step of steps) {
      step(source);
      run(source, "add", "-A");
      run(source, "commit", "-q", "-m", "step");
    }
    return {
      source,
      root,
      patch: run(
        source,
        "format-patch",
        "--stdout",
        "-M",
        "-C",
        "--find-copies-harder",
        `-${count}`
      ),
    };
  };
  const read = async (root: string, patch: string, path: string) => {
    expect((await resolvePatchBacking(git, patch, root)).kind).toBe("checkout");
    return await readPatchBackedFile(git, root, patch, path);
  };

  test("shows on both sides exactly what that commit wrote, whatever is on disk", async () => {
    const { source, root, patch } = mailed([
      (dir) => {
        write(dir, { "a.ts": edited });
      },
      (dir) => run(dir, "mv", "a.ts", "moved.ts"),
      (dir) => {
        chmodSync(join(dir, "moved.ts"), 0o755);
        write(dir, { "copied.ts": edited });
      },
    ]);
    expect(patch).toContain("rename to moved.ts");
    expect(patch).toContain("new mode 100755");
    expect(patch).toContain("copy to copied.ts");
    write(root, { "moved.ts": "unrelated\n" });
    write(source, { "moved.ts": "edited since\n" });
    for (const dir of [root, source]) {
      for (const path of ["moved.ts", "a.ts", "copied.ts"]) {
        expect({ path, file: await read(dir, patch, path) }).toEqual({
          path,
          file: { oldContent: edited, newContent: edited },
        });
      }
    }
    // Edited by hand, the commit no longer makes the version it names.
    expect(
      await read(root, patch.replace("+edited", "+by hand"), "moved.ts")
    ).toEqual(nothing);
  });

  test("is still refused when no commit of the patch wrote it", async () => {
    const steps = [
      (dir: string) => {
        write(dir, { "a.ts": edited });
      },
      (dir: string) => {
        write(dir, { "b.ts": "after\n" });
        run(dir, "mv", "a.ts", "moved.ts");
      },
    ];
    // The edit is not in this patch.
    const { root, source, patch } = mailed(steps, 1);
    for (const dir of [root, source]) {
      expect(await read(dir, patch, "moved.ts")).toEqual(nothing);
    }
  });

  test("is not confused with a file that had the name before", async () => {
    const { source, root, patch } = mailed([
      (dir) => {
        write(dir, { "a.ts": edited, "b.ts": "after\n" });
      },
      (dir) => run(dir, "mv", "a.ts", "first.ts"),
      (dir) => {
        write(dir, { "a.ts": "another file\n" });
      },
      (dir) => run(dir, "mv", "a.ts", "second.ts"),
    ]);
    expect((await read(root, patch, "first.ts")).newContent).toBe(edited);
    expect((await read(root, patch, "second.ts")).newContent).toBe(
      "another file\n"
    );
    // Without the commit that made the second file, nothing says what it holds.
    const mails = patch.split(/(?=^From [0-9a-f]{40})/mu);
    expect(mails).toHaveLength(4);
    const partial = mails.filter((_, i) => i !== 2).join("");
    for (const dir of [root, source]) {
      expect((await read(dir, partial, "second.ts")).newContent).toBeNull();
    }
    expect((await read(root, partial, "first.ts")).newContent).toBe(edited);
  });
});

describe("the lines a patch alone shows", () => {
  /** Commits one after another; what the patch shows of `path` must be in the file it leaves, at those numbers. */
  const shown = (versions: string[], path = "a.ts", context = 1) => {
    const root = tempDir();
    run(root, "init", "-q", "-b", "main");
    for (const [i, text] of versions.entries()) {
      write(root, { "a.ts": text });
      run(root, "add", "-A");
      run(root, "commit", "-q", "-m", `step ${i}`);
    }
    const commits = `-${versions.length - 1}`;
    const last = versions.at(-1)!.split("\n");
    const all = [
      run(root, "log", "-p", `-U${context}`, commits),
      run(root, "format-patch", "--stdout", `-U${context}`, commits),
    ].map((patch) => {
      const runs = shownLines(readPatchSections(patch).owners.get(path)!);
      for (const { start, lines } of runs) {
        expect(last.slice(start - 1, start - 1 + lines.length)).toEqual(lines);
      }
      return runs.flatMap(({ start, lines }) => lines.map((_, i) => start + i));
    });
    expect(all[0]).toEqual(all[1]);
    return all[0];
  };

  test("keep what earlier commits showed, at its final numbers, without what later ones replaced", () => {
    const base = numbered(40);
    expect(
      shown([
        base,
        numbered(40, { 5: "def" }),
        numbered(40, { 5: "def", 30: "use" }),
      ])
    ).toEqual([4, 5, 6, 29, 30, 31]);
    // Two lines more above, one less in between.
    const moved =
      `top\ntop\n${numbered(40, { 5: "def", 20: "twenty" })}`.replace(
        "line 12\n",
        ""
      );
    expect(
      shown([base, numbered(40, { 5: "def", 20: "twenty" }), moved])
    ).toEqual([1, 2, 3, 6, 7, 8, 13, 14, 20, 21, 22]);
    // The definition is replaced, then its neighbour deleted.
    expect(
      shown([base, numbered(40, { 5: "def" }), numbered(40, { 5: "other" })])
    ).toEqual([4, 5, 6]);
    expect(
      shown([base, numbered(40, { 5: "a\nb\nc" }), numbered(40, { 5: "a\nc" })])
    ).toEqual([4, 5, 6, 7]);
    expect(
      shown(
        [
          base,
          numbered(40, { 5: "def" }),
          numbered(40, { 5: "def" }).replace("line 6\n", ""),
        ],
        "a.ts",
        0
      )
    ).toEqual([5]);
    expect(
      shown(
        [
          base,
          numbered(40, { 5: "def" }),
          `top\n${numbered(40, { 5: "def" })}`,
        ],
        "a.ts",
        0
      )
    ).toEqual([1, 6]);
  });

  test("joins a long run of adjacent hunks in time that grows with its length", () => {
    // 40,000 one-line hunks side by side with the lines kept between them: copying what is joined so far takes seconds.
    const count = 80_000;
    const section = (hunks: string) =>
      `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n${hunks}`;
    const first = `@@ -0,0 +1,${count} @@\n${Array.from({ length: count }, (_, i) => `+call(${i + 1});\n`).join("")}`;
    const second = Array.from(
      { length: count / 2 },
      (_, i) =>
        `@@ -${2 * i + 2} +${2 * i + 2} @@\n-call(${2 * i + 2});\n+changed(${2 * i + 2});\n`
    ).join("");
    const owner = readPatchSections(
      section(first) + section(second)
    ).owners.get("a.ts")!;
    const ownHunk = [...owner.hunks[0].new];
    const start = performance.now();
    const runs = shownLines(owner);
    const elapsed = performance.now() - start;
    expect(
      runs.map(({ start, lines }) => [
        start,
        lines.length,
        lines[0],
        lines[1],
        lines.at(-1),
      ])
    ).toEqual([[1, count, "call(1);", "changed(2);", `changed(${count});`]]);
    // Nothing is appended to the patch itself.
    expect(owner.hunks[0].new).toEqual(ownHunk);
    expect(elapsed).toBeLessThan(1500);
  });

  test("thousands of commits to one file cost no more than their own lines", () => {
    const count = 10_000;
    const patch = Array.from(
      { length: count },
      (_, i) =>
        `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -${2 * i + 1} +${2 * i + 1} @@\n-old(${i});\n+call(${i});\n`
    ).join("");
    const owner = readPatchSections(patch).owners.get("a.ts")!;
    const start = performance.now();
    const runs = shownLines(owner);
    const elapsed = performance.now() - start;
    expect(runs).toHaveLength(count);
    expect([runs[0], runs.at(-1)]).toEqual([
      { start: 1, lines: ["call(0);"] },
      { start: 2 * count - 1, lines: [`call(${count - 1});`] },
    ]);
    // Copying what is known for every commit takes several seconds.
    expect(elapsed).toBeLessThan(1000);
    // Every search, hover and preview asks for it again.
    expect(shownLines(owner)).toBe(runs);
  });

  test("changes all over a long file keep every surviving line at its number", () => {
    // Far more separate pieces than are kept in one block, changed across their borders.
    let seed = 11;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    let next = 0;
    // null: a line no commit has shown.
    let file: (string | null)[] = Array.from({ length: 6000 }, () => null);
    let patch = "";
    for (let commit = 0; commit < 60; commit += 1) {
      const result: (string | null)[] = [];
      const hunks: string[] = [];
      for (let at = 0; at < file.length;) {
        const keep = Math.min(file.length - at, 1 + random(90));
        for (const line of file.slice(at, at + keep)) {
          result.push(line);
        }
        at += keep;
        const old = file
          .slice(at, at + random(commit % 10 === 9 ? 70 : 4))
          .map((line) => line ?? "unseen");
        const added = Array.from({ length: random(4) }, () => `new ${next++}`);
        if (!old.length && !added.length) {
          continue;
        }
        hunks.push(
          `@@ -${old.length ? at + 1 : at},${old.length} +${added.length ? result.length + 1 : result.length},${added.length} @@\n${old.map((line) => `-${line}\n`).join("")}${added.map((line) => `+${line}\n`).join("")}`
        );
        for (const line of added) {
          result.push(line);
        }
        at += old.length;
      }
      patch += `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n${hunks.join("")}`;
      file = result;
    }
    const shownAt = new Map(
      shownLines(readPatchSections(patch).owners.get("a.ts")!).flatMap(
        ({ start, lines }) => lines.map((line, i) => [start + i, line] as const)
      )
    );
    expect(shownAt).toEqual(
      new Map(
        file.flatMap((line, i) =>
          line === null ? [] : [[i + 1, line] as const]
        )
      )
    );
  });

  test("random series of edits never show a line that is not there", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let series = 0; series < 12; series += 1) {
      let lines = numbered(30).trimEnd().split("\n");
      const versions = [`${lines.join("\n")}\n`];
      for (let step = 0; step < 4; step += 1) {
        lines = [...lines];
        for (let edit = 0; edit < 2; edit += 1) {
          lines.splice(
            random(lines.length - 4),
            random(3),
            ...Array.from({ length: random(3) }, () => `new ${random(1e6)}`)
          );
        }
        lines.push(`step ${step}`);
        versions.push(`${lines.join("\n")}\n`);
      }
      expect(shown(versions, "a.ts", series % 3).length).toBeGreaterThan(0);
    }
  });

  test("drop earlier lines when the next commit starts from another version", () => {
    const section = (ids: string, hunk: string) =>
      `diff --git a/a.ts b/a.ts\n${ids}--- a/a.ts\n+++ b/a.ts\n${hunk}`;
    const numbers = (patch: string) =>
      shownLines(readPatchSections(patch).owners.get("a.ts")!).map(
        ({ start }) => start
      );
    const first = "@@ -1 +1 @@\n-a\n+def\n";
    const second = "@@ -9 +9 @@\n-x\n+use\n";
    expect(
      numbers(
        section("index 1111111..2222222 100644\n", first) +
          section("index 2222222..3333333 100644\n", second)
      )
    ).toEqual([1, 9]);
    expect(
      numbers(
        section("index 1111111..2222222 100644\n", first) +
          section("index 4444444..3333333 100644\n", second)
      )
    ).toEqual([9]);
    // Without ids, the lines themselves tell.
    expect(
      numbers(
        section("", first) + section("", "@@ -1,2 +1,2 @@\n def\n-x\n+use\n")
      )
    ).toEqual([1]);
    expect(
      numbers(
        section("", `${first}@@ -5 +5 @@\n-e\n+kept\n`) +
          section("", "@@ -1 +1 @@\n-not def\n+use\n")
      )
    ).toEqual([1]);
  });
});

describe("readPatchBackedFile", () => {
  const base = {
    "src/a.ts": numbered(60),
    "src/old-name.ts": numbered(40),
    "gone.ts": "bye\n",
    "same.ts": "unchanged\n",
  };
  const after = {
    "src/a.ts": numbered(60, { 5: "five\nfive and a half", 50: "fifty" }),
    "src/new-name.ts": numbered(40, { 20: "twenty" }),
    "added.ts": "hello\nworld",
  };
  const fixture = () =>
    repoWithPatch(base, (dir) => {
      rmSync(join(dir, "src/old-name.ts"));
      rmSync(join(dir, "gone.ts"));
      write(dir, after);
    });

  test("reads the reviewed versions whether or not the patch is applied, whatever is on disk", async () => {
    const { root, source, patch } = fixture();
    for (const [state, dir] of [
      ["unapplied", root],
      ["applied", source],
    ] as const) {
      const read = (path: string, oldPath?: string) =>
        readPatchBackedFile(git, dir, patch, path, oldPath);
      const renamed = {
        oldContent: base["src/old-name.ts"],
        newContent: after["src/new-name.ts"],
      };
      expect({ state, file: await read("src/a.ts") }).toEqual({
        state,
        file: { oldContent: base["src/a.ts"], newContent: after["src/a.ts"] },
      });
      expect(await read("src/new-name.ts", "src/old-name.ts")).toEqual(renamed);
      expect(await read("src/old-name.ts")).toEqual(renamed);
      expect(await read("added.ts")).toEqual({
        oldContent: null,
        newContent: "hello\nworld",
      });
      expect(await read("gone.ts")).toEqual({
        oldContent: "bye\n",
        newContent: null,
      });
      expect(await read("same.ts")).toEqual({
        oldContent: "unchanged\n",
        newContent: "unchanged\n",
      });
    }
    write(root, { "src/a.ts": "edited since\n" });
    expect(
      (await readPatchBackedFile(git, root, patch, "src/a.ts")).newContent
    ).toBe(after["src/a.ts"]);
  });

  test("gives both sides or neither: a patch edited by hand no longer describes its blob", async () => {
    const { root, patch } = fixture();
    const edited = patch.replace("+fifty", "+fifty one");
    expect(edited).not.toBe(patch);
    expect(await readPatchBackedFile(git, root, edited, "src/a.ts")).toEqual({
      oldContent: null,
      newContent: null,
    });
  });

  test("a whitespace-insensitive patch is still read when its result is on disk", async () => {
    const { source, root, patch } = repoWithPatch(
      { "a.ts": "if (x) {\nrun();\n}\nend\n" },
      (dir) => {
        write(dir, { "a.ts": "if (x) {\n  run();\n}\nfinish\n" });
      },
      ["-w"]
    );
    const reviewed = {
      oldContent: "if (x) {\nrun();\n}\nend\n",
      newContent: "if (x) {\n  run();\n}\nfinish\n",
    };
    expect(await readPatchBackedFile(git, source, patch, "a.ts")).toEqual(
      reviewed
    );
    expect(await readPatchBackedFile(git, root, patch, "a.ts")).toEqual({
      oldContent: null,
      newContent: null,
    });
    // Uncommitted and unstaged, it is found by hashing the working tree file.
    write(root, { "a.ts": reviewed.newContent });
    expect(await readPatchBackedFile(git, root, patch, "a.ts")).toEqual(
      reviewed
    );
  });

  test("a version the repository lacked is found once it arrives", async () => {
    const after = "if (x) {\n  run();\n}\nfinish\n";
    const { root, patch } = repoWithPatch(
      { "a.ts": "if (x) {\nrun();\n}\nend\n" },
      (dir) => {
        write(dir, { "a.ts": after });
      },
      ["-w"]
    );
    const read = async () =>
      (await readPatchBackedFile(git, root, patch, "a.ts")).newContent;
    try {
      expect(await read()).toBeNull();
      write(root, { "elsewhere.txt": after });
      run(root, "hash-object", "-w", "elsewhere.txt");
      setSystemTime(Date.now() + 60_000);
      expect(await read()).toBe(after);
    } finally {
      setSystemTime();
    }
  });

  test("a patch edited by hand is not shown as the version the repository already holds", async () => {
    const { source, patch } = repoWithPatch(
      { "a.ts": "context\nbefore\nend\n" },
      (dir) => {
        write(dir, { "a.ts": "context\nafter\nend\n" });
      }
    );
    const nothing = { oldContent: null, newContent: null };
    expect(
      (await readPatchBackedFile(git, source, patch, "a.ts")).newContent
    ).toBe("context\nafter\nend\n");
    for (const edited of [
      patch.replace("+after", "+manualEdit"),
      patch.replace("+after", "+  after"),
      patch.replace("-before", "-befor"),
    ]) {
      expect(edited).not.toBe(patch);
      expect(await readPatchBackedFile(git, source, edited, "a.ts")).toEqual(
        nothing
      );
    }
    // Nor with one of its changes taken out: the repository's version still has it.
    const two = repoWithPatch({ "a.ts": numbered(40) }, (dir) => {
      write(dir, { "a.ts": numbered(40, { 3: "three", 30: "thirty" }) });
    });
    const withoutFirst = two.patch.replace(/@@ -1,6[\s\S]*?(?=@@ -27)/u, "");
    expect(withoutFirst).not.toBe(two.patch);
    expect(
      await readPatchBackedFile(git, two.source, withoutFirst, "a.ts")
    ).toEqual(nothing);
  });

  test("a file only moved, copied or given another mode is not shown, and every other file still is", async () => {
    const { source, root, patch } = repoWithPatch(
      {
        "a.ts": numbered(9),
        "moved.ts": "moved\n",
        "source.ts": numbered(20),
        "original.ts": numbered(12),
        "tool.ts": "tool\n",
      },
      (dir) => {
        write(dir, {
          "a.ts": numbered(9, { 4: "changed" }),
          "copy.ts": numbered(20),
          "source.ts": numbered(20, { 5: "five" }),
          "copied.ts": numbered(12),
        });
        run(dir, "mv", "moved.ts", "renamed.ts");
        run(dir, "add", "-A");
        run(dir, "update-index", "--chmod=+x", "tool.ts");
        chmodSync(join(dir, "tool.ts"), 0o755);
      },
      ["-C", "--find-copies-harder"]
    );
    for (const line of [
      "rename from moved.ts",
      "copy from source.ts",
      "copy from original.ts",
      "new mode 100755",
    ]) {
      expect(patch).toContain(line);
    }
    for (const dir of [root, source]) {
      expect((await resolvePatchBacking(git, patch, dir)).kind).toBe(
        "checkout"
      );
      const read = (path: string) => readPatchBackedFile(git, dir, patch, path);
      for (const path of [
        "moved.ts",
        "renamed.ts",
        "copy.ts",
        "copied.ts",
        "tool.ts",
      ]) {
        expect({ path, file: await read(path) }).toEqual({
          path,
          file: nothing,
        });
      }
      expect(await read("source.ts")).toEqual({
        oldContent: numbered(20),
        newContent: numbered(20, { 5: "five" }),
      });
      // The patch leaves the copy's source alone, so it is the working tree's.
      expect(await read("original.ts")).toEqual({
        oldContent: numbered(12),
        newContent: numbered(12),
      });
    }
  });

  test("neither the checkout nor its history ever stands in for a file that has no id", async () => {
    const commit = (dir: string, files: Files = {}) => {
      write(dir, files);
      run(dir, "add", "-A");
      run(dir, "commit", "-q", "--allow-empty", "-m", "step");
    };
    /** A repository where the patch moves old.ts to new.ts, staged there after `before` set the scene. */
    const start = (before: (dir: string) => void = () => {}) => {
      const { source } = repoWithPatch(
        { "a.ts": numbered(9), "old.ts": "reviewed\n" },
        () => {}
      );
      before(source);
      write(source, { "a.ts": numbered(9, { 4: "changed" }) });
      run(source, "mv", "old.ts", "new.ts");
      run(source, "add", "-A");
      return { source, patch: run(source, "diff", "--cached", "-M") };
    };
    const places: Record<string, () => { source: string; patch: string }> = {
      "an earlier, obsolete copy under the new name": () =>
        start((dir) => {
          commit(dir, { "old.ts": "obsolete\n", "new.ts": "obsolete\n" });
          run(dir, "rm", "-q", "new.ts");
          commit(dir, { "old.ts": "reviewed\n" });
        }),
      "an edit after the patch": () => {
        const at = start();
        commit(at.source);
        commit(at.source, { "new.ts": "later\n" });
        return at;
      },
      "another branch's version of the old name": () => {
        const at = start();
        run(at.source, "checkout", "-q", "-b", "reviewed");
        commit(at.source);
        run(at.source, "checkout", "-q", "-b", "parallel", "main");
        commit(at.source, { "old.ts": "unrelated\n" });
        return at;
      },
      "untracked files under both names": () => {
        const at = start();
        run(at.source, "reset", "-q", "--hard");
        write(at.source, { "old.ts": "untracked\n", "new.ts": "untracked\n" });
        return at;
      },
    };
    for (const [name, make] of Object.entries(places)) {
      const { source, patch } = make();
      expect(patch).toContain("similarity index 100%\nrename from old.ts");
      expect({
        name,
        backing: (await resolvePatchBacking(git, patch, source)).kind,
      }).toEqual({ name, backing: "checkout" });
      const calls = await counting(async (counted) => {
        for (const path of ["new.ts", "old.ts"]) {
          expect({
            name,
            path,
            file: await readPatchBackedFile(counted, source, patch, path),
          }).toEqual({ name, path, file: nothing });
        }
      });
      // Not even asked about.
      expect({ name, calls }).toEqual({ name, calls: 0 });
    }

    const { source, patch } = start((dir) => {
      chmodSync(join(dir, "old.ts"), 0o755);
    });
    commit(source);
    const modeOnly = patch
      .replace(/^similarity index .*\nrename from .*\nrename to .*\n/mu, "")
      .replaceAll("b/new.ts", "b/old.ts");
    expect(modeOnly).toContain(
      "diff --git a/old.ts b/old.ts\nold mode 100644\nnew mode 100755\n"
    );
    commit(source, { "old.ts": "later\n" });
    expect(await readPatchBackedFile(git, source, modeOnly, "old.ts")).toEqual(
      nothing
    );
  });

  test("a later message that reads like a binary change does not hide the repository or the file before it", async () => {
    const { source } = repoWithPatch(
      { "a.ts": numbered(9), "old.ts": "reviewed\n" },
      (dir) => {
        write(dir, { "old.ts": "edited\n" });
      }
    );
    run(source, "commit", "-qm", "edit");
    write(source, { "a.ts": numbered(9, { 4: "changed" }) });
    run(
      source,
      "commit",
      "-qam",
      "second\n\nBinary files are no longer read.\n@@ -1 +1 @@ is how a hunk starts."
    );
    const patch = run(source, "format-patch", "--stdout", "-M", "-2");
    expect(patch).toContain("\nBinary files are");
    expect(await resolvePatchBacking(git, patch, source)).toEqual({
      kind: "checkout",
      root: source,
    });
    expect(await readPatchBackedFile(git, source, patch, "old.ts")).toEqual({
      oldContent: "reviewed\n",
      newContent: "edited\n",
    });
  });

  test("a file that was binary is read once a later commit has text for it, and not before", async () => {
    const { source } = repoWithPatch(
      { "a.ts": numbered(9), "b.ts": "binary\0old\n" },
      () => {}
    );
    for (const [a, b] of [
      ["one", "// first\n"],
      ["two", "// second\n"],
    ] as const) {
      write(source, { "a.ts": numbered(9, { 4: a }), "b.ts": b });
      run(source, "commit", "-qam", a);
    }
    const both = run(source, "format-patch", "--stdout", "-2");
    expect(both).toContain("GIT binary patch");
    expect(await readPatchBackedFile(git, source, both, "b.ts")).toEqual({
      oldContent: "// first\n",
      newContent: "// second\n",
    });
    const first = run(source, "diff", "HEAD~2", "HEAD~1");
    expect((await resolvePatchBacking(git, first, source)).kind).toBe(
      "checkout"
    );
    expect(await readPatchBackedFile(git, source, first, "b.ts")).toEqual(
      nothing
    );
  });

  test("a symlink that becomes a file is read as that file, beside a copy made in the same commit", async () => {
    const { source } = repoWithPatch({ "a.txt": numbered(30) }, (dir) => {
      symlinkSync("a.txt", join(dir, "b"));
    });
    run(source, "commit", "-qam", "link");
    const root = join(tempDir(), "clone");
    run(source, "clone", "-q", "--no-local", source, root);
    rmSync(join(source, "b"));
    write(source, {
      "a.txt": numbered(30, { 4: "CHANGED" }),
      b: "a file now\n",
      "c.txt": numbered(30),
    });
    run(source, "add", "-A");
    const patch = run(source, "diff", "--cached", "-C");
    expect(patch).toContain("deleted file mode 120000");
    expect(patch).toContain("copy from a.txt");
    expect((await resolvePatchBacking(git, patch, root)).kind).toBe("checkout");
    expect(
      (await readPatchBackedFile(git, root, patch, "c.txt")).newContent
    ).toBeNull();
    expect((await readPatchBackedFile(git, root, patch, "b")).newContent).toBe(
      "a file now\n"
    );
  });

  test("a file over the 5 MiB limit is not read, though the patch spells it out", async () => {
    const limit = 5 * 1024 * 1024;
    const { root, patch } = repoWithPatch({ "a.ts": "a\n" }, (dir) => {
      write(dir, {
        "at.ts": `${"x".repeat(limit - 1)}\n`,
        "over.ts": `${"y".repeat(limit)}\n`,
      });
    });
    expect(
      (await readPatchBackedFile(git, root, patch, "at.ts")).newContent?.length
    ).toBe(limit);
    expect(await readPatchBackedFile(git, root, patch, "over.ts")).toEqual({
      oldContent: null,
      newContent: null,
    });
  });

  test("an unchanged path never leaves the repository", async () => {
    const { root, patch } = fixture();
    const outside = tempDir();
    write(outside, { "secret.ts": "secret\n" });
    symlinkSync(join(outside, "secret.ts"), join(root, "link.ts"));
    symlinkSync(outside, join(root, "linked-folder"));
    for (const path of [
      "link.ts",
      "linked-folder/secret.ts",
      `../${outside.split("/").at(-1)}/secret.ts`,
      join(outside, "secret.ts"),
      "absent.ts",
    ]) {
      expect({
        path,
        file: await readPatchBackedFile(git, root, patch, path),
      }).toEqual({ path, file: { oldContent: null, newContent: null } });
    }
  });

  test.skipIf(process.platform === "win32")(
    "a folder next to the repository whose name holds a backslash is not inside it",
    async () => {
      const { root, patch } = fixture();
      write(`${root}\\sibling`, { "secret.ts": "secret\n" });
      symlinkSync(`${root}\\sibling`, join(root, "linked-folder"));
      expect(
        await readPatchBackedFile(git, root, patch, "linked-folder/secret.ts")
      ).toEqual({ oldContent: null, newContent: null });
    }
  );
});

describe("applying a file's hunks", () => {
  const cases: [string, string, string][] = [
    [
      "edits far apart",
      numbered(60),
      numbered(60, { 2: "two", 30: "thirty\nmore", 58: "end" }),
    ],
    ["insertion at the top", numbered(5), `first\n${numbered(5)}`],
    ["deletion at the end", numbered(9), numbered(7)],
    ["a file created", "", "a\nb\n"],
    ["a file emptied", "a\nb\n", ""],
    ["losing the final newline", "a\nb\n", "a\nc"],
    ["gaining the final newline", "a\nb", "a\nb\n"],
    ["never having one", "a\nb\nc", "A\nb\nc"],
    ["an append after no final newline", "a", "a\nb"],
    [
      "CRLF and lines that look like markers",
      "--- x\r\n+++ y\r\n-z\r\n",
      "--- x\r\n+++ Y\r\n-z\r\n",
    ],
  ];
  for (const context of [3, 0]) {
    for (const [name, before, after] of cases) {
      test(`${name} (-U${context})`, () => {
        const dir = tempDir();
        write(dir, { before, after });
        const patch = run(
          dir,
          "diff",
          "--no-index",
          `-U${context}`,
          "before",
          "after"
        );
        expect(
          applyPatchHunks(before.split("\n"), parsePatchHunks(patch))?.join(
            "\n"
          )
        ).toBe(after);
      });
    }
  }

  test("refuses positions the file does not have, before copying anything", () => {
    const refused: Record<string, string> = {
      "an insertion far past the end": "@@ -1000000,0 +1000001 @@\n+x\n",
      "an insertion one line past the end": "@@ -3,0 +4 @@\n+x\n",
      "a number too large to count with":
        "@@ -99999999999999999999,0 +99999999999999999999 @@\n+x\n",
      "hunks out of order": "@@ -2 +2 @@\n-b\n+B\n@@ -1 +1 @@\n-a\n+A\n",
      "hunks that overlap":
        "@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -2 +2 @@\n-b\n+B\n",
      "a new position that does not add up": "@@ -2 +7 @@\n-b\n+B\n",
      "fewer lines than announced": "@@ -1,2 +1,2 @@\n-a\n+A\n",
    };
    for (const [name, patch] of Object.entries(refused)) {
      expect({
        name,
        applied: applyPatchHunks(["a", "b", ""], parsePatchHunks(patch)),
      }).toEqual({ name, applied: null });
    }
    expect(
      applyPatchHunks(["a", "b", ""], parsePatchHunks("@@ -2,0 +3 @@\n+x\n"))
    ).toEqual(["a", "b", "x", ""]);
  });

  test("refuses a file the hunks do not fit, and ignores a mail signature after them", () => {
    const patch = "@@ -1,2 +1,2 @@\n a\n-b\n+c\n-- \n2.43.0\n";
    expect(applyPatchHunks(["a", "x", ""], parsePatchHunks(patch))).toBeNull();
    expect(applyPatchHunks(["a", "b", ""], parsePatchHunks(patch))).toEqual([
      "a",
      "c",
      "",
    ]);
  });
});
