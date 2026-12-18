/**
 * What, if anything, stands behind a caller-supplied patch
 * (`plannotator review --patch-file`).
 *
 * A patch review shows the patch, never a working tree. But it is usually
 * launched from the repository the patch was made for, and then the rest of
 * that repository can answer questions the patch cannot. `checkout` says that
 * was verified; `none` says nothing on disk may be presented as reviewed code.
 *
 * Runtime-agnostic: each server passes its own ReviewGitRuntime.
 */
import { createHash } from "node:crypto";
import { parseDiffToFiles, type DiffFile } from "@plannotator/core/diff-files";
import { applyPatchHunks, parsePatchHunks, type PatchHunk } from "./patch-hunks";
import { MAX_REVIEW_FILE_CONTENT_BYTES, readDiffSideBytes, type GitCommandOptions, type ReviewGitRuntime } from "./review-core";

export type PatchBacking =
  | { kind: "none" }
  | { kind: "checkout"; root: string };

export interface PatchBackedFile {
  oldContent: string | null;
  newContent: string | null;
}

const NONE: PatchBacking = { kind: "none" };
const UNAVAILABLE: PatchBackedFile = { oldContent: null, newContent: null };

/** In a partial clone, asking for an absent object fetches it: never prompt for that, and never wait long. */
const LOOKUP: GitCommandOptions = { interaction: "forbid", timeoutMs: 5_000 };

interface PatchedFile {
  file: DiffFile;
  hunks: PatchHunk[];
  /** Blob ids from git's `index` line, possibly abbreviated; null for a side that does not exist. */
  blobs: { old: string | null; new: string | null } | null;
  /** A submodule pointer names a commit of another repository, not a file. */
  isSubmodule: boolean;
}

function describePatchedFile(file: DiffFile): PatchedFile {
  // Content lines carry a marker, so only a header line can match at column 0.
  const index = /^index ([0-9a-f]{4,64})\.\.([0-9a-f]{4,64})(?: (\d+))?$/m.exec(file.patch);
  const id = (value: string) => (/^0+$/.test(value) ? null : value);
  return {
    file,
    hunks: parsePatchHunks(file.patch),
    blobs: index && {
      old: file.status === "added" ? null : id(index[1]!),
      new: file.status === "deleted" ? null : id(index[2]!),
    },
    isSubmodule: index?.[3] === "160000" || /^(?:new|deleted) file mode 160000$/m.test(file.patch),
  };
}

interface BlobInfo { id: string; size: number }

/** The full id and size of every named object, or null when any of them is not a blob in this repository. */
async function lookUpBlobs(git: ReviewGitRuntime, root: string, ids: string[]): Promise<BlobInfo[] | null> {
  const result = await git.runGit(["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
    ...LOOKUP, cwd: root, stdin: ids.map((id) => `${id}\n`).join(""),
  });
  if (result.exitCode !== 0) return null;
  const blobs = result.stdout.trim().split("\n").map((line) => /^([0-9a-f]{40,64}) blob (\d+)$/.exec(line));
  if (blobs.length !== ids.length) return null;
  const found: BlobInfo[] = [];
  for (const blob of blobs) {
    if (!blob) return null;
    found.push({ id: blob[1]!, size: Number(blob[2]) });
  }
  return found;
}

/** Keeps a BOM, as the patch does, so the text stays comparable with the patch's lines and hashes back to its id. */
const decodeText = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

async function readBlob(git: ReviewGitRuntime, root: string, blob: BlobInfo): Promise<string | null> {
  if (!git.runGitBytes || blob.size > MAX_REVIEW_FILE_CONTENT_BYTES) return null;
  const result = await git.runGitBytes(["cat-file", "blob", blob.id], { ...LOOKUP, cwd: root });
  return result.exitCode === 0 ? decodeText(result.stdout) : null;
}

/**
 * Whether the file the patch describes and `content` share text: some
 * non-blank line of that side at its own line number. Null when the side has
 * no such line, which proves nothing either way.
 */
function sharesPatchText(content: string, hunks: PatchHunk[], side: "old" | "new"): boolean | null {
  const lines = content.split("\n");
  let comparable = false;
  for (const hunk of hunks) {
    const start = side === "old" ? hunk.oldStart : hunk.newStart;
    for (const [i, line] of hunk[side].entries()) {
      if (!line.trim()) continue;
      comparable = true;
      if (lines[start - 1 + i] === line) return true;
    }
  }
  return comparable ? false : null;
}

/**
 * Is the repository around `cwd` the one this patch was made for?
 *
 * Yes only when it holds the old blob of EVERY file the patch changes, and the
 * patch's own text is found in one of them. The second check is what an
 * object id alone cannot give: git answers for the empty blob in any
 * repository, and a short abbreviated id can name an unrelated object.
 * Everything else (no git, a stale or unrelated clone, a plain `diff -u`, a
 * patch that only adds files) is `none`.
 */
