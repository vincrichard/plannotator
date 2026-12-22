import type { FileDiffMetadata } from "@pierre/diffs";
import { parsePatchHunks } from "@plannotator/shared/patch-hunks";
import type { SelectedLineRange } from "@plannotator/ui/types";

/** Comments have one side; a mixed selection uses only its selected new-side lines. */
export const annotationRange = (
  patch: string,
  range: SelectedLineRange
): SelectedLineRange => {
  const side = range.side ?? "additions";
  const endSide = range.endSide ?? side;
  if (side === endSide) {
    return {
      start: Math.min(range.start, range.end),
      end: Math.max(range.start, range.end),
      side,
    };
  }
  const rows: { additions?: number; deletions?: number }[] = [];
  for (const hunk of parsePatchHunks(patch)) {
    let { oldStart: oldLine, newStart: newLine } = hunk;
    for (const row of hunk.rows) {
      if (row.startsWith(" ")) {
        rows.push({ additions: newLine, deletions: oldLine });
        oldLine += 1;
        newLine += 1;
      } else if (row.startsWith("-")) {
        rows.push({ deletions: oldLine });
        oldLine += 1;
      } else {
        rows.push({ additions: newLine });
        newLine += 1;
      }
    }
  }
  const start = rows.findIndex((row) => row[side] === range.start);
  const end = rows.findIndex((row) => row[endSide] === range.end);
  const selected =
    start === -1 || end === -1
      ? []
      : rows
          .slice(Math.min(start, end), Math.max(start, end) + 1)
          .flatMap((row) =>
            row.additions === undefined ? [] : [row.additions]
          );
  // Expanded context can be absent from the patch; its explicit new-side endpoint is still valid.
  const endpoint = side === "additions" ? range.start : range.end;
  return {
    start: selected[0] ?? endpoint,
    end: selected.at(-1) ?? endpoint,
    side: "additions",
  };
};

/** Keep a card on a visible part of its saved range without rewriting its anchor. */
export const inlineAnnotationLine = (
  annotation: { lineStart: number; lineEnd: number; side: "old" | "new" },
  diff: FileDiffMetadata
): number => {
  const start = Math.min(annotation.lineStart, annotation.lineEnd);
  const end = Math.max(annotation.lineStart, annotation.lineEnd);
  let visible: number | undefined;
  for (const hunk of diff.hunks) {
    const from =
      annotation.side === "old" ? hunk.deletionStart : hunk.additionStart;
    const count =
      annotation.side === "old" ? hunk.deletionCount : hunk.additionCount;
    const to = Math.min(end, from + count - 1);
    if (count > 0 && to >= Math.max(start, from)) {
      visible = Math.max(visible ?? to, to);
    }
  }
  return visible ?? end;
};
