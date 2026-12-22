import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";

import {
  REVIEW_OUTPUT_FAILED,
  getAgentJobAnnotationContext,
  markJobReviewFailed,
} from "../generated/agent-jobs.ts";
import type { AgentJobInfo } from "../generated/agent-jobs.ts";
import {
  buildAgentReviewUserMessage,
  buildAgentReviewUserMessageForTarget,
} from "../generated/agent-review-message.ts";
import type { WorkspaceReviewPromptContext } from "../generated/agent-review-message.ts";
import type { SessionBridge } from "../generated/ai/session-bridge.ts";
import { fromCallback } from "../generated/ai/types.ts";
import {
  likelyAppHtmlEncoding,
  prewarmAppHtml,
} from "../generated/app-html.ts";
import {
  CallFlowInstallCoordinator,
  callFlowInstallOriginAllowed,
} from "../generated/call-flow-install.ts";
import {
  parseCallFlowInstallRequest,
  resolveCallFlowInstallTargets,
} from "../generated/call-flow-languages.ts";
import type { CallFlowResponse } from "../generated/call-flow-types.ts";
import { CallFlowService } from "../generated/call-flow.ts";
import {
  composeClaudeReviewPrompt,
  buildClaudeCommand,
  parseClaudeStreamOutput,
  transformClaudeFindings,
} from "../generated/claude-review.ts";
import {
  CODE_NAV_MAX_FILE_BYTES,
  resolveCodeNav,
  resolveCodeNavHover,
  validateCodeNavRequest,
  extractChangedFiles,
} from "../generated/code-nav.ts";
import type {
  CodeNavCorpus,
  CodeNavRequest,
  CodeNavRuntime,
} from "../generated/code-nav.ts";
import {
  composeCodexReviewPrompt,
  buildCodexCommand,
  generateOutputPath,
  parseCodexOutput,
  transformReviewFindings,
} from "../generated/codex-review.ts";
import { createCommitAvatarResolver } from "../generated/commit-avatars.ts";
import {
  getCommitDiffInfo,
  getJjCommitDiffInfo,
  listCommitHistory,
  listJjCommitHistory,
  resolveJjCommitRailBase,
} from "../generated/commit-history.ts";
import type { CommitDiffInfo } from "../generated/commit-history.ts";
import {
  agentToolSaveFailed,
  loadConfig,
  saveConfig,
  detectGitUser,
  getServerConfig,
  parseReviewAnalysisConfig,
  resolveAIEnabled,
  resolveSharingEnabled,
  resolveClaudeSandbox,
  resolveCursorSandbox,
  resolveFeedbackHistory,
  resolveGuideHistory,
  resolveGuideShareUrl,
  resolveGitRemoteCheck,
  resolveReviewProgress,
} from "../generated/config.ts";
import { contentHash } from "../generated/draft.ts";
import { isFaviconStyle } from "../generated/favicon.ts";
import {
  appendFeedbackRecord,
  countChangedFiles,
  deriveFeedbackProject,
} from "../generated/feedback-archive.ts";
import type {
  FeedbackDecision,
  FeedbackReviewTarget,
} from "../generated/feedback-archive.ts";
import {
  detectGeneratedFiles,
  detectGeneratedFilesByName,
} from "../generated/generated-files.ts";
import {
  getGitButlerContextRevision,
  getGitButlerPatchFingerprint,
} from "../generated/gitbutler-core.ts";
import {
  buildGuideSnapshot,
  createGuideHtml,
  detectGuideLanguages,
  guideExportFilename,
  resolveGuideViewerAssets,
} from "../generated/guide-format.ts";
import type {
  GuideLaunchReview,
  GuideSnapshot,
  GuideSnapshotSource,
} from "../generated/guide-format.ts";
import {
  readGuideInstructions,
  writeGuideInstructions,
} from "../generated/guide-instructions-store.ts";
import {
  createGuideSession,
  GUIDE_EMPTY_OUTPUT_ERROR,
} from "../generated/guide-review.ts";
import {
  GuideShareError,
  shareGuide,
  unshareBeforeDelete,
  unshareGuide,
} from "../generated/guide-share.ts";
import {
  createGuideStoreSession,
  SAVED_GUIDE_ID_PREFIX,
  updateGuideShare,
} from "../generated/guide-store.ts";
import { GUIDE_VIEWER_MANIFEST } from "../generated/guide-viewer-manifest.ts";
import {
  countUnsentDraftComments,
  hostSessionClosedEvent,
} from "../generated/host-control.ts";
import { resolveOpenInTarget } from "../generated/html-assets-node.ts";
import { canonicalizeJjCommitDiffType } from "../generated/jj-core.ts";
import {
  MARKER_ENGINES,
  composeMarkerReviewPrompt,
  buildMarkerCommand,
  parseMarkerStreamOutput,
  reduceMarkerStream,
  transformMarkerFindings,
  makeMarkerNonce,
  extractMarkerNonce,
} from "../generated/marker-review.ts";
import type { MarkerEngine } from "../generated/marker-review.ts";
import {
  readContainedText,
  readPatchBackedFile,
} from "../generated/patch-backing.ts";
import type { PatchBacking } from "../generated/patch-backing.ts";
import {
  fetchPRArtifactContent,
  fetchPRArtifactDocument,
  PRArtifactDocumentError,
} from "../generated/pr-artifact-document.ts";
import {
  PR_CONTEXT_HEARTBEAT_COMMENT,
  PR_CONTEXT_HEARTBEAT_INTERVAL_MS,
  createPRContextLiveCache,
  serializePRContextSSEEvent,
} from "../generated/pr-context-live.ts";
import {
  checkoutPRHead,
  getPRDiffScopeOptions,
  getPRFullStackFingerprint,
  getPRStackInfo,
  resolveStackInfo,
  resolvePRFullStackBaseRef,
  runPRFullStackDiff,
  runPRLayerLocalDiff,
} from "../generated/pr-stack.ts";
import type { PRDiffScope } from "../generated/pr-stack.ts";
import {
  getDisplayRepo,
  getMRLabel,
  getMRNumberLabel,
  getPRNumber,
  isSameProject,
  prRefFromMetadata,
} from "../generated/pr-types.ts";
import type {
  PRMetadata,
  PRListItem,
  PRRef,
  PRReviewFileComment,
  PRStackTree,
} from "../generated/pr-types.ts";
import { isSameOriginOrNoOrigin } from "../generated/request-origin.ts";
import { getExtraMarkdownExtensions } from "../generated/resolve-file.ts";
import {
  detectRemoteDefaultInfo,
  nextRemoteBaseCheckInterval,
  REMOTE_BASE_CHECK_INTERVAL_MS,
  getFileContentsForDiff as getFileContentsForDiffCore,
  getFileBytesForDiff as getFileBytesForDiffCore,
  getSinceBaseSections,
  isBinaryPatchFile,
  commitFamilyId,
  isSameCwdCommitSwitch,
  listPatchFiles,
  STATIC_PATCH_DIFF_TYPE,
  parseCommitDiffType,
  parseJjCommitDiffType,
  parseWorktreeDiffType,
  resolveBaseBranch,
  validateFilePath,
} from "../generated/review-core.ts";
import type {
  DiffType,
  GitContext,
  RemoteDefaultInfo,
  SinceBaseSections,
  DiffSide,
  FileBytesRead,
} from "../generated/review-core.ts";
import {
  createReviewDraftSession,
  prDraftTargetKey,
} from "../generated/review-draft.ts";
import type { ReviewDraftKeys } from "../generated/review-draft.ts";
import {
  REVIEW_IMAGE_ENDPOINT,
  REVIEW_IMAGE_READ_CONCURRENCY,
  createConcurrencyLimiter,
  handleReviewImageRequest,
  readPRImageSide,
} from "../generated/review-image.ts";
import {
  REVIEW_MARKDOWN_IMAGE_ENDPOINT,
  handleReviewMarkdownImageRequest,
} from "../generated/review-markdown-image.ts";
import { BUILTIN_DEFAULT_PROFILE } from "../generated/review-profiles.ts";
import type { ReviewProfilesResponse } from "../generated/review-profiles.ts";
import {
  captureReviewProgress,
  handleReviewProgress,
} from "../generated/review-progress.ts";
import {
  discoverCuratedSkills,
  resolveRequestedReviewProfile,
  listAllSkills,
  enableReviewSkill,
} from "../generated/review-skill-loader.ts";
import { createReviewTurnPins } from "../generated/review-turn.ts";
import type {
  WorkspaceReviewSession,
  WorkspaceDiffType,
} from "../generated/review-workspace.ts";
import type {
  SemanticDiffAvailability,
  SemanticDiffResponse,
} from "../generated/semantic-diff-types.ts";
import {
  createDefaultSemanticDiffRuntime,
  getSemanticDiffAvailability,
  getSemanticDiffScratchCwd,
  runSemanticDiff,
  semanticDiffCacheKey,
  semanticDiffFileExtsFromSearchParams,
  SemanticDiffResponseCache,
} from "../generated/semantic-diff.ts";
import {
  checkServerSession,
  createServerSessionNonce,
  serverSessionMismatchBody,
} from "../generated/server-session.ts";
import { SingleFlight } from "../generated/single-flight.ts";
import {
  createTourSession,
  TOUR_EMPTY_OUTPUT_ERROR,
} from "../generated/tour-review.ts";
import { resolvePoolCwd } from "../generated/worktree-pool.ts";
import type { WorktreePool } from "../generated/worktree-pool.ts";
import { currentPiHost } from "../pi-host.ts";
import {
  hasText,
  isJsonObject,
  isList,
  leadingInteger,
  nonEmpty,
  required,
} from "../values.ts";
import {
  createAgentJobHandler,
  whichCmd as commandExists,
} from "./agent-jobs.ts";
import type { BuiltJobCommand } from "./agent-jobs.ts";
import { createPiAIRuntime, handlePiAIRequest } from "./ai-runtime.ts";
import { createEditorAnnotationHandler } from "./annotations.ts";
import { createExternalAnnotationHandler } from "./external-annotations.ts";
import {
  handleReviewDraftRequest,
  handleFavicon,
  handleImageRequest,
  readDraftGenerationFromBody,
  readDraftGenerationFromUrl,
  handleUploadRequest,
} from "./handlers.ts";
import {
  handleApiNotFound,
  html,
  json,
  parseBody,
  parseJsonBody,
  readBody,
  send,
} from "./helpers.ts";
import { handleHostControl, resolveHostControlToken } from "./host-control.ts";
import type { HostControl } from "./host-control.ts";
import {
  buildAdvertisedUrl,
  isRemoteSession,
  listenOnPort,
} from "./network.ts";
import { getAvailableOpenInApps, openFileInApp } from "./open-in-apps.ts";
import {
  fetchPR,
  fetchPRContext,
  fetchPRFileContent,
  fetchPRFileBytes,
  fetchPRList,
  fetchPRStack,
  fetchPRViewedFiles,
  getPRUser,
  markPRFilesViewed,
  parseFileLevelComments,
  parsePRReviewAction,
  parsePRUrl,
  prCommandRuntime,
  submitPRReview,
} from "./pr.ts";
import { getRepoInfo } from "./project.ts";
import { createRoutedServer } from "./routes.ts";
import type { Route, RouteContext } from "./routes.ts";
import { resolveSharing } from "./sharing.ts";
import { piUpdateAdvert } from "./update-advert.ts";
import {
  canStageFiles,
  detectRemoteDefaultCompareTarget,
  getVcsContext,
  getVcsDiffFingerprint,
  getVcsFileContentsForDiff,
  getVcsFileBytesForDiff,
  jjRuntime,
  resolveVcsCwd,
  resolveAvailableDiffType,
  reviewRuntime,
  materializeVcsSnapshot,
  runVcsDiff,
  stageFile,
  unstageFile,
  vcsOwnsDiffType,
  vcsSupportsSnapshot,
} from "./vcs.ts";

export type {
  DiffOption,
  DiffType,
  GitContext,
} from "../generated/review-core.ts";

const piCodeNavRuntime: CodeNavRuntime = {
  async runCommand(command, args, options) {
    return await fromCallback((resolve) => {
      const proc = spawn(command, args, {
        cwd: options?.cwd,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      if (options?.timeoutMs !== undefined && options.timeoutMs !== 0) {
        timer = setTimeout(() => {
          timedOut = true;
          proc.kill();
        }, options.timeoutMs);
      }
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      proc.stdout.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
      proc.stderr.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });
      proc.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
        if (timer) {
          clearTimeout(timer);
        }
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
          stderr: Buffer.concat(stderrChunks).toString("utf-8"),
          exitCode: code ?? 1,
          interrupted: timedOut || signal !== null,
        });
      });
      proc.on("error", () => {
        if (timer) {
          clearTimeout(timer);
        }
        resolve({ stdout: "", stderr: "command not found", exitCode: 127 });
      });
    });
  },

  readFile: async (filePath, options) =>
    await readContainedText(
      reviewRuntime,
      options?.cwd ?? process.cwd(),
      filePath,
      CODE_NAV_MAX_FILE_BYTES
    ),
  git: reviewRuntime,
};

// Review ingestion completion semantics (REVIEW_OUTPUT_FAILED,
// markJobReviewFailed) now live in the shared agent-jobs module.

// Node equivalent of Bun.which(cmd) — used to pick a guide repair engine
// (prefer whichever schema-enforced CLI is on PATH). Imported as
// `commandExists` from agent-jobs.ts's `whichCmd` (single source of truth;
// the other pre-existing copies in ai-runtime.ts / agent-terminal are left
// alone — out of scope here).

/** Detect if running inside WSL (Windows Subsystem for Linux) */
const detectWSL = (): boolean => {
  if (process.platform !== "linux") {
    return false;
  }
  if (os.release().toLowerCase().includes("microsoft")) {
    return true;
  }
  try {
    if (existsSync("/proc/version")) {
      const content = readFileSync("/proc/version", "utf-8").toLowerCase();
      return content.includes("wsl") || content.includes("microsoft");
    }
  } catch {
    /* ignore */
  }
  return false;
};

export interface ReviewDecision {
  approved: boolean;
  feedback: string;
  reviewDirectory?: string;
  annotations: unknown[];
  agentSwitch?: string;
  exit?: boolean;
  /** The host closed the session: an `exit` that keeps the draft. */
  closedBy?: "agent";
  /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
  unsentAnnotations?: number;
  /** The review was posted to the PR platform (`POST /api/pr-action`); `feedback` is only its status line. */
  platform?: true;
  /**
   * What the decision is about, as the server shows it NOW: the active PR's
   * URL (after any in-place `/api/pr-switch`), the workspace root, or the
   * working tree the active diff reads. Absent for a static patch.
   */
  target?: string;
}

export interface ReviewServerResult {
  port: number;
  portSource: "env" | "remote-default" | "random";
  url: string;
  isRemote: boolean;
  waitForDecision: () => Promise<ReviewDecision>;
  stop: () => void;
  /** Host-only status and close (packages/shared/host-control.ts), for Pi to call in-process. */
  hostControl: HostControl;
}

export interface ReviewServerOptions {
  /** "Ask this session": the in-process bridge to the Pi session that opened this review. */
  sessionBridge?: SessionBridge;
  /** Turns on `/api/host/status` and `/api/host/close` for a caller in another process (never in remote mode). */
  hostControlToken?: string;
  /** Return the active local directory with the decision for cross-directory feedback. */
  includeReviewDirectory?: boolean;
  rawPatch: string;
  gitRef: string;
  htmlContent: string;
  origin?: string;
  diffType?: DiffType | WorkspaceDiffType;
  gitContext?: GitContext;
  /**
   * Initial base branch the caller used to compute `rawPatch`. When a caller
   * overrides the detected default (e.g. `openCodeReview({ defaultBranch })`),
   * this must be forwarded so the server's internal `currentBase` state, the
   * `/api/diff` response, and downstream agent prompts stay consistent with
   * the patch that's already on screen.
   */
  initialBase?: string;
  /**
   * The caller pinned `initialBase` deliberately (a `--base` flag / an
   * explicit programmatic choice), not merely as the base its initial patch
   * happened to use. Seeds `baseExplicitlyChosen`: canonicalization off,
   * startup upgrade suppressed. Additive and opt-in — plain
   * forward-the-local-name-and-let-it-upgrade callers are unchanged.
   */
  initialBaseExplicit?: boolean;
  /**
   * The caller pinned this session's opening diff type and/or base (CLI
   * flags). Echoed on `/api/diff` so the client must not auto-switch the
   * diff on mount, and must not self-heal the persisted panel-view pair.
   */
  openStatePinned?: boolean;
  /** Freshness token captured atomically with the initial provider patch. */
  initialFingerprint?: string | undefined;
  initialFileIdentities?: Record<string, string>;
  error?: string | undefined;
  sharingEnabled?: boolean;
  /**
   * Whether this session's decision consumer delivers approve-time feedback
   * (decision-control spec §6.4). Mirrors the Bun server: echoed as
   * `approvalNotesSupported` on every diff payload (`/api/diff`,
   * `/api/diff/switch`, `/api/pr-diff-scope`, `/api/pr-switch`) so the advert
   * survives a diff switch. Default false — an absent option advertises
   * "not capable" and the client renders no approve-carrying items.
   */
  approvalNotesSupported?: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
  prMetadata?: PRMetadata;
  /** Platform review writer override used by isolated runtime tests. */
  prReviewSubmitter?: typeof submitPRReview;
  /** In-place PR switch fetcher override used by isolated runtime tests. */
  prFetcher?: typeof fetchPR;
  /**
   * The initial layer patch is missing per-file content (platform APIs
   * withhold patches on very large PRs). Enables the local recompute upgrade
   * once a pool checkout is ready.
   */
  prPatchIncomplete?: boolean;
  /**
   * Detected project name, used to key the durable feedback archive
   * (`feedback/{project}/`). Mirrors the annotate server's `project` option.
   * Callers should pass `detectProjectName()`; without it the server falls
   * back to deriving a name from the review's working directory, which is
   * wrong in PR mode (no `gitContext`, and `--local` points `agentCwd` at a
   * `pool/pr-<n>` checkout, so records would bucket under `pr-123`).
   */
  project?: string;
  /** Working directory for agent processes (e.g., --local worktree). Independent of diff pipeline. */
  agentCwd?: string;
  /**
   * The checkout verified to hold a static patch's base (`resolvePatchBacking`).
   * Read-only lookups only, never the session's `agentCwd`. Absent means none.
   * Mirrors packages/server/review.ts.
   */
  patchBacking?: PatchBacking;
  /** Local parent directory containing multiple child VCS repositories. */
  workspace?: WorkspaceReviewSession;
  /** Per-PR worktree pool. When set, pr-switch creates worktrees instead of checking out. */
  worktreePool?: WorktreePool;
  /**
   * `false` when the caller passed `review --no-git-remote-check` (issue #1553).
   * Highest-priority input to `resolveGitRemoteCheck`; `undefined` leaves
   * PLANNOTATOR_GIT_REMOTE_CHECK / config.gitRemoteCheck to decide.
   */
  gitRemoteCheck?: boolean;
  /** Cleanup callback invoked when server stops (e.g., remove temp worktree) */
  onCleanup?: () => void | Promise<void>;
  /** Called when server starts with the URL, remote status, and port */
  onReady?: (
    url: string,
    isRemote: boolean,
    port: number
  ) => void | Promise<void>;
}

interface CallFlowSource {
  cwd: string;
  vcsType: Parameters<typeof materializeVcsSnapshot>[0];
  diffType: DiffType;
  base: string;
  prCommitPair?: { from: string; to: string };
}

type CompletedJobMeta = Parameters<
  NonNullable<Parameters<typeof createAgentJobHandler>[0]["onJobComplete"]>
>[1];

/**
 * A diff type named by a request. Which types exist is each provider's
 * decision (`vcsOwnsDiffType`), so any non-empty name passes here.
 */
const isDiffTypeName = (value: unknown): value is DiffType =>
  typeof value === "string" && value !== "";

/** The VCS view behind a diff type; a workspace's combined modes read the working tree. */
const vcsDiffType = (diffType: DiffType | WorkspaceDiffType): DiffType =>
  diffType === "workspace-current" ||
  diffType === "workspace-staged" ||
  diffType === "workspace-unstaged" ||
  diffType === "workspace-last"
    ? "uncommitted"
    : diffType;

const initialDiffType = (
  options: ReviewServerOptions
): DiffType | WorkspaceDiffType =>
  options.diffType ?? options.workspace?.diffType ?? "uncommitted";

const hidesWhitespace = (): boolean =>
  loadConfig().diffOptions?.hideWhitespace ?? false;

/** One replaceable value, read back exactly as it was set. */
const createCell = <T>(initial: T) => {
  let value = initial;
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
    },
  };
};

const contextRevisionOf = (context: GitContext | undefined): string =>
  getGitButlerContextRevision(context) ?? "";

/** Two known fingerprints that disagree; an unknown one never counts as a change. */
const fingerprintsDiffer = (a: string | null, b: string | null): boolean =>
  hasText(a) && hasText(b) && a !== b;

const stringField = (
  config: Record<string, unknown> | undefined,
  key: string
): string | undefined => {
  const value = config?.[key];
  return typeof value === "string" ? value : undefined;
};

const markerEngineOf = (id: string): MarkerEngine | undefined =>
  Object.values(MARKER_ENGINES).find((engine) => engine.id === id);

/** Who is reviewing, and the PR they opened. */
const describeSession = async (options: ReviewServerOptions) => {
  const gitUser = detectGitUser(
    options.workspace?.root ?? options.gitContext?.cwd
  );
  const prRef = options.prMetadata
    ? prRefFromMetadata(options.prMetadata)
    : null;
  return {
    gitUser,
    sessionVcsType: options.gitContext?.vcsType,
    prRef,
    platformUser: prRef ? await getPRUser(prRef) : null,
  };
};

const initialPRScopeOptions = (
  options: ReviewServerOptions,
  metadata: PRMetadata
) =>
  getPRDiffScopeOptions(
    metadata,
    options.worktreePool !== undefined || hasText(options.agentCwd)
  );

const fetchStackTree = async (
  ref: PRRef,
  metadata: PRMetadata
): Promise<PRStackTree | null> => {
  try {
    return await fetchPRStack(ref, metadata);
  } catch {
    return null;
  }
};

/** The files the platform says were viewed; none when it cannot say. */
const fetchViewedPaths = async (ref: PRRef): Promise<string[]> => {
  try {
    const viewed = await fetchPRViewedFiles(ref);
    return Object.entries(viewed)
      .filter(([, isViewed]) => isViewed)
      .map(([filePath]) => filePath);
  } catch {
    return [];
  }
};

const prRepoInfo = (metadata: PRMetadata) => ({
  display: getDisplayRepo(metadata),
  branch: `${getMRLabel(metadata)} ${getMRNumberLabel(metadata)}`,
});

const initialRepoInfo = (
  options: ReviewServerOptions
): ReturnType<typeof getRepoInfo> | undefined => {
  // Static patch: the session has no repository. Whatever repo the process
  // happens to sit in is NOT the patch's origin, and advertising it would put
  // an unrelated repo and branch in the review header.
  if (options.diffType === STATIC_PATCH_DIFF_TYPE) {
    return undefined;
  }
  if (options.prMetadata) {
    return prRepoInfo(options.prMetadata);
  }
  return options.workspace
    ? { display: path.basename(options.workspace.root), branch: "Workspace" }
    : getRepoInfo(options.gitContext?.cwd);
};

const patchBackingOf = (options: ReviewServerOptions): PatchBacking =>
  options.diffType === STATIC_PATCH_DIFF_TYPE && options.patchBacking
    ? options.patchBacking
    : { kind: "none" };

const launchDiffContext = (view: {
  diffType: DiffType | WorkspaceDiffType;
  base: string;
  gitRef: string;
  snapshotId: string;
  isWorkspace: boolean;
  isPR: boolean;
}): AgentJobInfo["diffContext"] | undefined => {
  if (view.isWorkspace) {
    return { mode: view.diffType, worktreePath: null };
  }
  if (view.isPR) {
    return undefined;
  }
  const worktree = view.diffType.startsWith("worktree:")
    ? parseWorktreeDiffType(view.diffType)
    : null;
  return {
    mode: worktree?.subType ?? view.diffType,
    base: view.base,
    worktreePath: worktree?.path ?? null,
    ...(view.diffType.startsWith("gitbutler:") && {
      label: view.gitRef,
      snapshotId: view.snapshotId,
    }),
  };
};

/**
 * The post-image path of a numstat entry, whose rename forms are
 * "src/{old => new}/f" and "old => new": refs use post-image paths, matching
 * what the agent sees.
 */
const numstatPath = (raw: string): string => {
  const brace = /^(?<before>.*)\{.* => (?<renamed>.*)\}(?<after>.*)$/u.exec(
    raw
  )?.groups;
  if (brace) {
    return `${brace.before}${brace.renamed}${brace.after}`.replaceAll(
      "//",
      "/"
    );
  }
  return raw.split(" => ").at(-1) ?? raw;
};

