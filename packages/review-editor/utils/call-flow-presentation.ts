import type { CallFlowAnnotationTarget } from "@plannotator/ui/types";

export const formatCallFlowInstallSize = (bytes: number): string => {
  const megabytes = Math.ceil(bytes / (1024 * 1024));
  return `~${megabytes.toLocaleString()} MB`;
};

/** Split a repository-relative path into scan-friendly directory and name. */
export const splitCallFlowFilePath = (
  filePath: string
): {
  directory: string;
  name: string;
} => {
  const lastSlash = filePath.lastIndexOf("/");
  if (lastSlash === -1) {
    return { directory: "", name: filePath };
  }
  return {
    directory: filePath.slice(0, lastSlash),
    name: filePath.slice(lastSlash + 1),
  };
};

export type CallFlowRawLineKind = "added" | "removed" | "context";

export interface CallFlowRawLine {
  readonly content: string;
  readonly kind: CallFlowRawLineKind;
  /** One-based position in the response-level canonical CallDiff output. */
  readonly rawLine: number;
}

export interface CallFlowRawSearchMatch {
  readonly lineIndex: number;
  readonly start: number;
  readonly end: number;
}

/** A raw-output annotation target with a required one-based line number. */
export type CallFlowRawAnnotationTarget = Extract<
  CallFlowAnnotationTarget,
  { rawLine: number }
>;

/** Build the durable, review-scoped annotation target for one raw output line. */
export const annotationTargetForCallFlowRawLine = (
  line: CallFlowRawLine
): CallFlowRawAnnotationTarget => ({
  treePath: `raw:${line.rawLine}`,
  entry: "Raw CallDiff output",
  label: line.content || "(blank line)",
  rawLine: line.rawLine,
  side: line.kind === "removed" ? "old" : "new",
});

/**
 * Classify canonical CallDiff output without rewriting it. CallDiff reserves
 * the first column for its status marker (`+`, `-`, or a space), so operators,
 * path hyphens, and headings later in a line remain neutral.
 */
export const getCallFlowRawLines = (
  raw: string,
  rawLineStart = 1
): CallFlowRawLine[] =>
  raw.split("\n").map((content, lineIndex) => {
    const marker = /^(?<marker>[+−-])(?=\s)/u.exec(content)?.[1];
    const resolveKind = (): CallFlowRawLineKind => {
      if (marker === "+") {
        return "added";
      }

      if (marker === "-" || marker === "−") {
        return "removed";
      }

      return "context";
    };
    const kind: CallFlowRawLineKind = resolveKind();
    return { content, kind, rawLine: rawLineStart + lineIndex };
  });

/** Locate non-overlapping, case-insensitive matches without changing raw text. */
export const findCallFlowRawMatches = (
  lines: readonly CallFlowRawLine[],
  query: string
): CallFlowRawSearchMatch[] => {
  if (query.length === 0) {
    return [];
  }
  const escapedQuery = query.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(escapedQuery, "giu");
  const matches: CallFlowRawSearchMatch[] = [];
  for (const [lineIndex, line] of lines.entries()) {
    for (const match of line.content.matchAll(pattern)) {
      const start = match.index;
      matches.push({ lineIndex, start, end: start + match[0].length });
    }
  }
  return matches;
};
