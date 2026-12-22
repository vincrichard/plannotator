import { faviconDataUrl } from "@plannotator/core/favicon";
import type { FaviconStyle } from "@plannotator/core/favicon";
import React, { useState } from "react";

import { configStore } from "../config/config-store";
import { useConfigValue } from "../config/use-config";
import { useChanged } from "../hooks/use-changed";
import { themesForHalf } from "../utils/theme-registry";
import type { ThemeHalf } from "../utils/theme-registry";
import { THEME_MODES } from "./theme-modes";
import { useTheme } from "./theme-provider";

interface ThemeTabProps {
  onPreview?: () => void;
  compact?: boolean;
}

const HALVES: { id: ThemeHalf; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const FAVICON_STYLES: { id: FaviconStyle; label: string }[] = [
  { id: "totman", label: "Totman" },
  { id: "classic", label: "Classic P" },
];

const SyntaxLinesIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2.5}
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M4 6h16M4 12h16M4 18h7"
    />
  </svg>
);

/**
 * The favicon style choices. Rendered in both layouts, so it lives in one place.
 * The compact layout drops the visible "Favicon" heading the full layout has, so
 * the group carries its own accessible name and two unlabelled image buttons are
 * never all a screen reader gets.
 */
const FaviconStyleControl: React.FC<{ selected: FaviconStyle }> = ({
  selected,
}) => (
  <fieldset className="flex gap-1" aria-label="Favicon style">
    {FAVICON_STYLES.map(({ id, label }) => (
      <button
        key={id}
        type="button"
        aria-pressed={selected === id}
        onClick={() => {
          configStore.set("faviconStyle", id);
        }}
        className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
          selected === id
            ? "bg-primary text-primary-foreground"
            : "bg-muted text-muted-foreground hover:text-foreground"
        }`}
      >
        <span className="flex items-center gap-1.5">
          <img
            src={faviconDataUrl(id)}
            alt=""
            className="h-5 w-5 shrink-0 rounded-sm"
          />
          {label}
        </span>
      </button>
    ))}
  </fieldset>
);

export const ThemeTab: React.FC<ThemeTabProps> = ({ onPreview, compact }) => {
  const {
    mode,
    setMode,
    lightTheme,
    darkTheme,
    setHalfTheme,
    availableThemes,
    preferredMode,
    manageFavicon,
  } = useTheme();
  const faviconStyle = useConfigValue("faviconStyle");

  // Which half the grid assigns to. Follows the mode you are actually seeing,
  // so opening Settings in dark mode edits the dark half first.
  const [half, setHalf] = useState<ThemeHalf>(preferredMode);
  if (useChanged(preferredMode)) {
    setHalf(preferredMode);
  }

  const pair: Record<ThemeHalf, string> = {
    light: lightTheme,
    dark: darkTheme,
  };
  const themes = themesForHalf(availableThemes, half);
  const nameOf = (id: string) =>
    availableThemes.find((theme) => theme.id === id)?.name ?? id;

  const summary = (
    <div
      className={`text-muted-foreground flex items-center gap-1.5 text-[11px] ${compact === true ? "" : "flex-wrap"}`}
    >
      {HALVES.map(({ id, label }, index) => (
        <React.Fragment key={id}>
          {index > 0 && <span className="text-muted-foreground/40">·</span>}
          <button
            type="button"
            onClick={() => {
              setHalf(id);
            }}
            title={`Assign the ${label.toLowerCase()} theme`}
            className={`hover:bg-muted rounded px-1 py-0.5 transition-colors ${
              half === id ? "text-foreground" : ""
            }`}
          >
            <span className="text-muted-foreground/70">{label}: </span>
            <span className="font-medium">{nameOf(pair[id])}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );

  return (
    <div className={compact === true ? "" : "space-y-5"}>
      {/* Mode */}
      <div
        className={
          compact === true ? "mb-2 flex items-center gap-3" : "space-y-2"
        }
      >
        {!(compact === true) && (
          <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            Mode
          </span>
        )}
        <div className="flex gap-1">
          {THEME_MODES.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setMode(id);
              }}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                mode === id
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Icon className="h-3 w-3" />
                {label}
              </span>
            </button>
          ))}
        </div>
        {!(compact === true) && manageFavicon && (
          <div className="space-y-1.5 pt-1">
            <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              Favicon
            </span>
            <FaviconStyleControl selected={faviconStyle} />
          </div>
        )}
        {!(compact === true) && (
          <p className="text-muted-foreground/70 text-[11px]">
            System follows your OS and switches between the two themes below.
          </p>
        )}
        {compact === true && (
          <>
            {manageFavicon && <FaviconStyleControl selected={faviconStyle} />}
            <div className="ml-auto">{summary}</div>
          </>
        )}
      </div>

      {/* Theme pair */}
      <div className={compact === true ? "space-y-2" : "space-y-3"}>
        {!(compact === true) && (
          <>
            <div className="border-border flex items-center justify-between border-t pt-5">
              <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                Theme
              </span>
              <div className="flex items-center gap-3">
                <span className="text-muted-foreground/70 flex items-center gap-1 text-[10px]">
                  <SyntaxLinesIcon className="h-2.5 w-2.5" />= matched syntax
                  colors
                </span>
                {onPreview && (
                  <button
                    type="button"
                    onClick={onPreview}
                    className="bg-primary/10 text-primary border-primary/20 hover:bg-primary/20 hover:border-primary/40 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors"
                  >
                    Preview Mode
                  </button>
                )}
              </div>
            </div>
            {summary}
          </>
        )}

        {/* Which half the grid assigns to */}
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground/70 text-[11px]">
            Assigning
          </span>
          <div className="bg-muted/50 flex items-center gap-0.5 rounded-lg p-0.5">
            {HALVES.map(({ id, label }) => (
              <button
                type="button"
                key={id}
                onClick={() => {
                  setHalf(id);
                }}
                aria-pressed={half === id}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  half === id
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label} theme
              </button>
            ))}
          </div>
        </div>

        <div
          className={`grid gap-2 overflow-y-auto pr-1 ${compact === true ? "grid-cols-4" : "grid-cols-3"}`}
        >
          {themes.map((theme) => {
            const isSelected = pair[half] === theme.id;
            const colors = theme.colors[half];
            return (
              <button
                type="button"
                key={theme.id}
                onClick={() => {
                  setHalfTheme(half, theme.id);
                }}
                className={`relative rounded-md border p-2 text-left transition-colors ${
                  isSelected
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-muted-foreground/30 hover:bg-muted/30"
                }`}
              >
                {/* Syntax highlighting badge */}
                {theme.syntaxHighlighting === true && (
                  <div
                    className="absolute top-1 right-1"
                    title="Matched syntax highlighting in diffs"
                  >
                    <SyntaxLinesIcon className="text-muted-foreground/50 h-2.5 w-2.5" />
                  </div>
                )}
                {/* Color swatches */}
                <div className="mb-1.5 flex gap-1">
                  {[
                    colors.primary,
                    colors.secondary,
                    colors.accent,
                    colors.background,
                    colors.foreground,
                  ].map((color, i) => (
                    <div
                      key={i}
                      className="border-border/50 h-3 w-3 rounded-full border"
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </div>
                {/* Name + checkmark */}
                <div className="flex items-center justify-between">
                  <span className="text-foreground truncate text-xs">
                    {theme.name}
                  </span>
                  {isSelected && (
                    <svg
                      className="text-primary h-3 w-3 flex-shrink-0"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={3}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
