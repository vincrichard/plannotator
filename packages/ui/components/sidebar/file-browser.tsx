import { normalizeBrowserPath } from "@plannotator/core/browser-paths";
/**
 * FileBrowser — markdown/text file tree for the sidebar
 *
 * Displays collapsible trees of markdown/text files from user-configured directories.
 * Clicking a file opens it in the main viewer for annotation.
 */
import type {
  WorkspaceFileChange,
  WorkspaceStatusPayload,
} from "@plannotator/core/workspace-status-types";
import { Search, X } from "lucide-react";
import React from "react";

import type { DirState } from "../../hooks/use-file-browser";
import type { VaultNode } from "../../types";
import { hasText } from "../../utils/values";
import { ObsidianIconRaw } from "../icons/obsidian-icons";
import { CountBadge } from "./count-badge";

interface FileBrowserProps {
  dirs: DirState[];
  expandedFolders: Set<string>;
  onToggleFolder: (key: string) => void;
  collapsedDirs: Set<string>;
  onToggleCollapse: (dirPath: string) => void;
  onSelectFile: (absolutePath: string, dirPath: string) => void;
  activeFile: string | null;
  onFetchAll: () => void;
  onRetryVaultDir?: ((vaultPath: string) => void) | undefined;
  annotationCounts?: Map<string, number> | undefined;
  highlightedFiles?: Set<string> | undefined;
  editStatuses?: Map<string, FileEditStatus> | undefined;
  /** Prevent competing destination changes while a document is activating. */
  selectionPending?: boolean | undefined;
}

export interface FileEditStatus {
  key?: string | undefined;
  path?: string | undefined;
  status:
    | "clean"
    | "dirty"
    | "saving"
    | "saved"
    | "conflict"
    | "error"
    | "missing";
  dirty: boolean;
  conflict?: boolean | undefined;
}

interface AggregateWorkspaceChange {
  additions: number;
  deletions: number;
  files: number;
}

// Display-name stripping only — deliberately narrower than the annotatable
// set. Config files (config.yaml vs config.json) keep their extensions so
// same-named siblings stay distinguishable in the tree.
const FILE_EXTENSION_RE = /\.(?<part1>mdx?|txt|html?)$/iu;

const normalizeFilterText = (value: string): string =>
  value.replaceAll("\\", "/").toLowerCase();

export const getFileTreeFilterTokens = (query: string): string[] =>
  normalizeFilterText(query).trim().split(/\s+/u).filter(Boolean);

const nodeMatchesFilter = (node: VaultNode, tokens: string[]): boolean => {
  if (tokens.length === 0) {
    return true;
  }
  const displayName = node.name.replace(FILE_EXTENSION_RE, "");
  const haystack = normalizeFilterText(
    `${node.name} ${displayName} ${node.path}`
  );
  return tokens.every((token) => haystack.includes(token));
};

export const filterFileTree = (
  nodes: VaultNode[],
  tokens: string[]
): VaultNode[] => {
  if (tokens.length === 0) {
    return nodes;
  }

  return nodes.flatMap((node) => {
    if (node.type === "file") {
      return nodeMatchesFilter(node, tokens) ? [node] : [];
    }

    if (nodeMatchesFilter(node, tokens)) {
      return [node];
    }

    const children = filterFileTree(node.children ?? [], tokens);
    if (children.length === 0) {
      return [];
    }
    return [{ ...node, children }];
  });
};

export const normalizePathForLookup = (path: string): string =>
  normalizeBrowserPath(path);

const joinLookupPath = (rootPath: string, relativePath: string): string => {
  const root = normalizePathForLookup(rootPath);
  const relative = normalizePathForLookup(relativePath).replace(/^\/+/u, "");
  if (!relative || relative === ".") {
    return root;
  }
  if (root === "/" || /^[A-Za-z]:\/$/u.test(root)) {
    return normalizePathForLookup(`${root}${relative}`);
  }
  return normalizePathForLookup(`${root}/${relative}`);
};

