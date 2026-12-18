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
import { isCopiedFile, parseDiffToFiles, patchFileHeader, patchFileOwners, splitPatchDiffs, type DiffFile } from "@plannotator/core/diff-files";
import { applyPatchHunks, isPatchResultIgnoringSpace, parsePatchHunks, type PatchHunk } from "./patch-hunks";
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

/** One file of one diff in the patch. */
export interface PatchSection {
  file: DiffFile;
  hunks: PatchHunk[];
  /** Blob ids from git's `index` line, possibly abbreviated; null for a side that does not exist. */
  blobs: { old: string | null; new: string | null } | null;
  /** The content does not change: a pure rename, copy or mode change, which has no `index` line. */
  sameContent: boolean;
  /** A submodule pointer names a commit of another repository, not a file. */
  isSubmodule: boolean;
  /** Which of the patch's diffs (commits) this belongs to. */
  diff: number;
}

export interface PatchSections {
  all: PatchSection[];
  /** See `patchFileOwners`: the section that has the last word on each path the patch names. */
  owners: Map<string, PatchSection>;
}

export function readPatchSections(patch: string): PatchSections {
  const files = parseDiffToFiles(patch);
  const all = splitPatchDiffs(files).flatMap((diff, i) => diff.map((file) => describeSection(file, i)));
  const sectionOf = new Map(all.map((section) => [section.file, section]));
  return {
    all,
    owners: new Map([...patchFileOwners(files)].map(([path, file]) => [path, sectionOf.get(file)!])),
  };
}

function describeSection(file: DiffFile, diff: number): PatchSection {
  const header = patchFileHeader(file.patch).join("\n");
  const index = /^index ([0-9a-f]{4,64})\.\.([0-9a-f]{4,64})(?: (\d+))?$/m.exec(header);
  const id = (value: string) => (/^0+$/.test(value) ? null : value);
  const hunks = parsePatchHunks(file.patch);
  return {
    file,
    hunks,
    blobs: index && {
      old: file.status === "added" ? null : id(index[1]!),
      new: file.status === "deleted" ? null : id(index[2]!),
    },
    sameContent: !index && !hunks.length && file.status !== "added" && file.status !== "deleted"
      && !/^(?:Binary files |GIT binary patch)/m.test(file.patch),
    isSubmodule: index?.[3] === "160000" || /^(?:new|deleted) file mode 160000$/m.test(header),
    diff,
  };
}

/** The name a section's file had before it. */
const formerPath = (section: PatchSection) => section.file.oldPath ?? section.file.path;

/** The last section of an earlier commit to write `path`. */
function earlierSection(sections: PatchSections, path: string, diff: number): PatchSection | undefined {
  return sections.all.filter((section) =>
    section.diff < diff && section.file.path === path && section.file.status !== "deleted").at(-1);
}

interface BlobInfo { id: string; size: number }

/** The blob each git object name resolves to in this repository, null when it is not one it holds. */
async function lookUpBlobs(git: ReviewGitRuntime, root: string, names: string[]): Promise<(BlobInfo | null)[]> {
  if (!names.length) return [];
  const result = await git.runGit(["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
    ...LOOKUP, cwd: root, stdin: names.map((name) => `${name}\n`).join(""),
  });
  const lines = result.stdout.trimEnd().split("\n");
  // Answers are matched to names by position.
  if (result.exitCode !== 0 || lines.length !== names.length) return names.map(() => null);
  return lines.map((line) => {
    const blob = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(line);
    return blob && { id: blob[1]!, size: Number(blob[2]) };
  });
}

/** Keeps a BOM, as the patch does, so the text stays comparable with the patch's lines and hashes back to its id. */
const decodeText = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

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

const isId = (blob: string | undefined, id: string | null) => !!blob && !!id && blob.startsWith(id);

/** The blobs each path has ever had, on any branch. Empty when the history cannot be read in time. */
async function blobsInHistory(git: ReviewGitRuntime, root: string, paths: string[]): Promise<Map<string, Set<string>>> {
  const result = await git.runGit([
    "--literal-pathspecs", "log", "--stdin", "--full-history", "--format=", "--no-show-signature",
    "--raw", "--no-abbrev", "--no-renames", "-z",
  ], {
    ...LOOKUP, cwd: root, config: { "log.showRoot": "true" }, stdin: `--all\nHEAD\n--\n${paths.map((path) => `${path}\n`).join("")}`,
  });
  const found = new Map<string, Set<string>>();
  if (result.exitCode !== 0) return found;
  for (const [, before, after, path] of result.stdout.matchAll(/:\d{6} \d{6} ([0-9a-f]+) ([0-9a-f]+) [A-Z]\d*\0([^\0]*)\0/g)) {
    const blobs = found.get(path!) ?? new Set();
    found.set(path!, blobs.add(before!).add(after!));
  }
  return found;
}

