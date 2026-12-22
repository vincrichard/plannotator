import React from "react";

import type { Tool } from "./types";
import { COLORS } from "./types";

interface ToolbarProps {
  tool: Tool;
  color: string;
  strokeSize: number;
  canUndo: boolean;
  canRedo?: boolean;
  onToolChange: (tool: Tool) => void;
  onColorChange: (color: string) => void;
  onStrokeSizeChange: (size: number) => void;
  onUndo: () => void;
  onRedo?: () => void;
  onClear: () => void;
  onSave: () => void;
}

const PenIcon = () => (
  <svg
    className="h-4 w-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path d="M12 19l7-7 3 3-7 7-3-3z" />
    <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
    <path d="M2 2l7.586 7.586" />
    <circle cx="11" cy="11" r="2" />
  </svg>
);

const ArrowIcon = () => (
  <svg
    className="h-4 w-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </svg>
);

const CircleIcon = () => (
  <svg
    className="h-4 w-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <circle cx="12" cy="12" r="10" />
  </svg>
);

const UndoIcon = () => (
  <svg
    className="h-4 w-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 00-9-9 9 9 0 00-6 2.3L3 13" />
  </svg>
);

const RedoIcon = () => (
  <svg
    className="h-4 w-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path d="M21 7v6h-6" />
    <path d="M3 17a9 9 0 019-9 9 9 0 016 2.3L21 13" />
  </svg>
);

const ClearIcon = () => (
  <svg
    className="h-4 w-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M6 18L18 6M6 6l12 12"
    />
  </svg>
);

const MinusIcon = () => (
  <svg
    className="h-3 w-3"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path d="M5 12h14" />
  </svg>
);

const PlusIcon = () => (
  <svg
    className="h-3 w-3"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const CheckIcon = () => (
  <svg
    className="h-4 w-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.5}
  >
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
);

const TOOLS: { id: Tool; icon: React.FC; label: string }[] = [
  { id: "pen", icon: PenIcon, label: "Pen (1)" },
  { id: "arrow", icon: ArrowIcon, label: "Arrow (2)" },
  { id: "circle", icon: CircleIcon, label: "Circle (3)" },
];

const STROKE_SIZES = [3, 6, 10, 16, 24];

export const Toolbar: React.FC<ToolbarProps> = ({
  tool,
  color,
  strokeSize,
  canUndo,
  canRedo = false,
  onToolChange,
  onColorChange,
  onStrokeSizeChange,
  onUndo,
  onRedo,
  onClear,
  onSave,
}) => {
  const currentSizeIndex = STROKE_SIZES.indexOf(strokeSize);
  const canDecrease = currentSizeIndex > 0;
  const canIncrease = currentSizeIndex < STROKE_SIZES.length - 1;

  return (
    <div
      data-pn-image-annotator-toolbar
      className="bg-popover border-border flex w-fit max-w-full items-center gap-2 rounded-lg border px-3 py-2 shadow-xl"
    >
      <div
        data-pn-image-toolbar-scroll
        className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain"
      >
        <div className="flex w-max items-center gap-2">
          {/* Tools */}
          <div className="flex items-center gap-1">
            {TOOLS.map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onToolChange(id);
                }}
                title={label}
                className={`rounded p-1.5 transition-colors ${
                  tool === id
                    ? "bg-primary text-primary-foreground"
                    : "hover:bg-muted text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon />
              </button>
            ))}
          </div>

          <div className="bg-border h-5 w-px" />

          {/* Stroke size */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                const prevSize = STROKE_SIZES[currentSizeIndex - 1];
                if (canDecrease && prevSize !== undefined) {
                  onStrokeSizeChange(prevSize);
                }
              }}
              disabled={!canDecrease}
              title="Smaller stroke"
              className={`rounded p-1 transition-colors ${
                canDecrease
                  ? "hover:bg-muted text-muted-foreground hover:text-foreground"
                  : "text-muted-foreground/30 cursor-not-allowed"
              }`}
            >
              <MinusIcon />
            </button>
            <div
              className="flex h-5 w-5 items-center justify-center"
              title={`Stroke size: ${strokeSize}`}
            >
              <div
                className="rounded-full"
                style={{
                  width: Math.min(strokeSize + 2, 16),
                  height: Math.min(strokeSize + 2, 16),
                  backgroundColor: color,
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                const nextSize = STROKE_SIZES[currentSizeIndex + 1];
                if (canIncrease && nextSize !== undefined) {
                  onStrokeSizeChange(nextSize);
                }
              }}
              disabled={!canIncrease}
              title="Larger stroke"
              className={`rounded p-1 transition-colors ${
                canIncrease
                  ? "hover:bg-muted text-muted-foreground hover:text-foreground"
                  : "text-muted-foreground/30 cursor-not-allowed"
              }`}
            >
              <PlusIcon />
            </button>
          </div>

          <div className="bg-border h-5 w-px" />

          {/* Colors */}
          <div className="flex items-center gap-1">
            {COLORS.map((c) => (
              <button
                aria-label={c}
                key={c}
                type="button"
                onClick={() => {
                  onColorChange(c);
                }}
                className={`h-5 w-5 rounded-full border-2 transition-transform ${
                  color === c
                    ? "border-foreground scale-110"
                    : "border-transparent hover:scale-105"
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>

          <div className="bg-border h-5 w-px" />

          {/* Undo */}
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Cmd+Z)"
            className={`rounded p-1.5 transition-colors ${
              canUndo
                ? "hover:bg-muted text-muted-foreground hover:text-foreground"
                : "text-muted-foreground/30 cursor-not-allowed"
            }`}
          >
            <UndoIcon />
          </button>

          {onRedo && (
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title="Redo (Cmd+Shift+Z)"
              className={`rounded p-1.5 transition-colors ${
                canRedo
                  ? "hover:bg-muted text-muted-foreground hover:text-foreground"
                  : "text-muted-foreground/30 cursor-not-allowed"
              }`}
            >
              <RedoIcon />
            </button>
          )}

          {/* Clear all */}
          <button
            type="button"
            onClick={onClear}
            title="Clear all"
            className="hover:bg-muted text-muted-foreground hover:text-destructive rounded p-1.5 transition-colors"
          >
            <ClearIcon />
          </button>
        </div>
      </div>

      <div className="bg-border h-5 w-px shrink-0" />

      {/* Save */}
      <button
        type="button"
        onClick={onSave}
        title="Save (Esc)"
        className="bg-success text-success-foreground shrink-0 rounded p-1.5 transition-colors hover:opacity-90"
      >
        <CheckIcon />
      </button>
    </div>
  );
};
