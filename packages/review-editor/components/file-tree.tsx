import type {
  AvailableBranches,
  CompareTargetConfig,
  DiffOption,
  JjEvoLogEntry,
  RecentCommit,
  SinceBaseSections,
  WorktreeInfo,
} from "@plannotator/shared/types";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { PRPlatformIcon } from "@plannotator/ui/components/pr-platform-icon";
import { useDiffFileTreeExpansion } from "@plannotator/ui/hooks/use-diff-file-tree-expansion";
import type { CodeAnnotation } from "@plannotator/ui/types";
import { Paperclip } from "lucide-react";
import React, { useEffect, useCallback, useState, useMemo } from "react";

import type { DiffFile } from "../types";
import { buildFileTree, getVisualFileOrder } from "../utils/build-file-tree";
import { getReviewSearchSideLabel } from "../utils/review-search";
import type {
  ReviewSearchFileGroup,
  ReviewSearchMatch,
} from "../utils/review-search";
import { instanceOrNull, textOr, hasText } from "../utils/values";
import { BaseBranchPicker } from "./base-branch-picker";
import { DiffTypePicker } from "./diff-type-picker";
import { EvoLogPicker } from "./evo-log-picker";
import { FileTreeNodeItem } from "./file-tree-node";
import { PanelControlsRow, PanelSearchField } from "./panel-chrome";
import {
  SidebarActionRow,
  SemanticDiffRow,
  CallFlowRow,
  AllFilesRow,
} from "./panel-nav-rows";
import { PanelViewToggle } from "./panel-view-toggle";
import type { ReviewPanelView } from "./panel-view-toggle";
import { WorktreePicker } from "./worktree-picker";

interface FileTreeProps {
  /** Markdown files shown rendered, Changes or Read (an eye after the name). */
  markdownPreviewedPaths?: ReadonlySet<string> | undefined;
  files: DiffFile[];
  activeFileIndex: number;
  onSelectFile: (index: number) => void;
  onDoubleClickFile?: ((index: number) => void) | undefined;
  annotations: CodeAnnotation[];
  viewedFiles: Set<string>;
  onToggleViewed?: ((filePath: string) => void) | undefined;
  hideViewedFiles?: boolean | undefined;
  onToggleHideViewed?: (() => void) | undefined;
  showViewedControls?: boolean | undefined;
  onToggleShowViewedControls?: (() => void) | undefined;
  enableKeyboardNav?: boolean | undefined;
  diffOptions?: DiffOption[] | undefined;
  activeDiffType?: string | undefined;
  onSelectDiff?: ((diffType: string) => void) | undefined;
  isLoadingDiff?: boolean | undefined;
  width?: number | undefined;
  worktrees?: WorktreeInfo[] | undefined;
  activeWorktreePath?: string | null | undefined;
  onSelectWorktree?: ((path: string | null) => void) | undefined;
  currentBranch?: string | undefined;
  /** Compare target picker — base branch for Git, bookmark/revision for jj. */
  availableBranches?: AvailableBranches | undefined;
  selectedBase?: string | undefined;
  detectedBase?: string | undefined;
  onSelectBase?: ((branch: string) => void) | undefined;
  compareTarget?: CompareTargetConfig | undefined;
  /** HEAD ancestry for the commit-baseline picker (git only, #709). */
  recentCommits?: RecentCommit[] | undefined;
  /** Evolution log entries for the current jj change (jj-evolog mode only). */
  jjEvologs?: JjEvoLogEntry[] | undefined;
  /** Default evolog commit ID to compare against (second evolog entry). */
  detectedEvoBase?: string | undefined;
  /** EFFECTIVE staged set from useGitAdd (sidecar + session overrides).
   *  REQUIRED and the ONLY staging source surfaces may render from — the
   *  sidecar's own `staged` flag is a snapshot and must never be ORed in. */
  stagedFiles: Set<string>;
  showStageControls?: boolean | undefined;
  onToggleShowStageControls?: (() => void) | undefined;
  autoViewed?: boolean | undefined;
  onToggleAutoViewed?: (() => void) | undefined;
  onCopyRawDiff?: (() => void) | undefined;
  canCopyRawDiff?: boolean | undefined;
  copyRawDiffStatus?: "idle" | "success" | "error" | undefined;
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
  onSelectPROverview?: (() => void) | undefined;
  isPROverviewActive?: boolean | undefined;
  /** PR number label (e.g. "#123") for the PR overview row; omit in non-PR reviews. */
  prOverviewNumber?: string | undefined;
  /** Platform of the PR, for the overview row's icon ("github" when omitted). */
  prOverviewPlatform?: string | undefined;
  /** PR title for the PR overview row. */
  prOverviewTitle?: string | undefined;
  /** Opens the hosted PR/MR attachment gallery; omitted for local reviews. */
  onSelectPRArtifacts?: (() => void) | undefined;
  isPRArtifactsActive?: boolean | undefined;
  prArtifactCount?: number | undefined;
  onSelectSemanticDiff?: (() => void) | undefined;
  isSemanticDiffActive?: boolean | undefined;
  semanticDiffAvailable?: boolean | undefined;
  onSelectCallFlow?: (() => void) | undefined;
  isCallFlowActive?: boolean | undefined;
  callFlowEnabled?: boolean | undefined;
  callFlowCount?: number | undefined;
  callFlowLoading?: boolean | undefined;
  callFlowError?: boolean | undefined;
  onSelectAllFiles?: (() => void) | undefined;
  isAllFilesActive?: boolean | undefined;
  scrollHighlightIndex?: number | undefined;
  /** Absolute repo root for the "Copy full path" context menu item. Null/undefined hides the option (e.g. PR review mode). */
  repoRoot?: string | null | undefined;
  /** Current panel-view selection. The tree also renders as the FALLBACK for a
   * latent 'sections'/'commits' selection the session can't offer, so the
   * toggle must reflect the real selection, not assume 'tree'. */
  panelView?: ReviewPanelView | undefined;
  /** When the since-base sections view is available, renders a nav row back to it. */
  onSwitchToSections?: (() => void) | undefined;
  /** When the commit-history view is available, offers its toggle segment. */
  onSwitchToCommits?: (() => void) | undefined;
  /** Selects the tree view through the app's shared panel-view funnel. */
  onSwitchToTree?: (() => void) | undefined;
  /** Sections sidecar while the since-base diff is displayed as a tree —
   * powers per-row U/staged markers and the stage button. */
  sinceBaseSections?: SinceBaseSections | null | undefined;
  onStageFile?: ((filePath: string) => void) | undefined;
  stagingFile?: string | null | undefined;
}

