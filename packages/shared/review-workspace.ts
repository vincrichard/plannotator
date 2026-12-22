import nodePath from "node:path";

import type {
  WorkspaceChildVcsType,
  WorkspaceReviewPromptContext,
} from "@plannotator/core/review-prompt";

import { hasValue } from "./project.ts";
import type {
  DiffOption,
  DiffResult,
  DiffSide,
  DiffType,
  FileBytesRead,
  GitContext,
  GitDiffOptions,
} from "./review-core";
import {
  aggregateWorkspacePatch,
  buildWorkspaceRepoLabels,
  discoverWorkspaceRepoPaths,
  normalizeWorkspacePath,
  prefixWorkspacePatchPaths,
  resolveWorkspaceFilePath,
} from "./review-workspace-node";
import { sequential } from "./single-flight";

export type WorkspaceDiffType =
  | "workspace-current"
  | "workspace-staged"
  | "workspace-unstaged"
  | "workspace-last";

// The prompt-context types moved to @plannotator/core/review-prompt
// (browser-safe); re-exported so existing importers keep working unchanged.

export type {
  WorkspaceChildVcsType,
  WorkspacePromptRepoContext,
  WorkspaceReviewPromptContext,
} from "@plannotator/core/review-prompt";

export interface WorkspaceRepoState {
  id: string;
  label: string;
  cwd: string;
  selected: boolean;
  vcsType?: WorkspaceChildVcsType;
  diffType?: DiffType;
  gitContext?: GitContext;
  diffOptions?: DiffOption[];
  error?: string;
}

export interface WorkspaceRepoRuntimeState extends WorkspaceRepoState {
  rawPatch: string;
  gitRef: string;
}

export interface WorkspaceReviewState {
  mode: "workspace";
  root: string;
  diffType: WorkspaceDiffType;
  diffOptions: DiffOption[];
  repos: WorkspaceRepoState[];
}

export interface WorkspaceReviewRuntime {
  /** Best-effort provider detection used to fail closed when context loading fails. */
  detectVcsType?: (cwd?: string) => Promise<string | undefined>;
  getVcsContext: (cwd?: string) => Promise<GitContext>;
  runVcsDiff: (
    diffType: DiffType,
    defaultBranch?: string,
    cwd?: string,
    options?: GitDiffOptions
  ) => Promise<DiffResult>;
  getVcsFileContentsForDiff: (
    diffType: DiffType,
    defaultBranch: string,
    filePath: string,
    oldPath?: string,
    cwd?: string
  ) => Promise<{ oldContent: string | null; newContent: string | null }>;
  /** Byte reader for image previews; absent means the preview is unavailable. */
  getVcsFileBytesForDiff?: (
    diffType: DiffType,
    defaultBranch: string,
    filePath: string,
    oldPath: string | undefined,
    side: DiffSide,
    maxBytes: number,
    cwd?: string
  ) => Promise<FileBytesRead>;
  canStageFiles: (diffType: string, cwd?: string) => Promise<boolean>;
  stageFile: (
    diffType: string,
    filePath: string,
    cwd?: string
  ) => Promise<void>;
  unstageFile: (
    diffType: string,
    filePath: string,
    cwd?: string
  ) => Promise<void>;
  /** Optional staleness fingerprint probe (see vcs-core). Absent or `null`
   * results are treated as always-fresh. */
  getVcsDiffFingerprint?: (
    diffType: DiffType,
    defaultBranch?: string,
    cwd?: string,
    options?: GitDiffOptions
  ) => Promise<string | null>;
}

export interface WorkspaceReviewBuildOptions {
  requestedDiffType?: DiffType | WorkspaceDiffType | undefined;
  configuredDiffType?: DiffType | undefined;
  hideWhitespace?: boolean | undefined;
}

export interface WorkspaceDiffSnapshot {
  rawPatch: string;
  gitRef: string;
  error?: string;
}

const WORKSPACE_CURRENT: DiffOption = {
  id: "workspace-current",
  label: "Current changes",
};
const WORKSPACE_STAGED: DiffOption = {
  id: "workspace-staged",
  label: "Staged changes",
};
const WORKSPACE_UNSTAGED: DiffOption = {
  id: "workspace-unstaged",
  label: "Unstaged changes",
};
const WORKSPACE_LAST: DiffOption = {
  id: "workspace-last",
  label: "Last change",
};

