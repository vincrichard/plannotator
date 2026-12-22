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

import { applyPatchHunks, isPatchResultIgnoringSpace } from "./patch-hunks";
import type { PatchHunk } from "./patch-hunks";
import { describePatchFiles } from "./patch-sections";
import type { PatchSection, PatchSections } from "./patch-sections";
import { required, hasValue } from "./project.ts";
import {
  MAX_REVIEW_FILE_CONTENT_BYTES,
  readContainedFileBytes,
} from "./review-core";
import type { GitCommandOptions, ReviewGitRuntime } from "./review-core";
import { inOrder, sequential } from "./single-flight";

export type PatchBacking =
  | { kind: "none" }
  | { kind: "checkout"; root: string };

export interface PatchBackedFile {
  oldContent: string | null;
  newContent: string | null;
}

const NONE: PatchBacking = { kind: "none" };
const UNAVAILABLE: PatchBackedFile = { oldContent: null, newContent: null };

const LOOKUP: GitCommandOptions = {
  interaction: "forbid",
  lazyFetch: "forbid",
  timeoutMs: 5000,
};
/** Source text held at once while going through every file of a large patch. */
const READ_BATCH_BYTES = 2 * 1024 * 1024;
/** How long a blob the repository lacked is not looked for again; it may arrive with a fetch or a commit. */
const MISSING_FOR_MS = 10_000;

/** A review asks about the same patch over and over. */
let latest: { patch: string; sections: PatchSections } | undefined;

export const readPatchSections = (patch: string): PatchSections => {
  if (latest?.patch !== patch) {
    latest = { patch, sections: describePatchFiles(parseDiffToFiles(patch)) };
  }
  return latest.sections;
};

interface BlobInfo {
  id: string;
  size: number;
}

/** The blob each git object name resolves to in this repository, null when it is not one it holds. Empty when git fails. */
const lookUpBlobs = async (
  git: ReviewGitRuntime,
  root: string,
  names: string[]
): Promise<(BlobInfo | null)[]> => {
  // Names go to git one per line; a blank one resolves to nothing.
  const lines = names.map((name) => (/[\r\n]/u.test(name) ? "" : name));
  if (!names.length) {
    return [];
  }
  const result = await git.runGit(
    ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
    {
      ...LOOKUP,
      cwd: root,
      stdin: lines.map((line) => `${line}\n`).join(""),
    }
  );
  const answers = result.stdout.trimEnd().split("\n");
  // Answers are matched to names by position.
  if (result.exitCode !== 0 || answers.length !== names.length) {
    return [];
  }
  return answers.map((answer) => {
    const blob = /^(?<id>[0-9a-f]{40,64}) blob (?<size>\d+)$/u.exec(answer);
    return hasValue(blob?.[1]) && hasValue(blob[2])
      ? { id: blob[1], size: Number(blob[2]) }
      : null;
  });
};

/** Answers about a patch's own blob ids, for as long as its sections are kept. */
const lookups = new WeakMap<
  PatchSections,
  {
    git: ReviewGitRuntime;
    root: string;
    found: Map<string, BlobInfo>;
    missing: Map<string, number>;
  }
>();

const lookupsFor = (
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections
) => {
  let known = lookups.get(sections);
  if (known?.git !== git || known.root !== root) {
    known = { git, root, found: new Map(), missing: new Map() };
    lookups.set(sections, known);
  }
  const { found, missing } = known;
  const now = Date.now();
  return {
    found,
    isUnknown: (name: string) =>
      !found.has(name) &&
      now - (missing.get(name) ?? -Infinity) >= MISSING_FOR_MS,
    record: (name: string, blob: BlobInfo | null | undefined) => {
      if (blob) {
        found.set(name, blob);
      } else {
        missing.set(name, now);
      }
    },
  };
};