export const getPathLookupCandidates = (
  absolutePath: string,
  relativePath?: string,
  workspaceStatus?: WorkspaceStatusPayload
): string[] => {
  const candidates = [absolutePath, normalizePathForLookup(absolutePath)];
  if (hasText(relativePath) && hasText(workspaceStatus?.rootPath)) {
    candidates.push(joinLookupPath(workspaceStatus.rootPath, relativePath));
  }
  const seen = new Set<string>();
  return candidates.filter((path) => {
    const normalized = normalizePathForLookup(path);
    if (seen.has(normalized)) {
      return false;
    }
    seen.add(normalized);
    return true;
  });
};

const getPathMapValue = <T,>(
  map: Map<string, T> | undefined,
  paths: string | string[]
): T | undefined => {
  if (!map) {
    return undefined;
  }
  const candidates = Array.isArray(paths) ? paths : [paths];
  const normalizedCandidates = candidates.map(normalizePathForLookup);
  for (let index = 0; index < candidates.length; index += 1) {
    const path = candidates[index];
    const normalized = normalizedCandidates[index];
    if (path !== undefined && map.has(path)) {
      return map.get(path);
    }
    if (normalized !== undefined && map.has(normalized)) {
      return map.get(normalized);
    }
  }
  for (const [path, value] of map.entries()) {
    if (normalizedCandidates.includes(normalizePathForLookup(path))) {
      return value;
    }
  }
  return undefined;
};

const pathSetHas = (
  paths: Set<string> | undefined,
  candidates: string | string[]
): boolean => {
  if (!paths) {
    return false;
  }
  const candidatePaths = Array.isArray(candidates) ? candidates : [candidates];
  const normalizedCandidates = candidatePaths.map(normalizePathForLookup);
  for (let index = 0; index < candidatePaths.length; index += 1) {
    const candidate = candidatePaths[index];
    const normalized = normalizedCandidates[index];
    if (
      (candidate !== undefined && paths.has(candidate)) ||
      (normalized !== undefined && paths.has(normalized))
    ) {
      return true;
    }
  }
  for (const path of paths) {
    if (normalizedCandidates.includes(normalizePathForLookup(path))) {
      return true;
    }
  }
  return false;
};

export const getFileEditStatus = (
  absolutePath: string,
  editStatuses?: Map<string, FileEditStatus>,
  relativePath?: string,
  workspaceStatus?: WorkspaceStatusPayload
): FileEditStatus | undefined =>
  getPathMapValue(
    editStatuses,
    getPathLookupCandidates(absolutePath, relativePath, workspaceStatus)
  );

const normalizeWorkspaceStatus = (
  workspaceStatus?: WorkspaceStatusPayload
): WorkspaceStatusPayload | undefined => {
  if (!workspaceStatus) {
    return workspaceStatus;
  }
  const files: WorkspaceStatusPayload["files"] = {};
  for (const [path, change] of Object.entries(workspaceStatus.files ?? {})) {
    const normalizedPath = normalizePathForLookup(path);
    const normalizedOldPath = hasText(change.oldPath)
      ? normalizePathForLookup(change.oldPath)
      : undefined;
    files[normalizedPath] = {
      ...change,
      path: normalizedPath,
      ...(normalizedOldPath === undefined
        ? {}
        : { oldPath: normalizedOldPath }),
    };
  }
  return {
    ...workspaceStatus,
    rootPath: normalizePathForLookup(workspaceStatus.rootPath),
    files,
  };
};

/** Recursively sum annotation counts for all descendant files of a folder node */
const getAggregateCount = (
  node: VaultNode,
  dirPath: string,
  counts: Map<string, number>,
  workspaceStatus?: WorkspaceStatusPayload
): number => {
  if (node.type === "file") {
    return (
      getPathMapValue(
        counts,
        getPathLookupCandidates(
          `${dirPath}/${node.path}`,
          node.path,
          workspaceStatus
        )
      ) ?? 0
    );
  }
  let total = 0;
  for (const child of node.children ?? []) {
    total += getAggregateCount(child, dirPath, counts, workspaceStatus);
  }
  return total;
};

