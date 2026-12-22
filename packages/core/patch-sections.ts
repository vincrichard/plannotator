/**
 * What a patch's sections say about each other: which file each one starts
 * from, and what the patch alone shows of the version it leaves. Pure, so the
 * browser previews exactly the lines the server searched.
 */
import {
  isCopiedFile,
  isSameBlobId,
  patchFileHeader,
  patchFileOwners,
  splitPatchDiffs,
} from "./diff-files";
import type { DiffFile } from "./diff-files";
import { carryLines, parsePatchHunks, trimFilePatch } from "./patch-hunks";
import type { LineRun, PatchHunk } from "./patch-hunks";
import { required, hasValue } from "./project.ts";

/** One file of one diff in the patch. */
export interface PatchSection {
  file: DiffFile;
  hunks: PatchHunk[];
  /** Blob ids from git's `index` line, possibly abbreviated; null for a side that does not exist. */
  blobs: { old: string | null; new: string | null } | null;
  /** The content does not change: a pure rename, copy or mode change, which has no `index` line. */
  sameContent: boolean;
  /** Git shows no lines of it, only that it changed. */
  isBinary: boolean;
  /** A submodule pointer names a commit of another repository, not a file. */
  isSubmodule: boolean;
  /**
   * The version this section starts from: what an earlier commit of the patch
   * wrote, or else a file of the patch's base. Pure renames and copies on the
   * way are followed, so `path` is the name the content had there.
   */
  from: { writer?: PatchSection; path: string };
}

export interface PatchSections {
  all: PatchSection[];
  /** See `patchFileOwners`: the section that has the last word on each path the patch names. */
  owners: Map<string, PatchSection>;
}

/** The sections of a patch's files, which must be in the patch's own order. */
export const describePatchFiles = (files: DiffFile[]): PatchSections => {
  const all: PatchSection[] = [];
  const writers = new Map<string, PatchSection>();
  const diffs = splitPatchDiffs(files);
  for (const diff of diffs) {
    // Files of one diff all start from the version before it.
    const sections = diff.map((file) => {
      const writer = writers.get(formerPath(file));
      return describeSection(
        file,
        writer?.sameContent === true
          ? writer.from
          : {
              ...(writer === undefined ? {} : { writer }),
              path: formerPath(file),
            }
      );
    });
    // A name that is gone says nothing about a file that has it later.
    for (const { file } of sections) {
      if (
        file.status === "deleted" ||
        (hasValue(file.oldPath) && !isCopiedFile(file))
      ) {
        writers.delete(formerPath(file));
      }
    }
    for (const section of sections) {
      all.push(section);
      if (section.file.status !== "deleted") {
        writers.set(section.file.path, section);
      }
    }
  }
  const sectionOf = new Map(all.map((section) => [section.file, section]));
  const owners = new Map(
    [...patchFileOwners(files, diffs)].map(([path, file]) => [
      path,
      required(sectionOf.get(file)),
    ])
  );
  return { all, owners };
};

/** Asked for again and again: by each search, hover and preview. */
const shownBySection = new WeakMap<PatchSection, LineRun[]>();

/**
 * The lines the patch alone shows of the version a section leaves: its own
 * hunks, and what earlier commits of the patch showed that is still there.
 */
export const shownLines = (section: PatchSection): LineRun[] => {
  const known = shownBySection.get(section);
  if (known) {
    return known;
  }
  const steps: PatchSection[] = [];
  for (
    let at: PatchSection | undefined = section;
    at;
    at = at.file.status === "added" ? undefined : at.from.writer
  ) {
    steps.push(at);
  }
  let changes: PatchHunk[][] = [];
  let left: string | null | undefined;
  for (const { blobs, hunks, sameContent } of steps.toReversed()) {
    if (sameContent) {
      continue;
    }
    // Another version came in between, or the change itself is not shown.
    if (
      !hunks.length ||
      (hasValue(left) && hasValue(blobs?.old) && !isSameBlobId(left, blobs.old))
    ) {
      changes = [];
    }
    changes.push(hunks);
    left = blobs?.new;
  }
  const lines = carryLines(changes);
  shownBySection.set(section, lines);
  return lines;
};

/** The name a file had before its section. */
const formerPath = (file: DiffFile) => file.oldPath ?? file.path;
const id = (value: string) => (/^0+$/u.test(value) ? null : value);

const describeSection = (
  file: DiffFile,
  from: PatchSection["from"]
): PatchSection => {
  const header = patchFileHeader(file.patch).join("\n");
  const index =
    /^index (?<before>[0-9a-f]{4,64})\.\.(?<after>[0-9a-f]{4,64})(?: (?<mode>\d+))?$/mu.exec(
      header
    );

  const hunks = parsePatchHunks(file.patch);
  const isBinary =
    !hunks.length &&
    /^(?:Binary files |GIT binary patch)/mu.test(trimFilePatch(file.patch));
  return {
    file,
    hunks,
    blobs: index && {
      old: file.status === "added" ? null : id(required(index[1])),
      new: file.status === "deleted" ? null : id(required(index[2])),
    },
    sameContent:
      !index &&
      !hunks.length &&
      !isBinary &&
      file.status !== "added" &&
      file.status !== "deleted",
    isBinary,
    isSubmodule:
      index?.[3] === "160000" ||
      /^(?:new|deleted) file mode 160000$/mu.test(header),
    from,
  };
};
