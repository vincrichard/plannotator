import { useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";

import type { InputMethod } from "../types";
import type { SemanticTarget } from "../utils/block-targeting";
import { numericLength } from "../utils/values";
import { getVimHudPhase } from "../utils/vim-hud";
import type { VimHudCommand } from "../utils/vim-hud";
import { resolveTextPosition } from "../utils/vim-navigation";
import type { VimSelectionState } from "../utils/vim-navigation";
import { VimKeyHud } from "./vim-key-hud";
import { VimTargetReticle } from "./vim-target-reticle";

interface CursorPosition {
  readonly top: number;
  readonly left: number;
  readonly height: number;
}

/** Props for Vim's cursor, status, and contextual-help feedback. */
export interface VimModeOverlayProps {
  containerRef: RefObject<HTMLElement | null>;
  inputMethod: InputMethod;
  state: VimSelectionState;
  focused: boolean;
  hudEnabled: boolean;
  keyPanelEnabled: boolean;
  hudCommand: VimHudCommand | null;
  activeTarget: SemanticTarget | null;
  helpOpen: boolean;
  onHelpOpenChange: (open: boolean) => void;
  onKeyPanelHide?: (() => void) | undefined;
  onHudFocusLeave: () => void;
}

/**
 * Render immediate, non-interactive feedback for Vim mode without changing
 * document layout or intercepting pointer selection.
 */
export const VimModeOverlay = ({
  containerRef,
  inputMethod,
  state,
  focused,
  hudEnabled,
  keyPanelEnabled,
  hudCommand,
  activeTarget,
  helpOpen,
  onHelpOpenChange,
  onKeyPanelHide,
  onHudFocusLeave,
}: VimModeOverlayProps) => {
  const [cursorPosition, setCursorPosition] = useState<CursorPosition | null>(
    null
  );
  const rafRef = useRef(0);

  useLayoutEffect((): (() => void) | undefined => {
    const container = containerRef.current;
    if (!container || !focused || state.phase !== "text") {
      setCursorPosition(null);
      return undefined;
    }
    const { cursor } = state;

    const update = () => {
      const point = resolveTextPosition(container, cursor);
      if (!point) {
        setCursorPosition(null);
        return;
      }

      const range = document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const parent = point.node.parentElement;
      const lineHeight = parent
        ? numericLength(getComputedStyle(parent).lineHeight)
        : Number.NaN;
      setCursorPosition({
        top: rect.top - containerRect.top,
        left: rect.left - containerRect.left,
        height: rect.height || lineHeight || 18,
      });
    };

    const scheduleUpdate = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("resize", scheduleUpdate, { passive: true });
    window.addEventListener("scroll", scheduleUpdate, {
      passive: true,
      capture: true,
    });
    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("scroll", scheduleUpdate, true);
    };
  }, [containerRef, focused, state]);

  const active =
    state.phase !== "inactive" && (focused || state.phase === "action");
  const keyPanelVisible =
    hudEnabled && (helpOpen || (keyPanelEnabled && active));
  const getPhaseLabel = () => {
    if (state.phase === "visual-block") {
      return "VISUAL BLOCK";
    }
    if (state.phase === "text") {
      return "NORMAL";
    }
    return state.phase.toUpperCase();
  };
  const phaseLabel = getPhaseLabel();
  const inputLabel = inputMethod === "pinpoint" ? "PINPOINT" : "SELECT";
  const hudPhase = getVimHudPhase(state.phase, hudCommand?.actionId);

  return (
    <>
      {cursorPosition && (
        <div
          data-vim-cursor
          aria-hidden="true"
          className="bg-primary pointer-events-none absolute z-[26] w-[2px] rounded-full"
          style={{
            top: cursorPosition.top,
            left: cursorPosition.left,
            height: cursorPosition.height,
          }}
        />
      )}

      {active && hudEnabled && (
        <VimTargetReticle
          containerRef={containerRef}
          state={state}
          target={activeTarget}
          command={hudCommand}
        />
      )}

      {keyPanelVisible &&
        createPortal(
          <VimKeyHud
            command={hudCommand}
            phase={hudPhase}
            inputMethod={inputMethod}
            expanded={helpOpen}
            onExpandedChange={onHelpOpenChange}
            onHide={
              onKeyPanelHide
                ? () => {
                    onHelpOpenChange(false);
                    onKeyPanelHide();
                  }
                : undefined
            }
            onFocusLeave={onHudFocusLeave}
          />,
          document.body
        )}

      {active &&
        !hudEnabled &&
        createPortal(
          <div
            data-vim-mode-badge
            aria-live="polite"
            className="border-primary/30 bg-popover/95 text-primary pointer-events-none fixed bottom-4 left-1/2 z-[120] -translate-x-1/2 rounded-md border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wide shadow-lg backdrop-blur-sm"
          >
            {phaseLabel} · {inputLabel}
          </div>,
          document.body
        )}

      {helpOpen &&
        !hudEnabled &&
        createPortal(
          <dialog
            open
            className="bg-background/65 fixed inset-0 z-[140] m-0 flex h-full max-h-none w-full max-w-none items-center justify-center p-4 text-inherit backdrop-blur-sm"

            aria-modal="true"
            aria-label="Vim controls"
            onKeyDownCapture={(event) => {
              if (event.key === "Escape" || event.key === "?") {
                event.preventDefault();
                event.stopPropagation();
                onHelpOpenChange(false);
              }
            }}
            onMouseDownCapture={(event) => {
              if (event.target === event.currentTarget) {
                onHelpOpenChange(false);
              }
            }}
          >
            <div className="border-border bg-popover w-full max-w-lg rounded-xl border p-5 shadow-2xl">
              <div className="mb-4 flex items-start justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold">Vim controls</div>
                  <div className="text-muted-foreground text-xs">
                    Move through document structure, refine into text, then
                    annotate.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onHelpOpenChange(false);
                  }}
                  className="text-muted-foreground hover:bg-muted hover:text-foreground rounded px-2 py-1 text-xs"
                >
                  Close
                </button>
              </div>
              <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                <kbd className="text-primary font-mono">j / k · gg / G</kbd>
                <span>
                  Previous / next block or sibling; first / last block
                </span>
                <kbd className="text-primary font-mono">h / l · Esc</kbd>
                <span>Move out, refine inward, or back out one level</span>
                <kbd className="text-primary font-mono">v / V</kbd>
                <span>Precise text / whole-block selection</span>
                <kbd className="text-primary font-mono">
                  h j k l · w b e · 0 $
                </kbd>
                <span>Text motions after entering NORMAL</span>
                <kbd className="text-primary font-mono">o</kbd>
                <span>Swap the ends of a Visual selection</span>
                <kbd className="text-primary font-mono">Enter</kbd>
                <span>Use the active annotation mode</span>
                <kbd className="text-primary font-mono">Space · c d m t y</kbd>
                <span>Actions, comment, delete, markup, tag, copy</span>
                <kbd className="text-primary font-mono">Esc · ?</kbd>
                <span>Cancel current state / toggle this help</span>
              </div>
            </div>
          </dialog>,
          document.body
        )}
    </>
  );
};
