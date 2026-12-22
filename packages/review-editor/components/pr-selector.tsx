import type { PRListItem } from "@plannotator/shared/pr-types";
import { PullRequestIcon } from "@plannotator/ui/components/pull-request-icon";
import { SearchableSelect } from "@plannotator/ui/components/searchable-select";
import { getItem, setItem } from "@plannotator/ui/utils/storage";
import React, { useState, useCallback, useMemo } from "react";

import { useOnChange } from "../hooks/use-on-change";
import { readObject } from "../utils/api-responses";
import { consume } from "../utils/values";

type PRItem = PRListItem;

const stateColors: Record<PRItem["state"], string> = {
  open: "text-success",
  merged: "text-annotation-comment",
  closed: "text-muted-foreground/60",
};

const stateLabels: Record<PRItem["state"], string> = {
  open: "Open",
  merged: "Merged",
  closed: "Closed",
};

interface PRSelectorProps {
  mrNumberLabel: string;
  prTitle: string;
  currentNumber: number;
  onSelect: (url: string) => void;
  disabled?: boolean;
}

const HIDE_MERGED_PR_KEY = "plannotator-pr-list-hide-merged";

export const PRSelector = ({
  mrNumberLabel,
  prTitle,
  currentNumber,
  onSelect,
  disabled,
}: PRSelectorProps) => {
  const [prs, setPrs] = useState<PRItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(false);
  const [hideMerged, setHideMerged] = useState(
    () => getItem(HIDE_MERGED_PR_KEY) === "true"
  );

  const selectedId = String(currentNumber);

  const visiblePrs = useMemo(
    () => (hideMerged ? prs.filter((pr) => pr.state === "open") : prs),
    [prs, hideMerged]
  );

  const openCount = useMemo(
    () => prs.filter((pr) => pr.state === "open").length,
    [prs]
  );
  const mergedCount = useMemo(
    () => prs.filter((pr) => pr.state !== "open").length,
    [prs]
  );

  const toggleHideMerged = () => {
    const next = !hideMerged;
    setHideMerged(next);
    setItem(HIDE_MERGED_PR_KEY, String(next));
  };

  useOnChange(currentNumber, () => {
    setPrs([]);
    setFetched(false);
  });

  const handleOpen = useCallback(
    (open: boolean) => {
      if (open && !fetched) {
        setLoading(true);
        void consume(
          fetch("/api/pr-list").then(async (res) => {
            if (!res.ok) {
              throw new Error("Failed to fetch");
            }
            return await readObject(res);
          }),
          (data: { prs?: PRItem[] }) => {
            setPrs(data.prs ?? []);
            setFetched(true);
          }
        )
          .catch(() => {
            setPrs([]);
          })
          .finally(() => {
            setLoading(false);
          });
      }
    },
    [fetched]
  );

  return (
    <SearchableSelect
      items={visiblePrs}
      selectedId={selectedId}
      onSelect={(item) => {
        if (item.number !== currentNumber) {
          onSelect(item.url);
        }
      }}
      filterFn={(item, q) => {
        const lower = q.toLowerCase();
        return (
          item.title.toLowerCase().includes(lower) ||
          String(item.number).includes(lower) ||
          item.author.toLowerCase().includes(lower)
        );
      }}
      placeholder="Search pull requests..."
      emptyMessage={loading ? "Loading..." : "No pull requests found"}
      align="start"
      width="w-[min(20rem,calc(100vw-1rem))]"
      onOpenChange={handleOpen}
      headerContent={
        mergedCount > 0 ? (
          <div className="border-border/50 flex items-center justify-between border-b px-3 py-1.5">
            <span className="text-muted-foreground/60 text-[10px]">
              {hideMerged
                ? `${openCount} open · ${mergedCount} hidden`
                : `${openCount} open, ${prs.length} total`}
            </span>
            <button
              data-pn-touch-target
              type="button"
              onClick={toggleHideMerged}
              title={hideMerged ? "Show merged PRs" : "Hide merged PRs"}
              className={`cc-blocking-toggle ${hideMerged ? "is-on" : ""}`}
              style={{ borderLeft: "none", marginLeft: 0 }}
            >
              <span className="cc-toggle-track">
                <span className="cc-toggle-thumb" />
              </span>
              <span>Hide merged</span>
            </button>
          </div>
        ) : undefined
      }
      renderTrigger={({ open }) => (
        <button
          data-pn-touch-target
          type="button"
          disabled={disabled}
          className="text-annotation-comment/80 hover:text-annotation-comment hover:bg-muted/20 -mx-1 inline-flex h-7 max-w-[340px] items-center gap-1 truncate rounded px-1 text-xs transition-colors disabled:cursor-wait disabled:opacity-60"
          title={prTitle}
        >
          <PullRequestIcon className="h-3 w-3 flex-shrink-0" />
          <span className="font-mono whitespace-nowrap">{mrNumberLabel}</span>
          <span className="hidden truncate lg:inline">{prTitle}</span>
          <svg
            className={`text-muted-foreground/30 h-2.5 w-2.5 flex-shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M19 9l-7 7-7-7"
            />
          </svg>
        </button>
      )}
      renderItem={(item, { isSelected }) => (
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2">
            <span
              className={`font-mono ${isSelected ? "text-foreground font-medium" : "text-foreground/80"}`}
            >
              #{item.number}
            </span>
            <span className={`text-[10px] ${stateColors[item.state]}`}>
              {stateLabels[item.state]}
            </span>
          </div>
          <div className="text-muted-foreground/60 flex items-center gap-1.5">
            <span className="truncate">{item.title}</span>
            <span className="flex-shrink-0">@{item.author}</span>
          </div>
        </div>
      )}
    />
  );
};
