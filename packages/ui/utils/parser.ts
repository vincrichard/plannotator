import { resolveReplyParents } from "@plannotator/core/annotation-threads";
import {
  diagramAnchorLocationLine,
  parseDiagramAnchor,
} from "@plannotator/core/diagram-anchor";
import { planDenyFeedback } from "@plannotator/core/feedback-templates";
import {
  DIRECTIVE_OPEN_RE,
  codeFenceCloseIndex,
  directiveCloseIndex,
  htmlBlockEndAt,
  resolveReferenceLinks,
  scanDisplayMath,
  splitFrontmatter,
} from "@plannotator/core/markdown-structure";
import type { TagCloseIndex } from "@plannotator/core/markdown-structure";
import { isRecord } from "@plannotator/core/project";
import {
  formatQuestionAnswerLines,
  formatQuestionAnswerText,
  formatQuestionAnswersSection,
  indexQuestionBlocks,
  parseQuestionAnswer,
  questionExportItems,
} from "@plannotator/core/question-block";
import type {
  QuestionAnswer,
  QuestionExportItem,
} from "@plannotator/core/question-block";

import { AnnotationType } from "../types";
import type {
  Block,
  Annotation,
  CodeAnnotation,
  EditorAnnotation,
  ImageAttachment,
} from "../types";
import { skillReferenceExportBlock } from "./skill-references";
import {
  decimalPrefix,
  isPresent,
  requireValue,
  hasText,
  nonEmpty,
} from "./values";

// The structural helpers moved to `@plannotator/core/markdown-structure` so
// `findQuestionBlocks` (core) splits a document exactly as this parser does.
export {
  HTML_BLOCK_TAGS,
  resolveReferenceLinks,
} from "@plannotator/core/markdown-structure";

/**
 * Parsed YAML frontmatter value: scalar string, array, or nested map.
 */
export type FrontmatterValue =
  | string
  | FrontmatterValue[]
  | { [key: string]: FrontmatterValue };

/**
 * Parsed YAML frontmatter as key-value pairs.
 */
export type Frontmatter = Record<string, FrontmatterValue>;

/** Number of leading whitespace characters on a line. */
const indentWidth = (line: string): number =>
  line.length - line.trimStart().length;

/** Strip the common leading indentation shared by all non-empty lines. */
const dedentLines = (lines: string[]): string[] => {
  const indents = lines.filter((l) => l !== "").map(indentWidth);
  const minIndent = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => (l === "" ? "" : l.slice(minIndent)));
};

/**
 * Fold YAML `>`-style scalar lines: adjacent non-empty lines join with a
 * single space, and a run of N blank lines between paragraphs folds to N
 * newlines.
 */
const foldScalarLines = (lines: string[]): string => {
  let text = "";
  let started = false;
  let blanks = 0;
  for (const l of lines) {
    if (l === "") {
      blanks += 1;
      continue;
    }
    if (started) {
      text += blanks > 0 ? "\n".repeat(blanks) : " ";
      text += l;
    } else {
      text = l;
      started = true;
    }
    blanks = 0;
  }
  return text;
};

/**
 * Parse a YAML block scalar (`|` literal keeps newlines / `>` folded joins
 * with spaces) whose body is the run of lines below `bodyStart` indented
 * deeper than `keyIndent`. Trailing blank lines are dropped and chomping
 * indicators are treated as strip. Returns the value and the index of the
 * last line the scalar consumed.
 */
const parseBlockScalar = (
  lines: string[],
  bodyStart: number,
  keyIndent: number,
  folded: boolean
): { value: string; endIndex: number } => {
  const body: string[] = [];
  let j = bodyStart;
  for (; j < lines.length; j += 1) {
    // CRLF sources split on '\n' leave a trailing '\r' that would otherwise
    // survive into the folded value (every other parser path trims lines).
    const rawBodyLine = lines[j];
    if (rawBodyLine === undefined) {
      break;
    }
    const bodyLine = rawBodyLine.replace(/\r$/u, "");
    if (bodyLine.trim() === "") {
      body.push("");
      continue;
    }
    if (indentWidth(bodyLine) <= keyIndent) {
      break;
      // dedent ends the block
    }
    body.push(bodyLine);
  }
  const dedented = dedentLines(body);
  while (dedented.length && dedented.at(-1) === "") {
    dedented.pop();
  }
  const value = (
    folded ? foldScalarLines(dedented) : dedented.join("\n")
  ).trim();
  return { value, endIndex: j - 1 };
};

/**
 * Parse a simple `key: value` pair from a line. Returns null if the line
 * is not a valid YAML mapping entry (e.g. scalar URLs or quoted strings).
 */
const parseKeyValue = (str: string): { key: string; value: string } | null => {
  // A QUOTED KEY is still a mapping entry: `"title": "Doc"` must yield
  // { title: "Doc" }, not nothing. Only a line that is nothing but a quoted
  // scalar (`"just a string"`) is not an entry — which is the case the char
  // after the closing quote distinguishes.
  const [quote] = str;
  if (quote === '"' || quote === "'") {
    const closing = str.indexOf(quote, 1);
    if (closing === -1) {
      return null;
    }
    if (str[closing + 1] !== ":") {
      return null;
    }
    // Same rule the unquoted branch applies: `key:value` is a scalar, not a
    // mapping entry. A colon at end of line (empty value) is fine.
    const afterColon = str[closing + 2];
    if (afterColon !== undefined && afterColon !== " " && afterColon !== "\t") {
      return null;
    }
    return { key: str.slice(1, closing), value: str.slice(closing + 2).trim() };
  }
  const colonIndex = str.indexOf(":");
  if (colonIndex <= 0) {
    return null;
  }
  if (
    colonIndex < str.length - 1 &&
    str[colonIndex + 1] !== " " &&
    str[colonIndex + 1] !== "\t"
  ) {
    return null;
  }
  const key = str.slice(0, colonIndex).trim();
  const value = str.slice(colonIndex + 1).trim();
  return { key, value };
};

/**
 * Extract YAML frontmatter from markdown if present.
 * Returns the parsed frontmatter, the remaining markdown, and the 1-based
 * line number where content begins in the original file (so downstream
 * line references stay accurate).
 */
export const extractFrontmatter = (
  markdown: string
): {
  frontmatter: Frontmatter | null;
  content: string;
  contentStartLine: number;
} => {
  const {
    raw: frontmatterRaw,
    content: afterFrontmatter,
    contentStartLine,
  } = splitFrontmatter(markdown);
  if (frontmatterRaw === null) {
    return { frontmatter: null, content: markdown, contentStartLine: 1 };
  }

  // Parse simple YAML (key: value pairs, indentation-aware)
  const frontmatter: Frontmatter = {};
  const mapStack: {
    indent: number;
    map: Record<string, FrontmatterValue>;
  }[] = [{ indent: -1, map: frontmatter }];
  const arrayStack: { indent: number; array: FrontmatterValue[] }[] = [];
  let pendingKey: {
    key: string;
    indent: number;
    parentMap: Record<string, FrontmatterValue>;
  } | null = null;

  const lines = frontmatterRaw.split("\n");
  const appendMapping = (
    i: number,
    lineIndent: number,
    kv: { key: string; value: string }
  ) => {
    if (pendingKey) {
      if (lineIndent > pendingKey.indent) {
        const newMap: Record<string, FrontmatterValue> = {};
        pendingKey.parentMap[pendingKey.key] = newMap;
        mapStack.push({ indent: pendingKey.indent, map: newMap });
      }
      pendingKey = null;
    }

    while (
      arrayStack.length > 0 &&
      (arrayStack.at(-1)?.indent ?? -Infinity) >= lineIndent
    ) {
      arrayStack.pop();
    }
    while (
      mapStack.length > 1 &&
      (mapStack.at(-1)?.indent ?? -Infinity) >= lineIndent
    ) {
      mapStack.pop();
    }

    const parentMap = mapStack.at(-1)?.map ?? frontmatter;

    // Block scalar: `|` or `>`
    const blockScalar = /^(?<part1>[|>])[+-]?$/u.exec(kv.value);
    if (blockScalar) {
      const { value: scalarValue, endIndex } = parseBlockScalar(
        lines,
        i + 1,
        lineIndent,
        blockScalar[1] === ">"
      );
      parentMap[kv.key] = scalarValue;
      return endIndex;
    }

    if (kv.value) {
      parentMap[kv.key] = kv.value;
    } else {
      pendingKey = { key: kv.key, indent: lineIndent, parentMap };
    }
    return i;
  };

  const appendSequenceItem = (
    start: number,
    lineIndent: number,
    trimmedLine: string
  ) => {
    let i = start;
    const afterDash = trimmedLine.slice(2).trim();
    const kv = parseKeyValue(afterDash);

    if (pendingKey && lineIndent >= pendingKey.indent) {
      const newArray: FrontmatterValue[] = [];
      pendingKey.parentMap[pendingKey.key] = newArray;
      arrayStack.push({ indent: lineIndent, array: newArray });
      pendingKey = null;
    } else {
      pendingKey = null;
      while (
        arrayStack.length > 0 &&
        (arrayStack.at(-1)?.indent ?? -Infinity) > lineIndent
      ) {
        arrayStack.pop();
      }
    }

    while (
      mapStack.length > 1 &&
      (mapStack.at(-1)?.indent ?? -Infinity) >= lineIndent
    ) {
      mapStack.pop();
    }

    const targetArray = arrayStack.at(-1)?.array ?? null;

    if (kv) {
      const blockScalar = /^(?<part1>[|>])[+-]?$/u.exec(kv.value);
      let scalarVal = kv.value;
      if (blockScalar) {
        const { value: parsedScalar, endIndex } = parseBlockScalar(
          lines,
          i + 1,
          lineIndent,
          blockScalar[1] === ">"
        );
        scalarVal = parsedScalar;
        i = endIndex;
      }

      const mapElem: Record<string, FrontmatterValue> = {};
      if (scalarVal) {
        mapElem[kv.key] = scalarVal;
      } else {
        // The key sits two columns right of the dash (`- meta:`), so that —
        // not the dash's own indent — is the indent its nested block must be
        // measured against. Recording `lineIndent` here made the nested map
        // swallow the item's later sibling keys, because a sibling indented
        // to the key's column never dedented past the dash.
        pendingKey = {
          key: kv.key,
          indent: lineIndent + 2,
          parentMap: mapElem,
        };
      }

      if (targetArray) {
        targetArray.push(mapElem);
      }
      mapStack.push({ indent: lineIndent, map: mapElem });
    } else if (targetArray) {
      targetArray.push(afterDash);
    }
    return i;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineEntry = lines[i];
    if (lineEntry === undefined) {
      continue;
    }
    const rawLine = lineEntry.replace(/\r$/u, "");
    const trimmedLine = rawLine.trim();

    if (!trimmedLine) {
      continue;
    }

    const lineIndent = indentWidth(rawLine);

    // Array item (- value or - key: value)
    if (trimmedLine.startsWith("- ")) {
      i = appendSequenceItem(i, lineIndent, trimmedLine);
      continue;
    }

    // Key: value pair
    const kv = parseKeyValue(trimmedLine);
    if (kv) {
      i = appendMapping(i, lineIndent, kv);
    }
  }

  return { frontmatter, content: afterFrontmatter, contentStartLine };
};

