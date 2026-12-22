import { requireRecord } from "@plannotator/core/project";
import React, { useState } from "react";

import type { Annotation, EditorMode } from "../../types";
/**
 * PlanDiffViewer — Orchestrator for plan diff views
 *
 * Replaces the Viewer component when plan diff mode is active.
 * Renders the document card with the same styling, but shows
 * diff content instead of the annotatable plan.
 */
import { runWithCleanup } from "../../utils/async";
import type {
  PlanDiffBlock,
  PlanDiffStats,
} from "../../utils/plan-diff-engine";
import { hasText, nonEmpty } from "../../utils/values";
import { PlanCleanDiffView } from "./plan-clean-diff-view";
import { PlanDiffBadge } from "./plan-diff-badge";
import { PlanDiffModeSwitcher } from "./plan-diff-mode-switcher";
import type { PlanDiffMode } from "./plan-diff-mode-switcher";
import { PlanRawDiffView } from "./plan-raw-diff-view";
import { VSCodeIcon } from "./vs-code-icon";

interface PlanDiffViewerProps {
  diffBlocks: PlanDiffBlock[];
  diffStats: PlanDiffStats;
  diffMode: PlanDiffMode;
  onDiffModeChange: (mode: PlanDiffMode) => void;
  onPlanDiffToggle: () => void;
  repoInfo?:
    | { display: string; branch?: string | undefined }
    | null
    | undefined;
  baseVersionLabel?: string | undefined;
  baseVersion?: number | undefined;
  maxWidth?: number | undefined;
  // Annotation props
  annotations?: Annotation[] | undefined;
  onAddAnnotation?: ((ann: Annotation) => void) | undefined;
  onSelectAnnotation?: ((id: string | null) => void) | undefined;
  selectedAnnotationId?: string | null | undefined;
  mode?: EditorMode | undefined;
  onOpenVscodeDiff?:
    | ((baseVersion: number) => Promise<{ ok?: boolean; error?: string }>)
    | undefined;
}

const defaultOpenVscodeDiff = async (
  baseVersion: number
): Promise<{ ok?: boolean; error?: string }> => {
  try {
    const res = await fetch("/api/plan/vscode-diff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseVersion }),
    });
    const { error } = requireRecord(await res.json());
    const data = { error: typeof error === "string" ? error : undefined };
    if (!res.ok || hasText(data.error)) {
      return { error: nonEmpty(data.error) ?? "Failed to open VS Code diff" };
    }
    return { ok: true };
  } catch {
    return { error: "Failed to connect to server" };
  }
};

