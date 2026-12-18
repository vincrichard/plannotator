/**
 * What, if anything, stands behind a caller-supplied patch
 * (`plannotator review --patch-file`).
 *
 * A patch review shows the patch, never a working tree. But it is usually
 * launched from the repository the patch was made for, and then the rest of
 * that repository can answer questions the patch cannot. `checkout` says that
 * was verified; `none` says nothing on disk may be presented as reviewed code.
 *
 * Runtime-agnostic: each server passes its own ReviewGitRuntime. Nothing here
 * contacts a remote, whatever the review's remote-check setting.
 */
import { createHash } from "node:crypto";
import { isSameBlobId, parseDiffToFiles } from "@plannotator/core/diff-files";
import { applyPatchHunks, isPatchResultIgnoringSpace, type PatchHunk } from "./patch-hunks";
import { describePatchFiles, type PatchSection, type PatchSections } from "./patch-sections";
import { MAX_REVIEW_FILE_CONTENT_BYTES, readContainedFileBytes, type GitCommandOptions, type ReviewGitRuntime } from "./review-core";

export type PatchBacking =
  | { kind: "none" }
  | { kind: "checkout"; root: string };

export interface PatchBackedFile {
  oldContent: string | null;
  newContent: string | null;
}

const NONE: PatchBacking = { kind: "none" };
const UNAVAILABLE: PatchBackedFile = { oldContent: null, newContent: null };

const LOOKUP: GitCommandOptions = { interaction: "forbid", lazyFetch: "forbid", timeoutMs: 5_000 };
/** Source text held at once while going through every file of a large patch. */
const READ_BATCH_BYTES = 2 * 1024 * 1024;
/** How long a blob the repository lacked is not looked for again; it may arrive with a fetch or a commit. */
const MISSING_FOR_MS = 10_000;

/** A review asks about the same patch over and over. */
let latest: { patch: string; sections: PatchSections } | undefined;

export function readPatchSections(patch: string): PatchSections {
  if (latest?.patch !== patch) latest = { patch, sections: describePatchFiles(parseDiffToFiles(patch)) };
  return latest.sections;
}

interface BlobInfo { id: string; size: number }

/** The blob each git object name resolves to in this repository, null when it is not one it holds. Empty when git fails. */
async function lookUpBlobs(git: ReviewGitRuntime, root: string, names: string[]): Promise<(BlobInfo | null)[]> {
  // Names go to git one per line; a blank one resolves to nothing.
  const lines = names.map((name) => (/[\r\n]/.test(name) ? "" : name));
  if (!names.length) return [];
  const result = await git.runGit(["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
    ...LOOKUP, cwd: root, stdin: lines.map((line) => `${line}\n`).join(""),
  });
  const answers = result.stdout.trimEnd().split("\n");
  // Answers are matched to names by position.
  if (result.exitCode !== 0 || answers.length !== names.length) return [];
  return answers.map((answer) => {
    const blob = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(answer);
    return blob && { id: blob[1]!, size: Number(blob[2]) };
  });
}

/** Answers about a patch's own blob ids and the files it moves, for as long as its sections are kept. */
const lookups = new WeakMap<PatchSections, {
  git: ReviewGitRuntime; root: string; found: Map<string, BlobInfo>; missing: Map<string, number>;
}>();

function lookupsFor(git: ReviewGitRuntime, root: string, sections: PatchSections) {
  let known = lookups.get(sections);
  if (known?.git !== git || known.root !== root) {
    known = { git, root, found: new Map(), missing: new Map() };
    lookups.set(sections, known);
  }
  const { found, missing } = known;
  const now = Date.now();
  return {
    found,
    isUnknown: (name: string) => !found.has(name) && now - (missing.get(name) ?? -Infinity) >= MISSING_FOR_MS,
    record(name: string, blob: BlobInfo | null | undefined) {
      if (blob) found.set(name, blob);
      else missing.set(name, now);
    },
  };
}

