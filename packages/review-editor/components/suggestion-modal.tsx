import React from "react";

import type { ToolbarState } from "../hooks/use-annotation-toolbar";
import { useTabIndent } from "../hooks/use-tab-indent";
import { detectLanguage } from "../utils/detect-language";
import { hasText } from "../utils/values";
import { HighlightedCode } from "./highlighted-code";

interface SuggestionModalProps {
  filePath: string;
  toolbarState: ToolbarState | null;
  selectedOriginalCode: string;
  suggestedCode: string;
  setSuggestedCode: React.Dispatch<React.SetStateAction<string>>;
  modalLayout: "horizontal" | "vertical";
  setModalLayout: (layout: "horizontal" | "vertical") => void;
  onClose: () => void;
}

/** Expanded two-pane code editor modal for writing suggestions */
export const SuggestionModal: React.FC<SuggestionModalProps> = ({
  filePath,
  toolbarState,
  selectedOriginalCode,
  suggestedCode,
  setSuggestedCode,
  modalLayout,
  setModalLayout,
  onClose,
}) => {
  const language = detectLanguage(filePath);
  const handleTabIndent = useTabIndent(setSuggestedCode);

  return (
    <div className="fixed inset-0 z-[2000] flex items-center justify-center">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div className="bg-popover border-border relative flex max-h-[85vh] w-[960px] max-w-[95vw] flex-col rounded-xl border shadow-2xl">
        {/* Header */}
        <div className="border-border flex items-center justify-between border-b px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="text-foreground text-xs font-medium">
              Suggest Changes
            </span>
            {hasText(language) && (
              <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px]">
                {language}
              </span>
            )}
            {toolbarState && (
              <span className="text-muted-foreground font-mono text-[10px]">
                L{Math.min(toolbarState.range.start, toolbarState.range.end)}
                {toolbarState.range.start !== toolbarState.range.end &&
                  `-${Math.max(toolbarState.range.start, toolbarState.range.end)}`}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {/* Layout toggle */}
            <button
              type="button"
              onClick={() => {
                setModalLayout(
                  modalLayout === "horizontal" ? "vertical" : "horizontal"
                );
              }}
              className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
              title={
                modalLayout === "horizontal"
                  ? "Switch to vertical layout"
                  : "Switch to horizontal layout"
              }
            >
              {modalLayout === "horizontal" ? (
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
                    d="M4 4h16v7H4zM4 13h16v7H4z"
                  />
                </svg>
              ) : (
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
                    d="M4 4h7v16H4zM13 4h7v16h-7z"
                  />
                </svg>
              )}
            </button>
            <button
              aria-label="Close suggestion"
              type="button"
              onClick={onClose}
              className="hover:bg-muted text-muted-foreground hover:text-foreground rounded p-1 transition-colors"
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
        </div>

        {/* Two-pane layout */}
        <div
          className={`flex min-h-0 flex-1 ${modalLayout === "vertical" ? "flex-col" : ""}`}
        >
          {/* Original code (read-only) */}
          <div
            className={`flex min-h-0 min-w-0 flex-1 flex-col ${modalLayout === "vertical" ? "border-border border-b" : "border-border border-r"}`}
          >
            <div className="border-border/50 bg-muted/30 border-b px-3 py-1.5">
              <span className="text-muted-foreground text-[10px] font-medium tracking-wider uppercase">
                Original
              </span>
            </div>
            <pre className="suggestion-modal-original m-0 flex-1 overflow-auto p-3 text-xs leading-relaxed">
              <HighlightedCode
                code={selectedOriginalCode || "(no lines selected)"}
                language={language}
              />
            </pre>
          </div>

          {/* Suggested code input */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="border-border/50 bg-muted/30 border-b px-3 py-1.5">
              <span className="text-success text-[10px] font-medium tracking-wider uppercase">
                Suggestion
              </span>
            </div>
            <textarea
              value={suggestedCode}
              onChange={(e) => {
                setSuggestedCode(e.target.value);
              }}
              placeholder={selectedOriginalCode || "Enter code suggestion..."}
              className="suggested-code-input min-h-[300px] flex-1 rounded-none border-0"
              autoFocus
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  onClose();
                } else if (e.key === "Tab") {
                  handleTabIndent(e);
                }
              }}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="border-border flex items-center justify-between border-t px-4 py-3">
          <span className="text-muted-foreground text-[10px]">
            Tip: Edit the suggestion based on the original code on the left
          </span>
          <button
            type="button"
            onClick={onClose}
            className="review-toolbar-btn primary"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
