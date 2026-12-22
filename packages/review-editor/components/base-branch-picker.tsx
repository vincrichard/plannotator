import { Popover } from "@base-ui/react/popover";
import type {
  AvailableBranches,
  CompareTargetPickerCopy,
  RecentCommit,
} from "@plannotator/shared/types";
import React, { useMemo, useRef, useState } from "react";

import { useOnChange } from "../hooks/use-on-change";

interface BaseBranchPickerProps {
  availableBranches: AvailableBranches;
  selectedBase: string;
  detectedBase: string;
  onSelectBase: (branch: string) => void;
  disabled?: boolean | undefined;
  copy: CompareTargetPickerCopy;
  /** HEAD ancestry from GitContext.recentCommits — enables picking a commit as the baseline (#709). */
  recentCommits?: RecentCommit[] | undefined;
}

type Tab = "branches" | "commits";

// SHA or `HEAD~N` / `HEAD^N` patterns — the picker treats any matching query as
// a usable commit-ish even if it isn't in `recentCommits`. We require ≥ 4 hex
// chars for SHAs to avoid offering "abc" (which is more likely a branch name).
const SHA_PATTERN = /^[0-9a-f]{4,40}$/iu;
const HEAD_REL_PATTERN = /^HEAD(?:[~^]\d+)?$/iu;

const isCommitishQuery = (q: string): boolean =>
  SHA_PATTERN.test(q) || HEAD_REL_PATTERN.test(q);

const looksLikeSha = (ref: string): boolean => /^[0-9a-f]{7,}$/iu.test(ref);

/** Short, human-friendly label for the trigger chip. */
const chipLabel = (base: string): string =>
  looksLikeSha(base) ? base.slice(0, 7) : base;