/** Looks up every id not already known with one git process. */
const findBlobs = async (
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  ids: (string | null | undefined)[]
): Promise<(id: string) => BlobInfo | undefined> => {
  const { found, isUnknown, record } = lookupsFor(git, root, sections);
  const unknown = [...new Set(ids)].filter(
    (id): id is string => hasValue(id) && isUnknown(id)
  );
  const lookUpBlobsResult = await lookUpBlobs(git, root, unknown);
  for (const [i, blob] of lookUpBlobsResult.entries()) {
    const id = unknown[i];
    if (id !== undefined) {
      record(id, blob);
    }
  }
  return (id) => found.get(id);
};

/** Keeps a BOM, as the patch does, so the text stays comparable with the patch's lines and hashes back to its id. */
const decodeText = (bytes: Uint8Array) =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

/** Items in order, in runs of at most READ_BATCH_BYTES (or one item).
 * @yields {string[]} A bounded batch.
 */
const batched = function* batched<T>(
  items: T[],
  sizeOf: (item: T) => number
): Generator<T[]> {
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
  if (batch.length) {
    yield batch;
  }
};

/** Reads blobs with one git process, by full id; the caller bounds how much that is. */
const readBlobs = async (
  git: ReviewGitRuntime,
  root: string,
  blobs: BlobInfo[]
): Promise<Map<string, Uint8Array>> => {
  const contents = new Map<string, Uint8Array>();
  if (!git.runGitBytes || !blobs.length) {
    return contents;
  }
  const { exitCode, stdout } = await git.runGitBytes(["cat-file", "--batch"], {
    ...LOOKUP,
    cwd: root,
    stdin: blobs.map((blob) => `${blob.id}\n`).join(""),
  });
  if (exitCode !== 0) {
    return contents;
  }
  // Each answer is "<id> blob <size>\n<bytes>\n".
  for (let at = 0; at < stdout.length;) {
    const start = stdout.indexOf(10, at) + 1;
    const header = /^(?<spec>\S+) blob (?<size>\d+)$/u.exec(
      decodeText(stdout.subarray(at, start - 1))
    );
    if (!start || !hasValue(header?.[1]) || !hasValue(header[2])) {
      break;
    }
    const end = start + Number(header[2]);
    contents.set(header[1], stdout.subarray(start, end));
    at = end + 1;
  }
  return contents;
};

/** Whether the file holds some non-blank old line of the patch at its own number. Null when the patch shows none. */
const holdsPatchText = (
  content: string,
  hunks: PatchHunk[]
): boolean | null => {
  const lines = content.split("\n");
  let comparable = false;
  for (const { oldStart, old } of hunks) {
    for (const [i, line] of old.entries()) {
      if (!line.trim()) {
        continue;
      }
      comparable = true;
      if (lines[oldStart - 1 + i] === line) {
        return true;
      }
    }
  }
  return comparable ? false : null;
};

/** Every blob each path has ever had, on any branch. Null when the history cannot be read in time. */
const readHistory = async (
  git: ReviewGitRuntime,
  root: string,
  paths: string[]
): Promise<Map<string, Set<string>> | null> => {
  const result = await git.runGit(
    [
      // Git before 2.42 refuses options on stdin, so only the paths go there.
      "--literal-pathspecs",
      "log",
      "--all",
      "HEAD",
      "--stdin",
      "--full-history",
      "--format=",
      "--no-show-signature",
      // A merge's own result is in no ordinary commit.
      "--diff-merges=first-parent",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      "-z",
      // HEAD is a revision even where a file has that name.
      "--",
    ],
    {
      ...LOOKUP,
      cwd: root,
      config: { "log.showRoot": "true" },
      stdin: `--\n${paths.map((path) => `${path}\n`).join("")}`,
    }
  );
  if (result.exitCode !== 0) {
    return null;
  }
  const held = new Map<string, Set<string>>();
  for (const [, before, after, path] of result.stdout.matchAll(
    /:\d{6} \d{6} (?<before>[0-9a-f]+) (?<after>[0-9a-f]+) [A-Z]\d*\0(?<path>[^\0]*)\0/gu
  )) {
    if (before === undefined || after === undefined || path === undefined) {
      continue;
    }
    held.set(path, (held.get(path) ?? new Set()).add(before).add(after));
  }
  return held;
};

