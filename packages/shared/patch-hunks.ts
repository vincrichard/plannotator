/** The hunks of one file's unified diff, as lines that can be searched or applied. Pure. */

export interface PatchHunk {
  /** First line (1-based) of the hunk on each side. */
  oldStart: number;
  newStart: number;
  /** Every line the hunk shows on each side, context included, without markers. */
  old: string[];
  new: string[];
  /** The side ends the file without a trailing newline. */
  oldNoEol: boolean;
  newNoEol: boolean;
}

/**
 * Reads each hunk by the line counts in its header, so text after the last
 * hunk (a mail signature's `-- `) is never taken for a deleted line.
 */
export function parsePatchHunks(filePatch: string): PatchHunk[] {
  const hunks: PatchHunk[] = [];
  const lines = filePatch.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]!);
    if (!header) continue;
    const hunk: PatchHunk = { oldStart: Number(header[1]), newStart: Number(header[3]), old: [], new: [], oldNoEol: false, newNoEol: false };
    const oldCount = Number(header[2] ?? 1);
    const newCount = Number(header[4] ?? 1);
    let last = "";
    for (; i + 1 < lines.length; i++) {
      const line = lines[i + 1]!;
      if (line[0] === "\\") {
        if (last !== "+") hunk.oldNoEol = true;
        if (last !== "-") hunk.newNoEol = true;
        continue;
      }
      if (hunk.old.length >= oldCount && hunk.new.length >= newCount) break;
      // Some tools strip the trailing space of an empty context line.
      last = line[0] ?? " ";
      if (last !== " " && last !== "+" && last !== "-") break;
      if (last !== "+") hunk.old.push(line.slice(1));
      if (last !== "-") hunk.new.push(line.slice(1));
    }
    hunks.push(hunk);
  }
  return hunks;
}

/** Whether `lines` (a whole file, split on "\n") reads exactly as one side of every hunk. */
export function matchesHunkSide(lines: string[], hunks: PatchHunk[], side: "old" | "new"): boolean {
  return hunks.every((hunk) => {
    const start = (side === "old" ? hunk.oldStart : hunk.newStart) - 1;
    return hunk[side].every((line, i) => lines[start + i] === line);
  });
}

/** The new version of a whole file (split on "\n"), or null when the hunks do not fit it. */
export function applyPatchHunks(lines: string[], hunks: PatchHunk[]): string[] | null {
  if (!matchesHunkSide(lines, hunks, "old")) return null;
  const result: string[] = [];
  let at = 0;
  for (const hunk of hunks) {
    // With no old lines, the header names the line BEFORE the insertion.
    const start = hunk.old.length ? hunk.oldStart - 1 : hunk.oldStart;
    for (; at < start; at++) result.push(lines[at]!);
    for (const line of hunk.new) result.push(line);
    at = start + hunk.old.length;
  }
  for (; at < lines.length; at++) result.push(lines[at]!);
  const end = hunks.at(-1);
  if (end?.newNoEol && !end.oldNoEol) result.pop();
  else if (end?.oldNoEol && !end.newNoEol) result.push("");
  return result;
}
