import { required } from "./project.ts";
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

/** Outside a hunk: the line a commit starts with in `git format-patch`, `git log -p` and `git log -p --oneline`. Ids may be cut to four digits. */
export const COMMIT_HEADER =
  /^(?:(?<marker>From|commit) [0-9a-f]{4,64}\b|[0-9a-f]{4,64} \S)/mu;
/** Outside a hunk: the next commit, or a mail's signature. */
const NEXT_COMMIT = new RegExp(`${COMMIT_HEADER.source}|^(?:From |-- $)`, "mu");

/**
 * Reads each hunk by the line counts in its header, and nothing once the next
 * commit starts: a message or a signature after the last hunk can look like
 * changed lines, or like another hunk.
 */
export const parsePatchHunks = (filePatch: string): PatchHunk[] => {
  const hunks: PatchHunk[] = [];
  const lines = filePatch.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const header =
      /^@@ -(?<oldStart>\d+)(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/u.exec(
        required(lines[i])
      );
    if (!header) {
      if (NEXT_COMMIT.test(required(lines[i]))) {
        break;
      }
      continue;
    }
    const hunk: PatchHunk = {
      oldStart: Number(header[1]),
      newStart: Number(header[3]),
      rows: [],
      old: [],
      new: [],
      oldNoEol: false,
      newNoEol: false,
      complete: false,
      header: i,
      end: i + 1,
    };
    const oldCount = Number(header[2] ?? 1);
    const newCount = Number(header[4] ?? 1);
    let last = "";
    for (; i + 1 < lines.length; i += 1) {
      const line = required(lines[i + 1]);
      if (line.startsWith("\\")) {
        if (last !== "+") {
          hunk.oldNoEol = true;
        }
        if (last !== "-") {
          hunk.newNoEol = true;
        }
        continue;
      }
      if (hunk.old.length >= oldCount && hunk.new.length >= newCount) {
        break;
      }
      // Some tools strip the trailing space of an empty context line.
      last = line[0] ?? " ";
      if (last !== " " && last !== "+" && last !== "-") {
        break;
      }
      const text = line.slice(1);
      hunk.rows.push(line || " ");
      if (last !== "+") {
        hunk.old.push(text);
      }
      if (last !== "-") {
        hunk.new.push(text);
      }
    }
    hunk.complete =
      hunk.old.length === oldCount && hunk.new.length === newCount;
    hunk.end = i + 1;
    hunks.push(hunk);
  }
  return hunks;
};

/** One file's diff without what follows it in a patch of several commits: a mail signature, the next commit's message. */
export const trimFilePatch = (filePatch: string): string => {
  const lines = filePatch.split("\n");
  const end =
    parsePatchHunks(filePatch).at(-1)?.end ??
    lines.findIndex((line) => NEXT_COMMIT.test(line));
  return end === -1 ? filePatch : lines.slice(0, end).join("\n");
};

/**
 * One file's diff as a viewer or a line-by-line reader takes it: nothing of the
 * next commit, whose message can quote a path or a hunk, and the space back on
 * empty context lines, which git leaves out under `diff.suppressBlankEmpty`.
 * Blank lines and spaces at the end of the last hunk belong to the file. Any
 * other diff comes back as it is.
 */
export const displayPatch = (filePatch: string): string => {
  let patch = filePatch;
  if (patch.includes("\n\n")) {
    const lines = patch.split("\n");
    for (const { header, end } of parsePatchHunks(patch)) {
      for (let i = header + 1; i < end; i += 1) {
        lines[i] ||= " ";
      }
    }
    patch = lines.join("\n");
  }
  return NEXT_COMMIT.test(patch)
    ? `${trimFilePatch(patch).replace(/\n+$/u, "")}\n`
    : patch;
};

/** Consecutive lines of one version of a file. */
export interface LineRun {
  /** The number (1-based) of the first line. */
  start: number;
  lines: string[];
}

/** The first line a hunk covers on a side; a side with no lines names the line before it. */
const firstLine = (start: number, lines: string[]) =>
  lines.length ? start : start + 1;

/** Lines of a version that stay next to each other: shown ones, from `at` in `lines`, or a stretch not shown (`null`). */
interface Piece {
  lines: string[] | null;
  at: number;
  count: number;
}

/** Pieces kept together; more are split, so finding or changing one never goes through them all. */
const BLOCK_PIECES = 256;

