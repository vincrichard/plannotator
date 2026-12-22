import { useReducedMotion } from "motion/react";
import React, { useMemo } from "react";

export interface TextShimmerProps {
  children: string;
  as?: React.ElementType;
  className?: string;
  duration?: number;
  spread?: number;
}

const TextShimmerComponent = ({
  children,
  as: Component = "span",
  className,
  duration = 2,
  spread = 2,
}: TextShimmerProps) => {
  const shouldReduceMotion = useReducedMotion();

  const dynamicSpread = useMemo(
    () => children.length * spread,
    [children, spread]
  );

  const shimmerStyle: React.CSSProperties & { "--spread": string } = {
    "--spread": `${dynamicSpread}px`,
    animation:
      shouldReduceMotion === true
        ? undefined
        : `pn-text-shimmer ${duration}s linear infinite`,
    backgroundImage:
      shouldReduceMotion === true
        ? "linear-gradient(var(--base-color), var(--base-color))"
        : "var(--bg), linear-gradient(var(--base-color), var(--base-color))",
  };

  return (
    <Component
      className={[
        "relative inline-block bg-[length:250%_100%,auto] bg-clip-text",
        "text-transparent [--base-color:#a1a1aa] [--base-gradient-color:#000]",
        "[background-repeat:no-repeat,padding-box] [--bg:linear-gradient(90deg,#0000_calc(50%-var(--spread)),var(--base-gradient-color),#0000_calc(50%+var(--spread)))]",
        "dark:[--base-color:#71717a] dark:[--base-gradient-color:#ffffff] dark:[--bg:linear-gradient(90deg,#0000_calc(50%-var(--spread)),var(--base-gradient-color),#0000_calc(50%+var(--spread)))]",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={shimmerStyle}
    >
      {children}
    </Component>
  );
};

export const TextShimmer = React.memo(TextShimmerComponent);
