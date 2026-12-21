import { parsePatchHunks } from "@plannotator/shared/patch-hunks";

/**
 * Extract line content from a unified diff patch by line number range and side.
 */
export function extractLinesFromPatch(
  patch: string,
  lineStart: number,
  lineEnd: number,
  side: "old" | "new"
): string {
  return parsePatchHunks(patch)
    .flatMap((hunk) => {
      const start = side === "old" ? hunk.oldStart : hunk.newStart;
      return hunk[side].slice(
        Math.max(0, lineStart - start),
        Math.max(0, lineEnd - start + 1)
      );
    })
    .join("\n");
}

// Shared with the Plannotator Inbox store, which refuses a guided-review comment outside its patch.
export { isLineRangeInPatch } from "@plannotator/shared/diff-files";
