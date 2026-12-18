/** Which file of a patch a path means: shared by the server's search and the browser's preview. */
import { describe, expect, test } from "bun:test";
import { parseDiffToFiles, patchFileOwners, splitPatchDiffs } from "./diff-files";

const edit = (path: string, text: string) => `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${text}\n`;
const move = (verb: "rename" | "copy", from: string, to: string) => `diff --git a/${from} b/${to}\nsimilarity index 100%\n${verb} from ${from}\n${verb} to ${to}\n`;
const drop = (path: string) => `diff --git a/${path} b/${path}\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/${path}\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n`;
const create = (path: string, text: string) => `diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..3333333\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${text}\n`;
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
    expect(owned(move("rename", "a.ts", "b.ts") + mail() + create("a.ts", "again"))).toEqual({ "a.ts": "a.ts again", "b.ts": "b.ts renamed" });
    // Within one diff both files are named after the same starting version, whatever their order.
    expect(owned(move("rename", "a.ts", "b.ts") + move("rename", "b.ts", "a.ts"))).toEqual({ "a.ts": "a.ts renamed", "b.ts": "b.ts renamed" });
  });

  test("a file added where a deleted one was does not take over the names that one had", () => {
    const log = `\ncommit ${"b".repeat(40)}\nAuthor: A\n\n    message\n\n`;
    const commits = [move("rename", "old.ts", "a.ts"), drop("a.ts"), create("a.ts", "unrelated")];
    const expected = { "old.ts": "a.ts deleted", "a.ts": "a.ts unrelated" };
    expect(owned(commits.join(mail()))).toEqual(expected);
    expect(owned([...commits].reverse().join(log))).toEqual(expected);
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

  test("a name taken again after a rename says nothing about the order of the commits", () => {
    const at = (path: string, from: string, to: string, text: string) => edit(path, text).replace("1111111..2222222", `${from}..${to}`);
    const added = `diff --git a/old.ts b/old.ts\nnew file mode 100644\nindex 0000000..aaaaaaa\n--- /dev/null\n+++ b/old.ts\n@@ -0,0 +1 @@\n+restored\n`;
    const log = `\ncommit ${"b".repeat(40)}\nAuthor: A\n\n    message\n\n`;
    const commits = [at("old.ts", "aaaaaaa", "bbbbbbb", "changed"), move("rename", "old.ts", "new.ts"), added];
    const expected = { "old.ts": "old.ts restored", "new.ts": "new.ts renamed" };
    expect(owned(commits.join(mail()))).toEqual(expected);
    expect(owned([...commits].reverse().join(log))).toEqual(expected);
    // Through the rename, the versions still tell the order against the headers.
    const chain = [at("old.ts", "aaaaaaa", "bbbbbbb", "one"), move("rename", "old.ts", "new.ts"), at("new.ts", "bbbbbbb", "ccccccc", "two")];
    for (const header of [log, mail()]) {
      for (const order of [chain, [...chain].reverse()]) expect(owned(order.join(header))).toEqual({ "old.ts": "new.ts two", "new.ts": "new.ts two" });
    }
  });

  test("a name that a commit takes away or gives tells the order, with no version to go by", () => {
    const log = `\ncommit ${"b".repeat(40)}\nAuthor: A\n\n    message\n\n`;
    const moved = move("rename", "b.ts", "d.ts");
    for (const [name, commits, expected] of [
      ["edited, then moved", [edit("b.ts", "edited"), moved], { "b.ts": "d.ts renamed", "d.ts": "d.ts renamed" }],
      ["moved, then edited", [moved, edit("d.ts", "edited")], { "b.ts": "d.ts edited", "d.ts": "d.ts edited" }],
    ] as const) {
      // `git log -p`, with --reverse and without, and the same as mails.
      for (const header of [log, mail()]) for (const order of [commits, [...commits].reverse()]) {
        expect({ name, owned: owned(header + order.join(header)) }).toEqual({ name, owned: expected });
      }
    }
    // A copy takes nothing away: its source may have been edited before or after it.
    const copied = [edit("b.ts", "edited"), move("copy", "b.ts", "d.ts")];
    for (const order of [copied, [...copied].reverse()]) expect(splitPatchDiffs(parseDiffToFiles(order.join(log)))[0]![0]!.patch).toStartWith(order[1]!);
  });

  test("with nothing else to go by, the dates of `git log` tell --reverse", () => {
    const log = (day: string) => `\ncommit ${"b".repeat(40)}\nAuthor: A\nDate:   ${day} 10:00:00 2026 +0900\n\n    message\n\n`;
    const commits = [move("rename", "a.ts", "impl.ts"), create("a.ts", "brandNew"), edit("z.ts", "two")];
    const series = (order: string[], days: string[]) => owned(order.map((commit, i) => log(days[i]!) + commit).join(""));
    const right = { "a.ts": "a.ts brandNew", "impl.ts": "impl.ts renamed", "z.ts": "z.ts two" };
    expect(series(commits, ["Thu Jan 1", "Fri Jan 2", "Sat Jan 3"])).toEqual(right);
    const newestFirst = [...commits].reverse();
    for (const days of [["Sat Jan 3", "Fri Jan 2", "Thu Jan 1"], ["Thu Jan 1", "Thu Jan 1", "Thu Jan 1"], ["relative", "2 days ago", "3 days ago"]]) expect(series(newestFirst, days)).toEqual(right);
    // Mails are in order, whenever their commits were written.
    const dated = (day: string) => mail().replace("Subject:", `Date: ${day} 2026 10:00:00 +0900\nSubject:`);
    expect(owned(commits[0] + dated("Sat, 3 Jan") + commits[1] + dated("Fri, 2 Jan") + commits[2])).toEqual(right);
    // Also when the first mail's own date is there to compare, and the dates only go down.
    expect(owned([dated("Sun, 4 Jan"), dated("Sat, 3 Jan"), dated("Fri, 2 Jan")].map((header, i) => header + commits[i]).join(""))).toEqual(right);
  });

  test("versions that do not connect rule a direction out before the dates do, which a rebase can turn around", () => {
    const log = (day: string) => `commit ${"b".repeat(40)}\nAuthor: A\nDate:   ${day} 10:00:00 2026 +0000\n\n    message\n\n`;
    const moved = "diff --git a/a.ts b/impl.ts\nsimilarity index 90%\nrename from a.ts\nrename to impl.ts\nindex 7abad84..c518bc2 100644\n--- a/a.ts\n+++ b/impl.ts\n@@ -21 +21,2 @@\n   step19();\n+  extra();\n";
    const added = create("a.ts", "brandNew").replace("3333333", "5d0435f");
    const right = { "a.ts": "a.ts brandNew", "impl.ts": "impl.ts   extra();" };
    for (const [movedOn, addedOn] of [["Sat Jan 3", "Fri Jan 2"], ["Fri Jan 2", "Sat Jan 3"]] as const) {
      // `git log -p -M -2`, and the same with --reverse.
      expect(owned(`${log(addedOn)}${added}\n${log(movedOn)}${moved}`)).toEqual(right);
      expect(owned(`${log(movedOn)}${moved}\n${log(addedOn)}${added}`)).toEqual(right);
    }
    // Mails stay in order when one between them is missing, here an edit of the new file.
    expect(owned(added + mail() + moved)).toEqual({ "a.ts": "impl.ts   extra();", "impl.ts": "impl.ts   extra();" });
  });

  describe("the first commit's date counts, although it comes before any file", () => {
    const log = (day: string) => `commit ${"b".repeat(40)}\nAuthor: A\nDate:   ${day} 10:00:00 2026 +0900\n\n    message\n\n`;
    const moved = move("rename", "a.ts", "impl.ts");
    const added = create("a.ts", "brandNew");
    const right = { "a.ts": "a.ts brandNew", "impl.ts": "impl.ts renamed" };

    test("it alone can rule out --reverse", () => {
      expect(owned(`${log("Sat Jan 10")}${edit("z.ts", "two")}\n${log("Sat Jan 3")}${added}\n${log("Mon Jan 5")}${moved}`)).toEqual({ ...right, "z.ts": "z.ts two" });
    });

    test("two commits have two dates, whichever way they run", () => {
      expect(owned(`${log("Fri Jan 2")}${moved}\n${log("Sat Jan 3")}${added}`)).toEqual(right);
      expect(owned(`${log("Sat Jan 3")}${added}\n${log("Fri Jan 2")}${moved}`)).toEqual(right);
    });
  });

  test("every former name follows the file's later changes, in time that grows with the patch", () => {
    const count = 20_000;
    const names = Array.from({ length: count }, (_, i) => `f${i}.ts`);
    const round = (text: string) => names.map((name) => edit(name, text)).join("");
    // One file renamed over and over, then changed as often: each change speaks for all its names.
    const renames = Array.from({ length: 3_000 }, (_, i) => move("rename", `n${i}.ts`, `n${i + 1}.ts`)).join(mail());
    const edits = Array.from({ length: 3_000 }, (_, i) => edit("n3000.ts", `v${i}`)).join("");
    const files = parseDiffToFiles([round("one") + round("two"), renames, edits].join(mail()));
    const start = performance.now();
    const owners = patchFileOwners(files);
    const elapsed = performance.now() - start;
    expect(owners.size).toBe(count + 3_001);
    expect(owners.get("n0.ts")).toBe(files.at(-1)!);
    expect(owners.get("n2999.ts")).toBe(files.at(-1)!);
    expect(owners.get("f7.ts")).toBe(files[count + 7]!);
    // Going through every owner for each change takes many seconds.
    expect(elapsed).toBeLessThan(1_500);
  });

  test("a symlink that becomes a file is one diff, and the file has the name", () => {
    const files = parseDiffToFiles(edit("a.ts", "new") + drop("b.ts").replace("100644", "120000") + create("b.ts", "file") + move("copy", "a.ts", "c.ts"));
    expect(splitPatchDiffs(files)).toHaveLength(1);
    expect(patchFileOwners(files).get("b.ts")).toBe(files[2]!);
  });

  test("a commit message is not read as a file's header", () => {
    const renamed = edit("b.ts", "new").replace("diff --git a/b.ts", "diff --git a/a.ts").replace("--- a/b.ts", "--- a/a.ts");
    expect(owned(renamed + mail("copy from the old module") + edit("c.ts", "other"))["a.ts"]).toBe("b.ts new");
  });
});
