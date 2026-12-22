import { Popover } from "@base-ui/react/popover";
import type { WorktreeInfo } from "@plannotator/shared/types";
import React, { useMemo, useRef, useState } from "react";

import { textOr, hasText } from "../utils/values";

interface WorktreePickerProps {
  worktrees: WorktreeInfo[];
  activeWorktreePath: string | null;
  currentBranch?: string | undefined;
  onSelect: (path: string | null) => void;
  disabled?: boolean | undefined;
}

const MAIN_REPO = null;

export const WorktreePicker: React.FC<WorktreePickerProps> = ({
  worktrees,
  activeWorktreePath,
  currentBranch,
  onSelect,
  disabled,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const mainLabel = textOr(currentBranch, "Main repo");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return worktrees;
    }
    return worktrees.filter((wt) => {
      const branch = textOr(wt.branch, "").toLowerCase();
      const path = wt.path.toLowerCase();
      return branch.includes(q) || path.includes(q);
    });
  }, [worktrees, query]);

  const mainMatchesQuery =
    !query.trim() ||
    mainLabel.toLowerCase().includes(query.trim().toLowerCase());

  const handleSelect = (path: string | null) => {
    onSelect(path);
    setOpen(false);
    setQuery("");
  };

  const active = hasText(activeWorktreePath)
    ? worktrees.find((wt) => wt.path === activeWorktreePath)
    : null;
  const activeLabel = active
    ? textOr(active.branch, textOr(active.path.split("/").pop(), "worktree"))
    : mainLabel;
  const isCustom = activeWorktreePath !== null;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) {
          setQuery("");
        }
      }}
    >
      <Popover.Trigger
        render={
          <button
            aria-label={active ? `${activeLabel} — ${active.path}` : mainLabel}
            type="button"
            disabled={disabled}
            title={active ? `${activeLabel} — ${active.path}` : mainLabel}
            className={`focus:ring-primary/50 flex w-full items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors focus:ring-1 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
              isCustom
                ? "bg-primary/10 border-primary/30 text-foreground border"
                : "bg-muted text-foreground border border-transparent"
            }`}
          />
        }
      >
        <span className="flex-1 truncate text-left">{activeLabel}</span>
        {isCustom && (
          <span className="flex-shrink-0 text-[10px] tracking-wide uppercase opacity-60">
            worktree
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
          <Popover.Popup
            className="bg-popover text-popover-foreground border-border w-72 origin-[var(--transform-origin)] overflow-hidden rounded border shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0"
            initialFocus={() =>
              // Only override the default focus when the search input is
              // actually rendered — otherwise arrow keys would bubble out to
              // the file-tree nav. For short worktree lists, returning null
              // falls back to Base UI's default focus (the popup's first
              // tabbable); undefined would mean "do nothing" and leave focus
              // on the trigger.
              searchRef.current
            }
          >
            {worktrees.length > 3 && (
              <div className="border-border/50 border-b p-2">
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                  }}
                  placeholder="Search worktrees…"
                  className="bg-muted text-foreground placeholder:text-muted-foreground focus:ring-primary/50 w-full rounded px-2 py-1.5 text-xs focus:ring-1 focus:outline-none"
                />
              </div>
            )}
            <div className="max-h-72 overflow-y-auto py-1">
              {mainMatchesQuery && (
                <WorktreeRow
                  label={mainLabel}
                  sublabel={null}
                  isSelected={activeWorktreePath === MAIN_REPO}
                  onClick={() => {
                    handleSelect(MAIN_REPO);
                  }}
                />
              )}

              {filtered.length > 0 && (
                <>
                  {mainMatchesQuery && (
                    <div className="bg-border/50 mx-2 my-1 h-px" />
                  )}
                  <div className="text-muted-foreground px-3 pb-1 text-[10px] tracking-wide uppercase">
                    Worktrees
                  </div>
                  {filtered.map((wt) => (
                    <WorktreeRow
                      key={wt.path}
                      label={
                        (hasText(wt.branch)
                          ? wt.branch
                          : (wt.path.split("/").pop() ?? "")) || "worktree"
                      }
                      sublabel={wt.path}
                      isSelected={wt.path === activeWorktreePath}
                      onClick={() => {
                        handleSelect(wt.path);
                      }}
                    />
                  ))}
                </>
              )}

              {!mainMatchesQuery && filtered.length === 0 && (
                <div className="text-muted-foreground px-3 py-2 text-xs">
                  No worktrees match.
                </div>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

interface WorktreeRowProps {
  label: string;
  sublabel: string | null;
  isSelected: boolean;
  onClick: () => void;
}

const WorktreeRow: React.FC<WorktreeRowProps> = ({
  label,
  sublabel,
  isSelected,
  onClick,
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`hover:bg-muted focus:bg-muted mx-1 flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs focus:outline-none ${
      isSelected ? "text-foreground font-medium" : "text-foreground/80"
    }`}
  >
    <span className="w-3 flex-shrink-0">
      {isSelected && (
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
    <div className="min-w-0 flex-1">
      <div className="truncate" title={label}>
        {label}
      </div>
      {hasText(sublabel) && (
        <div
          className="text-muted-foreground truncate text-[10px]"
          title={sublabel}
        >
          {sublabel}
        </div>
      )}
    </div>
  </button>
);
