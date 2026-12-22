import React from "react";

import { getLabelColors, quickLabelShortcutDigit } from "../utils/quick-labels";
import type { QuickLabel } from "../utils/quick-labels";
import { hasText } from "../utils/values";

/**
 * Shared vertical label list used by both FloatingQuickLabelPicker
 * and the AnnotationToolbar's inline dropdown.
 *
 * Context-menu style: single column, colored accent bars, full-width rows.
 */
export const QuickLabelDropdown: React.FC<{
  labels: QuickLabel[];
  onSelect: (label: QuickLabel) => void;
  /** Enable staggered row entrance animation */
  animate?: boolean;
}> = ({ labels, onSelect, animate = false }) => (
  <div
    role="presentation"
    className="py-1"
    onMouseDown={(e) => {
      e.stopPropagation();
    }}
  >
    {animate && (
      <style>{`
          @keyframes qld-row-in {
            from { opacity: 0; transform: translateX(-3px); }
            to   { opacity: 1; transform: translateX(0); }
          }
        `}</style>
    )}
    {labels.map((label, index) => {
      const colors = getLabelColors(label.color);
      const digit = quickLabelShortcutDigit(index);
      return (
        <button
          type="button"
          // Keyed by position, not label.id: ids are derived from the
          // label text, so two labels with the same text share one (#1736).
          // The list never reorders while open, and position is exactly
          // what the digit key on each row names.
          key={index}
          onClick={() => {
            onSelect(label);
          }}
          className="group hover:bg-muted/60 active:bg-muted flex w-full items-center gap-2 px-2 py-[5px] text-left transition-colors"
          style={
            animate
              ? {
                  animationDelay: `${index * 18}ms`,
                  animationName: "qld-row-in",
                  animationDuration: "0.1s",
                  animationFillMode: "both",
                  animationTimingFunction: "ease-out",
                }
              : undefined
          }
        >
          {/* Color accent bar */}
          <span
            className="w-[3px] flex-shrink-0 self-stretch rounded-full"
            style={{ backgroundColor: colors.text }}
          />
          {/* Emoji */}
          <span className="flex-shrink-0 text-xs leading-none">
            {label.emoji}
          </span>
          {/* Label text */}
          <span className="text-foreground/85 group-hover:text-foreground flex-1 truncate text-[11px] leading-tight">
            {label.text}
          </span>
          {/* Shortcut hint */}
          {hasText(digit) && (
            <span className="text-muted-foreground/40 group-hover:text-muted-foreground/60 flex-shrink-0 font-mono text-[9px] tabular-nums">
              {digit}
            </span>
          )}
        </button>
      );
    })}
  </div>
);