/**
 * Is the repository around `cwd` the one this patch was made for?
 *
 * Yes only when every file the patch changes is known there UNDER ITS PATH (its
 * name in the patch's base, or the one its change starts from) in the version
 * the patch starts from: now, or at some point in its history when the patch is
 * applied or the checkout has moved on. An object id alone proves
 * nothing about where it belongs: an unrelated project can hold the same file
 * under another name, and `git diff --relative` names paths that only exist
 * below a folder. Nor does holding what the patch produces, which may be the
 * empty file every repository has. The patch's own text must also be found in
 * one of them.
 *
 * Everything else (no git, a stale or unrelated clone, a plain `diff -u`, a
 * patch that only adds files) is `none`.
 */
export const resolvePatchBacking = async (
  git: ReviewGitRuntime,
  patch: string,
  cwd: string
): Promise<PatchBacking> => {
  try {
    const sections = readPatchSections(patch);
    const bases: { section: PatchSection; id: string; paths: string[] }[] = [];
    const collectBases = (): boolean => {
      for (const section of sections.all) {
        const { file, blobs, sameContent, isSubmodule, from } = section;
        if (file.status === "added" || isSubmodule || sameContent) {
          continue;
        }
        if (!blobs) {
          return false;
          // Changed content without an id cannot be checked.
        }
        if (!hasValue(blobs.old)) {
          continue;
        }
        // A later commit of the patch starts from what an earlier one produces, which may exist nowhere yet.
        if (
          hasValue(from.writer?.blobs?.new) &&
          isSameBlobId(from.writer.blobs.new, blobs.old)
        ) {
          continue;
        }
        // A commit left out of the series may have changed the file after the patch only moved it.
        const paths = [...new Set([from.path, file.oldPath ?? file.path])];
        if (paths.some((path) => /[\r\n]/u.test(path))) {
          return false;
        }
        bases.push({ section, id: blobs.old, paths });
      }
      return true;
    };
    if (!collectBases()) {
      return NONE;
    }

    if (!bases.length) {
      return NONE;
    }

    const top = await git.runGit(["rev-parse", "--show-toplevel"], {
      ...LOOKUP,
      cwd,
    });
    const root = top.exitCode === 0 ? top.stdout.trim() : "";
    if (!root) {
      return NONE;
    }

    const blobOf = await findBlobs(
      git,
      root,
      sections,
      bases.map(({ id }) => id)
    );
    if (!bases.every(({ id }) => blobOf(id))) {
      return NONE;
    }
    let unplaced = bases;
    // The index first: git finds a path there directly, but reads a whole folder of HEAD for each.
    await inOrder([":0", "HEAD"], async (tree) => {
      const names = unplaced.flatMap(({ paths }) => paths);
      const lookUpBlobsResult2 = await lookUpBlobs(
        git,
        root,
        names.map((path) => `${tree}:${path}`)
      );
      const here = new Map(
        lookUpBlobsResult2.map((blob, i) => [names[i], blob?.id])
      );
      unplaced = unplaced.filter(
        ({ id, paths }) =>
          !paths.some((path) => here.get(path) === required(blobOf(id)).id)
      );
    });
    if (unplaced.length) {
      const history = await readHistory(git, root, [
        ...new Set(unplaced.flatMap(({ paths }) => paths)),
      ]);
      if (
        !unplaced.every(({ id, paths }) =>
          paths.some(
            (path) => history?.get(path)?.has(required(blobOf(id)).id) === true
          )
        )
      ) {
        return NONE;
      }
    }

    for await (const { section, id } of sequential(bases)) {
      const blob = required(blobOf(id));
      if (
        blob.size > MAX_REVIEW_FILE_CONTENT_BYTES ||
        !section.hunks.some((hunk) => hunk.old.some((line) => line.trim()))
      ) {
        continue;
      }
      const blobsResult = await readBlobs(git, root, [blob]);
      const content = blobsResult.get(blob.id);
      if (content === undefined) {
        continue;
      }
      return holdsPatchText(decodeText(content), section.hunks) === true
        ? { kind: "checkout", root }
        : NONE;
    }
    return NONE;
  } catch {
    return NONE;
  }
};

