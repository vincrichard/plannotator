/** Telling apart the diffs several commits of one patch make of a file. */
import { describe, expect, test } from 'bun:test';
import { getSingularPatch } from '@pierre/diffs';
import { parseDiffToFiles } from '@plannotator/shared/diff-files';
import { findReviewDiffPanelFile } from '../dock/reviewPanelTypes';
import { displayPatch, fileOccurrences, isOnDiff } from './patchFiles';

const change = (path: string, text: string) => `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${text}\n`;
const mail = `-- \n2.43.0\n\nFrom ${'a'.repeat(40)} Mon Sep 17 00:00:00 2001\nFrom: T <t@example.invalid>\nSubject: next\n\n---\n 1 file changed\n\n`;
const log = `\ncommit ${'b'.repeat(40)}\nAuthor: T\n\n    next\n\n`;

describe('displayPatch', () => {
  test('hands Pierre one patch, whatever follows the file', () => {
    expect(() => getSingularPatch(change('a.ts', 'new') + mail)).toThrow();
    const alone = getSingularPatch(change('a.ts', 'new'));
    for (const after of [mail, log]) expect(getSingularPatch(displayPatch(change('a.ts', 'new') + after))).toEqual(alone);
    const moved = 'diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n';
    expect(displayPatch(moved + mail)).toBe(moved);
  });

  test('keeps blank lines and spaces at the end of the last hunk', () => {
    for (const end of [' kept\n \n', ' \n \n', '+trailing   \n']) {
      const count = end.split('\n').length - 1;
      const patch = `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,${end[0] === '+' ? 1 : count + 1} +1,${count + 1} @@\n-old\n+new\n${end}`;
      for (const after of [mail, log]) expect(displayPatch(patch + after)).toBe(patch);
    }
  });

  test('leaves an ordinary patch alone, a deleted line that looks like a signature included', () => {
    for (const patch of [change('a.ts', 'new'), change('a.ts', 'new').replace('-old', '-- ')]) expect(displayPatch(patch)).toBe(patch);
  });
});

test('each diff of a file changed by several commits has its place; other files need none', () => {
  const files = parseDiffToFiles(change('a.ts', 'one') + mail + change('b.ts', 'other') + change('a.ts', 'two'));
  expect([...fileOccurrences(files)]).toEqual([[files[0]!, 0], [files[2]!, 1]]);
  expect(isOnDiff({ fileOccurrence: 1 }, 1)).toBe(true);
  expect(isOnDiff({ fileOccurrence: 1 }, 0)).toBe(false);
  for (const [comment, card] of [[undefined, 0], [1, undefined]] as const) expect(isOnDiff({ fileOccurrence: comment }, card)).toBe(true);
  // The diff panel opens the one its params name, and the first when they name none or one that is gone.
  for (const [fileOccurrence, index] of [[undefined, 0], [0, 0], [1, 2], [5, 0]] as const) {
    expect(findReviewDiffPanelFile(files, { filePath: 'a.ts', fileOccurrence })).toBe(files[index]!);
  }
  expect(findReviewDiffPanelFile(files, { filePath: 'c.ts' })).toBeUndefined();
});