export const getWorkspaceChange = (
  absolutePath: string,
  workspaceStatus?: WorkspaceStatusPayload,
  relativePath?: string
): WorkspaceFileChange | undefined => {
  const files = workspaceStatus?.files;
  if (!files) {
    return undefined;
  }
  const candidates = getPathLookupCandidates(
    absolutePath,
    relativePath,
    workspaceStatus
  );
  const normalizedCandidates = candidates.map(normalizePathForLookup);
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const normalized = normalizedCandidates[index];
    const direct =
      (candidate === undefined ? undefined : files[candidate]) ??
      (normalized === undefined ? undefined : files[normalized]);
    if (direct) {
      return direct;
    }
  }
  for (const [path, change] of Object.entries(files)) {
    if (normalizedCandidates.includes(normalizePathForLookup(path))) {
      return change;
    }
  }
  return undefined;
};

export const isFileTreeSelectionDisabled = (
  workspaceChange: WorkspaceFileChange | undefined,
  editStatus: FileEditStatus | undefined
): boolean =>
  workspaceChange?.status === "deleted" && editStatus?.status !== "missing";

export const getAggregateWorkspaceChange = (
  node: VaultNode,
  dirPath: string,
  workspaceStatus?: WorkspaceStatusPayload
): AggregateWorkspaceChange => {
  if (node.type === "file") {
    const change = getWorkspaceChange(
      `${dirPath}/${node.path}`,
      workspaceStatus,
      node.path
    );
    return change
      ? { additions: change.additions, deletions: change.deletions, files: 1 }
      : { additions: 0, deletions: 0, files: 0 };
  }
  const total = { additions: 0, deletions: 0, files: 0 };
  for (const child of node.children ?? []) {
    const change = getAggregateWorkspaceChange(child, dirPath, workspaceStatus);
    total.additions += change.additions;
    total.deletions += change.deletions;
    total.files += change.files;
  }
  return total;
};