const WORKSPACE_DIFF_TYPES = new Set<string>([
  "workspace-current",
  "workspace-staged",
  "workspace-unstaged",
  "workspace-last",
]);

const isWorkspaceDiffType = (
  value: string | undefined
): value is WorkspaceDiffType =>
  hasValue(value) && WORKSPACE_DIFF_TYPES.has(value);

const normalizeVcsType = (
  value: string | undefined
): WorkspaceChildVcsType | undefined =>
  value === "git" || value === "gitbutler" || value === "jj"
    ? value
    : undefined;

export const mapWorkspaceModeToRepoDiffType = (
  workspaceDiffType: WorkspaceDiffType,
  vcsType: WorkspaceChildVcsType | undefined
): DiffType | null => {
  if (vcsType === "jj") {
    if (workspaceDiffType === "workspace-current") {
      return "jj-current";
    } else if (workspaceDiffType === "workspace-last") {
      return "jj-last";
    }

    return null;
  }

  if (vcsType === "gitbutler") {
    return workspaceDiffType === "workspace-current"
      ? "gitbutler:workspace"
      : null;
  }

  if (vcsType === "git") {
    switch (workspaceDiffType) {
      case "workspace-current": {
        return "uncommitted";
      }
      case "workspace-staged": {
        return "staged";
      }
      case "workspace-unstaged": {
        return "unstaged";
      }
      case "workspace-last": {
        return "last-commit";
      }
      default: {
        break;
      }
    }
  }

  return null;
};

export const mapRepoDiffTypeToWorkspaceMode = (
  diffType: DiffType | WorkspaceDiffType | undefined
): WorkspaceDiffType | undefined => {
  if (isWorkspaceDiffType(diffType)) {
    return diffType;
  }
  if (
    diffType === "uncommitted" ||
    diffType === "jj-current" ||
    diffType === "gitbutler:workspace"
  ) {
    return "workspace-current";
  } else if (diffType === "staged") {
    return "workspace-staged";
  } else if (diffType === "unstaged") {
    return "workspace-unstaged";
  } else if (diffType === "last-commit" || diffType === "jj-last") {
    return "workspace-last";
  }

  return undefined;
};

export const workspaceModeAvailable = (
  repos: WorkspaceRepoRuntimeState[],
  diffType: WorkspaceDiffType
): boolean => {
  if (diffType === "workspace-staged" || diffType === "workspace-unstaged") {
    const detectedRepos = repos.filter((repo) => repo.vcsType);
    return (
      detectedRepos.length > 0 &&
      detectedRepos.every((repo) => repo.vcsType === "git")
    );
  }
  if (diffType === "workspace-last") {
    return repos.every((repo) => repo.vcsType !== "gitbutler");
  }
  return true;
};

export const resolveWorkspaceInitialDiffType = (
  repos: WorkspaceRepoRuntimeState[],
  requested?: DiffType | WorkspaceDiffType,
  configured?: DiffType
): WorkspaceDiffType => {
  for (const candidate of [
    mapRepoDiffTypeToWorkspaceMode(requested),
    mapRepoDiffTypeToWorkspaceMode(configured),
    "workspace-current" as const,
  ]) {
    if (candidate && workspaceModeAvailable(repos, candidate)) {
      return candidate;
    }
  }
  return "workspace-current";
};

export const getWorkspaceDiffOptions = (
  repos: WorkspaceRepoRuntimeState[]
): DiffOption[] => {
  const options = [WORKSPACE_CURRENT];
  if (workspaceModeAvailable(repos, "workspace-staged")) {
    options.push(WORKSPACE_STAGED, WORKSPACE_UNSTAGED);
  }
  if (workspaceModeAvailable(repos, "workspace-last")) {
    options.push(WORKSPACE_LAST);
  }
  return options;
};

const aggregateRepos = (
  repos: WorkspaceRepoRuntimeState[]
): WorkspaceDiffSnapshot => {
  const aggregate = aggregateWorkspacePatch(repos);
  return {
    rawPatch: aggregate.rawPatch,
    gitRef: aggregate.gitRef,
    ...(aggregate.errors.length > 0
      ? { error: aggregate.errors.join("\n") }
      : {}),
  };
};

