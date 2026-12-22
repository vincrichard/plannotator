import { parsePatchHunks } from "@plannotator/shared/patch-hunks";
/**
 * Anchors for PR review comments (#1590).
 *
 * A PR draft can be restored after the PR changed, and a PR session can move
 * between diffs in place. Line numbers alone can't tell whether a comment
 * still points at the code it was written on, so each line comment records:
 *  - `anchorText`: the text of its anchored diff lines,
 *  - `anchorContext`: up to two lines before and after on the same side, so a
 *    common line (`}`, `return null;`) is not "still valid" by coincidence,
 *  - `anchorSnapshot`: the review snapshot whose coordinates it uses.
 * Against a different diff, the comment keeps its position only when all of
 * the anchor text and context still read the same at the SAME side and line
 * numbers; otherwise it is marked `outdated`. Nothing is ever dropped and
 * nothing is ever moved to a guessed line. A false "outdated" is the safe
 * side.
 *
 * Pure; reads only the per-file patch text.
 */
import type { CodeAnnotation } from "@plannotator/ui/types";

import type { DiffFile } from "../types";
import { hasNumber, hasText } from "./values";

/** Upper bound on recorded anchor text; larger selections record nothing. */
export const MAX_ANCHOR_TEXT_CHARS = 20_000;
/** Lines of surrounding context recorded on each side of the anchor. */
export const ANCHOR_CONTEXT_LINES = 2;

const HUNK_CONTEXT = /^@@ [^@]* @@ ?(?<context>.*)$/u;

/** Every line of one side of a single file's patch, keyed by line number,
 *  plus the function-context text of the hunk header each line sits under
 *  (`@@ ... @@ function f() {` → `function f() {`). */
const patchSideLines = (
  filePatch: string,
  side: "old" | "new"
): Map<number, string> & { hunkContext: Map<number, string> } => {
  const lines = Object.assign(new Map<number, string>(), {
    hunkContext: new Map<number, string>(),
  });
  const source = filePatch.split("\n");
  for (const hunk of parsePatchHunks(filePatch)) {
    const context = HUNK_CONTEXT.exec(source[hunk.header] ?? "")?.[1] ?? "";
    const start = side === "old" ? hunk.oldStart : hunk.newStart;
    for (const [i, body] of hunk[side].entries()) {
      lines.set(start + i, body);
      lines.hunkContext.set(start + i, context);
    }
  }
  return lines;
};

const validRange = (start: number, end: number): boolean =>
  Number.isInteger(start) &&
  Number.isInteger(end) &&
  start >= 1 &&
  end >= start;

/**
 * The text of lines `start..end` on one side of a single file's patch, joined
 * with "\n", or null when any of those lines is not present in the patch hunks
 * (e.g. a line only visible through context expansion).
 */
export const readPatchLines = (
  filePatch: string,
  side: "old" | "new",
  start: number,
  end: number
): string | null => {
  if (!validRange(start, end)) {
    return null;
  }
  const all = patchSideLines(filePatch, side);
  const lines: string[] = [];
  for (let n = start; n <= end; n += 1) {
    const line = all.get(n);
    if (line === undefined) {
      return null;
    }
    lines.push(line);
  }
  return lines.join("\n");
};

interface AnchorReading {
  text: string;
  context: {
    before: (string | null)[];
    after: (string | null)[];
    hunk?: string;
  };
}

const readAnchor = (
  file: DiffFile,
  annotation: CodeAnnotation
): AnchorReading | null => {
  const { side, lineStart: start, lineEnd: end } = annotation;
  if (!validRange(start, end)) {
    return null;
  }
  const all = patchSideLines(file.patch, side);
  const lines: string[] = [];
  for (let n = start; n <= end; n += 1) {
    const line = all.get(n);
    if (line === undefined) {
      return null;
    }
    lines.push(line);
  }
  const before: (string | null)[] = [];
  for (let n = start - ANCHOR_CONTEXT_LINES; n < start; n += 1) {
    before.push(n >= 1 ? (all.get(n) ?? null) : null);
  }
  const after: (string | null)[] = [];
  for (let n = end + 1; n <= end + ANCHOR_CONTEXT_LINES; n += 1) {
    after.push(all.get(n) ?? null);
  }
  const hunk = all.hunkContext.get(start);
  return {
    text: lines.join("\n"),
    context: { before, after, ...(hasText(hunk) ? { hunk } : {}) },
  };
};

