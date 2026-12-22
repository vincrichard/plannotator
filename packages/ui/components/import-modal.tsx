import React, { useState, useRef } from "react";
/**
 * Import Modal for loading teammate annotations from a share URL
 */

import type { ImportResult } from "../hooks/use-sharing";
import { nonEmpty } from "../utils/values";

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImport: (url: string) => Promise<ImportResult>;
  shareBaseUrl?: string | undefined;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  isOpen,
  onClose,
  onImport,
  shareBaseUrl,
}) => {
  const fieldId = React.useId();

  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const autoCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (!isOpen) {
    return null;
  }

  const handleImport = async () => {
    if (!url.trim()) {
      return;
    }
    setLoading(true);
    setResult(null);
    const res = await onImport(url.trim());
    setResult(res);
    setLoading(false);
    if (res.success && res.count > 0) {
      // Auto-close after successful import
      autoCloseTimer.current = setTimeout(() => {
        autoCloseTimer.current = null;
        setUrl("");
        setResult(null);
        onClose();
      }, 1500);
    }
  };

  const handleClose = () => {
    if (autoCloseTimer.current) {
      clearTimeout(autoCloseTimer.current);
      autoCloseTimer.current = null;
    }
    setUrl("");
    setResult(null);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !loading) {
      void handleImport();
    }
  };

  const getResultSuccessClassName = () => {
    if (result?.success === true && result.count > 0) {
      return "bg-green-500/10 text-green-600 dark:text-green-400";
    }
    if (result?.success === true && result.count === 0) {
      return "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400";
    }
    return "bg-destructive/10 text-destructive";
  };
  return (
    <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <div
        role="presentation"
        className="bg-card border-border flex w-full max-w-lg flex-col rounded-xl border shadow-2xl"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        {/* Header */}
        <div className="border-border border-b p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Import Teammate Review</h3>
            <button
              aria-label="Close import dialog"
              type="button"
              onClick={handleClose}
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
        </div>

        {/* Body */}
        <div className="space-y-4 p-4">
          <div>
            <label
              htmlFor={`${fieldId}-plannotator-share-link`}
              className="text-muted-foreground mb-2 block text-xs font-medium"
            >
              Plannotator Share Link
            </label>
            <input
              id={`${fieldId}-plannotator-share-link`}
              type="text"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              placeholder={`${nonEmpty(shareBaseUrl) ?? "https://share.plannotator.ai"}/#...`}
              className="bg-muted focus:ring-accent/50 w-full rounded-lg px-3 py-2 font-mono text-xs focus:ring-2 focus:outline-none"
              disabled={loading}
              autoFocus
            />
          </div>

          <p className="text-muted-foreground text-xs">
            Paste a share link from a teammate to import their annotations into
            the current plan review.
          </p>

          {/* Result feedback */}
          {result && (
            <div
              className={`rounded-lg px-3 py-2 text-xs ${getResultSuccessClassName()}`}
            >
              {result.success && result.count > 0 && (
                <span>
                  Imported {result.count} annotation
                  {result.count === 1 ? "" : "s"} from &quot;{result.planTitle}
                  &quot;
                </span>
              )}
              {result.success && result.count === 0 && (
                <span>
                  {nonEmpty(result.error) ??
                    "No new annotations to import (all already exist)"}
                </span>
              )}
              {!result.success && (
                <span>{nonEmpty(result.error) ?? "Failed to import"}</span>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-border flex justify-end gap-2 border-t p-4">
          <button
            type="button"
            onClick={handleClose}
            className="bg-muted hover:bg-muted/80 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              void handleImport();
            }}
            disabled={!url.trim() || loading}
            className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? "Importing..." : "Import"}
          </button>
        </div>
      </div>
    </div>
  );
};