// Guards a normalizeWorkspacePath(relative(...)) result: on Windows,
// path.relative cannot relativize across drives and returns the target's
// absolute path instead (after backslash normalization, e.g. "L:/other/..."),
// which must be treated as escaping the repo the same as "..".
export const isRepoRelative = (rel: string): boolean =>
  Boolean(rel) &&
  !rel.startsWith("..") &&
  !rel.startsWith("/") &&
  !/^[A-Za-z]:/u.test(rel);

const normalizeAgentPath = (
  root: string,
  repos: WorkspaceRepoRuntimeState[],
  filePath: string
): string => {
  const normalized = normalizeWorkspacePath(filePath);
  if (resolveWorkspaceFilePath(repos, normalized)) {
    return normalized;
  }

  const sorted = repos.toSorted((a, b) => b.cwd.length - a.cwd.length);
  for (const repo of sorted) {
    const rel = normalizeWorkspacePath(nodePath.relative(repo.cwd, filePath));
    if (isRepoRelative(rel)) {
      return `${normalizeWorkspacePath(repo.label)}/${rel}`;
    }
  }

  const rootRel = normalizeWorkspacePath(nodePath.relative(root, filePath));
  if (isRepoRelative(rootRel) && resolveWorkspaceFilePath(repos, rootRel)) {
    return rootRel;
  }

  const changedRepos = repos.filter(
    (repo) => repo.selected && repo.rawPatch.trim().length > 0
  );
  const [onlyChangedRepo] = changedRepos;
  if (
    !nodePath.isAbsolute(filePath) &&
    changedRepos.length === 1 &&
    onlyChangedRepo &&
    normalized &&
    !normalized.startsWith("..")
  ) {
    return `${normalizeWorkspacePath(onlyChangedRepo.label)}/${normalized}`;
  }

  if (isRepoRelative(rootRel)) {
    return rootRel;
  }
  return normalized;
};

export class WorkspaceReviewSession implements WorkspaceReviewState {
  readonly mode = "workspace" as const;
  readonly root: string;
  repos: WorkspaceRepoRuntimeState[];
  diffType: WorkspaceDiffType;
  diffOptions: DiffOption[];
  rawPatch: string;
  gitRef: string;
  error?: string | undefined;
  hideWhitespace: boolean;

  private readonly runtime: WorkspaceReviewRuntime;
  private constructor(
    runtime: WorkspaceReviewRuntime,
    root: string,
    repos: WorkspaceRepoRuntimeState[],
    diffType: WorkspaceDiffType,
    hideWhitespace: boolean
  ) {
    this.runtime = runtime;
    this.root = nodePath.resolve(root);
    this.repos = repos;
    this.diffType = diffType;
    this.hideWhitespace = hideWhitespace;
    this.diffOptions = getWorkspaceDiffOptions(repos);
    const snapshot = aggregateRepos(repos);
    this.rawPatch = snapshot.rawPatch;
    this.gitRef = snapshot.gitRef;
    this.error = snapshot.error;
  }

  static async create(
    runtime: WorkspaceReviewRuntime,
    root: string,
    options: WorkspaceReviewBuildOptions = {}
  ): Promise<WorkspaceReviewSession> {
    const resolvedRoot = nodePath.resolve(root);
    const repoPaths = discoverWorkspaceRepoPaths(resolvedRoot);
    const labels = buildWorkspaceRepoLabels(resolvedRoot, repoPaths);

    const repos = await Promise.all(
      repoPaths.map(async (cwd, index) => {
        const label = labels[index] ?? cwd;
        try {
          const gitContext = await runtime.getVcsContext(cwd);
          const vcsType = normalizeVcsType(gitContext.vcsType);
          return {
            id: `repo-${index + 1}`,
            label,
            cwd,
            selected: false,
            ...(vcsType === undefined ? {} : { vcsType }),
            gitContext,
            diffOptions: gitContext.diffOptions,
            rawPatch: "",
            gitRef: "",
          } satisfies WorkspaceRepoRuntimeState;
        } catch (error) {
          let vcsType: WorkspaceChildVcsType | undefined;
          try {
            vcsType = normalizeVcsType(await runtime.detectVcsType?.(cwd));
          } catch {
            // Preserve the original context error; detection is only a safety hint.
          }
          return {
            id: `repo-${index + 1}`,
            label,
            cwd,
            selected: false,
            ...(vcsType === undefined ? {} : { vcsType }),
            rawPatch: "",
            gitRef: "",
            error: error instanceof Error ? error.message : String(error),
          } satisfies WorkspaceRepoRuntimeState;
        }
      })
    );

    const diffType = resolveWorkspaceInitialDiffType(
      repos.filter((repo) => repo.vcsType),
      options.requestedDiffType,
      options.configuredDiffType
    );
    const session = new WorkspaceReviewSession(
      runtime,
      resolvedRoot,
      repos,
      diffType,
      options.hideWhitespace ?? false
    );
    await session.rebuild({ diffType, hideWhitespace: options.hideWhitespace });
    return session;
  }

