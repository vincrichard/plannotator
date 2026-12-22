import React from "react";

/** Compact annotation count badge for sidebar file trees and TOC */
export const CountBadge: React.FC<{
  count: number;
  active?: boolean;
  className?: string;
}> = ({ count, active, className }) => (
  <span
    className={`flex h-[18px] min-w-[18px] flex-shrink-0 items-center justify-center rounded px-1 font-mono text-[10px] leading-none ${
      active === true
        ? "text-primary bg-primary/15"
        : "text-muted-foreground bg-muted/70"
    } ${className ?? ""}`}
  >
    {count}
  </span>
);
