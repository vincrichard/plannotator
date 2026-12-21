import { Checkbox } from "@base-ui/react/checkbox";
import { motion } from "motion/react";
import React from "react";

import type { TourQAItem, TourStop } from "../../hooks/tour/use-tour-data";

interface QAChecklistProps {
  items: TourQAItem[];
  stops: TourStop[];
  checked: boolean[];
  onToggle: (index: number) => void;
  onScrollToStop?: (index: number) => void;
}

export const QAChecklist: React.FC<QAChecklistProps> = ({
  items,
  checked,
  onToggle,
  onScrollToStop,
}) => {
  return (
    <motion.div
      className="space-y-0.5"
      initial="hidden"
      animate="visible"
      variants={{
        hidden: {},
        visible: { transition: { staggerChildren: 0.04, delayChildren: 0.05 } },
      }}
    >
      {items.map((item, i) => (
        <motion.label
          key={i}
          className="hover:bg-muted/20 flex cursor-pointer items-start gap-3 rounded-md px-1 py-2 transition-colors"
          variants={{
            hidden: { opacity: 0, y: 4 },
            visible: {
              opacity: 1,
              y: 0,
              transition: { type: "spring", stiffness: 220, damping: 24 },
            },
          }}
        >
          <Checkbox.Root
            checked={checked[i] ?? false}
            onCheckedChange={() => onToggle(i)}
            className="tour-checkbox border-foreground/25 dark:border-border/50 bg-muted/40 dark:bg-background data-checked:bg-primary data-checked:border-primary mt-0.5 flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-[4px] border shadow-[inset_0_0_0_1px_rgba(0,0,0,0.02)] data-checked:shadow-none dark:shadow-none"
          >
            <Checkbox.Indicator>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path
                  d="M2.5 6L5 8.5L9.5 3.5"
                  stroke="white"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </Checkbox.Indicator>
          </Checkbox.Root>

          <div className="min-w-0 flex-1">
            <span
              className={`text-sm leading-relaxed transition-[opacity,text-decoration] duration-150 ${
                checked[i]
                  ? "text-foreground/50 line-through opacity-50"
                  : "text-foreground"
              }`}
            >
              {item.question}
            </span>
            {item.stop_indices.length > 0 && (
              <span className="text-muted-foreground/50 ml-2 text-[10px]">
                {item.stop_indices.map((si, j) => (
                  <React.Fragment key={si}>
                    {j > 0 && ", "}
                    <button
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onScrollToStop?.(si);
                      }}
                      className="hover:text-primary transition-colors"
                    >
                      Stop {si + 1}
                    </button>
                  </React.Fragment>
                ))}
              </span>
            )}
          </div>
        </motion.label>
      ))}
    </motion.div>
  );
};