export interface ParseMarkdownOptions {
  /**
   * Strip a leading `--- ... ---` pair as frontmatter (default true).
   * Pass false for non-markdown plain-text sources (.yaml/.json/.txt/…)
   * where the delimiters are real content — a multi-document YAML starts
   * with them (see shouldStripFrontmatter in @plannotator/core/annotatable).
   */
  frontmatter?: boolean;
}

/**
 * The block list for a whole-file diagram source (`plannotator annotate
 * flow.mmd`): ONE code block carrying the file's raw text, which `Viewer`
 * hands to the same `DiagramBlock` a ```mermaid fence in a plan produces.
 * Everything downstream — diagram comments, the annotations rail, the export's
 * `Diagram node <label> (<id>), line <n>` location line, drafts, restore — is
 * the fence path unchanged.
 *
 * `diagramSourceLineOffset: 0` is the load-bearing part. `DiagramBlock` passes
 * it as the viewer's `sourceLineOffset` and the codec adds it to the 1-based
 * line WITHIN the diagram source; for a fence that offset is the fence's own
 * opening line, which sits one line above the diagram's first line. A diagram
 * FILE has no fence, so its first line is document line 1 and the offset is 0
 * — the 1 a synthesized ```mermaid wrapper would produce puts every exported
 * diagram line one too high. `startLine`/`sourceLineCount` still describe the
 * block itself, so the export's `(lines a–b)` label names the file's real
 * span.
 */
export const diagramDocumentBlocks = (
  text: string,
  kind: "mermaid" | "graphviz"
): Block[] => [
  {
    id: "block-0",
    type: "code",
    content: text,
    // `dot` is what isGraphvizLanguage reads for the Graphviz engine.
    language: kind === "graphviz" ? "dot" : "mermaid",
    order: 1,
    startLine: 1,
    // A trailing newline ends the last line, it does not start another.
    sourceLineCount:
      text === "" ? 0 : text.replace(/\n$/u, "").split("\n").length,
    diagramSourceLineOffset: 0,
  },
];

/**
 * A simplified markdown parser that splits content into linear blocks.
 * For a production app, we would use a robust AST walker (remark),
 * but for this demo, we want predictable text-anchoring.
 */
