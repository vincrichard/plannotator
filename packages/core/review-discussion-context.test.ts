import { expect, test } from "bun:test";

import { parsePatchHunks, trimFilePatch } from "./patch-hunks";
import {
  patchAroundAnchor,
  selectedDiffContext,
  selectedFileContext,
} from "./review-discussion-context";

const patch =
  "diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -10,3 +20,3 @@\n before\n-old call\n+new call\n after\n@@ -100 +200 @@\n-unrelated old\n+unrelated new\n";
for (const side of ["old", "new"] as const) {
  test(`selected ${side} code includes source coordinates and nearby replacement only`, () => {
    const line = side === "old" ? 11 : 21;
    const result = selectedDiffContext(patch, {
      filePath: "new.ts",
      side,
      lineStart: line,
      lineEnd: line,
    });
    expect(result).toContain("11 - | -old call");
    expect(result).toContain("- 21 | +new call");
    expect(result).not.toContain("unrelated");
  });
}

test("a late selection in a 900-line addition stays small and includes the selected line", () => {
  const largePatch = `@@ -0,0 +1,900 @@\n${Array.from(
    { length: 900 },
    (_, i) => `+line ${i + 1}`
  ).join("\n")}`;
  const anchor = {
    filePath: "large.ts",
    side: "new" as const,
    lineStart: 800,
    lineEnd: 800,
  };
  const result = selectedDiffContext(largePatch, anchor);
  expect(result).toContain("- 800 | +line 800");
  expect(result).not.toContain("+line 1\n");
  expect(result.length).toBeLessThan(300);
  const broad = selectedDiffContext(largePatch, {
    ...anchor,
    lineStart: 1,
    lineEnd: 900,
  });
  expect(broad).toContain("shortened");
  expect(broad.split("\n").length).toBeLessThanOrEqual(82);
});

test("lines of a whole file keep their numbers and neighbours, within a limit", () => {
  const file = Array.from({ length: 200 }, (_, i) => `row ${i + 1}`).join("\n");
  expect(
    selectedFileContext(file, { lineStart: 17, lineEnd: 17 }).split("\n")
  ).toEqual([
    "line | reviewed file",
    ...[14, 15, 16, 17, 18, 19, 20].map((line) => `${line} | row ${line}`),
  ]);
  expect(
    selectedFileContext(file, { lineStart: 1, lineEnd: 200 }).split("\n")
  ).toHaveLength(82);
  expect(
    selectedFileContext("x".repeat(50_000), { lineStart: 1, lineEnd: 1 }).length
  ).toBeLessThan(8200);
  expect(selectedFileContext(file, { lineStart: 300, lineEnd: 300 })).toBe("");
});

const diff =
  "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n context\n-old();\n+changed();\n";
const id = "a".repeat(40);
const followedBy = {
  "the next commit of git log -p": `\ncommit ${id}\nAuthor: A <a@example.org>\n\n    Not code\n\n    @@ -3 +3 @@\n    +Not code\n\n`,
  "a mail signature and the next mail": `-- \n2.43.0\n\n\nFrom ${id} Mon Sep 17 00:00:00 2001\nSubject: Not code\n\n- Not code\n@@ -3 +3 @@\n-Not code\n+Not code\n---\n b.ts | 2 +-\n\n`,
};
for (const [name, rest] of Object.entries(followedBy)) {
  test(`a file's diff ends before ${name}`, () => {
    for (const side of ["old", "new"] as const) {
      const anchor = { filePath: "a.ts", side, lineStart: 2, lineEnd: 2 };
      expect(selectedDiffContext(diff + rest, anchor)).toBe(
        "old new | diff\n1 1 |  context\n2 - | -old();\n- 2 | +changed();"
      );
      expect(
        selectedDiffContext(diff + rest, {
          ...anchor,
          lineStart: 3,
          lineEnd: 3,
        })
      ).toBe("");
    }
    expect(parsePatchHunks(diff + rest)).toHaveLength(1);
    expect(trimFilePatch(diff + rest)).toBe(diff.trimEnd());
    const noNewline = `${diff}\\ No newline at end of file\n`;
    expect(trimFilePatch(noNewline + rest)).toBe(noNewline.trimEnd());
    const moved =
      "diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n";
    expect(trimFilePatch(moved + rest).trimEnd()).toBe(moved.trimEnd());
  });
}

test("a long patch is cut around the line asked about, not around text that looks like it", () => {
  const long = `@@ -1,2 +1,2 @@\n-- 1\n+- one\n two\n@@ -50,900 +50,900 @@\n${Array.from(
    { length: 900 },
    (_, i) => ` row ${i + 50}`
  ).join("\n")}`;
  const excerpt = patchAroundAnchor(long, { side: "new", lineStart: 500 }, 400);
  expect(excerpt).toContain(" row 500\n");
  expect(excerpt.length).toBeLessThan(500);
});
