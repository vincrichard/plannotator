/** Which file of a patch a path means: shared by the server's search and the browser's preview. */
import { describe, expect, test } from "bun:test";
import { parseDiffToFiles, patchFileOwners, splitPatchDiffs } from "./diff-files";

const edit = (path: string, text: string) => `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${text}\n`;
const move = (verb: "rename" | "copy", from: string, to: string) => `diff --git a/${from} b/${to}\nsimilarity index 100%\n${verb} from ${from}\n${verb} to ${to}\n`;
const drop = (path: string) => `diff --git a/${path} b/${path}\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/${path}\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n`;
const mail = (body = "") => `-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: next\n\n${body}\n---\n`;

/** Every path the patch names, as "path: owning file, its last added line". */
const owned = (patch: string) => Object.fromEntries([...patchFileOwners(parseDiffToFiles(patch))]
  .map(([path, file]) => [path, `${file.path} ${/^\+(?!\+)(.*)$/m.exec(file.patch)?.[1] ?? file.status}`]).sort());

describe("patchFileOwners", () => {
  test("a renamed file owns its old name; a copy's source stays its own file", () => {
    expect(owned(move("rename", "a.ts", "b.ts"))).toEqual({ "a.ts": "b.ts renamed", "b.ts": "b.ts renamed" });
    expect(owned(move("copy", "a.ts", "b.ts"))).toEqual({ "b.ts": "b.ts renamed" });
    expect(owned(move("copy", "a.ts", "b.ts") + edit("a.ts", "new"))).toEqual({ "a.ts": "a.ts new", "b.ts": "b.ts renamed" });
  });

  test("the last commit to change a path owns it, under every name the file had", () => {
    expect(owned(edit("a.ts", "one") + mail() + edit("a.ts", "two"))).toEqual({ "a.ts": "a.ts two" });
    // Two diffs simply joined: one diff never names a file twice.
    expect(owned(edit("a.ts", "one") + edit("a.ts", "two"))).toEqual({ "a.ts": "a.ts two" });
    expect(owned(edit("a.ts", "one") + mail() + move("rename", "a.ts", "b.ts") + mail() + edit("b.ts", "three")))
      .toEqual({ "a.ts": "b.ts three", "b.ts": "b.ts three" });
    expect(owned(edit("a.ts", "one") + mail() + drop("a.ts"))).toEqual({ "a.ts": "a.ts deleted" });
  });

  test("a name given up and taken again belongs to the file that has it now", () => {
    expect(owned(move("rename", "a.ts", "b.ts") + mail() + edit("a.ts", "again"))).toEqual({ "a.ts": "a.ts again", "b.ts": "b.ts renamed" });
    // Within one diff both files are named after the same starting version, whatever their order.
    expect(owned(move("rename", "a.ts", "b.ts") + move("rename", "b.ts", "a.ts"))).toEqual({ "a.ts": "a.ts renamed", "b.ts": "b.ts renamed" });
  });

  describe("newest commit first", () => {
    const version = (path: string, from: string, to: string, text: string) => edit(path, text).replace("1111111..2222222", `${from}..${to}`);
    const log = `\ncommit ${"b".repeat(40)}\nAuthor: A\n\n    message\n\n`;
    const newest = version("a.ts", "bbbbbbb", "ccccccc", "two");
    const oldest = version("a.ts", "aaaaaaa", "bbbbbbb", "one");

    test("the versions tell the order, whatever the commits' headers look like", () => {
      for (const header of [log, mail(), ""]) {
        expect({ header, owned: owned(newest + header + oldest) }).toEqual({ header, owned: { "a.ts": "a.ts two" } });
        expect({ header, owned: owned(oldest + header + newest) }).toEqual({ header, owned: { "a.ts": "a.ts two" } });
      }
    });

    test("with no version to go by, or one that fits both ways, it is git log's order", () => {
      const moves = [move("rename", "b.ts", "c.ts"), move("rename", "a.ts", "b.ts")] as const;
      const chained = { "a.ts": "c.ts renamed", "b.ts": "c.ts renamed", "c.ts": "c.ts renamed" };
      expect(owned(moves[0] + log + moves[1])).toEqual(chained);
      expect(owned(moves[1] + mail() + moves[0])).toEqual(chained);
      const revert = version("a.ts", "bbbbbbb", "aaaaaaa", "reverted");
      expect(owned(revert + log + oldest)).toEqual({ "a.ts": "a.ts reverted" });
      expect(owned(oldest + mail() + revert)).toEqual({ "a.ts": "a.ts reverted" });
    });
  });

  test("a symlink that becomes a file is one diff, and the file has the name", () => {
    const created = `diff --git a/b.ts b/b.ts\nnew file mode 100644\nindex 0000000..3333333\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+file\n`;
    const files = parseDiffToFiles(edit("a.ts", "new") + drop("b.ts").replace("100644", "120000") + created + move("copy", "a.ts", "c.ts"));
    expect(splitPatchDiffs(files)).toHaveLength(1);
    expect(patchFileOwners(files).get("b.ts")).toBe(files[2]!);
  });

  test("a commit message is not read as a file's header", () => {
    const renamed = edit("b.ts", "new").replace("diff --git a/b.ts", "diff --git a/a.ts").replace("--- a/b.ts", "--- a/a.ts");
    expect(owned(renamed + mail("copy from the old module") + edit("c.ts", "other"))["a.ts"]).toBe("b.ts new");
  });
});
