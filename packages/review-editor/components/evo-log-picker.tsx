import { Popover } from "@base-ui/react/popover";
import type { JjEvoLogEntry } from "@plannotator/shared/types";
import React, { useState } from "react";

import { hasText } from "../utils/values";

interface EvoLogPickerProps {
  entries: JjEvoLogEntry[];
  /** Currently selected evolog commit ID. */
  selectedCommitId: string;
  /** The default commit ID (second evolog entry — previous state). */
  detectedCommitId: string;
  onSelect: (commitId: string) => void;
  disabled?: boolean | undefined;
}

/**
 * Picker for jj evolog entries.
 *
 * Shows the evolution history of the current change so the user can pick
 * which previous state to compare against. The newest entry (index 0) is
 * the current `@`; subsequent entries are older states in reverse order.
 */
export const EvoLogPicker: React.FC<EvoLogPickerProps> = ({
  entries,
  selectedCommitId,
  detectedCommitId,
  onSelect,
  disabled,
}) => {
  const [open, setOpen] = useState(false);

  const selected =
    entries.find((e) => e.commitId === selectedCommitId) ?? entries[1];
  const isCustom = selectedCommitId !== detectedCommitId;

  const handleSelect = (commitId: string) => {
    onSelect(commitId);
    setOpen(false);
  };

  const handleReset = () => {
    onSelect(detectedCommitId);
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <button
            aria-label={`Compare against evolog entry: ${selectedCommitId}`}
            type="button"
            disabled={disabled}
            title={`Compare against evolog entry: ${selectedCommitId}`}
            className={`focus:ring-primary/50 flex w-full items-center gap-1.5 overflow-hidden rounded px-2.5 py-1.5 text-xs font-medium transition-colors focus:ring-1 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
              isCustom
                ? "bg-primary/10 border-primary/30 text-foreground border"
                : "bg-muted text-foreground border border-transparent"
            }`}
          />
        }
      >
        <span className="flex-shrink-0 text-[10px] tracking-wide uppercase opacity-60">
          from
        </span>
        <span className="flex-1 truncate text-left font-mono">
          {(selected?.commitId ?? selectedCommitId).slice(0, 8)}
        </span>
        {hasText(selected?.age) && (
          <span className="text-muted-foreground truncate text-[10px]">
            {selected.age}
          </span>
        )}
        <svg
          className="text-muted-foreground h-3.5 w-3.5 flex-shrink-0"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M19 9l-7 7-7-7"
          />
        </svg>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={4}
          className="z-50"
        >
          <Popover.Popup className="bg-popover text-popover-foreground border-border w-80 origin-[var(--transform-origin)] overflow-hidden rounded border shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0">
            <div className="border-border/50 border-b px-3 py-2">
              <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                Evolution history — pick a previous state to compare against
              </p>
            </div>
            <div className="max-h-72 overflow-y-auto py-1">
              {entries.map((entry, idx) => {
                const isSelected = entry.commitId === selectedCommitId;
                const isDetected = entry.commitId === detectedCommitId;
                const isCurrent = idx === 0;

                return (
                  <button
                    key={entry.commitId}
                    type="button"
                    disabled={isCurrent}
                    onClick={() => {
                      if (!isCurrent) {
                        handleSelect(entry.commitId);
                      }
                    }}
                    className={`focus:bg-muted flex w-full items-start gap-2 px-3 py-2 text-left text-xs transition-colors focus:outline-none ${
                      isCurrent
                        ? "cursor-default opacity-40"
                        : "hover:bg-muted cursor-pointer"
                    } ${isSelected && !isCurrent ? "text-foreground font-medium" : "text-foreground/80"}`}
                  >
                    <span className="mt-0.5 w-3 flex-shrink-0">
                      {isSelected && !isCurrent && (
                        <svg
                          className="h-3 w-3"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={3}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M5 13l4 4L19 7"
                          />
                        </svg>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-muted-foreground font-mono text-[10px]">
                        {entry.commitId.slice(0, 8)}
                      </span>
                      {entry.description && (
                        <span className="mt-0.5 block truncate">
                          {entry.description}
                        </span>
                      )}
                    </span>
                    <span className="flex max-w-[40%] flex-shrink-0 flex-col items-end gap-1">
                      {hasText(entry.age) && (
                        <span className="text-muted-foreground max-w-full truncate text-[10px]">
                          {entry.age}
                        </span>
                      )}
                      <span className="flex gap-1">
                        {isCurrent && (
                          <span className="text-muted-foreground bg-muted rounded px-1 py-0.5 text-[10px] tracking-wide uppercase">
                            current
                          </span>
                        )}
                        {isDetected && !isCurrent && (
                          <span className="text-muted-foreground bg-muted rounded px-1 py-0.5 text-[10px] tracking-wide uppercase">
                            default
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {isCustom && (
              <div className="border-border/50 border-t p-1">
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-muted-foreground hover:text-foreground hover:bg-muted w-full rounded px-2 py-1.5 text-left text-xs"
                >
                  Reset to default ({detectedCommitId.slice(0, 8)})
                </button>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};
