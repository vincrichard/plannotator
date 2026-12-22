/**
 * ArchiveBrowser — Browsable list of saved plan decisions
 *
 * Reusable in both standalone archive mode and as a sidebar tab
 * during normal plan review sessions.
 */

import type { ArchivedPlan } from "@plannotator/core/storage-types";
import React from "react";

export type { ArchivedPlan } from "@plannotator/core/storage-types";

interface ArchiveBrowserProps {
  plans: ArchivedPlan[];
  selectedFile: string | null;
  onSelect: (filename: string) => void;
  isLoading: boolean;
}

const relativeTime = (dateStr: string): string => {
  if (!dateStr) {
    return "";
  }
  const now = Date.now();
  const then = new Date(`${dateStr}T12:00:00`).getTime();
  const diff = now - then;

  if (diff < 86_400_000) {
    return "today";
  }
  if (diff < 172_800_000) {
    return "yesterday";
  }
  if (diff < 604_800_000) {
    return `${Math.floor(diff / 86_400_000)}d ago`;
  }
  if (diff < 2_592_000_000) {
    return `${Math.floor(diff / 604_800_000)}w ago`;
  }
  return dateStr;
};

export const ArchiveBrowser: React.FC<ArchiveBrowserProps> = ({
  plans,
  selectedFile,
  onSelect,
  isLoading,
}) => {
  if (isLoading) {
    return (
      <div className="text-muted-foreground p-4 text-center text-xs">
        Loading archive...
      </div>
    );
  }

  if (plans.length === 0) {
    return (
      <div className="text-muted-foreground p-4 text-center text-xs">
        No archived plans found.
      </div>
    );
  }

  return (
    <div className="p-2">
      <div className="space-y-0.5">
        {plans.map((plan, i) => {
          const showDateHeader = i === 0 || plan.date !== plans[i - 1]?.date;

          const isSelected = selectedFile === plan.filename;

          const getPlanStatusClassName = () => {
            if (plan.status === "approved") {
              return "bg-green-500";
            }
            if (plan.status === "denied") {
              return "bg-red-500";
            }
            return "bg-muted-foreground";
          };
          return (
            <React.Fragment key={plan.filename}>
              {showDateHeader && (
                <div className="text-muted-foreground px-2 pt-2 pb-1 text-[10px] font-medium tracking-wider uppercase">
                  {relativeTime(plan.date)} — {plan.date}
                </div>
              )}
              <button
                aria-label={plan.filename}
                type="button"
                onClick={() => {
                  onSelect(plan.filename);
                }}
                className={`w-full rounded px-2 py-1.5 text-left text-xs transition-colors ${
                  isSelected
                    ? "bg-primary/10 text-primary border-primary/30 border"
                    : "text-foreground hover:bg-muted/50 border border-transparent"
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={`inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full ${getPlanStatusClassName()}`}
                    title={plan.status}
                  />
                  <span className="truncate font-medium">{plan.title}</span>
                </div>
              </button>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