export const parseMarkdownToBlocks = (
  markdown: string,
  options?: ParseMarkdownOptions
): Block[] => {
  const { content: rawContent, contentStartLine } =
    options?.frontmatter === false
      ? { content: markdown, contentStartLine: 1 }
      : extractFrontmatter(markdown);
  // Resolve link reference definitions into inline links before splitting. This
  // blanks definition lines in place, so line count (and every block's
  // startLine) is preserved.
  const cleanMarkdown = resolveReferenceLinks(rawContent);
  const lines = cleanMarkdown.split("\n");
  const blocks: Block[] = [];
  let currentId = 0;
  const nextId = () => {
    const value = currentId;
    currentId += 1;
    return value;
  };
  // Cache for findHtmlBlockEnd's per-tag-name prefix-sum index — scoped per
  // parse call (per document) and shared across every HTML-block opener
  // encountered below, so a document with many consecutive openers of the
  // same tag only pays its one-time O(N) build cost once.
  const htmlCloseCache = new Map<string, TagCloseIndex>();

  let buffer: string[] = [];
  let currentType: Block["type"] = "paragraph";
  const currentLevel = 0;
  let bufferStartLine = contentStartLine;
  let lastLineWasBlank = false;

  const flush = () => {
    if (buffer.length > 0) {
      const content = buffer.join("\n");
      blocks.push({
        id: `block-${nextId()}`,
        type: currentType,
        content,
        level: currentLevel,
        order: currentId,
        startLine: bufferStartLine,
      });
      buffer = [];
    }
  };

  const appendParagraphLine = (
    line: string,
    trimmed: string,
    currentLineNum: number,
    prevLineWasBlank: boolean
  ) => {
    // List continuation: indented line after a list item merges into it.
    // Tight (no blank line): 1+ whitespace, joined with \n (same paragraph).
    // Loose (after blank line): 2+ spaces, joined with \n\n (new paragraph within the item).
    const prevBlock = blocks.at(-1);
    if (
      buffer.length === 0 &&
      prevBlock?.type === "list-item" &&
      (prevLineWasBlank ? /^\s{2,}/u : /^\s+/u).test(line)
    ) {
      const sep = prevLineWasBlank ? "\n\n" : "\n";
      prevBlock.content += sep + trimmed;
      return;
    }

    // Accumulate paragraph text
    if (buffer.length === 0) {
      bufferStartLine = currentLineNum;
    }
    buffer.push(line);
  };

  const appendTable = (start: number, currentLineNum: number, line: string) => {
    let i = start;
    flush();
    const tableStartLine = currentLineNum;
    const tableLines: string[] = [line];

    // Collect all consecutive table lines
    while (i + 1 < lines.length) {
      const nextRaw = lines[i + 1];
      if (nextRaw === undefined) {
        break;
      }
      const nextLine = nextRaw.trim();
      // Continue if line starts with | (table row or separator)
      if (nextLine.startsWith("|")) {
        i += 1;
        tableLines.push(nextRaw);
      } else {
        break;
      }
    }

    blocks.push({
      id: `block-${nextId()}`,
      type: "table",
      content: tableLines.join("\n"),
      order: currentId,
      startLine: tableStartLine,
    });
    return i;
  };

  const appendCodeFence = (
    i: number,
    trimmed: string,
    currentLineNum: number
  ) => {
    flush();
    const codeStartLine = currentLineNum;
    const fenceLen = /^`+/u.exec(trimmed)?.[0].length ?? 3;
    // Extract language from fence (e.g., ```rust → "rust")
    const language = trimmed.slice(fenceLen).trim() || undefined;
    const close = codeFenceCloseIndex(lines, i);
    const codeContent = lines.slice(i + 1, close);
    blocks.push({
      id: `block-${nextId()}`,
      type: "code",
      content: codeContent.join("\n"),
      ...(language === undefined ? {} : { language }),
      order: currentId,
      startLine: codeStartLine,
    });
    return close;
  };

  const appendQuote = (i: number, trimmed: string, currentLineNum: number) => {
    flush();
    let runEnd = i;
    while (
      runEnd + 1 < lines.length &&
      (lines[runEnd + 1] ?? "").trim().startsWith(">")
    ) {
      runEnd += 1;
    }
    const run = lines.slice(i, runEnd + 1);
    const quoteStartLine = currentLineNum;
    const alertMatch =
      /^\[!(?<part1>NOTE|TIP|WARNING|CAUTION|IMPORTANT)\]\s*$/iu.exec(
        trimmed.replace(/^>\s*/u, "")
      );
    const alertKindMap: Record<
      string,
      "note" | "tip" | "warning" | "caution" | "important"
    > = {
      note: "note",
      tip: "tip",
      warning: "warning",
      caution: "caution",
      important: "important",
    };
    const matchedAlertKind =
      alertMatch && alertMatch[1] !== undefined
        ? alertKindMap[alertMatch[1].toLowerCase()]
        : undefined;
    if (matchedAlertKind !== undefined) {
      let body = "";
      for (const raw of run.slice(1)) {
        const stripped = raw.trim().replace(/^>\s*/u, "");
        body = body ? `${body}\n${stripped}` : stripped;
      }
      blocks.push({
        id: `block-${nextId()}`,
        type: "blockquote",
        content: body,
        alertKind: matchedAlertKind,
        order: currentId,
        startLine: quoteStartLine,
      });
      return runEnd;
    }
    const inner = run.map((raw) => raw.replace(/^\s*>[ \t]?/u, "").trimEnd());
    let first = 0;
    while (first < inner.length - 1 && inner[first] === "") {
      first += 1;
    }
    let last = inner.length - 1;
    while (last > first && inner[last] === "") {
      last -= 1;
    }
    blocks.push({
      id: `block-${nextId()}`,
      type: "blockquote",
      content: inner.slice(first, last + 1).join("\n"),
      order: currentId,
      startLine: quoteStartLine + first,
    });
    return runEnd;
  };

  const appendListItem = (
    line: string,
    trimmed: string,
    currentLineNum: number,
    listMatch: RegExpExecArray
  ) => {
    // Treat each list item as a separate block for easier annotation
    flush();
    // Calculate indentation level from leading whitespace
    const leadingWhitespace = /^(?<part1>\s*)/u.exec(line)?.[1] ?? "";
    // Count spaces (2 spaces = 1 level) or tabs (1 tab = 1 level)
    const spaceCount = leadingWhitespace.replaceAll("	", "  ").length;
    const listLevel = Math.floor(spaceCount / 2);

    // Distinguish numeric markers (\d+.) from bullet markers (* / -)
    const { 2: orderedMatch } = listMatch;
    const ordered = orderedMatch !== undefined;
    const orderedStart = ordered ? decimalPrefix(orderedMatch) : undefined;

    // Remove list marker
    let content = trimmed.slice(listMatch[0].length);

    // Check for checkbox syntax: [ ] or [x] or [X]
    let checked: boolean | undefined;
    const checkboxMatch = /^\[(?<part1>[ xX])\]\s*/u.exec(content);
    if (checkboxMatch && checkboxMatch[1] !== undefined) {
      checked = checkboxMatch[1].toLowerCase() === "x";
      content = content.replace(/^\[(?<part1>[ xX])\]\s*/u, "");
    }

    blocks.push({
      id: `block-${nextId()}`,
      type: "list-item",
      content,
      level: listLevel,
      ...(checked === undefined ? {} : { checked }),
      ...(ordered ? { ordered: true } : {}),
      ...(orderedStart === undefined ? {} : { orderedStart }),
      order: currentId,
      startLine: currentLineNum,
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    const trimmed = line.trim();
    const currentLineNum = i + contentStartLine;
    const prevLineWasBlank = lastLineWasBlank;
    lastLineWasBlank = false;

    // Headings: one to six `#` followed by a space or the end of the line
    // (CommonMark ATX). `#123 fixed`, `#hashtag` and `#!/bin/sh` are text,
    // so an issue ref that starts a line keeps its link.
    const headingMatch = /^(?<part1>#{1,6})(?:\s|$)/u.exec(trimmed);
    if (headingMatch && headingMatch[1] !== undefined) {
      flush();
      const level = headingMatch[1].length;
      blocks.push({
        id: `block-${nextId()}`,
        type: "heading",
        content: trimmed.replace(/^#+\s*/u, ""),
        level,
        order: currentId,
        startLine: currentLineNum,
      });
      continue;
    }

    // Horizontal Rule
    if (trimmed === "---" || trimmed === "***") {
      flush();
      blocks.push({
        id: `block-${nextId()}`,
        type: "hr",
        content: "",
        order: currentId,
        startLine: currentLineNum,
      });
      continue;
    }

    // List Items (Simple detection)
    const listMatch = /^(?<part1>\*|-|(?<part2>\d+)\.)\s/u.exec(trimmed);
    if (listMatch) {
      appendListItem(line, trimmed, currentLineNum, listMatch);
      continue;
    }

    // Blockquotes: a run of consecutive `>` lines (blank `>` lines included)
    // is ONE quote block, the way GitHub renders it: one quote, one bar. A
    // truly blank line ends the run, so the next `>` starts a fresh quote; a
    // line without `>` is not a lazy continuation (it starts a paragraph).
    //
    // `content` is the quote's own markdown: each line with its `>` marker and
    // one following space or tab removed (deeper indentation is kept, so a
    // fenced code block or a nested list inside the quote keeps its shape) and
    // trailing whitespace trimmed, one content line per source line. Blank
    // lines at the quote's edges are dropped (`startLine` moves past leading
    // ones), so the block's line span is the quote's text. The renderer
    // (`BlockquoteBlock`) parses `content` again with this function and draws
    // the inner blocks (paragraphs, code fences, lists, nested quotes) inside
    // the one quote, while the quote stays a single annotatable block with a
    // single `data-block-id`.
    //
    // GitHub alerts (`> [!KIND]` as the run's first line) are unchanged: the
    // marker line tags the block, and the body is every later line fully
    // `>`-stripped and trimmed, empty leading lines skipped, exactly as the
    // line-by-line merge produced it. AlertBlock renders it.
    if (trimmed.startsWith(">")) {
      i = appendQuote(i, trimmed, currentLineNum);
      continue;
    }

    // Code blocks (naive). Count backticks in the opening fence to support
    // nested fences (e.g. ```` wrapping ```); the extent is shared with core.
    if (trimmed.startsWith("```")) {
      i = appendCodeFence(i, trimmed, currentLineNum);
      continue;
    }

    // Display math: $$ ... $$ or \[ ... \] — only when the close actually
    // exists. An unclosed opener (a stray delimiter, informal money like
    // "$$100k for infra", a `\[deprecated\]`-style line) must NOT swallow the
    // rest of the document: scanDisplayMath scans ahead without committing
    // and answers null, and the line falls through as ordinary text.
    const getMathDelimiter = () => {
      if (trimmed.startsWith("$$")) {
        return "$$";
      }
      if (trimmed.startsWith("\\[")) {
        return "\\[";
      }
      return null;
    };
    const mathDelimiter = getMathDelimiter();
    const math = mathDelimiter
      ? scanDisplayMath(lines, i, mathDelimiter)
      : null;
    if (math) {
      flush();
      const mathStartLine = currentLineNum;
      i = math.closeLine;
      blocks.push({
        id: `block-${nextId()}`,
        type: "math",
        content: math.body.join("\n"),
        order: currentId,
        startLine: mathStartLine,
        sourceLineCount: i + contentStartLine - mathStartLine + 1,
      });
      // Trailing text after the close isn't math — reprocess it as its own
      // line so it renders normally instead of being swallowed into the block.
      if (math.remainder) {
        lines[i] = math.remainder;
        i -= 1;
      }
      continue;
    }

    // Tables (lines starting with |)
    if (trimmed.startsWith("|")) {
      i = appendTable(i, currentLineNum, line);
      continue;
    }

    // Directive container: `:::kind` opens, `:::` closes. Inline kind is
    // restricted to simple identifiers (letters, digits, hyphens). Body is
    // accumulated verbatim and rendered with inline markdown.
    const directiveOpen = trimmed.match(DIRECTIVE_OPEN_RE);
    if (directiveOpen && directiveOpen[1] !== undefined) {
      flush();
      const directiveStartLine = currentLineNum;
      const kind = directiveOpen[1].toLowerCase();
      const close = directiveCloseIndex(lines, i);
      const bodyLines = lines.slice(i + 1, close);
      i = close;
      blocks.push({
        id: `block-${nextId()}`,
        type: "directive",
        content: bodyLines.join("\n"),
        directiveKind: kind,
        order: currentId,
        startLine: directiveStartLine,
      });
      continue;
    }

    // Raw HTML blocks. A line starting with a known block-level HTML tag
    // opens an HTML block. For opening tags we accumulate until the matching
    // close tag is balanced (so `<details>…blank line…</details>` renders as
    // one unit, matching GitHub's flavored behavior rather than strict
    // CommonMark §4.6 Type 6 blank-line termination). For a line that starts
    // with a close tag, we fall back to blank-line termination. Content is
    // sanitized at render time, not here.
    const htmlEnd = htmlBlockEndAt(lines, i, htmlCloseCache);
    if (htmlEnd !== -1) {
      flush();
      const htmlStartLine = currentLineNum;
      const htmlLines = lines.slice(i, htmlEnd + 1);
      i = htmlEnd;
      blocks.push({
        id: `block-${nextId()}`,
        type: "html",
        content: htmlLines.join("\n"),
        order: currentId,
        startLine: htmlStartLine,
      });
      continue;
    }

    // Empty lines separate paragraphs
    if (trimmed === "") {
      flush();
      currentType = "paragraph";
      lastLineWasBlank = true;
      continue;
    }
    appendParagraphLine(line, trimmed, currentLineNum, prevLineWasBlank);
  }

  // Final flush
  flush();

  return blocks;
};

/**
 * Compute the display index for each list item in a contiguous list group.
 *
 * Returns a parallel array where each entry is either:
 *   - a positive integer (the numeral to render for an ordered item), or
 *   - null (the item is unordered, render a bullet symbol).
 *
 * Semantics:
 *   - A run of consecutive ordered items at the same level increments
 *     sequentially. The first item in a run uses its `orderedStart` (the
 *     number from the source markdown); subsequent items renumber from there
 *     so `1. / 2. / 5.` renders as 1, 2, 3 (matches CommonMark).
 *   - An unordered item at level L breaks the ordered streak at L. The next
 *     ordered item at L restarts from its own `orderedStart`.
 *   - Visiting a level shallower than the current one truncates deeper-level
 *     state, so re-entering that depth later starts fresh. Top-level numbering
 *     continues across nested children of any kind.
 */
export const computeListIndices = (blocks: Block[]): (number | null)[] => {
  const counters: number[] = [];
  const lastOrderedAtLevel: boolean[] = [];

  return blocks.map((block) => {
    const lvl = block.level ?? 0;
    // Sibling change at any deeper level resets those levels.
    counters.length = lvl + 1;
    lastOrderedAtLevel.length = lvl + 1;

    if (!(block.ordered === true)) {
      lastOrderedAtLevel[lvl] = false;
      return null;
    }

    counters[lvl] =
      lastOrderedAtLevel[lvl] === true
        ? (counters[lvl] ?? 0) + 1
        : (block.orderedStart ?? 1);
    lastOrderedAtLevel[lvl] = true;
    return counters[lvl];
  });
};

/** A run of blocks to render: a single block, or consecutive list items grouped
 *  together so list numbering/indent can be computed across the run. */
export type RenderGroup =
  | { type: "single"; block: Block }
  | { type: "list-group"; blocks: Block[]; key: string };

/** Groups consecutive list-item blocks so a list renders as one unit. */
export const groupBlocks = (blocks: Block[]): RenderGroup[] => {
  const groups: RenderGroup[] = [];
  let i = 0;
  while (i < blocks.length) {
    const current = blocks[i];
    if (!current) {
      i += 1;
      continue;
    }
    if (current.type === "list-item") {
      const listBlocks: Block[] = [];
      while (i < blocks.length) {
        const next = blocks[i];
        if (!next || next.type !== "list-item") {
          break;
        }
        listBlocks.push(next);
        i += 1;
      }
      groups.push({
        type: "list-group",
        blocks: listBlocks,
        key: `list-${current.id}`,
      });
    } else {
      groups.push({ type: "single", block: current });
      i += 1;
    }
  }
  return groups;
};

/** Wrap feedback output with the deny preamble for pasting into agent sessions */
export const wrapFeedbackForAgent = (feedback: string): string =>
  planDenyFeedback(feedback);

export interface ExportAnnotationsOptions {
  sourceConverted?: boolean;
}

/** Compute the end line of a block from its content and type. */
const blockEndLine = (block: Block): number => {
  if (block.sourceLineCount !== undefined && block.sourceLineCount > 0) {
    return block.startLine + block.sourceLineCount - 1;
  }
  if (!block.content) {
    return block.startLine;
  }
  const contentLines = block.content.split("\n").length;
  if (block.type === "code") {
    return block.startLine + contentLines + 1;
  }
  if (block.type === "directive") {
    return block.startLine + contentLines + 1;
  }
  if (block.alertKind) {
    return block.startLine + contentLines;
  }
  return block.startLine + contentLines - 1;
};

/** Resolve the source-line label for a single annotation.
 *  Returns null for global comments, diff-view annotations, or missing blocks. */
/** Defense in depth for page-controlled strings in agent-read feedback:
 *  collapse whitespace (no injected markdown structure) and defuse any
 *  backtick run that could close an inline code span or a fence. */
const safeInline = (value: unknown, max = 200): string => {
  const collapsed =
    typeof value === "string" ? value.replaceAll(/\s+/gu, " ").trim() : "";
  const defused = collapsed.replaceAll(/`+/gu, "'");
  return defused.length > max ? `${defused.slice(0, max)}…` : defused;
};

/** The synthesized quote the bridge posts for a text-less element
 *  (`[element: Navigation]`): a placeholder, not something the agent can use. */
const isElementPlaceholderQuote = (text: unknown): boolean =>
  typeof text === "string" && /^\[element: [^\]]*\]$/u.test(text.trim());

/** The heading line for a COMMENT entry. When the quote is the bridge's
 *  text-less placeholder and the annotation carries element context, name the
 *  element instead (`Feedback on the <nav> element — "Primary"`); every other
 *  annotation keeps the quote line exactly as before. */
// Stored feedback can predate ids, timestamps, diagram anchors and questions.
type ExportAnnotation = Omit<
  Partial<Annotation>,
  | "type"
  | "inReplyTo"
  | "diffContext"
  | "diagramAnchor"
  | "questionAnswer"
  | "htmlAnchor"
  | "elementContext"
> & {
  type?: string;
  inReplyTo?: string | undefined;
  diffContext?: string;
  createdAt?: number;
  diagramAnchor?: unknown;
  questionAnswer?: unknown;
  htmlAnchor?: AskAIElementTarget["anchor"];
  elementContext?: unknown;
};
const commentHeadingLine = (ann: ExportAnnotation): string => {
  const element = elementSubject(ann);
  return hasText(element)
    ? `Feedback on ${element}`
    : `Feedback on: "${ann.originalText}"`;
};

/** `the <nav> element — "Primary"` for a text-less pinpoint whose quote is
 *  the bridge's placeholder; null for every other annotation. */
const elementSubject = (ann: ExportAnnotation): string | null => {
  const context = ann?.elementContext;
  if (
    !isRecord(context) ||
    typeof context.tag !== "string" ||
    !isElementPlaceholderQuote(ann.originalText)
  ) {
    return null;
  }
  const tag = safeInline(context.tag, 32);
  const name =
    typeof context.name === "string" && context.name
      ? safeInline(context.name, 120)
      : "";
  const file = elementSourceFileName(context);
  return `the <${tag}> element${name ? ` — "${name}"` : ""}${file && file !== name ? ` (${file})` : ""}`;
};

/** The file a media element shows, so two nameless images read differently in a heading:
 *  `team.jpg` for `https://cdn.test/img/team.jpg?…`, `data:image/png` for an
 *  inline image. Empty when the context carries no source.
 *
 *  `sourceName` is the bridge's own resolution (the one the composer quote
 *  uses: src, a lazy data-src, srcset, <picture>/<source>, poster), so the
 *  heading and the quote can never name different files. Contexts captured
 *  before that field existed fall back to the scrubbed `src` attribute. */
const elementSourceFileName = (context: Record<string, unknown>): string => {
  if (typeof context?.sourceName === "string" && context.sourceName.trim()) {
    return safeInline(context.sourceName, 60);
  }
  const attrs: unknown[] = Array.isArray(context?.attrs) ? context.attrs : [];
  const pair = attrs.find(
    (p: unknown): p is ["src", string] =>
      Array.isArray(p) && p[0] === "src" && typeof p[1] === "string"
  );
  if (!pair) {
    return "";
  }
  const value: string = pair[1].trim();
  if (/^data:/iu.test(value)) {
    return safeInline(
      `data:${nonEmpty(value.slice(5).split(/[;,]/u)[0]) ?? "unknown"}`,
      60
    );
  }
  const path = value.replace(/\?…$/u, "").replace(/\/+$/u, "");
  const name = path.slice(path.lastIndexOf("/") + 1);
  return safeInline(name || path, 60);
};

export interface ElementContextExportOptions {
  /** Emit the live-app route line. The grouped export already prints a
   *  `## Page:` heading, so it passes false; a single copied entry passes true. */
  includeRoute?: boolean;
  /** Print the identity lines WITHOUT the fenced outline, for model turns where
   *  the 600-char outline is the expensive part. Default true. */
  includeOutline?: boolean;
}

/** The agent-facing element block for a raw-HTML / live-app pinpoint: a
 *  fenced HTML skeleton (the one markdown construct whose interior cannot
 *  become structure) plus the identity lines an agent greps for. Emits
 *  nothing when the annotation carries no context, keeping every other
 *  annotation's output byte-identical. */
export const elementContextExportBlock = (
  ann: ExportAnnotation,
  opts: ElementContextExportOptions = {}
): string => {
  const context = ann?.elementContext;
  if (!isRecord(context) || typeof context.tag !== "string") {
    return "";
  }
  const includeOutline = opts.includeOutline ?? true;
  let block = "";
  const appendElementOutline = () => {
    if (
      includeOutline &&
      typeof context.outline === "string" &&
      context.outline.trim()
    ) {
      // Fence at 4 backticks; the boundary already defuses 3+ runs inside the
      // outline, and a 4-run here cannot be closed by anything the page wrote.
      const outline = context.outline.replaceAll(/`{3,}/gu, "'''").trim();
      block += `\n\`\`\`\`html\n${outline}\n\`\`\`\`\n`;
    } else {
      block += "\n";
    }
    const selector = ann?.htmlAnchor?.selector;
    if (typeof selector === "string" && selector) {
      block += `- **selector** \`${safeInline(selector, 300)}\`\n`;
    }
    if (typeof context.path === "string" && context.path) {
      block += `- **path** \`${safeInline(context.path, 512)}\`\n`;
    }
  };
  appendElementOutline();
  const appendElementIdentity = () => {
    const identity: string[] = [];
    if (typeof context.role === "string" && context.role) {
      identity.push(`**role** ${safeInline(context.role, 32)}`);
    }
    if (typeof context.name === "string" && context.name) {
      identity.push(`**name** "${safeInline(context.name, 120)}"`);
    }
    if (typeof context.component === "string" && context.component) {
      identity.push(`**component** \`${safeInline(context.component, 100)}\``);
    }
    if (identity.length) {
      block += `- ${identity.join(" · ")}\n`;
    }
    if (Array.isArray(context.attrs) && context.attrs.length) {
      const attrs = context.attrs
        .filter((pair: unknown) => Array.isArray(pair) && pair.length === 2)
        .map(
          (pair: [string, string]) =>
            `${safeInline(pair[0], 40)}="${safeInline(pair[1], 120)}"`
        )
        .join(" ");
      if (attrs) {
        block += `- **attrs** \`${attrs.replaceAll("`", "'")}\`\n`;
      }
    }
  };
  appendElementIdentity();
  if (typeof context.text === "string" && context.text) {
    block += `- **text** "${safeInline(context.text, 300)}"\n`;
  }
  const appendRoute = () => {
    if (
      opts.includeRoute === true &&
      isRecord(context.page) &&
      typeof context.page.url === "string" &&
      context.page.url
    ) {
      const title =
        typeof context.page.title === "string" && context.page.title
          ? ` — "${safeInline(context.page.title, 200)}"`
          : "";
      block += `- **route** \`${safeInline(context.page.url, 2048)}\`${title}\n`;
    }
  };
  appendRoute();
  const r = context.rect;
  if (
    isRecord(r) &&
    ["x", "y", "w", "h", "vw", "vh"].every(
      (k) => typeof r[k] === "number" && Number.isFinite(r[k])
    )
  ) {
    block += `- **box** ${String(r.x)},${String(r.y)} ${String(r.w)}×${String(r.h)} (viewport ${String(r.vw)}×${String(r.vh)})\n`;
  }
  const near: string[] = [];
  if (typeof context.landmark === "string" && context.landmark) {
    near.push(safeInline(context.landmark, 80));
  }
  if (typeof context.heading === "string" && context.heading) {
    near.push(`heading ${safeInline(context.heading, 130)}`);
  }
  if (near.length) {
    block += `- **near** ${near.join(" · ")}\n`;
  }
  return block;
};

/** Multi-target raw-HTML comments: list every ADDITIONAL element the one
 *  comment covers (the primary target is already quoted as `originalText`),
 *  labeled with the semantic hover label plus a short excerpt so the agent
 *  reading the feedback sees every referenced element. Emits nothing for
 *  single-target annotations, keeping their output byte-identical. */
const additionalTargetsExportBlock = (ann: ExportAnnotation): string => {
  const targets = ann?.htmlAdditionalTargets;
  if (!Array.isArray(targets) || targets.length === 0) {
    return "";
  }
  // Leading blank line: the preceding comment line is a `> blockquote`, and
  // markdown lazy continuation would otherwise fold this block into it.
  let block = `\n**Also applies to ${targets.length} more element${targets.length > 1 ? "s" : ""}:**\n`;
  for (const target of targets) {
    // Labels and texts are page-controlled (aria-label etc.). The DTO
    // boundary already collapses label whitespace; do it here again (defense
    // in depth) so persisted pre-fix data can never smuggle newlines — and
    // with them fake markdown structure — into agent-read feedback.
    const rawLabel =
      typeof target?.label === "string"
        ? target.label.replaceAll(/\s+/gu, " ").trim()
        : "";
    const label = rawLabel ? `[${rawLabel}] ` : "";
    const raw = typeof target?.text === "string" ? target.text : "";
    const excerpt = raw.replaceAll(/\s+/gu, " ").trim();
    const clipped =
      excerpt.length > 120 ? `${excerpt.slice(0, 120)}…` : excerpt;
    // Element identity for the agent, one line per extra target: the
    // selector and the path (a full context block per target would swamp
    // the comment; the rest of the context stays persisted, not exported).
    //
    // Gated on the target carrying element context, which is what makes the
    // element-context work additive in the literal sense it claims: a target
    // captured before it existed (or restored from an older draft) has an
    // anchor but no context, and exports byte-identically to before.
    const collectLocators = () => {
      const locators: string[] = [];
      if (target?.context && typeof target.context === "object") {
        const selector = target?.anchor?.selector;
        if (typeof selector === "string" && selector) {
          locators.push(`\`${safeInline(selector, 300)}\``);
        }
        const path = target?.context?.path;
        if (typeof path === "string" && path) {
          locators.push(`\`${safeInline(path, 512)}\``);
        }
      }
      return locators;
    };
    const locators = collectLocators();
    block += `- ${label}"${clipped}"${locators.length ? ` — ${locators.join(" · ")}` : ""}\n`;
  }
  return block;
};

/** A URL with its query and fragment replaced by `?…`, the way the bridge
 *  scrubs captured `href`/`src` values (tokens live in both). */
const scrubUrlQuery = (url: string): string => {
  const mark = url.search(/[?#]/u);
  return mark < 0 ? url : `${url.slice(0, mark)}?…`;
};

/** Ask AI sends no query strings: the live-app route line drops its query
 *  (the persisted context keeps it, since that is the page that was reviewed). */
const withoutRouteQuery = (context: unknown): unknown => {
  if (!isRecord(context)) {
    return context;
  }
  const { page } = context;
  if (!isRecord(page) || typeof page.url !== "string") {
    return context;
  }
  return {
    ...context,
    page: { ...page, url: scrubUrlQuery(page.url) },
  };
};

/** The anchor's `href`/`src` selector rung carries the raw attribute value,
 *  query included (it must, to stay a working selector); Ask AI gets the
 *  value with the query scrubbed instead. */
const withoutSelectorQuery = (
  anchor: AskAIElementTarget["anchor"]
): AskAIElementTarget["anchor"] => {
  if (!anchor || typeof anchor.selector !== "string") {
    return anchor;
  }
  const selector = anchor.selector.replaceAll(
    /(?<part1>\[(?:href|src)=")(?<part2>(?:[^"\\]|\\.)*)(?<part3>")/gu,
    (_m, open: string, value: string, close: string) =>
      `${open}${scrubUrlQuery(value)}${close}`
  );
  return { ...anchor, selector };
};

/** One pinpointed element as the Ask AI composer holds it (a draft target). */
export interface AskAIElementTarget {
  text?: string;
  anchor?: { selector?: string } | null;
  context?: unknown;
}

/**
 * The element identity behind an Ask AI question asked from a raw-HTML or
 * live-app pinpoint: the same identity lines the feedback export prints
 * (`elementContextExportBlock`), without the fenced outline (the costly part
 * of a model turn). One entry per pinpointed element, numbered when the
 * question covers several. Empty when no target carries element context, so
 * a plain text selection asks exactly what it asked before.
 */
export const elementIdentityForAskAI = (
  targets: readonly AskAIElementTarget[] | null | undefined
): string => {
  if (!targets || !Array.isArray(targets)) {
    return "";
  }
  const blocks = targets
    .map((target: AskAIElementTarget) => ({
      text:
        typeof target?.text === "string" ? safeInline(target.text, 200) : "",
      lines: elementContextExportBlock(
        {
          elementContext: withoutRouteQuery(target?.context),
          htmlAnchor: withoutSelectorQuery(target?.anchor),
        },
        { includeOutline: false, includeRoute: true }
      ).trim(),
    }))
    .filter((block) => block.lines);
  if (blocks.length === 0) {
    return "";
  }
  const [firstBlock] = blocks;
  if (blocks.length === 1 && firstBlock !== undefined) {
    return firstBlock.lines;
  }
  return blocks
    .map(
      (block, i) =>
        `Element ${i + 1}${block.text ? `: "${block.text}"` : ""}\n${block.lines}`
    )
    .join("\n\n");
};

/**
 * One annotation rendered as a standalone feedback entry (no number, no
 * document heading), for hosts that surface a single annotation to an agent.
 * The body is the same shape the full export emits for the entry, including
 * the element block, so a standalone entry never drifts from what Send
 * Feedback delivers; the live-app route line is included here because the
 * standalone entry has no `## Page:` heading above it. Plannotator's own
 * panel chrome does not use it.
 */
export const exportAnnotationEntry = (
  ann: ExportAnnotation,
  opts: ElementContextExportOptions = {}
): string => {
  // An answer to a `:::question` block: the question and the answer lines.
  const answer = parseQuestionAnswer(ann?.questionAnswer);
  if (answer) {
    return `Answer to the question "${safeInline(answer.prompt, 400)}"\n${formatQuestionAnswerLines(answer)}`;
  }
  let output = "";
  switch (ann?.type ?? "COMMENT") {
    case "DELETION": {
      output += `Remove this\n\`\`\`\n${ann.originalText}\n\`\`\`\n`;
      break;
    }
    case "GLOBAL_COMMENT": {
      output += `General feedback\n> ${ann.text}\n`;
      break;
    }
    default: {
      if (ann?.isQuickLabel === true) {
        output += `[${ann.text}] ${commentHeadingLine(ann)}\n`;
        if (hasText(ann.quickLabelTip)) {
          output += `> ${ann.quickLabelTip}\n`;
        }
      } else {
        output += `${commentHeadingLine(ann)}\n${diagramLocationExportLine(ann)}> ${ann?.text ?? ""}\n`;
      }
    }
  }
  const resolvedOpts: ElementContextExportOptions = {
    includeRoute: opts.includeRoute ?? true,
    ...(opts.includeOutline === undefined
      ? {}
      : { includeOutline: opts.includeOutline }),
  };
  output += elementContextExportBlock(ann, resolvedOpts);
  output += additionalTargetsExportBlock(ann);
  if (Array.isArray(ann?.images) && ann.images.length > 0) {
    output += `**Attached images:**\n`;
    for (const img of ann.images) {
      output += `- [${img.name}] \`${img.path}\`\n`;
    }
  }
  return output;
};

/** The location line under a comment made on a rendered diagram part:
 *  `Diagram node Approve? (D), line 4` — the part's own id (what the agent
 *  greps the fence for) and the DOCUMENT line that declares it. Emits
 *  nothing for every other annotation, keeping their output byte-identical;
 *  a malformed anchor (an older or foreign writer) is skipped, never thrown. */
const diagramLocationExportLine = (ann: ExportAnnotation): string => {
  const anchor =
    ann?.diagramAnchor === undefined
      ? null
      : parseDiagramAnchor(ann.diagramAnchor);
  return anchor === null
    ? ""
    : `${safeInline(diagramAnchorLocationLine(anchor), 600)}\n`;
};

const lineLabelForAnnotation = (
  blocks: Block[],
  ann: ExportAnnotation
): string | null => {
  if (!hasText(ann.blockId) || ann.type === "GLOBAL_COMMENT") {
    return null;
  }
  if (
    typeof ann.blockId === "string" &&
    ann.blockId.startsWith("diff-block-")
  ) {
    return null;
  }
  const block = blocks.find((b) => b.id === ann.blockId);
  if (!block || typeof block.startLine !== "number") {
    return null;
  }
  const end = blockEndLine(block);
  if (end <= block.startLine) {
    return `line ${block.startLine}`;
  }
  return `lines ${block.startLine}–${end}`;
};

/** The source lines a text selection covers, for an Ask AI question
 *  (`AIQuestion.scope.lineStart` / `lineEnd`). `blockIds` are the blocks the
 *  selection touches; the range runs from the first block's start line to
 *  the last block's end line, so a selection inside one block names exactly
 *  the span its annotation would export (`(line 41)` / `(lines 41–44)`).
 *  Blocks without a line (diff blocks, unknown ids) are skipped; `null` when
 *  none is left. */
export const selectionSourceLines = (
  blocks: readonly Block[],
  blockIds: readonly string[]
): { lineStart: number; lineEnd: number } | null => {
  let lineStart = Infinity;
  let lineEnd = -Infinity;
  for (const id of blockIds) {
    if (id.startsWith("diff-block-")) {
      continue;
    }
    const block = blocks.find((b) => b.id === id);
    if (!block || typeof block.startLine !== "number" || block.startLine < 1) {
      continue;
    }
    lineStart = Math.min(lineStart, block.startLine);
    lineEnd = Math.max(lineEnd, blockEndLine(block), block.startLine);
  }
  return Number.isFinite(lineStart) ? { lineStart, lineEnd } : null;
};

/** Separate valid question answers from ordinary feedback. A row whose
 *  `questionAnswer` fails validation stays ordinary feedback (its one-line
 *  text still reads), so nothing is ever dropped. */
const splitQuestionAnswers = (
  list: ExportAnnotation[]
): { answers: QuestionAnswer[]; annotations: ExportAnnotation[] } => {
  const answers: QuestionAnswer[] = [];
  const annotations: ExportAnnotation[] = [];
  for (const ann of list) {
    const answer =
      ann?.questionAnswer === null || ann?.questionAnswer === undefined
        ? null
        : parseQuestionAnswer(ann.questionAnswer);
    if (answer) {
      answers.push(answer);
    } else {
      annotations.push(ann);
    }
  }
  return { answers, annotations };
};

/** Export items when a document's blocks are unknown: the answers' own
 *  prompts and lines, numbered in answer order. */
const questionItemsFromAnswers = (
  answers: QuestionAnswer[]
): QuestionExportItem[] =>
  answers.map((a, i) => ({
    key: a.key,
    number: i + 1,
    prompt: a.prompt,
    ...((a.sourceLine ?? 0) === 0 ? {} : { line: a.sourceLine }),
    recommendedLabels: [],
    settled: false,
  }));

/** The diff-block index of a comment made in the plan/version diff view
 *  (`blockId` `diff-block-N`), or null for every other annotation. */
const diffBlockIndex = (ann: ExportAnnotation): number | null => {
  const match =
    typeof ann?.blockId === "string"
      ? /^diff-block-(?<part1>\d+)$/u.exec(ann.blockId)
      : null;
  return match ? Number(match[1]) : null;
};

/**
 * Sort annotations in DOCUMENT order: by the block's position in `blocks`,
 * then by offset. Without blocks (a linked document whose text is unknown)
 * block ids compare numerically, so block-10 never precedes block-2.
 *
 * Comments made in the version diff view (`diff-block-N`) cannot be placed in
 * the document: N indexes the diff against whichever base was selected, and
 * nothing in the annotation maps it back to a block. They go together AFTER
 * every other comment, in diff order (which is itself document order, since
 * the diff walks the document). A list with no diff comments sorts exactly as
 * before.
 */
const sortAnnotationsInDocumentOrder = <T extends ExportAnnotation>(
  annotations: T[],
  blocks: Block[] | undefined
): T[] => {
  const order = new Map<string, number>();
  for (const [index, blk] of (blocks ?? []).entries()) {
    order.set(blk.id, index);
  }
  return annotations.toSorted((a, b) => {
    const diffA = diffBlockIndex(a);
    const diffB = diffBlockIndex(b);
    if (diffA !== null || diffB !== null) {
      if (diffA === null) {
        return -1;
      }
      if (diffB === null) {
        return 1;
      }
      if (diffA !== diffB) {
        return diffA - diffB;
      }
      return Number(a.startOffset) - Number(b.startOffset);
    }
    if (a.blockId !== b.blockId) {
      // Two ids missing from `blocks` share position -1; fall through to the
      // offset so the main document keeps its pre-#1696 order.
      const byBlock = blocks
        ? (order.get(a.blockId ?? "") ?? -1) -
          (order.get(b.blockId ?? "") ?? -1)
        : (a.blockId ?? "").localeCompare(b.blockId ?? "", undefined, {
            numeric: true,
          });
      if (byBlock) {
        return byBlock;
      }
    }
    return Number(a.startOffset) - Number(b.startOffset);
  });
};

/** `Label Summary` heading (at `level`) tallying quick labels, or '' when none. */
const labelSummaryBlock = (
  sortedAnns: ExportAnnotation[],
  level: number
): string => {
  const labeledAnns = sortedAnns.filter(
    (a): a is ExportAnnotation & { text: string } =>
      a.isQuickLabel === true && hasText(a.text)
  );
  if (labeledAnns.length === 0) {
    return "";
  }
  const grouped = new Map<string, number>();
  for (const a of labeledAnns) {
    grouped.set(a.text, (grouped.get(a.text) ?? 0) + 1);
  }
  let output = `${"#".repeat(level)} Label Summary\n\n`;
  for (const [text, count] of grouped) {
    output += `- **${text}**: ${count}\n`;
  }
  output += "\n";
  return output;
};

const hashes = (n: number) => "#".repeat(n);

/**
 * The numbered feedback entries of ONE document, shared by the root export
 * (`exportAnnotations`, entries at `##`) and every linked/folder document
 * (`exportLinkedDocAnnotations`, entries at `###` under the file heading), so
 * a document's comments read the same whichever section carries them: line
 * labels, `[In diff content]`, quick labels with their tip, element context,
 * skill references, images, and threaded replies.
 */
const renderAnnotationEntries = (
  sortedAnns: ExportAnnotation[],
  blocks: Block[] | undefined,
  opts: { subject: string; level: number; injectedSkills: Set<string> }
): string => {
  const { subject, injectedSkills } = opts;
  let output = "";

  // Live app sessions stamp annotations with the page they were made on.
  // When any exported annotation carries a pageUrl, entries are grouped under
  // per-page `## Page:` headings in order of first appearance and every entry
  // demotes to `###` so it nests BELOW its page header (a `### Page:` header
  // over `##` entries would invert the hierarchy); annotations without a page
  // (e.g. globals) come first under no heading, at the same `###` level so
  // entries render uniformly. Numbers stay GLOBAL: each entry keeps the
  // number of its position in the ungrouped order, matching the on-page
  // marker numbering, so grouped sections may show non-contiguous numbers.
  // With no pageUrl anywhere the output is byte-identical to the ungrouped
  // export (entries at `level`, no page headers).
  const hasPageGroups = sortedAnns.some(
    (a: ExportAnnotation) =>
      typeof a.pageUrl === "string" && a.pageUrl.length > 0
  );
  const annotationNumbers = new Map<ExportAnnotation, number>(
    sortedAnns.map((ann, index) => [ann, index + 1])
  );
  let emitOrder = sortedAnns;
  if (hasPageGroups) {
    const unpaged = sortedAnns.filter(
      (a: ExportAnnotation) => !hasText(a.pageUrl)
    );
    const pageOrder: string[] = [];
    for (const ann of sortedAnns) {
      if (hasText(ann.pageUrl) && !pageOrder.includes(ann.pageUrl)) {
        pageOrder.push(ann.pageUrl);
      }
    }
    emitOrder = [
      ...unpaged,
      ...pageOrder.flatMap((page) =>
        sortedAnns.filter((a: ExportAnnotation) => a.pageUrl === page)
      ),
    ];
  }

  // Threaded replies (`inReplyTo`): a reply is emitted as a nested exchange
  // under its parent's entry rather than as its own numbered entry, so the
  // coding agent reads the conversation in order. The threading rule is the
  // shared one (resolveReplyParents): a reply whose parent is not in the
  // export, a self-reference, and every member of an inReplyTo cycle render
  // as ordinary entries in original order, so no annotation is ever dropped
  // and the header count always equals what is emitted. With no `inReplyTo`
  // anywhere the output is byte-identical to the ungrouped export.
  const replyParents = resolveReplyParents(
    sortedAnns.flatMap(({ id, inReplyTo }) =>
      typeof id === "string" ? [{ id, inReplyTo: inReplyTo ?? null }] : []
    )
  );
  const isReply = (a: ExportAnnotation) =>
    isPresent(replyParents.get(a.id ?? ""));
  const hasReplies = sortedAnns.some(isReply);
  // Children are grouped once (creation order within a parent); the old
  // per-level re-filter and re-sort of the whole list made a long thread
  // quadratic in both time and output size.
  const repliesByParent = new Map<string, ExportAnnotation[]>();
  if (hasReplies) {
    for (const a of sortedAnns) {
      const parent = replyParents.get(a.id ?? "");
      if (!hasText(parent)) {
        continue;
      }
      const list = repliesByParent.get(parent) ?? [];
      list.push(a);
      repliesByParent.set(parent, list);
    }
    for (const list of repliesByParent.values()) {
      list.sort(
        (a: ExportAnnotation, b: ExportAnnotation) =>
          Number(a.createdA) - Number(b.createdA)
      );
    }
    emitOrder = emitOrder.filter((a) => !isReply(a));
    // Numbers stay consecutive over the entries that are actually emitted.
    annotationNumbers.clear();
    for (const [index, ann] of emitOrder.entries()) {
      annotationNumbers.set(ann, index + 1);
    }
  }
  // Nesting indent is capped so the export stays linear in the thread size
  // (an uncapped indent on a 5,000-deep chain is 25 MB of whitespace) and
  // the emission is an explicit stack rather than recursion, so a deep chain
  // costs neither stack frames nor repeated string copies.
  const MAX_REPLY_INDENT_DEPTH = 8;
  const replyBlock = (parent: ExportAnnotation): string => {
    const parts: string[] = [];
    const stack: { reply: ExportAnnotation; depth: number }[] = [];
    const pushReplies = (of: ExportAnnotation, depth: number) => {
      const replies = repliesByParent.get(of.id ?? "");
      if (!replies) {
        return;
      }
      for (let i = replies.length - 1; i >= 0; i -= 1) {
        stack.push({ reply: requireValue(replies[i]), depth });
      }
    };
    pushReplies(parent, 0);
    while (stack.length > 0) {
      const { reply, depth } = requireValue(stack.pop());
      const who = hasText(reply.author) ? reply.author : "reply";
      const indent = "  ".repeat(Math.min(depth, MAX_REPLY_INDENT_DEPTH));
      parts.push(
        `${indent}- **Reply (${who}):** ${(reply.text ?? "").replaceAll(/\r?\n/gu, `\n${indent}  `)}\n`
      );
      if (reply.images && reply.images.length > 0) {
        for (const img of reply.images) {
          parts.push(`${indent}  - [${img.name}] \`${img.path}\`\n`);
        }
      }
      pushReplies(reply, depth + 1);
    }
    return parts.join("");
  };

  let lastEmittedPage: string | null = null;
  const appendComment = (ann: ExportAnnotation) => {
    switch (ann.type ?? "") {
      case "DELETION": {
        output += `Remove this\n`;
        output += `\`\`\`\n${ann.originalText}\n\`\`\`\n`;
        output += `> I don't want this in the ${subject}.\n`;
        break;
      }

      case "COMMENT": {
        if (ann.isQuickLabel === true) {
          output += `[${ann.text}] ${commentHeadingLine(ann)}\n`;
          output += diagramLocationExportLine(ann);
          if (hasText(ann.quickLabelTip)) {
            output += `> ${ann.quickLabelTip}\n`;
          }
        } else {
          output += `${commentHeadingLine(ann)}\n`;
          output += diagramLocationExportLine(ann);
          output += `> ${ann.text}\n`;
        }
        break;
      }

      case "GLOBAL_COMMENT": {
        output += `General feedback about the ${subject}\n`;
        output += `> ${ann.text}\n`;
        break;
      }
      default: {
        break;
      }
    }
  };

  const appendEntries = () => {
    for (const ann of emitOrder) {
      if (
        hasPageGroups &&
        hasText(ann.pageUrl) &&
        ann.pageUrl !== lastEmittedPage
      ) {
        output += `${hashes(opts.level)} Page: ${ann.pageUrl}\n\n`;
        lastEmittedPage = ann.pageUrl;
      }
      output += `${hashes(hasPageGroups ? opts.level + 1 : opts.level)} ${annotationNumbers.get(ann)}. `;

      // Add diff context label if annotation was created in diff view
      if (hasText(ann.diffContext)) {
        output += `[In diff content] `;
      } else {
        const lineLabel = blocks ? lineLabelForAnnotation(blocks, ann) : null;
        if (hasText(lineLabel)) {
          output += `(${lineLabel}) `;
        }
      }

      appendComment(ann);

      // Raw-HTML / live-app pinpoints describe their element for the agent
      // (the grouped export's `## Page:` heading already carries the route).
      output += elementContextExportBlock(ann, { includeRoute: false });
      // Multi-target raw-HTML comments list every additional covered element.
      output += additionalTargetsExportBlock(ann);

      // Skill references in the comment text (no-op unless a catalog is
      // registered). An annotation carrying a `source` arrived through the
      // external-annotations API, not from the reviewer — it may list skills
      // but must never cause a human-only skill's instructions to be injected.
      if (!(ann.isQuickLabel === true)) {
        output += skillReferenceExportBlock(ann.text, injectedSkills, {
          external: hasText(ann.source),
        });
      }

      // Add attached images for this annotation
      if (ann.images && ann.images.length > 0) {
        output += `**Attached images:**\n`;
        for (const img of ann.images) {
          output += `- [${img.name}] \`${img.path}\`\n`;
        }
      }

      // Threaded replies nest under the entry they answer.
      if (hasReplies) {
        const thread = replyBlock(ann);
        if (thread) {
          output += `**Replies:**\n${thread}`;
        }
      }

      output += "\n";
    }
  };
  appendEntries();

  return output;
};

export const exportAnnotations = (
  blocks: Block[],
  allAnnotations: ExportAnnotation[],
  globalAttachments: ImageAttachment[] = [],
  title = "Plan Feedback",
  subject = "plan",
  opts: ExportAnnotationsOptions = {}
): string => {
  // Answers to `:::question` blocks are printed first, in their own section,
  // and never counted as numbered feedback.
  const { answers, annotations } = splitQuestionAnswers(allAnnotations);
  const answersSection =
    answers.length > 0
      ? formatQuestionAnswersSection(
          questionExportItems(indexQuestionBlocks(blocks)),
          answers,
          { headingLevel: 2 }
        )
      : "";
  if (
    annotations.length === 0 &&
    globalAttachments.length === 0 &&
    !answersSection
  ) {
    return "No changes detected.";
  }

  const sortedAnns = sortAnnotationsInDocumentOrder(annotations, blocks);

  // One injection per export: a human-only skill referenced by several
  // comments has its instructions injected once (see skillReferenceExportBlock).
  const injectedSkills = new Set<string>();

  let output = `# ${title}\n\n`;

  if (opts.sourceConverted === true) {
    output += `> Note: Line numbers below refer to the converted markdown, not the original HTML/URL source.\n\n`;
  }

  output += answersSection;

  // Add global reference images section if any
  if (globalAttachments.length > 0) {
    output += `## Reference Images\n`;
    output += `Please review these reference images (use the Read tool to view):\n`;
    for (const [idx, img] of globalAttachments.entries()) {
      output += `${idx + 1}. [${img.name}] \`${img.path}\`\n`;
    }
    output += `\n`;
  }

  if (annotations.length > 0) {
    output += `I've reviewed this ${subject} and have ${annotations.length} piece${annotations.length > 1 ? "s" : ""} of feedback:\n\n`;
  }

  output += renderAnnotationEntries(sortedAnns, blocks, {
    subject,
    level: 2,
    injectedSkills,
  });

  output += `---\n`;

  const summary = labelSummaryBlock(sortedAnns, 2);
  if (summary) {
    output += `\n${summary}`;
  }

  return output;
};

export interface LinkedDocAnnotationEntry {
  annotations: Annotation[];
  globalAttachments: ImageAttachment[];
  markdown?: string | undefined;
  blocks?: Block[] | undefined;
  isConverted?: boolean | undefined;
}

/** Section heading for exportLinkedDocAnnotations. The default describes
 *  documents a plan links to; a folder session's documents are not that. */
export interface LinkedDocExportHeading {
  title: string;
  intro: string;
}

export const LINKED_DOC_EXPORT_HEADING: LinkedDocExportHeading = {
  title: "Linked Document Feedback",
  intro: "The following feedback is on documents referenced in the plan.",
};

export const FOLDER_DOC_EXPORT_HEADING: LinkedDocExportHeading = {
  title: "Folder Document Feedback",
  intro:
    "The following feedback is on files in the reviewed folder, grouped by file.",
};

export const BUNDLE_DOC_EXPORT_HEADING: LinkedDocExportHeading = {
  title: "File Feedback",
  intro:
    "The following feedback is on the files under review, one section per file, in the order they were given for review.",
};

export const exportLinkedDocAnnotations = (
  docAnnotations: Map<string, LinkedDocAnnotationEntry>,
  heading: LinkedDocExportHeading = LINKED_DOC_EXPORT_HEADING
): string => {
  let output = `\n# ${heading.title}\n\n${heading.intro}\n\n`;

  // One injection per export, across all linked documents.
  const injectedSkills = new Set<string>();

  for (const [
    filepath,
    {
      annotations: docAnnotationList,
      globalAttachments,
      blocks: docBlocks,
      markdown: docMarkdown,
      isConverted,
    },
  ] of docAnnotations) {
    if (docAnnotationList.length === 0 && globalAttachments.length === 0) {
      continue;
    }
    const { answers, annotations } = splitQuestionAnswers(docAnnotationList);

    output += `## ${filepath}${isConverted === true ? " (converted from HTML — line numbers refer to converted markdown)" : ""}\n\n`;

    if (answers.length > 0) {
      const questionBlocks =
        docBlocks ??
        (docMarkdown === undefined ? null : parseMarkdownToBlocks(docMarkdown));
      const items = questionBlocks
        ? questionExportItems(indexQuestionBlocks(questionBlocks))
        : questionItemsFromAnswers(answers);
      output += formatQuestionAnswersSection(items, answers, {
        headingLevel: 3,
      });
    }

    if (globalAttachments.length > 0) {
      output += `### Reference Images\n`;
      output += `Please review these reference images (use the Read tool to view):\n`;
      for (const [idx, img] of globalAttachments.entries()) {
        output += `${idx + 1}. [${img.name}] \`${img.path}\`\n`;
      }
      output += `\n`;
    }

    const sortedAnns = sortAnnotationsInDocumentOrder(annotations, docBlocks);

    if (annotations.length > 0 || answers.length === 0) {
      output += `I've reviewed this document and have ${annotations.length} piece${annotations.length === 1 ? "" : "s"} of feedback:\n\n`;
    }

    output += renderAnnotationEntries(sortedAnns, docBlocks, {
      subject: "document",
      level: 3,
      injectedSkills,
    });
    output += labelSummaryBlock(sortedAnns, 3);
  }

  output += `---\n`;
  return output;
};

export const exportEditorAnnotations = (
  editorAnnotations: EditorAnnotation[]
): string => {
  if (editorAnnotations.length === 0) {
    return "";
  }

  let output = `\n# Editor File Annotations\n\nThe following annotations reference code files in the project.\n\n`;

  for (const [index, ann] of editorAnnotations.entries()) {
    const lineRange =
      ann.lineStart === ann.lineEnd
        ? `line ${ann.lineStart}`
        : `lines ${ann.lineStart}-${ann.lineEnd}`;

    output += `## ${index + 1}. ${ann.filePath} (${lineRange})\n`;
    output += `\`\`\`\n${ann.selectedText}\n\`\`\`\n`;

    if (hasText(ann.comment)) {
      output += `> ${ann.comment}\n`;
    }

    output += "\n";
  }

  output += `---\n`;
  return output;
};

export const exportCodeFileAnnotations = (
  annotations: CodeAnnotation[]
): string => {
  if (annotations.length === 0) {
    return "";
  }

  let output = `\n# Code File Feedback\n\nThe following feedback is on code files referenced from the reviewed document.\n\n`;
  // One injection per export, across all code-file comments.
  const injectedSkills = new Set<string>();
  const sorted = annotations.toSorted((a, b) => {
    if (a.filePath !== b.filePath) {
      return a.filePath.localeCompare(b.filePath);
    }
    if (a.lineStart !== b.lineStart) {
      return a.lineStart - b.lineStart;
    }
    return a.createdAt - b.createdAt;
  });

  for (const [index, ann] of sorted.entries()) {
    const lineRange =
      ann.lineStart === ann.lineEnd
        ? `line ${ann.lineStart}`
        : `lines ${ann.lineStart}-${ann.lineEnd}`;

    output += `## ${index + 1}. ${ann.filePath} (${lineRange})\n`;
    if (hasText(ann.originalCode)) {
      output += `\`\`\`\n${ann.originalCode}\n\`\`\`\n`;
    }
    if (hasText(ann.text)) {
      output += `> ${ann.text}\n`;
    }
    // External (tool-sourced) comments list skills but never inject.
    output += skillReferenceExportBlock(ann.text, injectedSkills, {
      external: Boolean(ann.source),
    });
    if (ann.images && ann.images.length > 0) {
      output += `**Attached images:**\n`;
      for (const img of ann.images) {
        output += `- [${img.name}] \`${img.path}\`\n`;
      }
    }
    output += "\n";
  }

  output += `---\n`;
  return output;
};

/** What `formatDraftAnnotationsForAsk` lists: the same collections the
 *  feedback export reads, before the reviewer submits them. */
export interface DraftAnnotationsForAsk {
  /** The session's own document (plan, file, message). */
  annotations: readonly Annotation[];
  blocks?: Block[];
  globalAttachments?: readonly ImageAttachment[];
  /** Every other document holding drafts, by path. */
  documents?: ReadonlyMap<string, LinkedDocAnnotationEntry>;
  codeAnnotations?: readonly CodeAnnotation[];
  editorAnnotations?: readonly EditorAnnotation[];
}

const MAX_ASK_DRAFT_ENTRIES = 60;
const ASK_DRAFT_QUOTE_CHARS = 160;
const ASK_DRAFT_TEXT_CHARS = 1000;

const imageList = (list: readonly ImageAttachment[]): string =>
  list
    .map(
      (img) => `[${safeInline(img?.name, 80)}] ${safeInline(img?.path, 300)}`
    )
    .join(", ");

const placeOf = (
  blocks: Block[] | undefined,
  ann: Annotation
): string | null => {
  if (ann.diffContext) {
    return "in the version diff";
  }
  return blocks ? lineLabelForAnnotation(blocks, ann) : null;
};

/**
 * The reviewer's UNSUBMITTED annotations as a plain list, for an "Ask this
 * session" question (#1748). It is deliberately not the feedback export: no
 * title, no "I've reviewed this … and have N pieces of feedback", no numbered
 * "Feedback on" headings, no injected skill instructions. The session that
 * reads it is the agent the review is for, so a draft must read as something
 * the reviewer is still writing, not as a request. The server wraps the list
 * in a read-only frame (`SESSION_ASK_DRAFTS_LABEL`); this function only lists.
 *
 * One line per draft (`Draft 2 (line 14): comment on "…" — …`), numbered in
 * document order so a question can say "draft 2"; every page-, file- or
 * reviewer-supplied string is collapsed to one line and capped. Empty string
 * when there are no drafts.
 */
const draftImages = (list: unknown): string =>
  Array.isArray(list) && list.length > 0
    ? ` (attached: ${imageList(list)})`
    : "";
const draftText = (value: unknown) => safeInline(value, ASK_DRAFT_TEXT_CHARS);
const quoteDraft = (value: unknown) =>
  `"${safeInline(value, ASK_DRAFT_QUOTE_CHARS)}"`;
export const formatDraftAnnotationsForAsk = (
  input: DraftAnnotationsForAsk
): string => {
  interface Row {
    ann: Annotation;
    where: string | null;
  }
  const rows: Row[] = [];
  for (const ann of sortAnnotationsInDocumentOrder(
    [...input.annotations],
    input.blocks
  )) {
    rows.push({ ann, where: placeOf(input.blocks, ann) });
  }
  for (const [path, doc] of input.documents ?? []) {
    for (const ann of sortAnnotationsInDocumentOrder(
      [...doc.annotations],
      doc.blocks
    )) {
      const line = placeOf(doc.blocks, ann);
      rows.push({
        ann,
        where: hasText(line)
          ? `${safeInline(path, 300)}, ${line}`
          : safeInline(path, 300),
      });
    }
  }

  const numbers = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    if (typeof row.ann?.id === "string") {
      numbers.set(row.ann.id, index + 1);
    }
  }
  const replyParents = resolveReplyParents(rows.map((row) => row.ann));

  const lines: string[] = [];
  const appendDocumentDrafts = () => {
    for (const [index, { ann, where }] of rows.entries()) {
      const parent = replyParents.get(ann.id);
      const parentNumber = hasText(parent) ? numbers.get(parent) : undefined;
      const head = `Draft ${index + 1}${hasText(where) ? ` (${where})` : ""}:`;
      const from = hasText(ann.source)
        ? ` (from ${safeInline(ann.source, 60)})`
        : "";
      const answer =
        ann.questionAnswer === null || ann.questionAnswer === undefined
          ? null
          : parseQuestionAnswer(ann.questionAnswer);
      let body: string;
      if (answer) {
        body = `answer to the question ${quoteDraft(answer.prompt)} — ${draftText(formatQuestionAnswerText(answer))}`;
      } else if (parentNumber !== undefined) {
        body = `reply to draft ${parentNumber} — ${draftText(ann.text)}`;
      } else if (ann.type === AnnotationType.DELETION) {
        body = `suggests removing ${quoteDraft(ann.originalText)}`;
      } else if (ann.type === AnnotationType.GLOBAL_COMMENT) {
        body = `general note — ${draftText(ann.text)}`;
      } else {
        const subject = elementSubject(ann) ?? quoteDraft(ann.originalText);
        const anchor =
          ann.diagramAnchor === undefined
            ? null
            : parseDiagramAnchor(ann.diagramAnchor);
        const target = anchor
          ? `${subject} [${safeInline(diagramAnchorLocationLine(anchor), 300)}]`
          : subject;
        body =
          ann.isQuickLabel === true
            ? `label ${quoteDraft(ann.text)} on ${target}`
            : `comment on ${target} — ${draftText(ann.text)}`;
      }
      lines.push(`${head} ${body}${from}${draftImages(ann.images)}`);
    }
  };
  appendDocumentDrafts();

  const appendCodeDrafts = () => {
    let next = rows.length;
    for (const ann of input.codeAnnotations ?? []) {
      next += 1;
      const range =
        ann.lineStart === ann.lineEnd
          ? `line ${ann.lineStart}`
          : `lines ${ann.lineStart}–${ann.lineEnd}`;
      const on = hasText(ann.originalCode)
        ? ` on ${quoteDraft(ann.originalCode)}`
        : "";
      lines.push(
        `Draft ${next} (${safeInline(ann.filePath, 300)}, ${range}): comment${on} — ${draftText(ann.text)}${hasText(ann.source) ? ` (from ${safeInline(ann.source, 60)})` : ""}${draftImages(ann.images)}`
      );
    }
    for (const ann of input.editorAnnotations ?? []) {
      next += 1;
      const range =
        ann.lineStart === ann.lineEnd
          ? `line ${ann.lineStart}`
          : `lines ${ann.lineStart}–${ann.lineEnd}`;
      lines.push(
        `Draft ${next} (${safeInline(ann.filePath, 300)}, ${range}): comment on ${quoteDraft(ann.selectedText)} — ${draftText(ann.comment)}`
      );
    }
  };
  appendCodeDrafts();

  const shown = lines.slice(0, MAX_ASK_DRAFT_ENTRIES);
  if (lines.length > shown.length) {
    shown.push(`… and ${lines.length - shown.length} more draft annotations`);
  }

  const attachments = input.globalAttachments ?? [];
  if (attachments.length > 0) {
    shown.push(`Reference images: ${imageList(attachments)}`);
  }
  for (const [path, doc] of input.documents ?? []) {
    if (doc.globalAttachments.length > 0) {
      shown.push(
        `Reference images (${safeInline(path, 300)}): ${imageList(doc.globalAttachments)}`
      );
    }
  }
  return shown.join("\n");
};

export interface MessageAnnotationEntry {
  messageId: string;
  text: string;
  timestamp?: string | undefined;
  annotations: Annotation[];
  globalAttachments: ImageAttachment[];
  blocks?: Block[] | undefined;
  linkedDocs?: Map<string, LinkedDocAnnotationEntry> | undefined;
  codeAnnotations?: CodeAnnotation[] | undefined;
}

const MESSAGE_EXCERPT_MAX_CHARS = 1200;

const excerptMessageText = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed.length <= MESSAGE_EXCERPT_MAX_CHARS) {
    return trimmed;
  }
  return `${trimmed.slice(0, MESSAGE_EXCERPT_MAX_CHARS).trimEnd()}...`;
};

const fencedBlock = (text: string, language = ""): string => {
  let fence = "```";
  while (text.includes(fence)) {
    fence += "`";
  }
  return `${fence}${language}\n${text}\n${fence}\n`;
};

export const exportMessageAnnotations = (
  entries: MessageAnnotationEntry[]
): string => {
  const populated = entries.filter((entry) => {
    const linkedDocCount = entry.linkedDocs
      ? [...entry.linkedDocs.values()].reduce(
          (sum, doc) =>
            sum + doc.annotations.length + doc.globalAttachments.length,
          0
        )
      : 0;
    return (
      entry.annotations.length > 0 ||
      entry.globalAttachments.length > 0 ||
      (entry.codeAnnotations?.length ?? 0) > 0 ||
      linkedDocCount > 0
    );
  });

  if (populated.length === 0) {
    return "User reviewed the messages and has no feedback.";
  }

  let output = `# Message Feedback\n\nThe following feedback spans ${populated.length} assistant message${populated.length === 1 ? "" : "s"}. Each section includes an excerpt of the message it applies to.\n\n`;

  for (const [index, entry] of populated.entries()) {
    const label = hasText(entry.timestamp) ? ` (${entry.timestamp})` : "";
    output += `## Message ${index + 1}${label}\n\n`;
    output += `Message excerpt:\n`;
    output += fencedBlock(excerptMessageText(entry.text), "markdown");
    output += "\n";

    if (entry.annotations.length > 0 || entry.globalAttachments.length > 0) {
      output += exportAnnotations(
        entry.blocks ?? parseMarkdownToBlocks(entry.text),
        entry.annotations,
        entry.globalAttachments,
        `Feedback for Message ${index + 1}`,
        "message"
      );
      output += "\n";
    }

    const hasLinkedDocFeedback = entry.linkedDocs
      ? [...entry.linkedDocs.values()].some(
          (doc) =>
            doc.annotations.length > 0 || doc.globalAttachments.length > 0
        )
      : false;
    if (entry.linkedDocs && hasLinkedDocFeedback) {
      output += exportLinkedDocAnnotations(entry.linkedDocs);
      output += "\n";
    }

    if (entry.codeAnnotations && entry.codeAnnotations.length > 0) {
      output += exportCodeFileAnnotations(entry.codeAnnotations);
      output += "\n";
    }
  }

  return output.trimEnd();
};
