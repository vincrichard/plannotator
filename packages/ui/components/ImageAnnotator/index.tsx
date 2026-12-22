/// <reference lib="es2024.promise" />

import React, { useState, useCallback, useRef } from "react";

import { useChanged } from "../../hooks/use-changed";
import { useImageAnnotatorShortcuts } from "../../shortcuts";
import { runWithCleanup } from "../../utils/async";
import { Canvas } from "./canvas";
import {
  DEFAULT_STROKE_HISTORY_STATE,
  clearStrokeHistory,
  recordStroke,
  redoStroke,
  undoStroke,
} from "./stroke-history";
import type { StrokeHistoryState } from "./stroke-history";
import { Toolbar } from "./toolbar";
import type { Point } from "./types";
import { renderStroke } from "./utils";

interface ImageAnnotatorProps {
  imageSrc: string;
  isOpen: boolean;
  onAccept: (blob: Blob, hasDrawings: boolean, name: string) => Promise<void>;
  onClose: () => void;
  /** Pre-populated image name (derived from filename) */
  initialName?: string | undefined;
}

const keyboardTargetIsInput = (event: KeyboardEvent): boolean =>
  event.composedPath()[0] instanceof HTMLInputElement;

export const ImageAnnotator: React.FC<ImageAnnotatorProps> = ({
  imageSrc,
  isOpen,
  onAccept,
  onClose,
  initialName = "",
}) => {
  const fieldId = React.useId();

  const [state, setState] = useState<StrokeHistoryState>(
    DEFAULT_STROKE_HISTORY_STATE
  );
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(initialName);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Reset state when dialog opens
  if (useChanged(isOpen, initialName) && isOpen) {
    setState(DEFAULT_STROKE_HISTORY_STATE);
    setName(initialName);
  }

  const handleStrokeStart = useCallback((point: Point) => {
    const id = crypto.randomUUID();
    setState((s) => ({
      ...s,
      currentStroke: {
        id,
        tool: s.tool,
        points: [point],
        color: s.color,
        size: s.strokeSize,
      },
    }));
  }, []);

  const handleStrokeMove = useCallback((point: Point) => {
    setState((s) => {
      if (!s.currentStroke) {
        return s;
      }
      return {
        ...s,
        currentStroke: {
          ...s.currentStroke,
          points: [...s.currentStroke.points, point],
        },
      };
    });
  }, []);

  const handleStrokeEnd = useCallback(() => {
    setState((s) => {
      if (!s.currentStroke || s.currentStroke.points.length < 2) {
        return { ...s, currentStroke: null };
      }
      return recordStroke(s, s.currentStroke);
    });
  }, []);

  const handleUndo = useCallback(() => {
    setState(undoStroke);
  }, []);

  const handleRedo = useCallback(() => {
    setState(redoStroke);
  }, []);

  const handleClear = useCallback(() => {
    setState(clearStrokeHistory);
  }, []);

  const handleImageLoad = useCallback((img: HTMLImageElement) => {
    imageRef.current = img;
  }, []);

  const handleAccept = async () => {
    if (saving) {
      return;
    }
    setSaving(true);

    await runWithCleanup(
      async () => {
        try {
          const img = imageRef.current;
          if (!img) {
            onClose();
            return;
          }

          const hasDrawings = state.strokes.length > 0;
          const finalName = name.trim() || initialName || "image";

          // If no drawings, just pass through original image
          if (!hasDrawings) {
            const response = await fetch(imageSrc);
            const blob = await response.blob();
            await onAccept(blob, false, finalName);
            onClose();
            return;
          }

          // Composite image + drawings
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            console.error("Canvas 2D context is unavailable");
            onClose();
            return;
          }

          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;

          // Draw original image
          ctx.drawImage(img, 0, 0);

          // Scale factor from display size to natural size
          const scale = img.naturalWidth / img.clientWidth;

          // Draw all strokes at full resolution
          for (const stroke of state.strokes) {
            renderStroke(ctx, stroke, scale);
          }

          // Convert to blob
          const output = Promise.withResolvers<Blob | null>();
          canvas.toBlob(output.resolve, "image/png");
          const blob = await output.promise;
          if (blob) {
            await onAccept(blob, true, finalName);
          }
          onClose();
        } catch (error) {
          console.error("Failed to save annotated image:", error);
          onClose();
        }
      },
      () => {
        setSaving(false);
      }
    );
  };

  useImageAnnotatorShortcuts({
    handlers: {
      penTool: {
        when: (event) => isOpen && !saving && !keyboardTargetIsInput(event),
        handle: () => {
          setState((current) => ({ ...current, tool: "pen" }));
        },
      },
      arrowTool: {
        when: (event) => isOpen && !saving && !keyboardTargetIsInput(event),
        handle: () => {
          setState((current) => ({ ...current, tool: "arrow" }));
        },
      },
      circleTool: {
        when: (event) => isOpen && !saving && !keyboardTargetIsInput(event),
        handle: () => {
          setState((current) => ({ ...current, tool: "circle" }));
        },
      },
      undo: {
        when: (event) =>
          isOpen &&
          !saving &&
          !keyboardTargetIsInput(event) &&
          state.strokes.length > 0,
        handle: handleUndo,
      },
      redo: {
        when: (event) =>
          isOpen &&
          !saving &&
          !keyboardTargetIsInput(event) &&
          state.futureStrokes.length > 0,
        handle: handleRedo,
      },
      save: {
        when: (event) => isOpen && !saving && !keyboardTargetIsInput(event),
        handle: () => {
          void handleAccept();
        },
      },
    },
  });

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      void handleAccept();
    }
  };

  if (!isOpen) {
    return null;
  }

  return (
    <div
      role="presentation"
      className="pn-visible-viewport-overlay bg-background/90 z-[200] flex items-center justify-center backdrop-blur-sm"
      data-popover-layer
      onClick={handleBackdropClick}
    >
      {/* Canvas with image and toolbar */}
      <div
        role="presentation"
        data-pn-image-annotator-stage
        className="relative flex max-w-full flex-col items-center gap-3"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        {/* Toolbar - above image */}
        <Toolbar
          tool={state.tool}
          color={state.color}
          strokeSize={state.strokeSize}
          canUndo={state.strokes.length > 0}
          canRedo={state.futureStrokes.length > 0}
          onToolChange={(tool) => {
            setState((s) => ({ ...s, tool }));
          }}
          onColorChange={(color) => {
            setState((s) => ({ ...s, color }));
          }}
          onStrokeSizeChange={(strokeSize) => {
            setState((s) => ({ ...s, strokeSize }));
          }}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onClear={handleClear}
          onSave={(...args) => {
            void handleAccept(...args);
          }}
        />

        <Canvas
          imageSrc={imageSrc}
          strokes={state.strokes}
          currentStroke={state.currentStroke}
          tool={state.tool}
          color={state.color}
          onStrokeStart={handleStrokeStart}
          onStrokeMove={handleStrokeMove}
          onStrokeEnd={handleStrokeEnd}
          onImageLoad={handleImageLoad}
        />

        {/* Image name input */}
        {initialName && (
          <div className="flex w-full max-w-xs items-center gap-2">
            <label
              htmlFor={`${fieldId}-name`}
              className="text-muted-foreground text-xs whitespace-nowrap"
            >
              Name
            </label>
            <input
              id={`${fieldId}-name`}
              ref={nameInputRef}
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.currentTarget.blur();
                  return;
                }
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleAccept();
                }
              }}
              className="bg-muted/50 border-border text-foreground focus:ring-primary flex-1 rounded-md border px-2 py-1 text-xs focus:ring-1 focus:outline-none"
              placeholder="Image name..."
            />
          </div>
        )}

        {/* Accept hint */}
        <div className="text-muted-foreground text-xs">
          Press{" "}
          <kbd className="bg-muted text-foreground rounded px-1.5 py-0.5">
            Esc
          </kbd>{" "}
          or{" "}
          <kbd className="bg-muted text-foreground rounded px-1.5 py-0.5">
            Enter
          </kbd>{" "}
          or click outside to accept
        </div>
      </div>

      {/* Loading overlay */}
      {saving && (
        <div className="bg-background/50 absolute inset-0 flex items-center justify-center">
          <div className="text-muted-foreground text-sm">Saving...</div>
        </div>
      )}
    </div>
  );
};

export default ImageAnnotator;
