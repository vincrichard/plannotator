import { FileDiff, processFile } from "@pierre/diffs";
import type { FileDiffMetadata } from "@pierre/diffs";
import { methodRanges } from "@plannotator/ui/utils/method-ranges";
import type { MethodRange } from "@plannotator/ui/utils/method-ranges";

import { hasText } from "./values";

type Side = "additions" | "deletions";
interface MethodContext extends MethodRange {
  hunkIndex: number;
  side: Side;
}
const cache = new WeakMap<FileDiffMetadata, Record<Side, MethodContext[]>>();
const expanded = new WeakMap<
  object,
  { diff: FileDiffMetadata; methods: Set<MethodContext> }
>();

/** Only the innermost method owning a changed line gets a control, at its first changed hunk. */
export const changedMethods = (
  diff: FileDiffMetadata,
  side: Side,
  includeContext = false
): MethodContext[] => {
  if (diff.isPartial) {
    return [];
  }
  const lines = side === "additions" ? diff.additionLines : diff.deletionLines;
  const methods = methodRanges(
    side === "deletions" ? (diff.prevName ?? diff.name) : diff.name,
    lines.join("")
  );
  const found = new Map<MethodRange, number>();
  for (const [hunkIndex, hunk] of diff.hunks.entries()) {
    for (const segment of hunk.hunkContent) {
      if (segment.type !== "change" && !includeContext) {
        continue;
      }
      const start =
        side === "additions"
          ? segment.additionLineIndex
          : segment.deletionLineIndex;
      const countLines = () => {
        if (segment.type === "context") {
          return segment.lines;
        }
        return side === "additions" ? segment.additions : segment.deletions;
      };
      const count = countLines();
      for (let line = start + 1; line <= start + count; line += 1) {
        const [method] = methods
          .filter(
            (candidate) => candidate.start <= line && candidate.end >= line
          )
          .toSorted((a, b) => a.end - a.start - (b.end - b.start));
        if (method && !found.has(method)) {
          found.set(method, hunkIndex);
        }
      }
    }
  }
  return [...found].map(([method, hunkIndex]) => ({
    ...method,
    hunkIndex,
    side,
  }));
};

/** Expand every unchanged gap intersecting this method, retaining the original patch and sides. */
export const methodExpansions = (
  diff: FileDiffMetadata,
  side: Side,
  method: MethodRange
) => {
  const lines = side === "additions" ? diff.additionLines : diff.deletionLines;
  const gaps: {
    index: number;
    direction: "up" | "down" | "both";
    count: number;
  }[] = [];
  let start = 1;
  for (let index = 0; index <= diff.hunks.length; index += 1) {
    const hunk = diff.hunks[index];
    const resolveNext = () => {
      if (hunk) {
        if (side === "additions") {
          return hunk.additionStart;
        }

        return hunk.deletionStart;
      }

      return lines.length + 1;
    };
    const next = resolveNext();
    const end = next - 1;
    const from = Math.max(start, method.start);
    const to = Math.min(end, method.end);
    if (from <= to) {
      gaps.push({
        index,
        direction: (() => {
          if (from > start) {
            return "down";
          }

          if (to < end) {
            return "up";
          }

          return "both";
        })(),
        count: to - from + 1,
      });
    }
    if (hunk) {
      start =
        next + (side === "additions" ? hunk.additionCount : hunk.deletionCount);
    }
  }
  return gaps;
};

