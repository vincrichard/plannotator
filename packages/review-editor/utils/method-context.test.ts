import { describe, expect, test } from "bun:test";

import { processFile, getSingularPatch } from "@pierre/diffs";
import { createTwoFilesPatch } from "diff";

import { must } from "../testing/helpers";
import {
  changedMethods,
  excerptWithSource,
  extendFocusedPatch,
  methodExpansions,
} from "./method-context";

const fixture = (old: string, next: string, name = "methods.py") => {
  const patch = createTwoFilesPatch(name, name, old, next);
  const diff = processFile(patch, {
    oldFile: { name, contents: old },
    newFile: { name, contents: next },
  });
  if (!diff) {
    throw new Error("Expected a diff");
  }
  return { patch, diff };
};
const body = `class C:\n    def run(self):\n${Array.from(
  { length: 140 },
  (_, i) => `        v${i} = ${i}\n`
).join("")}        return v139\n\ndef other():\n    return 1\n`;

describe("method expansion", () => {
  test("Go receiver methods expand all changed hunks using each snapshot side", () => {
    const old = `package example\nfunc (s *Server) Run() {\n${Array.from(
      { length: 140 },
      (_, i) => `  println(${i})\n`
    ).join("")}}\n\nfunc other() {}\n`;
    const { diff } = fixture(
      old,
      old
        .replace("println(20)", 'println(200)\n  println("added")')
        .replace("println(100)", "println(1000)"),
      "server.go"
    );
    for (const [side, end] of [
      ["deletions", 143],
      ["additions", 144],
    ] as const) {
      const methods = changedMethods(diff, side);
      expect(methods).toEqual([
        { name: "Server.Run", start: 2, end, hunkIndex: 0, side },
      ]);
      expect(methodExpansions(diff, side, must(methods[0]))).toEqual([
        { index: 0, direction: "down", count: 17 },
        { index: 1, direction: "both", count: 71 },
        { index: 2, direction: "up", count: 36 },
      ]);
    }
  });
  test("one control for the first change spans the signature, interior gap and trailing body", () => {
    const { diff } = fixture(
      body,
      body.replace("v20 = 20", "v20 = 200").replace("v100 = 100", "v100 = 1000")
    );
    const methods = changedMethods(diff, "additions");
    expect(methods).toEqual([
      { name: "C.run", start: 2, end: 143, hunkIndex: 0, side: "additions" },
    ]);
    expect(methodExpansions(diff, "additions", must(methods[0]))).toEqual([
      { index: 0, direction: "down", count: 17 },
      { index: 1, direction: "both", count: 71 },
      { index: 2, direction: "up", count: 36 },
    ]);
  });
  test("old and new coordinates differ after insertions without losing the old method context", () => {
    const next = body
      .replace("v20 = 20", "v20 = 200\n        inserted = 1")
      .replace("v100 = 100", "v100 = 1000");
    const { diff } = fixture(body, next);
    const delMethod = must(changedMethods(diff, "deletions")[0]);
    const addMethod = must(changedMethods(diff, "additions")[0]);
    expect(delMethod.end).toBe(143);
    expect(addMethod.end).toBe(144);
    expect(methodExpansions(diff, "deletions", delMethod).at(-1)?.count).toBe(
      36
    );
    expect(methodExpansions(diff, "additions", addMethod).at(-1)?.count).toBe(
      36
    );
  });
  test("deletion-only changes retain the old method and its snapshot boundaries", () => {
    const { diff } = fixture(body, body.replace("        v20 = 20\n", ""));
    expect(changedMethods(diff, "additions")).toEqual([]);
    expect(changedMethods(diff, "deletions")).toEqual([
      { name: "C.run", start: 2, end: 143, hunkIndex: 0, side: "deletions" },
    ]);
  });
  test("a nested change belongs to its innermost function", () => {
    const old =
      "def outer():\n    def inner():\n        return 1\n    return inner()\n";
    const { diff } = fixture(old, old.replace("return 1", "return 2"));
    expect(
      changedMethods(diff, "additions").map((method) => method.name)
    ).toEqual(["outer.inner"]);
  });
  test("partial diffs and module-level changes do not claim a full method", () => {
    const { patch, diff } = fixture(body, `${body}module_value = 1\n`);
    expect(changedMethods(getSingularPatch(patch), "additions")).toEqual([]);
    expect(changedMethods(diff, "additions")).toEqual([]);
  });
});

test("unchanged guide excerpts can find their containing method without changing ordinary diff controls", () => {
  const contents = "package example\nfunc handle() {\n  run()\n}\n";
  const diff = must(
    processFile(
      "diff --git a/main.go b/main.go\n--- a/main.go\n+++ b/main.go\n@@ -3,1 +3,1 @@\n   run()\n",
      {
        oldFile: { name: "main.go", contents },
        newFile: { name: "main.go", contents },
      }
    )
  );
  expect(changedMethods(diff, "additions")).toEqual([]);
  expect(changedMethods(diff, "additions", true)).toEqual([
    { name: "handle", start: 2, end: 4, hunkIndex: 0, side: "additions" },
  ]);
});

