import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import nodePath from "node:path";

import {
  formatDiffMetadataPathToken,
  formatPatchPathToken,
  parseDiffFilePathLines,
  parseDiffGitHeader,
  parseDiffMetadataPathLines,
  parseDiffMetadataPathToken,
  parsePatchPathToken,
} from "./diff-paths";
import { hasValue } from "./project.ts";
import { getFileBrowserMaxFiles } from "./resolve-file";
import { validateFilePath } from "./review-core";

const SKIP_DIRS = new Set([
  ".git",
  ".jj",
  "node_modules",
  ".turbo",
  ".next",
  "dist",
  "build",
  "coverage",
]);

const VCS_MARKERS = [".jj", ".git"] as const;

export interface WorkspacePathEntry {
  label: string;
}

export interface WorkspacePatchEntry {
  label: string;
  selected: boolean;
  rawPatch: string;
  gitRef?: string;
  error?: string;
}

export interface WorkspacePathResolution<T extends WorkspacePathEntry> {
  repo: T;
  repoRelativePath: string;
}

export interface WorkspacePatchAggregate {
  rawPatch: string;
  gitRef: string;
  errors: string[];
}

export const normalizeWorkspacePath = (path: string): string =>
  path.replaceAll("\\", "/").replace(/^\/+/u, "");

const prefixRepoPath = (label: string, filePath: string): string => {
  if (filePath === "/dev/null") {
    return filePath;
  }
  const normalizedFilePath = normalizeWorkspacePath(filePath);
  return `${normalizeWorkspacePath(label)}/${normalizedFilePath}`;
};

const rewritePatchLine = (line: string, label: string): string => {
  if (line.startsWith("--- ")) {
    const parsed = parsePatchPathToken(line.slice(4), "a");
    if (parsed === "/dev/null") {
      return line;
    }
    if (hasValue(parsed)) {
      return `--- ${formatPatchPathToken("a", prefixRepoPath(label, parsed))}`;
    }
    return line;
  }

  if (line.startsWith("+++ ")) {
    const parsed = parsePatchPathToken(line.slice(4), "b");
    if (parsed === "/dev/null") {
      return line;
    }
    if (hasValue(parsed)) {
      return `+++ ${formatPatchPathToken("b", prefixRepoPath(label, parsed))}`;
    }
    return line;
  }

  if (line.startsWith("rename from ")) {
    const parsed = parseDiffMetadataPathToken(
      line.slice("rename from ".length)
    );
    if (parsed === "/dev/null") {
      return line;
    }
    return `rename from ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }
  if (line.startsWith("rename to ")) {
    const parsed = parseDiffMetadataPathToken(line.slice("rename to ".length));
    if (parsed === "/dev/null") {
      return line;
    }
    return `rename to ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }
  if (line.startsWith("copy from ")) {
    const parsed = parseDiffMetadataPathToken(line.slice("copy from ".length));
    if (parsed === "/dev/null") {
      return line;
    }
    return `copy from ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }
  if (line.startsWith("copy to ")) {
    const parsed = parseDiffMetadataPathToken(line.slice("copy to ".length));
    if (parsed === "/dev/null") {
      return line;
    }
    return `copy to ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }

  return line;
};

const rewritePatchChunk = (chunk: string, label: string): string => {
  const lines = chunk.split("\n");
  const fromFileLines = parseDiffFilePathLines(lines);
  const fromMetadata = parseDiffMetadataPathLines(lines);
  const fromHeader = parseDiffGitHeader(lines[0] ?? "");
  const oldPath =
    fromFileLines.oldPath ?? fromMetadata.oldPath ?? fromHeader.oldPath;
  const newPath =
    fromFileLines.newPath ?? fromMetadata.newPath ?? fromHeader.newPath;
  const headerOldPath = oldPath ?? newPath;
  const headerNewPath = newPath ?? oldPath;

  if (
    lines[0]?.startsWith("diff --git ") === true &&
    hasValue(headerOldPath) &&
    hasValue(headerNewPath)
  ) {
    const prefixedOld = prefixRepoPath(label, headerOldPath);
    const prefixedNew = prefixRepoPath(label, headerNewPath);
    lines[0] = `diff --git ${formatPatchPathToken("a", prefixedOld)} ${formatPatchPathToken("b", prefixedNew)}`;
  }

  return lines
    .map((line, index) => (index === 0 ? line : rewritePatchLine(line, label)))
    .join("\n");
};

export const prefixWorkspacePatchPaths = (
  rawPatch: string,
  label: string
): string => {
  if (!rawPatch.trim()) {
    return rawPatch;
  }
  if (!rawPatch.includes("diff --git ")) {
    return rawPatch
      .split("\n")
      .map((line) => rewritePatchLine(line, label))
      .join("\n");
  }

  const chunks = rawPatch.split(/^diff --git /mu);
  const prefix = chunks.shift() ?? "";
  return (
    prefix +
    chunks
      .map((chunk) => rewritePatchChunk(`diff --git ${chunk}`, label))
      .join("")
  );
};

