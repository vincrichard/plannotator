import type {
  AvailableBranches,
  CompareTargetConfig,
  RecentCommit,
  SinceBaseSections,
} from "@plannotator/shared/types";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import type { CodeAnnotation } from "@plannotator/ui/types";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useOnLayoutChange } from "../hooks/use-on-change";
import type { DiffFile } from "../types";
import type {
  ReviewSearchFileGroup,
  ReviewSearchMatch,
} from "../utils/review-search";
import { noop, instanceOrNull, hasText } from "../utils/values";
import { BaseBranchPicker } from "./base-branch-picker";
import {
  ViewedControl,
  ChangeTypeLetter,
  StageControl,
  AnnotationBadge,
  QuestionBadge,
  DiffCounts,
  CommittedDot,
  TruncatedPath,
} from "./file-row-bits";
import { SearchFileGroup } from "./file-tree";
import { PanelControlsRow, PanelSearchField } from "./panel-chrome";
import { SemanticDiffRow, CallFlowRow, AllFilesRow } from "./panel-nav-rows";
import { PanelViewToggle } from "./panel-view-toggle";
import { SelectableCard } from "./selectable-card";

/**
 * The three-stack "All changes" (since-base) panel — the default view of a code review.
 *
 * One composite diff (merge-base → working tree + untracked) grouped by
 * lifecycle state: Committed (viewport-adaptive), Changes (staged first),
 * Untracked. Rows share the tree view's exact anatomy (file-tree-item class,
 * circle viewed control, +/- counts, A/D/R letters) so switching views never
 * changes the visual language.
 */

type SectionGroup = "committed" | "changes" | "untracked";

interface SectionItem {
  file: DiffFile;
  index: number;
  group: SectionGroup;
  staged: boolean;
}

interface SectionsPanelProps {
  files: DiffFile[];
  sections: SinceBaseSections;
  width?: number | undefined;
  activeFileIndex: number;
  /** File currently visible while scrolling the all-files surface — soft
   * highlight (same treatment as the tree view). */
  scrollHighlightIndex?: number | undefined;
  onSelectFile: (index: number) => void;
  onDoubleClickFile?: ((index: number) => void) | undefined;
  /** j/k/arrows/Home/End file navigation (disabled while modals are open). */
  enableKeyboardNav?: boolean | undefined;
  annotations: CodeAnnotation[];
  viewedFiles: Set<string>;
  onToggleViewed?: ((filePath: string) => void) | undefined;
  hideViewedFiles?: boolean | undefined;
  onToggleHideViewed?: (() => void) | undefined;
  showViewedControls?: boolean | undefined;
  onToggleShowViewedControls?: (() => void) | undefined;
  /** EFFECTIVE staged set from useGitAdd (sidecar + session overrides).
   *  REQUIRED and the ONLY staging source surfaces may render from — the
   *  sidecar's own `staged` flag is a snapshot and must never be ORed in. */
  stagedFiles: Set<string>;
  stagingFile?: string | null | undefined;
  canStage?: boolean | undefined;
  onStageFile?: ((filePath: string) => void) | undefined;
  showStageControls?: boolean | undefined;
  onToggleShowStageControls?: (() => void) | undefined;
  autoViewed?: boolean | undefined;
  onToggleAutoViewed?: (() => void) | undefined;
  isLoadingDiff?: boolean | undefined;
  /** Base picker ("vs origin/main" affordance). */
  availableBranches?: AvailableBranches | undefined;
  selectedBase?: string | undefined;
  detectedBase?: string | undefined;
  onSelectBase?: ((branch: string) => void) | undefined;
  compareTarget?: CompareTargetConfig | undefined;
  recentCommits?: RecentCommit[] | undefined;
  /** Panel view switcher (Git status / Commits / Tree), same header slot in
   * every view. */
  onSelectPanelView: (view: "sections" | "commits" | "tree") => void;
  /** Offer the Commits segment (git-local sessions only). */
  showCommitsOption?: boolean | undefined;
  /** All files nav row — the review's landing view, listed first. */
  onSelectAllFiles?: (() => void) | undefined;
  isAllFilesActive?: boolean | undefined;
  /** Semantic diff nav row (same as tree view). */
  onSelectSemanticDiff?: (() => void) | undefined;
  isSemanticDiffActive?: boolean | undefined;
  semanticDiffAvailable?: boolean | undefined;
  onSelectCallFlow?: (() => void) | undefined;
  isCallFlowActive?: boolean | undefined;
  callFlowEnabled?: boolean | undefined;
  callFlowCount?: number | undefined;
  callFlowLoading?: boolean | undefined;
  callFlowError?: boolean | undefined;
  /** Footer copy-diffs. */
  onCopyRawDiff?: (() => void) | undefined;
  canCopyRawDiff?: boolean | undefined;
  copyRawDiffStatus?: "idle" | "success" | "error" | undefined;
  /** Diff-content search — same wiring as the tree view. */
  searchQuery?: string | undefined;
  isSearchOpen?: boolean | undefined;
  isSearchPending?: boolean | undefined;
  searchInputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  onOpenSearch?: (() => void) | undefined;
  onSearchChange?: ((value: string) => void) | undefined;
  onSearchClear?: (() => void) | undefined;
  onSearchClose?: (() => void) | undefined;
  searchGroups?: ReviewSearchFileGroup[] | undefined;
  searchMatches?: ReviewSearchMatch[] | undefined;
  activeSearchMatchId?: string | null | undefined;
  onSelectSearchMatch?: ((matchId: string) => void) | undefined;
  onStepSearchMatch?: ((direction: 1 | -1) => void) | undefined;
}

