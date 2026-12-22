import { ContextMenu } from "@base-ui/react/context-menu";
import {
  DiffFileTreeFolderRow,
  DiffFileTreeFileRowContent,
  diffFileTreeIndent,
} from "@plannotator/ui/components/diff-file-tree";
import { copyTextToClipboard } from "@plannotator/ui/utils/clipboard";
import React from "react";

import type { FileTreeNode as TreeNode } from "../utils/build-file-tree";
import { defined, hasText } from "../utils/values";
import {
  ViewedControl,
  StageControl,
  AnnotationBadge,
  QuestionBadge,
  CommittedDot,
} from "./file-row-bits";
import { SelectableCard } from "./selectable-card";

interface FileTreeNodeProps {
  node: TreeNode;
  expandedFolders: Set<string>;
  onToggleFolder: (path: string) => void;
  activeFileIndex: number;
  onSelectFile: (index: number) => void;
  onDoubleClickFile?: ((index: number) => void) | undefined;
  viewedFiles: Set<string>;
  onToggleViewed?: ((filePath: string) => void) | undefined;
  showViewedControls?: boolean | undefined;
  hideViewedFiles: boolean;
  getAnnotationCount: (filePath: string) => number;
  /** EFFECTIVE staged set from useGitAdd (sidecar + session overrides).
   *  REQUIRED and the ONLY staging source surfaces may render from — the
   *  sidecar's own `staged` flag is a snapshot and must never be ORed in. */
  stagedFiles: Set<string>;
  scrollHighlightIndex?: number | undefined;
  /** Absolute repo root used to build the "Copy full path" menu item. Null in PR-review mode (files aren't on local disk). */
  repoRoot?: string | null | undefined;
  /** Since-base mode extras: sidecar lookup for untracked (U) / staged (dot)
   * markers and the per-row stage button. Undefined outside since-base. */
  getSectionEntry?:
    | ((
        filePath: string
      ) =>
        | { group: "committed" | "changes" | "untracked"; staged: boolean }
        | undefined)
    | undefined;
  onStageFile?: ((filePath: string) => void) | undefined;
  stagingFile?: string | null | undefined;
  showStageControls?: boolean | undefined;
  /** Markdown files shown as a rendered preview: an eye after the name. */
  markdownPreviewedPaths?: ReadonlySet<string> | undefined;
}

const hasVisibleChildren = (
  node: TreeNode,
  viewedFiles: Set<string>,
  activeFileIndex: number,
  hideViewedFiles: boolean
): boolean => {
  if (!hideViewedFiles) {
    return true;
  }
  if (!node.children) {
    return false;
  }

  return node.children.some((child) => {
    if (child.type === "file") {
      return (
        child.fileIndex === activeFileIndex || !viewedFiles.has(child.path)
      );
    }
    return hasVisibleChildren(
      child,
      viewedFiles,
      activeFileIndex,
      hideViewedFiles
    );
  });
};

