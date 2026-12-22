import { isRecord } from "@plannotator/core/project";
import type {
  WorkspaceFileStatus,
  WorkspaceStatusPayload,
} from "@plannotator/core/workspace-status-types";

import type { VaultNode } from "../types";

const statuses = new Set<string>([
  "modified",
  "added",
  "deleted",
  "renamed",
  "copied",
  "typechange",
  "conflicted",
  "untracked",
] satisfies WorkspaceFileStatus[]);

const isFileChange = (change: unknown): boolean =>
  isRecord(change) &&
  typeof change.path === "string" &&
  typeof change.repoRelativePath === "string" &&
  (change.oldPath === undefined || typeof change.oldPath === "string") &&
  typeof change.status === "string" &&
  statuses.has(change.status) &&
  typeof change.additions === "number" &&
  typeof change.deletions === "number" &&
  typeof change.staged === "boolean" &&
  typeof change.unstaged === "boolean";

const isWorkspaceStatus = (status: unknown): status is WorkspaceStatusPayload =>
  isRecord(status) &&
  typeof status.available === "boolean" &&
  typeof status.rootPath === "string" &&
  (status.repoRoot === undefined || typeof status.repoRoot === "string") &&
  (status.error === undefined || typeof status.error === "string") &&
  isRecord(status.files) &&
  Object.values(status.files).every(isFileChange) &&
  isRecord(status.totals) &&
  typeof status.totals.files === "number" &&
  typeof status.totals.additions === "number" &&
  typeof status.totals.deletions === "number";

const isTree = (nodes: unknown): nodes is VaultNode[] =>
  Array.isArray(nodes) &&
  nodes.every(
    (node: unknown) =>
      isRecord(node) &&
      typeof node.name === "string" &&
      typeof node.path === "string" &&
      (node.type === "folder" || node.type === "file") &&
      (node.children === undefined || isTree(node.children))
  );

export const readFileTree = (data: unknown) => {
  if (!isRecord(data) || !isTree(data.tree)) {
    const error =
      isRecord(data) && typeof data.error === "string"
        ? data.error
        : "Failed to load";
    return { tree: [], error, workspaceStatus: undefined };
  }
  return {
    tree: data.tree,
    error: typeof data.error === "string" ? data.error : "",
    workspaceStatus: isWorkspaceStatus(data.workspaceStatus)
      ? data.workspaceStatus
      : undefined,
  };
};
