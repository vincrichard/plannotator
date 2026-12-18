/**
 * Unified diff → per-file records. The one splitter/path resolver shared by
 * the review app, the guide chain, and the portable-format helpers
 * (`listGuidePatchFiles`, language preload detection), so every consumer
 * agrees on which files a patch contains.
 *
 * Browser-safe and dependency-free.
 */

import { parseDiffFilePathLines, parseDiffGitHeader, parseDiffMetadataPathLines } from "./diff-paths";
import { COMMIT_HEADER, displayPatch } from "./patch-hunks";

/**
 * Change type derived from the diff's metadata lines. 'modified' is the
 * default and is deliberately NOT decorated in the UI (mirroring Pierre's
 * diffshub: most files are modifications, so only A/D/R stand out).
 */
export type DiffFileStatus = "added" | "deleted" | "renamed" | "modified";

/** One file of a unified diff, as the guide and the review app both consume it. */
export interface DiffFile {
  path: string;
  oldPath?: string;
  patch: string;
  additions: number;
  deletions: number;
  status: DiffFileStatus;
}

/** ANSI CSI sequences (SGR color/bold `\x1b[1;31m`, the bare reset `\x1b[m`, …). */
const ANSI_CSI = /\x1b\[[0-9;:?]*[A-Za-z]/g;
/** A file header line that a terminal color code was wrapped around. */
const COLORED_DIFF_HEADER = /^(?:\x1b\[[0-9;:?]*[A-Za-z])+diff --git /m;

/**
 * True when the patch's own headers carry ANSI color codes, the shape a VCS
 * produces when the user's config forces color into a pipe (`color.diff =
 * always`, jj `ui.color = "always"`; #1661). A normal patch never matches:
 * its `diff --git` headers are plain, and escape bytes inside a changed file's
 * content sit after a `+`/`-`/space prefix, never at the start of a header.
 */
export function isColorizedPatch(rawPatch: string): boolean {
  return rawPatch.includes("\x1b[") && !/^diff --git /m.test(rawPatch) && COLORED_DIFF_HEADER.test(rawPatch);
}

/**
 * Remove terminal color codes from a colorized patch so it still parses.
 * Returns any other patch unchanged, byte for byte, so content that really
 * contains escape bytes is never altered.
 */
export function stripPatchColor(rawPatch: string): string {
  return isColorizedPatch(rawPatch) ? rawPatch.replace(ANSI_CSI, "") : rawPatch;
}

function splitDiffChunks(rawPatch: string): string[] {
  const matches = [...rawPatch.matchAll(/^diff --git /gm)];
  return matches.map((match, index) => {
    const start = match.index ?? 0;
    const end = matches[index + 1]?.index ?? rawPatch.length;
    return rawPatch.slice(start, end);
  });
}

/**
 * Change type from the chunk's git metadata lines. Scans only the extended
 * header (everything before the first hunk/--- line) so file content that
 * happens to contain "rename from" etc. can't misclassify.
 */
function deriveStatus(lines: string[], oldPath: string, newPath: string): DiffFileStatus {
  for (const line of lines) {
    if (line.startsWith("@@") || line.startsWith("--- ") || line.startsWith("+++ ")) break;
    if (line.startsWith("new file mode")) return "added";
    if (line.startsWith("deleted file mode")) return "deleted";
    if (line.startsWith("rename from ") || line.startsWith("copy from ")) return "renamed";
  }
  // Reconstructed/odd patches may carry distinct paths without rename lines.
  return oldPath !== newPath ? "renamed" : "modified";
}

export function parseDiffToFiles(rawPatch: string): DiffFile[] {
  const files: DiffFile[] = [];

  // A patch that arrived colorized would otherwise parse to 0 files and look
  // exactly like "no changes" (#1661). The VCS runners turn color off; this
  // covers patches from anywhere else (piped patch files, older servers).
  const plainPatch = stripPatchColor(rawPatch);
  for (const chunk of splitDiffChunks(plainPatch)) {
    // `patch` keeps the next commit's header, which tells the commits apart.
    const lines = displayPatch(chunk).split("\n");
    const fromFileLines = parseDiffFilePathLines(lines);
    const fromMetadata = parseDiffMetadataPathLines(lines);
    const fromHeader = parseDiffGitHeader(lines[0] ?? "");
    const oldPath = fromFileLines.oldPath ?? fromFileLines.newPath ?? fromMetadata.oldPath ?? fromHeader.oldPath;
    const newPath = fromFileLines.newPath ?? fromFileLines.oldPath ?? fromMetadata.newPath ?? fromHeader.newPath;
    if (!oldPath || !newPath) continue;

    let additions = 0;
    let deletions = 0;

    for (const line of lines) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
      if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
    }

    files.push({
      path: newPath,
      oldPath: oldPath !== newPath ? oldPath : undefined,
      patch: chunk,
      additions,
      deletions,
      status: deriveStatus(lines, oldPath, newPath),
    });
  }

  return files;
}

/** Git's lines between a file's `diff --git` line and its content; text after the hunks can look the same. */
export function patchFileHeader(filePatch: string): string[] {
  const lines = filePatch.split("\n", 64).slice(1);
  const end = lines.findIndex((line) =>
    !/^(?:old mode|new mode|deleted file mode|new file mode|copy from|copy to|rename from|rename to|similarity index|dissimilarity index|index) /.test(line));
  return end === -1 ? lines : lines.slice(0, end);
}

/** A copy leaves its source alone, so `oldPath` still names an independent file. */
export function isCopiedFile(file: DiffFile): boolean {
  return patchFileHeader(file.patch).some((line) => line.startsWith("copy from "));
}

/** Whether two blob ids, each possibly abbreviated, can be the same one. */
export const isSameBlobId = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/** The versions a file's diff runs between. Git writes zeros for a side where the file does not exist, which is no version. */
function blobIds(file: DiffFile): { old?: string; new?: string } | undefined {
  const index = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(patchFileHeader(file.patch).join("\n"));
  const version = (id: string) => /^0+$/.test(id) ? undefined : id;
  return index ? { old: version(index[1]!), new: version(index[2]!) } : undefined;
}

/** Git shows a path that becomes another kind of file (a symlink, say) as deleted and then created, in one diff. */
function isTypeChange(before: DiffFile | undefined, after: DiffFile): boolean {
  const kind = (file: DiffFile) => /^(?:new|deleted) file mode (\d{3})/m.exec(patchFileHeader(file.patch).join("\n"))?.[1];
  return before?.path === after.path && before.status === "deleted" && after.status === "added" && kind(before) !== kind(after);
}

/**
 * Whether the diffs run from the newest commit to the oldest, as `git log -p`
 * prints them. The versions tell: going forward, a file starts from what an
 * earlier diff made of it, and a name is there only between the diff that gives
 * it to a file and the one that takes it away. Where the versions are known and
 * do not connect, the name is no proof: a commit left out may have given it to
 * another file.
 *
 * Without a file that says so, each format runs its own way: `git log`
 * (`logged`) backward, mails forward. Nothing else tells. A rebase or a
 * cherry-pick keeps the dates commits were written on, and versions need not
 * connect in a log that is filtered or has merged branches.
 */
function isNewestFirst(diffs: DiffFile[][], logged: boolean): boolean {
  const startedFrom = new Map<string, string>();
  const ledTo = new Map<string, string>();
  /** Whether each path was there before and after the last diff that names it. */
  const there = new Map<string, { before: boolean; after: boolean }>();
  const keep = (versions: Map<string, string>, path: string, version: string | undefined) =>
    version === undefined ? versions.delete(path) : versions.set(path, version);
  const connects = (a: string | undefined, b: string | undefined) => !!a && !!b && isSameBlobId(a, b);
  const differs = (a: string | undefined, b: string | undefined) => !!a && !!b && !isSameBlobId(a, b);
  let forward = 0;
  let backward = 0;
  for (const diff of diffs) {
    const ids = diff.map(blobIds);
    /** The paths there before and after this diff, each with its version where the diff tells. */
    const before = new Map<string, string | undefined>();
    const after = new Map<string, string | undefined>();
    for (const [i, file] of diff.entries()) {
      if (file.status !== "added" && !isCopiedFile(file)) before.set(file.oldPath ?? file.path, ids[i]?.old);
      if (file.status !== "deleted") after.set(file.path, ids[i]?.new);
    }
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const now = { before: before.has(path), after: after.has(path) };
      const last = there.get(path);
      const follows = last?.after === now.before;
      const precedes = last?.before === now.after;
      if (last && follows && !precedes && !differs(ledTo.get(path), before.get(path))) forward++;
      if (last && precedes && !follows && !differs(startedFrom.get(path), after.get(path))) backward++;
      there.set(path, now);
    }
    const changes = diff.map((file, i) => {
      const versions = ids[i];
      const from = file.oldPath ?? file.path;
      const led = ledTo.get(from);
      const started = startedFrom.get(file.path);
      const follows = connects(led, versions?.old);
      const precedes = connects(started, versions?.new);
      // A change and its revert fit both ways.
      if (follows && !precedes) forward++;
      if (precedes && !follows) backward++;
      // Without ids the content did not change: what is known of it goes along to its other name.
      return { file, from, ...(versions ?? { old: started, new: led }) };
    });
    // A name given up, or not there yet, tells nothing about another file that has it.
    for (const { file, from } of changes) {
      if (from === file.path) continue;
      startedFrom.delete(file.path);
      if (!isCopiedFile(file)) ledTo.delete(from);
    }
    // Within one diff, a file that takes over a name speaks for it rather than the one that is created or deleted there.
    for (const change of changes) if (change.file.status === "added") keep(startedFrom, change.from, change.old);
    for (const change of changes) if (change.file.status === "deleted") keep(ledTo, change.file.path, change.new);
    for (const { file, from, ...version } of changes) {
      if (file.status !== "added" && (version.old !== undefined || !isCopiedFile(file))) keep(startedFrom, from, version.old);
      if (file.status !== "deleted") keep(ledTo, file.path, version.new);
    }
  }
  return backward === forward ? logged : backward > forward;
}

