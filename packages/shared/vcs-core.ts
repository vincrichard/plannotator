import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  detectGitButlerWorkspace,
  getGitButlerContext,
  getGitButlerDiffFingerprint,
  getGitButlerFileBytesForDiff,
  getGitButlerFileContentsForDiff,
  parseGitButlerDiffType,
  runGitButlerDiff,
} from "./gitbutler-core";
import type { ReviewGitButlerRuntime } from "./gitbutler-core";
import {
  detectJjWorkspace,
  getJjContext,
  getJjSnapshotRevsets,
  getJjDiffFingerprint,
  getJjFileBytesForDiff,
  getJjFileContentsForDiff,
  isJjSnapshotDiffType,
  resolveJjSnapshotEndpoint,
  runJjDiff,
} from "./jj-core";
import type { ReviewJjRuntime } from "./jj-core";
import { hasValue } from "./project.ts";
import {
  detectRemoteDefaultBranch,
  getFileBytesForDiff as getGitFileBytesForDiff,
  getCurrentUpstreamBranch,
  getFileContentsForDiff as getGitFileContentsForDiff,
  getGitContext,
  getGitDiffFingerprint,
  getGitSnapshotMaterializationPatch,
  gitAddFile,
  parseJjCommitDiffType,
  gitResetFile,
  parseWorktreeDiffType,
  runGitDiff,
} from "./review-core";
import type {
  DiffResult,
  DiffSide,
  DiffType,
  FileBytesRead,
  GitContext,
  GitDiffOptions,
  ReviewGitRuntime,
} from "./review-core";
import {
  captureReviewTurn,
  readReviewTurn,
  reviewTurnSession,
} from "./review-turn";
import { inOrder, ignore, sequential } from "./single-flight";

export type {
  DiffOption,
  DiffResult,
  DiffType,
  GitContext,
  GitDiffOptions,
  WorktreeInfo,
} from "./review-core";

export {
  JJ_TRUNK_REVSET,
  jjCommitRevset,
  jjCompareTargetRevset,
  jjLineBaseRevset,
  parseCommitDiffType,
  parseJjCommitDiffType,
  parseRemoteBookmark,
  parseWorktreeDiffType,
  validateFilePath,
} from "./review-core";

export interface VcsProvider {
  readonly id: string;
  detect: (cwd?: string) => Promise<boolean>;
  getRoot?: (cwd?: string) => Promise<string | null>;
  ownsDiffType: (diffType: string) => boolean;
  canStageFiles?: (diffType: string) => boolean;
  getContext: (cwd?: string) => Promise<GitContext>;
  runDiff: (
    diffType: DiffType,
    defaultBranch: string,
    cwd?: string,
    options?: GitDiffOptions
  ) => Promise<DiffResult>;
  getFileContents: (
    diffType: DiffType,
    defaultBranch: string,
    filePath: string,
    oldPath?: string,
    cwd?: string
  ) => Promise<{ oldContent: string | null; newContent: string | null }>;
  /** One side of a changed file as raw bytes (code-review image preview).
   * Providers without it (e.g. p4) report the preview unavailable. */
  getFileBytes?: (
    diffType: DiffType,
    defaultBranch: string,
    filePath: string,
    oldPath: string | undefined,
    side: DiffSide,
    maxBytes: number,
    cwd?: string
  ) => Promise<FileBytesRead>;
  /** Cheap staleness fingerprint for a diff (see review-core/jj-core). Providers
   * without an implementation (e.g. p4) are treated as always-fresh. */
  getDiffFingerprint?: (
    diffType: DiffType,
    defaultBranch: string,
    cwd?: string,
    options?: GitDiffOptions
  ) => Promise<string | null>;
  stageFile?: (filePath: string, cwd?: string) => Promise<void>;
  unstageFile?: (filePath: string, cwd?: string) => Promise<void>;
  resolveCwd?: (diffType: string, fallbackCwd?: string) => string | undefined;
  detectRemoteDefaultCompareTarget?: (cwd?: string) => Promise<string | null>;
  supportsSnapshot?: (diffType: string) => boolean;
  materializeSnapshot?: (options: VcsSnapshotOptions) => Promise<VcsSnapshot>;
}

export interface VcsSnapshotOptions {
  diffType: DiffType;
  base: string;
  cwd: string;
  rawPatch: string;
  includedExtensions: readonly string[];
  prCommitPair?: { from: string; to: string };
  signal?: AbortSignal;
}

export interface VcsSnapshot {
  cwd: string;
  from: string;
  to: string;
  cleanup: () => void;
}

export type VcsSelection = "auto" | "git" | "gitbutler" | "jj" | "p4";