/**
 * Is the repository around `cwd` the one this patch was made for?
 *
 * Yes only when every file the patch changes is known there UNDER THAT PATH in
 * the version the patch starts from (or, once applied, the one it produces):
 * now, or at some point in its history when the checkout has moved on. An
 * object id alone proves nothing about where it belongs: an unrelated project
 * can hold the same file under another name, and `git diff --relative` names
 * paths that only exist below a folder. The patch's own text must also be
 * found in one of them, since every repository has the empty file.
 *
 * Everything else (no git, a stale or unrelated clone, a plain `diff -u`, a
 * patch that only adds files) is `none`.
 */
export async function resolvePatchBacking(git: ReviewGitRuntime, patch: string, cwd: string): Promise<PatchBacking> {
  try {
    const sections = readPatchSections(patch);
    const bases: { section: PatchSection; id: string }[] = [];
    for (const section of sections.all) {
      const { file, blobs, sameContent, isSubmodule, diff } = section;
      if (file.status === "added" || isSubmodule || sameContent) continue;
      if (!blobs) return NONE; // Changed content without an id cannot be checked.
      if (!blobs.old) continue;
      // A later commit of the patch starts from what an earlier one produces, which may exist nowhere yet.
      const produced = earlierSection(sections, formerPath(section), diff)?.blobs?.new;
      if (produced && (produced.startsWith(blobs.old) || blobs.old.startsWith(produced))) continue;
      if (/[\r\n]/.test(file.path + formerPath(section))) return NONE;
      bases.push({ section, id: blobs.old });
    }
    if (!bases.length) return NONE;

    const top = await git.runGit(["rev-parse", "--show-toplevel"], { ...LOOKUP, cwd });
    const root = top.exitCode === 0 ? top.stdout.trim() : "";
    if (!root) return NONE;

    const perBase = 5;
    const found = await lookUpBlobs(git, root, bases.flatMap(({ section, id }) => [
      id, `HEAD:${formerPath(section)}`, `:0:${formerPath(section)}`, `HEAD:${section.file.path}`, `:0:${section.file.path}`,
    ]));
    const unplaced: typeof bases = [];
    for (const [i, base] of bases.entries()) {
      const [blob, ...here] = found.slice(i * perBase, (i + 1) * perBase).map((info) => info?.id);
      if (!blob) return NONE;
      const [oldInHead, oldInIndex, newInHead, newInIndex] = here;
      const produced = base.section.blobs!.new;
      if (oldInHead !== blob && oldInIndex !== blob && !isId(newInHead, produced) && !isId(newInIndex, produced)) unplaced.push(base);
    }
    if (unplaced.length) {
      const history = await blobsInHistory(git, root, [...new Set(unplaced.map(({ section }) => formerPath(section)))]);
      for (const { section, id } of unplaced) {
        if (![...history.get(formerPath(section)) ?? []].some((blob) => isId(blob, id))) return NONE;
      }
    }

    for (const [i, { section }] of bases.entries()) {
      const blob = found[i * perBase]!;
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

/** Reads both sides of a patch's sections, each side at the version the patch names. */
class SectionReader {
  /** Blobs already read for the batch in hand, by the id the patch uses. */
  prefetched = new Map<string, Uint8Array>();

  constructor(
    private git: ReviewGitRuntime,
    private root: string,
    private sections: PatchSections,
    private maxBytes: number,
  ) {}

  private async blob(id: string): Promise<string | null> {
    const ready = this.prefetched.get(id);
    if (ready) return decodeText(ready);
    const [blob] = await lookUpBlobs(this.git, this.root, [id]);
    if (!blob || blob.size > this.maxBytes) return null;
    const bytes = (await readBlobs(this.git, this.root, [blob])).get(blob.id);
    return bytes ? decodeText(bytes) : null;
  }

  private worktree(path: string): Promise<string | null> {
    return readContainedText(this.git, this.root, path, this.maxBytes);
  }

  /** The version a section starts from; "" for a file it creates. */
  private async before(section: PatchSection): Promise<string | null> {
    const { file, blobs, sameContent, diff } = section;
    if (file.status === "added") return "";
    const name = formerPath(section);
    const earlier = earlierSection(this.sections, name, diff);
    if (blobs?.old) {
      const stored = await this.blob(blobs.old);
      if (stored !== null || !earlier) return stored;
      const produced = (await this.read(earlier)).newContent;
      return produced !== null && hasBlobId(produced, blobs.old) ? produced : null;
    }
    if (!sameContent) return null;
    // The same commit may change a copy's source, and the copy was taken before that.
    const changedSource = isCopiedFile(file)
      ? this.sections.all.find((other) => other.diff === diff && other !== section && !isCopiedFile(other.file) && formerPath(other) === name)
      : undefined;
    if (changedSource) return (await this.read(changedSource)).oldContent;
    if (earlier) return (await this.read(earlier)).newContent;
    // With no id to check, this is as good as any file the patch leaves alone. Applied, it has its new name.
    return await this.worktree(file.path) ?? (name === file.path ? null : await this.worktree(name));
  }

  /** Both sides or neither: a side is null alone only when the file is added or deleted. */
  async read(section: PatchSection): Promise<PatchBackedFile> {
    const { file, hunks, blobs, sameContent, isSubmodule } = section;
    if (isSubmodule) return UNAVAILABLE;
    const before = await this.before(section);
    if (before === null || before.includes("\0")) return UNAVAILABLE;
    if (sameContent) return { oldContent: before, newContent: before };
    if (file.status === "deleted") {
      return applyPatchHunks(before.split("\n"), hunks) ? { oldContent: before, newContent: null } : UNAVAILABLE;
    }
    if (!blobs?.new) return UNAVAILABLE;
    const after = await this.after(section, before, blobs.new);
    if (after === null || after.includes("\0")) return UNAVAILABLE;
    return { oldContent: file.status === "added" ? null : before, newContent: after };
  }

  private async after(section: PatchSection, before: string, id: string): Promise<string | null> {
    // An unapplied patch's new blob usually exists nowhere yet, but the old
    // version plus the patch is that blob exactly when it hashes to its id.
    const applied = applyPatchHunks(before.split("\n"), section.hunks)?.join("\n");
    if (applied !== undefined) {
      if (Buffer.byteLength(applied) > this.maxBytes) return null;
      if (hasBlobId(applied, id)) return applied;
    }
    // A patch made with `git diff -w` cannot produce it, but the repository may
    // hold it. One edited by hand cannot either, and then what the repository
    // holds is not what is being reviewed.
    const isReviewed = (content: string | null): content is string =>
      content !== null && isPatchResultIgnoringSpace(before, section.hunks, content);
    const stored = await this.blob(id);
    if (stored !== null) return isReviewed(stored) ? stored : null;
    const onDisk = await this.worktree(section.file.path);
    return isReviewed(onDisk) && hasBlobId(onDisk, id) ? onDisk : null;
  }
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
  if (section) return new SectionReader(git, root, sections, MAX_REVIEW_FILE_CONTENT_BYTES).read(section);
  const content = await readContainedText(git, root, filePath, MAX_REVIEW_FILE_CONTENT_BYTES);
  return content === null || content.includes("\0") ? UNAVAILABLE : { oldContent: content, newContent: content };
}

/**
 * The new version of each wanted section, one at a time and in order, null
 * where it cannot be verified. Only one batch of old versions is in memory at
 * once, however many files the patch changes.
 *
 * With `mentioning`, a version that cannot contain that text is skipped, which
 * its old bytes and the patch's new lines decide without rebuilding it.
 */
export async function* readPatchedVersions(
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  wanted: PatchSection[],
  maxBytes: number,
  mentioning?: string,
): AsyncGenerator<{ section: PatchSection; content: string | null }> {
  const reader = new SectionReader(git, root, sections, maxBytes);
  const ids = wanted.map((section) => section.blobs?.old ?? null);
  const known = ids.filter((id) => id !== null);
  const found = new Map((await lookUpBlobs(git, root, known)).map((blob, i) => [known[i]!, blob]));
  for (let next = 0; next < wanted.length;) {
    const batch = new Map<string, BlobInfo>();
    const start = next;
    for (let bytes = 0; next < wanted.length; next++) {
      const id = ids[next];
      const blob = id ? found.get(id) : null;
      if (!blob || blob.size > maxBytes) continue;
      if (batch.size && bytes + blob.size > READ_BATCH_BYTES) break;
      bytes += blob.size;
      batch.set(id!, blob);
    }
    const contents = await readBlobs(git, root, [...batch.values()]);
    reader.prefetched = new Map([...batch].flatMap(([id, blob]) => {
      const content = contents.get(blob.id);
      return content === undefined ? [] : [[id, content] as const];
    }));
    for (const section of wanted.slice(start, next)) {
      const old = section.blobs?.old ? reader.prefetched.get(section.blobs.old) : undefined;
      if (mentioning && old && !Buffer.from(old.buffer, old.byteOffset, old.byteLength).includes(mentioning)
        && !section.hunks.some((hunk) => hunk.new.some((line) => line.includes(mentioning)))) continue;
      yield { section, content: (await reader.read(section)).newContent };
    }
  }
}
