/** Telling apart the diffs several commits of one patch make of a file. */
import { describe, expect, test } from "bun:test";

import { getSingularPatch } from "@pierre/diffs";
import { parseDiffToFiles } from "@plannotator/shared/diff-files";
import { displayPatch } from "@plannotator/shared/patch-hunks";

import { findReviewDiffPanelFile } from "../dock/review-panel-types";
import { must } from "../testing/helpers";
import { annotationRange } from "./annotation-range";
import { readPatchLines } from "./code-annotation-anchor";
import { isContentConsistentWithPatch } from "./patch-consistency";
import { fileNamed, fileOccurrences, isOnDiff } from "./patch-files";
import { extractLinesFromPatch, isLineRangeInPatch } from "./patch-parser";
import { buildSearchIndex } from "./review-search";

const change = (path: string, text: string) =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${text}\n`;
const mail = `-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nFrom: T <t@example.invalid>\nSubject: next\n\n---\n 1 file changed\n\n`;
const log = `\ncommit ${"b".repeat(40)}\nAuthor: T\n\n    next\n\n`;

describe("displayPatch", () => {
  test("hands Pierre one patch, whatever follows the file", () => {
    expect(() => getSingularPatch(change("a.ts", "new") + mail)).toThrow();
    const alone = getSingularPatch(change("a.ts", "new"));
    for (const after of [mail, log]) {
      expect(
        getSingularPatch(displayPatch(change("a.ts", "new") + after))
      ).toEqual(alone);
    }
    const moved =
      "diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n";
    expect(displayPatch(moved + mail)).toBe(moved);
  });

  test("keeps blank lines and spaces at the end of the last hunk", () => {
    for (const end of [" kept\n \n", " \n \n", "+trailing   \n"]) {
      const count = end.split("\n").length - 1;
      const patch = `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,${end.startsWith("+") ? 1 : count + 1} +1,${count + 1} @@\n-old\n+new\n${end}`;
      for (const after of [mail, log]) {
        expect(displayPatch(patch + after)).toBe(patch);
      }
    }
  });

  test("puts back the space git leaves out of empty context lines, so every row is drawn", () => {
    const full = `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,5 +1,5 @@\n-old\n+new\n \n marker();\n \n \n`;
    const stripped = full.replaceAll(/^ $/gmu, "");
    expect(stripped).not.toBe(full);
    for (const after of ["", mail, log]) {
      expect(displayPatch(stripped + after)).toBe(full);
      expect(getSingularPatch(displayPatch(stripped + after))).toEqual(
        getSingularPatch(full)
      );
    }
    expect(readPatchLines(stripped, "new", 2, 5)).toBe("\nmarker();\n\n");
    expect(extractLinesFromPatch(stripped, 3, 3, "old")).toBe("marker();");
    expect(
      buildSearchIndex([
        { path: "a.ts", patch: stripped, additions: 1, deletions: 1 },
      ]).find((line) => line.text === "marker();")
    ).toMatchObject({ side: "context", lineNumber: 3, altLineNumber: 3 });
  });

  test("leaves an ordinary patch alone, a deleted line that looks like a signature included", () => {
    for (const patch of [
      change("a.ts", "new"),
      change("a.ts", "new").replace("-old", "-- "),
    ]) {
      expect(displayPatch(patch)).toBe(patch);
    }
  });
});

test("each diff of a file changed by several commits has its place; other files need none", () => {
  const files = parseDiffToFiles(
    change("a.ts", "one") +
      mail +
      change("b.ts", "other") +
      change("a.ts", "two")
  );
  expect([...fileOccurrences(files)]).toEqual([
    [must(files[0]), 0],
    [must(files[2]), 1],
  ]);
  expect(isOnDiff({ fileOccurrence: 1 }, 1)).toBe(true);
  expect(isOnDiff({ fileOccurrence: 1 }, 0)).toBe(false);
  for (const [comment, card] of [
    [undefined, 0],
    [1, undefined],
  ] as const) {
    expect(
      isOnDiff(comment === undefined ? {} : { fileOccurrence: comment }, card)
    ).toBe(true);
  }
  // The diff panel opens the one its params name, and the first when they name none or one that is gone.
  for (const [fileOccurrence, index] of [
    [undefined, 0],
    [0, 0],
    [1, 2],
    [5, 0],
  ] as const) {
    expect(
      findReviewDiffPanelFile(files, {
        filePath: "a.ts",
        ...(fileOccurrence === undefined ? {} : { fileOccurrence }),
      })
    ).toBe(files[index]);
  }
  expect(findReviewDiffPanelFile(files, { filePath: "c.ts" })).toBeUndefined();
});

test("a path leads to its own file before one that used to have the name", () => {
  const moved =
    "diff --git a/a.ts b/moved.ts\nsimilarity index 100%\nrename from a.ts\nrename to moved.ts\n";
  const files = parseDiffToFiles(
    moved + mail + change("a.ts", "one") + mail + change("a.ts", "two")
  );
  expect(files.map((file) => file.path)).toEqual(["moved.ts", "a.ts", "a.ts"]);
  expect(
    [undefined, 0, 1].map((occurrence) =>
      files.indexOf(must(fileNamed(files, "a.ts", occurrence)))
    )
  ).toEqual([1, 1, 2]);
  expect(fileNamed(files, "moved.ts")).toBe(files[0]);
  expect(fileNamed(files.slice(0, 1), "a.ts")).toBe(files[0]);
  expect(fileNamed(files, "gone.ts")).toBeUndefined();
});

describe("a hunk quoted in the next commit's message", () => {
  const patch = `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old();\n+work();\n keep();\n`;
  const quoted =
    "--- a/example.ts\n+++ b/example.ts\n@@ -1,12 +1,14 @@\n-old();\n+quoted();\n+quoted();\n+quoted();\n";
  for (const [name, after] of [
    ["mail", `${mail}${quoted}`],
    ["log", `${log}${quoted}`],
  ] as const) {
    test(`is no code of the file before it: ${name}`, () => {
      const file = patch + after;
      for (const side of ["old", "new"] as const) {
        expect(extractLinesFromPatch(file, 1, 12, side)).toBe(
          extractLinesFromPatch(patch, 1, 12, side)
        );
      }
      expect(extractLinesFromPatch(file, 1, 2, "new")).toBe("work();\nkeep();");
      expect(isLineRangeInPatch(file, 1, 2, "new")).toBe(true);
      expect(isLineRangeInPatch(file, 1, 12, "new")).toBe(false);
      expect(readPatchLines(file, "new", 1, 2)).toBe("work();\nkeep();");
      expect(readPatchLines(file, "new", 3, 3)).toBeNull();
      const mixed = {
        start: 1,
        side: "deletions",
        end: 2,
        endSide: "additions",
      } as const;
      expect(annotationRange(file, mixed)).toEqual(
        annotationRange(patch, mixed)
      );
      expect(
        buildSearchIndex([
          { path: "a.ts", patch: file, additions: 1, deletions: 1 },
        ]).map((line) => line.text)
      ).toEqual(["old();", "work();", "keep();"]);
      expect(
        isContentConsistentWithPatch(
          file,
          "old();\nkeep();\n",
          "work();\nkeep();\n"
        )
      ).toBe(true);
    });
  }

  test("a removed line that starts with dashes is still code", () => {
    expect(
      extractLinesFromPatch(
        "@@ -1,2 +1,2 @@\n--- note\n+++ note\n keep\n",
        1,
        2,
        "old"
      )
    ).toBe("-- note\nkeep");
  });
});