/** Looks up every id not already known with one git process. */
async function findBlobs(
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  ids: (string | null | undefined)[],
): Promise<(id: string) => BlobInfo | undefined> {
  const { found, isUnknown, record } = lookupsFor(git, root, sections);
  const unknown = [...new Set(ids)].filter((id): id is string => !!id && isUnknown(id));
  for (const [i, blob] of (await lookUpBlobs(git, root, unknown)).entries()) record(unknown[i]!, blob);
  return (id) => found.get(id);
}

/** Keeps a BOM, as the patch does, so the text stays comparable with the patch's lines and hashes back to its id. */
const decodeText = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

/** Items in order, in runs of at most READ_BATCH_BYTES (or one item). */
function* batched<T>(items: T[], sizeOf: (item: T) => number): Generator<T[]> {
  let batch: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = sizeOf(item);
    if (batch.length && bytes + size > READ_BATCH_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length) yield batch;
}

/** Reads blobs with one git process, by full id; the caller bounds how much that is. */
async function readBlobs(git: ReviewGitRuntime, root: string, blobs: BlobInfo[]): Promise<Map<string, Uint8Array>> {
  const contents = new Map<string, Uint8Array>();
  if (!git.runGitBytes || !blobs.length) return contents;
  const { exitCode, stdout } = await git.runGitBytes(["cat-file", "--batch"], {
    ...LOOKUP, cwd: root, stdin: blobs.map((blob) => `${blob.id}\n`).join(""),
  });
  if (exitCode !== 0) return contents;
  // Each answer is "<id> blob <size>\n<bytes>\n".
  for (let at = 0; at < stdout.length;) {
    const start = stdout.indexOf(10, at) + 1;
    const header = /^(\S+) blob (\d+)$/.exec(decodeText(stdout.subarray(at, start - 1)));
    if (!start || !header) break;
    const end = start + Number(header[2]);
    contents.set(header[1]!, stdout.subarray(start, end));
    at = end + 1;
  }
  return contents;
}

/** Whether the file holds some non-blank old line of the patch at its own number. Null when the patch shows none. */
function holdsPatchText(content: string, hunks: PatchHunk[]): boolean | null {
  const lines = content.split("\n");
  let comparable = false;
  for (const { oldStart, old } of hunks) {
    for (const [i, line] of old.entries()) {
      if (!line.trim()) continue;
      comparable = true;
      if (lines[oldStart - 1 + i] === line) return true;
    }
  }
  return comparable ? false : null;
}

interface PathHistory {
  /** Every blob the path has ever had. */
  held: Set<string>;
  /** Those it had when it came into being, under a name that was free. */
  created: Set<string>;
}

/** What each path has been, on any branch. Null when the history cannot be read in time. */
async function readHistory(git: ReviewGitRuntime, root: string, paths: string[]): Promise<Map<string, PathHistory> | null> {
  const result = await git.runGit([
    // Git before 2.42 refuses options on stdin, so only the paths go there.
    "--literal-pathspecs", "log", "--all", "HEAD", "--stdin", "--full-history", "--format=", "--no-show-signature",
    // A merge's own result is in no ordinary commit.
    "--diff-merges=first-parent", "--raw", "--no-abbrev", "--no-renames", "-z",
    "--", // HEAD is a revision even where a file has that name.
  ], {
    ...LOOKUP, cwd: root, config: { "log.showRoot": "true" }, stdin: `--\n${paths.map((path) => `${path}\n`).join("")}`,
  });
  const found = new Map<string, PathHistory>();
  if (result.exitCode !== 0) return null;
  for (const [, before, after, change, path] of result.stdout.matchAll(/:\d{6} \d{6} ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*\0([^\0]*)\0/g)) {
    const history = found.get(path!) ?? { held: new Set(), created: new Set() };
    found.set(path!, history);
    history.held.add(before!).add(after!);
    if (change === "A") history.created.add(after!);
  }
  return found;
}

