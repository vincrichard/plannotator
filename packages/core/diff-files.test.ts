import { describe, expect, it } from "bun:test";

import {
  isLineRangeInPatch,
  parseDiffToFiles,
  patchFileOwners,
  splitPatchDiffs,
  stripPatchColor,
} from "./diff-files";
import { displayPatch, trimFilePatch } from "./patch-hunks";
import { required } from "./project.ts";

const sha = "a".repeat(40);
const quoted =
  "--- a/example.ts\n+++ b/example.ts\nnew file mode 100644\n@@ -6,12 +6,12 @@\n-wrong\n+unrelated\n";
const next = `diff --git a/b.ts b/b.ts\nnew file mode 100644\nindex 0000000..e45c9c2\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+other\n`;

describe("a commit message that quotes a diff", () => {
  for (const [name, message] of [
    [
      "git format-patch",
      `-- \n2.56.0\n\nFrom ${sha} Mon Sep 17 00:00:00 2001\nSubject: next\n\n${quoted}---\n b.ts | 1 +\n\n`,
    ],
    ["git log -p", `\ncommit ${sha}\nAuthor: T\n\n${quoted}\n`],
  ] as const) {
    it(`says nothing about the file before it: ${name}`, () => {
      const moved =
        "diff --git a/old.ts b/moved.ts\nsimilarity index 100%\nrename from old.ts\nrename to moved.ts\n";
      const mode =
        "diff --git a/tool.ts b/tool.ts\nold mode 100644\nnew mode 100755\n";
      const edit =
        "diff --git a/a.ts b/a.ts\nindex 1111111..2222222 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-before\n+after\n keep\n";
      const files = parseDiffToFiles(
        moved + message + mode + message + edit + message + next
      );
      expect(
        files.map(({ path, oldPath, status, additions, deletions }) => ({
          path,
          oldPath,
          status,
          additions,
          deletions,
        }))
      ).toEqual([
        {
          path: "moved.ts",
          oldPath: "old.ts",
          status: "renamed",
          additions: 0,
          deletions: 0,
        },
        {
          path: "tool.ts",
          oldPath: undefined,
          status: "modified",
          additions: 0,
          deletions: 0,
        },
        {
          path: "a.ts",
          oldPath: undefined,
          status: "modified",
          additions: 1,
          deletions: 1,
        },
        {
          path: "b.ts",
          oldPath: undefined,
          status: "added",
          additions: 1,
          deletions: 0,
        },
      ]);
      // The header that tells the commits apart is still there.
      expect(splitPatchDiffs(files)).toHaveLength(4);
      expect(isLineRangeInPatch(required(files[2]).patch, 1, 2, "new")).toBe(
        true
      );
      expect(isLineRangeInPatch(required(files[2]).patch, 6, 17, "new")).toBe(
        false
      );
    });
  }
});

describe("git log -p --abbrev-commit", () => {
  const moved =
    "diff --git a/a.ts b/moved.ts\nsimilarity index 100%\nrename from a.ts\nrename to moved.ts\n";
  const edit =
    "diff --git a/a.ts b/a.ts\nindex 1111111..2222222 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-before\n+after\n";
  for (const commit of [
    "abc1234",
    "abc1234 (HEAD -> main, tag: v1)",
    "abc1234def (from 1234567)",
    sha,
  ]) {
    it(`tells the commits apart: commit ${commit}`, () => {
      // Newest first: the file is edited, then only moved.
      const files = parseDiffToFiles(
        `commit ${commit}\nAuthor: T\n\n    move\n\n${moved}\ncommit ${commit}\nAuthor: T\n\n    edit\n\n${edit}`
      );
      expect(
        splitPatchDiffs(files).map((diff) => diff.map(({ path }) => path))
      ).toEqual([["a.ts"], ["moved.ts"]]);
      expect(patchFileOwners(files).get("a.ts")).toBe(files[0]);
      expect(trimFilePatch(required(files[0]).patch).trimEnd()).toBe(
        moved.trimEnd()
      );
    });
  }
});

