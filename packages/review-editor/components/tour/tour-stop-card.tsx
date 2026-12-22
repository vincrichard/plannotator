import { stagger, motion, AnimatePresence } from "motion/react";
import React, { useState } from "react";

import type { TourStop, TourDiffAnchor } from "../../hooks/tour/use-tour-data";
import { renderMarkdownProse } from "../../utils/render-markdown-prose";
import { DiffHunkPreview } from "../diff-hunk-preview";

// ---------------------------------------------------------------------------
// Inline anchor block
// ---------------------------------------------------------------------------

const AnchorBlock = ({
  anchor,
  onClick,
  parentOpen,
}: {
  anchor: TourDiffAnchor;
  onClick: () => void;
  /** Parent accordion state — DiffHunkPreview is deferred until first open. */
  parentOpen: boolean;
}) => {
  // Lazy-mount: only create the heavy FileDiff web component on first expand.
  const [mounted, setMounted] = useState(parentOpen);
  if (parentOpen && !mounted) {
    setMounted(true);
  }

  return (
    <div className="border-border/20 dark:border-border/40 overflow-hidden rounded-lg border">
      {/* File header */}
      <div className="bg-muted/20 dark:bg-muted/40 border-border/15 dark:border-border/30 flex items-center gap-2 border-b px-3 py-2">
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          className="text-muted-foreground/50 flex-shrink-0"
        >
          <path
            d="M3 1.5h6.5L13 5v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1Z"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <path d="M9.5 1.5V5H13" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <span className="text-muted-foreground flex-1 truncate font-mono text-[11px]">
          {anchor.file}
        </span>
        <span className="text-muted-foreground/50 flex-shrink-0 text-[10px] whitespace-nowrap">
          L{anchor.line}–{anchor.end_line}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className="text-primary/60 hover:text-primary ml-1 flex-shrink-0 text-[10px] font-medium transition-colors"
        >
          Open ↗
        </button>
      </div>

      {/* Label */}
      {anchor.label && (
        <div className="text-foreground border-border/10 dark:border-border/30 bg-muted/5 dark:bg-muted/20 border-b px-3 py-2 text-[12px]">
          {anchor.label}
        </div>
      )}

      {/* Diff preview — deferred until parent accordion first opens to avoid
          mounting all FileDiff web components on page load (causes jank) */}
      {(mounted || parentOpen) && (
        <DiffHunkPreview
          hunk={anchor.hunk}
          maxHeight={220}
          className="!rounded-none !border-0"
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Stop card
// ---------------------------------------------------------------------------

interface TourStopCardProps {
  stop: TourStop;
  index: number;
  total: number;
  onAnchorClick: (filePath: string) => void;
  open: boolean;
  onToggle: () => void;
  /** True when another stop is open and this one isn't — fades to defocus. */
  dimmed?: boolean;
}

export const TourStopCard: React.FC<TourStopCardProps> = ({
  stop,
  index,
  total,
  onAnchorClick,
  open,
  onToggle,
  dimmed = false,
}) => {
  const isLast = index === total - 1;

  return (
    <div
      className={`relative pb-6 pl-8 transition-opacity duration-200 ease-out ${
        dimmed ? "opacity-55" : "opacity-100"
      }`}
    >
      {/* Timeline node */}
      <div
        className={`border-background absolute top-1 left-0 z-10 flex h-5 w-5 -translate-x-1/2 items-center justify-center rounded-full border-2 font-mono text-[9px] font-semibold transition-colors duration-200 ${
          open
            ? "bg-primary text-primary-foreground"
            : "bg-primary/10 dark:bg-primary/25 text-primary/70 dark:text-primary"
        }`}
      >
        {index + 1}
      </div>

      {/* Trigger */}
      <button
        aria-label="Toggle tour stop"
        type="button"
        className="group w-full cursor-pointer text-left"
        onClick={onToggle}
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <span className="text-foreground group-hover:text-primary text-sm font-semibold transition-colors duration-150">
              {stop.title}
            </span>
            <p className="text-foreground mt-0.5 text-[13px] leading-relaxed">
              {stop.gist}
            </p>
          </div>
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            className={`text-muted-foreground/50 mt-1 flex-shrink-0 transition-transform duration-[250ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${open ? "rotate-180" : ""}`}
          >
            <path
              d="M3.5 5.5L7 9L10.5 5.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </button>

      {/* Spring-animated accordion: height + opacity, with staggered child entrance */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="content"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{
              height: {
                type: "spring",
                stiffness: 180,
                damping: 24,
                mass: 0.7,
              },
              opacity: { duration: 0.18, ease: "easeOut" },
            }}
            style={{ overflow: "hidden" }}
          >
            <motion.div
              className="space-y-2 pt-3"
              initial="hidden"
              animate="visible"
              exit="hidden"
              variants={{
                hidden: {
                  transition: {
                    delayChildren: stagger(0.04, { from: "last" }),
                  },
                },
                visible: {
                  transition: {
                    delayChildren: stagger(0.06, { startDelay: 0.05 }),
                  },
                },
              }}
            >
              <motion.div
                className="space-y-2"
                variants={{
                  hidden: { opacity: 0, y: -4 },
                  visible: {
                    opacity: 1,
                    y: 0,
                    transition: { type: "spring", stiffness: 200, damping: 22 },
                  },
                }}
              >
                {renderMarkdownProse(stop.detail)}
              </motion.div>

              {stop.anchors.length > 0 && (
                <motion.div
                  className="mt-3 space-y-3"
                  variants={{ hidden: {}, visible: {} }}
                >
                  {stop.anchors.map((anchor, i) => (
                    <motion.div
                      key={`${anchor.file}:${anchor.line}-${i}`}
                      variants={{
                        hidden: { opacity: 0, y: 8 },
                        visible: {
                          opacity: 1,
                          y: 0,
                          transition: {
                            type: "spring",
                            stiffness: 200,
                            damping: 22,
                          },
                        },
                      }}
                    >
                      <AnchorBlock
                        anchor={anchor}
                        onClick={() => {
                          onAnchorClick(anchor.file);
                        }}
                        parentOpen={open}
                      />
                    </motion.div>
                  ))}
                </motion.div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Transition phrase */}
      {!isLast && stop.transition && (
        <p className="text-muted-foreground/50 mt-4 text-[11px] italic">
          {stop.transition}
        </p>
      )}
    </div>
  );
};