export const FileTreeNodeItem: React.FC<FileTreeNodeProps> = ({
  node,
  expandedFolders,
  onToggleFolder,
  activeFileIndex,
  onSelectFile,
  onDoubleClickFile,
  viewedFiles,
  onToggleViewed,
  showViewedControls = true,
  hideViewedFiles,
  getAnnotationCount,
  stagedFiles,
  scrollHighlightIndex,
  repoRoot,
  getSectionEntry,
  onStageFile,
  stagingFile,
  showStageControls = true,
  markdownPreviewedPaths,
}) => {
  const paddingLeft = diffFileTreeIndent(node.depth);

  if (node.type === "folder") {
    if (
      !hasVisibleChildren(node, viewedFiles, activeFileIndex, hideViewedFiles)
    ) {
      return null;
    }

    const isExpanded = expandedFolders.has(node.path);

    return (
      <>
        <DiffFileTreeFolderRow
          node={node}
          isExpanded={isExpanded}
          onToggle={() => {
            onToggleFolder(node.path);
          }}
        />
        {isExpanded &&
          node.children?.map((child) => (
            <FileTreeNodeItem
              key={child.type === "file" ? child.path : `folder:${child.path}`}
              node={child}
              expandedFolders={expandedFolders}
              onToggleFolder={onToggleFolder}
              activeFileIndex={activeFileIndex}
              onSelectFile={onSelectFile}
              onDoubleClickFile={onDoubleClickFile}
              viewedFiles={viewedFiles}
              onToggleViewed={onToggleViewed}
              showViewedControls={showViewedControls}
              hideViewedFiles={hideViewedFiles}
              getAnnotationCount={getAnnotationCount}
              stagedFiles={stagedFiles}
              scrollHighlightIndex={scrollHighlightIndex}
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
  }

  // File node
  const isActive = node.fileIndex === activeFileIndex;
  const isScrollActive =
    !isActive &&
    scrollHighlightIndex !== null &&
    scrollHighlightIndex !== undefined &&
    node.fileIndex === scrollHighlightIndex;
  const isViewed = viewedFiles.has(node.path);
  const isStaged = stagedFiles.has(node.path);
  const annotationCount = getAnnotationCount(node.path);
  // Since-base mode: sidecar-driven markers (U for untracked, staged dot,
  // stage button) replace the legacy staged treatment for this row.
  const sectionEntry = getSectionEntry?.(node.path);
  const sinceBaseMode =
    getSectionEntry !== null && getSectionEntry !== undefined;
  const isUntracked = sectionEntry?.group === "untracked";
  // isStaged comes from the EFFECTIVE set (sidecar + session overrides) —
  // the sidecar's own snapshot flag must never be ORed back in, or a file
  // unstaged this session would render staged and invert the next toggle.
  const isStageable =
    sinceBaseMode &&
    !!onStageFile &&
    sectionEntry !== null &&
    sectionEntry !== undefined &&
    sectionEntry.group !== "committed";

  if (hideViewedFiles && isViewed && !isActive) {
    return null;
  }

  const renderContextMenuRoot = () => (
    <ContextMenu.Root>
      <ContextMenu.Trigger
        aria-label="Open file"
        render={
          <SelectableCard
            aria-label="Open file"
            actionLabel={`Open ${node.path}`}
            onClick={() => {
              onSelectFile(defined(node.fileIndex));
            }}
            onDoubleClick={() => onDoubleClickFile?.(defined(node.fileIndex))}
            className={`file-tree-item group w-full text-left ${(() => {
              if (isActive) {
                return "active";
              }

              if (isScrollActive) {
                return "scroll-active";
              }

              return "";
            })()} ${annotationCount > 0 ? "has-annotations" : ""} ${isStaged && !sinceBaseMode ? "staged" : ""}`}
            style={{ paddingLeft }}
          />
        }
      >
        {/* Leading rail: [view][add][letter] then name — same anatomy as
              the sections view rows. View reveals on hover / when active; the
              stage control (since-base mode only) and letter are always shown.
              Name inherits the row font; letter/counts stay the small size. */}
        <DiffFileTreeFileRowContent
          file={defined(node.file)}
          name={node.name}
          untracked={isUntracked}
          afterName={
            <>
              {markdownPreviewedPaths?.has(node.path) === true && (
                <span
                  data-file-tree-markdown-preview=""
                  className="text-primary/80 ml-1 inline-flex flex-shrink-0"
                  title="Shown rendered"
                >
                  <svg
                    className="h-3 w-3"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"
                    />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                  <span className="sr-only">(rendered)</span>
                </span>
              )}
              <AnnotationBadge count={annotationCount} />
              <QuestionBadge filePath={node.path} />
            </>
          }
          leading={
            <>
              {showViewedControls && (
                <ViewedControl
                  isViewed={isViewed}
                  onToggle={
                    onToggleViewed
                      ? () => {
                          onToggleViewed(node.path);
                        }
                      : undefined
                  }
                  forceVisible={isActive}
                />
              )}
              {showStageControls &&
                (() => {
                  if (sinceBaseMode && (isStageable || isStaged)) {
                    return (
                      <StageControl
                        isStaged={isStaged}
                        isStaging={stagingFile === node.path}
                        onStage={
                          onStageFile
                            ? () => {
                                onStageFile(node.path);
                              }
                            : undefined
                        }
                      />
                    );
                  }

                  if (sinceBaseMode && sectionEntry?.group === "committed") {
                    return <CommittedDot />;
                  }

                  if (sinceBaseMode && onStageFile) {
                    return (
                      <span
                        className="h-4 w-4 flex-shrink-0"
                        aria-hidden="true"
                      />
                    );
                  }

                  if (isStaged && !sinceBaseMode) {
                    return (
                      <span
                        className="text-primary flex w-4 flex-shrink-0 items-center justify-center text-[10px] font-medium"
                        title="Staged (git add)"
                      >
                        +
                      </span>
                    );
                  }

                  return null;
                })()}
            </>
          }
        />
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50">
          <ContextMenu.Popup className="bg-popover text-popover-foreground border-border min-w-[160px] overflow-hidden rounded border py-1 shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0">
            <ContextMenu.Item
              onClick={() => {
                void copyTextToClipboard(node.path);
              }}
              className="text-foreground/80 data-[highlighted]:bg-muted data-[highlighted]:text-foreground mx-1 flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs outline-none"
            >
              Copy path
            </ContextMenu.Item>
            <ContextMenu.Item
              onClick={() => {
                void copyTextToClipboard(node.name);
              }}
              className="text-foreground/80 data-[highlighted]:bg-muted data-[highlighted]:text-foreground mx-1 flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs outline-none"
            >
              Copy filename
            </ContextMenu.Item>
            {hasText(repoRoot) && (
              <ContextMenu.Item
                onClick={() => {
                  void copyTextToClipboard(
                    `${repoRoot.replace(/\/$/u, "")}/${node.path}`
                  );
                }}
                className="text-foreground/80 data-[highlighted]:bg-muted data-[highlighted]:text-foreground mx-1 flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs outline-none"
              >
                Copy full path
              </ContextMenu.Item>
            )}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
  return renderContextMenuRoot();
};
