import React, { useState, useRef, useLayoutEffect, useEffect } from "react";

import type { EditorMode, InputMethod } from "../types";
import { TaterSpritePullup } from "./tater-sprite-pullup";

/** Props for the shared annotation input and action mode toolstrip. */
export interface AnnotationToolstripProps {
  inputMethod: InputMethod;
  onInputMethodChange: (method: InputMethod) => void;
  mode: EditorMode;
  onModeChange: (mode: EditorMode) => void;
  taterMode?: boolean | undefined;
  /**
   * Compact mode: used inside the sticky header lane. Buttons only expand for
   * the active mode (no hover expansion), gap is tightened, and the help link
   * is hidden.
   */
  compact?: boolean | undefined;
  /**
   * Show the "how does this work?" help link. Default true; hidden on the
   * floating HTML toolstrip where space is tight.
   */
  showHelpLink?: boolean | undefined;
  /**
   * Icon-only mode: no button ever expands to show a label, even the active
   * one. Used in the sticky header lane on mobile so the toolstrip stays
   * narrow and leaves room for the diff badges.
   */
  iconOnly?: boolean | undefined;
  /**
   * Hide the drag/pinpoint input group entirely. Live app sessions are
   * pinpoint-only, so the switch would be a dead control there.
   */
  hideInputMethodSwitch?: boolean | undefined;
  /**
   * Omit only the Quick Label action. Defaults to false so existing consumers
   * retain the complete action-mode group.
   */
  hideQuickLabel?: boolean | undefined;
  /**
   * Omit only the Redline action. Defaults to false. For a host whose
   * composer is its own (the Inbox surface on a phone draws Select, Pinpoint,
   * Markup and Comment).
   */
  hideRedline?: boolean | undefined;
}

