import React, { useState } from "react";
import { createPortal } from "react-dom";

import type { PermissionMode } from "../utils/permission-mode";
import {
  PERMISSION_MODE_OPTIONS,
  savePermissionModeSettings,
} from "../utils/permission-mode";

interface PermissionModeSetupProps {
  isOpen: boolean;
  onComplete: (mode: PermissionMode) => void;
}

export const PermissionModeSetup: React.FC<PermissionModeSetupProps> = ({
  isOpen,
  onComplete,
}) => {
  const [selectedMode, setSelectedMode] =
    useState<PermissionMode>("acceptEdits");

  if (!isOpen) {
    return null;
  }

  const handleConfirm = () => {
    savePermissionModeSettings(selectedMode);
    onComplete(selectedMode);
  };

  return createPortal(
    // Same bounded shell as the sibling one-time dialogs (see
    // LookAndFeelAnnouncementDialog): safe-area padding, a card capped to the
    // visible viewport, and the option list as the only scrolling region. The
    // hand-rolled unbounded card used to overflow both edges of a short
    // landscape phone with nothing left to tap.
    <div
      className="bg-background/90 fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto backdrop-blur-sm"
      style={{
        paddingTop: "max(1rem, var(--pn-safe-top, 0px))",
        paddingRight: "max(1rem, var(--pn-safe-right, 0px))",
        paddingBottom: "max(1rem, var(--pn-safe-bottom, 0px))",
        paddingLeft: "max(1rem, var(--pn-safe-left, 0px))",
      }}
    >
      <div
        className="bg-card border-border flex w-full max-w-lg flex-col overflow-hidden rounded-xl border shadow-2xl"
        style={{
          maxHeight:
            "calc(var(--pn-viewport-height, 100vh) - max(1rem, var(--pn-safe-top, 0px)) - max(1rem, var(--pn-safe-bottom, 0px)))",
        }}
      >
        {/* Header */}
        <div className="border-border flex-shrink-0 border-b p-5">
          <div className="mb-2 flex items-center gap-2">
            <div className="bg-primary/15 rounded-lg p-1.5">
              <svg
                className="text-primary h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={1.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0"
                />
              </svg>
            </div>
            <h3 className="text-base font-semibold">
              New: Permission Mode Preservation
            </h3>
          </div>
          <p className="text-muted-foreground text-sm">
            Claude Code 2.1.7+ supports preserving your permission mode after
            plan approval. Choose your preferred automation level.
          </p>
          <p className="text-muted-foreground/70 mt-1 text-xs">
            Requires Claude Code 2.1.7 or later. Run{" "}
            <code className="bg-muted rounded px-1">claude update</code> to
            update.
          </p>
        </div>

        {/* Options */}
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
          {PERMISSION_MODE_OPTIONS.map((option) => (
            <label
              key={option.value}
              className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-all ${
                selectedMode === option.value
                  ? "border-primary bg-primary/10"
                  : "bg-muted/50 hover:bg-muted border-transparent"
              }`}
            >
              <input
                type="radio"
                name="permissionMode"
                value={option.value}
                checked={selectedMode === option.value}
                onChange={() => {
                  setSelectedMode(option.value);
                }}
                className="accent-primary mt-0.5"
              />
              <div className="flex-1">
                <div className="text-sm font-medium">{option.label}</div>
                <div className="text-muted-foreground text-xs">
                  {option.description}
                </div>
              </div>
            </label>
          ))}
        </div>

        {/* Footer */}
        <div className="border-border flex flex-shrink-0 flex-wrap items-center justify-between gap-2 border-t p-4">
          <p className="text-muted-foreground text-xs">
            You can change this later in Settings.
          </p>
          <button
            type="button"
            onClick={handleConfirm}
            className="bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90"
          >
            Continue
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