  async rebuild(
    options: {
      diffType?: DiffType | WorkspaceDiffType | undefined;
      hideWhitespace?: boolean | undefined;
    } = {}
  ): Promise<WorkspaceDiffSnapshot> {
    const requestedMode =
      mapRepoDiffTypeToWorkspaceMode(options.diffType) ?? this.diffType;
    if (!workspaceModeAvailable(this.repos, requestedMode)) {
      throw new Error(`Workspace diff mode is not available: ${requestedMode}`);
    }

    if (typeof options.hideWhitespace === "boolean") {
      this.hideWhitespace = options.hideWhitespace;
    }

    const repos = await Promise.all(
      this.repos.map(async (repo): Promise<WorkspaceRepoRuntimeState> => {
        if (!repo.vcsType || !repo.gitContext) {
          return { ...repo, selected: false, rawPatch: "", gitRef: "" };
        }

        const repoDiffType = mapWorkspaceModeToRepoDiffType(
          requestedMode,
          repo.vcsType
        );
        if (!hasValue(repoDiffType)) {
          const { diffType: _droppedDiffType, ...repoWithoutDiffType } = repo;
          return {
            ...repoWithoutDiffType,
            selected: false,
            rawPatch: "",
            gitRef: "",
            error: `Workspace diff mode ${requestedMode} is not available for ${repo.vcsType}`,
          };
        }

        try {
          const diff = await this.runtime.runVcsDiff(
            repoDiffType,
            repo.gitContext.defaultBranch,
            repo.cwd,
            {
              hideWhitespace: this.hideWhitespace,
            }
          );
          const { error: _droppedError, ...repoWithoutError } = repo;
          return {
            ...repoWithoutError,
            selected: !!diff.patch.trim(),
            diffType: repoDiffType,
            rawPatch: prefixWorkspacePatchPaths(diff.patch, repo.label),
            gitRef: diff.label,
            ...(diff.error === undefined ? {} : { error: diff.error }),
          };
        } catch (error) {
          return {
            ...repo,
            selected: false,
            diffType: repoDiffType,
            rawPatch: "",
            gitRef: "",
            error: error instanceof Error ? error.message : String(error),
          };
        }
      })
    );

    this.repos = repos;
    this.diffType = requestedMode;
    this.diffOptions = getWorkspaceDiffOptions(repos);
    const snapshot = aggregateRepos(repos);
    this.rawPatch = snapshot.rawPatch;
    this.gitRef = snapshot.gitRef;
    this.error = snapshot.error;
    return snapshot;
  }

  /** Combined staleness fingerprint across EVERY child repo (selected or not —
   * a repo with no changes at snapshot time still alters the workspace diff if
   * it gains changes later). `null` when the runtime has no fingerprint probe. */
  async getFingerprint(): Promise<string | null> {
    const probe = this.runtime.getVcsDiffFingerprint;
    if (!probe) {
      return null;
    }
    const parts: string[] = ["workspace", this.diffType];
    for await (const repo of sequential(this.repos)) {
      if (!repo.vcsType || !repo.gitContext) {
        continue;
      }
      const repoDiffType =
        repo.diffType ??
        mapWorkspaceModeToRepoDiffType(this.diffType, repo.vcsType);
      if (!hasValue(repoDiffType)) {
        continue;
      }
      const fingerprint = await probe(
        repoDiffType,
        repo.gitContext.defaultBranch,
        repo.cwd,
        {
          hideWhitespace: this.hideWhitespace,
        }
      );
      // "unknown" is stable across probes, so an unfingerprintable child never
      // flip-flops the combined result.
      parts.push(`${repo.id}=${fingerprint ?? "unknown"}`);
    }
    return parts.join("|");
  }

