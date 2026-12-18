import type { ReviewDiscussionAnchor } from './review-discussions';

export function limitDiscussionContext(value: string, max = 8_000): string {
  return value.length > max ? `${value.slice(0, max)}\n[Excerpt shortened; select fewer lines for more detail.]` : value;
}

/** Preserve both sides' source coordinates without attaching unrelated hunks or files. */
export function selectedDiffContext(patch: string, anchor: ReviewDiscussionAnchor): string {
  const rows: { text: string; old?: number; new?: number; hunk: number; selected: boolean }[] = [];
  let old = 0, next = 0, hunk = 0;
  for (const text of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) { old = Number(header[1]); next = Number(header[2]); hunk++; continue; }
    if (!hunk || ![' ', '+', '-'].includes(text[0])) continue;
    const oldLine = text[0] === '+' ? undefined : old++;
    const newLine = text[0] === '-' ? undefined : next++;
    const line = anchor.side === 'old' ? oldLine : newLine;
    rows.push({ text, old: oldLine, new: newLine, hunk,
      selected: line !== undefined && line >= anchor.lineStart && line <= anchor.lineEnd });
  }
  const included = new Set<number>();
  rows.forEach((row, index) => {
    if (row.selected) for (let i = Math.max(0, index - 3); i <= Math.min(rows.length - 1, index + 3); i++) {
      if (rows[i].hunk === row.hunk) included.add(i);
    }
  });
  if (!included.size) return '';
  const indices = [...included].sort((a, b) => a - b);
  const lines = indices.slice(0, 80).map(index => {
    const row = rows[index];
    return `${row.old ?? '-'} ${row.new ?? '-'} | ${row.text}`;
  });
  if (indices.length > 80) lines.push('[Excerpt shortened to 80 diff lines.]');
  return limitDiscussionContext(`old new | diff\n${lines.join('\n')}`);
}

/**
 * Selected lines of a whole file, for a question about code outside the
 * patch's hunks: the agent may have no file on disk that reads like this.
 */
export function selectedFileContext(content: string, anchor: Pick<ReviewDiscussionAnchor, 'lineStart' | 'lineEnd'>): string {
  const lines = content.split('\n');
  if (anchor.lineStart < 1 || anchor.lineStart > lines.length) return '';
  const start = Math.max(1, anchor.lineStart - 3);
  const end = Math.min(lines.length, anchor.lineEnd + 3);
  const shown = lines.slice(start - 1, Math.min(end, start + 79)).map((text, i) => `${start + i} | ${text}`);
  if (end - start >= 80) shown.push('[Excerpt shortened to 80 lines.]');
  return limitDiscussionContext(`line | reviewed file\n${shown.join('\n')}`);
}

/**
 * A patch as context for a question, for reviews where the agent cannot read
 * the reviewed code from disk. A patch over `max` keeps the part around the
 * anchored lines, not its first lines.
 */
export function patchAroundAnchor(patch: string, anchor: Pick<ReviewDiscussionAnchor, 'side' | 'lineStart'>, max = 8_000): string {
  if (patch.length <= max) return patch;
  const lines = patch.split('\n');
  let center = 0, old = 0, next = 0, inHunk = false;
  for (const [index, text] of lines.entries()) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) { old = Number(header[1]); next = Number(header[2]); inHunk = true; continue; }
    if (!inHunk || ![' ', '+', '-'].includes(text[0])) continue;
    const onSide = text[0] !== (anchor.side === 'old' ? '+' : '-');
    if (onSide && (anchor.side === 'old' ? old : next) === anchor.lineStart) { center = index; break; }
    if (text[0] !== '+') old++;
    if (text[0] !== '-') next++;
  }
  let start = center, end = center, size = 0;
  const add = (index: number) => {
    if (index < 0 || index >= lines.length || size + lines[index].length + 1 > max) return false;
    size += lines[index].length + 1;
    return true;
  };
  // Grow both ways from the question until neither neighbour fits.
  if (add(end)) end++;
  for (let grew = true; grew;) {
    grew = false;
    if (add(start - 1)) { start--; grew = true; }
    if (add(end)) { end++; grew = true; }
  }
  return [
    ...(start > 0 ? ['[Earlier patch lines omitted.]'] : []),
    ...lines.slice(start, end),
    ...(end < lines.length ? ['[Later patch lines omitted.]'] : []),
  ].join('\n');
}