const getMethodContexts = (diff: FileDiffMetadata, includeContext: boolean) => {
  let contexts = cache.get(diff);
  if (!contexts) {
    contexts = {
      additions: changedMethods(diff, "additions", includeContext),
      deletions: changedMethods(diff, "deletions", includeContext),
    };
    cache.set(diff, contexts);
  }
  return contexts;
};
/** Enhance native separators in both FileDiff and CodeView; never replace their normal controls. */
export const decorateMethodContext = (
  node: HTMLElement,
  instance: unknown,
  includeContext = false
): void => {
  if (
    !(instance instanceof FileDiff) ||
    !instance.fileDiff ||
    instance.fileDiff.isPartial
  ) {
    return;
  }
  const diff = instance.fileDiff;
  const root = node.shadowRoot;
  if (!root) {
    return;
  }
  const separators = [
    ...root.querySelectorAll<HTMLElement>(
      "[data-separator][data-expand-index]"
    ),
  ].filter(
    (separator) =>
      Boolean(separator.closest("[data-gutter]")) &&
      !separator.closest("[data-additions]")
  );
  if (!separators.length) {
    return;
  }
  const contexts = getMethodContexts(diff, includeContext);
  let shown = expanded.get(instance);
  if (shown?.diff !== diff) {
    shown = { diff, methods: new Set() };
    expanded.set(instance, shown);
  }
  for (const control of root.querySelectorAll("[data-expand-method]")) {
    control.remove();
  }
  // Split views put the shared expansion controls in the old gutter; prefer new method names.
  const candidates = [
    ...contexts.additions,
    ...contexts.deletions.filter(
      (old) =>
        !contexts.additions.some(
          (next) => next.name === old.name && next.hunkIndex === old.hunkIndex
        )
    ),
  ];
  for (const separator of separators) {
    for (const method of candidates) {
      const { side } = method;
      if (shown.methods.has(method)) {
        continue;
      }
      const hunk = diff.hunks[method.hunkIndex];
      if (!hunk) {
        continue;
      }
      const start =
        side === "additions" ? hunk.additionStart : hunk.deletionStart;
      const controlIndex =
        method.start < start ? method.hunkIndex : method.hunkIndex + 1;
      const gaps = methodExpansions(diff, side, method);
      // Native expansion removes separators; keep the action on a remaining visible gap.
      const firstGap = gaps.find(
        (gap) =>
          gap.index >= controlIndex &&
          separators.some(
            (element) => Number(element.dataset.expandIndex) === gap.index
          )
      );
      if (Number(separator.dataset.expandIndex) !== firstGap?.index) {
        continue;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.expandMethod = method.name;
      button.textContent = `Expand ${method.name} (${method.end - method.start + 1} lines)`;
      button.title = `Show the entire ${side === "deletions" ? "old" : "new"} method, lines ${method.start}–${method.end}, including gaps between changes`;
      button.style.cssText =
        "font:inherit;color:inherit;background:transparent;border:0;padding:0 8px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;text-decoration:underline";
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        shown.methods.add(method);
        for (const gap of gaps) {
          instance.expandHunk(gap.index, gap.direction, gap.count);
        }
      });
      separator.querySelector("[data-separator-content]")?.append(button);
    }
  }
};

export interface ContextExpansion {
  side: Side;
  start: number;
  end: number;
}

/** A cropped patch cannot safely use full-source line math until the reader expands it. */
export const decorateFocusedContext = (
  node: HTMLElement,
  excerpt: FileDiffMetadata,
  full: FileDiffMetadata,
  expand: (range: ContextExpansion) => void
): void => {
  const root = node.shadowRoot;
  if (!root) {
    return;
  }
  const gutter =
    excerpt.type === "new"
      ? "[data-gutter]:not([data-deletions])"
      : "[data-gutter]:not([data-additions])";
  const separator = root.querySelector<HTMLElement>(
    `${gutter} [data-separator] [data-separator-content]`
  );
  const [hunk] = excerpt.hunks;
  // The excerpt may be parsed against its source only for highlighting (excerptWithSource); Pierre must not expand it in place.
  for (const button of root.querySelectorAll(
    "[data-separator] [data-expand-button]:not([data-focused-expansion])"
  )) {
    button.remove();
  }
  for (const row of root.querySelectorAll<HTMLElement>(
    "[data-separator][data-expand-index]"
  )) {
    delete row.dataset.expandIndex;
  }
  if (!separator || !hunk) {
    return;
  }
  // Added files have no old column; Pierre hides the duplicate new-column controls.
  if (excerpt.type === "new") {
    separator.style.display = "flex";
  }
  for (const button of separator.querySelectorAll("[data-focused-expansion]")) {
    button.remove();
  }
  const side = hunk.additionCount ? "additions" : "deletions";
  const start = side === "additions" ? hunk.additionStart : hunk.deletionStart;
  const end =
    start +
    (side === "additions" ? hunk.additionCount : hunk.deletionCount) -
    1;
  const add = (label: string, range: ContextExpansion, method?: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.focusedExpansion = "";
    if (hasText(method)) {
      button.dataset.expandMethod = method;
    } else {
      button.dataset.expandButton = "";
    }
    button.textContent = hasText(method) ? `Expand ${method}` : "↑";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.style.cssText =
      "font:inherit;color:inherit;background:transparent;border:0;padding:0 8px;cursor:pointer;text-decoration:underline;display:flex";
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      expand(range);
    });
    separator.append(button);
  };
  if (start > 1) {
    add("Show previous 20 lines", {
      side,
      start: Math.max(1, start - 20),
      end: start - 1,
    });
  }
  const lines = side === "additions" ? full.additionLines : full.deletionLines;
  const [method] = methodRanges(
    side === "deletions" ? (full.prevName ?? full.name) : full.name,
    lines.join("")
  )
    .filter((candidate) => candidate.start <= end && candidate.end >= start)
    .toSorted((a, b) => a.end - a.start - (b.end - b.start));
  if (method) {
    add(
      `Show the entire ${method.name} method, lines ${method.start}–${method.end}`,
      { ...method, side },
      method.name
    );
  }
};