export const resolveWorkspaceFilePath = <T extends WorkspacePathEntry>(
  repos: T[],
  prefixedPath: string
): WorkspacePathResolution<T> | null => {
  const normalizedPath = normalizeWorkspacePath(prefixedPath);
  validateFilePath(normalizedPath);

  const sorted = repos.toSorted((a, b) => b.label.length - a.label.length);

  for (const repo of sorted) {
    const label = normalizeWorkspacePath(repo.label);
    const prefix = `${label}/`;
    if (normalizedPath.startsWith(prefix)) {
      const repoRelativePath = normalizedPath.slice(prefix.length);
      if (!repoRelativePath) {
        return null;
      }
      return {
        repo,
        repoRelativePath,
      };
    }
  }

  return null;
};

const hasVcsMarker = (dirPath: string): boolean =>
  VCS_MARKERS.some((marker) => existsSync(nodePath.resolve(dirPath, marker)));

const resolveDirectoryRealPath = (path: string): string | null => {
  try {
    if (!statSync(path).isDirectory()) {
      return null;
    }
    return realpathSync(path);
  } catch {
    return null;
  }
};

const compareDirentsByName = (a: Dirent, b: Dirent): number => {
  if (a.name < b.name) {
    return -1;
  }
  if (a.name > b.name) {
    return 1;
  }
  return 0;
};

interface WorkspaceScanState {
  visitedRealPaths: Set<string>;
  readonly limit: number;
}

const collectWorkspaceRepos = (
  root: string,
  current: string,
  state: WorkspaceScanState,
  results: string[]
): void => {
  if (state.visitedRealPaths.size >= state.limit) {
    return;
  }
  const realPath = resolveDirectoryRealPath(current);
  if (!hasValue(realPath) || state.visitedRealPaths.has(realPath)) {
    return;
  }
  state.visitedRealPaths.add(realPath);

  let entries: Dirent[];
  try {
    entries = readdirSync(current, { withFileTypes: true }).toSorted(
      compareDirentsByName
    );
  } catch {
    return;
  }

  if (current !== root && hasVcsMarker(current)) {
    results.push(current);
    return;
  }

  for (const entry of entries) {
    if (state.visitedRealPaths.size >= state.limit) {
      return;
    }
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue;
    }
    collectWorkspaceRepos(
      root,
      nodePath.resolve(current, entry.name),
      state,
      results
    );
  }
};

/**
 * Discovers the first Git, GitButler, or JJ repository below each workspace path.
 *
 * Directory symlinks and junctions are followed while their logical paths are
 * retained for labels and file routing. Each canonical directory is traversed
 * at most once, so cycles and duplicate aliases cannot duplicate repositories.
 * Unreadable, broken, and non-directory entries are ignored.
 *
 * The walk visits at most `PLANNOTATOR_FILE_BROWSER_MAX_FILES` directories.
 * Symlinks may legitimately lead outside the workspace root (that is how
 * symlinked repos are discovered), so a link into a huge unrelated tree cannot
 * be fenced by path — the visit budget is what keeps discovery from scanning
 * indefinitely before the server starts.
 */
export const discoverWorkspaceRepoPaths = (root: string): string[] => {
  const resolvedRoot = nodePath.resolve(root);
  const results: string[] = [];
  collectWorkspaceRepos(
    resolvedRoot,
    resolvedRoot,
    { visitedRealPaths: new Set<string>(), limit: getFileBrowserMaxFiles() },
    results
  );
  return results.toSorted();
};

const buildRepoLabel = (
  root: string,
  cwd: string,
  used: Set<string>
): string => {
  const rel = normalizeWorkspacePath(nodePath.relative(root, cwd));
  const preferred = rel && rel !== "" ? rel : nodePath.basename(cwd);
  if (!used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }

  const fallback = normalizeWorkspacePath(nodePath.basename(cwd));
  if (!used.has(fallback)) {
    used.add(fallback);
    return fallback;
  }

  let counter = 2;
  let next = `${fallback}-${counter}`;
  while (used.has(next)) {
    counter += 1;
    next = `${fallback}-${counter}`;
  }
  used.add(next);
  return next;
};

export const buildWorkspaceRepoLabels = (
  root: string,
  repoPaths: string[]
): string[] => {
  const resolvedRoot = nodePath.resolve(root);
  const usedLabels = new Set<string>();
  return repoPaths.map((cwd) => buildRepoLabel(resolvedRoot, cwd, usedLabels));
};

export const aggregateWorkspacePatch = (
  repos: WorkspacePatchEntry[]
): WorkspacePatchAggregate => {
  const selected = repos.filter((repo) => repo.selected);
  const trimmedPatches = selected
    .map((repo) => repo.rawPatch)
    .filter((patch) => patch.trim().length > 0)
    .map((patch) => patch.replace(/\n+$/u, ""));
  return {
    rawPatch: trimmedPatches.join("\n\n"),
    gitRef:
      selected
        .map((repo) => (hasValue(repo.gitRef) ? repo.gitRef : repo.label))
        .filter(Boolean)
        .join(" | ") || "Workspace review",
    errors: repos.flatMap((repo) =>
      hasValue(repo.error) ? [`${repo.label}: ${repo.error}`] : []
    ),
  };
};
