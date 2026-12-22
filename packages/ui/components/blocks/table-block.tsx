import React, { useRef } from "react";

import type { Block } from "../../types";
import { renderedId } from "../../utils/render-block";
import { InlineMarkdown } from "../inline-markdown";

interface TableBlockProps {
  block: Block;
  onHover?: ((element: HTMLElement) => void) | undefined;
  onLeave?: (() => void) | undefined;
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  githubRepo?: string | undefined;
  repoHost?: string | undefined;
}

const parseRow = (line: string): string[] =>
  line
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

// Parse pipe-delimited markdown table content into headers + rows.
// Exported so TableToolbar can reuse it to build a CSV copy without
// needing a second parser.
export const parseTableContent = (
  content: string
): { headers: string[]; rows: string[][] } => {
  const lines = content.split("\n").filter((line) => line.trim());
  const [firstLine] = lines;
  if (firstLine === undefined) {
    return { headers: [], rows: [] };
  }

  const headers = parseRow(firstLine);
  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (rawLine === undefined) {
      continue;
    }
    const line = rawLine.trim();
    if (/^[|\-:\s]+$/u.test(line)) {
      continue;
      // separator row
    }
    rows.push(parseRow(line));
  }
  return { headers, rows };
};

// RFC 4180 CSV escaping: quote values that contain a comma, double-quote,
// CR, or LF; escape inner double-quotes by doubling them.
const csvEscape = (value: string): string => {
  if (/[",\r\n]/u.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
};

// Build RFC 4180 CSV from pre-parsed headers + rows. The popout uses this
// directly with TanStack's visible (filter + sort applied) rows.
export const buildCsvFromRows = (
  headers: string[],
  rows: string[][]
): string => {
  const lines = [headers, ...rows].map((row) => row.map(csvEscape).join(","));
  return lines.join("\n");
};

// Rebuild a pipe-delimited markdown table from pre-parsed headers + rows.
// Inverse of parseTableContent. Whitespace normalized (one space per cell
// padding). The popout uses this for copy-as-markdown when filter or sort
// might change what the user sees.
// parseTableContent unescapes `\|` → `|`, so cells may hold literal pipes.
// Re-escape on the way out — otherwise the serialized table sprouts extra
// columns wherever a cell had a pipe.
const mdCellEscape = (value: string): string => value.replaceAll("|", "\\|");

export const buildMarkdownTable = (
  headers: string[],
  rows: string[][]
): string => {
  const headerLine = `| ${headers.map(mdCellEscape).join(" | ")} |`;
  const separator = `| ${headers.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map(
    (row) => `| ${row.map(mdCellEscape).join(" | ")} |`
  );
  return [headerLine, separator, ...bodyLines].join("\n");
};

// Convert the markdown table's pipe-delimited source into RFC 4180 CSV.
// The hover toolbar uses this on the raw block content (no filter state).
export const buildCsv = (markdown: string): string => {
  const { headers, rows } = parseTableContent(markdown);
  return buildCsvFromRows(headers, rows);
};

export const TableBlock: React.FC<TableBlockProps> = ({
  block,
  onHover,
  onLeave,
  onOpenLinkedDoc,
  onOpenCodeFile,
  onNavigateAnchor,
  imageBaseDir,
  onImageClick,
  githubRepo,
  repoHost,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const { headers, rows } = parseTableContent(block.content);

  const handleMouseEnter = () => {
    if (containerRef.current && onHover) {
      onHover(containerRef.current);
    }
  };

  return (
    <div
      ref={containerRef}
      className="my-4 overflow-x-auto"
      data-block-id={renderedId(block)}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={onLeave}
    >
      <table className="min-w-full border-collapse text-sm">
        <thead>
          <tr className="border-border border-b">
            {headers.map((header, i) => (
              <th
                key={i}
                className="text-foreground/90 bg-muted/30 px-3 py-2 text-left font-semibold"
              >
                <InlineMarkdown
                  imageBaseDir={imageBaseDir}
                  onImageClick={onImageClick}
                  text={header}
                  onOpenLinkedDoc={onOpenLinkedDoc}
                  onOpenCodeFile={onOpenCodeFile}
                  onNavigateAnchor={onNavigateAnchor}
                  githubRepo={githubRepo}
                  repoHost={repoHost}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => (
            <tr
              key={rowIdx}
              className="border-border/50 hover:bg-muted/20 border-b"
            >
              {row.map((cell, cellIdx) => (
                <td key={cellIdx} className="text-foreground/80 px-3 py-2">
                  <InlineMarkdown
                    imageBaseDir={imageBaseDir}
                    onImageClick={onImageClick}
                    text={cell}
                    onOpenLinkedDoc={onOpenLinkedDoc}
                    onOpenCodeFile={onOpenCodeFile}
                    onNavigateAnchor={onNavigateAnchor}
                    githubRepo={githubRepo}
                    repoHost={repoHost}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