/**
 * The diffs a patch is made of, oldest first: one for `git diff`, one per
 * commit for `git format-patch --stdout` or `git log -p`. Files of one diff all
 * start from the same version; those of the next start from its result.
 */
export function splitPatchDiffs<T extends DiffFile>(files: T[]): T[][] {
  const diffs: T[][] = [];
  let paths = new Set<string>();
  let startsCommit = true;
  let logged = false;
  let previous: T | undefined;
  for (const file of files) {
    // One diff names each file once.
    if (startsCommit || (paths.has(file.path) && !isTypeChange(previous, file))) {
      diffs.push([]);
      paths = new Set();
    }
    diffs.at(-1)!.push(file);
    paths.add(file.path);
    previous = file;
    // Content lines carry a marker, so this can only be the next commit's own header.
    const header = COMMIT_HEADER.exec(file.patch);
    startsCommit = !!header;
    logged ||= !!header && header[1] !== "From";
  }
  return diffs.length > 1 && isNewestFirst(diffs, logged) ? diffs.reverse() : diffs;
}

/**
 * Which file of a patch speaks for each path it names, once all of it is
 * applied. A path changed by several commits belongs to the last of them, and
 * a renamed file also owns its former names. A path not in the map is one the
 * patch leaves alone, a copy's source included.
 */
