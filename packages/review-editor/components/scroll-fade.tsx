import React, { useRef, useState, useCallback, useEffect } from "react";

import { noop } from "../utils/values";

interface ScrollFadeProps {
  children: React.ReactNode;
  className?: string;
  /** Height of the gradient fade in pixels. Default 20. */
  fadeHeight?: number;
}

/**
 * Wraps a scrollable container with gradient fade indicators at top/bottom.
 * Fades appear only when content overflows in that direction.
 */
export const ScrollFade: React.FC<ScrollFadeProps> = ({
  children,
  className,
  fadeHeight = 20,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showTop, setShowTop] = useState(false);
  const [showBottom, setShowBottom] = useState(false);

  const update = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    setShowTop(el.scrollTop > 2);
    setShowBottom(el.scrollHeight - el.scrollTop - el.clientHeight > 2);
  }, []);

  useEffect(() => {
    update();
    const el = scrollRef.current;
    if (!el) {
      return noop;
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [update]);

  return (
    <div className={`relative min-h-0 flex-1 ${className ?? ""}`}>
      <div
        className="from-background pointer-events-none absolute top-0 right-0 left-0 z-10 bg-gradient-to-b to-transparent transition-opacity duration-150"
        style={{ height: fadeHeight, opacity: showTop ? 1 : 0 }}
      />
      <div ref={scrollRef} onScroll={update} className="h-full overflow-y-auto">
        {children}
      </div>
      <div
        className="from-background pointer-events-none absolute right-0 bottom-0 left-0 z-10 bg-gradient-to-t to-transparent transition-opacity duration-150"
        style={{ height: fadeHeight, opacity: showBottom ? 1 : 0 }}
      />
    </div>
  );
};