const hasBlobId = (content: string, id: string): boolean => {
  const header = `blob ${Buffer.byteLength(content)}\0`;
  return ["sha1", "sha256"].some((algorithm) =>
    createHash(algorithm)
      .update(header)
      .update(content, "utf-8")
      .digest("hex")
      .startsWith(id)
  );
};

/** One file of a checkout as text, never through a symlink or out of `root`. */
export const readContainedText = async (
  git: ReviewGitRuntime,
  root: string,
  path: string,
  maxBytes: number
): Promise<string | null> => {
  const read = await readContainedFileBytes(git, root, path, maxBytes);
  return read.kind === "ok" ? decodeText(read.bytes) : null;
};

/** How to get the version a section starts from: a stored one, taken through what earlier commits did to it. */
interface Origin {
  stored: BlobInfo | "empty";
  steps: PatchSection[];
}

/** Blob ids a section's origin may be found at, its own and those of every earlier commit that led to it. */
const originIds = (section: PatchSection): (string | null | undefined)[] => {
  const ids: (string | null | undefined)[] = [];
  for (let at: PatchSection | undefined = section; at; at = at.from.writer) {
    ids.push(at.blobs?.old);
  }
  return ids;
};

/**
 * Null for a section that names no blob (see `contentSource`).
 */
const findOrigin = (
  section: PatchSection,
  blobOf: (id: string) => BlobInfo | undefined
): Origin | null => {
  if (section.isBinary) {
    return null;
  }
  const steps: PatchSection[] = [];
  for (let at = section; at.blobs && !at.isSubmodule;) {
    if (at.file.status === "added") {
      return { stored: "empty", steps };
    }
    const blob = hasValue(at.blobs.old) ? blobOf(at.blobs.old) : undefined;
    if (blob) {
      return { stored: blob, steps };
    }
    const { writer } = at.from;
    if (!writer) {
      return null;
    }
    steps.unshift(writer);
    at = writer;
  }
  return null;
};

/** What a section makes of `before`, when that is exactly the version the patch names. */
const applySection = (
  section: PatchSection,
  before: string,
  maxBytes: number
): string | null => {
  const after = hasValue(section.blobs?.new)
    ? applyPatchHunks(before.split("\n"), section.hunks)?.join("\n")
    : undefined;
  return after !== undefined &&
    Buffer.byteLength(after) <= maxBytes &&
    hasBlobId(after, required(required(section.blobs).new))
    ? after
    : null;
};

const rebuildStart = (
  section: PatchSection,
  stored: string,
  steps: PatchSection[],
  maxBytes: number
): string | null => {
  let content: string | null = stored;
  for (const step of steps) {
    content = applySection(step, content, maxBytes);
    if (content === null) {
      return null;
    }
  }
  if (
    content.includes("\0") ||
    (steps.length &&
      hasValue(section.blobs?.old) &&
      !hasBlobId(content, section.blobs.old))
  ) {
    return null;
  }
  return content;
};

const sidesOf = (
  { file }: PatchSection,
  before: string,
  after: string
): PatchBackedFile =>
  after.includes("\0")
    ? UNAVAILABLE
    : {
        oldContent: file.status === "added" ? null : before,
        newContent: after,
      };