export function patchFileOwners<T extends DiffFile>(files: T[], diffs: T[][] = splitPatchDiffs(files)): Map<string, T> {
  // The names of one file share an entry, so its next change reaches them all at once.
  const owners = new Map<string, { file: T }>();
  for (const diff of diffs) {
    // All of a diff's files are named after the version before it.
    const changes = diff.map((file) => {
      const former = isCopiedFile(file) ? undefined : owners.get(file.oldPath ?? file.path);
      // Only a file that still has the name passes its others on; one that gave it up, or was deleted, keeps them.
      const continues = former && former.file.status !== "deleted" && file.status !== "added" && former.file.path === (file.oldPath ?? file.path);
      return { file, entry: continues ? former : { file } };
    });
    for (const { file, entry } of changes) {
      entry.file = file;
      if (!isCopiedFile(file)) owners.set(file.oldPath ?? file.path, entry);
    }
    // A file's own name outranks another file's former one.
    for (const { file, entry } of changes) owners.set(file.path, entry);
  }
  return new Map([...owners].map(([path, { file }]) => [path, file]));
}

/** Return true only when the complete source range is represented by one diff hunk. */
export function isLineRangeInPatch(
  patch: string,
  lineStart: number,
  lineEnd: number,
  side: "old" | "new",
): boolean {
  if (!Number.isInteger(lineStart) || !Number.isInteger(lineEnd) || lineStart < 1 || lineEnd < lineStart) {
    return false;
  }
  for (const line of displayPatch(patch).split("\n")) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    const start = Number(side === "old" ? match[1] : match[3]);
    const count = Number((side === "old" ? match[2] : match[4]) ?? "1");
    if (count === 0) continue;
    if (lineStart >= start && lineEnd <= start + count - 1) return true;
  }
  return false;
}
