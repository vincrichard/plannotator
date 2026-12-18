/** The hunks of one file's unified diff, as lines that can be quoted, searched or applied. Pure. */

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
  /** Where the hunk is in the patch's own lines: its header's index, and the index after its last line. */
  header: number;
  end: number;
}

/** Outside a hunk: the next commit of `git log -p`, the next mail of `git format-patch`, or a mail's signature. */
const NEXT_COMMIT = /^(?:commit [0-9a-f]{40}|From |-- $)/;

/**
 * Reads each hunk by the line counts in its header, and nothing once the next
 * commit starts: a message or a signature after the last hunk can look like
 * changed lines, or like another hunk.
 */
export function parsePatchHunks(filePatch: string): PatchHunk[] {
  const hunks: PatchHunk[] = [];
  const lines = filePatch.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]!);
    if (!header) {
      if (NEXT_COMMIT.test(lines[i]!)) break;
      continue;
    }
    const hunk: PatchHunk = {
      oldStart: Number(header[1]), newStart: Number(header[3]), rows: [], old: [], new: [],
      oldNoEol: false, newNoEol: false, complete: false, header: i, end: i + 1,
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
    hunk.end = i + 1;
    hunks.push(hunk);
  }
  return hunks;
}

/** One file's diff without what follows it in a patch of several commits: a mail signature, the next commit's message. */
export function trimFilePatch(filePatch: string): string {
  const lines = filePatch.split("\n");
  const end = parsePatchHunks(filePatch).at(-1)?.end ?? lines.findIndex((line) => NEXT_COMMIT.test(line));
  return end === -1 ? filePatch : lines.slice(0, end).join("\n");
}

/** Consecutive lines of one version of a file. */
export interface LineRun {
  /** The number (1-based) of the first line. */
  start: number;
  lines: string[];
}

/** The first line a hunk covers on a side; a side with no lines names the line before it. */
const firstLine = (start: number, lines: string[]) => (lines.length ? start : start + 1);

/**
 * What is known of a file after `hunks`: the lines they show, and those of
 * `known` they leave alone, at their new numbers. `known` is dropped whole when
 * it is not what the hunks start from.
 */
export function carryLines(known: LineRun[], hunks: PatchHunk[]): LineRun[] {
  const shown = hunks.map((hunk) => ({ start: firstLine(hunk.newStart, hunk.new), lines: hunk.new }));
  const kept: LineRun[] = [];
  const changes: { from: number; to: number; old: string[]; shift: number }[] = [];
  let end = 1;
  let shift = 0;
  for (const hunk of hunks) {
    const from = firstLine(hunk.oldStart, hunk.old);
    // Numbers that do not add up hide a change the patch does not show.
    if (!hunk.complete || from < end || firstLine(hunk.newStart, hunk.new) !== from + shift) return shown;
    shift += hunk.new.length - hunk.old.length;
    end = from + hunk.old.length;
    changes.push({ from, to: end, old: hunk.old, shift });
  }

  let next = 0; // Runs and changes are both in order, so each is gone through once.
  for (const run of known) {
    const runEnd = run.start + run.lines.length;
    for (let at = run.start; at < runEnd;) {
      while (next < changes.length && changes[next]!.to <= at) next++;
      const change = changes[next];
      const inside = !!change && change.from <= at;
      const stop = Math.min(runEnd, (inside ? change.to : change?.from) ?? runEnd);
      const lines = run.lines.slice(at - run.start, stop - run.start);
      // A `git diff -w` context line may come from either version.
      if (!inside) kept.push({ start: at + (changes[next - 1]?.shift ?? 0), lines });
      else if (lines.some((line, i) => withoutSpace(line) !== withoutSpace(change.old[at - change.from + i]!))) return shown;
      at = stop;
    }
  }

  const runs: LineRun[] = [];
  for (const run of [...kept, ...shown].sort((a, b) => a.start - b.start)) {
    const last = runs.at(-1);
    // Into the run's own copy: joining thousands of hunks must not copy all that came before each time.
    if (last && last.start + last.lines.length === run.start) for (const line of run.lines) last.lines.push(line);
    else if (run.lines.length) runs.push({ start: run.start, lines: run.lines.slice() });
  }
  return runs;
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
