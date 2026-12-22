import { getSingularPatch } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import type { DiffLineBgIntensity } from "@plannotator/shared/config";
import { useTheme } from "@plannotator/ui/components/theme-provider";
import { useConfigValue } from "@plannotator/ui/config";
import React, { useMemo, useState } from "react";

import { useReviewState } from "../dock/review-state-context";
import { useOnChange } from "../hooks/use-on-change";
import {
  resolveSyntaxTheme,
  buildLineBgOverrides,
} from "../hooks/use-pierre-theme";
import { hasText } from "../utils/values";

interface DiffHunkPreviewProps {
  /** Raw diff hunk string (unified diff format). */
  hunk: string;
  /**
   * Optional narrower hunk to render while collapsed (e.g. the lines around a
   * review comment); "Show full context" switches to `hunk`.
   */
  collapsedHunk?: string;
  /** Max height in pixels before "Show more" toggle. Default 128. */
  maxHeight?: number;
  className?: string;
}

/**
 * Build the unsafeCSS string for @pierre/diffs by reading computed CSS variables.
 * Called synchronously so the first render is already themed (no flash on tooltip open).
 */
const buildPierreCSS = (
  mode: "light" | "dark",
  fontFamily: string,
  fontSize: string,
  lineBgIntensity: DiffLineBgIntensity
): string => {
  try {
    const styles = getComputedStyle(document.documentElement);
    const bg = styles.getPropertyValue("--background").trim();
    const fg = styles.getPropertyValue("--foreground").trim();
    if (!bg || !fg) {
      return "";
    }

    const fontCSS =
      fontFamily || fontSize
        ? `
      pre, code, [data-line-content], [data-column-number] {
        ${fontFamily ? `font-family: '${fontFamily}', monospace !important;` : ""}
        ${fontSize ? `font-size: ${fontSize} !important; line-height: 1.5 !important;` : ""}
      }`
        : "";

    return `
      :host, [data-diff], [data-file], [data-diffs-header], [data-error-wrapper], [data-virtualizer-buffer] {
        --diffs-bg: ${bg} !important;
        --diffs-fg: ${fg} !important;
        --diffs-dark-bg: ${bg};
        --diffs-light-bg: ${bg};
        --diffs-dark: ${fg};
        --diffs-light: ${fg};
      }
      pre, code { background-color: ${bg} !important; }
      [data-column-number] { background-color: ${bg} !important; }
      [data-file-info] { display: none !important; }
      [data-diffs-header] { display: none !important; }
      ${fontCSS}
      ${buildLineBgOverrides(lineBgIntensity, mode)}
    `;
  } catch {
    return "";
  }
};

/**
 * Renders a small inline diff hunk using @pierre/diffs.
 * Compact, read-only, no file header. Shares theme + font settings
 * with the main DiffViewer via the same unsafeCSS injection pattern.
 */
export const DiffHunkPreview: React.FC<DiffHunkPreviewProps> = ({
  hunk,
  collapsedHunk,
  maxHeight = 128,
  className,
}) => {
  const { resolvedMode, colorTheme } = useTheme();
  const state = useReviewState();
  const lineBgIntensity = useConfigValue("diffLineBgIntensity");
  const [expanded, setExpanded] = useState(false);

  const shown = !expanded && hasText(collapsedHunk) ? collapsedHunk : hunk;
  const fileDiff = useMemo(():
    | ReturnType<typeof getSingularPatch>
    | undefined => {
    if (!shown) {
      return undefined;
    }
    try {
      // Robustly handle all three hunk formats the tour agent might produce:
      //   1. Full git diff: starts with "diff --git" — use as-is
      //   2. File-level diff: starts with "--- " — prepend "diff --git" line only
      //   3. Bare hunk: starts with "@@ " — prepend full synthetic headers
      const resolvePatch = () => {
        if (shown.startsWith("diff --git")) {
          return shown;
        }

        if (shown.startsWith("--- ")) {
          return `diff --git a/file b/file\n${shown}`;
        }

        return `diff --git a/file b/file\n--- a/file\n+++ b/file\n${shown}`;
      };
      const patch = resolvePatch();
      return getSingularPatch(patch);
    } catch {
      return undefined;
    }
  }, [shown]);

  // Initialize synchronously so the very first render (inside a tooltip) is already themed.
  // The lazy initializer reads computed CSS variables from the document root.
  const [pierreTheme, setPierreTheme] = useState<{
    type: "dark" | "light";
    css: string;
  }>(() => ({
    type: resolvedMode ?? "dark",
    css: buildPierreCSS(
      resolvedMode ?? "dark",
      state.fontFamily ?? "",
      state.fontSize ?? "",
      lineBgIntensity
    ),
  }));

  // Re-compute on theme / font / intensity changes
  useOnChange(
    useMemo(
      () => [
        resolvedMode,
        colorTheme,
        state.fontFamily,
        state.fontSize,
        lineBgIntensity,
      ],
      [
        resolvedMode,
        colorTheme,
        state.fontFamily,
        state.fontSize,
        lineBgIntensity,
      ]
    ),
    () => {
      const rafId = requestAnimationFrame(() => {
        setPierreTheme({
          type: resolvedMode ?? "dark",
          css: buildPierreCSS(
            resolvedMode ?? "dark",
            state.fontFamily ?? "",
            state.fontSize ?? "",
            lineBgIntensity
          ),
        });
      });
      return () => {
        cancelAnimationFrame(rafId);
      };
    }
  );

  const syntaxTheme = resolveSyntaxTheme(colorTheme, resolvedMode ?? "dark");

  if (!fileDiff) {
    return (
      <div className="text-muted-foreground/30 px-3 py-2 text-[11px] italic">
        Diff not available
      </div>
    );
  }

  return (
    <div
      className={`border-border/20 overflow-hidden rounded border ${className ?? ""}`}
    >
      <div
        className="overflow-hidden"
        style={expanded ? undefined : { maxHeight }}
      >
        <FileDiff
          fileDiff={fileDiff}
          options={{
            themeType: pierreTheme.type,
            unsafeCSS: pierreTheme.css,
            ...(syntaxTheme && { theme: syntaxTheme }),
            diffStyle: "unified",
            disableLineNumbers: true,
            overflow: "wrap",
            // A narrowed hunk starts mid-file; Pierre would otherwise spend a
            // row on an "N unmodified lines" separator for the lines it cut
            // (which are not even unmodified on a new file).
            ...(shown === hunk ? {} : { hunkSeparators: "simple" as const }),
          }}
        />
      </div>
      {!expanded && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(true);
          }}
          className="text-muted-foreground hover:text-foreground bg-muted/20 border-border/20 w-full border-t py-1 text-[10px] transition-colors"
        >
          Show full context
        </button>
      )}
    </div>
  );
};
