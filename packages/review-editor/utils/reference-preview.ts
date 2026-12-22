import { formatPatchPathToken } from "@plannotator/shared/diff-paths";
import { displayPatch } from "@plannotator/shared/patch-hunks";
import { shownLines } from "@plannotator/shared/patch-sections";
import type { PatchSection } from "@plannotator/shared/patch-sections";
import { matchSourceLine } from "@plannotator/shared/source-line";

import type { DiffFile } from "../types";

/** A context-only patch lets the ordinary diff viewer comment on unchanged files. */
export const unchangedReferenceFile = (
  filePath: string,
  content: string
): DiffFile => {
  const lines = content ? content.split("\n") : [];
  if (content.endsWith("\n")) {
    lines.pop();
  }
  const oldPath = formatPatchPathToken("a", filePath);
  const newPath = formatPatchPathToken("b", filePath);
  const patch = [
    `diff --git ${oldPath} ${newPath}`,
    `--- ${oldPath}`,
    `+++ ${newPath}`,
    ...(lines.length
      ? [
          `@@ -1,${lines.length} +1,${lines.length} @@`,
          ...lines.map((line) => ` ${line}`),
          ...(content.endsWith("\n") ? [] : ["\\ No newline at end of file"]),
        ]
      : []),
    "",
  ].join("\n");
  return {
    path: filePath,
    patch,
    additions: 0,
    deletions: 0,
    status: "modified",
  };
};

/**
 * A file's last change in a patch of several commits, with the lines earlier
 * ones showed that are still there as context: all the patch alone can show of
 * the version it leaves, which is also all a search of the patch looks at.
 */
const lineAt = (from: number, count: number) =>
  `${count ? from : from - 1},${count}`;

const firstLine = (start: number, lines: string[]) =>
  lines.length ? start : start + 1;

export const patchPreviewFile = (section: PatchSection): DiffFile => {
  const { file, hunks } = section;
  // `from` and `oldFrom` are the first line on each side, or where it would be.

  // Without the next commit's message, whose text can look like a hunk.
  const patch = displayPatch(file.patch);
  const source = patch.split("\n");
  const changes = hunks.map((hunk) => ({
    from: firstLine(hunk.newStart, hunk.new),
    count: hunk.new.length,
    oldFrom: firstLine(hunk.oldStart, hunk.old),
    oldCount: hunk.old.length,
    rows: source.slice(hunk.header + 1, hunk.end),
  }));
  const kept: typeof changes = [];
  // Runs and changes are both in order, so each is gone through once.
  let next = 0;
  let shift = 0;
  for (const { start, lines } of shownLines(section)) {
    for (let at = start; at < start + lines.length;) {
      while (next < changes.length) {
        const c = changes[next];
        if (!c || c.from + c.count > at) {
          break;
        }
        shift += c.count - c.oldCount;
        next += 1;
      }
      const change = changes[next];
      if (change && change.from <= at) {
        at = change.from + change.count;
        continue;
      }
      const stop = Math.min(start + lines.length, change?.from ?? Infinity);
      kept.push({
        from: at,
        count: stop - at,
        oldFrom: at - shift,
        oldCount: stop - at,
        rows: lines.slice(at - start, stop - start).map((line) => ` ${line}`),
      });
      at = stop;
    }
  }
  if (!kept.length) {
    return { ...file, patch };
  }

  const merged: typeof changes = [];
  // Stable: lines removed before a kept one come first.
  for (const piece of [...changes, ...kept].toSorted(
    (a, b) => a.from - b.from
  )) {
    const last = merged.at(-1);
    if (
      last &&
      last.from + last.count === piece.from &&
      last.oldFrom + last.oldCount === piece.oldFrom
    ) {
      last.count += piece.count;
      last.oldCount += piece.oldCount;
      for (const row of piece.rows) {
        last.rows.push(row);
      }
    } else {
      merged.push(piece);
    }
  }
  const [firstHunk] = hunks;
  const header = firstHunk
    ? source.slice(0, firstHunk.header)
    : [
        ...source.filter(Boolean),
        `--- ${formatPatchPathToken("a", file.oldPath ?? file.path)}`,
        `+++ ${formatPatchPathToken("b", file.path)}`,
      ];

  return {
    ...file,
    patch: [
      ...header,
      ...merged.flatMap(({ from, count, oldFrom, oldCount, rows }) => [
        `@@ -${lineAt(oldFrom, oldCount)} +${lineAt(from, count)} @@`,
        ...rows,
      ]),
      "",
    ].join("\n"),
  };
};

/** Search locations describe the working tree, not necessarily the reviewed revision. */
export const referenceLineInSnapshot = (
  content: string,
  line: number,
  snippet: string,
  lineHash?: string
): number | null => {
  if (!snippet.trimEnd()) {
    return null;
  }
  const lines = content.split("\n");
  const quote = {
    snippet,
    ...(lineHash === undefined ? {} : { lineHash }),
  };
  if (matchSourceLine(lines[line - 1], quote) === "line") {
    return line;
  }
  // Anywhere else, or when only the start of a long line is known, it must be the only candidate.
  const matches = lines.flatMap((text, index) =>
    matchSourceLine(text, quote) ? [index + 1] : []
  );
  return matches.length === 1 ? (matches[0] ?? null) : null;
};