/**
 * Is the repository around `cwd` the one this patch was made for?
 *
 * Yes only when every file the patch changes is known there UNDER ITS PATH in
 * the version the patch starts from: now, or at some point in its history when
 * the patch is applied or the checkout has moved on. An object id alone proves
 * nothing about where it belongs: an unrelated project can hold the same file
 * under another name, and `git diff --relative` names paths that only exist
 * below a folder. Nor does holding what the patch produces, which may be the
 * empty file every repository has. The patch's own text must also be found in
 * one of them.
 *
 * Everything else (no git, a stale or unrelated clone, a plain `diff -u`, a
 * patch that only adds files) is `none`.
 */
export async function resolvePatchBacking(git: ReviewGitRuntime, patch: string, cwd: string): Promise<PatchBacking> {
  try {
    const sections = readPatchSections(patch);
    const bases: { section: PatchSection; id: string; path: string }[] = [];
    for (const section of sections.all) {
      const { file, blobs, sameContent, isSubmodule, from } = section;
      if (file.status === "added" || isSubmodule || sameContent) continue;
      if (!blobs) return NONE; // Changed content without an id cannot be checked.
      if (!blobs.old) continue;
      // A later commit of the patch starts from what an earlier one produces, which may exist nowhere yet.
      if (from.writer?.blobs?.new && isSameBlobId(from.writer.blobs.new, blobs.old)) continue;
      if (/[\r\n]/.test(from.path)) return NONE;
      bases.push({ section, id: blobs.old, path: from.path });
    }
    if (!bases.length) return NONE;

    const top = await git.runGit(["rev-parse", "--show-toplevel"], { ...LOOKUP, cwd });
    const root = top.exitCode === 0 ? top.stdout.trim() : "";
    if (!root) return NONE;

    const blobOf = await findBlobs(git, root, sections, bases.map(({ id }) => id));
    if (!bases.every(({ id }) => blobOf(id))) return NONE;
    let unplaced = bases;
    // The index first: git finds a path there directly, but reads a whole folder of HEAD for each.
    for (const tree of [":0", "HEAD"]) {
      const here = await lookUpBlobs(git, root, unplaced.map(({ path }) => `${tree}:${path}`));
      unplaced = unplaced.filter(({ id }, i) => here[i]?.id !== blobOf(id)!.id);
    }
    if (unplaced.length) {
      const history = await readHistory(git, root, [...new Set(unplaced.map(({ path }) => path))]);
      if (!unplaced.every(({ id, path }) => history?.get(path)?.held.has(blobOf(id)!.id))) return NONE;
    }

    for (const { section, id } of bases) {
      const blob = blobOf(id)!;
      if (blob.size > MAX_REVIEW_FILE_CONTENT_BYTES || !section.hunks.some((hunk) => hunk.old.some((line) => line.trim()))) continue;
      const content = (await readBlobs(git, root, [blob])).get(blob.id);
      if (content === undefined) continue;
      return holdsPatchText(decodeText(content), section.hunks) ? { kind: "checkout", root } : NONE;
    }
    return NONE;
  } catch {
    return NONE;
  }
}

function hasBlobId(content: string, id: string): boolean {
  const header = `blob ${Buffer.byteLength(content)}\0`;
  return ["sha1", "sha256"].some((algorithm) =>
    createHash(algorithm).update(header).update(content, "utf8").digest("hex").startsWith(id));
}

/** One file of a checkout as text, never through a symlink or out of `root`. */
export async function readContainedText(git: ReviewGitRuntime, root: string, path: string, maxBytes: number): Promise<string | null> {
  const read = await readContainedFileBytes(git, root, path, maxBytes);
  return read.kind === "ok" ? decodeText(read.bytes) : null;
}

/** A pure rename or copy of a base file whose id the patch never names. */
interface UnnamedSource { from: string; to: string }

/** How to get the version a section starts from: a stored one, taken through what earlier commits did to it. */
interface Origin {
  stored: BlobInfo | "empty" | UnnamedSource;
  steps: PatchSection[];
}

