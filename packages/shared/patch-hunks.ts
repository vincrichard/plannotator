/** The hunks of one file's unified diff, as lines that can be searched or applied. Pure. */

export interface PatchHunk {
  /** First line (1-based) of the hunk on each side; with no lines on a side, the line before it. */
  oldStart: number;
  newStart: number;
  /** Every line of the hunk with its ` `, `-` or `+` marker. */
  rows: string[];
  /** Every line the hunk shows on each side, context included, without markers. */
  old: string[];
  new: string[];
  /** The side ends the file without a trailing newline. */
  oldNoEol: boolean;
  newNoEol: boolean;
  /** The hunk holds as many lines as its header says. */
  complete: boolean;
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
    const hunk: PatchHunk = {
      oldStart: Number(header[1]), newStart: Number(header[3]), rows: [], old: [], new: [],
      oldNoEol: false, newNoEol: false, complete: false,
    };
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
      const text = line.slice(1);
      hunk.rows.push(line || " ");
      if (last !== "+") hunk.old.push(text);
      if (last !== "-") hunk.new.push(text);
    }
    hunk.complete = hunk.old.length === oldCount && hunk.new.length === newCount;
    hunks.push(hunk);
  }
  return hunks;
}

const withoutSpace = (text: string) => text.replace(/\s+/g, "");

/**
 * The new version of a whole file (split on "\n"), or null when the hunks do
 * not describe this file: lines that differ, positions outside it, out of
 * order, or not adding up. Everything is checked before anything is copied,
 * since the numbers in a header are whatever the patch's author wrote.
 *
 * `ignoreContextSpace` is for a `git diff -w` patch, whose context lines may
 * come from either version.
 */
export function applyPatchHunks(
  lines: string[],
  hunks: PatchHunk[],
  { ignoreContextSpace = false } = {},
): string[] | null {
  // The empty string after a final newline is not a line of the file.
  const lineCount = lines.at(-1) === "" ? lines.length - 1 : lines.length;
  const starts: number[] = [];
  let end = 0;
  let shift = 0;
  for (const hunk of hunks) {
    const start = hunk.old.length ? hunk.oldStart - 1 : hunk.oldStart;
    const newStart = hunk.new.length ? hunk.newStart - 1 : hunk.newStart;
    if (!hunk.complete || start < end || start + hunk.old.length > lineCount || newStart !== start + shift) return null;
    let at = start;
    for (const row of hunk.rows) {
      if (row[0] === "+") continue;
      const line = lines[at++]!;
      const text = row.slice(1);
      if (line !== text && !(ignoreContextSpace && row[0] === " " && withoutSpace(line) === withoutSpace(text))) return null;
    }
    starts.push(start);
    end = start + hunk.old.length;
    shift += hunk.new.length - hunk.old.length;
  }

  const result: string[] = [];
  let at = 0;
  for (const [i, hunk] of hunks.entries()) {
    for (; at < starts[i]!; at++) result.push(lines[at]!);
    for (const line of hunk.new) result.push(line);
    at += hunk.old.length;
  }
  for (; at < lines.length; at++) result.push(lines[at]!);
  const last = hunks.at(-1);
  if (last?.newNoEol && !last.oldNoEol) result.pop();
  else if (last?.oldNoEol && !last.newNoEol) result.push("");
  return result;
}

/**
 * Whether `after` is what the hunks make of `before`, for a patch that hides
 * whitespace-only changes (`git diff -w`) and so cannot produce `after`
 * itself. Every added line must be in `after` exactly, at its own number, and
 * nothing but whitespace may differ anywhere else.
 */
export function isPatchResultIgnoringSpace(before: string, hunks: PatchHunk[], after: string): boolean {
  const applied = applyPatchHunks(before.split("\n"), hunks, { ignoreContextSpace: true });
  if (!applied || withoutSpace(applied.join("\n")) !== withoutSpace(after)) return false;
  const lines = after.split("\n");
  return hunks.every((hunk) => {
    let at = hunk.newStart - 1;
    return hunk.rows.every((row) => row[0] === "-" || lines[at++] === row.slice(1) || row[0] === " ");
  });
}