test("a focused excerpt grows up to its method without pulling in the rest of the file", () => {
  const next = body
    .replace("v20 = 20", "v20 = 200")
    .replace("v100 = 100", "v100 = 1000")
    .replace("return 1", "return 2");
  const { diff } = fixture(body, next);
  const excerpt =
    "--- a/methods.py\n+++ b/methods.py\n@@ -102,3 +102,3 @@\n         v99 = 99\n-        v100 = 100\n+        v100 = 1000\n         v101 = 101\n";
  const grown = extendFocusedPatch(excerpt, getSingularPatch(excerpt), diff, {
    side: "additions",
    start: 2,
    end: 101,
  });
  const lines = grown.patch.split("\n");
  expect(lines.filter((line) => line.startsWith("@@"))).toEqual([
    "@@ -2,103 +2,103 @@",
  ]);
  expect(lines).toContain("     def run(self):");
  expect(lines).toContain("-        v20 = 20");
  expect(lines).toContain("+        v20 = 200");
  expect(lines).toContain("+        v100 = 1000");
  expect(grown.patch).not.toContain("return 2");
  expect([grown.additions, grown.deletions]).toEqual([2, 2]);
  const reparsed = processFile(grown.patch, {
    oldFile: { name: "methods.py", contents: body },
    newFile: { name: "methods.py", contents: next },
  });
  expect(reparsed?.hunks[0]?.additionStart).toBe(2);
});

test("growing into a modification keeps both its removed and added lines", () => {
  const next = body
    .replace("v20 = 20", "v20 = 200")
    .replace("v100 = 100", "v100 = 1000");
  const { diff } = fixture(body, next);
  const excerpt =
    "--- a/methods.py\n+++ b/methods.py\n@@ -102,3 +102,3 @@\n         v99 = 99\n-        v100 = 100\n+        v100 = 1000\n         v101 = 101\n";
  // New line 23 is the added half of the v20 change; its removed half must come along.
  const grown = extendFocusedPatch(excerpt, getSingularPatch(excerpt), diff, {
    side: "additions",
    start: 23,
    end: 101,
  });
  const lines = grown.patch.split("\n");
  expect(lines).toContain("-        v20 = 20");
  expect(lines).toContain("+        v20 = 200");
  expect(lines.filter((line) => line.startsWith("@@"))).toEqual([
    "@@ -23,82 +23,82 @@",
  ]);
});

test("growing inside an added file shows only the requested lines, not the whole file", () => {
  const next = Array.from({ length: 60 }, (_, i) => `row${i}\n`).join("");
  const { diff } = fixture("", next, "added.txt");
  const excerpt = `--- a/added.txt\n+++ b/added.txt\n@@ -0,0 +31,10 @@\n${Array.from(
    { length: 10 },
    (_, i) => `+row${30 + i}`
  ).join("\n")}\n`;
  const grown = extendFocusedPatch(excerpt, getSingularPatch(excerpt), diff, {
    side: "additions",
    start: 21,
    end: 30,
  });
  expect(
    grown.patch.split("\n").filter((line) => line.startsWith("@@"))
  ).toEqual(["@@ -0,0 +21,20 @@"]);
  expect([grown.additions, grown.deletions]).toEqual([20, 0]);
});

describe("excerpt highlighting source", () => {
  test("a cropped excerpt keeps its rows but carries its source up to the excerpt end", () => {
    const old = `def judge():\n    """Judge.\n\n    Spread across the level's lessons.\n    """\n    old = 1\n    return old\n${"# tail\n".repeat(
      5
    )}`;
    const next = old.replace("old = 1", "old = 2");
    const excerpt =
      '--- a/doc.py\n+++ b/doc.py\n@@ -4,4 +4,4 @@\n     Spread across the level\'s lessons.\n     """\n-    old = 1\n+    old = 2\n     return old\n';
    const diff = must(
      excerptWithSource(
        excerpt,
        { name: "doc.py", contents: old },
        { name: "doc.py", contents: next }
      )
    );
    expect(diff.isPartial).toBe(false);
    expect(diff.additionLines.join("")).toBe(
      `${next.split("\n").slice(0, 7).join("\n")}\n`
    );
    expect(diff.deletionLines).toHaveLength(7);
    expect(
      diff.hunks.map((hunk) => [
        hunk.deletionStart,
        hunk.deletionCount,
        hunk.additionStart,
        hunk.additionCount,
      ])
    ).toEqual([[4, 4, 4, 4]]);
  });

  test("an excerpt below a change it leaves out keeps its own highlighting", () => {
    // Line 2 was added above the excerpt, so old line 12 is new line 13. Pierre takes everything outside the
    // excerpt's hunks as unchanged and would pair the two sides one line out of step: the renderer then throws
    // "deletionLine and additionLine are null" and the highlighter "Invalid decoration position".
    const old = `first = 1\n${"# filler\n".repeat(10)}old = 1\nreturn old\n`;
    const next = old
      .replace("first = 1\n", "first = 1\nadded = 0\n")
      .replace("old = 1", "old = 2");
    const excerpt =
      "--- a/shift.py\n+++ b/shift.py\n@@ -11,3 +12,3 @@\n # filler\n-old = 1\n+old = 2\n return old\n";
    expect(
      excerptWithSource(
        excerpt,
        { name: "shift.py", contents: old },
        { name: "shift.py", contents: next }
      )
    ).toBeUndefined();
    // Two hunks with a left-out change between them are out of step in the same way.
    const split =
      "--- a/shift.py\n+++ b/shift.py\n@@ -1,1 +1,1 @@\n first = 1\n@@ -12,2 +13,2 @@\n-old = 1\n+old = 2\n return old\n";
    expect(
      excerptWithSource(
        split,
        { name: "shift.py", contents: old },
        { name: "shift.py", contents: next }
      )
    ).toBeUndefined();
  });
});

test("a small guide block deep in a file keeps its own patch instead of building two large prefix trees", () => {
  const prefix = "pass\n".repeat(6000);
  const patch =
    "--- a/deep.py\n+++ b/deep.py\n@@ -6001 +6001 @@\n-old()\n+new()\n";
  const source = (call: string) => ({
    name: "deep.py",
    contents: `${prefix + call}\n`,
  });
  expect(
    excerptWithSource(patch, source("old()"), source("new()"))
  ).toBeUndefined();
  expect(getSingularPatch(patch).additionLines).toEqual(["new()\n"]);
});