export interface VcsApi {
  detectVcs: (cwd?: string) => Promise<VcsProvider>;
  detectManagedVcs: (
    cwd?: string,
    vcsType?: VcsSelection
  ) => Promise<VcsProvider | null>;
  vcsOwnsDiffType: (
    vcsType: Exclude<VcsSelection, "auto">,
    diffType: string
  ) => boolean;
  getVcsContext: (cwd?: string, vcsType?: VcsSelection) => Promise<GitContext>;
  detectRemoteDefaultCompareTarget: (
    cwd?: string,
    vcsType?: VcsSelection
  ) => Promise<string | null>;
  prepareLocalReviewDiff: (
    options: PrepareLocalReviewDiffOptions
  ) => Promise<PreparedLocalReviewDiff>;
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
  getVcsFileBytesForDiff: (
    diffType: DiffType,
    defaultBranch: string,
    filePath: string,
    oldPath: string | undefined,
    side: DiffSide,
    maxBytes: number,
    cwd?: string
  ) => Promise<FileBytesRead>;
  /** Best-effort staleness fingerprint for the given diff parameters. `null`
   * means "cannot fingerprint" and must be treated as always-fresh. */
  getVcsDiffFingerprint: (
    diffType: DiffType,
    defaultBranch?: string,
    cwd?: string,
    options?: GitDiffOptions
  ) => Promise<string | null>;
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
  resolveVcsCwd: (diffType: string, fallbackCwd?: string) => string | undefined;
  vcsSupportsSnapshot: (
    vcsType: Exclude<VcsSelection, "auto">,
    diffType: string
  ) => boolean;
  materializeVcsSnapshot: (
    vcsType: Exclude<VcsSelection, "auto">,
    options: VcsSnapshotOptions
  ) => Promise<VcsSnapshot>;
}

export interface PrepareLocalReviewDiffOptions {
  cwd?: string | undefined;
  vcsType?: VcsSelection | undefined;
  requestedDiffType?: DiffType | undefined;
  requestedBase?: string | undefined;
  configuredDiffType: DiffType;
  hideWhitespace?: boolean | undefined;
}

export interface PreparedLocalReviewDiff {
  fileIdentities?: Record<string, string>;
  gitContext: GitContext;
  diffType: DiffType;
  base: string;
  rawPatch: string;
  gitRef: string;
  error?: string;
  /** Provider freshness token captured atomically with the initial patch. */
  fingerprint?: string;
}

// Exported so review-args can pin REVIEW_OPEN_DIFF_TYPES (the flat ids
// `review --diff-type` accepts) against it — a git diff type added to one set
// and not the other would make a valid mode unreachable from the CLI.
export const GIT_DIFF_TYPES = new Set([
  "since-base",
  "local-vs-remote",
  "uncommitted",
  "staged",
  "unstaged",
  "last-commit",
  "branch",
  "merge-base",
  "all",
]);
const JJ_DIFF_TYPES = new Set([
  "jj-current",
  "jj-last",
  "jj-line",
  "jj-evolog",
  "jj-all",
]);

const isSameOrAncestor = (root: string, child: string): boolean => {
  const relativePath = nodePath.relative(nodePath.resolve(root), child);
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !nodePath.isAbsolute(relativePath))
  );
};

const vcsRootDepth = (root: string): number =>
  nodePath
    .resolve(root)
    .split(/[\\/]+/u)
    .filter(Boolean).length;

const selectNearestProvider = (
  candidates: {
    provider: VcsProvider;
    root: string | null;
    order: number;
  }[],
  cwd?: string
): VcsProvider | null => {
  if (candidates.length === 0) {
    return null;
  }

  const effectiveCwd = nodePath.resolve(cwd ?? process.cwd());
  const ranked = candidates
    .map((candidate) => ({
      ...candidate,
      rootDepth: hasValue(candidate.root) ? vcsRootDepth(candidate.root) : -1,
      containsCwd: hasValue(candidate.root)
        ? isSameOrAncestor(candidate.root, effectiveCwd)
        : false,
    }))
    .toSorted((a, b) => {
      if (a.containsCwd !== b.containsCwd) {
        return a.containsCwd ? -1 : 1;
      }
      if (a.rootDepth !== b.rootDepth) {
        return b.rootDepth - a.rootDepth;
      }
      return a.order - b.order;
    });

  return ranked[0]?.provider ?? null;
};

const supportsGitSnapshot = (diffType: string): diffType is DiffType => {
  const effective = parseWorktreeDiffType(diffType)?.subType ?? diffType;
  return (
    effective !== "all" &&
    (effective === "since-base" ||
      effective === "local-vs-remote" ||
      effective === "uncommitted" ||
      effective === "staged" ||
      effective === "unstaged" ||
      effective === "branch" ||
      effective === "merge-base" ||
      effective === "last-commit" ||
      effective.startsWith("commit:"))
  );
};

const SNAPSHOT_TIMEOUT_MS = 20_000;

const git = async (
  runtime: ReviewGitRuntime,
  cwd: string,
  args: string[],
  stdin?: string
): Promise<string> => {
  const result = await runtime.runGit(args, {
    cwd,
    stdin,
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      (
        result.stderr.trim() ||
        result.stdout.trim() ||
        `git ${args[0]} failed`
      ).slice(0, 2000)
    );
  }
  return result.stdout.trim();
};

const resolveCommit = async (
  runtime: ReviewGitRuntime,
  cwd: string,
  ref: string
): Promise<string> =>
  await git(runtime, cwd, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);

const firstParent = async (
  runtime: ReviewGitRuntime,
  cwd: string,
  ref: string
): Promise<string> => {
  try {
    return await resolveCommit(runtime, cwd, `${ref}^`);
  } catch {
    throw new Error(
      "Snapshot materialization requires a commit with a parent."
    );
  }
};