const TreeNode: React.FC<{
  node: VaultNode;
  depth: number;
  dirPath: string;
  expandedFolders: Set<string>;
  onToggleFolder: (key: string) => void;
  onSelectFile: (absolutePath: string, dirPath: string) => void;
  activeFile: string | null;
  annotationCounts?: Map<string, number> | undefined;
  highlightedFiles?: Set<string> | undefined;
  editStatuses?: Map<string, FileEditStatus> | undefined;
  workspaceStatus?: WorkspaceStatusPayload | undefined;
  forceExpandFolders?: boolean | undefined;
  selectionPending?: boolean | undefined;
}> = ({
  node,
  depth,
  dirPath,
  expandedFolders,
  onToggleFolder,
  onSelectFile,
  activeFile,
  annotationCounts,
  highlightedFiles,
  editStatuses,
  workspaceStatus,
  forceExpandFolders = false,
  selectionPending = false,
}) => {
  const folderKey = `${dirPath}:${node.path}`;
  const absolutePath = `${dirPath}/${node.path}`;
  const isExpanded = forceExpandFolders || expandedFolders.has(folderKey);
  const isActive = node.type === "file" && absolutePath === activeFile;
  const paddingLeft = 8 + depth * 14;

  if (node.type === "folder") {
    const aggregateCount = annotationCounts
      ? getAggregateCount(node, dirPath, annotationCounts, workspaceStatus)
      : 0;
    const aggregateChange = getAggregateWorkspaceChange(
      node,
      dirPath,
      workspaceStatus
    );
    const folderButtonClassName = forceExpandFolders
      ? "file-tree-folder w-full flex items-center gap-1.5 py-1 px-2 text-[11px] text-muted-foreground transition-colors rounded-sm cursor-default disabled:opacity-100"
      : "file-tree-folder w-full flex items-center gap-1.5 py-1 px-2 text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors rounded-sm";
    const renderFolderActions = () => (
      <div className="ml-auto flex flex-shrink-0 items-center gap-1.5 text-[10px]">
        {(aggregateChange.additions > 0 || aggregateChange.deletions > 0) && (
          <>
            {aggregateChange.additions > 0 && (
              <span className="additions">+{aggregateChange.additions}</span>
            )}
            {aggregateChange.deletions > 0 && (
              <span className="deletions">-{aggregateChange.deletions}</span>
            )}
          </>
        )}
        {aggregateCount > 0 && <CountBadge count={aggregateCount} />}
      </div>
    );
    return (
      <>
        <button
          type="button"
          disabled={forceExpandFolders}
          onClick={() => {
            onToggleFolder(folderKey);
          }}
          className={folderButtonClassName}
          style={{ paddingLeft }}
        >
          <svg
            className={`h-3 w-3 flex-shrink-0 transition-transform ${isExpanded ? "rotate-90" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 5l7 7-7 7"
            />
          </svg>
          <svg
            className="text-muted-foreground/60 h-3 w-3 flex-shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"
            />
          </svg>
          <span className="truncate">{node.name}</span>
          {renderFolderActions()}
        </button>
        {isExpanded &&
          node.children?.map((child) => (
            <TreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              dirPath={dirPath}
              expandedFolders={expandedFolders}
              onToggleFolder={onToggleFolder}
              onSelectFile={onSelectFile}
              activeFile={activeFile}
              annotationCounts={annotationCounts}
              highlightedFiles={highlightedFiles}
              editStatuses={editStatuses}
              workspaceStatus={workspaceStatus}
              forceExpandFolders={forceExpandFolders}
              selectionPending={selectionPending}
            />
          ))}
      </>
    );
  }

  const displayName = node.name.replace(/\.(?<part1>mdx?|txt|html?)$/iu, "");
  const lookupCandidates = getPathLookupCandidates(
    absolutePath,
    node.path,
    workspaceStatus
  );
  const fileCount = getPathMapValue(annotationCounts, lookupCandidates) ?? 0;
  const isHighlighted = pathSetHas(highlightedFiles, lookupCandidates);
  const editStatus = getFileEditStatus(
    absolutePath,
    editStatuses,
    node.path,
    workspaceStatus
  );
  const workspaceChange = getWorkspaceChange(
    absolutePath,
    workspaceStatus,
    node.path
  );
  const isDeleted = workspaceChange?.status === "deleted";
  const isSelectionDisabled = isFileTreeSelectionDisabled(
    workspaceChange,
    editStatus
  );
  const getEditMarker = () => {
    if (editStatus?.status === "conflict" || editStatus?.status === "error") {
      return {
        label: "!",
        className: "bg-destructive/15 text-destructive",
        title:
          editStatus.status === "conflict" ? "Save conflict" : "Save failed",
      };
    }
    if (editStatus?.status === "missing") {
      return {
        label: "!",
        className: "bg-warning/15 text-warning-foreground",
        title: "File missing on disk",
      };
    }
    if (editStatus?.status === "saving") {
      return {
        label: "...",
        className: "bg-primary/10 text-primary",
        title: "Saving",
      };
    }
    if (editStatus?.dirty === true) {
      return {
        label: "•",
        className: "bg-primary/10 text-primary",
        title: "Unsaved edits",
      };
    }
    if (editStatus?.status === "saved") {
      return {
        label: "✓",
        className: "bg-success/15 text-success",
        title: "Saved",
      };
    }
    return null;
  };
  const editMarker = getEditMarker();
  const getStatusMarker = () => {
    if (workspaceChange?.status === "added") {
      return { label: "A", className: "text-success", title: "Added file" };
    }
    if (workspaceChange?.status === "untracked") {
      return { label: "U", className: "text-primary", title: "Untracked file" };
    }
    if (workspaceChange?.status === "deleted") {
      return {
        label: "D",
        className: "text-destructive",
        title: "Deleted file",
      };
    }
    if (workspaceChange?.status === "renamed") {
      return {
        label: "R",
        className: "text-[#007aff]",
        title: hasText(workspaceChange.oldPath)
          ? `Renamed from ${workspaceChange.oldPath}`
          : "Renamed file",
      };
    }
    if (workspaceChange?.status === "conflicted") {
      return {
        label: "!",
        className: "text-destructive",
        title: "Git conflict",
      };
    }
    return null;
  };
  const statusMarker = getStatusMarker();
  const renderFileActions = () => (
    <div className="ml-auto flex flex-shrink-0 items-center gap-1.5 text-[10px]">
      {isActive && selectionPending && (
        <span className="text-primary">Opening…</span>
      )}
      {editMarker && (
        <span
          className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] leading-none font-semibold ${editMarker.className}`}
          title={editMarker.title}
        >
          {editMarker.label}
        </span>
      )}
      {fileCount > 0 && <CountBadge count={fileCount} active={isActive} />}
      {workspaceChange && (
        <>
          {workspaceChange.additions > 0 && (
            <span className="additions">+{workspaceChange.additions}</span>
          )}
          {workspaceChange.deletions > 0 && (
            <span className="deletions">-{workspaceChange.deletions}</span>
          )}
          {statusMarker && (
            <span
              className={`font-semibold ${statusMarker.className}`}
              title={statusMarker.title}
            >
              {statusMarker.label}
            </span>
          )}
        </>
      )}
    </div>
  );
  const renderFile = () => (
    <button
      type="button"
      onClick={() => {
        if (!isSelectionDisabled) {
          onSelectFile(absolutePath, dirPath);
        }
      }}
      disabled={isSelectionDisabled || selectionPending}
      aria-busy={isActive && selectionPending ? true : undefined}
      className={`file-tree-item group w-full text-left ${isActive ? "active" : ""} ${fileCount > 0 ? "has-annotations" : ""} ${isHighlighted ? "file-annotation-flash" : ""} ${isSelectionDisabled ? "cursor-default opacity-70" : ""}`}
      style={{ paddingLeft: paddingLeft + 15 }}
      title={
        isDeleted
          ? `${node.path} (${editStatus?.status === "missing" ? "missing on disk" : "deleted on disk"})`
          : node.path
      }
    >
      <svg
        className="h-3 w-3 flex-shrink-0 opacity-40"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
        />
      </svg>
      <span
        className={`min-w-0 flex-1 truncate ${isDeleted ? "line-through" : ""}`}
      >
        {displayName}
      </span>
      {renderFileActions()}
    </button>
  );
  return renderFile();
};

