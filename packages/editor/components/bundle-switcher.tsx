import { ChevronLeft, ChevronRight } from "lucide-react";
import React from "react";

/**
 * The file switcher of a review of several files (annotate bundles):
 * "2 of 3 · mock.html" between previous and next. The order is the one the
 * files were given in. `index` is 1-based; 0 means the open document is not
 * one of the bundle's files (a linked document, or none), and then the
 * switcher names the count and its next button opens the first file.
 */
export interface BundleSwitcherProps {
  index: number;
  total: number;
  /** File name of the open bundle file; ignored when `index` is 0. */
  name?: string | undefined;
  /** Full path, for the tooltip. */
  title?: string | undefined;
  onPrevious: () => void;
  onNext: () => void;
}

export const BundleSwitcher = ({
  index,
  total,
  name,
  title,
  onPrevious,
  onNext,
}: BundleSwitcherProps) => {
  const inBundle = index > 0;
  const canGoBack = inBundle && index > 1;
  const canGoForward = !inBundle || index < total;
  const buttonClass =
    "flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
  return (
    <nav
      aria-label="Files in this review"
      data-bundle-switcher="true"
      className="border-border/50 bg-muted/30 flex min-w-0 items-center gap-0.5 rounded-md border px-0.5 py-0.5 text-xs"
    >
      <button
        type="button"
        className={buttonClass}
        onClick={onPrevious}
        disabled={!canGoBack}
        aria-label="Previous file"
        title="Previous file"
      >
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <span
        className="text-foreground/90 min-w-0 truncate px-1"
        title={inBundle ? title : undefined}
        aria-live="polite"
      >
        {inBundle ? (
          <>
            <span className="text-muted-foreground tabular-nums">
              {index} of {total}
            </span>
            <span className="text-muted-foreground"> · </span>
            <span data-bundle-switcher-name="true">{name}</span>
          </>
        ) : (
          <span className="text-muted-foreground">{total} files</span>
        )}
      </span>
      <button
        type="button"
        className={buttonClass}
        onClick={onNext}
        disabled={!canGoForward}
        aria-label="Next file"
        title="Next file"
      >
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </nav>
  );
};
