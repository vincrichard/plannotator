import { trimFilePatch } from '@plannotator/shared/patch-hunks';
import type { DiffFile } from '../types';

/**
 * A file's patch as Pierre can draw it. In a patch of several commits a file's
 * diff is followed by the next commit's message or mail, which Pierre reads as
 * a second patch and refuses. Spaces at the end belong to the file: the last
 * line of a hunk is often a blank context line.
 */
export function displayPatch(filePatch: string): string {
  return /^(?:commit |From |-- $)/m.test(filePatch) ? `${trimFilePatch(filePatch).replace(/\n+$/, '')}\n` : filePatch;
}

/** The place of each diff among those of the same file, in patch order; only files that several commits change are in it. */
export function fileOccurrences(files: readonly DiffFile[]): Map<DiffFile, number> {
  const byPath = new Map<string, DiffFile[]>();
  for (const file of files) {
    const same = byPath.get(file.path);
    if (same) same.push(file);
    else byPath.set(file.path, [file]);
  }
  return new Map([...byPath.values()].filter(same => same.length > 1).flatMap(same => same.map((file, i) => [file, i] as const)));
}

/** The diff of `path` that `occurrence` names, else the first one. */
export function fileAt(files: readonly DiffFile[], path: string, occurrence?: number): DiffFile | undefined {
  const same = files.filter(file => file.path === path);
  return same[occurrence ?? 0] ?? same[0];
}

/** Whether a comment on this path belongs on the diff at `occurrence`. One that names no diff belongs on each. */
export function isOnDiff(comment: { fileOccurrence?: number }, occurrence: number | undefined): boolean {
  return comment.fileOccurrence === undefined || occurrence === undefined || comment.fileOccurrence === occurrence;
}