describe("the header of a commit with a short id, or on one line", () => {
  const moved =
    "diff --git a/a.ts b/moved.ts\nsimilarity index 100%\nrename from a.ts\nrename to moved.ts\n";
  const edit =
    "diff --git a/a.ts b/a.ts\nindex 1111111..2222222 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-before\n+after\n";
  for (const header of [
    "commit abc1",
    "commit abc123 (HEAD -> main)",
    "abc1 edit",
    "abc1234 (HEAD -> main, tag: v1) edit",
    `${sha} edit`,
  ]) {
    it(`ends the file before it: ${header}`, () => {
      // A rename on both sides says nothing about the order: the header does.
      const [first, second] = [
        moved.replaceAll("moved.ts", "b.ts").replaceAll("a.ts", "c.ts"),
        moved,
      ];
      const files = parseDiffToFiles(
        `${header}\n${first}${header}\n${second}${header}\n${edit}${header}\n${edit}`
      );
      expect(
        splitPatchDiffs(files).map((diff) => files.indexOf(required(diff[0])))
      ).toEqual([3, 2, 1, 0]);
      for (const [i, text] of [first, second, edit, edit].entries()) {
        expect(displayPatch(required(files[i]).patch).trimEnd()).toBe(
          text.trimEnd()
        );
      }
    });
  }

  it("is not any other line between two files", () => {
    for (const line of [
      " a.ts | 2 +-",
      " 1 file changed",
      "Binary files a/x.png and b/x.png differ",
      "dead",
      "dead ",
      "bad idea",
      "added: a file",
      "12\t3\ta.ts",
      "---",
      "",
    ]) {
      const files = parseDiffToFiles(`${moved}${line}\n${next}`);
      expect({ line, diffs: splitPatchDiffs(files).length }).toEqual({
        line,
        diffs: 1,
      });
      expect(trimFilePatch(required(files[0]).patch)).toBe(
        required(files[0]).patch
      );
    }
  });
});

// #1661: `color.diff = always` (git) or `ui.color = "always"` (jj) wraps every
// patch line in ANSI escapes, which used to parse to 0 files with no error.
describe("colorized patches", () => {
  const ESC = "\u001B";
  // Shape of real `git -c color.diff=always diff` output (git 2.50).
  const colorized = [
    `${ESC}[1mdiff --git a/a.txt b/a.txt${ESC}[m`,
    `${ESC}[1mindex 7898192..422c2b7 100644${ESC}[m`,
    `${ESC}[1m--- a/a.txt${ESC}[m`,
    `${ESC}[1m+++ b/a.txt${ESC}[m`,
    `${ESC}[36m@@ -1 +1,2 @@${ESC}[m`,
    " a",
    `${ESC}[32m+${ESC}[m${ESC}[32mb${ESC}[m`,
    "",
  ].join("\n");

  it("still yields the files and their line counts", () => {
    const files = parseDiffToFiles(colorized);
    expect(files.map((f) => [f.path, f.additions, f.deletions])).toEqual([
      ["a.txt", 1, 0],
    ]);
    expect(required(files[0]).patch).not.toContain(ESC);
  });

  it("leaves a plain patch whose content contains escape bytes untouched", () => {
    const plain = [
      "diff --git a/colors.sh b/colors.sh",
      "--- a/colors.sh",
      "+++ b/colors.sh",
      "@@ -0,0 +1 @@",
      `+echo "${ESC}[31mred${ESC}[0m"`,
      "",
    ].join("\n");
    expect(stripPatchColor(plain)).toBe(plain);
    expect(required(parseDiffToFiles(plain)[0]).patch).toBe(plain);
  });
});