const commitIndex = async (
  runtime: ReviewGitRuntime,
  cwd: string,
  parent: string | undefined,
  message: string
): Promise<string> => {
  const tree = await git(runtime, cwd, ["write-tree"]);
  return await git(runtime, cwd, [
    "-c",
    "user.name=Plannotator",
    "-c",
    "user.email=snapshot@plannotator.invalid",
    "commit-tree",
    tree,
    ...(hasValue(parent) ? ["-p", parent] : []),
    "-m",
    message,
  ]);
};

const applyPatchToIndex = async (
  runtime: ReviewGitRuntime,
  cwd: string,
  patch: string
): Promise<void> => {
  if (!patch.trim()) {
    return;
  }
  const normalizedPatch = patch.endsWith("\n") ? patch : `${patch}\n`;
  await git(
    runtime,
    cwd,
    ["apply", "--cached", "--binary", "--recount", "--whitespace=nowarn", "-"],
    normalizedPatch
  );
};

const removeDirectoryBestEffort = (path: string): void => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Snapshot cleanup must never replace the caller-visible analysis result.
  }
};

const createSyntheticSnapshot = async (
  runtime: ReviewGitRuntime,
  sourceCwd: string,
  baseCommit: string,
  patches: readonly string[]
): Promise<VcsSnapshot> => {
  const tempRoot = await mkdtemp(
    nodePath.join(tmpdir(), "plannotator-review-snapshot-")
  );
  const snapshotCwd = nodePath.join(tempRoot, "repo");
  const cleanup = () => {
    removeDirectoryBestEffort(tempRoot);
  };
  try {
    await git(runtime, sourceCwd, [
      "clone",
      "--shared",
      "--no-checkout",
      "--quiet",
      "--",
      sourceCwd,
      snapshotCwd,
    ]);
    await git(runtime, snapshotCwd, ["read-tree", baseCommit]);
    let parent = baseCommit;
    const commits: string[] = [];
    await inOrder(patches.entries(), async ([index, patch]) => {
      await applyPatchToIndex(runtime, snapshotCwd, patch);
      parent = await commitIndex(
        runtime,
        snapshotCwd,
        parent,
        `Plannotator review snapshot ${index + 1}`
      );
      commits.push(parent);
    });
    const previousCommit = commits.length > 1 ? commits.at(-2) : undefined;
    return {
      cwd: snapshotCwd,
      from: previousCommit ?? baseCommit,
      to: commits.at(-1) ?? baseCommit,
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
};

const materializeGitSnapshot = async (
  runtime: ReviewGitRuntime,
  options: VcsSnapshotOptions
): Promise<VcsSnapshot> => {
  if (options.prCommitPair) {
    return {
      cwd: options.cwd,
      from: await resolveCommit(
        runtime,
        options.cwd,
        options.prCommitPair.from
      ),
      to: await resolveCommit(runtime, options.cwd, options.prCommitPair.to),
      cleanup: ignore,
    };
  }

  const worktree = parseWorktreeDiffType(options.diffType);
  const cwd = worktree?.path ?? options.cwd;
  const diffType = worktree?.subType ?? options.diffType;
  const commit = diffType.startsWith("commit:")
    ? diffType.slice("commit:".length)
    : null;
  if (hasValue(commit)) {
    const to = await resolveCommit(runtime, cwd, commit);
    return {
      cwd,
      from: await firstParent(runtime, cwd, to),
      to,
      cleanup: ignore,
    };
  }
  if (diffType === "last-commit") {
    const to = await resolveCommit(runtime, cwd, "HEAD");
    return {
      cwd,
      from: await firstParent(runtime, cwd, to),
      to,
      cleanup: ignore,
    };
  }
  if (diffType === "branch") {
    return {
      cwd,
      from: await resolveCommit(runtime, cwd, options.base),
      to: await resolveCommit(runtime, cwd, "HEAD"),
      cleanup: ignore,
    };
  }
  if (diffType === "merge-base") {
    const from = await git(runtime, cwd, [
      "merge-base",
      "--",
      options.base,
      "HEAD",
    ]);
    return {
      cwd,
      from,
      to: await resolveCommit(runtime, cwd, "HEAD"),
      cleanup: ignore,
    };
  }
  if (!supportsGitSnapshot(diffType)) {
    throw new Error(
      `Snapshot materialization does not support the ${diffType} review mode.`
    );
  }

  const patch =
    (await getGitSnapshotMaterializationPatch(
      runtime,
      diffType,
      options.base,
      cwd
    )) ?? options.rawPatch;
  if (diffType === "since-base") {
    const mergeBase = await git(runtime, cwd, [
      "merge-base",
      "--",
      options.base,
      "HEAD",
    ]);
    return await createSyntheticSnapshot(runtime, cwd, mergeBase, [patch]);
  }
  if (diffType === "local-vs-remote") {
    const upstream = await getCurrentUpstreamBranch(runtime, cwd);
    if (!hasValue(upstream)) {
      throw new Error(
        "The current branch does not have a remote tracking branch."
      );
    }
    const from = await resolveCommit(runtime, cwd, upstream);
    return await createSyntheticSnapshot(runtime, cwd, from, [patch]);
  }
  const head = await resolveCommit(runtime, cwd, "HEAD");
  if (diffType === "uncommitted" || diffType === "staged") {
    return await createSyntheticSnapshot(runtime, cwd, head, [patch]);
  }
  const stagedPatch = await git(runtime, cwd, [
    "diff",
    "--cached",
    "--binary",
    "--full-index",
    "--no-ext-diff",
  ]);
  return await createSyntheticSnapshot(runtime, cwd, head, [
    stagedPatch,
    patch,
  ]);
};

export const createGitProvider = (runtime: ReviewGitRuntime): VcsProvider => ({
  id: "git",

  async detect(cwd?: string): Promise<boolean> {
    try {
      const result = await runtime.runGit(
        ["rev-parse", "--is-inside-work-tree"],
        { cwd }
      );
      return result.exitCode === 0;
    } catch {
      return false;
    }
  },

  async getRoot(cwd?: string): Promise<string | null> {
    const result = await runtime.runGit(["rev-parse", "--show-toplevel"], {
      cwd,
    });
    return result.exitCode === 0 ? result.stdout.trim() || null : null;
  },

  ownsDiffType(diffType: string): boolean {
    return (
      GIT_DIFF_TYPES.has(diffType) ||
      diffType.startsWith("worktree:") ||
      diffType.startsWith("commit:")
    );
  },

  canStageFiles(diffType: string): boolean {
    const effectiveDiffType =
      parseWorktreeDiffType(diffType)?.subType ?? diffType;
    return (
      effectiveDiffType === "since-base" ||
      effectiveDiffType === "local-vs-remote" ||
      effectiveDiffType === "uncommitted" ||
      effectiveDiffType === "unstaged"
    );
  },

  async getContext(cwd?: string): Promise<GitContext> {
    const context = await getGitContext(runtime, cwd);
    const session = reviewTurnSession();
    const lastTurn =
      hasValue(session) && hasValue(context.root)
        ? await readReviewTurn(context.root, session)
        : null;
    if (hasValue(lastTurn)) {
      context.diffOptions.splice(
        context.diffOptions.findIndex((option) => option.id === "uncommitted") +
          1,
        0,
        { id: `commit:${lastTurn}`, label: "Last turn changes" }
      );
    }
    return context;
  },

  async runDiff(
    diffType: DiffType,
    defaultBranch: string,
    cwd?: string,
    options?: GitDiffOptions
  ): Promise<DiffResult> {
    return await runGitDiff(runtime, diffType, defaultBranch, cwd, options);
  },

  async getFileContents(diffType, defaultBranch, filePath, oldPath?, cwd?) {
    return await getGitFileContentsForDiff(
      runtime,
      diffType,
      defaultBranch,
      filePath,
      oldPath,
      cwd
    );
  },

  async getFileBytes(
    diffType,
    defaultBranch,
    filePath,
    oldPath,
    side,
    maxBytes,
    cwd?
  ) {
    return await getGitFileBytesForDiff(
      runtime,
      diffType,
      defaultBranch,
      filePath,
      oldPath,
      side,
      maxBytes,
      cwd
    );
  },

  async getDiffFingerprint(diffType, defaultBranch, cwd?, options?) {
    return await getGitDiffFingerprint(
      runtime,
      diffType,
      defaultBranch,
      cwd,
      options
    );
  },

  async stageFile(filePath: string, cwd?: string): Promise<void> {
    await gitAddFile(runtime, filePath, cwd);
  },

  async unstageFile(filePath: string, cwd?: string): Promise<void> {
    await gitResetFile(runtime, filePath, cwd);
  },

  async detectRemoteDefaultCompareTarget(cwd?: string): Promise<string | null> {
    return await detectRemoteDefaultBranch(runtime, cwd);
  },

  resolveCwd(diffType: string, fallbackCwd?: string): string | undefined {
    const parsed = parseWorktreeDiffType(diffType);
    return parsed?.path ?? fallbackCwd;
  },

  supportsSnapshot: supportsGitSnapshot,

  async materializeSnapshot(options: VcsSnapshotOptions): Promise<VcsSnapshot> {
    return await materializeGitSnapshot(runtime, options);
  },
});

const MAX_JJ_SNAPSHOT_PATCH_BYTES = 64 * 1024 * 1024;

/**
 * One `jj diff` between two revisions, bounded and stripped of the entries
 * `git apply` cannot replay.
 *
 * The byte cap is passed to the runtime so it stops READING at the limit; the
 * post-check only covers runtimes that ignore the option, so a 64 MB tree can
 * never be fully buffered just to be rejected afterwards.
 */
const jjSnapshotPatch = async (
  runtime: ReviewJjRuntime,
  options: VcsSnapshotOptions,
  from: string,
  to: string,
  filesets: readonly string[]
): Promise<string> => {
  if (options.signal?.aborted === true) {
    throw new Error(
      "Snapshot materialization was superseded by a newer review snapshot."
    );
  }
  if (filesets.length === 0) {
    return "";
  }

  const result = await runtime.runJj(
    [
      "--ignore-working-copy",
      "diff",
      "--git",
      "--from",
      from,
      "--to",
      to,
      ...filesets,
    ],
    {
      cwd: options.cwd,
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
      maxOutputBytes: MAX_JJ_SNAPSHOT_PATCH_BYTES,
    }
  );

  if (
    result.truncated === true ||
    Buffer.byteLength(result.stdout, "utf-8") > MAX_JJ_SNAPSHOT_PATCH_BYTES
  ) {
    throw new Error(
      "Jujutsu snapshot exceeded the 64 MB materialization limit."
    );
  }
  if (result.exitCode !== 0) {
    throw new Error(
      (result.stderr.trim() || "Jujutsu diff failed.").slice(0, 2000)
    );
  }
  return result.stdout
    .split(/(?=^diff --git )/mu)
    .filter((chunk) => !/^Binary files /mu.test(chunk))
    .join("");
};

const materializeJjSnapshot = async (
  jjRuntime: ReviewJjRuntime,
  gitRuntime: ReviewGitRuntime,
  options: VcsSnapshotOptions
): Promise<VcsSnapshot> => {
  const endpoints = getJjSnapshotRevsets(options.diffType, options.base);
  if (!endpoints) {
    throw new Error(
      `Snapshot materialization does not support the ${options.diffType} Jujutsu review mode.`
    );
  }

  // Parent hops resolve against the repo before any diff runs, so a merge
  // revision cannot hand `jj diff` an ambiguous `--to`.
  const fromRevision = await resolveJjSnapshotEndpoint(
    jjRuntime,
    endpoints.from,
    options.cwd
  );
  const toRevision = await resolveJjSnapshotEndpoint(
    jjRuntime,
    endpoints.to,
    options.cwd
  );

  // `root-glob-i:`, not `glob-i:`: plain filesets are relative to the INVOCATION
  // directory, so reviewing from a subdirectory would silently drop every source
  // file above it and hand CallDiff a partial repository call graph.
  const filesets = options.includedExtensions.map(
    (extension) => `root-glob-i:"**/*${extension}"`
  );

  const tempRoot = await mkdtemp(
    nodePath.join(tmpdir(), "plannotator-review-jj-snapshot-")
  );
  const snapshotCwd = nodePath.join(tempRoot, "repo");
  const cleanup = () => {
    removeDirectoryBestEffort(tempRoot);
  };
  try {
    await git(gitRuntime, tempRoot, ["init", "--quiet", "--", snapshotCwd]);
    const emptyCommit = await commitIndex(
      gitRuntime,
      snapshotCwd,
      undefined,
      "Plannotator review empty snapshot"
    );

    // Only the base side materializes the whole parseable tree.
    const basePatch = await jjSnapshotPatch(
      jjRuntime,
      options,
      "root()",
      fromRevision,
      filesets
    );
    await git(gitRuntime, snapshotCwd, ["read-tree", "--empty"]);
    await applyPatchToIndex(gitRuntime, snapshotCwd, basePatch);
    const fromCommit = await commitIndex(
      gitRuntime,
      snapshotCwd,
      emptyCommit,
      "Plannotator review Jujutsu snapshot"
    );

    // The second side is the base tree plus the CHANGED files, so materialization
    // cost scales with the review instead of with the repository. Falling back to
    // a second whole-tree pass keeps a patch git cannot replay from failing the
    // analysis outright.
    let toCommit: string;
    try {
      const deltaPatch = await jjSnapshotPatch(
        jjRuntime,
        options,
        fromRevision,
        toRevision,
        filesets
      );
      await git(gitRuntime, snapshotCwd, ["read-tree", fromCommit]);
      await applyPatchToIndex(gitRuntime, snapshotCwd, deltaPatch);
      toCommit = await commitIndex(
        gitRuntime,
        snapshotCwd,
        fromCommit,
        "Plannotator review Jujutsu snapshot"
      );
    } catch (error) {
      if (options.signal?.aborted === true) {
        throw error;
      }
      const wholePatch = await jjSnapshotPatch(
        jjRuntime,
        options,
        "root()",
        toRevision,
        filesets
      );
      await git(gitRuntime, snapshotCwd, ["read-tree", "--empty"]);
      await applyPatchToIndex(gitRuntime, snapshotCwd, wholePatch);
      toCommit = await commitIndex(
        gitRuntime,
        snapshotCwd,
        emptyCommit,
        "Plannotator review Jujutsu snapshot"
      );
    }

    return { cwd: snapshotCwd, from: fromCommit, to: toCommit, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
};

export const createJjProvider = (
  runtime: ReviewJjRuntime,
  gitRuntime: ReviewGitRuntime
): VcsProvider => ({
  id: "jj",

  async detect(cwd?: string): Promise<boolean> {
    return (await detectJjWorkspace(runtime, cwd)) !== null;
  },

  async getRoot(cwd?: string): Promise<string | null> {
    return await detectJjWorkspace(runtime, cwd);
  },

  ownsDiffType(diffType: string): boolean {
    return (
      JJ_DIFF_TYPES.has(diffType) || parseJjCommitDiffType(diffType) !== null
    );
  },

  async getContext(cwd?: string): Promise<GitContext> {
    return await getJjContext(runtime, cwd);
  },

  async runDiff(
    diffType: DiffType,
    defaultBranch: string,
    cwd?: string,
    options?: GitDiffOptions
  ): Promise<DiffResult> {
    return await runJjDiff(runtime, diffType, defaultBranch, cwd, options);
  },

  async getFileContents(diffType, defaultBranch, filePath, oldPath?, cwd?) {
    return await getJjFileContentsForDiff(
      runtime,
      diffType,
      defaultBranch,
      filePath,
      oldPath,
      cwd
    );
  },

  async getFileBytes(
    diffType,
    defaultBranch,
    filePath,
    oldPath,
    side,
    maxBytes,
    cwd?
  ) {
    return await getJjFileBytesForDiff(
      runtime,
      diffType,
      defaultBranch,
      filePath,
      oldPath,
      side,
      maxBytes,
      cwd
    );
  },

  async getDiffFingerprint(diffType, defaultBranch, cwd?) {
    return await getJjDiffFingerprint(runtime, diffType, defaultBranch, cwd);
  },

  supportsSnapshot: isJjSnapshotDiffType,

  async materializeSnapshot(options: VcsSnapshotOptions): Promise<VcsSnapshot> {
    return await materializeJjSnapshot(runtime, gitRuntime, options);
  },
});

/** Create the provider for an actively checked-out GitButler workspace. */
export const createGitButlerProvider = (
  runtime: ReviewGitButlerRuntime
): VcsProvider => ({
  id: "gitbutler",

  async detect(cwd?: string): Promise<boolean> {
    return (await detectGitButlerWorkspace(runtime, cwd)) !== null;
  },

  async getRoot(cwd?: string): Promise<string | null> {
    return await detectGitButlerWorkspace(runtime, cwd);
  },

  ownsDiffType(diffType: string): boolean {
    return parseGitButlerDiffType(diffType) !== null;
  },

  async getContext(cwd?: string): Promise<GitContext> {
    return await getGitButlerContext(runtime, cwd);
  },

  async runDiff(
    diffType: DiffType,
    _defaultBranch: string,
    cwd?: string,
    options?: GitDiffOptions
  ): Promise<DiffResult> {
    return await runGitButlerDiff(runtime, diffType, cwd, options);
  },

  async getFileContents(diffType, _defaultBranch, filePath, oldPath?, cwd?) {
    return await getGitButlerFileContentsForDiff(
      runtime,
      diffType,
      filePath,
      oldPath,
      cwd
    );
  },

  async getFileBytes(
    diffType,
    _defaultBranch,
    filePath,
    oldPath,
    side,
    maxBytes,
    cwd?
  ) {
    return await getGitButlerFileBytesForDiff(
      runtime,
      diffType,
      filePath,
      oldPath,
      side,
      maxBytes,
      cwd
    );
  },

  async getDiffFingerprint(diffType, _defaultBranch, cwd?, options?) {
    return await getGitButlerDiffFingerprint(runtime, diffType, cwd, options);
  },
});

export const resolveAvailableDiffType = (
  gitContext: GitContext,
  requestedDiffType: DiffType,
  hasExplicitBase = false
): {
  diffType: DiffType;
  fallback?: NonNullable<GitContext["diffAvailability"]>[string];
} => {
  const fallback = hasExplicitBase
    ? undefined
    : gitContext.diffAvailability?.[requestedDiffType];
  return {
    diffType: isDiffType(fallback?.fallbackDiffType)
      ? fallback.fallbackDiffType
      : requestedDiffType,
    ...(fallback && { fallback }),
  };
};

export const resolveInitialDiffType = (
  gitContext: GitContext,
  configuredDiffType: DiffType
): DiffType => {
  if (gitContext.vcsType === "p4") {
    return "p4-default";
  }
  if (gitContext.vcsType === "jj") {
    return "jj-current";
  }
  if (
    gitContext.diffOptions.some((option) => option.id === configuredDiffType)
  ) {
    return configuredDiffType;
  }

  const fallback = gitContext.diffOptions[0]?.id;
  return isDiffType(fallback) ? fallback : configuredDiffType;
};
const formatVcsName = (id: Exclude<VcsSelection, "auto">): string => {
  switch (id) {
    case "git": {
      return "Git";
    }
    case "gitbutler": {
      return "GitButler";
    }
    case "jj": {
      return "JJ";
    }
    case "p4": {
      return "P4";
    }
    default: {
      throw new Error("Unexpected id");
    }
  }
};

const resolveInitialBase = (
  gitContext: GitContext,
  diffType: DiffType,
  requestedBase: string | undefined,
  ownsRequestedDiffType: boolean
): string => {
  if (gitContext.vcsType === "jj" || gitContext.vcsType === "gitbutler") {
    if (
      diffType === "jj-line" &&
      ownsRequestedDiffType &&
      hasValue(requestedBase)
    ) {
      return requestedBase;
    }
    return gitContext.defaultBranch;
  }
  return requestedBase ?? gitContext.defaultBranch;
};

export const createVcsApi = (providers: readonly VcsProvider[]): VcsApi => {
  const providerList = [...providers];
  const defaultProvider =
    providerList.find((provider) => provider.id === "git") ?? providerList[0];

  if (!defaultProvider) {
    throw new Error("createVcsApi requires at least one provider");
  }
  const fallbackProvider: VcsProvider = defaultProvider;

  const collectDetectedProviders = async (
    cwd?: string
  ): Promise<
    { provider: VcsProvider; root: string | null; order: number }[]
  > => {
    const candidates: {
      provider: VcsProvider;
      root: string | null;
      order: number;
    }[] = [];
    for await (const [index, provider] of sequential(providerList.entries())) {
      let root: string | null = null;
      let detected = false;
      try {
        if (provider.getRoot) {
          root = await provider.getRoot(cwd);
          detected = root !== null;
        } else {
          detected = await provider.detect(cwd);
        }
      } catch {
        continue;
      }
      if (detected) {
        candidates.push({ provider, root, order: index });
      }
    }
    return candidates;
  };

  const getProviderById = (
    id: Exclude<VcsSelection, "auto">
  ): VcsProvider | null =>
    providerList.find((provider) => provider.id === id) ?? null;

  const detectManagedVcs = async (
    cwd?: string,
    vcsType?: VcsSelection
  ): Promise<VcsProvider | null> => {
    if (vcsType && vcsType !== "auto") {
      const provider = getProviderById(vcsType);
      let detected = false;
      try {
        detected = provider ? await provider.detect(cwd) : false;
      } catch {
        detected = false;
      }
      return detected ? provider : null;
    }

    const candidates = await collectDetectedProviders(cwd);
    return selectNearestProvider(candidates, cwd);
  };

  const detectVcs = async (cwd?: string): Promise<VcsProvider> =>
    // OpenCode and Pi keep this module alive across review sessions. Always
    // re-detect at the session boundary so `but setup`/`but teardown`, JJ
    // colocating, or nested-repo changes cannot leave a stale provider with
    // the wrong staging semantics cached for this cwd.
    (await detectManagedVcs(cwd)) ?? fallbackProvider;

  const getProviderForDiffType = (diffType: string): VcsProvider | null => {
    for (const provider of providerList) {
      if (provider.ownsDiffType(diffType)) {
        return provider;
      }
    }
    return null;
  };

  const getProviderForSelection = async (
    vcsType: VcsSelection | undefined,
    cwd?: string
  ): Promise<VcsProvider> => {
    if (!vcsType || vcsType === "auto") {
      return await detectVcs(cwd);
    }

    const provider = getProviderById(vcsType);
    const vcsName = formatVcsName(vcsType);
    if (!provider) {
      throw new Error(`${vcsName} support is not available in this runtime.`);
    }
    if (!(await provider.detect(cwd))) {
      throw new Error(`${vcsName} workspace not found.`);
    }
    return provider;
  };

  const getProviderForOperation = async (
    diffType: string,
    cwd?: string
  ): Promise<VcsProvider> =>
    await (getProviderForDiffType(diffType) ?? detectVcs(cwd));

  const getContextWithProvider = async (
    cwd?: string,
    vcsType?: VcsSelection
  ): Promise<{ provider: VcsProvider; gitContext: GitContext }> => {
    const provider = await getProviderForSelection(vcsType, cwd);
    return { provider, gitContext: await provider.getContext(cwd) };
  };

  const resolveRequestedDiffType = (
    provider: VcsProvider,
    gitContext: GitContext,
    requestedDiffType: DiffType | undefined,
    configuredDiffType: DiffType
  ): DiffType => {
    if (
      hasValue(requestedDiffType) &&
      provider.ownsDiffType(requestedDiffType)
    ) {
      return requestedDiffType;
    }
    return resolveInitialDiffType(gitContext, configuredDiffType);
  };

  return {
    detectVcs,
    detectManagedVcs,

    vcsOwnsDiffType(
      vcsType: Exclude<VcsSelection, "auto">,
      diffType: string
    ): boolean {
      return getProviderById(vcsType)?.ownsDiffType(diffType) ?? false;
    },

    async getVcsContext(
      cwd?: string,
      vcsType?: VcsSelection
    ): Promise<GitContext> {
      const contextWithProviderResult = await getContextWithProvider(
        cwd,
        vcsType
      );
      return contextWithProviderResult.gitContext;
    },

    async detectRemoteDefaultCompareTarget(
      cwd?: string,
      vcsType?: VcsSelection
    ): Promise<string | null> {
      const provider = await getProviderForSelection(vcsType, cwd);
      return await (provider.detectRemoteDefaultCompareTarget?.(cwd) ?? null);
    },

    async prepareLocalReviewDiff(
      options: PrepareLocalReviewDiffOptions
    ): Promise<PreparedLocalReviewDiff> {
      const provider = await getProviderForSelection(
        options.vcsType,
        options.cwd
      );
      const session = reviewTurnSession();
      if (hasValue(session) && provider.id === "git") {
        try {
          await captureReviewTurn(
            "review",
            options.cwd ?? process.cwd(),
            session
          );
        } catch (error) {
          console.error(
            "Could not capture last turn changes:",
            error instanceof Error ? error.message : error
          );
        }
      }
      const gitContext = await provider.getContext(options.cwd);
      const ownsRequestedDiffType =
        options.requestedDiffType !== undefined &&
        provider.ownsDiffType(options.requestedDiffType);
      const requestedDiffType = resolveRequestedDiffType(
        provider,
        gitContext,
        options.requestedDiffType,
        options.configuredDiffType
      );
      const resolution = resolveAvailableDiffType(
        gitContext,
        requestedDiffType,
        options.requestedBase !== undefined
      );
      const { fallback } = resolution;
      const { diffType } = resolution;
      const base = resolveInitialBase(
        gitContext,
        diffType,
        options.requestedBase,
        ownsRequestedDiffType
      );
      const result = await provider.runDiff(
        diffType,
        base,
        gitContext.cwd ?? options.cwd,
        {
          hideWhitespace: options.hideWhitespace,
          captureFileIdentities: provider.id === "git",
        }
      );
      const resultContext = result.gitContext ?? gitContext;
      const effectiveContext: GitContext = fallback
        ? {
            ...resultContext,
            diffFallback: {
              requestedDiffType,
              effectiveDiffType: diffType,
              message: fallback.message,
              ...(fallback.candidates === undefined
                ? {}
                : { candidates: fallback.candidates }),
            },
          }
        : resultContext;

      return {
        gitContext: effectiveContext,
        diffType,
        base: result.gitContext?.defaultBranch ?? base,
        rawPatch: result.patch,
        gitRef: result.label,
        ...(result.error === undefined ? {} : { error: result.error }),
        ...(result.fingerprint === undefined
          ? {}
          : { fingerprint: result.fingerprint }),
        ...(result.fileIdentities === undefined
          ? {}
          : { fileIdentities: result.fileIdentities }),
      };
    },

    async runVcsDiff(
      diffType: DiffType,
      defaultBranch = "main",
      cwd?: string,
      options?: GitDiffOptions
    ): Promise<DiffResult> {
      const provider = await getProviderForOperation(diffType, cwd);
      return await provider.runDiff(diffType, defaultBranch, cwd, options);
    },

    async getVcsFileContentsForDiff(
      diffType: DiffType,
      defaultBranch: string,
      filePath: string,
      oldPath?: string,
      cwd?: string
    ): Promise<{ oldContent: string | null; newContent: string | null }> {
      const provider = await getProviderForOperation(diffType, cwd);
      return await provider.getFileContents(
        diffType,
        defaultBranch,
        filePath,
        oldPath,
        cwd
      );
    },

    async getVcsFileBytesForDiff(
      diffType: DiffType,
      defaultBranch: string,
      filePath: string,
      oldPath: string | undefined,
      side: DiffSide,
      maxBytes: number,
      cwd?: string
    ): Promise<FileBytesRead> {
      const provider = await getProviderForOperation(diffType, cwd);
      if (!provider.getFileBytes) {
        return { kind: "unavailable" };
      }
      return await provider.getFileBytes(
        diffType,
        defaultBranch,
        filePath,
        oldPath,
        side,
        maxBytes,
        cwd
      );
    },

    async getVcsDiffFingerprint(
      diffType: DiffType,
      defaultBranch = "main",
      cwd?: string,
      options?: GitDiffOptions
    ): Promise<string | null> {
      try {
        const provider = await getProviderForOperation(diffType, cwd);
        if (!provider.getDiffFingerprint) {
          return null;
        }
        return await provider.getDiffFingerprint(
          diffType,
          defaultBranch,
          cwd,
          options
        );
      } catch {
        // Fingerprinting is best-effort: failure means "always fresh", never
        // a user-facing error.
        return null;
      }
    },

    async canStageFiles(diffType: string, cwd?: string): Promise<boolean> {
      const provider = await getProviderForOperation(diffType, cwd);
      return (
        provider.stageFile !== undefined &&
        (provider.canStageFiles?.(diffType) ?? false)
      );
    },

    async stageFile(
      diffType: string,
      filePath: string,
      cwd?: string
    ): Promise<void> {
      const provider = await getProviderForOperation(diffType, cwd);
      if (
        !provider.stageFile ||
        !(provider.canStageFiles?.(diffType) ?? false)
      ) {
        throw new Error(`Staging not available for ${provider.id}`);
      }
      await provider.stageFile(filePath, cwd);
    },

    async unstageFile(
      diffType: string,
      filePath: string,
      cwd?: string
    ): Promise<void> {
      const provider = await getProviderForOperation(diffType, cwd);
      if (
        !provider.unstageFile ||
        !(provider.canStageFiles?.(diffType) ?? false)
      ) {
        throw new Error(`Unstaging not available for ${provider.id}`);
      }
      await provider.unstageFile(filePath, cwd);
    },

    resolveVcsCwd(diffType: string, fallbackCwd?: string): string | undefined {
      const provider = getProviderForDiffType(diffType);
      return provider?.resolveCwd?.(diffType, fallbackCwd) ?? fallbackCwd;
    },

    vcsSupportsSnapshot(
      vcsType: Exclude<VcsSelection, "auto">,
      diffType: string
    ): boolean {
      return getProviderById(vcsType)?.supportsSnapshot?.(diffType) ?? false;
    },

    async materializeVcsSnapshot(
      vcsType: Exclude<VcsSelection, "auto">,
      options: VcsSnapshotOptions
    ): Promise<VcsSnapshot> {
      const provider = getProviderById(vcsType);
      if (
        !provider?.materializeSnapshot ||
        (!options.prCommitPair &&
          !(provider.supportsSnapshot?.(options.diffType) ?? false))
      ) {
        throw new Error(
          `Snapshot materialization does not support the ${options.diffType} ${formatVcsName(vcsType)} review mode.`
        );
      }
      return await provider.materializeSnapshot(options);
    },
  };
};

const isDiffType = (id: string | undefined): id is DiffType =>
  id !== undefined &&
  (GIT_DIFF_TYPES.has(id) ||
    /^(?:jj-(?:current|last|line|all|evolog)|static-patch|p4-default)$/u.test(
      id
    ) ||
    /^(?:commit|jj-commit|gitbutler|worktree|p4-changelist):/u.test(id));