const isTextInput = (origin: HTMLElement | null) =>
  origin !== null &&
  (origin.tagName === "INPUT" ||
    origin.tagName === "TEXTAREA" ||
    origin.isContentEditable);
const MIN_COMMITTED_ROWS = 3;
/** Fallback row height for the first measurement pass only. */
const FALLBACK_ROW_HEIGHT = 25;

const SECTION_META: Record<SectionGroup, { label: string }> = {
  committed: { label: "Committed" },
  changes: { label: "Changes" },
  untracked: { label: "Untracked" },
};

const SectionRow: React.FC<{
  item: SectionItem;
  isActive: boolean;
  isScrollActive: boolean;
  isViewed: boolean;
  annotationCount: number;
  onSelect: () => void;
  onDoubleClick?: (() => void) | undefined;
  onToggleViewed?: (() => void) | undefined;
  showViewedControl: boolean;
  showStageButton: boolean;
  showStageControl: boolean;
  /** Reserve the 16px stage slot even when this row can't stage (committed
   * rows) so the view/add/count columns align across all sections. */
  reserveStageSlot: boolean;
  isStaged: boolean;
  isStaging: boolean;
  onStage?: (() => void) | undefined;
}> = ({
  item,
  isActive,
  isScrollActive,
  isViewed,
  annotationCount,
  onSelect,
  onDoubleClick,
  onToggleViewed,
  showViewedControl,
  showStageButton,
  showStageControl,
  reserveStageSlot,
  isStaged,
  isStaging,
  onStage,
}) => {
  const { file } = item;

  // Same row anatomy as FileTreeNode's file rows — the file-tree-item class
  // and its .active/.has-annotations states come from theme.css, so the two
  // panel views share one visual language. The .staged class (green row tint)
  // is deliberately NOT applied here: green reads as "committed", and staged
  // is its own state — the primary-colored dot + top-of-section sort carry it.
  return (
    <SelectableCard
      actionLabel={file.path}
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
      className={`file-tree-item group w-full text-left ${(() => {
        if (isActive) {
          return "active";
        }

        if (isScrollActive) {
          return "scroll-active";
        }

        return "";
      })()} ${annotationCount > 0 ? "has-annotations" : ""}`}
      style={{ paddingLeft: 8 }}
      title={file.path}
    >
      {/* Leading rail: [view][add][letter] then path. View reveals on hover
          or when the row is active; add (stage) and the change-type letter
          are always shown. Fixed-width slots keep the rail aligned. Path
          inherits the row font; only the letter/counts are the small size. */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {showViewedControl && (
          <ViewedControl
            isViewed={isViewed}
            onToggle={onToggleViewed}
            forceVisible={isActive}
          />
        )}
        {showStageControl &&
          (() => {
            if (showStageButton || isStaged) {
              return (
                <StageControl
                  isStaged={isStaged}
                  isStaging={isStaging}
                  onStage={onStage}
                />
              );
            }

            if (item.group === "committed") {
              return <CommittedDot />;
            }

            if (reserveStageSlot) {
              return (
                <span className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
              );
            }

            return null;
          })()}
        <ChangeTypeLetter
          status={file.status}
          {...(file.oldPath === undefined ? {} : { oldPath: file.oldPath })}
          untracked={item.group === "untracked"}
        />
        <TruncatedPath path={file.path} />
        <AnnotationBadge count={annotationCount} />
        <QuestionBadge filePath={file.path} />
      </div>
      <DiffCounts additions={file.additions} deletions={file.deletions} />
    </SelectableCard>
  );
};

const emptySearchMatches: never[] = [];
const emptySearchGroups: never[] = [];
export const SectionsPanel: React.FC<SectionsPanelProps> = ({
  files,
  sections,
  width,
  activeFileIndex,
  scrollHighlightIndex,
  onSelectFile,
  onDoubleClickFile,
  enableKeyboardNav,
  annotations,
  viewedFiles,
  onToggleViewed,
  hideViewedFiles,
  onToggleHideViewed,
  showViewedControls = true,
  onToggleShowViewedControls,
  stagedFiles,
  stagingFile,
  canStage,
  onStageFile,
  showStageControls = true,
  onToggleShowStageControls,
  autoViewed,
  onToggleAutoViewed,
  isLoadingDiff,
  availableBranches,
  selectedBase,
  detectedBase,
  onSelectBase,
  compareTarget,
  recentCommits,
  onSelectPanelView,
  showCommitsOption,
  onSelectAllFiles,
  isAllFilesActive,
  onSelectSemanticDiff,
  isSemanticDiffActive,
  semanticDiffAvailable,
  onSelectCallFlow,
  isCallFlowActive,
  callFlowEnabled,
  callFlowCount,
  callFlowLoading,
  callFlowError,
  onCopyRawDiff,
  canCopyRawDiff,
  copyRawDiffStatus = "idle",
  searchQuery = "",
  isSearchOpen = false,
  isSearchPending,
  searchInputRef,
  onOpenSearch,
  onSearchChange,
  onSearchClear,
  onSearchClose,
  searchGroups = emptySearchGroups,
  searchMatches = emptySearchMatches,
  activeSearchMatchId,
  onSelectSearchMatch,
  onStepSearchMatch,
}) => {
  const [collapsed, setCollapsed] = useState<Set<SectionGroup>>(new Set());
  const [committedExpanded, setCommittedExpanded] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);
  const isSearchVisible =
    !!onSearchChange && (isSearchOpen || !!searchQuery.trim());

  const items = useMemo<Record<SectionGroup, SectionItem[]>>(() => {
    const grouped: Record<SectionGroup, SectionItem[]> = {
      committed: [],
      changes: [],
      untracked: [],
    };
    for (const [index, file] of files.entries()) {
      if (
        hideViewedFiles === true &&
        viewedFiles.has(file.path) &&
        index !== activeFileIndex
      ) {
        continue;
      }
      const entry = sections.files[file.path];
      // A file in the composite patch with no status entry has a clean
      // working tree — it is committed branch work.
      let group: SectionGroup = entry?.group ?? "committed";
      // stagedFiles is the EFFECTIVE set (sidecar + session overrides) — the
      // sidecar's own flag must not be ORed back in, or a file unstaged this
      // session would keep its stale staged dot until the next refresh.
      const staged = stagedFiles.has(file.path);
      // Staging an untracked file makes it tracked+staged in git, but the
      // sidecar snapshot still says untracked until the next diff refresh —
      // anticipate the server and show it under Changes now. Unstaging drops
      // it from the effective set, which falls back to the sidecar group.
      if (group === "untracked" && staged) {
        group = "changes";
      }
      // Mirror image: a file that was ALREADY staged when the sidecar was
      // computed (entry.staged — the snapshot flag, deliberately used here
      // to detect "was pre-staged") and is an ADD becomes untracked again
      // when the session unstages it. Staged modifications correctly stay
      // in Changes; staged renames are a refresh-heals edge.
      else if (
        group === "changes" &&
        (entry?.staged ?? false) &&
        !staged &&
        file.status === "added"
      ) {
        group = "untracked";
      }
      grouped[group].push({ file, index, group, staged });
    }
    // Staged work floats to the top of Changes.
    grouped.changes.sort((a, b) => Number(b.staged) - Number(a.staged));
    return grouped;
  }, [
    files,
    sections,
    hideViewedFiles,
    viewedFiles,
    activeFileIndex,
    stagedFiles,
  ]);

  const annotationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of annotations) {
      counts.set(a.filePath, (counts.get(a.filePath) ?? 0) + 1);
    }
    return counts;
  }, [annotations]);

  // --- Committed sizing: measured, not guessed -------------------------------
  // Contract: Changes + Untracked always render fully; Committed gets exactly
  // the leftover viewport, floor MIN_COMMITTED_ROWS. Instead of estimating
  // chrome with constants (which is wrong on every viewport but the one it was
  // tuned on), measure the real layout:
  //   budget    = scrollport height (chrome above/below is outside it)
  //   otherH    = rendered content height MINUS the committed block
  //   rowH      = a real committed row's rendered height
  //   fit       = (budget − otherH [− expander row]) / rowH
  // `otherH` excludes the committed block, so changing the visible count does
  // not change the inputs — the computation settles in a single pass.
  const scrollportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const committedBlockRef = useRef<HTMLDivElement | null>(null);
  const [measuredFit, setMeasuredFit] = useState(MIN_COMMITTED_ROWS);

  const committedTotal = items.committed.length;
  const committedVisibleCount =
    committedExpanded || committedTotal <= MIN_COMMITTED_ROWS
      ? committedTotal
      : Math.max(MIN_COMMITTED_ROWS, Math.min(measuredFit, committedTotal));

  const remeasureCommittedFit = useCallback(() => {
    const scrollport = scrollportRef.current;
    const content = contentRef.current;
    const committedBlock = committedBlockRef.current;
    // Only measure when the committed block is actually rendered. While search
    // results replace the sections (or Committed is collapsed / empty) the
    // block is null, and measuring `content − 0` against unrelated content
    // would yield a nonsensical (negative) fit; keep the last good value.
    if (!scrollport || !content || !committedBlock) {
      return;
    }
    const committedH = committedBlock.offsetHeight;
    const rowEl = committedBlock?.querySelector(".file-tree-item");
    const rowH =
      rowEl instanceof HTMLElement && rowEl.offsetHeight > 0
        ? rowEl.offsetHeight
        : FALLBACK_ROW_HEIGHT;
    const otherH = content.offsetHeight - committedH;
    const budget = scrollport.clientHeight - otherH;
    const fitAll = Math.floor(budget / rowH);
    // When truncating, one row of budget goes to the "N more files" expander.
    const next =
      fitAll >= committedTotal
        ? committedTotal
        : Math.floor((budget - rowH) / rowH);
    setMeasuredFit((prev) => (prev === next ? prev : next));
  }, [committedTotal]);

  useOnLayoutChange(
    useMemo(
      () => [
        remeasureCommittedFit,
        items,
        collapsed,
        committedExpanded,
        isSearchVisible,
        searchQuery,
      ],
      [
        remeasureCommittedFit,
        items,
        collapsed,
        committedExpanded,
        isSearchVisible,
        searchQuery,
      ]
    ),
    () => {
      remeasureCommittedFit();
    }
  );

  useEffect(() => {
    const el = scrollportRef.current;
    if (!el) {
      return noop;
    }
    const observer = new ResizeObserver(() => {
      remeasureCommittedFit();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [remeasureCommittedFit]);

  // "N added" mirrors the rows' staged dots. stagedFiles is the EFFECTIVE
  // set (sidecar + session overrides), so its size IS the count — unioning
  // the sidecar back in would resurrect files unstaged this session.
  const stagedCount = stagedFiles.size;

  // Keyboard file navigation (j/k/arrows/Home/End) over the panel's VISIBLE
  // rows in render order. The tree view had this via FileTree; the sections
  // view replaces FileTree, so without this the default view had no file-nav
  // keys even though the help modal advertises them.
  const visualOrder = useMemo(() => {
    const order: number[] = [];
    if (!collapsed.has("committed")) {
      for (const it of items.committed.slice(0, committedVisibleCount)) {
        order.push(it.index);
      }
    }
    if (!collapsed.has("changes")) {
      for (const it of items.changes) {
        order.push(it.index);
      }
    }
    if (!collapsed.has("untracked")) {
      for (const it of items.untracked) {
        order.push(it.index);
      }
    }
    return order;
  }, [items, committedVisibleCount, collapsed]);

  useEffect(() => {
    if (enableKeyboardNav === false) {
      return noop;
    }
    const handler = (e: KeyboardEvent) => {
      if (searchQuery.trim()) {
        return;
        // search results own the panel
      }
      // composedPath()[0] pierces shadow DOM (same guard as AllFilesCodeView):
      // window-level e.target retargets to the shadow HOST, so keystrokes in
      // the Pierre editor's contenteditable (edit sessions) would otherwise
      // read as non-editable and Home/End/arrows would switch files mid-edit.
      const resolveOrigin = () =>
        instanceOrNull(e.composedPath?.()[0] ?? e.target, HTMLElement);
      const origin = resolveOrigin();
      if (isTextInput(origin)) {
        return;
      }
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        // Base UI popups carry ARIA roles directly (Menu.Popup role="menu",
        // Popover.Popup role="dialog") — no wrapper attribute needed.
        active.closest('[role="menu"], [role="dialog"], [role="listbox"]')
      ) {
        return;
      }
      if (visualOrder.length === 0) {
        return;
      }
      const navKey = ["j", "k", "ArrowDown", "ArrowUp", "Home", "End"].includes(
        e.key
      );
      // Clear focus from a previously-clicked row so its focus ring doesn't
      // linger on the wrong file while keyboard nav moves the active highlight.
      if (navKey && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      const pos = visualOrder.indexOf(activeFileIndex);
      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const targetIndex =
          visualOrder[
            (() => {
              if (pos < visualOrder.length - 1) {
                return pos + 1;
              }

              if (pos === -1) {
                return 0;
              }

              return pos;
            })()
          ];
        if (targetIndex !== undefined) {
          onSelectFile(targetIndex);
        }
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        const targetIndex = visualOrder[pos > 0 ? pos - 1 : 0];
        if (targetIndex !== undefined) {
          onSelectFile(targetIndex);
        }
      } else if (e.key === "Home") {
        e.preventDefault();
        const [targetIndex] = visualOrder;
        if (targetIndex !== undefined) {
          onSelectFile(targetIndex);
        }
      } else if (e.key === "End") {
        e.preventDefault();
        const targetIndex = visualOrder.at(-1);
        if (targetIndex !== undefined) {
          onSelectFile(targetIndex);
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
    };
  }, [
    enableKeyboardNav,
    visualOrder,
    activeFileIndex,
    onSelectFile,
    searchQuery,
  ]);

  const toggleSection = useCallback((group: SectionGroup) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(group)) {
        next.delete(group);
      } else {
        next.add(group);
      }
      return next;
    });
  }, []);

  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);

  const renderRows = (list: SectionItem[]) =>
    list.map((item) => (
      <SectionRow
        key={item.index}
        item={item}
        isActive={item.index === activeFileIndex}
        isScrollActive={
          item.index !== activeFileIndex &&
          scrollHighlightIndex !== null &&
          scrollHighlightIndex !== undefined &&
          item.index === scrollHighlightIndex
        }
        isViewed={viewedFiles.has(item.file.path)}
        annotationCount={annotationCounts.get(item.file.path) ?? 0}
        onSelect={() => {
          onSelectFile(item.index);
        }}
        onDoubleClick={
          onDoubleClickFile
            ? () => {
                onDoubleClickFile(item.index);
              }
            : undefined
        }
        onToggleViewed={
          onToggleViewed
            ? () => {
                onToggleViewed(item.file.path);
              }
            : undefined
        }
        showViewedControl={showViewedControls}
        showStageButton={
          !(canStage !== true) && !!onStageFile && item.group !== "committed"
        }
        showStageControl={showStageControls}
        reserveStageSlot={
          showStageControls && !(canStage !== true) && !!onStageFile
        }
        isStaged={item.staged}
        isStaging={stagingFile === item.file.path}
        onStage={
          onStageFile
            ? () => {
                onStageFile(item.file.path);
              }
            : undefined
        }
      />
    ));

  const sectionHeader = (group: SectionGroup) => (
    <button
      type="button"
      onClick={() => {
        toggleSection(group);
      }}
      className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1.5 px-2 py-1.5 transition-colors"
    >
      <svg
        className={`h-2.5 w-2.5 transition-transform ${collapsed.has(group) ? "-rotate-90" : ""}`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
      </svg>
      <span className="text-[11px] font-medium">
        {SECTION_META[group].label}
      </span>
    </button>
  );

  const panelControls = (
    <PanelControlsRow
      stagedCount={stagedCount}
      isSearchVisible={isSearchVisible}
      onOpenSearch={onOpenSearch}
      onToggleHideViewed={onToggleHideViewed}
      hideViewedFiles={hideViewedFiles}
      viewedCount={viewedFiles.size}
      totalCount={files.length}
      onCopyRawDiff={onCopyRawDiff}
      canCopyRawDiff={canCopyRawDiff}
      copyRawDiffStatus={copyRawDiffStatus}
      showViewedControls={showViewedControls}
      onToggleShowViewedControls={onToggleShowViewedControls}
      showStageControls={showStageControls}
      onToggleShowStageControls={onToggleShowStageControls}
      autoViewed={autoViewed}
      onToggleAutoViewed={onToggleAutoViewed}
    />
  );

  const searchField = isSearchVisible ? (
    <PanelSearchField
      inputRef={searchInputRef}
      query={searchQuery}
      resultCount={searchMatches.length}
      isPending={Boolean(isSearchPending)}
      onChange={(value) => {
        onSearchChange?.(value);
      }}
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === "f"
        ) {
          event.preventDefault();
          return;
        }
        if (
          event.key === "Enter" &&
          searchMatches.length > 0 &&
          isSearchPending !== true
        ) {
          event.preventDefault();
          onStepSearchMatch?.(event.shiftKey ? -1 : 1);
        }
        if (event.key === "Escape") {
          event.preventDefault();
          if (searchQuery) {
            onSearchClear?.();
          } else {
            onSearchClose?.();
            event.currentTarget.blur();
          }
        }
      }}
      onClear={onSearchClear}
      onClose={onSearchClose}
    />
  ) : null;

  const renderPanelViewToggle = () => (
    <aside
      ref={asideRef}
      className="border-border/50 bg-card/30 flex flex-shrink-0 flex-col overflow-hidden border-r"
      style={{ width: width ?? 256 }}
    >
      {/* Header — the view toggle owns the entire top row (full width);
          identical layout to the tree view so nothing moves between views.
          The controls that used to share it render as PanelControlsRow below
          the All files entry. */}
      <div
        className="border-border/50 flex flex-shrink-0 items-center border-b px-3"
        style={{ height: "var(--panel-header-h)" }}
      >
        <PanelViewToggle
          view="sections"
          onSelect={onSelectPanelView}
          showCommits={showCommitsOption}
        />
      </div>

      {/* Baseline row — the ONLY comparison control in this view. The sections
          view IS the since-base comparison; other diff modes live in the tree
          view's dropdown, and the header toggle is the path between them. */}
      {onSelectBase &&
        hasText(selectedBase) &&
        hasText(detectedBase) &&
        availableBranches &&
        compareTarget && (
          <div className="border-border/30 flex flex-shrink-0 items-center gap-2 border-b px-2 py-1.5">
            <span className="text-muted-foreground flex-shrink-0 text-[10px] tracking-wide uppercase">
              vs
            </span>
            <div className="min-w-0 flex-1">
              <BaseBranchPicker
                availableBranches={availableBranches}
                selectedBase={selectedBase}
                detectedBase={detectedBase}
                onSelectBase={onSelectBase}
                disabled={isLoadingDiff}
                copy={compareTarget.picker}
                recentCommits={recentCommits}
              />
            </div>
          </div>
        )}

      {/* Sections (or search results — same swap the tree view does) */}
      <div ref={scrollportRef} className="min-h-0 flex-1">
        <OverlayScrollArea className="h-full">
          <div ref={contentRef} className="px-1 py-1">
            {/* Nav rows — shared with the tree view, same order. */}
            {callFlowEnabled === true && onSelectCallFlow && (
              <CallFlowRow
                active={isCallFlowActive ?? false}
                onClick={onSelectCallFlow}
                count={callFlowCount}
                loading={callFlowLoading}
                error={callFlowError}
              />
            )}
            {semanticDiffAvailable === true && onSelectSemanticDiff && (
              <SemanticDiffRow
                active={isSemanticDiffActive ?? false}
                onClick={onSelectSemanticDiff}
              />
            )}
            {onSelectAllFiles && (
              <AllFilesRow
                active={isAllFilesActive ?? false}
                onClick={onSelectAllFiles}
                additions={totalAdditions}
                deletions={totalDeletions}
              />
            )}
            {panelControls}
            {searchField}

            {(() => {
              if (searchQuery.trim()) {
                const renderSearchResults = () =>
                  searchGroups.length > 0 ? (
                    searchGroups.map((group) => (
                      <SearchFileGroup
                        key={group.filePath}
                        group={group}
                        searchQuery={searchQuery}
                        activeSearchMatchId={activeSearchMatchId ?? null}
                        onSelectMatch={onSelectSearchMatch}
                      />
                    ))
                  ) : (
                    <div className="text-muted-foreground/50 py-6 text-center text-xs">
                      No matches found
                    </div>
                  );
                return isSearchPending === true ? (
                  <div className="text-muted-foreground/50 py-6 text-center text-xs">
                    Searching…
                  </div>
                ) : (
                  renderSearchResults()
                );
              }

              return (
                <>
                  {/* Committed — viewport-adaptive (measured; see remeasureCommittedFit) */}
                  {items.committed.length > 0 && (
                    <div className="mb-1">
                      {sectionHeader("committed")}
                      {!collapsed.has("committed") && (
                        <div ref={committedBlockRef}>
                          {renderRows(
                            items.committed.slice(0, committedVisibleCount)
                          )}
                          {committedVisibleCount < items.committed.length && (
                            <button
                              type="button"
                              onClick={() => {
                                setCommittedExpanded(true);
                              }}
                              className="text-primary/80 decoration-primary/40 hover:text-primary hover:decoration-primary w-full px-2 py-1 text-left text-[11px] underline underline-offset-2 transition-colors"
                            >
                              {items.committed.length - committedVisibleCount}{" "}
                              more files
                            </button>
                          )}
                          {committedExpanded &&
                            items.committed.length > MIN_COMMITTED_ROWS && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCommittedExpanded(false);
                                }}
                                className="text-primary/80 decoration-primary/40 hover:text-primary hover:decoration-primary w-full px-2 py-1 text-left text-[11px] underline underline-offset-2 transition-colors"
                              >
                                Show fewer
                              </button>
                            )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Changes — always fully rendered, staged first */}
                  <div className="mb-1">
                    {sectionHeader("changes")}
                    {!collapsed.has("changes") &&
                      (items.changes.length > 0 ? (
                        renderRows(items.changes)
                      ) : (
                        <div className="text-muted-foreground/50 px-2 py-1 text-[11px]">
                          No working-tree changes
                        </div>
                      ))}
                  </div>

                  {/* Untracked — always fully rendered */}
                  {items.untracked.length > 0 && (
                    <div className="mb-1">
                      {sectionHeader("untracked")}
                      {!collapsed.has("untracked") &&
                        renderRows(items.untracked)}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </OverlayScrollArea>
      </div>
    </aside>
  );
  return renderPanelViewToggle();
};