export const BaseBranchPicker: React.FC<BaseBranchPickerProps> = ({
  availableBranches,
  selectedBase,
  detectedBase,
  onSelectBase,
  disabled,
  copy,
  recentCommits,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("branches");
  const searchRef = useRef<HTMLInputElement>(null);

  const { local, remote } = availableBranches;
  const commits = useMemo(() => recentCommits ?? [], [recentCommits]);
  const hasCommits = commits.length > 0;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return { local, remote, commits };
    }
    return {
      local: local.filter((b) => b.toLowerCase().includes(q)),
      remote: remote.filter((b) => b.toLowerCase().includes(q)),
      commits: commits.filter(
        (c) =>
          c.shortSha.toLowerCase().includes(q) ||
          c.sha.toLowerCase().startsWith(q) ||
          c.subject.toLowerCase().includes(q)
      ),
    };
  }, [local, remote, commits, query]);

  // Smart-search: if the typed query looks like a SHA or HEAD~N and isn't
  // already an exact match in any group, offer to use it verbatim. Powers the
  // "manual commit hash entry" leg of #709 without adding a separate input.
  const trimmedQuery = query.trim();
  const showUseAsBase =
    trimmedQuery.length > 0 &&
    isCommitishQuery(trimmedQuery) &&
    !filtered.local.includes(trimmedQuery) &&
    !filtered.remote.includes(trimmedQuery) &&
    !filtered.commits.some(
      (c) => c.sha === trimmedQuery || c.shortSha === trimmedQuery
    );

  // Auto-focus the Commits tab when the user types a SHA-like query — otherwise
  // they'd land on Branches (empty for hex queries) and miss the commit list.
  useOnChange(
    useMemo(() => [trimmedQuery, hasCommits], [trimmedQuery, hasCommits]),
    () => {
      if (hasCommits && trimmedQuery && isCommitishQuery(trimmedQuery)) {
        setTab("commits");
      }
    }
  );

  const handleSelect = (ref: string) => {
    onSelectBase(ref);
    setOpen(false);
    setQuery("");
    setTab("branches");
  };

  const handleReset = () => {
    onSelectBase(detectedBase);
    setOpen(false);
    setQuery("");
    setTab("branches");
  };

  const isCustom = selectedBase !== detectedBase;

  const branchesContent =
    filtered.local.length === 0 && filtered.remote.length === 0 ? (
      <div className="text-muted-foreground px-3 py-2 text-xs">
        {copy.emptyText}
      </div>
    ) : (
      <>
        {filtered.local.length > 0 && (
          <BranchGroup
            title={copy.localGroupLabel}
            branches={filtered.local}
            selectedBase={selectedBase}
            detectedBase={detectedBase}
            onSelect={handleSelect}
          />
        )}
        {filtered.remote.length > 0 && (
          <BranchGroup
            title={copy.remoteGroupLabel}
            branches={filtered.remote}
            selectedBase={selectedBase}
            detectedBase={detectedBase}
            onSelect={handleSelect}
          />
        )}
      </>
    );

  const commitsContent =
    filtered.commits.length === 0 ? (
      <div className="text-muted-foreground px-3 py-2 text-xs">
        No matching commits.
      </div>
    ) : (
      <CommitList
        commits={filtered.commits}
        selectedBase={selectedBase}
        onSelect={handleSelect}
      />
    );

  return (
    <Popover.Root
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) {
          setQuery("");
          setTab("branches");
        }
      }}
    >
      <Popover.Trigger
        render={
          <button
            aria-label={`${copy.triggerTitlePrefix}: ${selectedBase}`}
            type="button"
            disabled={disabled}
            title={`${copy.triggerTitlePrefix}: ${selectedBase}`}
            className={`focus:ring-primary/50 flex w-full items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors focus:ring-1 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
              isCustom
                ? "bg-primary/10 border-primary/30 text-foreground border"
                : "bg-muted text-foreground border border-transparent"
            }`}
          />
        }
      >
        <span className="flex-shrink-0 text-[10px] tracking-wide uppercase opacity-60">
          {copy.triggerLabel}
        </span>
        <span className="flex-1 truncate text-left">
          {chipLabel(selectedBase)}
        </span>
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
            className="bg-popover text-popover-foreground border-border w-80 origin-[var(--transform-origin)] overflow-hidden rounded border shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0"
            initialFocus={() => searchRef.current}
          >
            <div className="border-border/50 border-b p-2">
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
                placeholder={
                  hasCommits
                    ? `${copy.searchPlaceholder} or SHA / HEAD~N`
                    : copy.searchPlaceholder
                }
                onKeyDown={(e) => {
                  // Enter on a SHA-like query commits the manual entry —
                  // matches the "Use … as base" affordance below.
                  if (e.key === "Enter" && showUseAsBase) {
                    e.preventDefault();
                    handleSelect(trimmedQuery);
                  }
                }}
                className="bg-muted text-foreground placeholder:text-muted-foreground focus:ring-primary/50 w-full rounded px-2 py-1.5 text-xs focus:ring-1 focus:outline-none"
              />
            </div>
            {showUseAsBase && (
              <div className="border-border/50 border-b">
                <button
                  type="button"
                  onClick={() => {
                    handleSelect(trimmedQuery);
                  }}
                  className="hover:bg-muted focus:bg-muted text-foreground flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs focus:outline-none"
                >
                  <span className="flex-1 truncate">
                    Use <span className="font-mono">{trimmedQuery}</span> as
                    base
                  </span>
                  <span className="text-muted-foreground bg-muted rounded px-1 py-0.5 text-[10px] tracking-wide uppercase">
                    commit
                  </span>
                </button>
              </div>
            )}
            {hasCommits && (
              <div className="border-border/50 bg-muted/30 flex border-b">
                <TabButton
                  active={tab === "branches"}
                  onClick={() => {
                    setTab("branches");
                  }}
                >
                  Branches
                </TabButton>
                <TabButton
                  active={tab === "commits"}
                  onClick={() => {
                    setTab("commits");
                  }}
                >
                  Commits
                </TabButton>
              </div>
            )}
            <div className="max-h-72 overflow-y-auto py-1">
              {hasCommits && tab === "commits"
                ? commitsContent
                : branchesContent}
            </div>
            {isCustom && (
              <div className="border-border/50 border-t p-1">
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-muted-foreground hover:text-foreground hover:bg-muted w-full rounded px-2 py-1.5 text-left text-xs"
                >
                  Reset to detected ({detectedBase})
                </button>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

interface TabButtonProps {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

const TabButton: React.FC<TabButtonProps> = ({ active, onClick, children }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex-1 px-3 py-1.5 text-xs transition-colors focus:outline-none ${
      active
        ? "bg-popover text-foreground border-primary -mb-px border-b-2 font-medium"
        : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
    }`}
  >
    {children}
  </button>
);

interface BranchGroupProps {
  title: string;
  branches: string[];
  selectedBase: string;
  detectedBase: string;
  onSelect: (branch: string) => void;
}

const BranchGroup: React.FC<BranchGroupProps> = ({
  title,
  branches,
  selectedBase,
  detectedBase,
  onSelect,
}) => (
  <div className="py-1">
    <div className="text-muted-foreground px-3 pb-1 text-[10px] tracking-wide uppercase">
      {title}
    </div>
    {branches.map((branch) => {
      const isSelected = branch === selectedBase;
      const isDetected = branch === detectedBase;
      return (
        <button
          key={branch}
          type="button"
          onClick={() => {
            onSelect(branch);
          }}
          className={`hover:bg-muted focus:bg-muted flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs focus:outline-none ${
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
          <span className="flex-1 truncate">{branch}</span>
          {isDetected && (
            <span className="text-muted-foreground bg-muted rounded px-1 py-0.5 text-[10px] tracking-wide uppercase">
              detected
            </span>
          )}
        </button>
      );
    })}
  </div>
);

interface CommitListProps {
  commits: RecentCommit[];
  selectedBase: string;
  onSelect: (sha: string) => void;
}

const CommitList: React.FC<CommitListProps> = ({
  commits,
  selectedBase,
  onSelect,
}) => (
  <div className="py-1">
    {commits.map((c) => {
      const isSelected = c.sha === selectedBase || c.shortSha === selectedBase;
      return (
        <button
          key={c.sha}
          type="button"
          onClick={() => {
            onSelect(c.sha);
          }}
          title={`${c.sha}\n${c.subject}\n${c.relativeDate} · ${c.author}`}
          className={`hover:bg-muted focus:bg-muted flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs focus:outline-none ${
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
          <span className="text-muted-foreground flex-shrink-0 font-mono">
            {c.shortSha}
          </span>
          <span className="flex-1 truncate">{c.subject}</span>
          <span className="text-muted-foreground flex-shrink-0 text-[10px]">
            {c.relativeDate}
          </span>
        </button>
      );
    })}
  </div>
);