/** Blob ids a section's origin may be found at, its own and those of every earlier commit that led to it. */
function originIds(section: PatchSection, { base }: PatchSections): (string | null | undefined)[] {
  const ids: (string | null | undefined)[] = [];
  let at: PatchSection | undefined = section;
  for (; at; at = at.from.writer) {
    ids.push(at.blobs?.old);
    if (at.sameContent && !at.from.writer) ids.push(base.get(at.from.path));
  }
  return ids;
}

function findOrigin(section: PatchSection, { base }: PatchSections, blobOf: (id: string) => BlobInfo | undefined): Origin | null {
  const steps: PatchSection[] = [];
  for (let at = section; !at.isSubmodule;) {
    if (at.file.status === "added") return { stored: "empty", steps };
    if (!at.blobs && !at.sameContent) return null;
    const { writer, path } = at.from;
    const id = at.blobs?.old ?? (writer ? undefined : base.get(path));
    const blob = id ? blobOf(id) : undefined;
    if (blob) return { stored: blob, steps };
    if (!writer) return id ? null : { stored: { from: path, to: section.file.path }, steps };
    steps.unshift(writer);
    at = writer;
  }
  return null;
}

/**
 * The blobs behind pure renames and copies that carry no id. What HEAD holds
 * under either name may be another branch's file or a later edit, so the
 * history has to settle which version was moved. Only tracked content counts,
 * and null means nothing settles it: what other files look like there is no
 * evidence about this one.
 */
async function findUnnamedSources(
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  sources: UnnamedSource[],
): Promise<(BlobInfo | null)[]> {
  const { owners, base } = sections;
  const found = await lookUpBlobs(git, root, sources.flatMap(({ from, to }) => [`HEAD:${from}`, `HEAD:${to}`, `:0:${from}`]));
  /** The patch itself gives this name to one file before it and to another after it. */
  const isReused = (path: string) => {
    const owner = owners.get(path)?.file;
    return base.has(path) && owner?.path === path && owner.status !== "deleted";
  };
  const moves: MovedFile[] = [];
  const answers = sources.map((source, i): BlobInfo | MovedFile | null => {
    const { from, to } = source;
    const [committed = null, newName = null, staged = null] = found.slice(i * 3, i * 3 + 3);
    const oldName = committed ?? (newName ? null : staged);
    if (from === to) return oldName; // The same file with or without the patch.
    if (isReused(from) || isReused(to)) return null;
    // Another file under the new name leaves two candidates.
    const move = { from, to, here: !newName || newName.id === oldName?.id ? oldName : null };
    moves.push(move);
    return move;
  });
  const movedBlob = await findMovedBlobs(git, root, sections, moves);
  return answers.map((answer) => answer && ("from" in answer ? movedBlob(answer) ?? null : answer));
}

/** `here` is the version the checkout has of it, when it is the only candidate there. */
interface MovedFile extends UnnamedSource { here: BlobInfo | null }

/**
 * What each file was when it got its new name: a blob its old name had, and
 * the only such blob that name, or one the patch gave it on the way, was ever
 * created with. A move the history does not have is taken from the checkout
 * when the old name never held anything else. A file that came by its name
 * otherwise is left out.
 */
async function findMovedBlobs(
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  moves: MovedFile[],
): Promise<(move: MovedFile) => BlobInfo | undefined> {
  const { found, isUnknown, record } = lookupsFor(git, root, sections);
  const key = ({ from, to, here }: MovedFile) => `${from}\0${to}\0${here?.id ?? ""}`;
  const unknown = moves.filter((move) => isUnknown(key(move)));
  if (!unknown.length) return (move) => found.get(key(move));
  const namesFrom = new Map<string, Set<string>>();
  for (const { file, from, sameContent } of sections.all) {
    if (sameContent && !from.writer) namesFrom.set(from.path, (namesFrom.get(from.path) ?? new Set()).add(file.path));
  }
  const history = await readHistory(git, root, [...new Set(unknown.flatMap(({ from, to }) => [from, to, ...namesFrom.get(from) ?? []]))]);
  const ids = unknown.map(({ from, to, here }) => {
    if (!history) return "";
    const held = history.get(from)?.held ?? new Set();
    const names = new Set(namesFrom.get(from)).add(to);
    const moved = new Set([...names].flatMap((name) => [...history.get(name)?.created ?? []]).filter((id) => held.has(id)));
    if (moved.size) return moved.size === 1 ? [...moved][0]! : "";
    return here && [...held].every((id) => id === here.id || /^0+$/.test(id)) ? here.id : "";
  });
  const blobs = await lookUpBlobs(git, root, ids);
  for (const [i, move] of unknown.entries()) record(key(move), blobs[i]);
  return (move) => found.get(key(move));
}