  getPromptContext(): WorkspaceReviewPromptContext {
    return {
      root: this.root,
      repos: this.repos
        .filter(
          (repo) =>
            (repo.selected && repo.rawPatch.trim().length > 0) ||
            hasValue(repo.error)
        )
        .map((repo) => ({
          label: repo.label,
          cwd: repo.cwd,
          changed: repo.selected && !!repo.rawPatch.trim(),
          ...(repo.vcsType === undefined ? {} : { vcsType: repo.vcsType }),
          gitRef: repo.gitRef,
          ...(repo.error === undefined ? {} : { error: repo.error }),
        })),
    };
  }

  normalizeAnnotationPath(filePath: string): string {
    return normalizeAgentPath(this.root, this.repos, filePath);
  }

  /** Map workspace display paths onto one child repository's diff. */
  private resolveFileTarget(filePath: string, oldPath?: string) {
    const resolved = resolveWorkspaceFilePath(this.repos, filePath);
    if (!resolved) {
      throw new Error("File is not part of this workspace review");
    }

    const resolvedOld = hasValue(oldPath)
      ? resolveWorkspaceFilePath(this.repos, oldPath)
      : null;
    if (
      hasValue(oldPath) &&
      (!resolvedOld || resolvedOld.repo.id !== resolved.repo.id)
    ) {
      throw new Error("Old path is not part of the same workspace repository");
    }

    const diffType =
      resolved.repo.diffType ??
      mapWorkspaceModeToRepoDiffType(this.diffType, resolved.repo.vcsType);
    if (!hasValue(diffType)) {
      throw new Error(
        "VCS context is unavailable for this workspace repository"
      );
    }

    return {
      diffType,
      defaultBranch: resolved.repo.gitContext?.defaultBranch ?? "main",
      filePath: resolved.repoRelativePath,
      oldPath: resolvedOld?.repoRelativePath,
      cwd: resolved.repo.cwd,
    };
  }

  async getFileContents(
    filePath: string,
    oldPath?: string
  ): Promise<{ oldContent: string | null; newContent: string | null }> {
    const target = this.resolveFileTarget(filePath, oldPath);
    return await this.runtime.getVcsFileContentsForDiff(
      target.diffType,
      target.defaultBranch,
      target.filePath,
      target.oldPath,
      target.cwd
    );
  }

  async getFileBytes(
    filePath: string,
    oldPath: string | undefined,
    side: DiffSide,
    maxBytes: number
  ): Promise<FileBytesRead> {
    if (!this.runtime.getVcsFileBytesForDiff) {
      return { kind: "unavailable" };
    }
    const target = this.resolveFileTarget(filePath, oldPath);
    return await this.runtime.getVcsFileBytesForDiff(
      target.diffType,
      target.defaultBranch,
      target.filePath,
      target.oldPath,
      side,
      maxBytes,
      target.cwd
    );
  }

  async stageFile(filePath: string, undo?: boolean): Promise<void> {
    const resolved = resolveWorkspaceFilePath(this.repos, filePath);
    if (!resolved) {
      throw new Error("File is not part of this workspace review");
    }

    const diffType =
      resolved.repo.diffType ??
      mapWorkspaceModeToRepoDiffType(this.diffType, resolved.repo.vcsType);
    if (!hasValue(diffType)) {
      throw new Error(
        "VCS context is unavailable for this workspace repository"
      );
    }
    if (!(await this.runtime.canStageFiles(diffType, resolved.repo.cwd))) {
      throw new Error("Staging not available");
    }

    await this.runtime[undo === true ? "unstageFile" : "stageFile"](
      diffType,
      resolved.repoRelativePath,
      resolved.repo.cwd
    );
  }
}
