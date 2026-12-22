import { parsePatchHunks } from "./patch-hunks";
import type { ReviewDiscussionAnchor } from "./review-discussions";

export const limitDiscussionContext = (value: string, max = 8000): string =>
  value.length > max
    ? `${value.slice(0, max)}\n[Excerpt shortened; select fewer lines for more detail.]`
    : value;

/** Preserve both sides' source coordinates without attaching unrelated hunks or files. */
export const selectedDiffContext = (
  patch: string,
  anchor: ReviewDiscussionAnchor
): string => {
  const rows: {
    text: string;
    old?: number;
    new?: number;
    hunk: number;
    selected: boolean;
  }[] = [];
  for (const [index, hunk] of parsePatchHunks(patch).entries()) {
    let old = hunk.oldStart;
    let next = hunk.newStart;
    for (const text of hunk.rows) {
      const oldLine = text.startsWith("+") ? undefined : old;
      if (oldLine !== undefined) {
        old += 1;
      }
      const newLine = text.startsWith("-") ? undefined : next;
      if (newLine !== undefined) {
        next += 1;
      }
      const line = anchor.side === "old" ? oldLine : newLine;
      rows.push({
        text,
        ...(oldLine === undefined ? {} : { old: oldLine }),
        ...(newLine === undefined ? {} : { new: newLine }),
        hunk: index,
        selected:
          line !== undefined &&
          line >= anchor.lineStart &&
          line <= anchor.lineEnd,
      });
    }
  }
  const included = new Set<number>();
  for (const [index, row] of rows.entries()) {
    if (row.selected) {
      for (
        let i = Math.max(0, index - 3);
        i <= Math.min(rows.length - 1, index + 3);
        i += 1
      ) {
        if (rows[i]?.hunk === row.hunk) {
          included.add(i);
        }
      }
    }
  }
  if (!included.size) {
    return "";
  }
  const indices = [...included].toSorted((a, b) => a - b);
  const lines = indices.slice(0, 80).flatMap((index) => {
    const row = rows[index];
    return row ? [`${row.old ?? "-"} ${row.new ?? "-"} | ${row.text}`] : [];
  });
  if (indices.length > 80) {
    lines.push("[Excerpt shortened to 80 diff lines.]");
  }
  return limitDiscussionContext(`old new | diff\n${lines.join("\n")}`);
};

/**
 * Selected lines of a whole file, for a question about code outside the
 * patch's hunks: the agent may have no file on disk that reads like this.
 */
export const selectedFileContext = (
  content: string,
  anchor: Pick<ReviewDiscussionAnchor, "lineStart" | "lineEnd">
): string => {
  const lines = content.split("\n");
  if (anchor.lineStart < 1 || anchor.lineStart > lines.length) {
    return "";
  }
  const start = Math.max(1, anchor.lineStart - 3);
  const end = Math.min(lines.length, anchor.lineEnd + 3);
  const shown = lines
    .slice(start - 1, Math.min(end, start + 79))
    .map((text, i) => `${start + i} | ${text}`);
  if (end - start >= 80) {
    shown.push("[Excerpt shortened to 80 lines.]");
  }
  return limitDiscussionContext(`line | reviewed file\n${shown.join("\n")}`);
};

/**
 * A patch as context for a question, for reviews where the agent cannot read
 * the reviewed code from disk. A patch over `max` keeps the part around the
 * anchored lines, not its first lines.
 */
export const patchAroundAnchor = (
  patch: string,
  anchor: Pick<ReviewDiscussionAnchor, "side" | "lineStart">,
  max = 8000
): string => {
  if (patch.length <= max) {
    return patch;
  }
  const lines = patch.split("\n");
  const offSide = anchor.side === "old" ? "+" : "-";
  let center = 0;
  for (const hunk of parsePatchHunks(patch)) {
    let line = anchor.side === "old" ? hunk.oldStart : hunk.newStart;
    const row = hunk.rows.findIndex((text) => {
      if (text.startsWith(offSide)) {
        return false;
      }
      const current = line;
      line += 1;
      return current === anchor.lineStart;
    });
    if (row !== -1) {
      center = hunk.header + 1 + row;
      break;
    }
  }
  let start = center;
  let end = center;
  let size = 0;
  const add = (index: number) => {
    const line = lines[index];
    if (line === undefined || size + line.length + 1 > max) {
      return false;
    }
    size += line.length + 1;
    return true;
  };
  // Grow both ways from the question until neither neighbour fits.
  if (add(end)) {
    end += 1;
  }
  for (let grew = true; grew;) {
    grew = false;
    if (add(start - 1)) {
      start -= 1;
      grew = true;
    }
    if (add(end)) {
      end += 1;
      grew = true;
    }
  }
  return [
    ...(start > 0 ? ["[Earlier patch lines omitted.]"] : []),
    ...lines.slice(start, end),
    ...(end < lines.length ? ["[Later patch lines omitted.]"] : []),
  ].join("\n");
};
