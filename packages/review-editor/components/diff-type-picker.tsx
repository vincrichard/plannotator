import { Menu } from "@base-ui/react/menu";
import type { DiffOption } from "@plannotator/shared/types";
import { Tooltip } from "@plannotator/ui/components/tooltip";
import React, { useState } from "react";

import { hasText } from "../utils/values";

interface DiffTypePickerProps {
  options: DiffOption[];
  activeDiffType: string;
  onSelect: (diffType: string) => void;
  isLoading?: boolean | undefined;
  hasBasePicker: boolean;
  /** The live active base (picker selection / server echo / --base flag). */
  activeBase?: string | null | undefined;
}

/**
 * Long/full hex SHAs display as their 7-char prefix; branch names, tags, and
 * HEAD~N pass through unchanged (mirrors review-core's displayRef).
 */
const displayRef = (ref: string): string =>
  /^[0-9a-f]{7,}$/iu.test(ref) ? ref.slice(0, 7) : ref;

/**
 * Plain-English explanations shown in a tooltip next to each option.
 * Keep these short — they're hover hints, not docs.
 */
const OPTION_HINTS: Record<string, string> = {
  "since-base":
    "Everything since your branch split from the base — committed, uncommitted, and untracked. What a PR would show if you committed it all and pushed.",
  "local-vs-remote":
    "Your local branch and working tree compared with its remote-tracking branch — committed, uncommitted, and untracked differences from the last fetch.",
  uncommitted: "All your local changes — anything you haven't committed yet.",
  staged: "Only what you've run `git add` on.",
  unstaged: "What `git diff` shows with no arguments.",
  "last-commit": "Just your most recent commit.",
  "workspace-current": "Current local changes in every workspace repo.",
  "workspace-staged": "Staged Git changes in every workspace repo.",
  "workspace-unstaged": "Unstaged Git changes in every workspace repo.",
  "workspace-last":
    "The last committed Git change or previous jj change in every workspace repo.",
  "jj-current": "Changes in the current jj change.",
  "jj-last": "Changes in the previous jj change.",
  "jj-line":
    "Changes in your line of work from the selected bookmark or revision.",
  "jj-evolog":
    "What changed between two evolutions of the current change — shows what you amended.",
  "jj-all":
    "Every tracked file in the current jj workspace, shown as additions.",
  branch:
    "Straight compare against the base branch (picked below). Can show commits that aren't yours if the base has new commits.",
  "merge-base":
    "Only what you've added on top of the base branch (picked below). Same as GitHub's PR view.",
  all: "Every tracked file at HEAD, shown as additions. Unlike Committed, which shows what changed vs a base branch, this shows the entire codebase.",
};

export const DiffTypePicker: React.FC<DiffTypePickerProps> = ({
  options,
  activeDiffType,
  onSelect,
  isLoading,
  hasBasePicker,
  activeBase,
}) => {
  const [open, setOpen] = useState(false);

  // When a base picker is wired up, strip branch names from the
  // base-dependent labels — the branch belongs in the picker.
  const displayLabel = (opt: DiffOption) => {
    if (!hasBasePicker) {
      return opt.label;
    }
    if (opt.id === "merge-base") {
      return "Committed changes (PR view)";
    }
    // getGitContext bakes the since-base label from the DETECTED default at
    // session start; render it from the live active base instead so the
    // dropdown agrees with the adjacent base picker after a base switch or a
    // --base launch.
    if (opt.id === "since-base" && hasText(activeBase)) {
      return `All changes since ${displayRef(activeBase)}`;
    }
    return opt.label;
  };

  const active = options.find((o) => o.id === activeDiffType);
  const activeLabel = active ? displayLabel(active) : "Select diff";

  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger
        aria-label="Choose diff type"
        render={
          <button
            aria-label="Choose diff type"
            type="button"
            disabled={isLoading}
            className="bg-muted text-foreground focus:ring-primary/50 flex w-full items-center gap-1.5 rounded px-2.5 py-1.5 text-xs focus:ring-1 focus:outline-none disabled:cursor-wait disabled:opacity-50"
          />
        }
      >
        <span className="flex-1 truncate text-left">{activeLabel}</span>
        {isLoading === true ? (
          <svg
            className="text-muted-foreground h-3.5 w-3.5 flex-shrink-0 animate-spin"
            fill="none"
            viewBox="0 0 24 24"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
            />
          </svg>
        ) : (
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
        )}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          side="bottom"
          align="start"
          sideOffset={4}
          className="z-50"
        >
          <Menu.Popup className="bg-popover text-popover-foreground border-border min-w-[var(--anchor-width)] origin-[var(--transform-origin)] overflow-hidden rounded border py-1 shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0">
            {options.map((opt) => {
              const hint = OPTION_HINTS[opt.id];
              const isActive = opt.id === activeDiffType;
              return (
                <Menu.Item
                  key={opt.id}
                  onClick={() => {
                    onSelect(opt.id);
                  }}
                  className={`data-[highlighted]:bg-muted mx-1 flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs outline-none ${
                    isActive
                      ? "text-foreground font-medium"
                      : "text-foreground/80"
                  }`}
                >
                  <span className="w-3 flex-shrink-0">
                    {isActive && (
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
                  <span className="flex-1 truncate">{displayLabel(opt)}</span>
                  {hasText(hint) && (
                    <Tooltip
                      content={hint}
                      side="right"
                      delayDuration={200}
                      wide
                    >
                      <span
                        role="presentation"
                        className="text-muted-foreground hover:text-foreground flex-shrink-0"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                        }}
                        onPointerUp={(e) => {
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {/* Heroicons information-circle (outline) */}
                        <svg
                          className="h-3.5 w-3.5"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={1.5}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z"
                          />
                        </svg>
                      </span>
                    </Tooltip>
                  )}
                </Menu.Item>
              );
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};
