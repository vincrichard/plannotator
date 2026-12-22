import {
  CODE_PATH_BARE_REGEX,
  isCodeFilePath,
  isCodeFilePathStrict,
} from "./code-file";

const FENCED_CODE_BLOCK =
  /(?<start>^|\n)(?<indent>[ \t]*)(?<fence>```|~~~)[\s\S]*?\n\2\3/gu;
const HTML_COMMENT = /<!--[\s\S]*?-->/gu;
// Match inline-markdown.tsx's bare-URL regex exactly so URL ranges excised
// here mirror the ranges the renderer would consume.
const URL_REGEX = /https?:\/\/[^\s<>"']+/gu;
const BACKTICK_SPAN = /`(?<code>[^`\n]+)`/gu;

/**
 * Extract candidate code-file paths from markdown text. Mirrors the renderer's
 * detection precedence so the validator only sees paths the renderer would
 * actually linkify:
 *   1. fenced code blocks and HTML comments are stripped first;
 *   2. URL ranges are excised before the bare-prose scan (URLs win);
 *   3. backtick spans matching `isCodeFilePath` are collected;
 *   4. bare-prose paths matching `CODE_PATH_BARE_REGEX` and
 *      `isCodeFilePathStrict` are collected.
 *
 * Hash anchors (`#L42`) are stripped from results to match the renderer's
 * `cleanPath` transform. Returns deduped candidate strings.
 */
export const extractCandidateCodePaths = (markdown: string): string[] => {
  const stripped = markdown
    .replaceAll(FENCED_CODE_BLOCK, "")
    .replaceAll(HTML_COMMENT, "");

  const candidates = new Set<string>();

  let m: RegExpExecArray | null;
  const backtickRe = new RegExp(BACKTICK_SPAN.source, "gu");
  while ((m = backtickRe.exec(stripped)) !== null) {
    const [, rawInner] = m;
    if (rawInner === undefined) {
      continue;
    }
    const inner = rawInner.trim();
    if (isCodeFilePath(inner)) {
      candidates.add(inner.replace(/#.*$/u, ""));
    }
  }

  for (const line of stripped.split("\n")) {
    const urlRanges: [number, number][] = [];
    const urlRe = new RegExp(URL_REGEX.source, "gu");
    while ((m = urlRe.exec(line)) !== null) {
      urlRanges.push([m.index, m.index + m[0].length]);
    }

    const pathRe = new RegExp(CODE_PATH_BARE_REGEX.source, "gu");
    while ((m = pathRe.exec(line)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      const prev = start === 0 ? "" : (line[start - 1] ?? "");
      if (/\w/u.test(prev)) {
        continue;
      }
      const overlapsUrl = urlRanges.some(([s, e]) => start < e && end > s);
      if (overlapsUrl) {
        continue;
      }
      if (!isCodeFilePathStrict(m[0])) {
        continue;
      }
      candidates.add(m[0].replace(/#.*$/u, ""));
    }
  }

  return [...candidates];
};