const parseNumstat = (stdout: string) =>
  stdout.split("\n").flatMap((line) => {
    const [additions, deletions, ...rest] = line.split("\t");
    const raw = rest.join("\t");
    // Binary files report "-\t-\tpath" — count as 0/0.
    return line.trim() === "" || raw === ""
      ? []
      : [
          {
            path: numstatPath(raw),
            additions: Number(additions) || 0,
            deletions: Number(deletions) || 0,
          },
        ];
  });

/**
 * The engine a guide repair runs on. Prefer the failed job's OWN engine,
 * marker or not, when its binary is present on this machine: the failed job
 * got far enough to produce capturable output, so that engine is PROVABLY
 * runnable here — a fact no other candidate can claim. claude/codex are only a
 * FALLBACK (in that order) when the failed engine's binary is missing, because
 * binary presence alone means installed, not authenticated/usable — a broken
 * claude repair would itself become the newest failed job and hijack the
 * recovery panel next render, a doom loop. Marker engines' binary name can
 * differ from the engine id (Cursor's CLI binary is `agent`, not `cursor`), so
 * resolve it through the engine before falling back to the id itself.
 */
const repairEngineFor = (requested: string | undefined): string => {
  const failedEngine = nonEmpty(requested);
  if (
    failedEngine !== undefined &&
    commandExists(markerEngineOf(failedEngine)?.binary ?? failedEngine)
  ) {
    return failedEngine;
  }
  return (
    ["claude", "codex"].find((command) => commandExists(command)) ??
    failedEngine ??
    "claude"
  );
};

const prGuideSource = (metadata: PRMetadata): GuideSnapshotSource => ({
  kind: "pr",
  repo: getDisplayRepo(metadata),
  branch: metadata.headBranch,
  headSha: metadata.headSha,
  pr: {
    url: metadata.url,
    number: getPRNumber(metadata),
    title: metadata.title,
    // The portable guide format names only github/gitlab; other
    // platforms omit the optional field rather than widen it.
    ...(metadata.platform === "github" || metadata.platform === "gitlab"
      ? { platform: metadata.platform }
      : {}),
  },
});

const counted = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

type AvailableDiffType = ReturnType<typeof resolveAvailableDiffType>;

/** A list of ticks, as the client sent it. */
const isFlagList = (value: unknown): value is boolean[] => Array.isArray(value);

const isFileCommentList = (value: unknown): value is PRReviewFileComment[] =>
  Array.isArray(value);

const isPathList = (value: unknown): value is string[] => Array.isArray(value);

const fileCommentsOf = (value: unknown): PRReviewFileComment[] => {
  const comments = value ?? [];
  if (!isFileCommentList(comments)) {
    throw new TypeError("fileComments must be a list");
  }
  return comments;
};

const pathsOf = (value: unknown): string[] => {
  if (!isPathList(value)) {
    throw new TypeError("filePaths must be a list");
  }
  return value;
};

/** The PR a platform review names; empty when it is about the one on screen. */
const targetPrUrlOf = (value: unknown): string => {
  if (value === undefined || value === null) {
    return "";
  }
  return typeof value === "string" ? value : JSON.stringify(value);
};

const isCodeNavRequest = (body: unknown): body is CodeNavRequest =>
  validateCodeNavRequest(body) === null;

const submittedDecision = (
  approved: boolean,
  feedback: string,
  annotations: readonly unknown[]
): FeedbackDecision => {
  if (!approved) {
    return "feedback";
  }
  return feedback.trim() !== "" || annotations.length > 0
    ? "approved-with-notes"
    : "lgtm";
};