/**
 * What a patch shows of one version of a file, taken through commit after
 * commit. A change touches only the pieces around it: lines it leaves alone are
 * neither copied nor renumbered.
 */
class ShownText {
  private readonly blocks: { pieces: Piece[]; count: number }[] = [];

  constructor(runs: LineRun[]) {
    const pieces: Piece[] = [];
    let end = 1;
    for (const { start, lines } of [...runs].toSorted(
      (a, b) => a.start - b.start
    )) {
      if (start > end) {
        pieces.push({ lines: null, at: 0, count: start - end });
      }
      // Numbers that overlap: the first to have one keeps it.
      const at = Math.max(0, end - start);
      if (at >= lines.length) {
        continue;
      }
      pieces.push({ lines, at, count: lines.length - at });
      end = start + lines.length;
    }
    pieces.push({ lines: null, at: 0, count: Infinity });
    for (let i = 0; i < pieces.length; i += BLOCK_PIECES) {
      this.blocks.push(blockOf(pieces.slice(i, i + BLOCK_PIECES)));
    }
  }

  /** Puts `lines` where `old` was, from the (0-based) line `from`; false when what is shown there is something else. */
  replace(offset: number, old: string[], lines: string[]): boolean {
    let from = offset;
    let b = 0;
    for (; from > required(this.blocks[b]).count; b += 1) {
      from -= required(this.blocks[b]).count;
    }
    const block = required(this.blocks[b]);
    let i = 0;
    for (; from > 0 && from >= required(block.pieces[i]).count; i += 1) {
      from -= required(block.pieces[i]).count;
    }
    if (from > 0) {
      const piece = required(block.pieces[i]);
      block.pieces.splice(
        i,
        1,
        { ...piece, count: from },
        { ...piece, at: piece.at + from, count: piece.count - from }
      );
      i += 1;
    }

    for (let done = 0, first = i, next = b; done < old.length;) {
      const { pieces } = required(this.blocks[next]);
      let gone = first;
      for (; gone < pieces.length && done < old.length; gone += 1) {
        const piece = required(pieces[gone]);
        const count = Math.min(piece.count, old.length - done);
        // A `git diff -w` context line may come from either version.
        for (let n = 0; piece.lines && n < count; n += 1) {
          if (
            !isSameIgnoringSpace(
              required(piece.lines[piece.at + n]),
              required(old[done + n])
            )
          ) {
            return false;
          }
        }
        done += count;
        required(this.blocks[next]).count -= count;
        if (count === piece.count) {
          continue;
        }
        pieces[gone] = {
          ...piece,
          at: piece.at + count,
          count: piece.count - count,
        };
        break;
      }
      pieces.splice(first, gone - first);
      if (next !== b && !pieces.length) {
        this.blocks.splice(next, 1);
      } else {
        next += 1;
      }
      first = 0;
    }

    if (lines.length) {
      block.pieces.splice(i, 0, { lines, at: 0, count: lines.length });
    }
    block.count += lines.length;
    if (block.pieces.length > 2 * BLOCK_PIECES) {
      const rest = blockOf(block.pieces.splice(BLOCK_PIECES));
      this.blocks.splice(b, 1, blockOf(block.pieces), rest);
    }
    return true;
  }

  runs(): LineRun[] {
    const runs: LineRun[] = [];
    let start = 1;
    let open: LineRun | undefined;
    for (const { pieces } of this.blocks) {
      for (const { lines, at, count } of pieces) {
        if (lines) {
          if (!open) {
            runs.push((open = { start, lines: [] }));
          }
          for (let n = 0; n < count; n += 1) {
            open.lines.push(required(lines[at + n]));
          }
        } else {
          open = undefined;
        }
        start += count;
      }
    }
    return runs;
  }
}

const blockOf = (pieces: Piece[]) => ({
  pieces,
  count: pieces.reduce((sum, piece) => sum + piece.count, 0),
});

/**
 * The lines a file's changes show of the version the last of them leaves, at
 * their numbers there: its own, and those of earlier ones that are still there.
 * What came before a change is dropped whole when it is not what the change
 * starts from.
 */
export const carryLines = (changes: PatchHunk[][]): LineRun[] => {
  let shown: LineRun[] = [];
  let text: ShownText | undefined;
  for (const hunks of changes) {
    text ??= new ShownText(shown);
    const current = text;
    if (
      areInOrder(hunks) &&
      hunks.every((hunk) =>
        current.replace(
          firstLine(hunk.newStart, hunk.new) - 1,
          hunk.old,
          hunk.new
        )
      )
    ) {
      continue;
    }
    text = undefined;
    shown = hunks
      .filter((hunk) => hunk.new.length)
      .map((hunk) => ({ start: hunk.newStart, lines: [...hunk.new] }));
  }
  return text?.runs() ?? shown;
};

