import React from "react";

/**
 * Lightweight section placeholders shown while a guide is generating and
 * while a completed guide is being fetched, so the page reads as "sections
 * are coming" before the virtualized chapter cards take over.
 */
export function GuideSectionSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="mt-6 space-y-4">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="border-border/40 bg-card overflow-hidden rounded-lg border"
        >
          <div className="md:grid md:grid-cols-[440px_minmax(0,1fr)]">
            <div className="border-border/40 space-y-3 border-b px-6 py-5 md:border-r md:border-b-0">
              <div className="bg-muted/40 h-4 w-3/4 animate-pulse rounded" />
              <div className="bg-muted/30 h-3 w-28 animate-pulse rounded" />
              <div className="space-y-2 pt-2">
                <div className="bg-muted/25 h-3 w-full animate-pulse rounded" />
                <div className="bg-muted/25 h-3 w-5/6 animate-pulse rounded" />
                <div className="bg-muted/25 h-3 w-2/3 animate-pulse rounded" />
              </div>
              <div className="bg-muted/20 h-7 w-full animate-pulse rounded-md" />
            </div>
            <div className="bg-muted/[0.07] px-4 py-4">
              <div
                className="bg-muted/20 h-[200px] animate-pulse rounded-lg"
                style={{ animationDelay: `${i * 120}ms` }}
              />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
