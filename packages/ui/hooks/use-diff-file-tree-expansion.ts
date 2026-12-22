import { useCallback, useMemo, useState } from "react";

import { getAllFolderPaths, getAncestorPaths } from "../utils/diff-file-tree";
import type {
  DiffFileTreeFile,
  DiffFileTreeNode,
} from "../utils/diff-file-tree";
import { hasText } from "../utils/values";

/** Which folders start open: every folder (the review's behavior), none, or
 * an explicit list of folder paths (`DiffFileTreeNode.path`). */
export type DiffFileTreeDefaultExpanded = "all" | "none" | readonly string[];

const initialSet = (
  allFolderPaths: string[],
  defaultExpanded: DiffFileTreeDefaultExpanded
): Set<string> => {
  if (defaultExpanded === "all") {
    return new Set(allFolderPaths);
  }
  if (defaultExpanded === "none") {
    return new Set();
  }
  return new Set(defaultExpanded);
};

const revealPath = (folders: Set<string>, path: string | null | undefined) => {
  if (hasText(path)) {
    for (const parent of getAncestorPaths(path)) {
      folders.add(parent);
    }
  }
  return folders;
};
/**
 * Folder open/closed state for a diff file tree, shared by the review's
 * FileTree and the embeddable DiffFileTree:
 * - starts from `defaultExpanded` and resets to it whenever `tree` changes
 *   identity (a new diff), so pass a memoized tree;
 * - keeps every ancestor of `activePath` open, so moving the selection always
 *   reveals the selected file.
 */
export const useDiffFileTreeExpansion = <F extends DiffFileTreeFile>(
  tree: DiffFileTreeNode<F>[],
  activePath: string | null | undefined,
  defaultExpanded: DiffFileTreeDefaultExpanded = "all"
) => {
  const allFolderPaths = useMemo(() => getAllFolderPaths(tree), [tree]);
  const [expandedFolders, setExpandedFolders] = useState(() =>
    revealPath(initialSet(allFolderPaths, defaultExpanded), activePath)
  );
  const [previous, setPrevious] = useState({ tree, activePath });
  if (tree !== previous.tree || activePath !== previous.activePath) {
    setPrevious({ tree, activePath });
    const folders =
      tree === previous.tree
        ? new Set(expandedFolders)
        : initialSet(allFolderPaths, defaultExpanded);
    setExpandedFolders(revealPath(folders, activePath));
  }

  const toggleFolder = useCallback((path: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const setFolderExpanded = useCallback((path: string, expanded: boolean) => {
    setExpandedFolders((prev) => {
      if (prev.has(path) === expanded) {
        return prev;
      }
      const next = new Set(prev);
      if (expanded) {
        next.add(path);
      } else {
        next.delete(path);
      }
      return next;
    });
  }, []);

  const areAllFoldersExpanded =
    allFolderPaths.length > 0 &&
    allFolderPaths.every((path) => expandedFolders.has(path));

  const toggleAllFolders = useCallback(() => {
    setExpandedFolders(
      areAllFoldersExpanded ? new Set() : new Set(allFolderPaths)
    );
  }, [allFolderPaths, areAllFoldersExpanded]);

  return {
    expandedFolders,
    allFolderPaths,
    areAllFoldersExpanded,
    toggleFolder,
    setFolderExpanded,
    toggleAllFolders,
  };
};