export const PlanDiffViewer: React.FC<PlanDiffViewerProps> = ({
  diffBlocks,
  diffStats,
  diffMode,
  onDiffModeChange,
  onPlanDiffToggle,
  repoInfo,
  baseVersionLabel,
  baseVersion,
  maxWidth,
  annotations,
  onAddAnnotation,
  onSelectAnnotation,
  selectedAnnotationId,
  mode,
  onOpenVscodeDiff,
}) => {
  const [vscodeDiffLoading, setVscodeDiffLoading] = useState(false);
  const [vscodeDiffError, setVscodeDiffError] = useState<string | null>(null);

  const canOpenVscodeDiff = baseVersion !== null && baseVersion !== undefined;

  const handleOpenVscodeDiff = async () => {
    if (
      !canOpenVscodeDiff ||
      baseVersion === null ||
      baseVersion === undefined
    ) {
      return;
    }
    setVscodeDiffLoading(true);
    setVscodeDiffError(null);
    await runWithCleanup(
      async () => {
        try {
          const result = await (onOpenVscodeDiff ?? defaultOpenVscodeDiff)(
            baseVersion
          );
          if (hasText(result.error)) {
            setVscodeDiffError(result.error);
          }
        } catch {
          // A host-supplied opener that throws (instead of returning { error }) must
          // not wedge the button in a permanent loading state.
          setVscodeDiffError("Failed to open VS Code diff");
        }
      },
      () => {
        setVscodeDiffLoading(false);
      }
    );
  };

  return (
    <div
      className="relative z-50 w-full"
      style={(maxWidth ?? 0) === 0 ? { maxWidth: 832 } : { maxWidth }}
    >
      <article className="bg-card border-border/50 relative w-full rounded-xl border p-5 shadow-xl md:p-8 lg:p-10 xl:p-12">
        {/* Top-left: repo info + diff badge — matches Viewer layout (flex-col) so badge doesn't jump position */}
        <div className="text-muted-foreground/50 absolute top-3 left-3 flex flex-col items-start gap-1 font-mono text-[9px] md:top-4 md:left-5">
          {repoInfo && (
            <div className="flex items-center gap-1.5">
              <span
                className="bg-muted/50 max-w-[140px] truncate rounded px-1.5 py-0.5"
                title={repoInfo.display}
              >
                {repoInfo.display}
              </span>
              {hasText(repoInfo.branch) && (
                <span
                  className="bg-muted/30 flex max-w-[120px] items-center gap-1 overflow-hidden rounded px-1.5 py-0.5"
                  title={repoInfo.branch}
                >
                  <svg
                    className="h-2.5 w-2.5 flex-shrink-0"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <path d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z" />
                  </svg>
                  <span className="truncate">{repoInfo.branch}</span>
                </span>
              )}
            </div>
          )}
          <PlanDiffBadge
            stats={diffStats}
            isActive={true}
            onToggle={onPlanDiffToggle}
            hasPreviousVersion={true}
          />
        </div>

        {/* Top-right: back to plan view button */}
        <div className="float-right -mt-4 -mr-4 p-2 md:-mt-5 md:-mr-5 lg:-mt-7 lg:-mr-7 xl:-mt-9 xl:-mr-9">
          <button
            type="button"
            onClick={onPlanDiffToggle}
            className="text-muted-foreground hover:text-foreground hover:bg-muted flex items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors"
            title="Back to plan view"
          >
            <span className="hidden text-[10px] font-medium md:inline">
              Exit Diff
            </span>
            <svg
              className="h-3.5 w-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        {/* Diff mode switcher + version label + VS Code button */}
        <div className="mt-6 mb-6 flex items-center gap-3">
          <PlanDiffModeSwitcher mode={diffMode} onChange={onDiffModeChange} />
          {hasText(baseVersionLabel) && (
            <span className="text-muted-foreground text-[10px]">
              vs {baseVersionLabel}
            </span>
          )}
          {canOpenVscodeDiff && (
            <button
              type="button"
              onClick={() => {
                void handleOpenVscodeDiff();
              }}
              disabled={vscodeDiffLoading}
              className="text-muted-foreground hover:text-foreground hover:bg-muted/50 border-border/30 ml-auto flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
              title="Open diff in VS Code"
            >
              <VSCodeIcon className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="hidden md:inline">
                {vscodeDiffLoading ? "Opening..." : "VS Code"}
              </span>
            </button>
          )}
        </div>

        {/* VS Code diff error message */}
        {hasText(vscodeDiffError) && (
          <div className="bg-destructive/10 border-destructive/20 text-destructive mb-4 rounded-md border px-3 py-2 text-xs">
            {vscodeDiffError}
            <button
              type="button"
              onClick={() => {
                setVscodeDiffError(null);
              }}
              className="text-destructive/60 hover:text-destructive ml-2"
            >
              dismiss
            </button>
          </div>
        )}

        {/* Diff content */}
        {diffMode === "raw" ? (
          <PlanRawDiffView blocks={diffBlocks} />
        ) : (
          <PlanCleanDiffView
            blocks={diffBlocks}
            annotations={annotations}
            onAddAnnotation={onAddAnnotation}
            onSelectAnnotation={onSelectAnnotation}
            selectedAnnotationId={selectedAnnotationId}
            mode={mode}
            wordLevel={diffMode === "clean"}
          />
        )}
      </article>
    </div>
  );
};