/** Numbers that do not add up hide a change the patch does not show. */
const areInOrder = (hunks: PatchHunk[]): boolean => {
  let end = 1;
  let shift = 0;
  return hunks.every((hunk) => {
    const from = firstLine(hunk.oldStart, hunk.old);
    const fits =
      hunk.complete &&
      from >= end &&
      firstLine(hunk.newStart, hunk.new) === from + shift;
    shift += hunk.new.length - hunk.old.length;
    end = from + hunk.old.length;
    return fits;
  });
};

const isSameIgnoringSpace = (a: string, b: string) =>
  a === b || withoutSpace(a) === withoutSpace(b);

const withoutSpace = (text: string) => text.replaceAll(/\s+/gu, "");

/**
 * The new version of a whole file (split on "\n"), or null when the hunks do
 * not describe this file: lines that differ, positions outside it, out of
 * order, or not adding up. Everything is checked before anything is copied,
 * since the numbers in a header are whatever the patch's author wrote.
 *
 * `ignoreContextSpace` is for a `git diff -w` patch, whose context lines may
 * come from either version.
 */
export const applyPatchHunks = (
  lines: string[],
  hunks: PatchHunk[],
  { ignoreContextSpace = false } = {}
): string[] | null => {
  // The empty string after a final newline is not a line of the file.
  const lineCount = lines.at(-1) === "" ? lines.length - 1 : lines.length;
  const starts: number[] = [];
  let end = 0;
  let shift = 0;
  for (const hunk of hunks) {
    const start = hunk.old.length ? hunk.oldStart - 1 : hunk.oldStart;
    const newStart = hunk.new.length ? hunk.newStart - 1 : hunk.newStart;
    if (
      !hunk.complete ||
      start < end ||
      start + hunk.old.length > lineCount ||
      newStart !== start + shift
    ) {
      return null;
    }
    const matchesRows = () => {
      let at = start;
      for (const row of hunk.rows) {
        if (row.startsWith("+")) {
          continue;
        }
        const line = required(lines[at]);
        at += 1;
        const text = row.slice(1);
        if (
          line !== text &&
          !(
            ignoreContextSpace &&
            row.startsWith(" ") &&
            withoutSpace(line) === withoutSpace(text)
          )
        ) {
          return null;
        }
      }
      return true;
    };
    if (!matchesRows()) {
      return null;
    }
    starts.push(start);
    end = start + hunk.old.length;
    shift += hunk.new.length - hunk.old.length;
  }

  const writeResult = () => {
    const result: string[] = [];
    let at = 0;
    for (const [i, hunk] of hunks.entries()) {
      for (; at < required(starts[i]); at += 1) {
        result.push(required(lines[at]));
      }
      for (const line of hunk.new) {
        result.push(line);
      }
      at += hunk.old.length;
    }
    for (; at < lines.length; at += 1) {
      result.push(required(lines[at]));
    }
    const last = hunks.at(-1);
    if (last?.newNoEol === true && !last.oldNoEol) {
      result.pop();
    } else if (last?.oldNoEol === true && !last.newNoEol) {
      result.push("");
    }
    return result;
  };
  return writeResult();
};

/**
 * Whether `after` is what the hunks make of `before`, for a patch that hides
 * whitespace-only changes (`git diff -w`) and so cannot produce `after`
 * itself. Every added line must be in `after` exactly, at its own number, and
 * nothing but whitespace may differ anywhere else.
 */
export const isPatchResultIgnoringSpace = (
  before: string,
  hunks: PatchHunk[],
  after: string
): boolean => {
  const applied = applyPatchHunks(before.split("\n"), hunks, {
    ignoreContextSpace: true,
  });
  if (!applied || withoutSpace(applied.join("\n")) !== withoutSpace(after)) {
    return false;
  }
  const lines = after.split("\n");
  return hunks.every((hunk) => {
    let at = hunk.newStart - 1;
    return hunk.rows.every((row) => {
      if (row.startsWith("-")) {
        return true;
      }
      const line = lines[at];
      at += 1;
      return line === row.slice(1) || row.startsWith(" ");
    });
  });
};
