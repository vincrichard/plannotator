import { parsePatchHunks } from "@plannotator/shared/patch-hunks";

export type ReviewSearchSide = "addition" | "deletion" | "context";

const SNIPPET_CONTEXT = 28;

export interface ReviewSearchableDiffFile {
  path: string;
  oldPath?: string;
  patch: string;
  additions: number;
  deletions: number;
}

export interface ReviewSearchMatch {
  id: string;
  filePath: string;
  side: ReviewSearchSide;
  lineNumber: number;
  altLineNumber?: number;
  text: string;
  matchStart: number;
  matchEnd: number;
  snippet: string;
}

export interface ReviewSearchFileGroup {
  filePath: string;
  fileIndex: number;
  matches: ReviewSearchMatch[];
}

export interface SearchableLine {
  filePath: string;
  side: ReviewSearchSide;
  lineNumber: number;
  altLineNumber?: number;
  text: string;
  normalizedText: string;
}

const buildSearchableLinesForPatch = (
  file: ReviewSearchableDiffFile
): SearchableLine[] => {
  const searchableLines: SearchableLine[] = [];
  for (const hunk of parsePatchHunks(file.patch)) {
    let { oldStart: oldLine, newStart: newLine } = hunk;
    for (const row of hunk.rows) {
      const text = row.slice(1);
      const line = {
        filePath: file.path,
        text,
        normalizedText: text.toLowerCase(),
      };
      if (row.startsWith(" ")) {
        searchableLines.push({
          ...line,
          side: "context",
          lineNumber: newLine,
          altLineNumber: oldLine,
        });
        oldLine += 1;
        newLine += 1;
      } else if (row.startsWith("-")) {
        searchableLines.push({
          ...line,
          side: "deletion",
          lineNumber: oldLine,
        });
        oldLine += 1;
      } else {
        searchableLines.push({
          ...line,
          side: "addition",
          lineNumber: newLine,
        });
        newLine += 1;
      }
    }
  }
  return searchableLines;
};

export const buildSearchIndex = (
  files: ReviewSearchableDiffFile[]
): SearchableLine[] =>
  files.flatMap((file) => buildSearchableLinesForPatch(file));

const buildSnippet = (text: string, start: number, end: number): string => {
  const snippetStart = Math.max(0, start - SNIPPET_CONTEXT);
  const snippetEnd = Math.min(text.length, end + SNIPPET_CONTEXT);
  const prefix = snippetStart > 0 ? "..." : "";
  const suffix = snippetEnd < text.length ? "..." : "";
  return `${prefix}${text.slice(snippetStart, snippetEnd)}${suffix}`;
};

export const findMatchesInIndex = (
  index: SearchableLine[],
  query: string
): ReviewSearchMatch[] => {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    return [];
  }

  const normalizedQuery = trimmedQuery.toLowerCase();
  const matches: ReviewSearchMatch[] = [];

  for (const line of index) {
    let fromIndex = 0;
    let matchCountForLine = 0;

    while (fromIndex <= line.normalizedText.length) {
      const matchStart = line.normalizedText.indexOf(
        normalizedQuery,
        fromIndex
      );
      if (matchStart === -1) {
        break;
      }

      const matchEnd = matchStart + normalizedQuery.length;
      matches.push({
        id: `${line.filePath}:${line.side}:${line.lineNumber}:${matchStart}:${matchCountForLine}`,
        filePath: line.filePath,
        side: line.side,
        lineNumber: line.lineNumber,
        ...(line.altLineNumber === undefined
          ? {}
          : { altLineNumber: line.altLineNumber }),
        text: line.text,
        matchStart,
        matchEnd,
        snippet: buildSnippet(line.text, matchStart, matchEnd),
      });

      matchCountForLine += 1;
      fromIndex = matchStart + Math.max(1, normalizedQuery.length);
    }
  }

  return matches;
};

export const findReviewSearchMatches = (
  files: ReviewSearchableDiffFile[],
  query: string
): ReviewSearchMatch[] => findMatchesInIndex(buildSearchIndex(files), query);

export const groupReviewSearchMatches = (
  files: ReviewSearchableDiffFile[],
  matches: ReviewSearchMatch[]
): ReviewSearchFileGroup[] => {
  const fileIndexByPath = new Map(
    files.map((file, index) => [file.path, index])
  );
  const groups = new Map<string, ReviewSearchFileGroup>();

  for (const match of matches) {
    const existing = groups.get(match.filePath);
    if (existing) {
      existing.matches.push(match);
      continue;
    }

    groups.set(match.filePath, {
      filePath: match.filePath,
      fileIndex: fileIndexByPath.get(match.filePath) ?? -1,
      matches: [match],
    });
  }

  return files
    .map((file) => groups.get(file.path) ?? null)
    .filter((group): group is ReviewSearchFileGroup => group !== null)
    .map((group) => ({
      ...group,
      fileIndex:
        group.fileIndex >= 0
          ? group.fileIndex
          : (fileIndexByPath.get(group.filePath) ?? -1),
    }));
};

export const getReviewSearchSideLabel = (side: ReviewSearchSide): string => {
  if (side === "addition") {
    return "new";
  }
  if (side === "deletion") {
    return "old";
  }
  return "ctx";
};
