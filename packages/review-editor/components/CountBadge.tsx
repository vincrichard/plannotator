import type React from "react";

interface CountBadgeProps {
  count: number;
  className?: string;
}

/** Compact mono count badge — consistent across file tree, annotations, and AI tabs */
export const CountBadge: React.FC<CountBadgeProps> = ({
  count,
  className = "",
}) => (
  <span
    className={`bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px] ${className}`}
  >
    {count}
  </span>
);
