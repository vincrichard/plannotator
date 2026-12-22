import { Button as CardButton } from "@base-ui/react/button";
import React from "react";

import type { Annotation, Block } from "../types";
import { AnnotationType } from "../types";
import { hasText } from "../utils/values";

interface SidebarProps {
  annotations: Annotation[];
  blocks: Block[];
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  selectedId: string | null;
}

export const AnnotationSidebar: React.FC<SidebarProps> = ({
  annotations,
  blocks,
  onSelect,
  onDelete,
  selectedId,
}) => {
  const sortedAnnotations = annotations.toSorted((a, b) => {
    const blockA = blocks.findIndex((blk) => blk.id === a.blockId);
    const blockB = blocks.findIndex((blk) => blk.id === b.blockId);
    if (blockA !== blockB) {
      return blockA - blockB;
    }
    return a.startOffset - b.startOffset;
  });

  return (
    <div className="border-border/50 bg-card/50 flex h-full w-[min(22rem,32vw)] min-w-[16rem] flex-col border-l backdrop-blur-sm transition-colors">
      <div className="border-border/50 flex items-center justify-between border-b p-4">
        <h2 className="text-foreground font-semibold">Review Changes</h2>
        <span className="bg-muted text-muted-foreground rounded-full px-2 py-1 text-xs">
          {annotations.length}
        </span>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {sortedAnnotations.length === 0 ? (
          <div className="text-muted-foreground mt-10 text-center text-sm">
            <p>No annotations yet.</p>
            <p className="mt-2 text-xs">
              Select text in the document to add comments or suggest changes.
            </p>
          </div>
        ) : (
          sortedAnnotations.map((ann) => (
            <CardButton
              nativeButton={false}
              render={<div />}
              key={ann.id}
              onClick={() => {
                onSelect(ann.id);
              }}
              className={`group relative cursor-pointer rounded-lg border p-3 transition-all ${
                selectedId === ann.id
                  ? "bg-accent/20 border-accent shadow-sm"
                  : "bg-card border-border hover:border-accent hover:shadow-sm"
              } `}
            >
              <div className="mb-1 flex items-start justify-between">
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wider uppercase ${
                    ann.type === AnnotationType.DELETION
                      ? "bg-destructive/20 text-destructive"
                      : "bg-accent/20 text-accent"
                  } `}
                >
                  {ann.type}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(ann.id);
                  }}
                  className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 focus-visible:ring-ring rounded p-1 opacity-0 transition-all group-hover:opacity-100 focus-visible:ring-2 focus-visible:outline-none"
                  aria-label="Remove Annotation"
                  title="Remove Annotation"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>

              <div className="text-muted-foreground bg-muted mb-2 truncate rounded-lg p-2 font-mono text-sm text-xs">
                &quot;{ann.originalText}&quot;
              </div>

              {hasText(ann.text) && ann.type !== AnnotationType.DELETION && (
                <div className="text-foreground border-primary border-l-2 pl-3 text-sm font-medium">
                  {ann.text}
                </div>
              )}
            </CardButton>
          ))
        )}
      </div>
    </div>
  );
};