/** Both sides of a section from the version it starts from, or null when only a copy of the result can tell. */
const finishSection = (
  section: PatchSection,
  before: string,
  maxBytes: number
): PatchBackedFile | null => {
  const { file, hunks, blobs } = section;
  if (file.status === "deleted") {
    return applyPatchHunks(before.split("\n"), hunks)
      ? { oldContent: before, newContent: null }
      : UNAVAILABLE;
  }
  if (!hasValue(blobs?.new)) {
    return UNAVAILABLE;
  }
  // An unapplied patch's new blob usually exists nowhere yet, but the old
  // version plus the patch is that blob exactly when it hashes to its id.
  const after = applySection(section, before, maxBytes);
  return after === null ? null : sidesOf(section, before, after);
};

/**
 * The section whose result is the section's content. A pure rename, copy or
 * mode change names no blob: it says only that a file did not change, never
 * which version of it that was. When an earlier commit of the patch wrote that
 * version, that commit names it. Otherwise nothing does, and what HEAD or the
 * history hold under its names may be another file.
 */
const contentSource = (section: PatchSection) =>
  (section.sameContent ? section.from.writer : null) ?? section;

/** The version each section produces, where the repository or the working tree holds it. */
const readResults = async (
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  wanted: PatchSection[],
  maxBytes: number
): Promise<Map<PatchSection, string>> => {
  const results = new Map<PatchSection, string>();
  const blobOf = await findBlobs(
    git,
    root,
    sections,
    wanted.map(({ blobs }) => required(blobs).new)
  );
  const stored = wanted.flatMap((section) => {
    const blob = blobOf(required(required(section.blobs).new));
    return blob && blob.size <= maxBytes ? [{ section, blob }] : [];
  });
  await inOrder(
    batched(stored, ({ blob }) => blob.size),
    async (batch) => {
      const contents = await readBlobs(
        git,
        root,
        batch.map(({ blob }) => blob)
      );
      for (const { section, blob } of batch) {
        const bytes = contents.get(blob.id);
        if (bytes) {
          results.set(section, decodeText(bytes));
        }
      }
    }
  );
  for await (const section of sequential(wanted)) {
    if (results.has(section)) {
      continue;
    }
    const onDisk = await readContainedText(
      git,
      root,
      section.file.path,
      maxBytes
    );
    if (
      onDisk !== null &&
      hasBlobId(onDisk, required(required(section.blobs).new))
    ) {
      results.set(section, onDisk);
    }
  }
  return results;
};
const sizeOf = (stored: BlobInfo | "empty" | undefined) =>
  hasValue(stored) && stored !== "empty" ? stored.size : 0;

const readSections = async function* readSections(
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  wanted: PatchSection[],
  maxBytes: number,
  mentioning?: string
): AsyncGenerator<{ section: PatchSection; file: PatchBackedFile }> {
  const blobOf = await findBlobs(
    git,
    root,
    sections,
    wanted.flatMap(originIds)
  );
  const reads = wanted.map((section) => {
    const { stored, steps = [] } = findOrigin(section, blobOf) ?? {};
    return {
      section,
      steps,
      stored:
        hasValue(stored) && stored !== "empty" && stored.size > maxBytes
          ? undefined
          : stored,
    };
  });

  const mentions = (section: PatchSection) =>
    section.hunks.some((hunk) =>
      hunk.new.some((line) => line.includes(required(mentioning)))
    );

  for await (const batch of sequential(
    batched(reads, ({ stored }) => sizeOf(stored))
  )) {
    const contents = await readBlobs(
      git,
      root,
      batch.flatMap(({ stored }) =>
        hasValue(stored) && stored !== "empty" ? [stored] : []
      )
    );
    const files = new Map<PatchSection, PatchBackedFile>();
    const unproven = new Map<PatchSection, string>();
    for (const { section, stored, steps } of batch) {
      const bytes =
        stored === "empty"
          ? new Uint8Array()
          : stored && contents.get(stored.id);
      if (
        bytes &&
        hasValue(mentioning) &&
        !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(
          mentioning
        ) &&
        ![...steps, section].some(mentions)
      ) {
        continue;
      }
      const before = bytes
        ? rebuildStart(section, decodeText(bytes), steps, maxBytes)
        : null;
      const file =
        before === null
          ? UNAVAILABLE
          : finishSection(section, before, maxBytes);
      if (file === null) {
        unproven.set(section, required(before));
      }
      files.set(section, file ?? UNAVAILABLE);
    }
    for (const [section, after] of await readResults(
      git,
      root,
      sections,
      [...unproven.keys()],
      maxBytes
    )) {
      // A patch made with `git diff -w` cannot produce its result, but the
      // repository may hold it. One edited by hand cannot either, and then what
      // the repository holds is not what is being reviewed.
      const before = required(unproven.get(section));
      if (isPatchResultIgnoringSpace(before, section.hunks, after)) {
        files.set(section, sidesOf(section, before, after));
      }
    }
    for (const [section, file] of files) {
      yield { section, file };
    }
  }
};