/** Render the shared input-method and annotation-mode controls. */
export const AnnotationToolstrip: React.FC<AnnotationToolstripProps> = ({
  inputMethod,
  onInputMethodChange,
  mode,
  onModeChange,
  taterMode,
  compact = false,
  showHelpLink = true,
  iconOnly = false,
  hideInputMethodSwitch = false,
  hideQuickLabel = false,
  hideRedline = false,
}) => {
  const [showHelp, setShowHelp] = useState(false);
  const [helpTab, setHelpTab] = useState<"selection" | "plannotator">(
    "selection"
  );
  const [mounted, setMounted] = useState(false);

  // Enable transitions only after first paint
  useEffect(() => {
    requestAnimationFrame(() => {
      setMounted(true);
    });
  }, []);

  return (
    <>
      <div
        className={`flex flex-wrap items-center ${compact ? "gap-1" : "gap-1.5"}`}
      >
        {/* Input method group */}
        {!hideInputMethodSwitch && (
          <div className="bg-muted/50 border-border/30 inline-flex items-center gap-0.5 rounded-lg border p-0.5">
            <ToolstripButton
              active={inputMethod === "drag"}
              onClick={() => {
                onInputMethodChange("drag");
              }}
              label="Select"
              color="primary"
              mounted={mounted}
              compact={compact}
              iconOnly={iconOnly}
              icon={
                <svg
                  className="h-3.5 w-3.5 shrink-0"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 20h-1a2 2 0 0 1-2-2 2 2 0 0 1-2 2H6" />
                  <path d="M13 8h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7" />
                  <path d="M5 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h1" />
                  <path d="M6 4h1a2 2 0 0 1 2 2 2 2 0 0 1 2-2h1" />
                  <path d="M9 6v12" />
                </svg>
              }
            />
            <ToolstripButton
              active={inputMethod === "pinpoint"}
              onClick={() => {
                onInputMethodChange("pinpoint");
              }}
              label="Pinpoint"
              color="primary"
              mounted={mounted}
              compact={compact}
              iconOnly={iconOnly}
              icon={
                <svg
                  className="h-3.5 w-3.5 shrink-0"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="10" />
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v4" />
                  <path d="M12 18v4" />
                  <path d="M2 12h4" />
                  <path d="M18 12h4" />
                </svg>
              }
            />
          </div>
        )}

        {/* Action mode group */}
        <div className="bg-muted/50 border-border/30 inline-flex items-center gap-0.5 rounded-lg border p-0.5">
          <ToolstripButton
            active={mode === "selection"}
            onClick={() => {
              onModeChange("selection");
            }}
            label="Markup"
            color="secondary"
            mounted={mounted}
            compact={compact}
            iconOnly={iconOnly}
            icon={
              <svg
                className="h-3.5 w-3.5 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
              </svg>
            }
          />
          <ToolstripButton
            active={mode === "comment"}
            onClick={() => {
              onModeChange("comment");
            }}
            label="Comment"
            color="accent"
            mounted={mounted}
            compact={compact}
            iconOnly={iconOnly}
            icon={
              <svg
                className="h-3.5 w-3.5 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"
                />
              </svg>
            }
          />
          {!hideRedline && (
            <ToolstripButton
              active={mode === "redline"}
              onClick={() => {
                onModeChange("redline");
              }}
              label="Redline"
              color="destructive"
              mounted={mounted}
              compact={compact}
              iconOnly={iconOnly}
              icon={
                <svg
                  className="h-3.5 w-3.5 shrink-0"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 9.75L14.25 12m0 0l2.25 2.25M14.25 12l2.25-2.25M14.25 12L12 14.25m-2.58 4.92l-6.375-6.375a1.125 1.125 0 010-1.59L9.42 4.83c.211-.211.498-.33.796-.33H19.5a2.25 2.25 0 012.25 2.25v10.5a2.25 2.25 0 01-2.25 2.25h-9.284c-.298 0-.585-.119-.796-.33z"
                  />
                </svg>
              }
            />
          )}
          {!hideQuickLabel && (
            <ToolstripButton
              active={mode === "quickLabel"}
              onClick={() => {
                onModeChange("quickLabel");
              }}
              label="Label"
              color="warning"
              mounted={mounted}
              compact={compact}
              iconOnly={iconOnly}
              icon={
                <svg
                  className="h-3.5 w-3.5 shrink-0"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13 10V3L4 14h7v7l9-11h-7z"
                  />
                </svg>
              }
            />
          )}
        </div>

        {/* Help */}
        {!compact && showHelpLink && (
          <button
            type="button"
            onClick={() => {
              setShowHelp(true);
            }}
            className="text-muted-foreground/60 hover:text-muted-foreground ml-2 hidden text-[10px] transition-colors sm:block"
          >
            how does this work?
          </button>
        )}
      </div>

      {/* Help Video Dialog */}
      {showHelp && (
        <div
          role="presentation"
          className="bg-background/80 fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-sm"
          onClick={() => {
            setShowHelp(false);
          }}
        >
          <div
            role="presentation"
            className="bg-card border-border relative w-full max-w-2xl rounded-xl border shadow-2xl"
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            {taterMode === true && <TaterSpritePullup />}
            <div className="border-border flex items-center justify-between border-b p-4">
              <div className="bg-muted/50 flex items-center gap-1 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setHelpTab("selection");
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    helpTab === "selection"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Selection Modes
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHelpTab("plannotator");
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    helpTab === "plannotator"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  How Plannotator Works
                </button>
              </div>
              <button
                aria-label="Close help"
                type="button"
                onClick={() => {
                  setShowHelp(false);
                }}
                className="hover:bg-muted text-muted-foreground hover:text-foreground rounded-md p-1.5 transition-colors"
              >
                <svg
                  className="h-4 w-4"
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
            <div className="aspect-video">
              <iframe
                sandbox="allow-scripts allow-presentation allow-popups"
                key={helpTab}
                width="100%"
                height="100%"
                src={
                  helpTab === "selection"
                    ? "https://www.youtube-nocookie.com/embed/ZNt9jtfx9TY?autoplay=1"
                    : "https://www.youtube-nocookie.com/embed/a_AT7cEN_9I?autoplay=1"
                }
                title={
                  helpTab === "selection"
                    ? "How Selection Modes Work"
                    : "How Plannotator Works"
                }
                className="border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
};

/* ─── Color system ─── */

const colorStyles = {
  primary: {
    active: "bg-background text-foreground shadow-sm",
    hover: "text-primary/80 bg-primary/8",
    inactive: "text-muted-foreground hover:text-foreground",
  },
  secondary: {
    active: "bg-background text-foreground shadow-sm",
    hover: "text-secondary/80 bg-secondary/8",
    inactive: "text-muted-foreground hover:text-foreground",
  },
  accent: {
    active: "bg-background text-foreground shadow-sm",
    hover: "text-annotation-comment/80 bg-annotation-comment/8",
    inactive: "text-muted-foreground hover:text-foreground",
  },
  destructive: {
    active: "bg-background text-foreground shadow-sm",
    hover: "text-destructive/80 bg-destructive/8",
    inactive: "text-muted-foreground hover:text-foreground",
  },
  warning: {
    active: "bg-background text-foreground shadow-sm",
    hover: "text-amber-500/80 bg-amber-500/8",
    inactive: "text-muted-foreground hover:text-foreground",
  },
} as const;

type ButtonColor = keyof typeof colorStyles;

/* ─── Constants ─── */

// collapsed button width (px)
const ICON_SIZE = 28;
// horizontal padding when expanded (px) — matches px-2.5
const H_PAD = 10;
// gap between icon and label (px) — matches gap-1.5
const GAP = 6;
// icon element width (px)
const ICON_INNER = 14;
// transition ms
const DURATION = 180;

/* ─── Button ─── */

const ToolstripButton: React.FC<{
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  color: ButtonColor;
  mounted: boolean;
  compact?: boolean;
  iconOnly?: boolean;
}> = ({
  active,
  onClick,
  icon,
  label,
  color,
  mounted,
  compact = false,
  iconOnly = false,
}) => {
  const [hovered, setHovered] = useState(false);
  const [labelWidth, setLabelWidth] = useState(0);
  const measureRef = useRef<HTMLSpanElement>(null);
  const styles = colorStyles[color];
  const isTouchDevice = React.useMemo(
    () => "ontouchstart" in window || navigator.maxTouchPoints > 0,
    []
  );

  // Measure label text width synchronously before first paint
  useLayoutEffect(() => {
    if (measureRef.current?.textContent === label) {
      setLabelWidth(measureRef.current.offsetWidth);
    }
  }, [label]);

  // iconOnly: never expand (mobile sticky lane).
  // compact: only active expands (sm+ sticky lane — shows current mode).
  // default: active or hovered expands (top-of-doc full toolstrip).
  const getExpanded = () => {
    if (iconOnly) {
      return false;
    }
    if (compact) {
      return active;
    }
    return active || hovered || isTouchDevice;
  };
  const expanded = getExpanded();
  const expandedWidth = H_PAD + ICON_INNER + GAP + labelWidth + H_PAD;
  const currentWidth = expanded ? expandedWidth : ICON_SIZE;

  const getColorClass = () => {
    if (active) {
      return styles.active;
    }
    if (hovered) {
      return styles.hover;
    }
    return styles.inactive;
  };
  const colorClass = getColorClass();

  const transition = mounted
    ? `width ${DURATION}ms cubic-bezier(0.25, 0.46, 0.45, 0.94), background-color ${DURATION}ms ease, color ${DURATION}ms ease, box-shadow ${DURATION}ms ease`
    : "none";

  const innerTransition = mounted
    ? `padding-left ${DURATION}ms cubic-bezier(0.25, 0.46, 0.45, 0.94)`
    : "none";

  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => {
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
      }}
      aria-pressed={active}
      className={`relative flex h-7 items-center overflow-hidden rounded-md ${colorClass}`}
      style={{ width: currentWidth, transition }}
    >
      {/* Inner flex container — fixed layout, no layout-shifting properties animated */}
      <div
        className="flex items-center whitespace-nowrap"
        style={{
          paddingLeft: expanded ? H_PAD : (ICON_SIZE - ICON_INNER) / 2,
          gap: GAP,
          transition: innerTransition,
        }}
      >
        {icon}
        <span
          className="text-xs font-medium"
          style={{
            opacity: expanded ? 1 : 0,
            transition: mounted
              ? `opacity ${expanded ? DURATION : DURATION * 0.6}ms ease ${expanded ? "60ms" : "0ms"}`
              : "none",
          }}
        >
          {label}
        </span>
      </div>

      {/* Hidden measurement span — rendered offscreen to get label pixel width */}
      <span
        ref={measureRef}
        className="pointer-events-none absolute text-xs font-medium"
        style={{ visibility: "hidden", position: "absolute", left: -9999 }}
        aria-hidden
      >
        {label}
      </span>
    </button>
  );
};
