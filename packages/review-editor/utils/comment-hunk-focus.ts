/**
 * Narrow a review comment's `diffHunk` to the lines around the comment.
 *
 * GitHub's `diffHunk` (and the Bitbucket equivalent cut from the PR diff)
 * runs from the enclosing hunk's header down to the commented line. The
 * collapsed preview clips from the top, so a comment far into a long hunk
 * (a new file, a big added block) showed the hunk's first lines instead of
 * the commented ones. This keeps a single commented line plus a few lines
 * before it, or a commented range as is (the range is the context), and
 * rewrites the `@@` header to match, so the preview opens on the right code.
 * "Show full context" still renders the full hunk.
 *
 * Returns the hunk unchanged whenever it cannot be parsed or the commented
 * line is not found in it.
 */

const HUNK_HEADER =
  /^@@ -(?<oldStart>\d+)(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@(?<context>.*)$/u;

export interface CommentHunkTarget {
  side: "LEFT" | "RIGHT" | null;
  line: number | null;
  startLine?: number | null;
}

const bare = (l: string) => (l.endsWith("\r") ? l.slice(0, -1) : l);

export const focusCommentHunk = (
  hunk: string,
  target: CommentHunkTarget,
  leading = 3
): string => {
  // CRLF hunks (GitHub keeps a file's line endings): match on the line
  // without its \r, and write the rewritten header back with one.
  const lines = hunk.split("\n");

  const headerIdx = lines.findIndex((l) => HUNK_HEADER.test(bare(l)));
  if (headerIdx === -1) {
    return hunk;
  }
  const headerLine = lines[headerIdx];
  if (headerLine === undefined) {
    return hunk;
  }
  const header = HUNK_HEADER.exec(bare(headerLine));
  if (!header) {
    return hunk;
  }
  const eol = headerLine.endsWith("\r") ? "\r" : "";
  const prefix = lines.slice(0, headerIdx);
  const body = lines.slice(headerIdx + 1);
  // One hunk only: numbering does not restart at a second header.
  if (body.some((l) => HUNK_HEADER.test(bare(l)))) {
    return hunk;
  }

  // Old/new line number of every body line (null when not on that side).
  let oldNo = Number(header[1]);
  let newNo = Number(header[3]);
  const numbered = body.map((text) => {
    const [kind] = text;
    if (kind !== " " && kind !== "+" && kind !== "-") {
      return { text, old: null, new: null, oldAt: oldNo, newAt: newNo };
    }
    const entry = {
      text,
      old: kind === "+" ? null : oldNo,
      new: kind === "-" ? null : newNo,
      oldAt: oldNo,
      newAt: newNo,
    };
    if (kind !== "+") {
      oldNo += 1;
    }
    if (kind !== "-") {
      newNo += 1;
    }
    return entry;
  });

  let lead = leading;
  let lastIdx = numbered.length - 1;
  while (lastIdx >= 0) {
    const entry = numbered[lastIdx];
    if (!entry || bare(entry.text) !== "") {
      break;
    }
    lastIdx -= 1;
  }
  if (lastIdx < 0) {
    return hunk;
  }

  // An unanchored hunk ends on the commented line.
  let firstIdx = lastIdx;
  const locateTarget = () => {
    if (target.side && target.line !== null && target.line !== undefined) {
      const key = target.side === "LEFT" ? "old" : "new";
      const end = numbered.findIndex((e) => e[key] === target.line);
      if (end === -1) {
        return false;
      }
      const startNo =
        target.startLine !== null &&
        target.startLine !== undefined &&
        target.startLine < target.line
          ? target.startLine
          : target.line;
      const start = numbered.findIndex((e) => e[key] === startNo);
      firstIdx = start !== -1 && start <= end ? start : end;
      if (firstIdx < end) {
        lead = 0;
      }
      lastIdx = end;
    }

    return true;
  };
  if (!locateTarget()) {
    return hunk;
  }
  const from = Math.max(0, firstIdx - lead);
  if (from === 0 && lastIdx === numbered.length - 1) {
    return hunk;
  }
  const kept = numbered.slice(from, lastIdx + 1);
  const [firstKept] = kept;
  if (!firstKept) {
    return hunk;
  }
  const oldCount = kept.filter((e) => e.old !== null).length;
  const newCount = kept.filter((e) => e.new !== null).length;
  // Unified-diff convention: an empty side names the line before it.
  const oldStart =
    oldCount === 0 ? Math.max(0, firstKept.oldAt - 1) : firstKept.oldAt;
  const newStart =
    newCount === 0 ? Math.max(0, firstKept.newAt - 1) : firstKept.newAt;
  const newHeader = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${header[5]}${eol}`;
  return [...prefix, newHeader, ...kept.map((e) => e.text)].join("\n");
};
