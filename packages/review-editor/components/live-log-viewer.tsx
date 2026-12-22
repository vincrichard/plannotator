import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { useOverlayViewport } from "@plannotator/ui/hooks/use-overlay-viewport";
import React, { useEffect, useMemo, useRef } from "react";

import { useOnChange } from "../hooks/use-on-change";
import { noop } from "../utils/values";
import { CopyButton } from "./copy-button";

interface LiveLogViewerProps {
  /** The full accumulated log text. */
  content: string;
  /** Whether the source is still producing output. */
  isLive?: boolean;
  /** Max bytes to render (trim from top). Default 50KB. */
  maxRenderSize?: number;
  /** Optional className for the outer container. */
  className?: string;
}

/**
 * Reusable streaming log viewer with auto-scroll, truncation, and copy.
 *
 * Auto-scrolls to bottom as new content arrives — unless the user has
 * scrolled up to read earlier output. Follows the AITab streaming pattern.
 */
export const LiveLogViewer: React.FC<LiveLogViewerProps> = ({
  content,
  isLive = false,
  maxRenderSize = 50_000,
  className,
}) => {
  const {
    ref: containerRef,
    viewport,
    onViewportReady,
  } = useOverlayViewport<HTMLDivElement>();
  const isAtBottomRef = useRef(true);

  // Track whether the user is within 40px of the bottom. Attach directly
  // to the OverlayScrollbars viewport because React's onScroll doesn't
  // bubble across the library's wrapper layers.
  useEffect(() => {
    if (!viewport) {
      return noop;
    }
    const handleScroll = () => {
      isAtBottomRef.current =
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 40;
    };
    viewport.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", handleScroll);
    };
  }, [viewport]);

  // Auto-scroll on new content if user is at bottom
  useOnChange(
    useMemo(() => [content, viewport], [content, viewport]),
    () => {
      if (isAtBottomRef.current && containerRef.current) {
        containerRef.current.scrollTop = containerRef.current.scrollHeight;
      }
    }
  );

  const displayText = useMemo(() => {
    if (content.length <= maxRenderSize) {
      return content;
    }
    const sliceFrom = content.indexOf("\n", content.length - maxRenderSize);
    return `[earlier output truncated]\n${content.slice(
      sliceFrom === -1 ? content.length - maxRenderSize : sliceFrom + 1
    )}`;
  }, [content, maxRenderSize]);

  if (!content && !isLive) {
    return (
      <div
        className={`flex items-center justify-center py-8 ${className ?? ""}`}
      >
        <p className="text-muted-foreground text-xs">No output captured.</p>
      </div>
    );
  }

  return (
    <div className={`group relative min-h-0 flex-1 ${className ?? ""}`}>
      <OverlayScrollArea
        className="bg-muted/30 h-full rounded"
        onViewportReady={onViewportReady}
      >
        <div className="p-3">
          {!content && isLive ? (
            <span className="text-muted-foreground/50 animate-pulse text-xs">
              Waiting for output...
            </span>
          ) : (
            <pre className="text-foreground/80 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
              {displayText}
              {isLive && content && (
                <span className="bg-primary/60 ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm" />
              )}
            </pre>
          )}
        </div>
      </OverlayScrollArea>
      {content && (
        <div className="absolute top-2 right-2">
          <CopyButton text={content} variant="inline" />
        </div>
      )}
    </div>
  );
};