const DirSection: React.FC<{
  dir: DirState;
  expandedFolders: Set<string>;
  onToggleFolder: (key: string) => void;
  onSelectFile: (absolutePath: string, dirPath: string) => void;
  activeFile: string | null;
  onRetry: () => void;
  annotationCounts?: Map<string, number> | undefined;
  highlightedFiles?: Set<string> | undefined;
  editStatuses?: Map<string, FileEditStatus> | undefined;
  forceExpandFolders?: boolean | undefined;
  selectionPending?: boolean | undefined;
}> = ({
  dir,
  expandedFolders,
  onToggleFolder,
  onSelectFile,
  activeFile,
  onRetry,
  annotationCounts,
  highlightedFiles,
  editStatuses,
  forceExpandFolders = false,
  selectionPending = false,
}) => {
  const workspaceStatus = React.useMemo(
    () => normalizeWorkspaceStatus(dir.workspaceStatus),
    [dir.workspaceStatus]
  );

  if (dir.isLoading) {
    return (
      <div className="text-muted-foreground p-3 text-[11px]">Loading...</div>
    );
  }

  if (hasText(dir.error)) {
    return (
      <div className="space-y-2 p-3">
        <div className="text-destructive text-[11px]">{dir.error}</div>
        <button
          type="button"
          onClick={onRetry}
          className="text-primary text-[10px] hover:underline"
        >
          Retry
        </button>
      </div>
    );
  }

  if (dir.tree.length === 0) {
    return (
      <div className="text-muted-foreground px-3 py-2 text-[11px]">
        No annotatable files found
      </div>
    );
  }

  return (
    <div className="px-1 py-1">
      {dir.tree.map((node) => (
        <TreeNode
          key={node.path}
          node={node}
          depth={0}
          dirPath={dir.path}
          expandedFolders={expandedFolders}
          onToggleFolder={onToggleFolder}
          onSelectFile={onSelectFile}
          activeFile={activeFile}
          annotationCounts={annotationCounts}
          highlightedFiles={highlightedFiles}
          editStatuses={editStatuses}
          workspaceStatus={workspaceStatus}
          forceExpandFolders={forceExpandFolders}
          selectionPending={selectionPending}
        />
      ))}
    </div>
  );
};