/** What a section makes of `before`, when that is exactly the version the patch names. */
function applySection(section: PatchSection, before: string, maxBytes: number): string | null {
  const after = section.blobs?.new ? applyPatchHunks(before.split("\n"), section.hunks)?.join("\n") : undefined;
  return after !== undefined && Buffer.byteLength(after) <= maxBytes && hasBlobId(after, section.blobs!.new!) ? after : null;
}

function rebuildStart(section: PatchSection, stored: string, steps: PatchSection[], maxBytes: number): string | null {
  let content: string | null = stored;
  for (const step of steps) {
    content = applySection(step, content, maxBytes);
    if (content === null) return null;
  }
  if (content.includes("\0") || (steps.length && section.blobs?.old && !hasBlobId(content, section.blobs.old))) return null;
  return content;
}

/** Both sides of a section from the version it starts from, or null when only a copy of the result can tell. */
function finishSection(section: PatchSection, before: string, maxBytes: number): PatchBackedFile | null {
  const { file, hunks, blobs, sameContent } = section;
  if (sameContent) return { oldContent: before, newContent: before };
  if (file.status === "deleted") {
    return applyPatchHunks(before.split("\n"), hunks) ? { oldContent: before, newContent: null } : UNAVAILABLE;
  }
  if (!blobs?.new) return UNAVAILABLE;
  // An unapplied patch's new blob usually exists nowhere yet, but the old
  // version plus the patch is that blob exactly when it hashes to its id.
  const after = applySection(section, before, maxBytes);
  return after === null ? null : sidesOf(section, before, after);
}

const sidesOf = ({ file }: PatchSection, before: string, after: string): PatchBackedFile =>
  after.includes("\0") ? UNAVAILABLE : { oldContent: file.status === "added" ? null : before, newContent: after };

/**
 * Both sides of each wanted section, in order, each at the version the patch
 * names; `UNAVAILABLE` where that cannot be verified. A side is null alone
 * only when the file is added or deleted.
 *
 * Git runs a few times per READ_BATCH_BYTES of old versions, never per file or
 * per commit, and only one such batch is in memory at once. With `mentioning`,
 * a section whose new version cannot contain that text is left out, which its
 * stored bytes and the patch's new lines decide without rebuilding it.
 */