const emptySearchMatches: never[] = [];
const emptySearchGroups: never[] = [];
const getFileTreeDefaults = ({
  hideViewedFiles = false,
  showViewedControls = true,
  enableKeyboardNav = true,
  showStageControls = true,
  canCopyRawDiff = false,
  copyRawDiffStatus = "idle",
  searchQuery = "",
  isSearchOpen = false,
  searchGroups = emptySearchGroups,
  searchMatches = emptySearchMatches,
  isPROverviewActive = false,
  isPRArtifactsActive = false,
  isSemanticDiffActive = false,
  semanticDiffAvailable = false,
  isCallFlowActive = false,
  callFlowEnabled = false,
}: FileTreeProps) => ({
  hideViewedFiles,
  showViewedControls,
  enableKeyboardNav,
  showStageControls,
  canCopyRawDiff,
  copyRawDiffStatus,
  searchQuery,
  isSearchOpen,
  searchGroups,
  searchMatches,
  isPROverviewActive,
  isPRArtifactsActive,
  isSemanticDiffActive,
  semanticDiffAvailable,
  isCallFlowActive,
  callFlowEnabled,
});

export const FileTree: React.FC<FileTreeProps> = (viewProps) => {
  const {
    markdownPreviewedPaths,
    files,
    activeFileIndex,
    onSelectFile,
    onDoubleClickFile,
    annotations,
    viewedFiles,
    onToggleViewed,
    onToggleHideViewed,
    onToggleShowViewedControls,
    diffOptions,
    activeDiffType,
    onSelectDiff,
    isLoadingDiff,
    width,
    worktrees,
    activeWorktreePath,
    onSelectWorktree,
    currentBranch,
    availableBranches,
    selectedBase,
    detectedBase,
    onSelectBase,
    compareTarget,
    recentCommits,
    jjEvologs,
    detectedEvoBase,
    stagedFiles,
    onToggleShowStageControls,
    autoViewed,
    onToggleAutoViewed,
    onCopyRawDiff,
    isSearchPending,
    searchInputRef,
    onOpenSearch,
    onSearchChange,
    onSearchClear,
    onSearchClose,
    activeSearchMatchId,
    onSelectSearchMatch,
    onStepSearchMatch,
    onSelectPROverview,
    prOverviewNumber,
    prOverviewPlatform,
    prOverviewTitle,
    onSelectPRArtifacts,
    prArtifactCount,
    onSelectSemanticDiff,
    onSelectCallFlow,
    callFlowCount,
    callFlowLoading,
    callFlowError,
    onSelectAllFiles,
    isAllFilesActive = false,
    scrollHighlightIndex,
    repoRoot,
    panelView = "tree",
    onSwitchToSections,
    onSwitchToCommits,
    onSwitchToTree,
    sinceBaseSections,
    onStageFile,
    stagingFile,
  } = viewProps;
  const {
    hideViewedFiles,
    showViewedControls,
    enableKeyboardNav,
    showStageControls,
    canCopyRawDiff,
    copyRawDiffStatus,
    searchQuery,
    isSearchOpen,
    searchGroups,
    searchMatches,
    isPROverviewActive,
    isPRArtifactsActive,
    isSemanticDiffActive,
    semanticDiffAvailable,
    isCallFlowActive,
    callFlowEnabled,
  } = useMemo(() => getFileTreeDefaults(viewProps), [viewProps]);
  const resolveIsSearchVisible = () =>
    !!onSearchChange && (isSearchOpen || !!searchQuery.trim());
  const isSearchVisible = resolveIsSearchVisible();

  const tree = useMemo(() => buildFileTree(files), [files]);

  // Since-base sidecar lookup for per-row lifecycle markers + stage buttons.
  const getSectionEntry = useMemo(
    () =>
      sinceBaseSections
        ? (filePath: string) => sinceBaseSections.files[filePath]
        : undefined,
    [sinceBaseSections]
  );
  const visualOrder = useMemo(() => getVisualFileOrder(tree), [tree]);

  // Keyboard navigation: j/k or arrow keys
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!enableKeyboardNav || e.defaultPrevented) {
        return;
      }

      // Don't interfere with input fields. composedPath()[0] pierces shadow DOM
      // (same guard as AllFilesCodeView): window-level e.target retargets to the
      // shadow HOST, so keystrokes in the Pierre editor's contenteditable (edit
      // sessions) would otherwise read as non-editable and Home/End/arrows would
      // switch files mid-edit.
      const resolveOrigin = () =>
        instanceOrNull(e.composedPath?.()[0] ?? e.target, HTMLElement);
      const origin = resolveOrigin();
      if (
        origin &&
        (origin.tagName === "INPUT" ||
          origin.tagName === "TEXTAREA" ||
          origin.isContentEditable)
      ) {
        return;
      }

      // Yield keyboard nav when a floating overlay owns the focus — Base UI
      // Menu / Popover / Dialog handle arrow keys themselves, and the old
      // native <select> used to absorb these natively. Base UI popups carry
      // ARIA roles directly (Menu.Popup role="menu", Popover.Popup
      // role="dialog"), so the role selectors catch the base picker and
      // worktree picker as well as dialogs/menus.
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active.closest('[role="menu"], [role="dialog"], [role="listbox"]')
      ) {
        return;
      }

      const visualPos = visualOrder.indexOf(activeFileIndex);

      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const nextIndex = visualOrder[visualPos + 1];
        if (nextIndex !== undefined) {
          onSelectFile(nextIndex);
        }
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        if (visualPos <= 0) {
          return;
        }
        const prevIndex = visualOrder[visualPos - 1];
        if (prevIndex !== undefined) {
          onSelectFile(prevIndex);
        }
      } else if (e.key === "Home") {
        e.preventDefault();
        const [firstIndex] = visualOrder;
        if (firstIndex !== undefined) {
          onSelectFile(firstIndex);
        }
      } else if (e.key === "End") {
        e.preventDefault();
        const lastIndex = visualOrder.at(-1);
        if (lastIndex !== undefined) {
          onSelectFile(lastIndex);
        }
      }
    },
    [enableKeyboardNav, activeFileIndex, visualOrder, onSelectFile]
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleKeyDown]);

  const annotationCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of annotations) {
      map.set(a.filePath, (map.get(a.filePath) ?? 0) + 1);
    }
    return map;
  }, [annotations]);

  const getAnnotationCount = useCallback(
    (filePath: string) => annotationCountMap.get(filePath) ?? 0,
    [annotationCountMap]
  );

  // Folder open/closed state is the shared diff-file-tree hook (expand all on a
  // new tree, keep the active file's ancestors open), the same one the
  // embeddable @plannotator/ui DiffFileTree uses.
  const {
    expandedFolders,
    allFolderPaths,
    areAllFoldersExpanded,
    toggleFolder: handleToggleFolder,
    toggleAllFolders: handleToggleAllFolders,
  } = useDiffFileTreeExpansion(tree, files[activeFileIndex]?.path);

  const panelControls = (
    <PanelControlsRow
      stagedCount={stagedFiles.size}
      isSearchVisible={isSearchVisible}
      onOpenSearch={onOpenSearch}
      onToggleAllFolders={handleToggleAllFolders}
      areAllFoldersExpanded={areAllFoldersExpanded}
      collapseDisabled={allFolderPaths.length === 0}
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

  const renderWorktreePicker = () =>
    ((!!worktrees && worktrees.length > 0 && !!onSelectWorktree) ||
      (diffOptions && diffOptions.length > 0 && onSelectDiff)) && (
      <div className="border-border/30 flex gap-2 border-b px-2 py-1.5">
        {worktrees && worktrees.length > 0 && onSelectWorktree && (
          <div className="min-w-0 flex-1">
            <WorktreePicker
              worktrees={worktrees}
              activeWorktreePath={activeWorktreePath ?? null}
              currentBranch={currentBranch}
              onSelect={onSelectWorktree}
              disabled={isLoadingDiff}
            />
          </div>
        )}
        {diffOptions && diffOptions.length > 0 && onSelectDiff && (
          <div className="min-w-0 flex-1">
            <DiffTypePicker
              options={diffOptions}
              activeDiffType={textOr(activeDiffType, "uncommitted")}
              onSelect={onSelectDiff}
              isLoading={isLoadingDiff}
              hasBasePicker={!!onSelectBase && !!availableBranches}
              activeBase={selectedBase}
            />
          </div>
        )}
      </div>
    );
  const renderEvoLogPicker = () =>
    activeDiffType === "jj-evolog" &&
    onSelectBase &&
    hasText(selectedBase) &&
    jjEvologs &&
    jjEvologs.length >= 2 &&
    hasText(detectedEvoBase) && (
      <div className="border-border/30 flex items-center gap-2 border-b px-2 py-1.5">
        <span className="text-muted-foreground flex-shrink-0 text-[10px] tracking-wide uppercase">
          from evolution
        </span>
        <div className="min-w-0 flex-1">
          <EvoLogPicker
            entries={jjEvologs}
            selectedCommitId={selectedBase}
            detectedCommitId={detectedEvoBase}
            onSelect={onSelectBase}
            disabled={isLoadingDiff}
          />
        </div>
      </div>
    );
  const renderBaseBranchPicker = () =>
    activeDiffType !== "jj-evolog" &&
    onSelectBase &&
    hasText(selectedBase) &&
    hasText(detectedBase) &&
    availableBranches &&
    hasText(activeDiffType) &&
    compareTarget?.diffTypes.includes(activeDiffType) === true && (
      <div className="border-border/30 flex items-center gap-2 border-b px-2 py-1.5">
        <span className="text-muted-foreground flex-shrink-0 text-[10px] tracking-wide uppercase">
          {compareTarget.picker.rowLabel}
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
    );
  const renderOverlayScrollArea = () => (
    <OverlayScrollArea className="min-h-0 flex-1">
      <div className="px-1 py-1">
        {hasText(prOverviewNumber) &&
          hasText(prOverviewTitle) &&
          onSelectPROverview && (
            <SidebarActionRow
              active={isPROverviewActive}
              onClick={onSelectPROverview}
              title={`${prOverviewNumber} · ${prOverviewTitle}`}
            >
              <PRPlatformIcon
                platform={prOverviewPlatform ?? "github"}
                className="h-3.5 w-3.5 flex-shrink-0"
              />
              <span className="flex-shrink-0 font-mono">
                {prOverviewNumber}
              </span>
              <span className="text-muted-foreground/80 truncate">
                {prOverviewTitle}
              </span>
            </SidebarActionRow>
          )}
        {onSelectPRArtifacts && prArtifactCount !== undefined && (
          <SidebarActionRow
            active={isPRArtifactsActive}
            onClick={onSelectPRArtifacts}
            title="View attachments shared in this pull request or merge request"
          >
            <Paperclip className="h-3.5 w-3.5 flex-shrink-0" />
            <span>Artifacts</span>
            <span className="bg-muted text-muted-foreground ml-auto rounded px-1.5 py-0.5 font-mono text-[9px] tabular-nums">
              {prArtifactCount}
            </span>
          </SidebarActionRow>
        )}
        {callFlowEnabled && onSelectCallFlow && (
          <CallFlowRow
            active={isCallFlowActive}
            onClick={onSelectCallFlow}
            count={callFlowCount}
            loading={callFlowLoading}
            error={callFlowError}
          />
        )}
        {semanticDiffAvailable && onSelectSemanticDiff && (
          <SemanticDiffRow
            active={isSemanticDiffActive}
            onClick={onSelectSemanticDiff}
          />
        )}
        {onSelectAllFiles && (
          <AllFilesRow
            active={isAllFilesActive}
            onClick={onSelectAllFiles}
            additions={files.reduce((sum, file) => sum + file.additions, 0)}
            deletions={files.reduce((sum, file) => sum + file.deletions, 0)}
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
              {tree.map((node) => (
                <FileTreeNodeItem
                  key={node.type === "file" ? node.path : `folder:${node.path}`}
                  node={node}
                  expandedFolders={expandedFolders}
                  onToggleFolder={handleToggleFolder}
                  activeFileIndex={
                    isAllFilesActive ||
                    isSemanticDiffActive ||
                    isCallFlowActive ||
                    isPROverviewActive ||
                    isPRArtifactsActive
                      ? -1
                      : activeFileIndex
                  }
                  scrollHighlightIndex={
                    isAllFilesActive ? scrollHighlightIndex : undefined
                  }
                  onSelectFile={onSelectFile}
                  onDoubleClickFile={onDoubleClickFile}
                  viewedFiles={viewedFiles}
                  onToggleViewed={onToggleViewed}
                  showViewedControls={showViewedControls}
                  hideViewedFiles={hideViewedFiles}
                  getAnnotationCount={getAnnotationCount}
                  stagedFiles={stagedFiles}
                  repoRoot={repoRoot}
                  getSectionEntry={getSectionEntry}
                  onStageFile={onStageFile}
                  stagingFile={stagingFile}
                  showStageControls={showStageControls}
                  markdownPreviewedPaths={markdownPreviewedPaths}
                />
              ))}
            </>
          );
        })()}
      </div>
    </OverlayScrollArea>
  );
  return (
    <aside
      className="border-border/50 bg-card/30 flex flex-shrink-0 flex-col overflow-hidden border-r"
      style={{ width: width ?? 256 }}
    >
      {/* Header — the view toggle owns the entire top row (full width). The
          controls that used to share it render as PanelControlsRow above the
          tree, below the All files entry. */}
      <div
        className="border-border/50 flex items-center border-b px-3"
        style={{ height: "var(--panel-header-h)" }}
      >
        {(() => {
          if (searchQuery.trim()) {
            return (
              <span className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
                Results
              </span>
            );
          }

          if (onSwitchToSections || onSwitchToCommits) {
            return (
              <PanelViewToggle
                view={panelView}
                showSections={!!onSwitchToSections}
                showCommits={!!onSwitchToCommits}
                onSelect={(view) => {
                  if (view === "sections") {
                    onSwitchToSections?.();
                  } else if (view === "commits") {
                    onSwitchToCommits?.();
                  } else {
                    onSwitchToTree?.();
                  }
                }}
              />
            );
          }

          return (
            <span className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
              Files
            </span>
          );
        })()}
      </div>

      {/* Worktree + diff selectors — combined row when both present */}
      {renderWorktreePicker()}

      {/* Evolog picker — only shown when jj-evolog diff type is active */}
      {renderEvoLogPicker()}

      {/* Compare target picker — only relevant for base-dependent diff types (not evolog) */}
      {renderBaseBranchPicker()}

      {/* File tree or search results */}
      {renderOverlayScrollArea()}
    </aside>
  );
};

