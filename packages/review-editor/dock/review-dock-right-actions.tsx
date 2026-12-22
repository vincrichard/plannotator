import { configStore, useConfigValue } from "@plannotator/ui/config";
import type { IDockviewHeaderActionsProps } from "dockview-react";
import React from "react";

import { DiffOptionsPopover } from "../components/diff-options-popover";
import { REVIEW_ALL_FILES_PANEL_ID } from "./review-panel-types";
import { useReviewStateOptional } from "./review-state-context";

/**
 * Split/Unified diff toggle + options, pinned to the right of the dock tab strip
 * (dockview's `rightHeaderActionsComponent`). Stays visible while the tabs
 * scroll. Desktop reads/writes the global `configStore`; compact-touch review
 * shells provide a session-only style through review state so opening a review
 * on a phone never changes the user's desktop preference.
 *
 * Rendered per group; for now it shows in every group's tab strip (the diff
 * setting is global). Scoping it to the diff-bearing group is a later refinement
 * if splitting proves it noisy.
 */
export const ReviewDockRightActions: React.FC<
  Pick<IDockviewHeaderActionsProps, "activePanel">
> = (props) => {
  const storedDiffStyle = useConfigValue("diffStyle");
  const state = useReviewStateOptional();

  // Dockview's tab strip is intentionally only 33px tall. Compact-touch
  // controls need a 44px target, so placing them here makes their focus and
  // hit geometry overlap the first file header below. Keep this dense control
  // cluster on fine-pointer layouts; compact review exposes display settings
  // through the ordinary Settings surface instead.
  if (state?.isCompactTouchLayout === true) {
    return null;
  }

  const diffStyle = state?.diffStyle ?? storedDiffStyle;
  const setDiffStyle =
    state?.onDiffStyleChange ??
    ((style: "split" | "unified") => {
      configStore.set("diffStyle", style);
    });
  // Collapse/expand-all files — only meaningful (and only shown) when this
  // group's active panel is the All files view.
  const showCollapseAll =
    !!state && props.activePanel?.id === REVIEW_ALL_FILES_PANEL_ID;

  return (
    <div className="flex h-full items-center gap-1 pr-2 pl-1">
      {showCollapseAll && (
        <button
          type="button"
          {...{ onClick: state.onToggleAllFilesCollapsed }}
          className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-md p-1.5 transition-colors"
          title={
            state.allFilesAllCollapsed
              ? "Expand all files"
              : "Collapse all files"
          }
          aria-label={
            state.allFilesAllCollapsed
              ? "Expand all files"
              : "Collapse all files"
          }
        >
          <svg
            className="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {state.allFilesAllCollapsed ? (
              <>
                <path d="M7 9l5-5 5 5" />
                <path d="M7 15l5 5 5-5" />
              </>
            ) : (
              <>
                <path d="M7 4l5 5 5-5" />
                <path d="M7 20l5-5 5 5" />
              </>
            )}
          </svg>
        </button>
      )}
      <div className="bg-muted flex items-center gap-1 rounded-lg p-0.5">
        <button
          type="button"
          onClick={() => {
            setDiffStyle("split");
          }}
          className={`rounded-md px-2 py-1 text-xs transition-colors ${
            diffStyle === "split"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Split
        </button>
        <button
          type="button"
          onClick={() => {
            setDiffStyle("unified");
          }}
          className={`rounded-md px-2 py-1 text-xs transition-colors ${
            diffStyle === "unified"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Unified
        </button>
        <div className="bg-border/60 mx-0.5 h-4 w-px" />
        <DiffOptionsPopover
          diffStyle={diffStyle}
          onDiffStyleChange={setDiffStyle}
        />
      </div>
    </div>
  );
};
