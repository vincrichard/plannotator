import type { DiffFile } from "../types";

/** The place of each diff among those of the same file, in patch order; only files that several commits change are in it. */
export function fileOccurrences(
  files: readonly DiffFile[]
): Map<DiffFile, number> {
  const byPath = new Map<string, DiffFile[]>();
  for (const file of files) {
    const same = byPath.get(file.path);
    if (same) {
      same.push(file);
    } else {
      byPath.set(file.path, [file]);
    }
  }
  return new Map(
    [...byPath.values()]
      .filter((same) => same.length > 1)
      .flatMap((same) => same.map((file, i) => [file, i] as const))
  );
}

/** Names one diff in the key of an unsent comment: its file, and which of the file's diffs it is when there are several. */
export function diffKey(path: string, occurrence: number | undefined): string {
  return occurrence === undefined ? path : `${path}:${occurrence}`;
}

/** The diff of `path` that `occurrence` names, else the first one. */
export function fileAt(
  files: readonly DiffFile[],
  path: string,
  occurrence?: number
): DiffFile | undefined {
  const same = files.filter((file) => file.path === path);
  return same[occurrence ?? 0] ?? same[0];
}

/** The diff a path leads to: one of its own, else the one of the file that had that name before. */
export function fileNamed(
  files: readonly DiffFile[],
  path: string,
  occurrence?: number
): DiffFile | undefined {
  return (
    fileAt(files, path, occurrence) ??
    files.find((file) => file.oldPath === path)
  );
}

/** Whether a comment on this path belongs on the diff at `occurrence`. One that names no diff belongs on each. */
export function isOnDiff(
  comment: { fileOccurrence?: number },
  occurrence: number | undefined
): boolean {
  return (
    comment.fileOccurrence === undefined ||
    occurrence === undefined ||
    comment.fileOccurrence === occurrence
  );
}