const parseJsonObject = (raw: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const readBodyOrNull = async (req: IncomingMessage): Promise<string | null> => {
  try {
    return await readBody(req);
  } catch {
    return null;
  }
};

/** How to share a guide. Every field is optional, so no body at all means the defaults. */
const parseShareRequest = (
  raw: string | null
): { mode: "plain" | "encrypted"; ttlSeconds?: number } | { error: string } => {
  const body = raw === null ? null : parseJsonObject(raw.trim() || "{}");
  if (!body) {
    return { error: "Invalid JSON" };
  }
  if (body.public !== undefined && typeof body.public !== "boolean") {
    return { error: "public must be a boolean" };
  }
  const mode = body.public === true ? "plain" : "encrypted";
  const { ttlSeconds } = body;
  if (ttlSeconds === undefined) {
    return { mode };
  }
  return typeof ttlSeconds === "number" &&
    Number.isSafeInteger(ttlSeconds) &&
    ttlSeconds > 0
    ? { mode, ttlSeconds }
    : { error: "ttlSeconds must be a positive integer" };
};

const answerShareError = (res: ServerResponse, error: unknown): void => {
  if (error instanceof GuideShareError) {
    json(res, { error: error.message }, 502);
    return;
  }
  json(res, { error: "internal error" }, 500);
};

/** Job fields the store persists for export provenance. Mirrors packages/server/review.ts. */
const guideSaveJob = (job: AgentJobInfo) => ({
  id: job.id,
  ...(job.engine === undefined ? {} : { engine: job.engine }),
  ...(job.model === undefined ? {} : { model: job.model }),
  generatedAt: job.endedAt ?? Date.now(),
});

const semanticDiffEnabled = (): boolean =>
  loadConfig().reviewAnalysis?.semanticDiff !== false;
const callFlowEnabled = (): boolean =>
  loadConfig().reviewAnalysis?.callFlow === true;

const createSemanticDiffRuntime = (cwd: string) => ({
  ...createDefaultSemanticDiffRuntime(),
  cwd,
});

const reviewAlreadyDecided = (res: ServerResponse) => {
  json(res, { error: "This review session has already been decided." }, 409);
};

// Durable checkpoints belong to detached Bun reviews; never imply Pi saved one.
const routeHostSuspend = ({ res, url }: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/host/suspend" ||
    url.pathname.startsWith("/api/review-lifecycle/");
  if (!matches) {
    return false;
  }
  json(
    res,
    {
      error: "Durable review suspension is unavailable in Pi",
      code: "review_lifecycle_unsupported",
    },
    404
  );
  return true;
};

const routeImage = ({ res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/image";
  if (!matches) {
    return false;
  }
  handleImageRequest(res, url);

  return true;
};

const routePostUpload = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches = url.pathname === "/api/upload" && req.method === "POST";
  if (!matches) {
    return false;
  }
  await handleUploadRequest(req, res);

  return true;
};

const routeGetAgents = ({ req, res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/agents" && req.method === "GET";
  if (!matches) {
    return false;
  }
  json(res, { agents: [] });

  return true;
};

const routeGetAgentsReviewProfiles = ({
  req,
  res,
  url,
}: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/agents/review-profiles" && req.method === "GET";
  if (!matches) {
    return false;
  }
  // Custom reviews discovery. Reloaded per request, no file watching.
  // Catalog only — directory listing, no SKILL.md bodies read here.
  // Bodies are read at launch, for the one selected skill.
  const body: ReviewProfilesResponse = {
    profiles: [
      {
        id: BUILTIN_DEFAULT_PROFILE.id,
        label: BUILTIN_DEFAULT_PROFILE.label,
        source: BUILTIN_DEFAULT_PROFILE.source,
        ...(BUILTIN_DEFAULT_PROFILE.default === undefined
          ? {}
          : { default: BUILTIN_DEFAULT_PROFILE.default }),
      },
      ...discoverCuratedSkills().map((s) => ({
        id: `skill:${s.name}`,
        label: s.name,
        source: "user" as const,
        sourcePath: s.sourcePath,
      })),
    ],
  };
  json(res, body);

  return true;
};

const routeGetAgentsSkills = ({ req, res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/agents/skills" && req.method === "GET";
  if (!matches) {
    return false;
  }
  // All discovered skills for the "add a review" picker, each flagged
  // with whether it is already enabled.
  json(res, { skills: listAllSkills() });

  return true;
};

const routePostAgentsReviewSkills = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches =
    url.pathname === "/api/agents/review-skills" && req.method === "POST";
  if (!matches) {
    return false;
  }
  // Enable a skill as a review (curation write to review-skills.json).
  let name: unknown;
  try {
    ({ name } = await parseBody(req));
  } catch {
    json(res, { error: "Invalid JSON" }, 400);
    return true;
  }
  if (typeof name !== "string" || name.length === 0) {
    json(res, { error: "`name` is required." }, 400);
    return true;
  }
  try {
    json(res, enableReviewSkill(name));
  } catch (error) {
    json(
      res,
      {
        error:
          error instanceof Error ? error.message : "Could not enable review.",
      },
      400
    );
  }

  return true;
};

const routeGetAgentsGuideInstructions = ({
  req,
  res,
  url,
}: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/agents/guide-instructions" && req.method === "GET";
  if (!matches) {
    return false;
  }
  // Guided Review standing instructions (#1265) — server-owned, stored in
  // the data dir like review-skills.json. Guide launches apply the stored
  // text when the launch body carries none.
  json(res, { instructions: readGuideInstructions() });

  return true;
};

const routePutAgentsGuideInstructions = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches =
    url.pathname === "/api/agents/guide-instructions" && req.method === "PUT";
  if (!matches) {
    return false;
  }
  let instructions: unknown;
  try {
    ({ instructions } = await parseBody(req));
  } catch {
    json(res, { error: "Invalid JSON" }, 400);
    return true;
  }
  if (typeof instructions !== "string") {
    json(res, { error: "`instructions` must be a string." }, 400);
    return true;
  }
  json(res, { instructions: writeGuideInstructions(instructions) });

  return true;
};

const routeReviewDiscussions = ({ req, res, url }: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/review-discussions" ||
    url.pathname.startsWith("/api/review-discussions/");
  if (!matches) {
    return false;
  }
  // Headless discussion forks currently target the standalone Codex/Claude CLI.
  json(
    res,
    {
      supported: false,
      available: false,
      threads: [],
      version: 0,
      snapshotId: "",
      reason: "Discussion forks are not supported by the Pi server.",
    },
    req.method === "GET" ? 200 : 501
  );

  return true;
};

const routeFaviconPng = ({ res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/favicon.png";
  if (!matches) {
    return false;
  }
  handleFavicon(res);

  return true;
};

const routeUnknownApi = ({ res, url }: RouteContext): boolean => {
  if (!url.pathname.startsWith("/api/")) {
    return false;
  }
  handleApiNotFound(res, url.pathname);

  return true;
};

export const startReviewServer = async (
  options: ReviewServerOptions
): Promise<ReviewServerResult> => {
  const aiEnabled = resolveAIEnabled();
  const submitPlatformReview = options.prReviewSubmitter ?? submitPRReview;
  let draftKey = contentHash(options.rawPatch);
  let prMeta = options.prMetadata;
  const isPRMode = !!prMeta;
  // Static patch mode (`--patch-file`): caller-supplied diff bytes, no repo,
  // no working tree. Advertised as `sourceKind: "patch"` on every diff payload
  // (absent reads as "vcs") and enforced by 400ing the endpoints that would
  // otherwise resolve the patch's paths against an unrelated cwd. Mirrors
  // packages/server/review.ts.
  const isStaticPatchMode = options.diffType === STATIC_PATCH_DIFF_TYPE;
  const { workspace } = options;
  const isWorkspaceMode = !!workspace;
  const hasLocalAccess = !!options.gitContext;
  let clientGitContext = options.gitContext;
  const turnPins = createReviewTurnPins();
  const isRemote = isRemoteSession();
  const wslFlag = detectWSL();
  const {
    gitUser,
    sessionVcsType,
    platformUser,
    prRef: initialPRRef,
  } = await describeSession(options);
  let prRef = initialPRRef;
  let prStackInfo = prMeta ? getPRStackInfo(prMeta) : null;
  let prDiffScopeOptions = prMeta ? initialPRScopeOptions(options, prMeta) : [];

  let prListCache: PRListItem[] | null = null;
  let prListCacheTime = 0;
  // Platform APIs withhold per-file patches on very large PRs. When the layer
  // patch is incomplete, a local recompute (exact merge-base diff, no size
  // limits) becomes available once a pool checkout exists — the layer
  // fingerprint flips to drive the refresh notice, and the pr-diff-scope
  // "layer" branch performs the upgrade. Tracked per-PR across pr-switch.
  // Partiality is INFORMATION (the platform withheld content) and is always
  // reported; whether a local recompute can be OFFERED is a separate
  // capability, gated on the pool below (layerUpgradeAvailable).
  let layerPatchIncomplete = isPRMode && options.prPatchIncomplete === true;
  const layerUpgradeAvailable = !!options.worktreePool;
  const prSwitchCache = new Map<
    string,
    { metadata: PRMetadata; rawPatch: string; patchIncomplete?: boolean }
  >();
  const prStackTreeCache = new Map<string, PRStackTree | null>();
  const prContextLive = createPRContextLiveCache({
    fetchContext: fetchPRContext,
  });
  const warmPRContext = (url: string, ref: PRRef): void => {
    prContextLive.warm(url, ref);
  };

  // Fetch full stack tree (best-effort — always try in PR mode so root PRs
  // that target the default branch can still discover descendant PRs)
  let prStackTree: PRStackTree | null = null;
  const openPR = async (ref: PRRef, metadata: PRMetadata): Promise<void> => {
    prSwitchCache.set(metadata.url, {
      metadata,
      rawPatch: options.rawPatch,
      patchIncomplete: layerPatchIncomplete,
    });
    warmPRContext(metadata.url, ref);
    // Without a tree the client falls back to buildMinimalStackTree().
    prStackTree = await fetchStackTree(ref, metadata);
    prStackTreeCache.set(metadata.url, prStackTree);
    const resolved = resolveStackInfo(metadata, prStackTree, prStackInfo);
    if (resolved && !prStackInfo) {
      prStackInfo = resolved;
      prDiffScopeOptions = initialPRScopeOptions(options, metadata);
    }
  };

  // GitHub viewed file state, best-effort.
  let initialViewedFiles: string[] = [];
  if (prMeta && prRef) {
    await openPR(prRef, prMeta);
    initialViewedFiles = await fetchViewedPaths(prRef);
  }
  let repoInfo = initialRepoInfo(options);
  const editorAnnotations = createEditorAnnotationHandler();
  const externalAnnotations = createExternalAnnotationHandler("review");

  let currentPatch = options.rawPatch;
  let currentFileIdentities = options.initialFileIdentities;
  let currentGitRef = options.gitRef;
  let currentDiffType = initialDiffType(options);
  let currentError = options.error;
  let currentHideWhitespace = hidesWhitespace();
  let originalPRPatch = options.rawPatch;
  let originalPRGitRef = options.gitRef;
  let originalPRError = options.error;
  let currentPRDiffScope: PRDiffScope = "layer";
  // Draft keys for the diff on screen (#1590), mirroring the Bun server:
  // patch key only outside PR mode (unchanged behavior), plus the PR's stable
  // target key in PR mode. Read late — a PR switch or scope change moves both.
  const reviewDrafts = createReviewDraftSession();
  const currentDraftKeys = (): ReviewDraftKeys => ({
    patchKey: draftKey,
    targetKey:
      isPRMode && prMeta ? prDraftTargetKey(prMeta, currentPRDiffScope) : null,
  });
  // Monotonic guard for PR scope/switch state writes. Scope requests now park
  // on long awaits (checkout warmup, full recompute) — a request that resumed
  // after a NEWER scope select or pr-switch must not overwrite their state.
  let prScopeEpoch = 0;
  // Monotonic guard for /api/diff/switch (mirrors Bun review.ts) — concurrent
  // switches would otherwise clobber each other's snapshot across awaits.
  let diffSwitchEpoch = 0;
  // Older analysis-setting responses must not describe a superseded view.
  let reviewAnalysisEpoch = 0;
  let reviewAnalysisMutationEpoch: number | null = null;
  // Tracks the base branch the user picked from the UI. Agent review prompts
  // read this (not gitContext.defaultBranch) so they analyze the same diff
  // the reviewer is currently looking at. Honors an explicit initialBase from
  // the caller — e.g. programmatic Pi callers can request a non-detected base.
  const detectedCompareTarget = (): string =>
    (options.gitContext?.defaultBranch ?? "") ||
    (options.gitContext?.compareTarget?.fallback ?? "") ||
    "main";
  let currentBase = hasText(options.initialBase)
    ? options.initialBase
    : detectedCompareTarget();
  const isGitButlerCommittedView = (
    diffType: string = currentDiffType
  ): boolean =>
    diffType.startsWith("gitbutler:stack:") ||
    diffType.startsWith("gitbutler:branch:");
  let baseEverSwitched = false;
  // True once the user picks a base from the picker (explicitBase on the
  // switch body). Disables the bare-local-name → origin/* canonicalization:
  // the picker offers local and remote refs as distinct choices, so an
  // explicit local pick must be honored even when the two point at
  // different commits. A caller-pinned base (`--base` via
  // initialBaseExplicit) seeds it for the same reason.
  let baseExplicitlyChosen = options.initialBaseExplicit === true;
  const resolveReviewBase = (
    requestedBase?: string,
    explicitlyChosen = baseExplicitlyChosen,
    activeBase = currentBase
  ): string => {
    const resolved = resolveBaseBranch(requestedBase, detectedCompareTarget());
    // Canonicalize a bare local default name ("main") to its tracking ref
    // ("origin/main") — the startup upgrade races the first /api/diff, so a
    // client that loaded early re-sends "main" on the next switch/refresh and
    // would revert the server to the stale local branch. Only when the remote
    // default is known, the requested base is exactly its local name, AND the
    // user has never explicitly picked a base — an explicit local pick (and
    // every echo after it) is honored verbatim.
    const remoteBranch = remoteDefaultInfo?.branch;
    if (
      !explicitlyChosen &&
      hasText(remoteBranch) &&
      remoteBranch.startsWith("origin/") &&
      resolved === remoteBranch.replace(/^origin\//u, "")
    ) {
      return remoteBranch;
    }
    // Second rule, independent of remoteDefaultInfo: if the SESSION is
    // already on the upgraded tracking ref and a non-explicit request echoes
    // its bare local name, stay on the tracking ref. remoteDefaultInfo comes
    // from a SECOND probe that can lag the startup upgrade by seconds — in
    // that window the rule above is blind, and a diff-type/whitespace switch
    // echoing "main" would commit the session back onto the stale local
    // branch (and set baseEverSwitched, permanently blocking the upgrade).
    if (!explicitlyChosen && activeBase === `origin/${resolved}`) {
      return activeBase;
    }
    return resolved;
  };

  // --- Diff staleness fingerprint (mirrors packages/server/review.ts) -------
  // Captured beside every patch snapshot; GET /api/diff/fresh recomputes and
  // compares so the client can show a "diff out of date — refresh" notice when
  // files change mid-review. Best-effort: null = "cannot fingerprint" and is
  // reported fresh, never stale.
  let currentFingerprint =
    options.initialFingerprint ??
    getGitButlerPatchFingerprint(
      vcsDiffType(currentDiffType),
      currentPatch,
      clientGitContext
    );
  const computeDiffFingerprint = async (): Promise<string | null> => {
    try {
      if (workspace) {
        return await workspace.getFingerprint();
      }
      if (isPRMode) {
        if (currentPRDiffScope === "layer") {
          // Platform-computed diff — immutable locally. The :incomplete
          // suffix keeps the baseline honest across the local-recompute
          // upgrade (the upgrade recaptures without it); the upgrade notice
          // itself is client-driven via prPatchIncomplete, not this probe.
          // Recaptured on pr-switch.
          const suffix = layerPatchIncomplete ? ":incomplete" : "";
          return `pr-layer:${prMeta?.url ?? ""}${suffix}`;
        }
        // Full-stack: three-dot diff against the local checkout — fingerprint
        // (merge-base, HEAD), which changes exactly when the patch can.
        const fullStackCwd =
          (options.worktreePool && prMeta
            ? options.worktreePool.resolve(prMeta.url)
            : undefined) ?? options.agentCwd;
        if (!prMeta) {
          return null;
        }
        return await getPRFullStackFingerprint(
          reviewRuntime,
          prMeta,
          fullStackCwd
        );
      }
      if (!hasLocalAccess) {
        return null;
      }
      return await getVcsDiffFingerprint(
        vcsDiffType(currentDiffType),
        currentBase,
        options.gitContext?.cwd,
        { hideWhitespace: currentHideWhitespace }
      );
    } catch {
      return null;
    }
  };
  // Fire-and-forget capture: never delays the snapshot response it describes.
  // Generation-guarded: two rapid switches can resolve their captures out of
  // order — only the LATEST capture may write the baseline, otherwise a stale
  // fingerprint would make /api/diff/fresh report stale forever.
  let fingerprintGeneration = 0;
  let pendingFingerprintCapture: Promise<string | null> | null = null;
  const fileContentFingerprintProbes = new SingleFlight<string | null>();
  const callFlowService = new CallFlowService();
  // In-app opt-in runtime install (mirrors Bun review.ts). Completion
  // invalidates the service's 30 second runtime probe cache so the very
  // next capability advert resolves available without a server restart.
  const callFlowInstall = new CallFlowInstallCoordinator({
    onSettled: (ok) => {
      if (ok) {
        callFlowService.invalidateRuntimeState();
      }
    },
  });
  // PLANNOTATOR_REVIEW_PROGRESS / config.reviewProgress: when off, no snapshot
  // exists, so the endpoint answers `available: false` without touching disk and
  // the client keeps viewed marks in the draft, as for unsupported modes.
  const captureProgress = async () => {
    if (!resolveReviewProgress(loadConfig())) {
      return await Promise.resolve(null);
    }
    const cwd = options.gitContext
      ? (options.gitContext.cwd ?? process.cwd())
      : undefined;
    return await captureReviewProgress(
      {
        patch: currentPatch,
        ...(currentFileIdentities === undefined
          ? {}
          : { fileIdentities: currentFileIdentities }),
        diffType: currentDiffType,
        base: currentBase,
        ...(cwd === undefined ? {} : { cwd }),
        ...(sessionVcsType === undefined ? {} : { vcsType: sessionVcsType }),
        ...(prMeta?.url === undefined ? {} : { prUrl: prMeta.url }),
        prScope: currentPRDiffScope,
        ...(workspace?.root === undefined
          ? {}
          : { workspaceRoot: workspace.root }),
      },
      reviewRuntime.runGit
    );
  };
  // Captured once at startup: either by the initial fingerprint capture below
  // or, when the caller already supplied a fingerprint, right after it.
  const progressSnapshot = createCell<ReturnType<typeof captureProgress>>(
    Promise.resolve(null)
  );
  const captureDiffFingerprint = (knownFingerprint?: string): void => {
    progressSnapshot.set(captureProgress());
    // A fingerprint capture marks a committed review-view change. Stop work
    // for the prior snapshot even when the new view cannot run CallDiff.
    callFlowService.cancelAll();
    fileContentFingerprintProbes.clear();
    fingerprintGeneration += 1;
    const generation = fingerprintGeneration;
    if (knownFingerprint !== undefined) {
      currentFingerprint = knownFingerprint;
      pendingFingerprintCapture = null;
      return;
    }
    // Never leave the previous snapshot's baseline attached while the new
    // capture is pending. Expansion waits for this promise when necessary.
    currentFingerprint = null;
    const capture = computeDiffFingerprint();
    pendingFingerprintCapture = capture;
    const settleBaseline = async (): Promise<void> => {
      const fingerprint = await capture;
      if (generation === fingerprintGeneration) {
        currentFingerprint = fingerprint;
        pendingFingerprintCapture = null;
      }
    };
    void settleBaseline();
  };
  if (currentFingerprint === null) {
    captureDiffFingerprint();
  } else {
    progressSnapshot.set(captureProgress());
  }

  // --- Base staleness vs the remote (mirrors Bun review.ts) -----------------
  // `origin/<default>` is GitHub's state as of the last fetch. The startup
  // ls-remote also carries the remote tip SHA; comparing it to the local
  // tracking ref tells us whether the baseline is behind. Refreshed lazily at
  // most once a minute (network call, unlike the 5s fingerprint probe).
  let remoteDefaultInfo: RemoteDefaultInfo | null = null;
  let baseBehindRemote = false;
  let lastRemoteBaseCheck = 0;
  // Interval policy (base cadence + failure backoff) is shared with the Bun
  // runtime in review-core so the two cannot drift.
  let remoteBaseCheckIntervalMs = REMOTE_BASE_CHECK_INTERVAL_MS;
  // Session-wide opt-out (#1553): `--no-git-remote-check`, PLANNOTATOR_GIT_REMOTE_CHECK,
  // or `{ "gitRemoteCheck": false }`. Resolved ONCE so a config edit mid-session
  // cannot start network traffic the user opted out of at launch.
  const remoteCheckEnabled = resolveGitRemoteCheck(
    options.gitRemoteCheck === false,
    loadConfig()
  );
  // Session shape: a plain local git review, so a remote base exists to talk
  // about at all. Kept separate from the opt-out because an EXPLICIT Fetch is
  // the user asking for the network — the opt-out is about the automatic
  // probes, so `/api/fetch-base` stays reachable with the remote check off.
  const gitRemoteSessionApplies = (): boolean =>
    !!options.gitContext &&
    !isPRMode &&
    (!sessionVcsType || sessionVcsType === "git");
  const remoteBaseCheckApplies = (): boolean =>
    remoteCheckEnabled && gitRemoteSessionApplies();

  // Only base-relative diff types (since-base / branch / merge-base) care
  // about the base being behind the remote; the banner must not show under
  // uncommitted/staged/etc.
  const baseRelevantDiffType = (
    diffType: string = currentDiffType
  ): boolean => {
    const t = parseWorktreeDiffType(diffType)?.subType ?? diffType;
    return t === "since-base" || t === "branch" || t === "merge-base";
  };

  // Local-only computation from the cached remote tip — no network. Parameters
  // let switch handlers evaluate a staged snapshot before committing it.
  const computeBaseBehindRemote = async (
    base: string = currentBase,
    diffType: string = currentDiffType,
    explicitlyChosen = baseExplicitlyChosen
  ): Promise<boolean> => {
    // Capture once: a concurrent refreshRemoteBaseInfo can null
    // remoteDefaultInfo (transient ls-remote failure) during the rev-parse
    // await below — reading the global after it would throw.
    const remoteInfo = remoteDefaultInfo;
    if (
      !remoteBaseCheckApplies() ||
      !baseRelevantDiffType(diffType) ||
      !hasText(remoteInfo?.remoteHeadSha)
    ) {
      return false;
    }
    // Match the remote default branch as either its local name ("main") or
    // the tracking ref ("origin/main"), and compare by RESOLVED SHA — this is
    // what makes the check work when currentBase is the bare local name (the
    // case whenever origin/HEAD's local symref isn't set; Pi forwards that
    // local name as initialBase).
    //
    // A local name the user EXPLICITLY picked is exempt: they chose the local
    // ref over origin/* on purpose, and Fetch advances origin/* — the banner
    // would be un-clearable nagging about a deliberate choice (same treatment
    // as any non-default base).
    const remoteBranch = remoteInfo.branch;
    const localName = remoteBranch.replace(/^origin\//u, "");
    const matchesDefault =
      base === remoteBranch || (base === localName && !explicitlyChosen);
    if (!matchesDefault) {
      return false;
    }
    // --verify: without it, `rev-parse --end-of-options <ref>` echoes the flag
    // as a literal first output line, so .trim() never equals the SHA and the
    // banner was stuck true on every repo with a remote.
    const local = await reviewRuntime.runGit(
      [
        "--no-optional-locks",
        "rev-parse",
        "--verify",
        "--end-of-options",
        base,
      ],
      { cwd: options.gitContext?.cwd }
    );
    return (
      local.exitCode === 0 && local.stdout.trim() !== remoteInfo.remoteHeadSha
    );
  };

  const recomputeBaseBehindRemote = async (): Promise<void> => {
    baseBehindRemote = await computeBaseBehindRemote();
  };

  const refreshRemoteBaseInfo = async (): Promise<void> => {
    if (!remoteBaseCheckApplies()) {
      return;
    }
    lastRemoteBaseCheck = Date.now();
    remoteDefaultInfo = await detectRemoteDefaultInfo(
      reviewRuntime,
      options.gitContext?.cwd
    );
    // Negative caching (#1553): detectRemoteDefaultInfo returns null for
    // every failure mode, so back off on failure and reset the moment the
    // remote answers again.
    remoteBaseCheckIntervalMs = nextRemoteBaseCheckInterval(
      remoteBaseCheckIntervalMs,
      remoteDefaultInfo !== null
    );
    await recomputeBaseBehindRemote();
  };

  const maybeRefreshRemoteBaseInfo = (): void => {
    if (!remoteBaseCheckApplies()) {
      return;
    }
    if (Date.now() - lastRemoteBaseCheck < remoteBaseCheckIntervalMs) {
      return;
    }
    lastRemoteBaseCheck = Date.now();
    void refreshRemoteBaseInfo().catch(() => {
      // Intentionally empty.
    });
  };

  // Commit-author avatar resolution for /api/commits — session-scoped so the
  // forge lookups (gh/glab) and their failures are paid at most once.
  const commitAvatars = createCommitAvatarResolver(prCommandRuntime);

  // --- Since-base sections sidecar (mirrors Bun review.ts) ------------------
  const isSinceBaseActive = (diffType: string = currentDiffType): boolean => {
    if (isPRMode || workspace || !options.gitContext) {
      return false;
    }
    const effective = parseWorktreeDiffType(diffType)?.subType ?? diffType;
    return effective === "since-base";
  };
  // --- Commit metadata sidecar (mirrors Bun review.ts) -----------------------
  // When a commit:<sha> diff is active, the full commit message (rendered as
  // markdown client-side) heads the all-files view. Avatar enrichment reuses
  // the session cache. diffType parameterized for the same pin-before-await
  // discipline as buildSectionsSidecar.
  const buildCommitInfoSidecar = async (
    diffType: string = currentDiffType
  ): Promise<CommitDiffInfo | undefined> => {
    if (isPRMode || workspace || !options.gitContext) {
      return undefined;
    }
    const effective = parseWorktreeDiffType(diffType)?.subType ?? diffType;
    const sha = parseCommitDiffType(effective)?.sha;
    const jjCommitId = parseJjCommitDiffType(effective)?.commitId;
    if (!hasText(sha) && !hasText(jjCommitId)) {
      return undefined;
    }
    const cwd = resolveVcsCwd(diffType, options.gitContext.cwd);
    const info = hasText(jjCommitId)
      ? await getJjCommitDiffInfo(jjRuntime, jjCommitId, cwd)
      : await getCommitDiffInfo(reviewRuntime, required(sha), cwd);
    if (!info) {
      return undefined;
    }
    const avatars = await commitAvatars.resolve(cwd, [info.authorEmail]);
    const avatarUrl = avatars.get(info.authorEmail);
    return hasText(avatarUrl) ? { ...info, avatarUrl } : info;
  };

  // Base AND diff type are parameterized so callers can pin them to a
  // snapshot taken before an await — reading the globals inside would race
  // the startup base upgrade and concurrent diff-type switches.
  const buildSectionsSidecar = async (
    base: string = currentBase,
    diffType: string = currentDiffType
  ): Promise<SinceBaseSections | undefined> => {
    if (!isSinceBaseActive(diffType)) {
      return undefined;
    }
    const cwd = resolveVcsCwd(diffType, options.gitContext?.cwd);
    return (await getSinceBaseSections(reviewRuntime, base, cwd)) ?? undefined;
  };

  // --- Generated-files sidecar (#1317, mirrors Bun review.ts) ----------------
  // Two-layer generated detection for the served patch's paths so the client
  // can collapse those diffs by default, GitHub-style: built-in name defaults
  // (lockfiles, minified assets — no git needed) refined by `.gitattributes`
  // `linguist-generated`, which wins in both directions (set marks, unset
  // un-marks even a built-in name, unspecified keeps the default).
  // Presentation-layer only: the patch is never filtered and snapshot/
  // fingerprint semantics are untouched. Attribute refinement runs for plain
  // local Git sessions only — PR worktrees, workspace multi-repo, jj, and
  // GitButler get the name-based defaults alone rather than guessing
  // attributes for a tree git can't authoritatively resolve here. Patch and
  // diff type are parameterized for the same pin-before-await discipline as
  // buildSectionsSidecar.
  const buildGeneratedFilesSidecar = async (
    patch: string = currentPatch,
    diffType: string = currentDiffType
  ): Promise<string[] | undefined> => {
    const paths = listPatchFiles(patch).map((f) => f.path);
    const plainLocalGit =
      !isPRMode &&
      !workspace &&
      options.gitContext &&
      (sessionVcsType ?? "git") === "git";
    const generated =
      plainLocalGit === true
        ? await detectGeneratedFiles(
            reviewRuntime,
            resolveVcsCwd(diffType, required(options.gitContext).cwd),
            paths
          )
        : detectGeneratedFilesByName(paths);
    return generated.length > 0 ? generated : undefined;
  };

  // Decoupled startup probes (a forwarded initialBase must NOT suppress the
  // staleness check — the Pi divergence): always probe remote staleness, and
  // only upgrade currentBase to the upstream ref when no explicit base given.
  // Upgrade currentBase to the upstream tracking ref ("origin/main") when no
  // explicit base was requested, OR when the forwarded base is just the bare
  // LOCAL name of that same default ("main"). Only origin/* is fetchable, so
  // leaving currentBase as bare "main" makes the "behind GitHub" banner
  // un-clearable (Fetch advances origin/main, not local main). Canonicalizing
  // "main" -> "origin/main" never overrides a deliberately-chosen feature base.
  //
  // Skipped entirely when the remote check is off (#1553):
  // detectRemoteDefaultCompareTarget itself runs an ls-remote, so the opt-out
  // would not be honest if only the staleness probe were suppressed. The base
  // then stays whatever local ref discovery resolved.
  const upgradeStartupBase = async (gitCwd?: string): Promise<void> => {
    let remote: string | null | undefined;
    try {
      remote = await detectRemoteDefaultCompareTarget(gitCwd, sessionVcsType);
    } catch {
      return;
    }
    if (!hasText(remote) || baseEverSwitched || currentBase === remote) {
      return;
    }
    const localName = remote.replace(/^origin\//u, "");
    // An explicitly-pinned base (`--base main`) means the LOCAL ref
    // on purpose — never upgrade it, even when it is the default's
    // bare local name. Unpinned forwarded local names keep upgrading.
    if (
      options.initialBaseExplicit === true ||
      (hasText(options.initialBase) && currentBase !== localName)
    ) {
      return;
    }
    // Rebuild the diff for the upgraded base BEFORE swapping it in, and
    // commit base+patch+ref+fingerprint together — otherwise the initial
    // patch (built against the old base) would be served under the new
    // base label: a mixed-base review. Skip if the user switched meanwhile.
    try {
      const rebuilt = await runVcsDiff(
        vcsDiffType(currentDiffType),
        remote,
        gitCwd,
        {
          hideWhitespace: currentHideWhitespace,
          captureFileIdentities: true,
        }
      );
      if (!baseEverSwitched) {
        currentBase = remote;
        currentPatch = rebuilt.patch;
        currentFileIdentities = rebuilt.fileIdentities;
        currentGitRef = rebuilt.label;
        currentError = rebuilt.error;
        // draftKey doubles as the snapshot id the freshness probe
        // compares against each client's echoed ?snapshot= — a client
        // that loaded the pre-upgrade patch mismatches and gets the
        // "Diff out of date · Refresh" banner; later loads carry the
        // new id and stay fresh. That per-client signal is what lets
        // the fingerprint re-baseline unconditionally here.
        draftKey = contentHash(currentPatch);
        captureDiffFingerprint();
      }
    } catch {
      /* keep the initial base+patch — they still match each other */
    }
  };
  const probeRemoteBase = async (gitCwd?: string): Promise<void> => {
    await upgradeStartupBase(gitCwd);
    try {
      await refreshRemoteBaseInfo();
    } catch {
      // Best-effort: the next probe tries again.
    }
  };
  if (remoteCheckEnabled && !isPRMode && options.gitContext) {
    void probeRemoteBase(options.gitContext.cwd);
  }

  // Agent jobs — background process manager (late-binds serverUrl via getter).
  // Spawned jobs run on this machine, so their API URL is pinned to loopback
  // and never inherits the advertised-URL host override (a tailnet-only
  // hostname must not break local agent jobs).
  let serverUrl = "";
  let agentApiUrl = "";
  /**
   * The review's target as it stands at decision time (named in every
   * decision a host delivers): the active PR's URL, the workspace root, or
   * the working tree the active diff reads. A static patch has none here.
   */
  const activeReviewTarget = (): string | undefined => {
    if (isPRMode) {
      return prMeta?.url;
    }
    if (isStaticPatchMode) {
      return undefined;
    }
    if (workspace) {
      return workspace.root;
    }
    return (
      resolveVcsCwd(currentDiffType, options.gitContext?.cwd) ??
      options.gitContext?.cwd ??
      undefined
    );
  };
  const resolveAgentCwd = (): string => {
    if (workspace) {
      return workspace.root;
    }
    if (options.worktreePool && prMeta) {
      const poolPath = options.worktreePool.resolve(prMeta.url);
      if (hasText(poolPath)) {
        return poolPath;
      }
    }
    if (hasText(options.agentCwd)) {
      return options.agentCwd;
    }
    return (
      resolveVcsCwd(currentDiffType, options.gitContext?.cwd) ?? process.cwd()
    );
  };
  // The current PR's local checkout if one is usable, else null. Mirrors the
  // Bun review server's resolvePRLocalCwd: a pool entry that exists but isn't
  // ready yet yields null (no usable checkout), distinct from resolveAgentCwd
  // which always falls back to a cwd for agent/launch resolution. Used to
  // advertise the Open-in root to the client without a page reload.
  const resolvePRLocalCwd = (): string | null => {
    const pool = options.worktreePool;
    if (pool && prMeta) {
      const r = resolvePoolCwd(pool, prMeta.url);
      if (r.kind === "ready") {
        return r.path;
      }
      if (r.kind === "pending") {
        return null;
        // warming up — don't fall back
      }
    }
    return hasText(options.agentCwd) && existsSync(options.agentCwd)
      ? options.agentCwd
      : null;
  };
  const ensurePRCallFlowCwd = async (): Promise<string | null> => {
    if (options.worktreePool && prMeta) {
      try {
        const result = await options.worktreePool.ensure(reviewRuntime, prMeta);
        return result.path;
      } catch {
        return null;
      }
    }
    return resolvePRLocalCwd();
  };
  // Strict launch root for /api/open-in: in PR pool mode only the PR's own
  // checkout is acceptable — never the launch-repo fallback resolveAgentCwd
  // uses. Returns [] until ready so resolveOpenInTarget rejects (the button is
  // gated off then anyway); non-PR resolves to the working tree as usual.
  const resolveOpenInRoot = (): string | string[] => {
    if (workspace) {
      return workspace.root;
    }
    if (options.worktreePool && prMeta) {
      return resolvePRLocalCwd() ?? [];
    }
    return (
      options.agentCwd ??
      resolveVcsCwd(currentDiffType, options.gitContext?.cwd) ??
      process.cwd()
    );
  };
  const getWorkspacePromptContext = ():
    | WorkspaceReviewPromptContext
    | undefined => {
    if (!workspace) {
      return undefined;
    }
    return workspace.getPromptContext();
  };

  // GitButler's picker topology can change while the visible patch stays
  // byte-identical. Include its compact context revision in the snapshot id so
  // a refresh in one tab cannot make another tab's stale picker look current.
  // Other VCS snapshot ids remain byte-for-byte unchanged. Mirrors Bun.
  let currentContextRevision = contextRevisionOf(clientGitContext);

  // Ask AI "changes under review" context for the CURRENT view, built by the
  // SAME machine the review jobs use (contextOnly=true). Returned in the diff
  // payloads so the chat latches it onto user messages; recomputed wherever the
  // view changes. Mirrors packages/server/review.ts buildCurrentAiReviewContext.
  // Parameterized so response handlers that SNAPSHOT the served state before
  // an await can build the AI context from that same snapshot — reading the
  // live globals here would let the startup base upgrade hand Ask AI a
  // context for a different changeset than the rendered patch.
  // Snapshot identity clients echo on freshness probes: the content hash
  // PLUS the view mode. Mode is included so a cross-tab mode switch with a
  // byte-identical patch (layer vs full-stack on a single-PR stack) still
  // flags old tabs; the BASE is deliberately excluded so a same-commit base
  // canonicalization (main -> origin/main) stays banner-silent. draftKey
  // itself stays a pure content hash — drafts survive content-identical
  // mode round-trips.
  const currentSnapshotId = (): string =>
    `${draftKey}:${currentDiffType}${isPRMode ? `:${currentPRDiffScope}` : ""}${currentContextRevision ? `:${currentContextRevision}` : ""}${currentFileIdentities ? `:${contentHash(JSON.stringify(currentFileIdentities))}` : ""}`;

  // --- Durable feedback archive (Node mirror of packages/server/review.ts) ---
  //
  // Code review persisted nothing on submit: the draft was deleted, the
  // decision promise settled, and a timed-out agent meant the review existed
  // nowhere. Every submission now appends one record to
  // feedback/{project}/index.jsonl BEFORE the draft is deleted, carrying diff
  // IDENTITY (refs, view, snapshot id, size) but never the patch bytes.
  // Project bucketing: prefer the caller's detected project name. The cwd
  // fallback is only right for a plain local review — PR mode has no
  // gitContext, and `--local` sets agentCwd to a `pool/pr-<n>` checkout, so
  // deriving from cwd there would file every PR review under `pr-123`.
  //
  // Known limitation, deliberately not chased here: a caller that passes no
  // project AND reviews a moved/renamed working directory buckets under the
  // new directory name, exactly like the rest of the data dir does.
  const feedbackProject = (): string =>
    hasText(options.project?.trim())
      ? options.project
      : deriveFeedbackProject(
          options.gitContext?.cwd ?? options.agentCwd ?? process.cwd()
        );

  const feedbackReviewTarget = (): FeedbackReviewTarget => {
    const target: FeedbackReviewTarget = {
      diffType: currentDiffType,
      base: currentBase,
      gitRef: currentGitRef,
      snapshotId: currentSnapshotId(),
      changedFiles: countChangedFiles(currentPatch),
      patchBytes: currentPatch.length,
    };
    if (sessionVcsType) {
      target.vcsType = sessionVcsType;
    } else if (workspace) {
      target.vcsType = "workspace";
    }
    const cwd = options.gitContext?.cwd ?? options.agentCwd;
    if (hasText(cwd)) {
      target.cwd = cwd;
    }
    if (prMeta) {
      target.pr = {
        provider: prMeta.platform,
        repo: getDisplayRepo(prMeta),
        number: getPRNumber(prMeta),
      };
    }
    return target;
  };

  /**
   * Returns whether the draft delete may proceed: false only when a durable
   * write was expected and failed, so the draft stays as the recovery copy.
   */
  const archiveReviewSubmission = (
    feedback: unknown,
    annotations: unknown,
    decision: FeedbackDecision
  ): boolean => {
    if (!resolveFeedbackHistory(loadConfig())) {
      return true;
    }
    const feedbackText = typeof feedback === "string" ? feedback : "";
    const annotationList = Array.isArray(annotations) ? annotations : [];
    const hasContent =
      feedbackText.trim().length > 0 || annotationList.length > 0;
    const written = appendFeedbackRecord({
      project: feedbackProject(),
      origin: options.origin ?? "pi",
      surface: "review",
      decision,
      target: { review: feedbackReviewTarget() },
      feedback: feedbackText,
      annotations: annotationList,
    });
    return written !== null || !hasContent;
  };

  const buildCurrentAiReviewContext = (
    patch: string = currentPatch,
    base: string = currentBase,
    diffType: DiffType = vcsDiffType(currentDiffType)
  ): string | undefined => {
    if (!aiEnabled) {
      return undefined;
    }
    const workspacePrompt = getWorkspacePromptContext();
    if (workspacePrompt) {
      return buildAgentReviewUserMessageForTarget(
        { kind: "workspace", patch, workspace: workspacePrompt },
        true
      );
    }
    // Ready-checked (matches Bun): a warming PR checkout must NOT claim local
    // access, or the agent would be told to diff a checkout that isn't there.
    const hasCheckout =
      !!options.gitContext ||
      (options.worktreePool && prMeta
        ? resolvePRLocalCwd() !== null
        : hasText(options.agentCwd));
    return buildAgentReviewUserMessage(
      patch,
      diffType,
      {
        defaultBranch: base,
        hasLocalAccess: hasCheckout,
        prDiffScope: currentPRDiffScope,
      },
      prMeta,
      true
    );
  };
  const tour = createTourSession();
  const guide = createGuideSession();
  const pendingGuideUpdates = new Set<string>();
  // Durable guide persistence (#1112): autosaves validated guides to
  // ${PLANNOTATOR_DATA_DIR}/guides/{repo-key}/ and serves them back through
  // the existing guide endpoints as `saved:{id}` pseudo job ids. All getters
  // are late-bound — prMeta/currentDiffType can change mid-session.
  // Mirrors packages/server/review.ts's guideStore wiring.
  const guideStore = createGuideStoreSession({
    runGit: async (args, cwd) => {
      const result = await reviewRuntime.runGit(args, { cwd });
      return result.exitCode === 0 ? result.stdout : null;
    },
    getGitCwd: () =>
      isPRMode || isWorkspaceMode || !options.gitContext
        ? undefined
        : (resolveVcsCwd(currentDiffType, options.gitContext.cwd) ??
          options.gitContext.cwd ??
          process.cwd()),
    getPRInfo: () =>
      prMeta
        ? {
            url: prMeta.url,
            headSha: prMeta.headSha,
            label: `${getMRLabel(prMeta)} ${getMRNumberLabel(prMeta)}`,
          }
        : null,
    getBranchLabel: () =>
      hasText(clientGitContext?.currentBranch)
        ? clientGitContext?.currentBranch
        : options.gitContext?.currentBranch,
    getFallbackDir: () => workspace?.root ?? options.agentCwd ?? process.cwd(),
    writesEnabled: () => resolveGuideHistory(loadConfig()),
  });

  /** Snapshot for exporting a guide (`saved:{id}` → store; live job → session launch review, store fallback). */
  const resolveGuideSnapshotForExport = async (
    jobId: string
  ): Promise<GuideSnapshot | null> => {
    if (jobId.startsWith(SAVED_GUIDE_ID_PREFIX)) {
      return await guideStore.getSavedGuideSnapshot(
        jobId.slice(SAVED_GUIDE_ID_PREFIX.length)
      );
    }
    const live = guide.getGuide(jobId);
    const launchReview = guide.getLaunchReview(jobId);
    if (live && launchReview) {
      const job = agentJobs.getJob(jobId);
      return buildGuideSnapshot({
        guide: live,
        reviewed: live.reviewed,
        review: launchReview,
        generator: {
          ...(job?.engine === undefined ? {} : { engine: job.engine }),
          ...(job?.model === undefined ? {} : { model: job.model }),
          ...(job?.endedAt === undefined
            ? {}
            : { generatedAt: new Date(job.endedAt).toISOString() }),
        },
      });
    }
    return await guideStore.getJobGuideSnapshot(jobId);
  };

  const semanticDiffScratchCwd = getSemanticDiffScratchCwd();
  const resolveSemanticDiffCwd = (
    diffType: DiffType = vcsDiffType(currentDiffType)
  ): string => {
    if (workspace) {
      return workspace.root;
    }
    if (options.worktreePool && prMeta) {
      const poolPath = options.worktreePool.resolve(prMeta.url);
      if (hasText(poolPath)) {
        return poolPath;
      }
    }
    if (hasText(options.agentCwd)) {
      return options.agentCwd;
    }
    if (options.gitContext) {
      const vcsCwd = resolveVcsCwd(diffType, options.gitContext.cwd);
      if (hasText(vcsCwd)) {
        return vcsCwd;
      }
      if (hasText(options.gitContext.cwd)) {
        return options.gitContext.cwd;
      }
    }
    return semanticDiffScratchCwd;
  };
  const semanticDiffCache = new SemanticDiffResponseCache();
  const semanticDiffAvailabilityCache = new Map<
    string,
    Promise<SemanticDiffAvailability>
  >();

  const getSemanticDiffAvailabilityForCwd = async (
    cwd: string
  ): Promise<SemanticDiffAvailability> => {
    const cached = semanticDiffAvailabilityCache.get(cwd);
    if (cached) {
      return await cached;
    }

    const probe = async (): Promise<SemanticDiffAvailability> => {
      try {
        return await getSemanticDiffAvailability(
          createSemanticDiffRuntime(cwd)
        );
      } catch (error) {
        return {
          available: false,
          reason: "sem-probe-failed",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    };
    const next = probe();
    semanticDiffAvailabilityCache.set(cwd, next);
    return await next;
  };

  const getSemanticDiffAdvert = async (
    diffType: DiffType = vcsDiffType(currentDiffType),
    enabled = semanticDiffEnabled()
  ) => {
    if (!enabled) {
      return { available: false, enabled: false };
    }
    if (isGitButlerCommittedView(diffType)) {
      return { available: false };
    }
    const availability = await getSemanticDiffAvailabilityForCwd(
      resolveSemanticDiffCwd(diffType)
    );
    return {
      available: availability.available,
      ...(hasText(availability.semVersion)
        ? { semVersion: availability.semVersion }
        : {}),
      ...(hasText(availability.semSource)
        ? { semSource: availability.semSource }
        : {}),
    };
  };

  const getSemanticDiff = async (url: URL): Promise<SemanticDiffResponse> => {
    if (!semanticDiffEnabled()) {
      return {
        status: "unavailable",
        reason: "disabled",
        message: "Semantic diff is disabled in Settings → Analysis.",
      };
    }
    if (isGitButlerCommittedView()) {
      return {
        status: "unavailable",
        reason: "gitbutler-committed-view",
        message:
          "Semantic diff is unavailable for committed GitButler views because the live workspace may contain other layers.",
      };
    }
    const cwd = resolveSemanticDiffCwd();
    const fileExts = semanticDiffFileExtsFromSearchParams(url.searchParams);
    const cacheKey = semanticDiffCacheKey({
      rawPatch: currentPatch,
      cwd,
      fileExts,
    });
    const cached = semanticDiffCache.get(cacheKey, currentPatch);
    if (cached) {
      return cached;
    }

    const result = await runSemanticDiff(
      { rawPatch: currentPatch, cwd, fileExts },
      createSemanticDiffRuntime(cwd)
    );
    if (result.status === "ok") {
      semanticDiffCache.set(cacheKey, currentPatch, result);
    } else if (result.status === "error") {
      // Cooldown-memoized: request rate (file badges remount on scroll) must
      // not drive sem execution rate when it's failing.
      semanticDiffCache.setFailure(cacheKey, currentPatch, result);
    }
    return result;
  };

  const getCallFlowAdvert = async (
    diffType: DiffType = vcsDiffType(currentDiffType),
    enabled = callFlowEnabled()
  ) =>
    await callFlowService.getAdvert(enabled, {
      snapshotSupported:
        !workspace &&
        (isPRMode || vcsSupportsSnapshot(sessionVcsType ?? "git", diffType)),
      rawPatch: currentPatch,
    });

  /** Why call flow cannot run for the view on screen, or null when it can. */
  const callFlowRefusal = async (
    requestedSnapshot: string
  ): Promise<CallFlowResponse | null> => {
    if (
      !hasText(requestedSnapshot) ||
      requestedSnapshot !== currentSnapshotId()
    ) {
      return {
        status: "stale",
        reason: "snapshot-mismatch",
        message:
          "The review changed before call flow could start. Refresh and try again.",
      };
    }
    if (!callFlowEnabled()) {
      return {
        status: "disabled",
        reason: "disabled",
        message: "Call flow is disabled in Settings → Analysis.",
      };
    }
    if (workspace) {
      return {
        status: "unsupported",
        reason: "workspace-unsupported",
        message:
          "Call flow does not yet support multi-repository workspace reviews.",
      };
    }
    const advert = await getCallFlowAdvert();
    if (advert.state === "unsupported") {
      return {
        status: "unsupported",
        reason: advert.reason ?? "view-unsupported",
        message:
          advert.message ?? "Call flow is not available for this review view.",
      };
    }
    return null;
  };

  /** The checkout and comparison a PR's call flow reads. */
  const prCallFlowSource = async (
    metadata: PRMetadata
  ): Promise<CallFlowSource | CallFlowResponse> => {
    if (currentPRDiffScope === "layer" && layerPatchIncomplete) {
      return {
        status: "unsupported",
        reason: "incomplete-patch",
        message:
          "Call flow is unavailable until the complete PR layer diff is available locally.",
      };
    }
    const cwd = await ensurePRCallFlowCwd();
    if (!hasText(cwd)) {
      return {
        status: "unavailable",
        reason: "checkout-unavailable",
        message: "Call flow needs a local PR checkout, which is not ready.",
      };
    }
    if (
      currentPRDiffScope === "full-stack" &&
      hasText(metadata.defaultBranch)
    ) {
      const baseRef = await resolvePRFullStackBaseRef(
        reviewRuntime,
        metadata.defaultBranch,
        cwd
      );
      return hasText(baseRef)
        ? { cwd, vcsType: "git", diffType: "merge-base", base: baseRef }
        : {
            status: "unavailable",
            reason: "base-unavailable",
            message: "The full-stack base commit is unavailable locally.",
          };
    }
    return {
      cwd,
      vcsType: "git",
      diffType: vcsDiffType(currentDiffType),
      base: currentBase,
      prCommitPair: {
        from: metadata.mergeBaseSha ?? metadata.baseSha,
        to: metadata.headSha,
      },
    };
  };

  const localCallFlowSource = (): CallFlowSource | CallFlowResponse => {
    const cwd =
      resolveVcsCwd(currentDiffType, options.gitContext?.cwd) ??
      options.gitContext?.cwd ??
      options.agentCwd ??
      process.cwd();
    return hasText(cwd)
      ? {
          cwd,
          vcsType: sessionVcsType ?? "git",
          diffType: vcsDiffType(currentDiffType),
          base: currentBase,
        }
      : {
          status: "unavailable",
          reason: "checkout-unavailable",
          message: "Call flow requires a local Git checkout.",
        };
  };

  const getCallFlow = async (url: URL): Promise<CallFlowResponse> => {
    const requestedSnapshot = url.searchParams.get("snapshot") ?? "";
    const refusal = await callFlowRefusal(requestedSnapshot);
    if (refusal) {
      return refusal;
    }
    const source = prMeta
      ? await prCallFlowSource(prMeta)
      : localCallFlowSource();
    if ("status" in source) {
      return source;
    }

    const baseline = pendingFingerprintCapture
      ? await pendingFingerprintCapture
      : currentFingerprint;
    const before = await computeDiffFingerprint();
    if (
      requestedSnapshot !== currentSnapshotId() ||
      fingerprintsDiffer(baseline, before)
    ) {
      return {
        status: "stale",
        reason: "snapshot-stale",
        message:
          "The files changed before call flow could start. Refresh the review first.",
      };
    }
    const { vcsType, ...comparison } = source;
    return await callFlowService.analyze({
      snapshotId: requestedSnapshot,
      rawPatch: currentPatch,
      snapshot: {
        materialize: async ({ includedExtensions, signal }) =>
          await materializeVcsSnapshot(vcsType, {
            ...comparison,
            rawPatch: currentPatch,
            includedExtensions,
            ...(signal === undefined ? {} : { signal }),
          }),
      },
      verifySnapshot: async () => {
        const after = await computeDiffFingerprint();
        return (
          requestedSnapshot === currentSnapshotId() &&
          !fingerprintsDiffer(before, after)
        );
      },
    });
  };

  /**
   * Everything a job launch reads, taken before any await. A concurrent switch
   * must not retarget the prompt, attribution, or line anchors, and every read
   * in the launch must describe the same changeset, not whatever the reviewer
   * has since switched to.
   */
  const snapshotLaunch = (config?: Record<string, unknown>) => {
    // Fail fast in PR-pool mode when this PR's checkout doesn't exist
    // (e.g. a pr-switch whose worktree creation failed): falling back
    // would run the agent against the wrong revision or directory.
    if (
      options.worktreePool &&
      prMeta &&
      !hasText(options.worktreePool.resolve(prMeta.url))
    ) {
      throw new Error(
        "Local PR checkout unavailable — the agent can't run against the PR files. Retry shortly (the checkout may still be recovering)."
      );
    }
    const workspacePrompt = getWorkspacePromptContext();
    // Resolve the requested review, or throw a clear error. An unresolvable
    // non-default id (renamed/removed skill, stale cookie, malformed request)
    // never silently downgrades to the default — explicit selection is
    // authoritative at this boundary.
    const reviewProfile = resolveRequestedReviewProfile(
      stringField(config, "reviewProfileId")
    );
    // The diff context is fixed at launch (see review.ts buildCommand for the
    // rationale — keeps downstream "Copy All" honest across subsequent
    // context switches).
    const diffContext = launchDiffContext({
      diffType: currentDiffType,
      base: currentBase,
      gitRef: currentGitRef,
      snapshotId: currentSnapshotId(),
      isWorkspace: !!workspacePrompt,
      isPR: !!prMeta,
    });
    return {
      cwd: resolveAgentCwd(),
      prMeta,
      patch: currentPatch,
      diffType: currentDiffType,
      base: currentBase,
      scope: currentPRDiffScope,
      gitRef: currentGitRef,
      layerPatchIncomplete,
      workspacePrompt,
      reviewProfile,
      messageOptions: {
        defaultBranch: currentBase,
        hasLocalAccess:
          !!workspacePrompt ||
          !!options.worktreePool ||
          hasText(options.agentCwd) ||
          !!options.gitContext,
        prDiffScope: currentPRDiffScope,
        ...(workspacePrompt && { workspace: workspacePrompt }),
      },
      /** Launch context recorded on the job, whatever its kind. */
      jobFields: {
        ...(prMeta === undefined ? {} : { prUrl: prMeta.url }),
        ...(isPRMode && { diffScope: currentPRDiffScope }),
        ...(diffContext === undefined ? {} : { diffContext }),
        reviewProfileId: reviewProfile.id,
        reviewProfileLabel: reviewProfile.label,
      },
    };
  };
  type JobLaunch = ReturnType<typeof snapshotLaunch>;

  const buildTourJob = async (
    launch: JobLaunch,
    config?: Record<string, unknown>
  ): Promise<BuiltJobCommand> => {
    const built = await tour.buildCommand({
      cwd: launch.cwd,
      patch: launch.patch,
      diffType: vcsDiffType(launch.diffType),
      options: launch.messageOptions,
      ...(launch.prMeta === undefined ? {} : { prMetadata: launch.prMeta }),
      ...(config === undefined ? {} : { config }),
    });
    return { ...built, ...launch.jobFields };
  };

  /**
   * The changed files the guide's model plans section placement against, from
   * the same launch-time patch as the rest of the launch. The SAME list is
   * snapshotted onto the job (changedFilesSnapshot) and reused by
   * onJobComplete to validate refs, rather than re-deriving from whatever
   * patch/diff/base the reviewer has switched to by the time the job finishes
   * — a mid-generation diff/base switch would otherwise invalidate every ref
   * in an otherwise-valid guide.
   *
   * Very large PRs: the platform API withholds per-file patches
   * (layerPatchIncomplete) — but the PR-mode prompt tells the agent to
   * read the FULL local diff (git diff origin/<base>...HEAD in the
   * checkout). The changed-files block and the validation snapshot must
   * describe that SAME diff: derived from the partial API patch they
   * under-list files to the model and then validation drops its valid
   * refs (or fails the guide closed when no section survives).
   * Recompute names+counts locally when the checkout is ready; on any
   * failure fall back to the partial list — no worse than before.
   * Mirrors packages/server/review.ts's guide branch.
   * Layer scope only — a full-stack patch is already a local full
   * recompute; the layer diff would drop earlier stack layers' files.
   */
  const launchChangedFiles = async (launch: JobLaunch) => {
    const listed = listPatchFiles(launch.patch);
    const baseBranch = launch.prMeta?.baseBranch;
    if (
      !launch.layerPatchIncomplete ||
      launch.scope === "full-stack" ||
      !hasText(baseBranch)
    ) {
      return listed;
    }
    const localCwd = resolvePRLocalCwd();
    if (!hasText(localCwd)) {
      return listed;
    }
    try {
      const res = await reviewRuntime.runGit(
        ["diff", "--numstat", `origin/${baseBranch}...HEAD`],
        { cwd: localCwd }
      );
      const recomputed = res.exitCode === 0 ? parseNumstat(res.stdout) : [];
      return recomputed.length > 0 ? recomputed : listed;
    } catch {
      return listed;
    }
  };

  /** The failed job's captured output, for a guide launched to repair it. */
  const guideRepair = (
    repairOf: string | undefined,
    config?: Record<string, unknown>
  ) => {
    if (!hasText(repairOf)) {
      return config === undefined ? {} : { config };
    }
    const payload = guide.getFailedPayload(repairOf);
    if (!hasText(payload)) {
      throw new Error(
        "No captured output to repair for that job — run the guide again instead."
      );
    }
    return {
      config: {
        ...config,
        engine: repairEngineFor(stringField(config, "engine")),
      },
      repair: { payload },
    };
  };

  const guideLaunchSource = (
    launch: JobLaunch,
    headSha: string | undefined
  ): GuideSnapshotSource => {
    if (launch.workspacePrompt) {
      return {
        kind: "workspace",
        ...(hasText(repoInfo?.display) && { repo: repoInfo.display }),
      };
    }
    if (launch.prMeta) {
      return prGuideSource(launch.prMeta);
    }
    const commitSha = commitFamilyId(launch.diffType) ?? undefined;
    return {
      kind: hasText(commitSha) ? "commit" : "local",
      ...(hasText(repoInfo?.display) && { repo: repoInfo.display }),
      ...(hasText(clientGitContext?.currentBranch) && {
        branch: clientGitContext.currentBranch,
      }),
      ...(hasText(headSha) && { headSha }),
      ...(hasText(commitSha) && { commitSha }),
    };
  };

  const buildGuideJob = async (
    launch: JobLaunch,
    config?: Record<string, unknown>
  ): Promise<BuiltJobCommand> => {
    const changedFiles = await launchChangedFiles(launch);
    const repairOf = nonEmpty(stringField(config, "repairOf"));
    const built = await guide.buildCommand({
      cwd: launch.cwd,
      patch: launch.patch,
      diffType: vcsDiffType(launch.diffType),
      options: launch.messageOptions,
      ...(launch.prMeta === undefined ? {} : { prMetadata: launch.prMeta }),
      changedFiles,
      ...guideRepair(repairOf, config),
    });
    // A repair job's payload is the FAILED job's previously-captured
    // output, not this launch's diff — its file refs were validated
    // (and, for onJobComplete, must be re-validated) against the failed
    // job's own recorded changed-file set. Falling back to this launch's
    // freshly-derived `changedFiles` here would validate a repair against
    // whatever diff/base happens to be on screen right now, reintroducing
    // the destroy-on-switch bug this snapshot exists to prevent — just
    // for repairs instead of the original launch. Fall back only if the
    // failed job's set was never recorded (defensive; shouldn't happen
    // since onJobComplete always records it before returning).
    const repaired = hasText(repairOf)
      ? {
          changedFiles: guide.getLaunchChangedFiles(repairOf),
          context: agentJobs.getJob(repairOf)?.guideContext,
          review: guide.getLaunchReview(repairOf),
        }
      : undefined;
    // Snapshot the launch-time review-target context (#1112): guide jobs
    // run for minutes while the session supports mid-generation PR/diff
    // switching, so the persisted envelope must be labeled with the
    // context this guide is GENERATED against — captured now, carried on
    // the job (guideContext), and read back at completion instead of the
    // live session state. Repairs reuse the FAILED job's own snapshot,
    // same as the changed files above. Mirrors packages/server/review.ts.
    const guideContext =
      repaired?.context ?? (await guideStore.captureLaunchContext());
    // The review this guide describes, for portable export (decision
    // record D6). Mirrors packages/server/review.ts.
    const instructions = stringField(config, "instructions");
    const launchReview: GuideLaunchReview = repaired?.review ?? {
      rawPatch: launch.patch,
      gitRef: launch.gitRef,
      diffType: launch.diffType,
      ...(launch.base && { base: launch.base }),
      source: guideLaunchSource(launch, guideContext.headSha),
      ...(hasText(instructions?.trim()) && {
        customInstructions: instructions,
      }),
    };
    return {
      ...built,
      ...launch.jobFields,
      changedFilesSnapshot:
        repaired?.changedFiles ?? changedFiles.map((f) => f.path),
      guideContext,
      launchReview,
    };
  };

  const buildReviewJob = async (
    provider: string,
    launch: JobLaunch,
    config?: Record<string, unknown>
  ): Promise<BuiltJobCommand | null> => {
    const { cwd, reviewProfile, workspacePrompt } = launch;
    // A custom review skill carries its own instructions and becomes the whole
    // prompt; strip the default framing prose from the user message so only the
    // git/PR context remains. The default review keeps today's message verbatim.
    const isCustomReview = reviewProfile.source === "user";
    const userMessage = workspacePrompt
      ? buildAgentReviewUserMessageForTarget(
          {
            kind: "workspace",
            patch: launch.patch,
            workspace: workspacePrompt,
          },
          isCustomReview
        )
      : buildAgentReviewUserMessage(
          launch.patch,
          vcsDiffType(launch.diffType),
          launch.messageOptions,
          launch.prMeta,
          isCustomReview
        );
    const label = workspacePrompt ? "Workspace Review" : "Code Review";
    const model = nonEmpty(stringField(config, "model"));
    const modelField = model === undefined ? {} : { model };

    if (provider === "codex") {
      const reasoningEffort = nonEmpty(stringField(config, "reasoningEffort"));
      const effortField =
        reasoningEffort === undefined ? {} : { reasoningEffort };
      const fastMode = config?.fastMode === true;
      const outputPath = generateOutputPath();
      const prompt = composeCodexReviewPrompt(userMessage, reviewProfile);
      const command = await buildCodexCommand({
        cwd,
        outputPath,
        prompt,
        ...modelField,
        ...effortField,
        fastMode,
      });
      return {
        command,
        outputPath,
        prompt,
        cwd,
        label,
        ...modelField,
        ...effortField,
        ...(fastMode ? { fastMode: true } : {}),
        ...launch.jobFields,
      };
    }

    if (provider === "claude") {
      const effort = nonEmpty(stringField(config, "effort"));
      const prompt = composeClaudeReviewPrompt(userMessage, reviewProfile);
      const { command, stdinPrompt } = buildClaudeCommand(
        prompt,
        model,
        effort,
        { sandbox: resolveClaudeSandbox(loadConfig()) }
      );
      return {
        command,
        stdinPrompt,
        prompt,
        cwd,
        label,
        captureStdout: true,
        ...modelField,
        ...(effort === undefined ? {} : { effort }),
        ...launch.jobFields,
      };
    }

    // Marker engines (Cursor, OpenCode, Pi) — one branch, same shape as Claude.
    // None of the three has a schema flag, so composeMarkerReviewPrompt ALWAYS
    // appends the marker-block output contract (even for a custom profile —
    // it's the only thing that makes their prose output parseable). The
    // engine's buildArgv passes the prompt as the trailing positional arg and
    // threads the spawn cwd (--workspace for Cursor; OpenCode (#1609) and Pi have
    // no cwd flag — they use the process's actual cwd, which spawnJob
    // already sets from this same cwd).
    // captureStdout is required: the marker block comes back on stdout NDJSON.
    const markerEngine = markerEngineOf(provider);
    if (!markerEngine) {
      return null;
    }
    const thinking = nonEmpty(stringField(config, "thinking"));
    const thinkingField = thinking === undefined ? {} : { thinking };
    // Per-job nonce embedded in the marker contract; recovered from job.prompt
    // at parse time so echoed/quoted bare tags can't be mistaken for the payload.
    const prompt = composeMarkerReviewPrompt(
      reviewProfile,
      userMessage,
      makeMarkerNonce()
    );
    const { command } = buildMarkerCommand(markerEngine, prompt, model, cwd, {
      ...thinkingField,
      cursorSandbox: resolveCursorSandbox(loadConfig()),
    });
    return {
      command,
      prompt,
      cwd,
      label,
      captureStdout: true,
      ...modelField,
      ...thinkingField,
      ...launch.jobFields,
    };
  };

  const normalizeFindingPath = workspace
    ? (filePath: string) => workspace.normalizeAnnotationPath(filePath)
    : undefined;

  /** The PR a job reviewed, as its annotations carry it. */
  const jobPRFields = (prUrl: string | undefined) => {
    if (!hasText(prUrl)) {
      return {};
    }
    const metadata = prSwitchCache.get(prUrl)?.metadata;
    return metadata
      ? {
          prUrl,
          prNumber: getPRNumber(metadata),
          prTitle: metadata.title,
          prRepo: getDisplayRepo(metadata),
        }
      : { prUrl };
  };

  /**
   * Map a job's findings onto annotations and add them to the review; returns
   * why they were refused, if they were. No-ops on an empty set so a clean
   * (zero-finding) review stays "done".
   */
  const ingestFindings = (
    job: AgentJobInfo,
    findings: readonly object[],
    logTag: string
  ): string | undefined => {
    if (findings.length === 0) {
      return undefined;
    }
    // Only tag annotations with a *custom* profile — the default review needs no tag.
    const profileLabel =
      hasText(job.reviewProfileId) &&
      job.reviewProfileId !== BUILTIN_DEFAULT_PROFILE.id
        ? job.reviewProfileLabel
        : undefined;
    const shared = {
      ...jobPRFields(job.prUrl),
      ...(hasText(job.diffScope) && { diffScope: job.diffScope }),
      ...getAgentJobAnnotationContext(job.diffContext),
      ...(hasText(profileLabel) && { reviewProfileLabel: profileLabel }),
    };
    const result = externalAnnotations.addAnnotations({
      annotations: findings.map((finding) => ({ ...finding, ...shared })),
    });
    if (!("error" in result)) {
      return undefined;
    }
    console.error(`[${logTag}] addAnnotations error:`, result.error);
    return result.error;
  };

  const completeCodexReview = async (
    job: AgentJobInfo,
    cwd: string,
    outputPath: string | undefined
  ): Promise<void> => {
    const output = hasText(outputPath)
      ? await parseCodexOutput(outputPath)
      : null;
    if (!output) {
      // Process exited 0 but output is missing/unparseable — not a green run.
      markJobReviewFailed(job, REVIEW_OUTPUT_FAILED);
      return;
    }
    const hasBlockingFindings = output.findings.some(
      (f) => f.priority !== null && f.priority <= 1
    );
    job.summary = {
      correctness: hasBlockingFindings
        ? "Issues Found"
        : output.overall_correctness,
      explanation: output.overall_explanation,
      confidence: output.overall_confidence_score,
    };
    ingestFindings(
      job,
      transformReviewFindings(
        output.findings,
        job.source,
        cwd,
        "Codex",
        normalizeFindingPath
      ),
      "codex-review"
    );
  };

  const completeClaudeReview = (
    job: AgentJobInfo,
    cwd: string,
    stdout: string
  ): void => {
    const output = parseClaudeStreamOutput(stdout);
    if (!output) {
      console.error(
        `[claude-review] Failed to parse output (${stdout.length} bytes, last 200: ${stdout.slice(-200)})`
      );
      markJobReviewFailed(job, REVIEW_OUTPUT_FAILED);
      return;
    }
    // Recompute the verdict from the findings we actually render. Nothing is
    // dropped now (un-pinnable findings become file/general comments), so the
    // count reflects reality and the card can never claim more than it shows.
    const transformed = transformClaudeFindings(
      output.findings,
      job.source,
      cwd,
      normalizeFindingPath
    );
    const counts = { important: 0, nit: 0, pre_existing: 0 };
    for (const a of transformed) {
      counts[a.severity] += 1;
    }
    const total = counts.important + counts.nit + counts.pre_existing;
    job.summary = {
      correctness: counts.important === 0 ? "Correct" : "Issues Found",
      explanation: `${counts.important} important, ${counts.nit} nit, ${counts.pre_existing} pre-existing`,
      confidence: total === 0 ? 1 : Math.max(0, 1 - counts.important * 0.2),
    };
    ingestFindings(job, transformed, "claude-review");
  };

  // --- Marker path (Cursor, OpenCode, Pi) ---
  // FAIL-CLOSED: marker output is prompt-enforced (no schema flag), so any
  // missing/malformed/schema/transform/insertion failure must MUTATE the job
  // to failed — NEVER throw (agent-jobs.ts swallows throws, silently leaving
  // an exit-0 job marked done). Mirrors the Tour fail-closed pattern.
  // Findings carry nullable file/line, classified into line/whole-file/
  // general by transformMarkerFindings — nothing is dropped (same as Claude).
  const completeMarkerReview = (
    job: AgentJobInfo,
    markerEngine: MarkerEngine,
    cwd: string,
    stdout: string
  ): void => {
    // Recover the per-job nonce embedded in the prompt; without it no block
    // can be trusted, so parse fails closed below.
    const nonce = extractMarkerNonce(job.prompt ?? "");
    const output =
      hasText(nonce) && hasText(stdout)
        ? parseMarkerStreamOutput(stdout, markerEngine, nonce)
        : null;
    if (!output) {
      job.status = "failed";
      const providerError = hasText(stdout)
        ? reduceMarkerStream(stdout, markerEngine).providerError
        : null;
      job.error =
        providerError ??
        `${markerEngine.author} review output missing or unparseable (no valid marker JSON).`;
      if (hasText(providerError)) {
        console.error(
          `[${markerEngine.id}-review] Provider error for job ${job.id}: ${providerError}`
        );
      }
      return;
    }

    // Derive the verdict from finding severities (like Claude) rather than
    // trusting the model's free-form `correctness` string. Marker engines
    // have no schema flag, so a model value like "not correct" would be
    // stored verbatim and the detail panel (any string containing "correct"
    // except "incorrect" → green) would invert the displayed result.
    const hasImportant = output.findings.some(
      (f) => f.severity === "important"
    );
    job.summary = {
      correctness: hasImportant ? "Issues Found" : "Correct",
      explanation: output.summary.explanation,
      confidence: output.summary.confidence,
    };

    const refused = ingestFindings(
      job,
      transformMarkerFindings(
        output.findings,
        job.source,
        markerEngine.author,
        cwd,
        normalizeFindingPath
      ),
      `${markerEngine.id}-review`
    );
    if (refused !== undefined) {
      job.status = "failed";
      job.error = `${markerEngine.author} annotation insertion failed: ${refused}`;
    }
  };

  const completeReviewJob = async (
    job: AgentJobInfo,
    meta: CompletedJobMeta
  ): Promise<void> => {
    const cwd = meta.cwd ?? resolveAgentCwd();
    if (job.provider === "codex") {
      await completeCodexReview(job, cwd, meta.outputPath);
      return;
    }
    if (job.provider === "claude") {
      completeClaudeReview(job, cwd, meta.stdout ?? "");
      return;
    }
    const markerEngine = markerEngineOf(job.provider);
    if (markerEngine) {
      completeMarkerReview(job, markerEngine, cwd, meta.stdout ?? "");
    }
  };

  const completeGuideJob = async (
    job: AgentJobInfo,
    meta: CompletedJobMeta
  ): Promise<void> => {
    // Validate refs against the LAUNCH-time changed-file set (snapshotted
    // on the job at buildCommand time), not the current patch — the model
    // planned section placement against that exact file set, and the
    // client already degrades stale refs per-file if the reviewer has
    // since switched diff/base/PR. Re-deriving from the current patch
    // here would spuriously invalidate every ref in an otherwise-valid
    // guide the moment the view changes mid-generation. Falls back to the
    // current patch only if the snapshot is missing (defensive; should
    // not happen in practice — see agent-jobs.ts's changedFilesSnapshot).
    const changedFiles =
      meta.changedFilesSnapshot ??
      listPatchFiles(currentPatch).map((f) => f.path);
    const { summary, error } = await guide.onJobComplete({
      job,
      meta,
      changedFiles,
      ...(meta.launchReview === undefined
        ? {}
        : { launchReview: meta.launchReview }),
    });
    if (!summary) {
      // Same fail-closed precedent as Tour: an exit-0 job with empty,
      // malformed, or fully-invalidated output must not look like a
      // successful card that 404s on /api/guide/:id.
      job.status = "failed";
      job.error = error ?? GUIDE_EMPTY_OUTPUT_ERROR;
      return;
    }
    job.summary = summary;
    // Autosave (#1112): only guides that passed validateGuideOutput
    // ever reach guideResults, so a getGuide hit here IS the
    // validation gate. Failed/invalid guides never write. The job's
    // launch-time context snapshot labels the envelope — never the
    // live session state, which may have PR/diff-switched mid-run.
    const validated = guide.getGuide(job.id);
    if (validated) {
      await guideStore.saveForJob(
        guideSaveJob(job),
        validated,
        job.guideContext,
        meta.launchReview
      );
    }
  };

  const agentJobs = createAgentJobHandler({
    mode: "review",
    getServerUrl: () => agentApiUrl,
    getCwd: resolveAgentCwd,

    async buildCommand(provider, config) {
      const launch = snapshotLaunch(config);
      if (provider === "tour") {
        return await buildTourJob(launch, config);
      }
      if (provider === "guide") {
        return await buildGuideJob(launch, config);
      }
      return await buildReviewJob(provider, launch, config);
    },

    async onJobComplete(job, meta) {
      if (job.provider === "tour") {
        const { summary } = await tour.onJobComplete({ job, meta });
        if (summary) {
          job.summary = summary;
        } else {
          // The process exited 0 but the model returned empty or malformed output
          // and nothing was stored. Flip status so the client doesn't auto-open
          // a successful-looking card that 404s on /api/tour/:id.
          job.status = "failed";
          job.error = TOUR_EMPTY_OUTPUT_ERROR;
        }
        return;
      }
      if (job.provider === "guide") {
        await completeGuideJob(job, meta);
        return;
      }
      await completeReviewJob(job, meta);
    },
  });
  const { sharingEnabled, shareBaseUrl, pasteApiUrl } = resolveSharing(options);
  // Session-constant capability advert; rides every diff payload (see the
  // option's doc). Absent option = false, so old callers advertise honestly.
  const approvalNotesSupported = options.approvalNotesSupported === true;
  // Stale-tab guard (packages/core/server-session.ts): advertised beside
  // approvalNotesSupported on every diff payload and echoed by every
  // decision; a different nonce is refused with 409 session_mismatch.
  // Missing is accepted (older clients).
  const serverSession = createServerSessionNonce();
  const patchBacking = patchBackingOf(options);
  // A static patch is searchable by itself; a verified checkout adds the rest of its repository.
  const codeNavCorpus = (): CodeNavCorpus =>
    isStaticPatchMode
      ? {
          kind: "patch",
          patch: currentPatch,
          ...(patchBacking.kind === "checkout"
            ? { checkout: patchBacking.root }
            : {}),
        }
      : { kind: "checkout", cwd: resolveAgentCwd() };
  // Image preview capability advert (#1598), beside approvalNotesSupported on
  // every diff payload. Off where nothing can be read: a static patch has
  // no repository, and P4 drops binary files from its patch entirely.
  const imagePreviewSupported = !isStaticPatchMode;
  const runImageRead = createConcurrencyLimiter(REVIEW_IMAGE_READ_CONCURRENCY);
  // Markdown preview capability advert: the preview renders the full file, so
  // it is offered wherever /api/file-content can read one (never a static
  // patch). Its images (/api/review-markdown-image) follow imagePreviewSupported.
  const markdownPreviewSupported = !isStaticPatchMode;
  // Where the current mode reads one side of a repository path, as bytes:
  // shared by /api/review-image (#1598) and the Markdown preview's
  // /api/review-markdown-image, mirroring packages/server/review.ts.
  const readReviewSide = async (
    side: DiffSide,
    filePath: string,
    oldPath: string | undefined,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<FileBytesRead> => {
    if (workspace) {
      return await workspace.getFileBytes(filePath, oldPath, side, maxBytes);
    }
    const prCwd =
      options.worktreePool && prMeta
        ? options.worktreePool.resolve(prMeta.url)
        : options.agentCwd;
    if (
      isPRMode &&
      currentPRDiffScope === "full-stack" &&
      hasText(prCwd) &&
      hasText(prMeta?.defaultBranch)
    ) {
      const baseRef = await resolvePRFullStackBaseRef(
        reviewRuntime,
        prMeta.defaultBranch,
        prCwd
      );
      if (!hasText(baseRef)) {
        return { kind: "missing" };
      }
      return await getFileBytesForDiffCore(
        reviewRuntime,
        "merge-base",
        baseRef,
        filePath,
        oldPath,
        side,
        maxBytes,
        prCwd
      );
    }
    if (hasLocalAccess && !isPRMode) {
      return await getVcsFileBytesForDiff(
        vcsDiffType(currentDiffType),
        currentBase,
        filePath,
        oldPath,
        side,
        maxBytes,
        options.gitContext?.cwd
      );
    }
    if (isPRMode && prMeta && prRef) {
      const ref = prRef;
      return await readPRImageSide({
        gitRuntime: reviewRuntime,
        ...(prCwd === undefined ? {} : { poolCwd: prCwd }),
        oldSha: prMeta.mergeBaseSha ?? prMeta.baseSha,
        headSha: prMeta.headSha,
        side,
        filePath,
        ...(oldPath === undefined ? {} : { oldPath }),
        maxBytes,
        fetchBytes: async (sha, repoPath, max) =>
          await fetchPRFileBytes(ref, sha, repoPath, max),
        ...(signal === undefined ? {} : { signal }),
      });
    }
    return { kind: "unavailable" };
  };
  // Session constants that ride every diff payload.
  const capabilities = {
    approvalNotesSupported,
    serverSession,
    imagePreviewSupported,
    markdownPreviewSupported,
    ...(isStaticPatchMode && { sourceKind: "patch" }),
  };
  let reviewDecided = false;
  const decision = Promise.withResolvers<ReviewDecision>();
  const resolveDecision = (result: ReviewDecision): void => {
    reviewDecided = true;
    const target = result.target ?? activeReviewTarget();
    decision.resolve(hasText(target) ? { ...result, target } : result);
  };

  // Host-only session control: mirrors packages/server/review.ts. Closing is
  // the reviewer's Close, marked closedBy "agent", WITHOUT settling the draft
  // or archiving a decision the reviewer never made.
  const hostControlToken = resolveHostControlToken(options.hostControlToken);
  const unsentReviewComments = (): number => {
    const loaded = reviewDrafts.load(currentDraftKeys());
    return loaded.found ? countUnsentDraftComments(loaded.draft) : 0;
  };
  const hostControl: HostControl = {
    status: () => ({
      kind: "review",
      documents: isPRMode && prMeta ? [prMeta.url] : [],
      unsentAnnotations: unsentReviewComments(),
      decided: reviewDecided,
    }),
    close: () => {
      if (reviewDecided) {
        return { closed: false, reason: "decided" };
      }
      const unsentAnnotations = unsentReviewComments();
      resolveDecision({
        approved: false,
        feedback: "",
        annotations: [],
        exit: true,
        closedBy: "agent",
        unsentAnnotations,
      });
      externalAnnotations.broadcast(hostSessionClosedEvent(unsentAnnotations));
      return { closed: true, unsentAnnotations };
    },
  };

  // Set once bound: "Ask this session" answers only a loopback Host with this port.
  const bound: { port?: number } = {};
  const aiRuntime = aiEnabled
    ? await createPiAIRuntime({
        getCwd: resolveAgentCwd,
        ...(options.sessionBridge === undefined
          ? {}
          : { sessionBridge: options.sessionBridge }),
        getServerPort: () => bound.port,
      })
    : null;

  const routeHostControl = ({ req, res, url }: RouteContext): boolean => {
    if (
      !handleHostControl(req, res, url, {
        token: hostControlToken,
        getServerPort: () => bound.port,
        control: hostControl,
      })
    ) {
      return false;
    }
    return true;
  };

  // API: Get tour result
  const routeTour = ({ req, res, url }: RouteContext): boolean => {
    if (!/^\/api\/tour\/[^/]+$/u.test(url.pathname) || req.method !== "GET") {
      return false;
    }
    const jobId = url.pathname.slice("/api/tour/".length);
    const result = tour.getTour(jobId);
    if (!result) {
      json(res, { error: "Tour not found" }, 404);
      return true;
    }
    json(res, result);
    return true;
  };

  // API: Save tour checklist state
  const routeTourChecklist = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const jobId = /^\/api\/tour\/(?<id>[^/]+)\/checklist$/u.exec(url.pathname)
      ?.groups?.id;
    if (!hasText(jobId) || req.method !== "PUT") {
      return false;
    }
    try {
      const { checked } = await parseBody(req);
      if (isFlagList(checked)) {
        tour.saveChecklist(jobId, checked);
      }
      json(res, { ok: true });
    } catch {
      json(res, { error: "Invalid JSON" }, 400);
    }
    return true;
  };

  // API: Get guide result — live job ids, or `saved:{id}` for a
  // persisted guide loaded from the on-disk store (#1112).
  const routeGuide = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    if (!/^\/api\/guide\/[^/]+$/u.test(url.pathname) || req.method !== "GET") {
      return false;
    }
    const jobId = decodeURIComponent(url.pathname.slice("/api/guide/".length));
    if (jobId.startsWith(SAVED_GUIDE_ID_PREFIX)) {
      const saved = await guideStore.getSavedGuideData(
        jobId.slice(SAVED_GUIDE_ID_PREFIX.length)
      );
      if (!saved) {
        json(res, { error: "Guide not found" }, 404);
        return true;
      }
      json(res, saved);
      return true;
    }
    const result = guide.getGuide(jobId);
    if (!result) {
      json(res, { error: "Guide not found" }, 404);
      return true;
    }
    json(res, {
      ...result,
      ...(guideStore.isJobSaved(jobId) ? { saved: true } : {}),
    });
    return true;
  };

  const applyGuideBlocks = async (
    res: ServerResponse,
    job: AgentJobInfo,
    update: Record<string, unknown>
  ): Promise<void> => {
    pendingGuideUpdates.add(job.id);
    try {
      const result = guide.updateBlocks(
        job.id,
        typeof update.revision === "number" ? update.revision : Number.NaN,
        update.updates
      );
      if ("error" in result) {
        json(res, { error: result.error }, result.status);
        return;
      }
      if (result.draft.coverage.complete) {
        const repaired = required(guide.getGuide(job.id));
        await guideStore.saveForJob(
          guideSaveJob(job),
          repaired,
          job.guideContext,
          guide.getLaunchReview(job.id) ?? undefined
        );
        agentJobs.completeJobExternally(job.id, {
          correctness: "Guide Generated",
          explanation: "All changed lines covered by focused blocks",
          confidence: 1,
        });
      }
      json(res, result.draft);
    } finally {
      pendingGuideUpdates.delete(job.id);
    }
  };

  const patchGuideBlocks = async (
    { req, res, url }: RouteContext,
    jobId: string
  ): Promise<void> => {
    if (
      !callFlowInstallOriginAllowed(
        req.headers.origin,
        url.host,
        req.headers["sec-fetch-site"]
      )
    ) {
      json(res, { error: "Cross-origin guide updates are not allowed" }, 403);
      return;
    }
    if (reviewDecided) {
      json(res, { error: "This review has ended" }, 409);
      return;
    }
    const job = agentJobs.getJob(jobId);
    if (!job) {
      json(res, { error: "Job not found" }, 404);
      return;
    }
    if (!["done", "failed", "killed"].includes(job.status)) {
      json(
        res,
        {
          error: "Wait for guide generation to finish before updating blocks",
        },
        409
      );
      return;
    }
    let raw: string;
    try {
      raw = await readBody(req);
    } catch {
      json(res, { error: "Invalid JSON" }, 400);
      return;
    }
    if (raw.length > 1024 * 1024) {
      json(res, { error: "Guide update is too large" }, 413);
      return;
    }
    const update = parseJsonObject(raw);
    if (!update) {
      json(res, { error: "Invalid JSON" }, 400);
      return;
    }
    if (update.serverSession !== serverSession) {
      json(res, serverSessionMismatchBody(), 409);
      return;
    }
    if (reviewDecided) {
      json(res, { error: "This review has ended" }, 409);
      return;
    }
    if (pendingGuideUpdates.has(jobId)) {
      json(res, { error: "Guide updates are being saved; retry shortly" }, 409);
      return;
    }
    await applyGuideBlocks(res, job, update);
  };

  // Focused guide repair mirrors the Bun endpoint, retaining the same nonce and revision guards.
  const routeGuideBlocks = async (context: RouteContext): Promise<boolean> => {
    const { req, res, url } = context;
    const match =
      /^\/api\/guide\/(?<id>[^/]+)\/(?<part>coverage|blocks)$/u.exec(
        url.pathname
      )?.groups;
    if (!hasText(match?.id)) {
      return false;
    }
    const jobId = decodeURIComponent(match.id);
    if (match.part === "coverage" && req.method === "GET") {
      const draft = guide.getDraft(jobId);
      json(
        res,
        draft ?? { error: "Focused guide draft not found" },
        draft ? 200 : 404
      );
      return true;
    }
    if (match.part !== "blocks" || req.method !== "PATCH") {
      json(res, { error: "Method not allowed" }, 405);
      return true;
    }
    await patchGuideBlocks(context, jobId);
    return true;
  };

  // API: Save guide reviewed state. Live job ids also write through to
  // the job's autosaved file; `saved:{id}` ids persist directly.
  const routeGuideReviewed = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const encodedId = /^\/api\/guide\/(?<id>[^/]+)\/reviewed$/u.exec(
      url.pathname
    )?.groups?.id;
    if (!hasText(encodedId) || req.method !== "PUT") {
      return false;
    }
    const jobId = decodeURIComponent(encodedId);
    try {
      const { reviewed } = await parseBody(req);
      if (pendingGuideUpdates.has(jobId)) {
        json(
          res,
          { error: "Guide updates are being saved; retry shortly" },
          409
        );
        return true;
      }
      if (isFlagList(reviewed)) {
        if (jobId.startsWith(SAVED_GUIDE_ID_PREFIX)) {
          const ok = await guideStore.updateSavedReviewed(
            jobId.slice(SAVED_GUIDE_ID_PREFIX.length),
            reviewed
          );
          if (!ok) {
            json(res, { error: "Guide not found" }, 404);
            return true;
          }
        } else {
          guide.saveReviewed(jobId, reviewed);
          await guideStore.writeThroughReviewed(jobId, reviewed);
        }
      }
      json(res, { ok: true });
    } catch {
      json(res, { error: "Invalid JSON" }, 400);
    }
    return true;
  };

  // API: Portable export of a guide (decision record D1/D9). Mirrors packages/server/review.ts.
  const routeGuideExport = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const match =
      /^\/api\/guide\/(?<id>[^/]+)\/(?<part>export|export-info)$/u.exec(
        url.pathname
      )?.groups;
    if (!hasText(match?.id) || req.method !== "GET") {
      return false;
    }
    const jobId = decodeURIComponent(match.id);
    // Unlike Bun.serve, node:http does not turn a thrown error into a
    // 500 — an unguarded throw here would take the extension host down.
    let snapshot: GuideSnapshot | null;
    let page: string;
    try {
      snapshot = await resolveGuideSnapshotForExport(jobId);
      if (!snapshot) {
        json(
          res,
          {
            error: "This guide cannot be exported: its diff was not retained.",
          },
          404
        );
        return true;
      }
      const viewerBaseUrl = process.env.PLANNOTATOR_GUIDE_VIEWER_URL;
      const viewer = resolveGuideViewerAssets(
        GUIDE_VIEWER_MANIFEST,
        viewerBaseUrl === undefined ? {} : { baseUrl: viewerBaseUrl }
      );
      page = createGuideHtml(snapshot, { viewer });
    } catch {
      json(res, { error: "internal error" }, 500);
      return true;
    }
    const filename = guideExportFilename(snapshot.guide.title);
    if (match.part === "export-info") {
      json(res, {
        bytes: Buffer.byteLength(page, "utf-8"),
        filename,
        languages: detectGuideLanguages(snapshot.review.rawPatch),
      });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    });
    res.end(page);
    return true;
  };

  // API: Share a guide on the guide host (guide share hosting contract §7).
  // Mirrors packages/server/review.ts: share-info reports enabled/serviceUrl and
  // any existing link.
  const routeGuideShareInfo = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const encodedId = /^\/api\/guide\/(?<id>[^/]+)\/share-info$/u.exec(
      url.pathname
    )?.groups?.id;
    if (!hasText(encodedId) || req.method !== "GET") {
      return false;
    }
    const jobId = decodeURIComponent(encodedId);
    const config = loadConfig();
    const nextResult = await guideStore.locateEnvelope(jobId);
    const existing = nextResult?.envelope.share;
    json(res, {
      enabled: resolveSharingEnabled(config),
      serviceUrl: resolveGuideShareUrl(config),
      ...(existing
        ? { existing: { url: existing.url, createdAt: existing.createdAt } }
        : {}),
    });
    return true;
  };

  const createShareLink = async (
    { req, res }: RouteContext,
    jobId: string
  ): Promise<void> => {
    const config = loadConfig();
    const serviceUrl = resolveGuideShareUrl(config);
    if (!resolveSharingEnabled(config)) {
      json(res, { error: "sharing disabled" }, 403);
      return;
    }
    const request = parseShareRequest(await readBodyOrNull(req));
    if ("error" in request) {
      json(res, request, 400);
      return;
    }
    // One link per guide: the envelope is the only place the delete
    // token lives, so a second upload would orphan the first on the
    // host. Remove the existing link before creating another.
    const located = await guideStore.locateEnvelope(jobId);
    const existing = located?.envelope.share;
    if (existing) {
      json(
        res,
        {
          error:
            "This guide already has a share link. Remove it before creating another.",
          url: existing.url,
        },
        409
      );
      return;
    }
    try {
      const snapshot = await resolveGuideSnapshotForExport(jobId);
      if (!snapshot) {
        json(
          res,
          {
            error: "This guide cannot be shared: its diff was not retained.",
          },
          404
        );
        return;
      }
      const shared = await shareGuide(snapshot, {
        serviceUrl,
        ...request,
        viewer: GUIDE_VIEWER_MANIFEST,
      });
      // `recorded` tells the client whether this Plannotator can
      // remove the link later; without an envelope (guide history
      // off, or an autosave that never happened) only the one-time
      // token can.
      const recorded = located
        ? updateGuideShare(located.repoKey, located.id, {
            id: shared.id,
            url: shared.url,
            createdAt: new Date().toISOString(),
            deleteToken: shared.deleteToken,
            serviceUrl,
          })
        : false;
      json(res, { ...shared, recorded });
    } catch (error) {
      // node:http does not convert a throw into a 500 the way Bun.serve
      // does; an unguarded throw would take the extension host down.
      answerShareError(res, error);
    }
  };

  // The record is the only place the delete token lives, and it
  // names the host the link was created on; the configured share URL
  // may have changed since (or differ from the CLI shell that created
  // the link), and a 404 from the wrong host would forget a link that
  // is still live.
  const removeShareLink = async (
    res: ServerResponse,
    jobId: string
  ): Promise<void> => {
    const located = await guideStore.locateEnvelope(jobId);
    const record = located?.envelope.share;
    if (!located || !record) {
      json(res, { error: "No share link for this guide" }, 404);
      return;
    }
    try {
      await unshareGuide(record.id, record.deleteToken, {
        serviceUrl: record.serviceUrl,
      });
    } catch (error) {
      // Already gone on the host (expired or removed elsewhere): the
      // link is dead either way, so forget it here too.
      if (!(error instanceof GuideShareError && error.status === 404)) {
        answerShareError(res, error);
        return;
      }
    }
    updateGuideShare(located.repoKey, located.id, null);
    res.writeHead(204);
    res.end();
  };

  // API: Share a guide on the guide host (guide share hosting contract §7).
  // Mirrors packages/server/review.ts: POST uploads (encrypted unless
  // `public`) and records the link on the saved envelope; DELETE removes
  // it with the stored token. Both carry the cross-origin guard.
  const routeGuideShare = async (context: RouteContext): Promise<boolean> => {
    const { req, res, url } = context;
    const encodedId = /^\/api\/guide\/(?<id>[^/]+)\/share$/u.exec(url.pathname)
      ?.groups?.id;
    if (
      !hasText(encodedId) ||
      (req.method !== "POST" && req.method !== "DELETE")
    ) {
      return false;
    }
    if (
      !callFlowInstallOriginAllowed(
        req.headers.origin ?? null,
        req.headers.host ?? "",
        req.headers["sec-fetch-site"]
      )
    ) {
      json(res, { error: "Cross-origin share requests are not allowed" }, 403);
      return true;
    }
    const jobId = decodeURIComponent(encodedId);
    await (req.method === "POST"
      ? createShareLink(context, jobId)
      : removeShareLink(res, jobId));
    return true;
  };

  // API: List saved guides for the current repo (#1112)
  const routeGetGuides = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/guides" && req.method === "GET";
    if (!matches) {
      return false;
    }
    json(res, await guideStore.listSaved());
    return true;
  };

  // API: Delete a saved guide (#1112). Its share link goes with it, best
  // effort: the envelope is the only copy of the delete token.
  const routeSavedGuideDelete = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const encodedId = /^\/api\/guides\/(?<id>[^/]+)$/u.exec(url.pathname)
      ?.groups?.id;
    if (!hasText(encodedId) || req.method !== "DELETE") {
      return false;
    }
    const savedId = decodeURIComponent(encodedId);
    const thirdResult = await guideStore.locateEnvelope(
      `${SAVED_GUIDE_ID_PREFIX}${savedId}`
    );
    await unshareBeforeDelete(thirdResult?.envelope.share);
    const ok = await guideStore.deleteSaved(savedId);
    if (!ok) {
      json(res, { error: "Guide not found" }, 404);
      return true;
    }
    json(res, { ok: true });
    return true;
  };

  // API: Get a failed guide job's captured raw output for manual repair
  const routeGuideOutput = ({ req, res, url }: RouteContext): boolean => {
    const jobId = /^\/api\/guide\/(?<id>[^/]+)\/output$/u.exec(url.pathname)
      ?.groups?.id;
    if (!hasText(jobId) || req.method !== "GET") {
      return false;
    }
    const payload = guide.getFailedPayload(jobId);
    if (payload === null) {
      json(res, { error: "No captured output" }, 404);
      return true;
    }
    json(res, { payload });
    return true;
  };

  // API: Manually submit corrected guide JSON for a failed job
  const routeGuideSubmit = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const jobId = /^\/api\/guide\/(?<id>[^/]+)\/submit$/u.exec(url.pathname)
      ?.groups?.id;
    if (!hasText(jobId) || req.method !== "POST") {
      return false;
    }
    const existingJob = agentJobs.getJob(jobId);
    if (!existingJob) {
      json(res, { error: "Job not found" }, 404);
      return true;
    }
    if (existingJob.status !== "failed" && existingJob.status !== "killed") {
      json(res, { error: "This job already has a guide" }, 409);
      return true;
    }
    let updating = false;
    try {
      const body = await parseBody(req);
      if (reviewDecided) {
        json(res, { error: "This review has ended" }, 409);
        return true;
      }
      if (pendingGuideUpdates.has(jobId)) {
        json(
          res,
          { error: "Guide updates are being saved; retry shortly" },
          409
        );
        return true;
      }
      if (
        !["failed", "killed"].includes(agentJobs.getJob(jobId)?.status ?? "")
      ) {
        json(res, { error: "This job already has a guide" }, 409);
        return true;
      }
      pendingGuideUpdates.add(jobId);
      updating = true;
      const payload = typeof body.payload === "string" ? body.payload : "";
      // Fallback only — submitManualOutput prefers the job's own
      // launch-time changed-file set (guide.launchChangedFiles,
      // recorded by onJobComplete) over this current-patch derivation.
      const changedFiles = listPatchFiles(currentPatch).map((f) => f.path);
      const result = guide.submitManualOutput(jobId, payload, changedFiles);
      if ("error" in result) {
        json(res, { error: result.error }, 400);
        return true;
      }
      const { sections, files } = result;
      agentJobs.completeJobExternally(jobId, {
        correctness: "Guide Generated",
        explanation: `${counted(sections, "section")}, ${counted(files, "file")} placed (manually repaired)`,
        confidence: 1,
      });
      // A manually repaired guide passed the same validateGuideOutput
      // gate as an automatic one — persist it too (#1112), labeled
      // with the job's own launch-time context snapshot.
      const repaired = guide.getGuide(jobId);
      if (repaired) {
        await guideStore.saveForJob(
          guideSaveJob(existingJob),
          repaired,
          existingJob.guideContext,
          guide.getLaunchReview(jobId) ?? undefined
        );
      }
      json(res, { ok: true, sections, files });
    } catch {
      json(res, { error: "Invalid JSON" }, 400);
    } finally {
      if (updating) {
        pendingGuideUpdates.delete(jobId);
      }
    }
    return true;
  };

  const layerPatchAdvert = () =>
    layerPatchIncomplete
      ? {
          prPatchIncomplete: true,
          prPatchUpgradeAvailable: layerUpgradeAvailable,
        }
      : {};

  const prAdvert = (prDiffScope: PRDiffScope) => ({
    prMetadata: prMeta,
    platformUser,
    prStackInfo,
    prStackTree,
    prDiffScope,
    prDiffScopeOptions,
    ...layerPatchAdvert(),
    ...(initialViewedFiles.length > 0 && { viewedFiles: initialViewedFiles }),
  });

  const agentCwdAdvert = (): { agentCwd?: string | null } => {
    if (isPRMode) {
      return { agentCwd: resolvePRLocalCwd() };
    }
    const agentCwd = workspace?.root ?? nonEmpty(options.agentCwd);
    return agentCwd === undefined ? {} : { agentCwd };
  };

  const routeGetDiff = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/diff" && req.method === "GET";
    if (!matches) {
      return false;
    }
    maybeRefreshRemoteBaseInfo();
    // Snapshot the served state BEFORE the sidecar await: the startup
    // base upgrade can land mid-await, and reading the globals after
    // it would pair a rebuilt patch with sections computed from the
    // old base — a misgrouped panel. snapshotId travels with the
    // patch it identifies: a mid-await upgrade bumps draftKey, and
    // this client's next freshness probe (echoing the OLD id) raises
    // the Refresh banner for the consistent old snapshot served here.
    const servedPatch = currentPatch;
    const servedBase = currentBase;
    const servedGitRef = currentGitRef;
    const servedError = currentError;
    const servedDiffType = currentDiffType;
    const servedHideWhitespace = currentHideWhitespace;
    const servedPRDiffScope = currentPRDiffScope;
    const servedSnapshotId = currentSnapshotId();
    const servedGitContext = clientGitContext;
    const sections = await buildSectionsSidecar(servedBase, servedDiffType);
    const commitInfo = await buildCommitInfoSidecar(servedDiffType);
    const generatedFiles = await buildGeneratedFilesSidecar(
      servedPatch,
      servedDiffType
    );
    json(res, {
      rawPatch: servedPatch,
      aiReviewContext: buildCurrentAiReviewContext(
        servedPatch,
        servedBase,
        vcsDiffType(servedDiffType)
      ),
      aiEnabled,
      gitRef: servedGitRef,
      snapshotId: servedSnapshotId,
      origin: options.origin ?? "pi",
      mode: isWorkspaceMode ? "workspace" : undefined,
      diffType:
        hasLocalAccess || isWorkspaceMode || isStaticPatchMode
          ? servedDiffType
          : undefined,
      // Echo the active base so page refresh/reconnect rehydrates the
      // picker to what the server is actually using, not the detected default.
      base: hasLocalAccess ? servedBase : undefined,
      hideWhitespace: servedHideWhitespace,
      ...(workspace && { diffOptions: workspace.diffOptions }),
      gitContext: hasLocalAccess ? servedGitContext : undefined,
      sharingEnabled,
      ...capabilities,
      // Mount is the only place the pin matters, so it rides /api/diff
      // alone (not the switch endpoints).
      ...(options.openStatePinned === true && { openStatePinned: true }),
      shareBaseUrl,
      pasteApiUrl,
      repoInfo,
      isWSL: wslFlag,
      // config.json `markdownExtensions`: extra extensions the review
      // UI's Markdown preview treats as Markdown.
      markdownExtensions: getExtraMarkdownExtensions(),
      // PR mode advertises the ready PR checkout (null while warming), so
      // the Open-in button gates correctly from the initial load — not the
      // launch repo. Non-PR keeps the workspace/local cwd.
      ...agentCwdAdvert(),
      ...(isPRMode && prAdvert(servedPRDiffScope)),
      ...(sections && { sections }),
      ...(commitInfo && { commitInfo }),
      ...(generatedFiles && { generatedFiles }),
      ...(baseBehindRemote && { baseBehindRemote: true }),
      ...(hasText(servedError) && { error: servedError }),
      semanticDiff: await getSemanticDiffAdvert(vcsDiffType(servedDiffType)),
      callFlow: await getCallFlowAdvert(vcsDiffType(servedDiffType)),
      serverConfig: getServerConfig(gitUser, currentPiHost()),
      ...piUpdateAdvert(options.origin),
    });

    return true;
  };

  const routePostFetchBase = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/fetch-base" && req.method === "POST";
    if (!matches) {
      return false;
    }
    // Fetch the remote default branch so the local baseline catches up
    // with GitHub. Client re-runs /api/diff/switch afterwards.
    if (!gitRemoteSessionApplies()) {
      json(res, { error: "Not available in this mode" }, 400);
      return true;
    }
    const branchRef =
      remoteDefaultInfo?.branch ??
      (currentBase.startsWith("origin/") ? currentBase : null);
    if (!hasText(branchRef)) {
      json(res, { error: "No remote-tracking base to fetch" }, 400);
      return true;
    }
    const branchName = branchRef.replace(/^origin\//u, "");
    const result = await reviewRuntime.runGit(
      ["fetch", "--end-of-options", "origin", branchName],
      { cwd: options.gitContext?.cwd, timeoutMs: 30_000 }
    );
    if (result.exitCode !== 0) {
      json(res, { error: result.stderr.trim() || "git fetch failed" }, 500);
      return true;
    }
    // Re-query the remote (fresh ls-remote) and recompute rather than
    // trusting a cached tip: a narrow fetch refspec can exit 0 without
    // advancing refs/remotes/origin/<branch>, so we must observe the
    // actual post-fetch state instead of silently clearing the banner. With
    // the remote check off (#1553) this is a no-op, which is consistent:
    // that session never shows the banner in the first place.
    await refreshRemoteBaseInfo();
    json(res, { ok: true, baseBehindRemote });

    return true;
  };

  const routeGetDiffFresh = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/diff/fresh" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // Cheap staleness probe — has the underlying VCS state changed since
    // the current diff snapshot was computed? Best-effort: anything that
    // cannot be fingerprinted reports fresh (no banner).
    // In PR review the local checkout can appear (pool warmup) or change
    // (in-place PR switch) after the initial /api/diff, so re-advertise it
    // on every probe — the Open-in control tracks the current checkout
    // without a page reload. Null until a usable checkout exists (the pool
    // resolves a path only once ready). Non-PR sessions omit this field.
    const prCwdAdvert = isPRMode ? { agentCwd: resolvePRLocalCwd() } : {};
    const baseline = currentFingerprint;
    // Carry baseBehindRemote on EVERY response — the client sets the flag
    // unconditionally each probe, so omitting it clears the 'behind GitHub'
    // banner for that poll (a flicker) until the next one.
    const behind = baseBehindRemote ? { baseBehindRemote: true } : {};
    // Per-CLIENT staleness: the client echoes the snapshotId it is
    // rendering; a mismatch means the SERVER's snapshot moved under it
    // (startup base upgrade, a switch from another tab, an in-place PR
    // switch) regardless of what the VCS fingerprint says. This is what
    // lets one server serve multiple tabs holding different snapshots
    // without lying to any of them. The "snapshot:" fingerprint keys
    // the client's dismissal to the server snapshot that made it stale.
    const clientSnapshot = url.searchParams.get("snapshot");
    const serverSnapshot = currentSnapshotId();
    if (hasText(clientSnapshot) && clientSnapshot !== serverSnapshot) {
      json(res, {
        fresh: false,
        fingerprint: `snapshot:${serverSnapshot}`,
        ...behind,
        ...prCwdAdvert,
      });
      return true;
    }
    if (baseline === null) {
      json(res, { fresh: true, ...behind, ...prCwdAdvert });
      return true;
    }
    const probe = await computeDiffFingerprint();
    // A diff switch landing mid-probe replaces the snapshot (and its
    // fingerprint); report fresh and let the next poll compare against
    // the new baseline.
    if (currentFingerprint !== baseline) {
      json(res, { fresh: true, ...behind, ...prCwdAdvert });
      return true;
    }
    const fresh = probe === null || probe === baseline;
    // Deliberately NO maybeRefreshRemoteBaseInfo() here (#1553). This
    // endpoint is polled every 5s for as long as the page is open, so
    // hanging the 60s remote probe off it made an idle review contact the
    // remote once a minute forever — one hardware-key touch prompt per
    // minute on a smartcard-backed SSH setup, with no visible UI activity.
    // The remote is now queried on the interactions that can change the
    // answer: startup, /api/diff, /api/diff/switch (the Refresh button and
    // the base/diff pickers) and the explicit Fetch. `baseBehindRemote`
    // still rides every response below, from the cached value.
    // The probe fingerprint lets the client distinguish "still the same
    // staleness I dismissed" from "ANOTHER change landed since".
    json(res, {
      fresh,
      ...(fresh ? {} : { fingerprint: probe }),
      ...(baseBehindRemote && { baseBehindRemote: true }),
      ...prCwdAdvert,
    });

    return true;
  };

  const routeGetSemanticDiff = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/semantic-diff" && req.method === "GET";
    if (!matches) {
      return false;
    }
    json(res, await getSemanticDiff(url));

    return true;
  };

  const routeGetCallFlow = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/call-flow" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // A throw here must never escape the handler: on Node it becomes an
    // unhandled rejection, and Pi's process-level handler exits the whole
    // session. Contain it as the same JSON error envelope Bun serves.
    let result: CallFlowResponse;
    try {
      result = await getCallFlow(url);
    } catch (error) {
      result = {
        status: "error",
        reason: "analysis-failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    res.setHeader("Cache-Control", "no-store");
    json(res, result, result.status === "stale" ? 409 : 200);

    return true;
  };

  const routePostCallFlowInstall = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/call-flow/install" && req.method === "POST";
    if (!matches) {
      return false;
    }
    // Opt-in CallDiff runtime install (mirrors Bun review.ts).
    // Single-flighted: concurrent POSTs join the in-flight install.
    // Node preflight runs before any download, and a cross-origin
    // POST is rejected because this endpoint starts a large
    // download and build.
    // requestUrl() parses against a fixed localhost base, so the real
    // request authority is the Host header, not url.host.
    if (
      !callFlowInstallOriginAllowed(
        req.headers.origin ?? null,
        req.headers.host ?? "",
        req.headers["sec-fetch-site"]
      )
    ) {
      json(
        res,
        { error: "Cross-origin install requests are not allowed" },
        403
      );
      return true;
    }
    let installRequest: ReturnType<typeof parseCallFlowInstallRequest>;
    try {
      installRequest = parseCallFlowInstallRequest(await parseJsonBody(req));
    } catch {
      installRequest = null;
    }
    if (!installRequest) {
      json(res, { error: "Invalid call-flow install request" }, 400);
      return true;
    }
    const advert = await getCallFlowAdvert(vcsDiffType(currentDiffType), true);
    const languageIds = resolveCallFlowInstallTargets(
      installRequest.languageIds,
      advert.installPlan?.languageIds,
      advert.available
    );
    if (advert.installable !== true || languageIds.length === 0) {
      json(
        res,
        {
          error:
            advert.message ??
            "No call-flow language support needs installation.",
        },
        409
      );
      return true;
    }
    const status = await callFlowInstall.start(languageIds);
    res.setHeader("Cache-Control", "no-store");
    json(res, status);

    return true;
  };

  const routeGetCallFlowInstallStatus = ({
    req,
    res,
    url,
  }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/call-flow/install-status" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // Poll the in-app runtime install. done persists until the runtime
    // advert resolves available; error persists until the next POST.
    res.setHeader("Cache-Control", "no-store");
    json(res, callFlowInstall.getStatus());

    return true;
  };

  const routeGetReviewAnalysis = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/review-analysis" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // Read-only capability refresh. It must not participate in the
    // settings mutation epoch or supersede a concurrent toggle write.
    if (reviewAnalysisMutationEpoch !== null) {
      res.setHeader("Cache-Control", "no-store");
      json(res, { superseded: true });
      return true;
    }
    const analysisEpoch = reviewAnalysisEpoch;
    const viewEpoch = diffSwitchEpoch;
    const scopeEpoch = prScopeEpoch;
    const [semanticDiff, callFlow] = await Promise.all([
      getSemanticDiffAdvert(),
      getCallFlowAdvert(),
    ]);
    if (
      analysisEpoch !== reviewAnalysisEpoch ||
      reviewAnalysisMutationEpoch !== null ||
      viewEpoch !== diffSwitchEpoch ||
      scopeEpoch !== prScopeEpoch
    ) {
      json(res, { superseded: true });
      return true;
    }
    res.setHeader("Cache-Control", "no-store");
    json(res, { semanticDiff, callFlow });

    return true;
  };

  const routePostReviewAnalysis = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/review-analysis" && req.method === "POST";
    if (!matches) {
      return false;
    }
    reviewAnalysisEpoch += 1;
    const analysisEpoch = reviewAnalysisEpoch;
    reviewAnalysisMutationEpoch = analysisEpoch;
    const viewEpoch = diffSwitchEpoch;
    const scopeEpoch = prScopeEpoch;
    try {
      const reviewAnalysis = parseReviewAnalysisConfig(await parseBody(req));
      if (!reviewAnalysis) {
        json(res, { error: "Invalid analysis settings" }, 400);
        return true;
      }
      if (analysisEpoch !== reviewAnalysisEpoch) {
        json(res, { superseded: true });
        return true;
      }
      const nextSemanticDiffEnabled =
        reviewAnalysis.semanticDiff ?? semanticDiffEnabled();
      const nextCallFlowEnabled = reviewAnalysis.callFlow ?? callFlowEnabled();
      const [semanticDiff, callFlow] = await Promise.all([
        getSemanticDiffAdvert(
          vcsDiffType(currentDiffType),
          nextSemanticDiffEnabled
        ),
        getCallFlowAdvert(vcsDiffType(currentDiffType), nextCallFlowEnabled),
      ]);
      if (
        analysisEpoch !== reviewAnalysisEpoch ||
        viewEpoch !== diffSwitchEpoch ||
        scopeEpoch !== prScopeEpoch
      ) {
        json(res, { superseded: true });
        return true;
      }
      saveConfig({ reviewAnalysis });
      if (!nextCallFlowEnabled) {
        callFlowService.cancelAll();
      }
      json(res, { semanticDiff, callFlow });
    } catch {
      json(res, { error: "Invalid request" }, 400);
    } finally {
      // Mark the mutation settled. A read-only refresh that began while
      // it was active must yield rather than publish stale capabilities.
      if (reviewAnalysisEpoch === analysisEpoch) {
        reviewAnalysisEpoch += 1;
      }
      if (reviewAnalysisMutationEpoch === analysisEpoch) {
        reviewAnalysisMutationEpoch = null;
      }
    }

    return true;
  };

  const routeGetCommits = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/commits" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // Linear commit history for the Commits panel (mirrors Bun review.ts).
    // Local git and jj sessions only — PR/workspace/GitButler/p4 don't
    // offer the view. Computed against the active diff's cwd
    // (worktree-aware) and the active base so the divider matches the
    // review baseline (jj: the compare target, resolveJjCommitRailBase).
    const commitsVcs = sessionVcsType ?? "git";
    if (
      !options.gitContext ||
      isPRMode ||
      workspace ||
      (commitsVcs !== "git" && commitsVcs !== "jj")
    ) {
      json(
        res,
        {
          error:
            "Commit history is only available for local git and jj reviews",
        },
        400
      );
      return true;
    }
    const limitParam = leadingInteger(url.searchParams.get("limit") ?? "");
    const before = url.searchParams.get("before") ?? undefined;
    const commitsCwd = resolveVcsCwd(currentDiffType, options.gitContext.cwd);
    const pageOptions = {
      ...(Number.isFinite(limitParam) && { limit: limitParam }),
      ...(before !== undefined && { before }),
    };
    let page;
    try {
      if (commitsVcs === "jj") {
        const railBase = resolveJjCommitRailBase(
          currentBase,
          clientGitContext ?? options.gitContext
        );
        page = await listJjCommitHistory(
          jjRuntime,
          railBase.target,
          commitsCwd,
          {
            ...pageOptions,
            baseLabel: railBase.label,
          }
        );
      } else {
        page = await listCommitHistory(
          reviewRuntime,
          currentBase,
          commitsCwd,
          pageOptions
        );
      }
    } catch (error) {
      json(
        res,
        {
          error:
            error instanceof Error
              ? error.message
              : "Could not read commit history",
        },
        500
      );
      return true;
    }
    if (!page) {
      json(res, { error: "Could not read commit history" }, 500);
      return true;
    }
    // Best-effort author avatars from the origin forge (memoized per
    // session; misses just render the initials fallback client-side).
    const avatars = await commitAvatars.resolve(
      commitsCwd,
      page.commits.map((c) => c.authorEmail)
    );
    for (const c of page.commits) {
      const avatarUrl = avatars.get(c.authorEmail);
      if (hasText(avatarUrl)) {
        c.avatarUrl = avatarUrl;
      }
    }
    json(res, page);

    return true;
  };

  interface DiffSwitchRequest {
    /** Orders concurrent switches: only the newest may commit. */
    epoch: number;
    diffType: DiffType;
    hideWhitespace: boolean;
    base: string | undefined;
    explicitBase: boolean;
  }

  const switchWorkspaceDiff = async (
    session: WorkspaceReviewSession,
    request: DiffSwitchRequest
  ): Promise<Record<string, unknown>> => {
    const snapshot = await session.rebuild({
      diffType: request.diffType,
      hideWhitespace: request.hideWhitespace,
    });
    if (request.epoch !== diffSwitchEpoch) {
      return { superseded: true };
    }
    currentHideWhitespace = request.hideWhitespace;
    currentPatch = snapshot.rawPatch;
    currentFileIdentities = undefined;
    currentGitRef = snapshot.gitRef;
    currentDiffType = session.diffType;
    currentError = snapshot.error;
    draftKey = contentHash(currentPatch);
    captureDiffFingerprint();
    return {
      rawPatch: currentPatch,
      // Snapshot arg: robust against a future await sneaking in
      // between the epoch check and this response.
      aiReviewContext: buildCurrentAiReviewContext(snapshot.rawPatch),
      gitRef: currentGitRef,
      snapshotId: currentSnapshotId(),
      ...capabilities,
      diffType: currentDiffType,
      diffOptions: session.diffOptions,
      hideWhitespace: currentHideWhitespace,
      ...(hasText(currentError) ? { error: currentError } : {}),
      semanticDiff: await getSemanticDiffAdvert(),
      callFlow: await getCallFlowAdvert(),
    };
  };

  /** The view a switch lands on, and why when it is not the one asked for. */
  const resolveSwitchView = async (
    requested: DiffType,
    baseIsExplicit: boolean
  ): Promise<{
    diffType: DiffType;
    diffFallback?: NonNullable<GitContext["diffFallback"]>;
  }> => {
    const { diffType: available, fallback }: AvailableDiffType =
      clientGitContext
        ? resolveAvailableDiffType(clientGitContext, requested, baseIsExplicit)
        : { diffType: requested };
    // Mirrors Bun review.ts: a rewritten jj revision resolves to its
    // change's current version (Refresh after editing `@`).
    const current =
      sessionVcsType === "jj"
        ? await canonicalizeJjCommitDiffType(
            jjRuntime,
            available,
            options.gitContext?.cwd
          )
        : available;
    const diffType = isDiffTypeName(current) ? current : available;
    return {
      diffType,
      ...(fallback && {
        diffFallback: {
          requestedDiffType: requested,
          effectiveDiffType: diffType,
          message: fallback.message,
          ...(fallback.candidates === undefined
            ? {}
            : { candidates: fallback.candidates }),
        },
      }),
    };
  };

  // Recompute gitContext for the effective cwd so the client's
  // sidebar reflects the worktree we're now reviewing.
  // Best-effort: on failure the client keeps its existing context.
  // Skipped for same-cwd commit:<sha> switches (the commit-rail hot
  // path — mirrors Bun review.ts): the recompute dominated click
  // latency and a historical commit's diff can't change any of it.
  const recomputeSwitchedContext = async (
    previousDiffType: string,
    diffType: DiffType
  ): Promise<GitContext | undefined> => {
    if (
      !options.gitContext ||
      isSameCwdCommitSwitch(previousDiffType, diffType)
    ) {
      return undefined;
    }
    try {
      const effectiveCwd = resolveVcsCwd(diffType, options.gitContext.cwd);
      const context = await getVcsContext(effectiveCwd, sessionVcsType);
      turnPins.retain(context);
      return context;
    } catch {
      return undefined;
    }
  };

  // Session-context adoption is provider-scoped: gitbutler (as
  // before this change) because its stack topology is the
  // context, and jj so the jj-line availability/fallback stays
  // fresh across reloads. Plain git keeps the launch-frozen
  // session context — currentBranch labels the launch cwd in
  // WorktreePicker and the feedback branch label, and adopting a
  // switched worktree's recomputed context here would repoint
  // those on the next reload.
  const adoptSwitchedContext = (
    context: GitContext | undefined,
    diffFallback: GitContext["diffFallback"]
  ): void => {
    const adopts = sessionVcsType === "gitbutler" || sessionVcsType === "jj";
    const next = (adopts ? context : undefined) ?? clientGitContext;
    if (next) {
      const { diffFallback: _droppedFallback, ...restContext } = next;
      clientGitContext = {
        ...restContext,
        ...(diffFallback === undefined ? {} : { diffFallback }),
      };
    }
    if (context && sessionVcsType === "gitbutler") {
      currentContextRevision = contextRevisionOf(context);
    }
  };

  const switchBehindRemote = async (
    base: string,
    diffType: DiffType,
    baseIsExplicit: boolean
  ): Promise<boolean> => {
    try {
      return await computeBaseBehindRemote(base, diffType, baseIsExplicit);
    } catch {
      return false;
    }
  };

  const switchVcsDiff = async (
    request: DiffSwitchRequest
  ): Promise<Record<string, unknown>> => {
    // An explicit pick from the base picker is honored verbatim —
    // the local/remote groups are distinct choices, so "main" must
    // not be canonicalized to "origin/main" when the user chose the
    // local ref on purpose. Sticky: later echoes of that choice
    // (diff-type switches, refreshes) must not re-canonicalize it.
    const baseIsExplicit = baseExplicitlyChosen || request.explicitBase;
    const { diffType, diffFallback } = await resolveSwitchView(
      request.diffType,
      baseIsExplicit
    );
    const base = resolveReviewBase(request.base, baseIsExplicit, currentBase);
    const result = await runVcsDiff(diffType, base, options.gitContext?.cwd, {
      captureFileIdentities: sessionVcsType === "git",
      hideWhitespace: request.hideWhitespace,
    });
    // A newer switch superseded us — don't touch shared state.
    if (request.epoch !== diffSwitchEpoch) {
      return { superseded: true };
    }
    // Stage every field locally. No shared review state is written until
    // the final epoch guard, so a newer invalid request cannot strand a
    // patch/fingerprint beside the prior GitButler context revision.
    const isGitButler = sessionVcsType === "gitbutler";
    const resultContext =
      isGitButler && result.gitContext?.vcsType === "gitbutler"
        ? result.gitContext
        : undefined;
    const updatedContext =
      resultContext ??
      (await recomputeSwitchedContext(currentDiffType, diffType));

    // Base may have changed — re-evaluate behind-ness from the cached
    // remote tip (cheap, local-only).
    // Await (not fire-and-forget) so the switch response carries the
    // freshly-recomputed baseBehindRemote — otherwise the banner lags a
    // poll cycle switching INTO a base-relative mode, or lingers stale
    // switching AWAY from one. Local rev-parse only; cheap.
    const nextBase =
      isGitButler && updatedContext ? updatedContext.defaultBranch : base;
    const nextBaseBehindRemote = await switchBehindRemote(
      nextBase,
      diffType,
      baseIsExplicit
    );
    const sections = await buildSectionsSidecar(nextBase, diffType);
    const commitInfo = await buildCommitInfoSidecar(diffType);
    const generatedFiles = await buildGeneratedFilesSidecar(
      result.patch,
      diffType
    );
    const [semanticDiff, callFlow] = await Promise.all([
      getSemanticDiffAdvert(diffType),
      getCallFlowAdvert(diffType),
    ]);
    // Final guard: a newer switch during trailing awaits wins.
    if (request.epoch !== diffSwitchEpoch) {
      return { superseded: true };
    }
    currentHideWhitespace = request.hideWhitespace;
    currentPatch = result.patch;
    currentFileIdentities = result.fileIdentities;
    currentGitRef = result.label;
    currentDiffType = diffType;
    currentBase = nextBase;
    baseEverSwitched = true;
    baseExplicitlyChosen = baseIsExplicit;
    baseBehindRemote = nextBaseBehindRemote;
    currentError = result.error;
    draftKey = contentHash(currentPatch);
    adoptSwitchedContext(updatedContext, diffFallback);
    captureDiffFingerprint(result.fingerprint);
    return {
      rawPatch: currentPatch,
      // Snapshot args: robust against a future await sneaking in
      // between the epoch check and this response.
      aiReviewContext: buildCurrentAiReviewContext(result.patch, currentBase),
      gitRef: currentGitRef,
      snapshotId: currentSnapshotId(),
      ...capabilities,
      diffType: currentDiffType,
      // Echo the base the server actually used. resolveBaseBranch
      // trusts the caller verbatim; this echo lets the client
      // confirm the request landed (and pick it up when the client
      // didn't supply one and we fell back to detected default).
      base: currentBase,
      hideWhitespace: currentHideWhitespace,
      ...(sections && { sections }),
      ...(commitInfo && { commitInfo }),
      ...(generatedFiles && { generatedFiles }),
      ...(baseBehindRemote && { baseBehindRemote: true }),
      // The response still carries a transiently recomputed context
      // (worktree switches on plain git) even when the session did
      // not adopt it — matching the pre-jj-line behavior.
      // Emitted only when a context was actually recomputed: on a
      // same-cwd commit:<sha> switch (recompute skipped) the client
      // keeps what it has. Echoing the launch-frozen session context
      // here would revert the base picker and commit-baseline list
      // on every Commits-rail click.
      ...(updatedContext && {
        gitContext: {
          ...updatedContext,
          diffFallback: clientGitContext?.diffFallback,
        },
      }),
      ...(hasText(currentError) && { error: currentError }),
      semanticDiff,
      callFlow,
    };
  };

  const routePostDiffSwitch = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/diff/switch" && req.method === "POST";
    if (!matches) {
      return false;
    }
    // Capture the ordering token BEFORE any await — body delivery can
    // finish out of arrival order under network jitter, so capturing after
    // parseBody let a slow-body OLDER request overwrite a newer one.
    diffSwitchEpoch += 1;
    const epoch = diffSwitchEpoch;
    // The remote probe moved here from the 5s freshness poll (#1553).
    // This endpoint backs the diff-type and base pickers AND the
    // "Diff out of date · Refresh" button, so it fires when the reviewer
    // asks for a fresh answer rather than on a timer. Fire-and-forget: a
    // hanging remote must never make a diff switch wait on the network.
    maybeRefreshRemoteBaseInfo();
    if (!hasLocalAccess && !workspace) {
      json(res, { error: "Not available without local file access" }, 400);
      return true;
    }
    try {
      const body = await parseBody(req);
      if (!isDiffTypeName(body.diffType)) {
        json(res, { error: "Missing diffType" }, 400);
        return true;
      }
      const base = typeof body.base === "string" ? body.base : undefined;
      const request: DiffSwitchRequest = {
        epoch,
        diffType: body.diffType,
        // Not committed to shared state until this request wins the
        // epoch check — a superseded request must not leave its value.
        hideWhitespace:
          typeof body.hideWhitespace === "boolean"
            ? body.hideWhitespace
            : currentHideWhitespace,
        base,
        explicitBase: body.explicitBase === true && hasText(base),
      };
      if (workspace) {
        json(res, await switchWorkspaceDiff(workspace, request));
        return true;
      }
      if (
        sessionVcsType &&
        !vcsOwnsDiffType(sessionVcsType, request.diffType)
      ) {
        json(
          res,
          {
            error: `Diff type is not available in this ${sessionVcsType} session`,
          },
          400
        );
        return true;
      }
      json(res, await switchVcsDiff(request));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to switch diff";
      json(res, { error: message }, 500);
    }

    return true;
  };

  /** The PR view on screen, as every scope answer carries it. */
  const prScopeView = () => ({
    rawPatch: currentPatch,
    aiReviewContext: buildCurrentAiReviewContext(),
    gitRef: currentGitRef,
    snapshotId: currentSnapshotId(),
    draftState: reviewDrafts.state(currentDraftKeys()),
    ...capabilities,
    prDiffScope: currentPRDiffScope,
  });

  // A newer scope select or pr-switch landed while a scope request was
  // parked on an await: drop that request's writes and return the
  // newest state so the client converges on it.
  const respondSuperseded = async (res: ServerResponse): Promise<void> => {
    const [semanticDiff, callFlow] = await Promise.all([
      getSemanticDiffAdvert(),
      getCallFlowAdvert(),
    ]);
    json(res, {
      ...prScopeView(),
      ...layerPatchAdvert(),
      ...(hasText(currentError) ? { error: currentError } : {}),
      semanticDiff,
      callFlow,
    });
  };

  const layerUpgradeCwd = async (
    pool: WorktreePool,
    metadata: PRMetadata
  ): Promise<string | undefined> => {
    try {
      const checkout = await pool.ensure(reviewRuntime, metadata);
      return checkout.path;
    } catch {
      // Pool can't make a worktree (e.g. cross-repo pool after a
      // pr-switch). The initial clone is still the right repo —
      // pr-switch enforces same-project — and the recompute diffs
      // explicit SHAs (fetching missing ones), so fall back to it.
      return hasText(options.agentCwd) && existsSync(options.agentCwd)
        ? options.agentCwd
        : undefined;
    }
  };

  // Upgrade path: the platform withheld per-file content for this
  // PR (too large). Once a pool checkout exists, recompute the
  // exact layer diff locally and replace the truncated API
  // reconstruction. Snapshot the PR before the await — a pr-switch
  // landing mid-recompute must not have its patch overwritten with
  // the previous PR's diff. Answers why the recompute failed, if it did.
  const upgradeLayerPatch = async (): Promise<string | undefined> => {
    const upgradeMeta = prMeta;
    if (!layerPatchIncomplete || !options.worktreePool || !upgradeMeta) {
      return undefined;
    }
    const upgradeCwd = await layerUpgradeCwd(options.worktreePool, upgradeMeta);
    if (!hasText(upgradeCwd) || prMeta !== upgradeMeta) {
      return undefined;
    }
    const result = await runPRLayerLocalDiff(
      reviewRuntime,
      upgradeMeta,
      upgradeCwd
    );
    if (prMeta !== upgradeMeta) {
      return undefined;
    }
    if (hasText(result.error)) {
      console.error(`Local PR diff recompute failed: ${result.error}`);
      return `Could not recompute the full diff locally: ${result.error}`;
    }
    originalPRPatch = result.patch;
    originalPRError = undefined;
    layerPatchIncomplete = false;
    prSwitchCache.set(upgradeMeta.url, {
      metadata: upgradeMeta,
      rawPatch: result.patch,
      patchIncomplete: false,
    });
    return undefined;
  };

  const showPRScope = (
    scope: PRDiffScope,
    view: { patch: string; gitRef: string; error: string | undefined }
  ): void => {
    currentPatch = view.patch;
    currentFileIdentities = undefined;
    currentGitRef = view.gitRef;
    currentError = view.error;
    currentPRDiffScope = scope;
    // INVARIANT: every commit point re-keys — draftKey doubles as
    // the snapshotId clients echo on freshness probes AND the
    // draft-storage key, so it must always identify currentPatch.
    // (Skipping it for full-stack once advertised the LAYER snapshot id
    // for the full-stack patch: stale layer tabs never got the banner and
    // full-stack drafts collided with layer drafts.)
    draftKey = contentHash(currentPatch);
    captureDiffFingerprint();
  };

  const showLayerScope = async (
    res: ServerResponse,
    scopeEpoch: number
  ): Promise<void> => {
    const upgradeError = await upgradeLayerPatch();
    if (scopeEpoch !== prScopeEpoch) {
      await respondSuperseded(res);
      return;
    }
    showPRScope("layer", {
      patch: originalPRPatch,
      gitRef: originalPRGitRef,
      error: originalPRError,
    });
    const error = currentError ?? upgradeError;
    json(res, {
      ...prScopeView(),
      ...layerPatchAdvert(),
      ...(hasText(error) ? { error } : {}),
      semanticDiff: await getSemanticDiffAdvert(),
      callFlow: await getCallFlowAdvert(),
    });
  };

  const showFullStackScope = async (
    res: ServerResponse,
    metadata: PRMetadata,
    scopeEpoch: number
  ): Promise<void> => {
    const fullStackOption = prDiffScopeOptions.find(
      (option) => option.id === "full-stack"
    );
    if (
      fullStackOption?.enabled !== true ||
      !(options.worktreePool || hasText(options.agentCwd))
    ) {
      json(
        res,
        {
          error: "Full stack diff requires a stacked PR and a local checkout",
        },
        400
      );
      return;
    }
    const result = await runPRFullStackDiff(
      reviewRuntime,
      metadata,
      options.worktreePool?.resolve(metadata.url) ?? options.agentCwd
    );
    if (hasText(result.error)) {
      json(res, { error: result.error }, 400);
      return;
    }
    if (scopeEpoch !== prScopeEpoch) {
      await respondSuperseded(res);
      return;
    }
    showPRScope("full-stack", {
      patch: result.patch,
      gitRef: result.label,
      error: undefined,
    });
    json(res, {
      ...prScopeView(),
      semanticDiff: await getSemanticDiffAdvert(),
      callFlow: await getCallFlowAdvert(),
    });
  };

  const routePostPrDiffScope = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/pr-diff-scope" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prMeta) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    try {
      const { scope } = await parseBody(req);
      if (scope !== "layer" && scope !== "full-stack") {
        json(res, { error: "Invalid PR diff scope" }, 400);
        return true;
      }
      prScopeEpoch += 1;
      await (scope === "layer"
        ? showLayerScope(res, prScopeEpoch)
        : showFullStackScope(res, prMeta, prScopeEpoch));
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to switch PR diff scope";
      json(res, { error: message }, 500);
    }

    return true;
  };

  /** Whether the switched-to PR's files are readable on this machine. */
  const prepareSwitchedCheckout = async (
    metadata: PRMetadata
  ): Promise<boolean> => {
    if (options.worktreePool) {
      try {
        await options.worktreePool.ensure(reviewRuntime, metadata);
        return true;
      } catch {
        return false;
      }
    }
    return (
      hasText(options.agentCwd) &&
      (await checkoutPRHead(reviewRuntime, metadata, options.agentCwd))
    );
  };

  const showPR = async (
    prUrl: string,
    pr: { metadata: PRMetadata; rawPatch: string; patchIncomplete?: boolean }
  ): Promise<void> => {
    const ref = prRefFromMetadata(pr.metadata);
    // Bump the scope epoch so a scope request parked on a long await
    // cannot overwrite this switch.
    prScopeEpoch += 1;
    prMeta = pr.metadata;
    prRef = ref;
    warmPRContext(pr.metadata.url, ref);
    originalPRPatch = pr.rawPatch;
    originalPRGitRef = `${getMRLabel(pr.metadata)} ${getMRNumberLabel(pr.metadata)}`;
    originalPRError = undefined;
    layerPatchIncomplete = pr.patchIncomplete ?? false;
    prListCache = null;
    showPRScope("layer", {
      patch: originalPRPatch,
      gitRef: originalPRGitRef,
      error: undefined,
    });

    prStackInfo = getPRStackInfo(pr.metadata);
    const knownTree = prStackTreeCache.get(prUrl);
    prStackTree =
      knownTree === undefined
        ? await fetchStackTree(ref, pr.metadata)
        : knownTree;
    prStackTreeCache.set(prUrl, prStackTree);

    const hasLocalForNewPR = await prepareSwitchedCheckout(pr.metadata);
    prStackInfo = resolveStackInfo(pr.metadata, prStackTree, prStackInfo);
    prDiffScopeOptions = prStackInfo
      ? getPRDiffScopeOptions(pr.metadata, hasLocalForNewPR)
      : [];
    initialViewedFiles = await fetchViewedPaths(ref);
    repoInfo = prRepoInfo(pr.metadata);
  };

  const routePostPrSwitch = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/pr-switch" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prRef) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    try {
      const body = await parseBody(req);
      if (typeof body.url !== "string" || body.url === "") {
        json(res, { error: "Missing PR URL" }, 400);
        return true;
      }
      const newRef = parsePRUrl(body.url);
      if (!newRef) {
        json(res, { error: "Invalid PR URL" }, 400);
        return true;
      }
      if (!isSameProject(newRef, prRef)) {
        json(
          res,
          { error: "Cannot switch to a PR in a different repository" },
          400
        );
        return true;
      }

      const switched = prSwitchCache.get(body.url);
      const pr = switched ?? (await (options.prFetcher ?? fetchPR)(newRef));
      if (!switched) {
        prSwitchCache.set(body.url, pr);
      }
      await showPR(body.url, pr);
      json(res, {
        rawPatch: currentPatch,
        aiReviewContext: buildCurrentAiReviewContext(),
        gitRef: currentGitRef,
        snapshotId: currentSnapshotId(),
        draftState: reviewDrafts.state(currentDraftKeys()),
        ...capabilities,
        prMetadata: pr.metadata,
        // The new PR's checkout (null while warming) so Open-in re-roots
        // immediately on switch instead of waiting for the 5s probe.
        agentCwd: resolvePRLocalCwd(),
        prStackInfo,
        prStackTree,
        prDiffScope: currentPRDiffScope,
        prDiffScopeOptions,
        ...layerPatchAdvert(),
        repoInfo,
        ...(initialViewedFiles.length > 0 && {
          viewedFiles: initialViewedFiles,
        }),
        ...(hasText(currentError) ? { error: currentError } : {}),
        semanticDiff: await getSemanticDiffAdvert(),
        callFlow: await getCallFlowAdvert(),
      });
    } catch (error) {
      json(
        res,
        {
          error: error instanceof Error ? error.message : "Failed to switch PR",
        },
        500
      );
    }

    return true;
  };

  const routeGetPrList = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/pr-list" && req.method === "GET";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prRef) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    try {
      const now = Date.now();
      if (prListCache && now - prListCacheTime < 30_000) {
        json(res, { prs: prListCache });
        return true;
      }
      const prs = await fetchPRList(prRef);
      prListCache = prs;
      prListCacheTime = now;
      json(res, { prs });
    } catch {
      json(res, { error: "Failed to fetch PR list" }, 500);
    }

    return true;
  };

  const routeGetPrContext = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/pr-context" && req.method === "GET";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prRef || !prMeta) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    try {
      const context = await prContextLive.getContext(prMeta.url, prRef);
      json(res, context);
    } catch (error) {
      json(
        res,
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to fetch PR context",
        },
        500
      );
    }

    return true;
  };

  const routeGetPrArtifactDocument = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/pr-artifact-document" && req.method === "GET";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prRef || !prMeta) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    const artifactUrl = url.searchParams.get("url");
    if (!hasText(artifactUrl)) {
      json(res, { error: "Missing artifact URL" }, 400);
      return true;
    }
    try {
      const context = await prContextLive.getContext(prMeta.url, prRef);
      const document = await fetchPRArtifactDocument(
        prCommandRuntime,
        prMeta,
        context,
        artifactUrl
      );
      send(res, document.content, 200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, max-age=300",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (error) {
      const status =
        error instanceof PRArtifactDocumentError ? error.status : 500;
      const message =
        error instanceof Error
          ? error.message
          : "Failed to fetch artifact document";
      json(res, { error: message }, status);
    }

    return true;
  };

  const routeGetPrArtifactContent = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/pr-artifact-content" && req.method === "GET";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prRef || !prMeta) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    const artifactUrl = url.searchParams.get("url");
    if (!hasText(artifactUrl)) {
      json(res, { error: "Missing artifact URL" }, 400);
      return true;
    }
    try {
      const context = await prContextLive.getContext(prMeta.url, prRef);
      const sourceUrl = url.searchParams.get("source") ?? undefined;
      const content = await fetchPRArtifactContent(
        prCommandRuntime,
        prMeta,
        context,
        artifactUrl,
        {
          ...(sourceUrl === undefined ? {} : { sourceUrl }),
          ...(typeof req.headers.range === "string"
            ? { range: req.headers.range }
            : {}),
        }
      );
      send(res, Buffer.from(content.content), content.status, {
        "Content-Type": content.contentType,
        "Cache-Control": "private, max-age=300",
        "Content-Security-Policy": "sandbox",
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(content.content.byteLength),
        ...(hasText(content.contentRange)
          ? { "Content-Range": content.contentRange }
          : {}),
        ...(hasText(content.acceptRanges)
          ? { "Accept-Ranges": content.acceptRanges }
          : {}),
      });
    } catch (error) {
      const status =
        error instanceof PRArtifactDocumentError ? error.status : 500;
      const message =
        error instanceof Error
          ? error.message
          : "Failed to fetch artifact content";
      json(res, { error: message }, status);
    }

    return true;
  };

  const routePostPrAction = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/pr-action" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prMeta || !prRef) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    try {
      const body = await parseBody(req);
      // Stale-tab guard: a tab of an earlier session on this port must
      // not post a review to the platform as if it were this one's.
      if (checkServerSession(body, serverSession) === "mismatch") {
        json(res, serverSessionMismatchBody(), 409);
        return true;
      }
      const action = parsePRReviewAction(body.action);
      if (!action) {
        json(
          res,
          {
            error: "action must be one of approve, comment, request_changes",
          },
          400
        );
        return true;
      }
      const fileComments = fileCommentsOf(body.fileComments);
      const fileLevelComments = parseFileLevelComments(body.fileLevelComments);
      const targetPrUrl = targetPrUrlOf(body.targetPrUrl);

      let targetRef = prRef;
      let targetHeadSha = prMeta.headSha;
      let targetUrl = prMeta.url;

      if (hasText(targetPrUrl)) {
        const cached = prSwitchCache.get(targetPrUrl);
        if (!cached) {
          json(res, { error: "Target PR not found in session" }, 400);
          return true;
        }
        targetRef = prRefFromMetadata(cached.metadata);
        targetHeadSha = cached.metadata.headSha;
        targetUrl = cached.metadata.url;
      } else if (currentPRDiffScope !== "layer") {
        json(
          res,
          { error: "Switch to Layer diff before posting a platform review" },
          400
        );
        return true;
      }

      console.error(
        `[pr-action] ${action} with ${fileComments.length} line comment(s) and ${fileLevelComments.length} file-level comment(s), target=${targetUrl}, headSha=${targetHeadSha}`
      );
      const submission = await submitPlatformReview(
        targetRef,
        targetHeadSha,
        action,
        typeof body.body === "string" ? body.body : "",
        fileComments,
        fileLevelComments
      );
      console.error(
        `[pr-action] ${submission.status === "complete" ? "Success" : "Partial success"}`
      );
      prContextLive.refreshAfterWrite(targetUrl, targetRef);
      json(res, { ok: true, prUrl: targetUrl, submission });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to submit PR review";
      console.error(`[pr-action] Failed: ${message}`);
      json(res, { error: message }, 500);
    }

    return true;
  };

  const routePostPrViewed = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/pr-viewed" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prMeta || !prRef) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }
    if (prMeta.platform !== "github") {
      json(res, { error: "Viewed sync only supported for GitHub" }, 400);
      return true;
    }
    const { prNodeId } = prMeta;
    if (!hasText(prNodeId)) {
      json(res, { error: "PR node ID not available" }, 400);
      return true;
    }
    try {
      const body = await parseBody(req);
      await markPRFilesViewed(
        prRef,
        prNodeId,
        pathsOf(body.filePaths),
        Boolean(body.viewed)
      );
      json(res, { ok: true });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to update viewed state";
      console.error("[plannotator] /api/pr-viewed error:", message);
      json(res, { error: message }, 500);
    }

    return true;
  };

  const routeReviewMarkdownImage = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === REVIEW_MARKDOWN_IMAGE_ENDPOINT && req.method === "GET";
    if (!matches) {
      return false;
    }
    // An image a reviewed Markdown file shows, read at that side's
    // revision. Mirrors packages/server/review.ts.
    const requestAbort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        requestAbort.abort();
      }
    });
    const result = await handleReviewMarkdownImageRequest({
      params: url.searchParams,
      ifNoneMatch:
        typeof req.headers["if-none-match"] === "string"
          ? req.headers["if-none-match"]
          : null,
      available: imagePreviewSupported,
      patch: currentPatch,
      markdownExtensions: getExtraMarkdownExtensions(),
      isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
      signal: requestAbort.signal,
      readSide: async (side, filePath, oldPath, maxBytes, signal) =>
        await runImageRead(
          async () =>
            await readReviewSide(side, filePath, oldPath, maxBytes, signal),
          signal
        ),
    });
    if (requestAbort.signal.aborted) {
      return true;
    }
    res.writeHead(result.status, result.headers);
    res.end(result.body ?? undefined);

    return true;
  };

  const routeReviewImage = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === REVIEW_IMAGE_ENDPOINT && req.method === "GET";
    if (!matches) {
      return false;
    }
    // One side of a changed image, as bytes (#1598). Mirrors
    // packages/server/review.ts: every decision is in the shared handler;
    // readReviewSide only says where the current mode reads a side from.
    // node:http has no request signal: abort when the client closes the
    // socket before the response is written.
    const requestAbort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        requestAbort.abort();
      }
    });
    const result = await handleReviewImageRequest({
      params: url.searchParams,
      ifNoneMatch:
        typeof req.headers["if-none-match"] === "string"
          ? req.headers["if-none-match"]
          : null,
      available: imagePreviewSupported,
      patch: currentPatch,
      isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
      signal: requestAbort.signal,
      readSide: async (side, filePath, oldPath, maxBytes, signal) =>
        await runImageRead(
          async () =>
            await readReviewSide(side, filePath, oldPath, maxBytes, signal),
          signal
        ),
    });
    if (requestAbort.signal.aborted) {
      return true;
    }
    res.writeHead(result.status, result.headers);
    res.end(result.body ?? undefined);

    return true;
  };

  // Bind expansion to the patch snapshot held by this tab. GitButler
  // topology and other VCS state can move without a route change; serving
  // newly-resolved contents beside an old patch would corrupt context.
  const isSnapshotStale = async (snapshot: string): Promise<boolean> => {
    if (snapshot !== currentSnapshotId()) {
      return true;
    }
    const generation = fingerprintGeneration;
    const baseline = currentFingerprint ?? (await pendingFingerprintCapture);
    if (
      snapshot !== currentSnapshotId() ||
      generation !== fingerprintGeneration
    ) {
      return true;
    }
    if (baseline === null) {
      return false;
    }
    const probe = await fileContentFingerprintProbes.run(
      `${snapshot}:${generation}`,
      computeDiffFingerprint
    );
    return (
      snapshot !== currentSnapshotId() ||
      currentFingerprint !== baseline ||
      (probe !== null && probe !== baseline)
    );
  };

  /** A PR's file on both sides, or null when this is not a PR. */
  const readPRFileContents = async (
    filePath: string,
    oldPath: string | undefined
  ): Promise<{
    oldContent: string | null;
    newContent: string | null;
  } | null> => {
    if (!prMeta || !prRef) {
      return null;
    }
    const cwd = options.worktreePool
      ? options.worktreePool.resolve(prMeta.url)
      : options.agentCwd;
    if (
      currentPRDiffScope === "full-stack" &&
      hasText(cwd) &&
      hasText(prMeta.defaultBranch)
    ) {
      const baseRef = await resolvePRFullStackBaseRef(
        reviewRuntime,
        prMeta.defaultBranch,
        cwd
      );
      return hasText(baseRef)
        ? await getFileContentsForDiffCore(
            reviewRuntime,
            "merge-base",
            baseRef,
            filePath,
            oldPath,
            cwd
          )
        : { oldContent: null, newContent: null };
    }
    // Platform API at the merge-base/head SHAs.
    const [oldContent, newContent] = await Promise.all([
      fetchPRFileContent(
        prRef,
        prMeta.mergeBaseSha ?? prMeta.baseSha,
        oldPath ?? filePath
      ),
      fetchPRFileContent(prRef, prMeta.headSha, filePath),
    ]);
    return { oldContent, newContent };
  };

  const answerFileContents = async (
    { res, url }: RouteContext,
    filePath: string,
    oldPath: string | undefined
  ): Promise<void> => {
    if (patchBacking.kind === "checkout") {
      json(
        res,
        await readPatchBackedFile(
          reviewRuntime,
          patchBacking.root,
          currentPatch,
          filePath,
          oldPath
        )
      );
      return;
    }
    if (isBinaryPatchFile(currentPatch, filePath)) {
      json(res, { oldContent: null, newContent: null });
      return;
    }
    if (workspace) {
      try {
        json(res, await workspace.getFileContents(filePath, oldPath));
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "No file access available";
        json(res, { error: message }, 400);
      }
      return;
    }
    if (isPRMode) {
      try {
        const contents = await readPRFileContents(filePath, oldPath);
        json(
          res,
          contents ?? { error: "No file access available" },
          contents ? 200 : 400
        );
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Failed to fetch file content";
        json(res, { error: message }, 500);
      }
      return;
    }
    if (hasLocalAccess) {
      json(
        res,
        await getVcsFileContentsForDiff(
          vcsDiffType(currentDiffType),
          resolveReviewBase(url.searchParams.get("base") ?? undefined),
          filePath,
          oldPath,
          options.gitContext?.cwd
        )
      );
      return;
    }
    json(res, { error: "No file access available" }, 400);
  };

  const routeGetFileContent = async (
    context: RouteContext
  ): Promise<boolean> => {
    const { req, res, url } = context;
    const matches =
      url.pathname === "/api/file-content" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // No repository behind a static patch: the patch IS the whole content
    // of the session, so there is nothing to expand into.
    if (isStaticPatchMode && patchBacking.kind === "none") {
      json(
        res,
        { error: "File content is unavailable for a static patch review" },
        400
      );
      return true;
    }
    const filePath = url.searchParams.get("path");
    if (!hasText(filePath)) {
      json(res, { error: "Missing path" }, 400);
      return true;
    }
    const oldPath = nonEmpty(url.searchParams.get("oldPath"));
    try {
      validateFilePath(filePath);
      if (oldPath !== undefined) {
        validateFilePath(oldPath);
      }
    } catch {
      json(res, { error: "Invalid path" }, 400);
      return true;
    }
    const requestedSnapshot = url.searchParams.get("snapshot");
    if (
      hasText(requestedSnapshot) &&
      (await isSnapshotStale(requestedSnapshot))
    ) {
      json(
        res,
        { error: "Diff snapshot is stale; refresh before expanding context" },
        409
      );
      return true;
    }
    await answerFileContents(context, filePath, oldPath);
    return true;
  };

  const routePostCodeNavResolve = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/code-nav/resolve" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (isGitButlerCommittedView()) {
      json(
        res,
        {
          error: "Code navigation is unavailable for committed GitButler views",
        },
        400
      );
      return true;
    }
    const hasCodeNavAccess =
      !!workspace ||
      !!options.gitContext ||
      hasText(options.agentCwd) ||
      !!options.worktreePool ||
      isStaticPatchMode;
    if (!hasCodeNavAccess) {
      json(res, { error: "Code navigation requires local access" }, 400);
      return true;
    }
    try {
      const body = await parseBody(req);
      if (!isCodeNavRequest(body)) {
        json(res, { error: validateCodeNavRequest(body) }, 400);
        return true;
      }
      const changedFiles = extractChangedFiles(currentPatch);
      const result = await resolveCodeNav(
        piCodeNavRuntime,
        body,
        codeNavCorpus(),
        changedFiles
      );
      json(res, result);
    } catch (error) {
      json(
        res,
        {
          error:
            error instanceof Error ? error.message : "Code navigation failed",
        },
        500
      );
    }

    return true;
  };

  const routePostCodeNavHover = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/code-nav/hover" && req.method === "POST";
    if (!matches) {
      return false;
    }
    // Same guards as /resolve — the hover pipeline reads exactly what
    // Cmd+click reads.
    if (isGitButlerCommittedView()) {
      json(
        res,
        {
          error: "Code navigation is unavailable for committed GitButler views",
        },
        400
      );
      return true;
    }
    const hasCodeNavAccess =
      !!workspace ||
      !!options.gitContext ||
      hasText(options.agentCwd) ||
      !!options.worktreePool ||
      isStaticPatchMode;
    if (!hasCodeNavAccess) {
      json(res, { error: "Code navigation requires local access" }, 400);
      return true;
    }
    try {
      const body = await parseBody(req);
      if (!isCodeNavRequest(body)) {
        json(res, { error: validateCodeNavRequest(body) }, 400);
        return true;
      }
      const changedFiles = extractChangedFiles(currentPatch);
      const result = await resolveCodeNavHover(
        piCodeNavRuntime,
        body,
        codeNavCorpus(),
        changedFiles
      );
      json(res, result);
    } catch (error) {
      json(
        res,
        {
          error:
            error instanceof Error ? error.message : "Code navigation failed",
        },
        500
      );
    }

    return true;
  };

  const routeGetCodeNavFile = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/code-nav/file" && req.method === "GET";
    if (!matches) {
      return false;
    }
    if (isGitButlerCommittedView()) {
      json(
        res,
        {
          error: "Code navigation is unavailable for committed GitButler views",
        },
        400
      );
      return true;
    }
    const hasCodeNavAccess =
      !!workspace ||
      !!options.gitContext ||
      hasText(options.agentCwd) ||
      !!options.worktreePool ||
      patchBacking.kind === "checkout";
    if (!hasCodeNavAccess) {
      json(res, { error: "Code navigation requires local access" }, 400);
      return true;
    }
    const filePath = url.searchParams.get("path");
    if (!hasText(filePath)) {
      json(res, { error: "Missing path" }, 400);
      return true;
    }
    try {
      validateFilePath(filePath);
    } catch {
      json(res, { error: "Invalid path" }, 400);
      return true;
    }
    if (patchBacking.kind === "checkout") {
      const { newContent } = await readPatchBackedFile(
        reviewRuntime,
        patchBacking.root,
        currentPatch,
        filePath
      );
      if (newContent === null) {
        json(res, { error: "File not found" }, 404);
      } else {
        json(res, { content: newContent });
      }
      return true;
    }
    try {
      const navCwd = resolveAgentCwd();
      const content = readFileSync(`${navCwd}/${filePath}`, "utf-8");
      json(res, { content });
    } catch {
      json(res, { error: "File not found" }, 404);
    }

    return true;
  };

  const routePostConfig = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/config" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (
      !isSameOriginOrNoOrigin(
        req.headers.origin ?? null,
        req.headers.host ?? "",
        req.headers["sec-fetch-site"]
      )
    ) {
      json(res, { error: "Cross-origin config writes are not allowed" }, 403);
      return true;
    }
    try {
      const body = await parseBody(req);
      const toSave: Record<string, unknown> = {};
      if (body.displayName !== undefined) {
        toSave.displayName = body.displayName;
      }
      if (body.diffOptions !== undefined) {
        toSave.diffOptions = body.diffOptions;
      }
      if (body.theme !== undefined) {
        toSave.theme = body.theme;
      }
      if (isFaviconStyle(body.favicon)) {
        toSave.favicon = body.favicon;
      }
      if (typeof body.autoUpdate === "boolean") {
        toSave.autoUpdate = body.autoUpdate;
      }
      if (typeof body.updateCheck === "boolean") {
        toSave.updateCheck = body.updateCheck;
      }
      // The agent tool switch: boolean only; it applies to the next session.
      if (typeof body.agentTool === "boolean") {
        toSave.agentTool = body.agentTool;
      }
      if (body.reviewAnalysis !== undefined) {
        const reviewAnalysis = parseReviewAnalysisConfig(body.reviewAnalysis);
        if (!reviewAnalysis) {
          json(res, { error: "Invalid analysis settings" }, 400);
          return true;
        }
        toSave.reviewAnalysis = reviewAnalysis;
        if (reviewAnalysis.callFlow === false) {
          callFlowService.cancelAll();
        }
      }
      if (body.conventionalComments !== undefined) {
        toSave.conventionalComments = body.conventionalComments;
      }
      if (Object.keys(toSave).length > 0) {
        saveConfig(toSave);
      }
      if (agentToolSaveFailed(toSave)) {
        json(res, { error: "Could not save the setting to config.json." }, 500);
        return true;
      }
      json(res, { ok: true });
    } catch {
      json(res, { error: "Invalid request" }, 400);
    }

    return true;
  };

  const routeAgents = ({ req, res, url }: RouteContext): boolean => {
    if (aiEnabled || !url.pathname.startsWith("/api/agents/")) {
      return false;
    }
    // The exact endpoint above is feedback routing, not a review job.
    if (
      url.pathname.slice("/api/agents/".length) === "capabilities" &&
      req.method === "GET"
    ) {
      json(res, { mode: "review", providers: [], available: false });
    } else {
      json(res, { error: "AI features disabled" }, 503);
    }

    return true;
  };

  const routePostGitAdd = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/git-add" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (isStaticPatchMode) {
      json(
        res,
        { error: "Staging is unavailable for a static patch review" },
        400
      );
      return true;
    }
    try {
      const body = await parseBody(req);
      const { filePath } = body;
      if (typeof filePath !== "string" || !filePath) {
        json(res, { error: "Missing filePath" }, 400);
        return true;
      }
      try {
        validateFilePath(filePath);
      } catch {
        json(res, { error: "Invalid path" }, 400);
        return true;
      }
      const undo = body.undo === true;

      if (workspace) {
        try {
          await workspace.stageFile(filePath, undo);
          json(res, { ok: true });
        } catch (error) {
          json(
            res,
            {
              error:
                error instanceof Error ? error.message : "Failed to stage file",
            },
            400
          );
        }
        return true;
      }

      const stageCwd = resolveVcsCwd(currentDiffType, options.gitContext?.cwd);
      if (
        isPRMode ||
        (sessionVcsType && !vcsOwnsDiffType(sessionVcsType, currentDiffType)) ||
        !(await canStageFiles(currentDiffType, stageCwd))
      ) {
        json(res, { error: "Staging not available" }, 400);
        return true;
      }

      await (undo ? unstageFile : stageFile)(
        currentDiffType,
        filePath,
        stageCwd
      );
      json(res, { ok: true });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to stage file";
      json(res, { error: message }, 500);
    }

    return true;
  };

  const routeGetOpenInApps = ({ req, res, url }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/open-in/apps" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // Static patch mode has no tree the patch's paths belong to, so
    // advertise no apps: the client hides the control rather than offering
    // to open a same-named file from an unrelated checkout.
    if (isStaticPatchMode) {
      json(res, { available: false, apps: [] });
      return true;
    }
    // Remote/headless sessions can't open apps on the user's machine —
    // report unavailable so the UI hides the control entirely.
    if (isRemote) {
      json(res, { available: false, apps: [] });
      return true;
    }
    json(res, { available: true, apps: getAvailableOpenInApps() });

    return true;
  };

  const routePostOpenIn = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/open-in" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (isGitButlerCommittedView()) {
      json(
        res,
        { error: "Open in app is unavailable for committed GitButler views" },
        400
      );
      return true;
    }
    // A static patch's paths belong to whatever tree produced the patch,
    // which this process cannot know — resolving them against the session
    // cwd would open an unrelated file with the same name.
    if (isStaticPatchMode) {
      json(
        res,
        {
          ok: false,
          error: "Open in app is unavailable for a static patch review",
        },
        400
      );
      return true;
    }
    if (isRemote) {
      json(
        res,
        { ok: false, error: "Open in app is unavailable in remote sessions" },
        400
      );
      return true;
    }
    try {
      const body = await parseBody(req);
      const { filePath } = body;
      if (typeof filePath !== "string" || !filePath) {
        json(res, { ok: false, error: "Missing filePath" }, 400);
        return true;
      }
      const appId = typeof body.appId === "string" ? body.appId : undefined;
      // Resolve repo-relative `git diff` paths against the VCS root
      // server-side (resolveAgentCwd folds in workspace.root, the PR
      // local checkout, resolveVcsCwd(gitContext.cwd), and process.cwd())
      // — not the client `base`, which is wrong when review runs from a
      // subdirectory — then containment-check.
      const abs = resolveOpenInTarget(filePath, null, resolveOpenInRoot);
      if (abs === null) {
        json(
          res,
          { ok: false, error: "Path is outside the allowed directory" },
          403
        );
        return true;
      }
      const result = await openFileInApp(abs, appId);
      json(res, result, 200);
    } catch (error) {
      json(
        res,
        {
          ok: false,
          error: error instanceof Error ? error.message : "Failed to open file",
        },
        500
      );
    }

    return true;
  };

  const routeReviewProgress = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/review-progress";
    if (!matches) {
      return false;
    }
    if (
      req.method === "POST" &&
      !callFlowInstallOriginAllowed(
        req.headers.origin ?? null,
        req.headers.host ?? "",
        req.headers["sec-fetch-site"]
      )
    ) {
      json(
        res,
        { error: "Cross-origin progress updates are not allowed" },
        403
      );
      return true;
    }
    let body: unknown;
    if (req.method === "POST") {
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        json(res, { error: "Invalid JSON" }, 400);
        return true;
      }
    }
    const result = await handleReviewProgress({
      method: req.method ?? "GET",
      snapshotId: url.searchParams.get("snapshot"),
      currentSnapshotId,
      progress: progressSnapshot.get(),
      // The same promise each time: the handler tells a newer capture by identity.
      currentProgress: progressSnapshot.get,
      body,
      platformViewed: isPRMode ? initialViewedFiles : [],
    });
    json(res, result.body, result.status);

    return true;
  };

  const routeDraft = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/draft";
    if (!matches) {
      return false;
    }
    await handleReviewDraftRequest(req, res, currentDraftKeys(), reviewDrafts);

    return true;
  };

  const routeGetEditorAnnotations = ({
    req,
    res,
    url,
  }: RouteContext): boolean => {
    const matches =
      isGitButlerCommittedView() &&
      url.pathname === "/api/editor-annotations" &&
      req.method === "GET";
    if (!matches) {
      return false;
    }
    json(res, { annotations: [] });

    return true;
  };

  const routePostEditorAnnotation = ({
    req,
    res,
    url,
  }: RouteContext): boolean => {
    const matches =
      isGitButlerCommittedView() &&
      url.pathname === "/api/editor-annotation" &&
      req.method === "POST";
    if (!matches) {
      return false;
    }
    json(
      res,
      {
        error:
          "Editor annotations are unavailable for committed GitButler views",
      },
      400
    );

    return true;
  };

  const routeEditorAnnotations = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    if (!(await editorAnnotations.handle(req, res, url))) {
      return false;
    }
    return true;
  };

  const routeGetPrContextStream = ({
    req,
    res,
    url,
  }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/pr-context/stream" && req.method === "GET";
    if (!matches) {
      return false;
    }
    if (!isPRMode || !prRef || !prMeta) {
      json(res, { error: "Not in PR mode" }, 400);
      return true;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.setTimeout(0);

    const activeRef = prRef;
    const activeUrl = prMeta.url;
    const unsubscribe = prContextLive.watch(activeUrl, activeRef, (event) => {
      res.write(serializePRContextSSEEvent(event));
    });
    const heartbeatTimer = setInterval(() => {
      try {
        res.write(PR_CONTEXT_HEARTBEAT_COMMENT);
      } catch {
        clearInterval(heartbeatTimer);
        unsubscribe();
      }
    }, PR_CONTEXT_HEARTBEAT_INTERVAL_MS);

    res.on("close", () => {
      clearInterval(heartbeatTimer);
      unsubscribe();
    });

    return true;
  };

  const routeExternalAnnotations = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    if (!(await externalAnnotations.handle(req, res, url))) {
      return false;
    }
    return true;
  };

  const routeAgentJobs = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    if (!(await agentJobs.handle(req, res, url))) {
      return false;
    }
    return true;
  };

  const routeAi = async ({ req, res, url }: RouteContext): Promise<boolean> => {
    if (!url.pathname.startsWith("/api/ai/")) {
      return false;
    }
    // AI sessions pin their cwd at creation — make sure the PR checkout
    // exists first so sessions never root in a transient fallback
    // (mirrors the Bun server; no-op while the pool entry is ready).
    if (
      aiRuntime &&
      req.method === "POST" &&
      url.pathname === "/api/ai/session" &&
      options.worktreePool &&
      prMeta
    ) {
      // If the checkout can't be produced, refuse instead of starting a
      // session rooted in the wrong directory.
      try {
        await options.worktreePool.ensure(reviewRuntime, prMeta);
      } catch {
        json(
          res,
          {
            error:
              "Local PR checkout unavailable — Ask AI can't read the PR files right now. Retry shortly.",
          },
          503
        );
        return true;
      }
    }
    if (await handlePiAIRequest(req, res, url, aiRuntime)) {
      return true;
    }
    handleApiNotFound(res, url.pathname);

    return true;
  };

  const routePostExit = ({ req, res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/exit" && req.method === "POST";
    if (!matches) {
      return false;
    }
    // Exit posts carry no body: the nonce rides the query string.
    if (
      checkServerSession(
        { serverSession: url.searchParams.get("serverSession") ?? undefined },
        serverSession
      ) === "mismatch"
    ) {
      json(res, serverSessionMismatchBody(), 409);
      return true;
    }
    // Already decided (the host closed it, or another tab decided):
    // archiving or settling now would delete a draft the close kept.
    if (reviewDecided) {
      reviewAlreadyDecided(res);
      return true;
    }
    // Decision-only line: dismissal rate is behavior data, and a
    // contentless failure must not change the legacy draft behavior.
    archiveReviewSubmission("", [], "dismissed");
    reviewDrafts.settle(currentDraftKeys(), readDraftGenerationFromUrl(req));
    resolveDecision({
      approved: false,
      feedback: "",
      annotations: [],
      exit: true,
    });
    json(res, { ok: true });

    return true;
  };

  const routePostFeedback = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/feedback" && req.method === "POST";
    if (!matches) {
      return false;
    }
    try {
      const body = await parseBody(req);
      if (checkServerSession(body, serverSession) === "mismatch") {
        json(res, serverSessionMismatchBody(), 409);
        return true;
      }
      // Checked after the body is read: a host close can land while
      // it streams. A decided session must not archive, delete the
      // draft, or answer ok for feedback nobody will receive.
      if (reviewDecided) {
        reviewAlreadyDecided(res);
        return true;
      }
      // Archive BEFORE the draft delete: a failed write keeps the
      // draft as the reviewer's recovery copy (#678 ordering).
      // Defensive on the body's own types: a malformed value must
      // degrade to the legacy behavior (settle + 200), never throw.
      const approved = Boolean(body.approved);
      const feedbackText = stringField(body, "feedback") ?? "";
      const annotationList = isList(body.annotations) ? body.annotations : [];
      const durable = archiveReviewSubmission(
        feedbackText,
        annotationList,
        submittedDecision(approved, feedbackText, annotationList)
      );
      if (durable) {
        reviewDrafts.settle(
          currentDraftKeys(),
          readDraftGenerationFromBody(body)
        );
      }
      const agentSwitch = stringField(body, "agentSwitch");
      resolveDecision({
        approved,
        feedback: feedbackText,
        ...(options.includeReviewDirectory === true &&
        !prMeta &&
        options.diffType !== STATIC_PATCH_DIFF_TYPE
          ? { reviewDirectory: resolveAgentCwd() }
          : {}),
        annotations: annotationList,
        ...(agentSwitch === undefined ? {} : { agentSwitch }),
        // The platform path's status post marks itself; only a real
        // boolean true counts, so consumers never infer it from an
        // empty annotation list (PR description, PR comment and
        // editor comments ride only in `feedback`).
        ...(body.platform === true && { platform: true }),
      });
      json(res, { ok: true });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to process feedback";
      json(res, { error: message }, 500);
    }

    return true;
  };

  const routeFallback = async ({
    req,
    res,
  }: RouteContext): Promise<boolean> => {
    await html(req, res, options.htmlContent, isRemoteSession());

    return true;
  };

  const routes: Route[] = [
    routeHostSuspend,
    routeHostControl,
    routeTour,
    routeTourChecklist,
    routeGuide,
    routeGuideBlocks,
    routeGuideReviewed,
    routeGuideExport,
    routeGuideShareInfo,
    routeGuideShare,
    routeGetGuides,
    routeSavedGuideDelete,
    routeGuideOutput,
    routeGuideSubmit,
    routeGetDiff,
    routePostFetchBase,
    routeGetDiffFresh,
    routeGetSemanticDiff,
    routeGetCallFlow,
    routePostCallFlowInstall,
    routeGetCallFlowInstallStatus,
    routeGetReviewAnalysis,
    routePostReviewAnalysis,
    routeGetCommits,
    routePostDiffSwitch,
    routePostPrDiffScope,
    routePostPrSwitch,
    routeGetPrList,
    routeGetPrContext,
    routeGetPrArtifactDocument,
    routeGetPrArtifactContent,
    routePostPrAction,
    routePostPrViewed,
    routeReviewMarkdownImage,
    routeReviewImage,
    routeGetFileContent,
    routePostCodeNavResolve,
    routePostCodeNavHover,
    routeGetCodeNavFile,
    routePostConfig,
    routeImage,
    routePostUpload,
    routeGetAgents,
    routeAgents,
    routeGetAgentsReviewProfiles,
    routeGetAgentsSkills,
    routePostAgentsReviewSkills,
    routeGetAgentsGuideInstructions,
    routePutAgentsGuideInstructions,
    routePostGitAdd,
    routeGetOpenInApps,
    routePostOpenIn,
    routeReviewProgress,
    routeReviewDiscussions,
    routeDraft,
    routeFaviconPng,
    routeGetEditorAnnotations,
    routePostEditorAnnotation,
    routeEditorAnnotations,
    routeGetPrContextStream,
    routeExternalAnnotations,
    routeAgentJobs,
    routeAi,
    routePostExit,
    routePostFeedback,
    routeUnknownApi,
    routeFallback,
  ];

  const server = createRoutedServer(routes);
  const listen = async (): ReturnType<typeof listenOnPort> => {
    try {
      turnPins.retain(options.gitContext);
      return await listenOnPort(server);
    } catch (error) {
      turnPins.dispose();
      throw error;
    }
  };
  const { port, portSource } = await listen();
  bound.port = port;
  // Remote sessions serve the app page compressed (#1617); start gzip (what
  // browsers ask for over plain http) now so the first load does not wait.
  if (isRemoteSession()) {
    prewarmAppHtml(options.htmlContent, likelyAppHtmlEncoding(false));
  }
  serverUrl = buildAdvertisedUrl(port);
  agentApiUrl = `http://127.0.0.1:${port}`;
  const exitHandler = (): void => {
    agentJobs.killAll();
  };
  process.once("exit", exitHandler);

  const stop = () => {
    // try/finally: a throwing dispose must never leave the listener bound.
    try {
      process.removeListener("exit", exitHandler);
      agentJobs.killAll();
      callFlowService.cancelAll();
      aiRuntime?.dispose();
    } finally {
      server.close();
      // close() only stops the listener; drain browser keep-alive sockets so a
      // stopped session's connections die immediately instead of at the
      // browser's whim (parity with Bun's server.stop(), which closes idle
      // connections). Guarded: jiti can run under hosts whose node:http lacks
      // closeAllConnections.
      server.closeAllConnections?.();
      turnPins.dispose();
      // Invoke cleanup callback (e.g., remove temp worktree)
      if (options.onCleanup) {
        try {
          const result = options.onCleanup();
          if (result instanceof Promise) {
            result.catch(() => {
              // Intentionally empty.
            });
          }
        } catch {
          /* best effort */
        }
      }
    }
  };
  if (options.onReady) {
    try {
      await options.onReady(serverUrl, isRemote, port);
    } catch (error) {
      stop();
      throw error;
    }
  }

  return {
    port,
    portSource,
    url: serverUrl,
    isRemote,
    waitForDecision: async () => await decision.promise,
    hostControl,
    stop,
  };
};
