import React, { useMemo, useCallback } from "react";

import {
  getScrollViewportRect,
  getScrollViewportTop,
  scrollViewportTo,
  useScrollViewport,
} from "../hooks/use-scroll-viewport";
import type { Block, Annotation } from "../types";
import {
  buildTocHierarchy,
  getAnnotationCountBySection,
} from "../utils/annotation-helpers";
import type { TocItem } from "../utils/annotation-helpers";
import { hasText, nonEmpty } from "../utils/values";

interface TableOfContentsProps {
  blocks: Block[];
  annotations: Annotation[];
  activeId: string | null;
  onNavigate: (blockId: string) => void;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
  linkedDocFilepath?: string | null | undefined;
  onLinkedDocBack?: (() => void) | undefined;
  backLabel?: string | undefined;
}

// The prototype's TOC is a FLAT list — heading depth is conveyed by indentation
// + tonal de-emphasis, not an expand/collapse chevron tree. Flatten the built
// hierarchy (depth-first = document order) into a single ordered list.
const flattenToc = (items: TocItem[]): TocItem[] => {
  const out: TocItem[] = [];
  const walk = (list: TocItem[]) => {
    for (const it of list) {
      out.push(it);
      if (it.children.length) {
        walk(it.children);
      }
    }
  };
  walk(items);
  return out;
};

// Indentation + tonal de-emphasis by heading level (prototype style):
// H1 flush + near-full strength, H2/H3 indented and dimmed to muted. Active row
// is a soft neutral surface tint (not a loud primary fill).
const itemClasses = (level: number, isActive: boolean): string => {
  const getIndent = () => {
    if (level <= 1) {
      return "";
    }
    if (level === 2) {
      return "ml-3";
    }
    return "ml-6";
  };
  const indent = getIndent();
  const getTone = () => {
    if (isActive) {
      return "bg-surface-1 text-foreground";
    }
    if (level <= 1) {
      return "text-foreground/80 hover:bg-surface-1/70";
    }
    return "text-muted-foreground hover:bg-surface-1/70";
  };
  const tone = getTone();
  return `${indent} ${tone}`;
};

export const TableOfContents = ({
  blocks,
  annotations,
  activeId,
  onNavigate,
  className = "",
  style,
  linkedDocFilepath,
  onLinkedDocBack,
  backLabel,
}: TableOfContentsProps) => {
  // Annotation count per section (kept — production feature).
  const annotationCounts = useMemo(
    () => getAnnotationCountBySection(blocks, annotations),
    [blocks, annotations]
  );

  // Build the hierarchy (filters to heading levels ≤ 3 and attaches counts),
  // then flatten to a plain list.
  const tocItems = useMemo(
    () => flattenToc(buildTocHierarchy(blocks, annotationCounts)),
    [blocks, annotationCounts]
  );

  // The real scroll element is the OverlayScrollArea viewport, not <main>.
  const scrollViewport = useScrollViewport();

  // Smooth scroll-to-heading, accounting for the sticky header.
  const handleNavigate = useCallback(
    (blockId: string) => {
      onNavigate(blockId);
      const target = (scrollViewport ?? document).querySelector(
        `[data-block-id="${blockId}"]`
      );
      if (target && scrollViewport) {
        const scrollContainer = scrollViewport;
        // sticky header (h-12) + breathing room
        const headerOffset = 80;
        const containerRect = getScrollViewportRect(scrollContainer);
        const targetRect = target.getBoundingClientRect();
        const offsetPosition =
          getScrollViewportTop(scrollContainer) +
          (targetRect.top - containerRect.top) -
          headerOffset;
        scrollViewportTo(scrollContainer, {
          top: offsetPosition,
          behavior: "smooth",
        });
      }
    },
    [onNavigate, scrollViewport]
  );

  // A linked document with no headings of its own — most obviously a raw-HTML
  // one, which is never parsed into blocks — still needs the "Viewing / Back
  // to …" header, which lives here. Without it, opening such a document from
  // a link leaves no visible way back.
  if (tocItems.length === 0 && !hasText(linkedDocFilepath)) {
    return null;
  }

  return (
    <nav
      // Use ?? not || — an explicit empty string from a caller means "I'm
      // managing my own container styling" (e.g. SidebarContainer wrapping
      // us in an OverlayScrollArea), which should NOT trigger the default.
      className={
        className ??
        "bg-card/50 border-border overflow-y-auto border-r backdrop-blur-sm"
      }
      aria-label="Table of contents"
      style={style}
    >
      <div className="p-1.5">
        {hasText(linkedDocFilepath) && (
          <div className="border-border/50 mb-2 border-b px-0.5 pb-1.5">
            <div className="flex items-center justify-between">
              <span className="text-primary/80 text-[10px] font-medium">
                Viewing
              </span>
              {onLinkedDocBack && (
                <button
                  type="button"
                  onClick={onLinkedDocBack}
                  className="text-primary hover:text-primary/80 flex items-center gap-0.5 text-[10px] font-medium transition-colors"
                >
                  <svg
                    className="h-2.5 w-2.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2.5}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18"
                    />
                  </svg>
                  Back to {nonEmpty(backLabel) ?? "plan"}
                </button>
              )}
            </div>
            <p
              className="text-foreground/70 mt-0.5 truncate text-[11px]"
              title={linkedDocFilepath}
            >
              {linkedDocFilepath.split("/").pop()}
            </p>
          </div>
        )}
        <div className="flex flex-col gap-0.5">
          {tocItems.map((item) => {
            const isActive = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  handleNavigate(item.id);
                }}
                aria-current={isActive ? "location" : undefined}
                className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] leading-snug font-medium transition-colors ${itemClasses(
                  item.level,
                  isActive
                )}`}
              >
                <span className="line-clamp-2">{item.content}</span>
                {item.annotationCount > 0 && (
                  <span className="bg-primary/10 text-primary ml-1 flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 font-mono text-[9px]">
                    {item.annotationCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
};