export async function* readPatchSectionFiles(
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  wanted: PatchSection[],
  maxBytes: number,
  mentioning?: string,
): AsyncGenerator<{ section: PatchSection; file: PatchBackedFile }> {
  const blobOf = await findBlobs(git, root, sections, wanted.flatMap((section) => originIds(section, sections)));
  const origins = wanted.map((section) => findOrigin(section, sections, blobOf));
  const unnamed = origins.map((origin) => origin?.stored).filter((stored): stored is UnnamedSource => typeof stored === "object" && "from" in stored);
  const sources = new Map((await findUnnamedSources(git, root, sections, unnamed)).map((blob, i) => [unnamed[i]!, blob]));
  const reads = wanted.map((section, i) => {
    const { stored, steps = [] } = origins[i] ?? {};
    const blob = typeof stored === "object" && "from" in stored ? sources.get(stored) : stored;
    return { section, steps, stored: blob && blob !== "empty" && blob.size > maxBytes ? undefined : blob };
  });
  const sizeOf = (stored: BlobInfo | "empty" | null | undefined) => (stored && stored !== "empty" ? stored.size : 0);
  const mentions = (section: PatchSection) => section.hunks.some((hunk) => hunk.new.some((line) => line.includes(mentioning!)));

  for (const batch of batched(reads, ({ stored }) => sizeOf(stored))) {
    const contents = await readBlobs(git, root, batch.flatMap(({ stored }) => (stored && stored !== "empty" ? [stored] : [])));
    const files = new Map<PatchSection, PatchBackedFile>();
    const unproven = new Map<PatchSection, string>();
    for (const { section, stored, steps } of batch) {
      const bytes = stored === "empty" ? new Uint8Array() : stored && contents.get(stored.id);
      if (bytes && mentioning && !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(mentioning)
        && ![...steps, section].some(mentions)) continue;
      const before = bytes ? rebuildStart(section, decodeText(bytes), steps, maxBytes) : null;
      const file = before === null ? UNAVAILABLE : finishSection(section, before, maxBytes);
      if (file === null) unproven.set(section, before!);
      files.set(section, file ?? UNAVAILABLE);
    }
    for (const [section, after] of await readResults(git, root, sections, [...unproven.keys()], maxBytes)) {
      // A patch made with `git diff -w` cannot produce its result, but the
      // repository may hold it. One edited by hand cannot either, and then what
      // the repository holds is not what is being reviewed.
      const before = unproven.get(section)!;
      if (isPatchResultIgnoringSpace(before, section.hunks, after)) files.set(section, sidesOf(section, before, after));
    }
    for (const [section, file] of files) yield { section, file };
  }
}

/** The version each section produces, where the repository or the working tree holds it. */
async function readResults(git: ReviewGitRuntime, root: string, sections: PatchSections, wanted: PatchSection[], maxBytes: number): Promise<Map<PatchSection, string>> {
  const results = new Map<PatchSection, string>();
  const blobOf = await findBlobs(git, root, sections, wanted.map(({ blobs }) => blobs!.new));
  const stored = wanted.flatMap((section) => {
    const blob = blobOf(section.blobs!.new!);
    return blob && blob.size <= maxBytes ? [{ section, blob }] : [];
  });
  for (const batch of batched(stored, ({ blob }) => blob.size)) {
    const contents = await readBlobs(git, root, batch.map(({ blob }) => blob));
    for (const { section, blob } of batch) {
      const bytes = contents.get(blob.id);
      if (bytes) results.set(section, decodeText(bytes));
    }
  }
  for (const section of wanted) {
    if (results.has(section)) continue;
    const onDisk = await readContainedText(git, root, section.file.path, maxBytes);
    if (onDisk !== null && hasBlobId(onDisk, section.blobs!.new!)) results.set(section, onDisk);
  }
  return results;
}

/**
 * Both sides of one file of a patch whose checkout was verified.
 *
 * A file the patch changes is read at the patch's own blob ids, so it shows
 * the reviewed version whether or not the patch is applied on disk. When
 * several commits of the patch change it, both sides are those of the last
 * one. A file the patch leaves alone is read from the working tree, which
 * refuses a symlink or a path that leaves the repository.
 */
export async function readPatchBackedFile(
  git: ReviewGitRuntime,
  root: string,
  patch: string,
  filePath: string,
  oldPath?: string,
): Promise<PatchBackedFile> {
  const sections = readPatchSections(patch);
  const section = sections.owners.get(filePath) ?? (oldPath === undefined ? undefined : sections.owners.get(oldPath));
  if (section) {
    for await (const { file } of readPatchSectionFiles(git, root, sections, [section], MAX_REVIEW_FILE_CONTENT_BYTES)) return file;
  }
  const content = await readContainedText(git, root, filePath, MAX_REVIEW_FILE_CONTENT_BYTES);
  return content === null || content.includes("\0") ? UNAVAILABLE : { oldContent: content, newContent: content };
}
