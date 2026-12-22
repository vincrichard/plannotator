import { describe, expect, test } from "bun:test";

import { getSingularPatch } from "@pierre/diffs";
import { parseDiffToFiles } from "@plannotator/shared/diff-files";
import {
  describePatchFiles,
  shownLines,
} from "@plannotator/shared/patch-sections";
import { quoteSourceLine } from "@plannotator/shared/source-line";

import { must } from "../testing/helpers";
import { readPatchLines } from "./code-annotation-anchor";
import {
  patchPreviewFile,
  referenceLineInSnapshot,
  unchangedReferenceFile,
} from "./reference-preview";

test("a long line is found past another that reads like its shortened quote", () => {
  const line = `// ${"a".repeat(197)} work()`;
  const { snippet, lineHash } = quoteSourceLine(line);
  expect(
    referenceLineInSnapshot(`${snippet}\n${line}`, 1, snippet, lineHash)
  ).toBe(2);
});

const preview = (patch: string, path = "a.ts") => {
  const owner = must(
    describePatchFiles(parseDiffToFiles(patch)).owners.get(path)
  );
  return { owner, file: patchPreviewFile(owner) };
};

const section = (hunks: string, header = "--- a/a.ts\n+++ b/a.ts\n") =>
  `diff --git a/a.ts b/a.ts\n${header}${hunks}`;

describe("a file changed by several commits of a patch", () => {
  test.each([
    [
      "apart from the last change",
      "@@ -2 +2 @@\n-x\n+def\n",
      "@@ -17 +17 @@\n-use 22\n+use 23\n",
      ["@@ -2,1 +2,1 @@", " def", "@@ -17,1 +17,1 @@", "-use 22", "+use 23"],
    ],
    [
      "next to it, moved by it",
      "@@ -2,3 +2,3 @@\n-x\n+def\n b\n c\n",
      "@@ -1,0 +2,2 @@\n+one\n+two\n@@ -3 +4,0 @@\n-b\n",
      ["@@ -2,3 +2,4 @@", "+one", "+two", " def", "-b", " c"],
    ],
    [
      "with nothing left of the earlier change",
      "@@ -2 +2 @@\n-x\n+def\n",
      "@@ -2 +2 @@\n-def\n+other\n",
      ["@@ -2 +2 @@", "-def", "+other"],
    ],
  ])(
    "shows every line the patch search offers: %s",
    (_name, first, second, rows) => {
      const { owner, file } = preview(section(first) + section(second));
      expect(file.patch.trimEnd().split("\n").slice(3)).toEqual(rows);
      expect(getSingularPatch(file.patch).hunks).toHaveLength(
        rows.filter((row) => row.startsWith("@@")).length
      );
      for (const { start, lines } of shownLines(owner)) {
        expect(
          readPatchLines(file.patch, "new", start, start + lines.length - 1)
        ).toBe(lines.join("\n"));
      }
    }
  );

  test("a file only moved by the last commit still shows what the one before wrote", () => {
    const moved =
      "diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n-- \n2.43.0\n\n";
    const { file } = preview(
      `${section("@@ -2 +2 @@\n-x\n+def\n")}-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: move\n\n${moved}`,
      "b.ts"
    );
    expect(file).toMatchObject({ path: "b.ts", oldPath: "a.ts" });
    expect(parseDiffToFiles(file.patch)[0]).toMatchObject({
      path: "b.ts",
      oldPath: "a.ts",
      status: "renamed",
    });
    expect(getSingularPatch(file.patch).hunks).toHaveLength(1);
    expect(readPatchLines(file.patch, "new", 2, 2)).toBe("def");
  });
});

test("a hunk quoted in the next commit's message is no line of the file before it", () => {
  const change =
    "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -2 +2 @@\n-old();\n+work();\n";
  const next = `-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: next\n\n@@ -2 +2 @@\n-old();\n+quoted();\n---\n`;
  const file = patchPreviewFile(
    must(describePatchFiles(parseDiffToFiles(change + next)).owners.get("a.ts"))
  );
  expect(file.patch).toBe(change);
  expect(readPatchLines(file.patch, "new", 2, 2)).toBe("work();");
});

describe("unchanged reference files", () => {
  // Inventing a trailing line or an addition would give comments incorrect coordinates/sides.
  for (const content of [
    "first\nlast\n",
    "first\nlast",
    "\n",
    "first\n\n",
    "first\r\nlast\r\n",
  ]) {
    test(`preserves full context and both line-number sides: ${JSON.stringify(content)}`, () => {
      const file = unchangedReferenceFile("src/a file.ts", content);
      const parsed = getSingularPatch(file.patch);
      expect(parsed.hunks).toHaveLength(1);
      expect(parseDiffToFiles(file.patch)).toEqual([file]);
      const lines = content.split("\n");
      if (content.endsWith("\n")) {
        lines.pop();
      }
      for (const side of ["old", "new"] as const) {
        expect(readPatchLines(file.patch, side, 1, lines.length)).toBe(
          lines.join("\n")
        );
        expect(
          readPatchLines(file.patch, side, lines.length + 1, lines.length + 1)
        ).toBeNull();
      }
    });
  }

  test("quotes paths and preserves source that resembles diff metadata", () => {
    const file = unchangedReferenceFile(
      'src/"quoted"\t日本.ts',
      "--- source\n+++ source\n@@ header\n"
    );
    expect(parseDiffToFiles(file.patch)[0]?.path).toBe(file.path);
    expect(readPatchLines(file.patch, "new", 1, 3)).toBe(
      "--- source\n+++ source\n@@ header"
    );
  });

  test("an empty file has no invented commentable line", () => {
    const file = unchangedReferenceFile("empty.ts", "");
    expect(getSingularPatch(file.patch).hunks).toHaveLength(0);
  });
});

describe("working-tree reference coordinates against a review snapshot", () => {
  test("keeps an exact match, or moves to a unique matching source line", () => {
    expect(referenceLineInSnapshot("header\ncall();\n", 2, "call();")).toBe(2);
    expect(referenceLineInSnapshot("header\ncall();\n", 8, "call();")).toBe(2);
  });

  test("finds a line too long for the search to quote whole, without matching a different long line", () => {
    const long = `call(${"x".repeat(300)});`;
    const quoted = `${long.slice(0, 200)}…`;
    expect(referenceLineInSnapshot(`header\n${long}\n`, 2, quoted)).toBe(2);
    expect(
      referenceLineInSnapshot(`header\n${long.replace("x", "y")}\n`, 2, quoted)
    ).toBeNull();
  });

  test("tells apart long lines that start the same, and refuses to choose when it cannot", () => {
    const start = `const x = ${" ".repeat(190)}`;
    const content = `${start}other();\n${start}marker();\n`;
    const { snippet, lineHash } = quoteSourceLine(`${start}marker();`);
    expect(referenceLineInSnapshot(content, 1, snippet, lineHash)).toBe(2);
    expect(referenceLineInSnapshot(content, 2, snippet, lineHash)).toBe(2);
    expect(referenceLineInSnapshot(content, 1, snippet)).toBeNull();
    expect(referenceLineInSnapshot(content, 2, snippet)).toBeNull();
  });

  test("does not guess when a symbol is missing or the moved line is ambiguous", () => {
    expect(referenceLineInSnapshot("other();\n", 1, "call();")).toBeNull();
    expect(
      referenceLineInSnapshot("call();\ncall();\n", 9, "call();")
    ).toBeNull();
    expect(referenceLineInSnapshot("\n", 1, "")).toBeNull();
  });
});