describe("parseDiffToFiles", () => {
  it("uses file header lines so paths containing separator text stay intact", () => {
    const files = parseDiffToFiles(
      [
        'diff --git "a/api/foo b/bar.ts" "b/api/foo b/bar.ts"',
        '--- "a/api/foo b/bar.ts"',
        '+++ "b/api/foo b/bar.ts"',
        "@@ -1 +1 @@",
        "-old",
        "+new",
      ].join("\n")
    );

    expect(files).toHaveLength(1);
    expect(required(files[0]).path).toBe("api/foo b/bar.ts");
    expect(required(files[0]).oldPath).toBeUndefined();
    expect(required(files[0]).additions).toBe(1);
    expect(required(files[0]).deletions).toBe(1);
  });

  it("handles renamed quoted paths", () => {
    const files = parseDiffToFiles(
      [
        'diff --git "a/api/old name.ts" "b/api/new name.ts"',
        '--- "a/api/old name.ts"',
        '+++ "b/api/new name.ts"',
        "@@ -1 +1 @@",
        "-old",
        "+new",
      ].join("\n")
    );

    expect(files).toHaveLength(1);
    expect(required(files[0]).path).toBe("api/new name.ts");
    expect(required(files[0]).oldPath).toBe("api/old name.ts");
  });

  it("parses unquoted headers from the right when file lines are absent", () => {
    const files = parseDiffToFiles(
      [
        "diff --git a/api/foo b/old.bin b/api/new.bin",
        "new file mode 100644",
        "index 0000000..1234567",
        "GIT binary patch",
      ].join("\n")
    );

    expect(files).toHaveLength(1);
    expect(required(files[0]).path).toBe("api/new.bin");
    expect(required(files[0]).oldPath).toBe("api/foo b/old.bin");
  });

  it("does not treat hunk body lines as file headers", () => {
    const files = parseDiffToFiles(
      [
        "diff --git a/api/file.txt b/api/file.txt",
        "--- a/api/file.txt",
        "+++ b/api/file.txt",
        "@@ -1,2 +1,2 @@",
        "---- a/not-a-header.txt",
        "++++ b/not-a-header.txt",
      ].join("\n")
    );

    expect(files).toHaveLength(1);
    expect(required(files[0]).path).toBe("api/file.txt");
    expect(required(files[0]).oldPath).toBeUndefined();
  });
});
const parse = (...lines: string[]) => parseDiffToFiles(lines.join("\n"));

describe("parseDiffToFiles — change-type status", () => {
  it("classifies modified files", () => {
    const [file] = parse(
      "diff --git a/src/app.ts b/src/app.ts",
      "index 1111111..2222222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new"
    );
    expect(required(file).status).toBe("modified");
  });

  it("classifies added files", () => {
    const [file] = parse(
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "index 0000000..2222222",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1 @@",
      "+hello"
    );
    expect(required(file).status).toBe("added");
  });

  it("classifies deleted files", () => {
    const [file] = parse(
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "index 1111111..0000000",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye"
    );
    expect(required(file).status).toBe("deleted");
  });

  it("classifies renames with edits and keeps the old path", () => {
    const [file] = parse(
      "diff --git a/src/before.ts b/src/after.ts",
      "similarity index 90%",
      "rename from src/before.ts",
      "rename to src/after.ts",
      "--- a/src/before.ts",
      "+++ b/src/after.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b"
    );
    expect(required(file).status).toBe("renamed");
    expect(required(file).path).toBe("src/after.ts");
    expect(required(file).oldPath).toBe("src/before.ts");
  });

  it("classifies header-only pure renames (no hunks at all)", () => {
    const [file] = parse(
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 100%",
      "rename from src/old.ts",
      "rename to src/new.ts",
      ""
    );
    expect(required(file).status).toBe("renamed");
    expect(required(file).oldPath).toBe("src/old.ts");
  });

  it("falls back to renamed when paths differ without rename metadata", () => {
    const [file] = parse(
      "diff --git a/src/old.ts b/src/new.ts",
      "--- a/src/old.ts",
      "+++ b/src/new.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b"
    );
    expect(required(file).status).toBe("renamed");
  });

  it("is not fooled by diff content containing metadata-looking lines", () => {
    const [file] = parse(
      "diff --git a/docs/git.md b/docs/git.md",
      "index 1111111..2222222 100644",
      "--- a/docs/git.md",
      "+++ b/docs/git.md",
      "@@ -1,2 +1,3 @@",
      " how git renames work:",
      "+rename from and rename to lines appear in headers",
      " new file mode is another header"
    );
    expect(required(file).status).toBe("modified");
  });
});