const eq = (x: (string | null)[], y: (string | null)[]) =>
  x.length === y.length && x.every((v, i) => v === y[i]);

const sameContext = (
  a: AnchorReading["context"],
  b: CodeAnnotation["anchorContext"]
): boolean => {
  if (!b || !Array.isArray(b.before) || !Array.isArray(b.after)) {
    return false;
  }

  // The hunk's function-context header (when git printed one) must match
  // too: it separates repeated blocks (`}` / `return null;` in two
  // functions). A missing header on either side only matches a missing one,
  // so the comparison can make a comment outdated, never "valid".
  return (
    eq(a.before, b.before) &&
    eq(a.after, b.after) &&
    (a.hunk ?? "") === (b.hunk ?? "")
  );
};

const isLineScoped = (annotation: CodeAnnotation): boolean =>
  (annotation.scope ?? "line") === "line";

/**
 * The anchor fields to record on a new line comment, or an empty object when
 * they cannot be read from the current patch (file-/review-scoped comments,
 * lines outside the hunks, oversized selections).
 */
export const captureAnchor = (
  annotation: CodeAnnotation,
  files: readonly DiffFile[]
): Pick<CodeAnnotation, "anchorText" | "anchorContext"> => {
  if (!isLineScoped(annotation)) {
    return {};
  }
  const file = files.find((f) => f.path === annotation.filePath);
  if (!file) {
    return {};
  }
  const reading = readAnchor(file, annotation);
  if (!reading || reading.text.length > MAX_ANCHOR_TEXT_CHARS) {
    return {};
  }
  return { anchorText: reading.text, anchorContext: reading.context };
};

/** Back-compat helper: just the anchor text. */
export const captureAnchorText = (
  annotation: CodeAnnotation,
  files: readonly DiffFile[]
): string | undefined => captureAnchor(annotation, files).anchorText;

/** True when the recorded anchor text AND context still read the same. */
export const anchorStillMatches = (
  annotation: CodeAnnotation,
  files: readonly DiffFile[]
): boolean => {
  if (annotation.anchorText === undefined) {
    return false;
  }
  const file = files.find((f) => f.path === annotation.filePath);
  if (!file) {
    return false;
  }
  const reading = readAnchor(file, annotation);
  return (
    reading !== null &&
    reading.text === annotation.anchorText &&
    sameContext(reading.context, annotation.anchorContext)
  );
};

export interface ReanchorOptions {
  /** Snapshot id of the diff `files` belong to. */
  currentSnapshot?: string;
  /** Comments this rejects (bound to another PR or diff scope) are left alone:
   *  they were never anchored to the diff being checked. */
  belongsToCurrentDiff?: (annotation: CodeAnnotation) => boolean;
  /** The comments come from a draft the server served for a DIFFERENT patch
   *  than it was saved on: comments without a snapshot stamp (older drafts)
   *  must be verified too, instead of being trusted as-is. */
  patchChanged?: boolean;
}

/**
 * Re-check line comments against the diff now on screen. For each line
 * comment that belongs to it and is not already outdated:
 *  - stamped with the current snapshot → unchanged;
 *  - unstamped, and the patch is not known to have changed → unchanged
 *    (older drafts on an unchanged patch restore exactly as before);
 *  - otherwise the anchor text and context must still match at the same
 *    side/lines: then it is re-stamped with the current snapshot, else it
 *    gets `outdated: true` and keeps its old line numbers.
 * File- and review-scoped comments always pass through.
 */