/**
 * Both sides of each wanted section, each at the version the patch names;
 * `UNAVAILABLE` where it names none or that cannot be verified. A side is null
 * alone only when the file is added or deleted.
 *
 * Git runs a few times per READ_BATCH_BYTES of old versions, never per file or
 * per commit, and only one such batch is in memory at once. With `mentioning`,
 * a section whose new version cannot contain that text is left out, which its
 * stored bytes and the patch's new lines decide without rebuilding it.
 * @yields {unknown} The file for each requested section.
 */
export const readPatchSectionFiles = async function* readPatchSectionFiles(
  git: ReviewGitRuntime,
  root: string,
  sections: PatchSections,
  wanted: PatchSection[],
  maxBytes: number,
  mentioning?: string
): AsyncGenerator<{ section: PatchSection; file: PatchBackedFile }> {
  const readers = new Map<PatchSection, PatchSection[]>();
  for (const section of wanted) {
    const source = contentSource(section);
    const same = readers.get(source);
    if (same) {
      same.push(section);
    } else {
      readers.set(source, [section]);
    }
  }
  for await (const { section: source, file } of readSections(
    git,
    root,
    sections,
    [...readers.keys()],
    maxBytes,
    mentioning
  )) {
    for (const section of required(readers.get(source))) {
      yield {
        section,
        file:
          section === source
            ? file
            : { oldContent: file.newContent, newContent: file.newContent },
      };
    }
  }
};

/**
 * Both sides of one file of a patch whose checkout was verified.
 *
 * A file the patch changes is read at the patch's own blob ids, so it shows
 * the reviewed version whether or not the patch is applied on disk. When
 * several commits of the patch change it, both sides are those of the last
 * one. A file it only moves, copies or gives another mode has no id: it shows
 * what an earlier commit of the patch wrote, and is unavailable when none did.
 * A file the patch leaves alone is read from the working tree,
 * which refuses a symlink or a path that leaves the repository.
 */
export const readPatchBackedFile = async (
  git: ReviewGitRuntime,
  root: string,
  patch: string,
  filePath: string,
  oldPath?: string
): Promise<PatchBackedFile> => {
  const sections = readPatchSections(patch);
  const section =
    sections.owners.get(filePath) ??
    (oldPath === undefined ? undefined : sections.owners.get(oldPath));
  if (section) {
    const result = await readPatchSectionFiles(
      git,
      root,
      sections,
      [section],
      MAX_REVIEW_FILE_CONTENT_BYTES
    ).next();
    if (result.done !== true) {
      return result.value.file;
    }
  }
  const content = await readContainedText(
    git,
    root,
    filePath,
    MAX_REVIEW_FILE_CONTENT_BYTES
  );
  return content === null || content.includes("\0")
    ? UNAVAILABLE
    : { oldContent: content, newContent: content };
};
