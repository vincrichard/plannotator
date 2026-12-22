import React, { useMemo } from "react";
/**
 * PlanRawDiffView — Raw markdown diff mode (P2 style)
 *
 * Shows the raw markdown source with +/- prefixed lines,
 * like a traditional code diff. Monospace font, line numbers,
 * colored backgrounds.
 */

import type { PlanDiffBlock } from "../../utils/plan-diff-engine";
import { hasText } from "../../utils/values";

interface PlanRawDiffViewProps {
  blocks: PlanDiffBlock[];
}

interface DiffLine {
  type: "added" | "removed" | "unchanged";
  content: string;
  lineNumber: number | null;
}

export const PlanRawDiffView: React.FC<PlanRawDiffViewProps> = ({ blocks }) => {
  const lines = useMemo(() => {
    const result: DiffLine[] = [];
    let lineNum = 1;
    const nextLineNumber = () => {
      const value = lineNum;
      lineNum += 1;
      return value;
    };

    for (const block of blocks) {
      const rawLines = block.content.split("\n");
      // Remove trailing empty string from split
      if (rawLines.length > 0 && rawLines.at(-1) === "") {
        rawLines.pop();
      }

      if (block.type === "modified" && hasText(block.oldContent)) {
        // Show old content as removed
        const oldLines = block.oldContent.split("\n");
        if (oldLines.length > 0 && oldLines.at(-1) === "") {
          oldLines.pop();
        }
        for (const line of oldLines) {
          result.push({ type: "removed", content: line, lineNumber: null });
        }
        // Show new content as added
        for (const line of rawLines) {
          result.push({
            type: "added",
            content: line,
            lineNumber: nextLineNumber(),
          });
        }
      } else if (block.type === "added") {
        for (const line of rawLines) {
          result.push({
            type: "added",
            content: line,
            lineNumber: nextLineNumber(),
          });
        }
      } else if (block.type === "removed") {
        for (const line of rawLines) {
          result.push({ type: "removed", content: line, lineNumber: null });
        }
      } else {
        for (const line of rawLines) {
          result.push({
            type: "unchanged",
            content: line,
            lineNumber: nextLineNumber(),
          });
        }
      }
    }

    return result;
  }, [blocks]);

  return (
    <div className="bg-muted/30 border-border/30 overflow-x-auto rounded-lg border font-mono text-[13px] leading-relaxed">
      <div>
        {lines.map((line, index) => {
          const lineClass = () => {
            if (line.type === "added") {
              return "plan-diff-line-added";
            }
            if (line.type === "removed") {
              return "plan-diff-line-removed";
            }
            return "hover:bg-muted/30";
          };
          const linePrefix = () => {
            if (line.type === "added") {
              return "+";
            }
            if (line.type === "removed") {
              return "-";
            }
            return " ";
          };
          return (
            <div key={index} className={`flex px-4 py-0.5 ${lineClass()}`}>
              {/* Gutter: +/- prefix */}
              <div className="w-5 flex-shrink-0 pr-2 text-right opacity-60 select-none">
                {linePrefix()}
              </div>
              {/* Line number */}
              <div className="text-muted-foreground/40 w-8 flex-shrink-0 pr-3 text-right text-[11px] select-none">
                {line.lineNumber ?? ""}
              </div>
              {/* Content */}
              <div className="min-w-0 break-words whitespace-pre-wrap">
                {line.content || " "}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