export const reanchorCodeAnnotations = (
  annotations: CodeAnnotation[],
  files: readonly DiffFile[],
  options: ReanchorOptions = {}
): CodeAnnotation[] => {
  const {
    currentSnapshot,
    belongsToCurrentDiff = () => true,
    patchChanged = false,
  } = options;
  let changed = false;
  const next = annotations.map((annotation) => {
    if (
      !isLineScoped(annotation) ||
      annotation.outdated === true ||
      !belongsToCurrentDiff(annotation)
    ) {
      return annotation;
    }
    if (
      annotation.anchorSnapshot !== undefined &&
      annotation.anchorSnapshot === currentSnapshot
    ) {
      return annotation;
    }
    if (annotation.anchorSnapshot === undefined && !patchChanged) {
      return annotation;
    }
    changed = true;
    if (anchorStillMatches(annotation, files)) {
      return currentSnapshot === undefined
        ? annotation
        : { ...annotation, anchorSnapshot: currentSnapshot };
    }
    return { ...annotation, outdated: true };
  });
  return changed ? next : annotations;
};

/**
 * Restore-time wrapper kept for callers and tests: every in-scope line
 * comment is verified (the draft's patch changed).
 */
export const markOutdatedCodeAnnotations = (
  annotations: CodeAnnotation[],
  files: readonly DiffFile[],
  belongsToCurrentDiff: (annotation: CodeAnnotation) => boolean = () => true,
  currentSnapshot?: string
): CodeAnnotation[] =>
  reanchorCodeAnnotations(annotations, files, {
    ...(currentSnapshot === undefined ? {} : { currentSnapshot }),
    belongsToCurrentDiff,
    patchChanged: true,
  });

/**
 * Viewed marks to restore from a draft. When the draft was saved on a
 * different patch (a push landed since), the draft cannot tell which files the
 * push touched, so a mark on any file still in the diff is dropped rather than
 * claiming the reviewer saw code they have not.
 */
export const restorableViewedFiles = (
  viewedFiles: readonly string[],
  patchChanged: boolean,
  files: readonly DiffFile[]
): string[] => {
  if (!patchChanged) {
    return [...viewedFiles];
  }
  const inDiff = new Set(files.map((f) => f.path));
  return viewedFiles.filter((path) => !inDiff.has(path));
};

/**
 * Whether a line comment may be posted INLINE on a PR. Not when it is
 * outdated, and not when the session knows a DIFFERENT snapshot for its PR
 * than the one it was stamped on (its coordinates belong to a diff that has
 * since been replaced). Absence of evidence is not evidence of a change: an
 * unstamped comment (older draft), or one for a PR whose snapshot this page
 * has not seen (after a reload only the PR on screen is known), is trusted
 * and posted inline, as before #1590.
 */
export const canPostInline = (
  annotation: CodeAnnotation,
  knownSnapshots: ReadonlyMap<string, string> | undefined,
  currentPrUrl: string | undefined
): boolean => {
  if (annotation.outdated === true) {
    return false;
  }
  if (!knownSnapshots || annotation.anchorSnapshot === undefined) {
    return true;
  }
  const prUrl = annotation.prUrl ?? currentPrUrl;
  const known = prUrl === undefined ? undefined : knownSnapshots.get(prUrl);
  return known === undefined || known === annotation.anchorSnapshot;
};

/**
 * What a sidebar click on a comment should do. Call-Flow-native feedback
 * returns to the analysis surface; an outdated comment is not drawn on the
 * diff (#1590), so it opens its file and is selected without a scroll request
 * that could never resolve; everything else scrolls to its inline card.
 */
export const annotationNavigation = (
  annotation: CodeAnnotation
): "call-flow" | "select-file" | "scroll" => {
  if (
    hasNumber(annotation.callFlowTargets?.length) &&
    (annotation.scope ?? "line") !== "line"
  ) {
    return "call-flow";
  }
  if (annotation.outdated === true) {
    return "select-file";
  }
  return "scroll";
};
