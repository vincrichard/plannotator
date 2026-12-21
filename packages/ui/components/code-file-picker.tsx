import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useDismissOnOutsideAndEscape } from "../hooks/use-dismiss-on-outside-and-escape";

/**
 * Floating popover anchored to a code-file link with multiple repo matches.
 * Selecting an entry calls `onPick(path)`. Esc / outside-click dismisses.
 */
export const CodeFilePicker: React.FC<{
  anchorEl: HTMLElement | null;
  matches: string[];
  onPick: (path: string) => void;
  onDismiss: () => void;
}> = ({ anchorEl, matches, onPick, onDismiss }) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!anchorEl) {
      return;
    }
    const rect = anchorEl.getBoundingClientRect();
    setPos({
      top: rect.bottom + 4,
      left: rect.left,
    });
  }, [anchorEl]);

  useDismissOnOutsideAndEscape({
    enabled: true,
    ref: popoverRef,
    onDismiss,
  });

  if (!pos) {
    return null;
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="menu"
      aria-label="Choose file"
      className="bg-popover text-popover-foreground border-border/70 fixed z-[100] max-w-[480px] min-w-[240px] rounded-lg border py-1 shadow-xl"
      style={{ top: pos.top, left: pos.left }}
    >
      <div className="border-border/40 border-b px-3 py-1.5 text-xs tracking-wide uppercase opacity-60">
        {matches.length} matches
      </div>
      <ul className="max-h-72 overflow-y-auto">
        {matches.map((m) => (
          <li key={m}>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onPick(m);
              }}
              className="hover:bg-muted hover:text-primary w-full truncate px-3 py-1.5 text-left font-mono text-sm transition-colors"
              title={m}
            >
              {m}
            </button>
          </li>
        ))}
      </ul>
    </div>,
    document.body
  );
};