interface SourceFile {
  name: string;
  contents: string;
}

/**
 * A cropped excerpt tokenized alone can start inside a docstring or block comment, so the rest
 * is highlighted as a string. Parse it against its source, cut after the excerpt so no trailing
 * gap appears, and Pierre highlights from line 1 while still showing only the excerpt's rows.
 */
const hunkEnd = (start: string, count = "1") =>
  Math.max(Number(start), Number(start) + Number(count) - 1);

export const excerptWithSource = (
  excerptPatch: string,
  oldFile?: SourceFile,
  newFile?: SourceFile
): FileDiffMetadata | undefined => {
  const hunks = [
    ...excerptPatch.matchAll(
      /^@@ -(?<oldStart>\d+)(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/gmu
    ),
  ];
  const last = hunks.at(-1);
  if (!last) {
    return undefined;
  }
  // Each excerpt would tokenize and retain the entire prefix on BOTH sides.
  // Deep blocks already have a highlighted patch. Keep it and leave the full
  // source available for the guide's separate context expansion controls.
  if (Math.max(Number(last[1]), Number(last[3])) > 512) {
    return undefined;
  }
  // Pierre takes everything outside the excerpt's hunks as unchanged. A change the excerpt leaves out breaks that:
  // the sides are out of step by the lines it added or removed, and rendering throws. Keep the excerpt's own highlighting.
  let newDone = 0;
  let oldDone = 0;
  for (const [, oldStart, oldCount = "1", newStart, newCount = "1"] of hunks) {
    // A side with no lines is addressed by the line before it.
    const oldFirst = Number(oldStart) + (oldCount === "0" ? 1 : 0);
    const newFirst = Number(newStart) + (newCount === "0" ? 1 : 0);
    if (oldFirst - oldDone !== newFirst - newDone) {
      return undefined;
    }
    oldDone = oldFirst + Number(oldCount) - 1;
    newDone = newFirst + Number(newCount) - 1;
  }

  const head = (file: SourceFile | undefined, lines: number) => {
    if (!file) {
      return file;
    }
    const parts = file.contents.split("\n");
    const total = file.contents.endsWith("\n")
      ? parts.length - 1
      : parts.length;
    return lines >= total
      ? file
      : { ...file, contents: `${parts.slice(0, lines).join("\n")}\n` };
  };
  try {
    const croppedOld = head(oldFile, hunkEnd(last[1] ?? "1", last[2]));
    const croppedNew = head(newFile, hunkEnd(last[3] ?? "1", last[4]));
    const diff = processFile(excerptPatch, {
      ...(croppedOld === undefined ? {} : { oldFile: croppedOld }),
      ...(croppedNew === undefined ? {} : { newFile: croppedNew }),
    });
    return diff && !diff.isPartial ? diff : undefined;
  } catch {
    return undefined;
  }
};

/** Grow a cropped excerpt to cover `range`, filling unchanged gaps from the complete diff's source lines. */
const within = (line: number | undefined, start: number, end: number) =>
  line !== undefined && line >= start && line <= end;

const strip = (line: string) =>
  line.endsWith("\n") ? line.slice(0, -1) : line;

export const extendFocusedPatch = (
  excerptPatch: string,
  excerpt: FileDiffMetadata,
  full: FileDiffMetadata,
  range: ContextExpansion
) => {
  // seg: the change segment a row belongs to, so a slice never splits a modification's - and + rows.
  const rows: {
    text: string;
    old?: number;
    new?: number;
    oldBefore: number;
    newBefore: number;
    seg?: number;
  }[] = [];
  let n = 0;
  let o = 0;
  let seg = 0;

  const context = (oldEnd: number) => {
    while (o < oldEnd) {
      const additionLine = full.additionLines[n];
      if (additionLine === undefined) {
        break;
      }
      n += 1;
      o += 1;
      rows.push({
        text: ` ${strip(additionLine)}`,
        oldBefore: o - 1,
        newBefore: n - 1,
        old: o,
        new: n,
      });
    }
  };
  const collectRows = () => {
    for (const hunk of full.hunks) {
      for (const segment of hunk.hunkContent) {
        context(segment.deletionLineIndex);
        if (segment.type === "context") {
          context(o + segment.lines);
          continue;
        }
        // Only a modification (both - and + rows) must stay whole; pure adds/removes slice freely.
        seg += 1;
        const s = segment.deletions && segment.additions ? seg : undefined;
        for (let i = 0; i < segment.deletions; i += 1) {
          o += 1;
          rows.push({
            text: `-${strip(full.deletionLines[o - 1] ?? "")}`,
            oldBefore: o - 1,
            newBefore: n,
            old: o,
            ...(s === undefined ? {} : { seg: s }),
          });
        }
        for (let i = 0; i < segment.additions; i += 1) {
          n += 1;
          rows.push({
            text: `+${strip(full.additionLines[n - 1] ?? "")}`,
            oldBefore: o,
            newBefore: n - 1,
            new: n,
            ...(s === undefined ? {} : { seg: s }),
          });
        }
      }
    }
  };
  collectRows();
  context(full.deletionLines.length);
  const [first] = excerpt.hunks;
  const last = excerpt.hunks.at(-1);
  if (!first || !last) {
    return { patch: excerptPatch, additions: 0, deletions: 0 };
  }

  const wanted = (row: (typeof rows)[number]) =>
    within(
      range.side === "additions" ? row.new : row.old,
      range.start,
      range.end
    ) ||
    within(
      row.old,
      first.deletionStart,
      last.deletionStart + last.deletionCount - 1
    ) ||
    within(
      row.new,
      first.additionStart,
      last.additionStart + last.additionCount - 1
    );
  const hits = rows.flatMap((row, index) => (wanted(row) ? [index] : []));
  let [from] = hits;
  let to = hits.at(-1);
  if (from === undefined || to === undefined) {
    return { patch: excerptPatch, additions: 0, deletions: 0 };
  }
  while (from > 0) {
    const cur = rows[from];
    const prev = rows[from - 1];
    if (cur?.seg === undefined || prev?.seg !== cur.seg) {
      break;
    }
    from -= 1;
  }
  while (to < rows.length - 1) {
    const cur = rows[to];
    const next = rows[to + 1];
    if (cur?.seg === undefined || next?.seg !== cur.seg) {
      break;
    }
    to += 1;
  }
  const slice = rows.slice(from, to + 1);
  const [firstSlice] = slice;
  if (!firstSlice) {
    return { patch: excerptPatch, additions: 0, deletions: 0 };
  }
  const oldCount = slice.filter((row) => row.old !== undefined).length;
  const newCount = slice.filter((row) => row.new !== undefined).length;
  const header = excerptPatch.startsWith("@@")
    ? ""
    : excerptPatch.slice(0, excerptPatch.indexOf("\n@@") + 1);
  // shortcut: drops "\ No newline at end of file" markers; display-only, add if Pierre needs them.
  const resolvePatch = () =>
    `${header}@@ -${firstSlice.oldBefore + (oldCount ? 1 : 0)},${oldCount} +${firstSlice.newBefore + (newCount ? 1 : 0)},${newCount} @@\n${slice.map((row) => row.text).join("\n")}\n`;
  const patch = resolvePatch();
  return {
    patch,
    additions: slice.filter((row) => row.text.startsWith("+")).length,
    deletions: slice.filter((row) => row.text.startsWith("-")).length,
  };
};