// --- Search result components ---

const highlightQuery = (text: string, query: string) => {
  const trimmed = query.trim();
  if (!trimmed) {
    return text;
  }
  const regex = new RegExp(
    `(${trimmed.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")})`,
    "giu"
  );
  const parts = text.split(regex);
  // split with a capturing group puts matches at odd indices (1, 3, 5...)
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="search-match-highlight">
        {part}
      </mark>
    ) : (
      part
    )
  );
};

export const SearchFileGroup: React.FC<{
  group: ReviewSearchFileGroup;
  searchQuery: string;
  activeSearchMatchId: string | null;
  onSelectMatch?: ((matchId: string) => void) | undefined;
}> = ({ group, searchQuery, activeSearchMatchId, onSelectMatch }) => {
  const [collapsed, setCollapsed] = useState(false);
  const fileName = textOr(group.filePath.split("/").pop(), group.filePath);
  const dirPath = group.filePath.includes("/")
    ? group.filePath.slice(0, group.filePath.lastIndexOf("/"))
    : "";

  return (
    <div className="mb-1">
      {/* File header */}
      <button
        type="button"
        className="hover:bg-muted group flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-xs transition-colors"
        onClick={() => {
          setCollapsed((prev) => !prev);
        }}
      >
        <svg
          className={`text-muted-foreground/50 h-3 w-3 flex-shrink-0 transition-transform ${collapsed ? "" : "rotate-90"}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
        <svg
          className="text-muted-foreground/60 h-3.5 w-3.5 flex-shrink-0"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={1.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
          />
        </svg>
        <span className="text-foreground truncate font-medium">{fileName}</span>
        {dirPath && (
          <span className="text-muted-foreground/50 truncate text-[10px]">
            {dirPath}
          </span>
        )}
        <span className="text-muted-foreground/50 bg-muted ml-auto flex-shrink-0 rounded px-1.5 py-0.5 text-[10px]">
          {group.matches.length}
        </span>
      </button>

      {/* Match rows */}
      {!collapsed && (
        <div className="border-border/30 ml-3 border-l pl-2">
          {group.matches.map((match) => (
            <SearchMatchRow
              key={match.id}
              match={match}
              searchQuery={searchQuery}
              isActive={activeSearchMatchId === match.id}
              onSelect={() => {
                onSelectMatch?.(match.id);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const SearchMatchRow: React.FC<{
  match: ReviewSearchMatch;
  searchQuery: string;
  isActive: boolean;
  onSelect: () => void;
}> = ({ match, searchQuery, isActive, onSelect }) => {
  const sideLabel = getReviewSearchSideLabel(match.side);
  const resolveSideColor = () => {
    if (match.side === "addition") {
      return "text-success";
    }

    if (match.side === "deletion") {
      return "text-destructive";
    }

    return "text-muted-foreground/60";
  };
  const sideColor = resolveSideColor();

  return (
    <button
      type="button"
      className={`flex w-full items-start gap-1.5 rounded-sm px-2 py-1 text-left font-mono text-xs transition-colors ${
        isActive
          ? "bg-primary/15 text-foreground"
          : "hover:bg-muted/50 text-muted-foreground"
      }`}
      onClick={onSelect}
    >
      <span className="text-muted-foreground/40 w-7 flex-shrink-0 text-right tabular-nums">
        {match.lineNumber}
      </span>
      <span
        className={`w-6 flex-shrink-0 text-[10px] font-semibold uppercase ${sideColor}`}
      >
        {sideLabel}
      </span>
      <span className="truncate leading-relaxed">
        {highlightQuery(match.snippet, searchQuery)}
      </span>
    </button>
  );
};