export const FileBrowser: React.FC<FileBrowserProps> = ({
  dirs,
  expandedFolders,
  onToggleFolder,
  collapsedDirs,
  onToggleCollapse,
  onSelectFile,
  activeFile,
  onFetchAll,
  onRetryVaultDir,
  annotationCounts,
  highlightedFiles,
  editStatuses,
  selectionPending = false,
}) => {
  const [isFilterOpen, setIsFilterOpen] = React.useState(false);
  const [filterQuery, setFilterQuery] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);
  const deferredFilterQuery = React.useDeferredValue(filterQuery);
  const filterTokens = React.useMemo(
    () => getFileTreeFilterTokens(deferredFilterQuery),
    [deferredFilterQuery]
  );
  const isFiltering = filterTokens.length > 0;
  const showFilterInput = isFilterOpen || filterQuery.trim().length > 0;
  const visibleDirs = React.useMemo(() => {
    if (!isFiltering) {
      return dirs;
    }
    return dirs
      .map((dir) => ({ ...dir, tree: filterFileTree(dir.tree, filterTokens) }))
      .filter(
        (dir) => dir.isLoading || hasText(dir.error) || dir.tree.length > 0
      );
  }, [dirs, filterTokens, isFiltering]);
  const handleFilterBlur = React.useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      if (filterQuery.trim()) {
        return;
      }
      if (event.currentTarget.contains(event.relatedTarget)) {
        return;
      }
      setIsFilterOpen(false);
    },
    [filterQuery]
  );

  React.useEffect(() => {
    if (!showFilterInput) {
      return;
    }
    inputRef.current?.focus();
  }, [showFilterInput]);

  if (dirs.length === 0) {
    return (
      <div className="text-muted-foreground p-3 text-[11px]">
        No directories configured. Add directories in Settings → Files.
      </div>
    );
  }

  // Summary header
  const totalCount = annotationCounts
    ? [...annotationCounts.values()].reduce((s, c) => s + c, 0)
    : 0;
  const fileCount = annotationCounts?.size ?? 0;
  const workspaceTotals = { files: 0, additions: 0, deletions: 0 };
  for (const dir of dirs) {
    if (dir.workspaceStatus?.available === true) {
      const { totals } = dir.workspaceStatus;
      workspaceTotals.files += totals.files;
      workspaceTotals.additions += totals.additions;
      workspaceTotals.deletions += totals.deletions;
    }
  }

  const renderBrowser = () => (
    <div className="flex flex-col">
      {totalCount > 0 && (
        <div className="text-muted-foreground border-border/30 border-b px-3 py-1.5 text-[10px]">
          {totalCount} annotation{totalCount === 1 ? "" : "s"} in {fileCount}{" "}
          file{fileCount === 1 ? "" : "s"}
        </div>
      )}
      {workspaceTotals.files > 0 && (
        <div className="file-tree-status-summary text-muted-foreground border-border/30 flex items-center gap-1.5 border-b px-3 py-1.5 text-[10px]">
          <span>{workspaceTotals.files} changed</span>
          {workspaceTotals.additions > 0 && (
            <span className="additions ml-auto">
              +{workspaceTotals.additions}
            </span>
          )}
          {workspaceTotals.deletions > 0 && (
            <span
              className={`deletions ${workspaceTotals.additions > 0 ? "" : "ml-auto"}`}
            >
              -{workspaceTotals.deletions}
            </span>
          )}
        </div>
      )}
      <div className="border-border/20 border-b px-2 py-0.5">
        {showFilterInput ? (
          <div
            onBlur={handleFilterBlur}
            className="file-browser-filter-field bg-muted/25 text-muted-foreground focus-within:bg-muted/40 flex h-6 items-center gap-1.5 rounded-sm px-1.5"
          >
            <Search
              size={12}
              className="text-muted-foreground/55 shrink-0"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="search"
              value={filterQuery}
              onChange={(event) => {
                setFilterQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") {
                  return;
                }
                if (filterQuery) {
                  setFilterQuery("");
                } else {
                  setIsFilterOpen(false);
                }
              }}
              placeholder="Filter"
              aria-label="Filter files"
              autoComplete="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore
              className="file-browser-filter-input text-foreground placeholder:text-muted-foreground/45 h-full min-w-0 flex-1 bg-transparent p-0 text-[16px] leading-4 outline-none sm:text-[11px]"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => {
                  setFilterQuery("");
                  inputRef.current?.focus();
                }}
                className="file-browser-filter-clear text-muted-foreground/55 hover:bg-muted hover:text-foreground focus-visible:bg-muted flex h-5 w-5 shrink-0 items-center justify-center rounded-sm focus-visible:outline-none"
                aria-label="Clear file filter"
                title="Clear file filter"
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setIsFilterOpen(true);
            }}
            className="text-muted-foreground hover:bg-muted/40 hover:text-foreground focus-visible:bg-muted/50 focus-visible:text-foreground flex h-6 w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-[10px] focus-visible:outline-none"
            aria-label="Filter files"
            title="Filter files"
          >
            <Search
              size={12}
              className="text-muted-foreground/55 shrink-0"
              aria-hidden="true"
            />
            <span className="truncate">Filter</span>
          </button>
        )}
      </div>
      {isFiltering && visibleDirs.length === 0 && (
        <div className="text-muted-foreground px-3 py-8 text-center text-[11px]">
          No files match &quot;{deferredFilterQuery.trim()}&quot;
        </div>
      )}
      {visibleDirs.map((dir) => {
        const isCollapsed = !isFiltering && collapsedDirs.has(dir.path);
        return (
          <div key={dir.path}>
            <button
              type="button"
              onClick={() => {
                onToggleCollapse(dir.path);
              }}
              className="border-border/30 hover:bg-muted/50 flex w-full items-center gap-1.5 border-b px-3 py-2 transition-colors"
              title={dir.path}
            >
              <svg
                className={`text-muted-foreground/60 h-3 w-3 flex-shrink-0 transition-transform ${isCollapsed ? "" : "rotate-90"}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 5l7 7-7 7"
                />
              </svg>
              {dir.isVault === true && (
                <ObsidianIconRaw className="h-[13px] w-[11px] flex-shrink-0 opacity-70" />
              )}
              <div className="text-muted-foreground truncate text-[10px] font-medium tracking-wider uppercase">
                {dir.name}
              </div>
            </button>
            {!isCollapsed && (
              <DirSection
                dir={dir}
                expandedFolders={expandedFolders}
                onToggleFolder={onToggleFolder}
                onSelectFile={onSelectFile}
                activeFile={activeFile}
                onRetry={
                  dir.isVault === true && onRetryVaultDir
                    ? () => {
                        onRetryVaultDir(dir.path);
                      }
                    : onFetchAll
                }
                annotationCounts={annotationCounts}
                highlightedFiles={highlightedFiles}
                editStatuses={editStatuses}
                forceExpandFolders={isFiltering}
                selectionPending={selectionPending}
              />
            )}
          </div>
        );
      })}
    </div>
  );
  return renderBrowser();
};