export async function resolvePatchBacking(git: ReviewGitRuntime, patch: string, cwd: string): Promise<PatchBacking> {
  try {
    const bases: { id: string; hunks: PatchHunk[] }[] = [];
    for (const { file, hunks, blobs, isSubmodule } of parseDiffToFiles(patch).map(describePatchedFile)) {
      if (file.status === "added" || isSubmodule) continue;
      if (!blobs) {
        // A pure rename or mode change has no content to check; changed content without an id cannot be checked.
        if (hunks.length || /^(?:Binary files |GIT binary patch)/m.test(file.patch)) return NONE;
        continue;
      }
      if (blobs.old) bases.push({ id: blobs.old, hunks });
    }
    if (!bases.length) return NONE;

    const top = await git.runGit(["rev-parse", "--show-toplevel"], { ...LOOKUP, cwd });
    const root = top.exitCode === 0 ? top.stdout.trim() : "";
    if (!root) return NONE;

    const blobs = await lookUpBlobs(git, root, bases.map((base) => base.id));
    if (!blobs) return NONE;
    for (const [i, { hunks }] of bases.entries()) {
      if (!hunks.some((hunk) => hunk.old.some((line) => line.trim()))) continue;
      const content = await readBlob(git, root, blobs[i]!);
      if (content === null) continue;
      return sharesPatchText(content, hunks, "old") ? { kind: "checkout", root } : NONE;
    }
    return NONE;
  } catch {
    return NONE;
  }
}

function hasBlobId(content: string, id: string): boolean {
  const bytes = new TextEncoder().encode(content);
  return ["sha1", "sha256"].some((algorithm) =>
    createHash(algorithm).update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex").startsWith(id));
}

async function readWorktreeText(git: ReviewGitRuntime, root: string, path: string): Promise<string | null> {
  const read = await readDiffSideBytes(git, { kind: "worktree", path }, MAX_REVIEW_FILE_CONTENT_BYTES, root);
  return read.kind === "ok" ? decodeText(read.bytes) : null;
}

/**
 * Both sides of one file of a patch whose checkout was verified.
 *
 * A file the patch changes is read at the patch's own blob ids, so it shows
 * the reviewed version whether or not the patch is applied on disk. Both
 * sides or neither: a side is null alone only when the file is added or
 * deleted. A file the patch leaves alone is read from the working tree, which
 * refuses a symlink or a path that leaves the repository.
 */
export async function readPatchBackedFile(
  git: ReviewGitRuntime,
  root: string,
  patch: string,
  filePath: string,
  oldPath?: string,
): Promise<PatchBackedFile> {
  const files = parseDiffToFiles(patch);
  // A renamed file is also found by its old name. A copy's source is not part of the change.
  const renamedFrom = (file: DiffFile, path?: string) =>
    path !== undefined && file.oldPath === path && !/^copy from /m.test(file.patch);
  const changed = files.find((file) => file.path === filePath)
    ?? files.find((file) => renamedFrom(file, filePath) || renamedFrom(file, oldPath));
  if (!changed) {
    const content = await readWorktreeText(git, root, filePath);
    return content === null ? UNAVAILABLE : { oldContent: content, newContent: content };
  }

  const { hunks, blobs, isSubmodule } = describePatchedFile(changed);
  if (!blobs || isSubmodule) return UNAVAILABLE;
  const readId = async (id: string, side: "old" | "new") => {
    const found = await lookUpBlobs(git, root, [id]);
    const content = found && await readBlob(git, root, found[0]!);
    return content === null || sharesPatchText(content, hunks, side) === false ? null : content;
  };

  const oldContent = blobs.old ? await readId(blobs.old, "old") : null;
  if (blobs.old && oldContent === null) return UNAVAILABLE;
  let newContent: string | null = null;
  if (blobs.new) {
    // An unapplied patch's new blob usually exists nowhere yet, but the old
    // version plus the patch is that blob exactly when it hashes to its id.
    const applied = applyPatchHunks((oldContent ?? "").split("\n"), hunks)?.join("\n");
    if (applied !== undefined && hasBlobId(applied, blobs.new)) newContent = applied;
    newContent ??= await readId(blobs.new, "new");
    if (newContent === null) {
      const onDisk = await readWorktreeText(git, root, changed.path);
      if (onDisk !== null && hasBlobId(onDisk, blobs.new)) newContent = onDisk;
    }
    if (newContent === null) return UNAVAILABLE;
  }
  if (oldContent?.includes("\0") || newContent?.includes("\0")) return UNAVAILABLE;
  return { oldContent, newContent };
}
