import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { BROWSER_SESSION_STOPPED } from "./browser-session-error.ts";
import type { SessionBridge } from "./generated/ai/session-bridge.ts";
import { fromCallback } from "./generated/ai/types.ts";
import type { AnnotateBundleFile } from "./generated/annotate-bundle.ts";
import {
  loadConfig,
  resolveDefaultDiffType,
  resolveSharingEnabled,
} from "./generated/config.ts";
import type { HostControl } from "./generated/host-control.ts";
import { resolvePatchBacking } from "./generated/patch-backing.ts";
import {
  getMRLabel,
  getMRNumberLabel,
  getDisplayRepo,
  getCliName,
  getCliInstallUrl,
  getPlatformLabel,
  getPRNumber,
  getPRHeadFetchSpec,
  getPRCloneCommand,
} from "./generated/pr-provider.ts";
import { parseRemoteUrl } from "./generated/repo.ts";
import { WorkspaceReviewSession } from "./generated/review-workspace.ts";
import type { WorkspaceDiffType } from "./generated/review-workspace.ts";
import { createWorktreePool } from "./generated/worktree-pool.ts";
import type { WorktreePool } from "./generated/worktree-pool.ts";
import {
  fetchRef,
  createWorktree,
  ensureObjectAvailable,
} from "./generated/worktree.ts";
import {
  getPlanBrowserHtml,
  getReviewBrowserHtml,
} from "./plannotator-browser-runtime.ts";
import {
  prepareLocalReviewDiff,
  reviewRuntime,
  detectManagedVcs,
  getVcsContext,
  getVcsDiffFingerprint,
  getVcsFileContentsForDiff,
  getVcsFileBytesForDiff,
  canStageFiles,
  runVcsDiff,
  stageFile,
  startAnnotateServer,
  startPlanReviewServer,
  startReviewServer,
  unstageFile,
} from "./server.ts";
import type { DiffType, PlanServerResult, VcsSelection } from "./server.ts";
import { openBrowser, isRemoteSession } from "./server/network.ts";
import { parsePRUrl, checkPRAuth, fetchPR } from "./server/pr.ts";
import { detectProjectName } from "./server/project.ts";
import { hasText, nonEmpty } from "./values.ts";

export { getLastAssistantMessageText } from "./assistant-message.ts";
export {
  getStartupErrorMessage,
  hasPlanBrowserHtml,
  hasReviewBrowserHtml,
} from "./plannotator-browser-runtime.ts";

export type AnnotateMode =
  | "annotate"
  | "annotate-folder"
  | "annotate-last"
  | "annotate-app"
  | "annotate-bundle";
export interface PlanReviewDecision {
  approved: boolean;
  feedback?: string;
  savedPath?: string;
  agentSwitch?: string;
  permissionMode?: string;
  /** The reviewer only answered the plan's questions (`answersOnly: true` on /api/deny). */
  answersOnly?: boolean;
  /** The exact plan text an approval was made on (the revision on screen). */
  plan?: string;
}

export interface BrowserDecisionSession<T> {
  url: string;
  waitForDecision: () => Promise<T>;
  stop: () => void;
  /**
   * The server's in-process host control (packages/shared/host-control.ts):
   * the `plannotator` tool's list reads `status()`, its close calls `close()`
   * (the reviewer's Close marked closedBy "agent", draft kept).
   */
  hostControl?: HostControl;
}

/** Set on a decision the agent's own close produced (host control), with the unsent count kept in the draft. */
interface AgentClosedFields {
  closedBy?: "agent";
  unsentAnnotations?: number;
}

export type AnnotateDecision = {
  feedback: string;
  annotations?: unknown[];
  exit?: boolean;
  approved?: boolean;
  selectedMessageId?: string;
  feedbackScope?: "message" | "messages";
  nothingToSend?: boolean;
} & AgentClosedFields;

interface CodeReviewOptions {
  /** "Ask this session": the bridge to the Pi session that opened this review. */
  sessionBridge?: SessionBridge | undefined;
  cwd?: string | undefined;
  includeReviewDirectory?: boolean | undefined;
  defaultBranch?: string | undefined;
  diffType?: DiffType | undefined;
  prUrl?: string | undefined;
  vcsType?: VcsSelection | undefined;
  useLocal?: boolean | undefined;
  /**
   * Path to a unified-diff file to review without a repo — the file is read
   * once at call time (resolved relative to the caller's cwd, not ctx.cwd).
   * Mutually exclusive with `prUrl` and local/VCS modes. The path doubles as
   * the display label in the review header.
   */
  patchFile?: string | undefined;
  /**
   * `defaultBranch` / `diffType` came from user CLI flags (`--base` /
   * `--diff-type` on /plannotator-review): validate strictly (provider
   * matrix, PR/workspace refusal, rev-parse base probe), seed the server's
   * explicit-base bit, and pin the open state on /api/diff. Programmatic
   * callers omit it and keep the legacy forward-and-let-it-upgrade behavior.
   */
  openStateFromFlags?: boolean | undefined;
  /**
   * `false` when the invocation carried `--no-git-remote-check` (#1553): this
   * session makes no `git ls-remote` call at all. Forwarded verbatim to the
   * review server, which resolves it against PLANNOTATOR_GIT_REMOTE_CHECK and
   * `config.gitRemoteCheck`.
   */
  gitRemoteCheck?: boolean | undefined;
}

export type CodeReviewDecision = {
  approved: boolean;
  feedback?: string;
  reviewDirectory?: string;
  annotations?: unknown[];
  agentSwitch?: string;
  exit?: boolean;
  /** The PR-platform status post (the review went to GitHub/GitLab/Bitbucket); `feedback` is only its status line. */
  platform?: true;
  /** What the decision is about as the server shows it at decision time (the active PR URL or working tree). */
  target?: string;
} & AgentClosedFields;

const CODE_REVIEW_PROGRESS_STATUS = "plannotator-review";
// stop -> registration timestamp. The timestamp lets self-preemption skip
// sessions registered after the failing start began (a concurrent sibling's
// fresh bind, not a stale leftover).
const activeBrowserSessionStops = new Map<() => void, number>();

const registerSessionStop = (stop: () => void): (() => void) => {
  activeBrowserSessionStops.set(stop, Date.now());
  return () => {
    activeBrowserSessionStops.delete(stop);
  };
};

// Exception-safe: one broken stop must not shield the remaining sessions.
const runSessionStops = (stops: Iterable<() => void>): void => {
  // A stop unregisters itself, so walk a copy.
  const copy = [...stops];
  for (const stop of copy) {
    try {
      stop();
    } catch (error) {
      console.error(
        `Plannotator: failed to stop a browser session: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
};

export const stopAllBrowserDecisionSessions = (): void => {
  runSessionStops(activeBrowserSessionStops.keys());
};

/** Test seam: number of live tracked browser sessions. */
export const getActiveBrowserSessionCount = (): number =>
  activeBrowserSessionStops.size;

const createStoppedError = () => {
  const e = new Error("Plannotator browser session was stopped.");
  e.name = BROWSER_SESSION_STOPPED;
  return e;
};

const setCodeReviewProgress = (
  ctx: ExtensionContext,
  message?: string
): void => {
  ctx.ui.setStatus(
    CODE_REVIEW_PROGRESS_STATUS,
    hasText(message) ? ctx.ui.theme.fg("accent", message) : undefined
  );
};

export interface PlanReviewBrowserSession extends BrowserDecisionSession<PlanReviewDecision> {
  reviewId: string;
  onDecision: (
    listener: (result: PlanReviewDecision) => void | Promise<void>
  ) => () => void;
  /** Push a revised plan into the open tab; null once decided (open a new review). */
  updatePlan: PlanServerResult["updatePlan"];
  /**
   * The session that opened the review is going away: tell the open tab it
   * was closed (draft kept) and refuse later decisions. Call `stop()` after.
   * Optional so a host's own session object may omit it.
   */
  closeKeepingDraft?: PlanServerResult["closeKeepingDraft"];
}

const delay = async (ms: number): Promise<void> => {
  await fromCallback((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
};

// Both fixed-port bind failures from listenOnPort: a single busy port and an
// exhausted explicit range.
const PORT_IN_USE_PATTERN =
  /\bPort \d+ in use\b|\bPort selection .+ exhausted\b/u;

// A fixed-port session (remote mode) abandoned without a decision keeps its
// server listening forever in this long-lived pi process, so the next
// command's bind fails (#1159). Live tracked sessions are the only thing
// self-preemption may stop, and only those registered before the failing
// start began: a session registered after that is a concurrent sibling's
// fresh bind, not a stale leftover. Returns whether anything was stopped.
const stopBrowserSessionsRegisteredBefore = (startedAt: number): boolean => {
  const stale = [...activeBrowserSessionStops]
    .filter(([, registeredAt]) => registeredAt < startedAt)
    .map(([stop]) => stop);
  if (stale.length === 0) {
    return false;
  }
  runSessionStops(stale);
  return true;
};

export const startServerWithSelfPreemption = async <T>(
  start: () => Promise<T>,
  stopPrevious: (
    startedAt: number
  ) => boolean = stopBrowserSessionsRegisteredBefore
): Promise<T> => {
  const startedAt = Date.now();
  try {
    return await start();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!PORT_IN_USE_PATTERN.test(message) || !stopPrevious(startedAt)) {
      throw error;
    }
    // A fresh command is the user asking for a new review surface, so stale
    // same-process sessions lose the port. Random-port local sessions never
    // collide, so concurrent local sessions are untouched; a port held by
    // another process still fails after the retry.
    await delay(150);
    return await start();
  }
};

const openBrowserForServer = async (
  serverUrl: string,
  ctx: ExtensionContext
): Promise<void> => {
  const browserResult = await openBrowser(serverUrl);
  if (ctx.mode === "rpc" || isRemoteSession()) {
    ctx.ui.notify(`[Plannotator] ${serverUrl}`, "info");
  } else if (!browserResult.opened) {
    ctx.ui.notify(`Open this URL to review: ${serverUrl}`, "info");
  }
};

/** Open the browser for a session nobody awaits: a failure is logged, never thrown. */
const announceServer = async (
  serverUrl: string,
  ctx: ExtensionContext
): Promise<void> => {
  try {
    await openBrowserForServer(serverUrl, ctx);
  } catch (error) {
    console.error(
      `Plannotator: could not announce the browser URL ${serverUrl}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

/** The sharing options every server takes, read from the config and the environment. */
const sharingOptions = (): {
  sharingEnabled: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
} => {
  const shareBaseUrl = nonEmpty(process.env.PLANNOTATOR_SHARE_URL);
  const pasteApiUrl = nonEmpty(process.env.PLANNOTATOR_PASTE_URL);
  return {
    sharingEnabled: resolveSharingEnabled(loadConfig()),
    ...(shareBaseUrl === undefined ? {} : { shareBaseUrl }),
    ...(pasteApiUrl === undefined ? {} : { pasteApiUrl }),
  };
};

const buildLocalWorkspaceReview = async (
  root: string,
  options: {
    requestedDiffType?: DiffType | WorkspaceDiffType;
    configuredDiffType?: DiffType;
    hideWhitespace?: boolean;
  } = {}
): Promise<WorkspaceReviewSession> =>
  await WorkspaceReviewSession.create(
    {
      async detectVcsType(cwd?: string) {
        const result = await detectManagedVcs(cwd);
        return result?.id;
      },
      getVcsContext,
      runVcsDiff,
      getVcsFileContentsForDiff,
      getVcsFileBytesForDiff,
      getVcsDiffFingerprint,
      canStageFiles,
      stageFile,
      unstageFile,
    },
    root,
    options
  );

const openBrowserAndWait = async <T>(
  server: { url: string; stop: () => void },
  ctx: ExtensionContext,
  waitForResult: () => Promise<T>
): Promise<T> => {
  // The archive path never goes through startBrowserDecisionSession, so track
  // its stop here for the session's lifetime: an abandoned archive tab would
  // otherwise hold its fixed port beyond self-preemption's reach (#1159).
  const unregister = registerSessionStop(server.stop);
  try {
    await openBrowserForServer(server.url, ctx);
    return await waitForDecisionWithCleanup(server, waitForResult);
  } finally {
    unregister();
  }
};

const waitForDecisionWithCleanup = async <T>(
  server: { url: string; stop: () => void },
  waitForResult: () => Promise<T>
): Promise<T> => {
  try {
    const result = await waitForResult();
    await delay(1500);
    return result;
  } finally {
    server.stop();
  }
};

export const startBrowserDecisionSession = <T>(
  server: { url: string; stop: () => void; hostControl?: HostControl },
  ctx: ExtensionContext,
  waitForResult: () => Promise<T>,
  signal?: AbortSignal
): BrowserDecisionSession<T> => {
  let stopped = false;
  let stopReject: ((err: Error) => void) | undefined;
  let decisionPromise: Promise<T> | undefined;
  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    unregister();
    signal?.removeEventListener("abort", stop);
    server.stop();
    stopReject?.(createStoppedError());
    stopReject = undefined;
  };
  const unregister = registerSessionStop(stop);
  if (signal?.aborted === true) {
    // An already-cancelled tool must never open a tab: stop before launch.
    stop();
  } else {
    signal?.addEventListener("abort", stop, { once: true });
    // Fire-and-forget so the caller's turn is not blocked on a browser launch.
    // Nothing may escape: an unhandled rejection here (a launcher that failed,
    // or a `ctx` invalidated by a session replacement while the browser was
    // opening) is an uncaught error that kills the whole pi process.
    void announceServer(server.url, ctx);
  }

  return {
    url: server.url,
    waitForDecision: async () => {
      if (decisionPromise) {
        return await decisionPromise;
      }
      if (stopped) {
        return await Promise.reject(createStoppedError());
      }
      decisionPromise = (async () => {
        const stoppedPromise = fromCallback<never>((_, reject) => {
          stopReject = reject;
        });
        try {
          const result = await Promise.race([waitForResult(), stoppedPromise]);
          stopReject = undefined;
          await delay(1500);
          return result;
        } finally {
          stop();
        }
      })();
      return await decisionPromise;
    },
    stop,
    ...(server.hostControl ? { hostControl: server.hostControl } : {}),
  };
};

export const startPlanReviewBrowserSession = async (
  ctx: ExtensionContext,
  planContent: string,
  signal?: AbortSignal,
  options: { sessionBridge?: SessionBridge; planRevisions?: boolean } = {}
): Promise<PlanReviewBrowserSession> => {
  if (!ctx.hasUI) {
    throw new Error(
      "Plannotator browser review is unavailable in this session."
    );
  }
  const planHtmlContent = getPlanBrowserHtml();
  if (!planHtmlContent) {
    throw new Error(
      "Plannotator browser review is unavailable in this session."
    );
  }

  const server = await startServerWithSelfPreemption(
    async () =>
      await startPlanReviewServer({
        plan: planContent,
        htmlContent: planHtmlContent,
        origin: "pi",
        ...sharingOptions(),
        ...(options.sessionBridge === undefined
          ? {}
          : { sessionBridge: options.sessionBridge }),
        ...(options.planRevisions === undefined
          ? {}
          : { planRevisions: options.planRevisions }),
      })
  );

  const session = startBrowserDecisionSession(
    server,
    ctx,
    server.waitForDecision,
    signal
  );
  server.onDecision(() => {
    setTimeout(() => {
      session.stop();
    }, 1500);
  });

  return {
    ...session,
    reviewId: server.reviewId,
    onDecision: server.onDecision,
    updatePlan: server.updatePlan,
    closeKeepingDraft: server.closeKeepingDraft,
  };
};

export const openPlanReviewBrowser = async (
  ctx: ExtensionContext,
  planContent: string,
  signal?: AbortSignal
): Promise<PlanReviewDecision> => {
  const session = await startPlanReviewBrowserSession(ctx, planContent, signal);
  return await session.waitForDecision();
};

export const shouldUseLocalPrCheckout = (options: {
  useLocal?: boolean | undefined;
}): boolean => options.useLocal !== false;

export const openCodeReview = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions = {}
): Promise<CodeReviewDecision> => {
  const session = await startCodeReviewBrowserSession(ctx, options);
  return await session.waitForDecision();
};

export const startCodeReviewBrowserSession = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions = {}
): Promise<BrowserDecisionSession<CodeReviewDecision>> => {
  try {
    return await createCodeReviewBrowserSession(ctx, options);
  } finally {
    setCodeReviewProgress(ctx);
  }
};

type ReviewServerOptions = Parameters<typeof startReviewServer>[0];

/** What a code review shows, however it was obtained: the review server's own options. */
type ReviewSource = Pick<
  ReviewServerOptions,
  | "rawPatch"
  | "gitRef"
  | "error"
  | "diffType"
  | "gitContext"
  | "initialBase"
  | "initialBaseExplicit"
  | "initialFingerprint"
  | "initialFileIdentities"
  | "prMetadata"
  | "prPatchIncomplete"
  | "workspace"
  | "agentCwd"
  | "patchBacking"
  | "worktreePool"
  | "onCleanup"
>;

type PlatformPR = Awaited<ReturnType<typeof fetchPR>>;
type PRRef = Parameters<typeof fetchPR>[0];

const hasOpenStateFlags = (options: CodeReviewOptions): boolean =>
  options.openStateFromFlags === true &&
  (options.defaultBranch !== undefined || options.diffType !== undefined);

/** Validate `--base` / `--diff-type`; an invalid combination throws its message. */
const resolveOpenState = async (
  options: CodeReviewOptions,
  session: {
    isPRMode: boolean;
    isWorkspace: boolean;
    providerId?: Exclude<VcsSelection, "auto">;
    baseResolves?: boolean;
  }
) => {
  const { resolveReviewOpenState } =
    await import("./generated/review-open-state.ts");
  const openState = resolveReviewOpenState({
    parsed: {
      ...(options.defaultBranch === undefined
        ? {}
        : { base: options.defaultBranch }),
      ...(options.diffType === undefined ? {} : { diffType: options.diffType }),
    },
    ...session,
    resolvedDefaultDiffType: resolveDefaultDiffType(loadConfig()),
  });
  if (hasText(openState.error)) {
    throw new Error(openState.error);
  }
  return openState;
};

const requirePlatformAuth = async (prRef: PRRef): Promise<void> => {
  const cliName = getCliName(prRef);
  const cliUrl = getCliInstallUrl(prRef);
  try {
    await checkPRAuth(prRef);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    // REST-only platforms (Bitbucket) have no CLI to be missing; their auth
    // error already names the env vars and token scopes to set.
    if (cliName && (msg.includes("not found") || msg.includes("ENOENT"))) {
      throw new Error(
        `${getPlatformLabel(prRef)} CLI (${cliName}) is not installed. Install it from ${cliUrl}`,
        { cause: error }
      );
    }
    throw error;
  }
};

const removeFolder = (folder: string): void => {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Best effort: the folder is a temporary checkout.
  }
};

const hostOfRemote = (remoteUrl: string): string => {
  const sshHost = /^[^@]+@(?<host>[^:]+):/u.exec(remoteUrl)?.groups?.host;
  if (hasText(sshHost)) {
    return sshHost.toLowerCase();
  }
  try {
    return new URL(remoteUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** Same repository or not: `origin` must match both the PR's owner/repo AND its host. */
const isCheckoutOfPR = async (
  repoDir: string,
  prMetadata: PlatformPR["metadata"]
): Promise<boolean> => {
  try {
    const remoteResult = await reviewRuntime.runGit(
      ["remote", "get-url", "origin"],
      { cwd: repoDir }
    );
    if (remoteResult.exitCode !== 0) {
      return false;
    }
    const remoteUrl = remoteResult.stdout.trim();
    const currentRepo = parseRemoteUrl(remoteUrl);
    const prRepo = getDisplayRepo(prMetadata);
    return (
      hasText(currentRepo) &&
      currentRepo.toLowerCase() === prRepo.toLowerCase() &&
      hostOfRemote(remoteUrl) === prMetadata.host.toLowerCase()
    );
  } catch {
    // Not in a git repo: the cross-repo path.
    return false;
  }
};

/** Everything the two checkout strategies share about one pull request. */
interface PRCheckout {
  ctx: ExtensionContext;
  prRef: PRRef;
  prMetadata: PlatformPR["metadata"];
  repoDir: string;
  localPath: string;
  headFetch: ReturnType<typeof getPRHeadFetchSpec>;
}

// GitHub/GitLab: the PR head ref on origin. Bitbucket: the source branch, from
// the fork's URL when the PR comes from one. A fork URL fetch must never stop
// to prompt for credentials.
const fetchPRHead = async (
  { headFetch }: PRCheckout,
  args: string[],
  cwd: string
): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
  if (!hasText(headFetch.remote)) {
    return await reviewRuntime.runGit(args, { cwd });
  }
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return {
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    exitCode: r.status ?? 1,
  };
};

/** Same repository: a fast worktree of the caller's own checkout. */
const checkOutWorktree = async (checkout: PRCheckout): Promise<void> => {
  const { ctx, prRef, prMetadata, repoDir, localPath, headFetch } = checkout;
  setCodeReviewProgress(
    ctx,
    `Preparing local ${getMRLabel(prRef)} checkout...`
  );
  await fetchRef(reviewRuntime, prMetadata.baseBranch, { cwd: repoDir });
  await ensureObjectAvailable(reviewRuntime, prMetadata.baseSha, {
    cwd: repoDir,
  });
  if (hasText(headFetch.remote)) {
    const res = await fetchPRHead(
      checkout,
      ["fetch", headFetch.remote, "--", headFetch.ref],
      repoDir
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `git fetch ${headFetch.remote} ${headFetch.ref} failed: ${res.stderr.trim()}`
      );
    }
  } else {
    await fetchRef(reviewRuntime, headFetch.ref, { cwd: repoDir });
  }

  await createWorktree(reviewRuntime, {
    ref: "FETCH_HEAD",
    path: localPath,
    detach: true,
    cwd: repoDir,
  });
};

/** Another repository: a shallow clone, then the PR head. */
const checkOutClone = async (checkout: PRCheckout): Promise<void> => {
  const { ctx, prRef, prMetadata, localPath, headFetch } = checkout;
  const prRepo = getDisplayRepo(prMetadata);
  if (prRepo.startsWith("-")) {
    throw new Error(`Invalid repository identifier: ${prRepo}`);
  }
  // gh/glab repo clone doesn't accept --hostname, so the clone
  // command carries GH_HOST/GITLAB_HOST env overrides instead.
  const cloneCommand = getPRCloneCommand(prMetadata, localPath);
  const [cloneCmd, ...cloneArgs] = cloneCommand.argv;
  if (!hasText(cloneCmd)) {
    throw new Error("Empty PR clone command");
  }

  setCodeReviewProgress(ctx, `Cloning ${prRepo}...`);
  const cloneResult = spawnSync(cloneCmd, cloneArgs, {
    encoding: "utf-8",
    ...(cloneCommand.env
      ? { env: { ...process.env, ...cloneCommand.env } }
      : {}),
  });
  if ((cloneResult.status ?? 1) !== 0) {
    throw new Error(
      `${cloneCmd === "git" ? "git clone" : `${cloneCmd} repo clone`} failed: ${(cloneResult.stderr ?? "").trim()}`
    );
  }

  setCodeReviewProgress(ctx, `Fetching ${getMRLabel(prRef)} branch...`);
  const fetchResult = await fetchPRHead(
    checkout,
    ["fetch", "--depth=200", headFetch.remote ?? "origin", headFetch.ref],
    localPath
  );
  if (fetchResult.exitCode !== 0) {
    throw new Error(
      `Failed to fetch PR head ref: ${fetchResult.stderr.trim()}`
    );
  }

  const checkoutResult = await reviewRuntime.runGit(
    ["checkout", "FETCH_HEAD"],
    { cwd: localPath }
  );
  if (checkoutResult.exitCode !== 0) {
    throw new Error(
      `git checkout FETCH_HEAD failed: ${checkoutResult.stderr.trim()}`
    );
  }

  // Best-effort: create base refs so agent diffs work
  const baseFetch = await reviewRuntime.runGit(
    ["fetch", "--depth=200", "origin", prMetadata.baseSha],
    { cwd: localPath }
  );
  if (baseFetch.exitCode !== 0) {
    ctx.ui.notify(
      "Failed to fetch the PR base commit; agent diffs may be inaccurate.",
      "warning"
    );
  }
  await reviewRuntime.runGit(
    ["branch", "--", prMetadata.baseBranch, prMetadata.baseSha],
    { cwd: localPath }
  );
  await reviewRuntime.runGit(
    [
      "update-ref",
      `refs/remotes/origin/${prMetadata.baseBranch}`,
      prMetadata.baseSha,
    ],
    { cwd: localPath }
  );
};

/** Validate inputs from the platform API to prevent git flag/path injection. */
const requireSafeBase = (prMetadata: PlatformPR["metadata"]): void => {
  if (
    prMetadata.baseBranch.includes("..") ||
    prMetadata.baseBranch.startsWith("-")
  ) {
    throw new Error(`Invalid base branch: ${prMetadata.baseBranch}`);
  }
  if (!/^[0-9a-f]{40,64}$/iu.test(prMetadata.baseSha)) {
    throw new Error(`Invalid base SHA: ${prMetadata.baseSha}`);
  }
};

const removePoolWorktrees = (pool: WorktreePool, repoDir: string): void => {
  try {
    for (const entry of pool.entries()) {
      spawnSync("git", ["worktree", "remove", "--force", entry.path], {
        cwd: repoDir,
      });
    }
  } catch {
    // Best effort: the process is exiting.
  }
};

/** The PR's code on disk, removed again when the review ends or the process exits. */
const createPRCheckout = async (
  checkout: PRCheckout,
  sessionDir: string
): Promise<Pick<ReviewSource, "agentCwd" | "worktreePool" | "onCleanup">> => {
  const { prMetadata, repoDir, localPath } = checkout;
  requireSafeBase(prMetadata);
  const isSameRepo = await isCheckoutOfPR(repoDir, prMetadata);
  await (isSameRepo ? checkOutWorktree(checkout) : checkOutClone(checkout));

  const worktreePool = createWorktreePool(
    { sessionDir, repoDir, isSameRepo },
    {
      path: localPath,
      prUrl: prMetadata.url,
      number: getPRNumber(prMetadata),
      ready: true,
    }
  );
  const removeAtExit = (): void => {
    if (isSameRepo) {
      removePoolWorktrees(worktreePool, repoDir);
    }
    removeFolder(sessionDir);
  };
  process.once("exit", removeAtExit);
  return {
    agentCwd: localPath,
    worktreePool,
    onCleanup: async () => {
      process.removeListener("exit", removeAtExit);
      if (isSameRepo) {
        await worktreePool.cleanup(reviewRuntime);
      }
      removeFolder(sessionDir);
    },
  };
};

/**
 * A local checkout for agent file access (--local is the default for PR
 * reviews). A failure falls back to the remote diff with a warning.
 */
const tryPRCheckout = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions,
  prRef: PRRef,
  prMetadata: PlatformPR["metadata"]
): Promise<Pick<ReviewSource, "agentCwd" | "worktreePool" | "onCleanup">> => {
  let sessionDir: string | undefined;
  try {
    const identifier = `${getDisplayRepo(prMetadata).replaceAll("/", "-")}-${getPRNumber(prMetadata)}`;
    const suffix = Math.random().toString(36).slice(2, 8);
    sessionDir = path.join(
      realpathSync(tmpdir()),
      `plannotator-pr-${identifier}-${suffix}`
    );
    const local = await createPRCheckout(
      {
        ctx,
        prRef,
        prMetadata,
        repoDir: options.cwd ?? ctx.cwd,
        localPath: path.join(
          sessionDir,
          "pool",
          `pr-${getPRNumber(prMetadata)}`
        ),
        headFetch: getPRHeadFetchSpec(prMetadata),
      },
      sessionDir
    );
    setCodeReviewProgress(ctx, "Starting code review...");
    return local;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(
      `Local checkout failed; using the remote diff instead: ${detail}`,
      "warning"
    );
    setCodeReviewProgress(ctx, "Starting code review from remote diff...");
    if (hasText(sessionDir)) {
      removeFolder(sessionDir);
    }
    return {};
  }
};

const loadPRSource = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions,
  prUrl: string
): Promise<ReviewSource> => {
  // The base comes from the pull request — the open-state flags always
  // error here, before any auth check or platform fetch.
  if (hasOpenStateFlags(options)) {
    await resolveOpenState(options, { isPRMode: true, isWorkspace: false });
  }
  const prRef = parsePRUrl(prUrl);
  if (!prRef) {
    throw new Error(
      `Invalid PR/MR URL: ${prUrl}\n` +
        "Supported formats:\n" +
        "  GitHub: https://github.com/owner/repo/pull/123\n" +
        "  GitLab: https://gitlab.com/group/project/-/merge_requests/42\n" +
        "  Bitbucket Cloud: https://bitbucket.org/workspace/repo/pull-requests/7"
    );
  }
  await requirePlatformAuth(prRef);

  setCodeReviewProgress(
    ctx,
    `Fetching ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)} from ${getDisplayRepo(prRef)}...`
  );
  const pr = await fetchPR(prRef);
  return {
    rawPatch: pr.rawPatch,
    gitRef: `${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`,
    prMetadata: pr.metadata,
    prPatchIncomplete: pr.patchIncomplete ?? false,
    ...(shouldUseLocalPrCheckout(options)
      ? await tryPRCheckout(ctx, options, prRef, pr.metadata)
      : {}),
  };
};

/** Whether a user-typed `--base` names a commit in this Git repository. */
const baseNamesCommit = async (base: string, cwd: string): Promise<boolean> => {
  // --end-of-options blocks flag injection through hostile refs;
  // the probe is what keeps a typo'd base from producing a
  // confidently-mislabelled merge-base→HEAD diff.
  const probe = await reviewRuntime.runGit(
    [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${base}^{commit}`,
    ],
    { cwd }
  );
  return probe.exitCode === 0;
};

/**
 * The base and diff type to open on. Flag-sourced ones are validated strictly
 * before any diff work (promotion included); programmatic callers keep the
 * verbatim pass-through.
 */
const requestedOpenState = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions,
  cwd: string,
  providerId: Exclude<VcsSelection, "auto"> | undefined
): Promise<{
  requestedBase?: string | undefined;
  requestedDiffType?: DiffType | undefined;
}> => {
  if (!hasOpenStateFlags(options)) {
    return {
      requestedBase: options.defaultBranch,
      requestedDiffType: options.diffType,
    };
  }
  const openState = await resolveOpenState(options, {
    isPRMode: false,
    isWorkspace: false,
    ...(providerId === undefined ? {} : { providerId }),
    ...(options.defaultBranch !== undefined && providerId === "git"
      ? { baseResolves: await baseNamesCommit(options.defaultBranch, cwd) }
      : {}),
  });
  for (const notice of openState.notices) {
    ctx.ui.notify(notice, "info");
  }
  return openState;
};

const loadWorkspaceSource = async (
  options: CodeReviewOptions,
  cwd: string
): Promise<ReviewSource> => {
  if (hasOpenStateFlags(options)) {
    await resolveOpenState(options, { isPRMode: false, isWorkspace: true });
  }
  const config = loadConfig();
  const workspace = await buildLocalWorkspaceReview(cwd, {
    ...(options.diffType === undefined
      ? {}
      : { requestedDiffType: options.diffType }),
    configuredDiffType: resolveDefaultDiffType(config),
    hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
  });
  if (workspace.repos.length === 0) {
    throw new Error(
      "Not in a VCS repo and no nested Git/JJ/GitButler repositories were found."
    );
  }
  return {
    rawPatch: workspace.rawPatch,
    gitRef: workspace.gitRef,
    ...(workspace.error === undefined ? {} : { error: workspace.error }),
    diffType: workspace.diffType,
    workspace,
    agentCwd: workspace.root,
  };
};

const PROVIDER_IDS = ["git", "gitbutler", "jj", "p4"] as const;

const loadLocalChanges = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions
): Promise<ReviewSource> => {
  let cwd = options.cwd ?? ctx.cwd;
  const config = loadConfig();
  const managedVcs = await detectManagedVcs(cwd, options.vcsType);
  if (options.includeReviewDirectory === true) {
    cwd = (await managedVcs?.getRoot?.(cwd)) ?? cwd;
  }
  const forcedVcs = options.vcsType !== undefined && options.vcsType !== "auto";
  if (!managedVcs && !forcedVcs) {
    return await loadWorkspaceSource(options, cwd);
  }

  const selected = managedVcs?.id ?? options.vcsType;
  const { requestedBase, requestedDiffType } = await requestedOpenState(
    ctx,
    options,
    cwd,
    PROVIDER_IDS.find((id) => id === selected)
  );
  const result = await prepareLocalReviewDiff({
    cwd,
    vcsType: options.vcsType,
    requestedDiffType,
    requestedBase,
    configuredDiffType: resolveDefaultDiffType(config),
    hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
  });
  return {
    rawPatch: result.rawPatch,
    gitRef: result.gitRef,
    diffType: result.diffType,
    gitContext: result.gitContext,
    ...(result.error === undefined ? {} : { error: result.error }),
    ...(result.fingerprint === undefined
      ? {}
      : { initialFingerprint: result.fingerprint }),
    ...(result.fileIdentities === undefined
      ? {}
      : { initialFileIdentities: result.fileIdentities }),
    // Remember which base the initial diff was computed against so the server
    // shows it. Only matters when the caller overrode the detected default;
    // otherwise it matches the context already.
    initialBase: result.base,
    // A flag-sourced base is a user-picked base: canonicalization off,
    // startup upgrade suppressed (server-side explicit bit).
    initialBaseExplicit:
      hasOpenStateFlags(options) && requestedBase !== undefined,
  };
};

/**
 * Caller-supplied unified diff, reviewed without any repository: the
 * server serves rawPatch as-is, workspace undefined, gitContext undefined,
 * diffType "static-patch" — identical to the direct CLI's --patch-file
 * path. No refresh: there is no live tree to recompute against; the
 * initial patch is the session's whole content.
 */
const loadPatchFile = async (
  patchFile: string,
  cwd: string
): Promise<ReviewSource> => {
  // `-` means stdin, which only the direct CLI has: this host reaches the
  // review through an extension event with no stdin of its own, so refuse
  // rather than reading a file literally named "-".
  if (patchFile === "-") {
    throw new Error(
      "--patch-file - (stdin) is not available here; pass a file path instead"
    );
  }
  const rawPatch = readFileSync(path.resolve(cwd, patchFile), "utf-8");
  if (!rawPatch.trim()) {
    throw new Error(
      "Static patch review requires non-empty unified-diff content."
    );
  }
  const patchBacking = await resolvePatchBacking(reviewRuntime, rawPatch, cwd);
  return {
    rawPatch,
    gitRef: patchFile,
    diffType: "static-patch",
    ...(patchBacking === undefined ? {} : { patchBacking }),
  };
};

const loadReviewSource = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions
): Promise<ReviewSource> => {
  if (hasText(options.prUrl) && /^https?:\/\//u.test(options.prUrl)) {
    return await loadPRSource(ctx, options, options.prUrl);
  }
  if (options.patchFile === undefined) {
    return await loadLocalChanges(ctx, options);
  }
  return await loadPatchFile(options.patchFile, options.cwd ?? ctx.cwd);
};

const createCodeReviewBrowserSession = async (
  ctx: ExtensionContext,
  options: CodeReviewOptions
): Promise<BrowserDecisionSession<CodeReviewDecision>> => {
  if (!ctx.hasUI) {
    throw new Error(
      "Plannotator code review browser is unavailable in this session."
    );
  }
  const reviewHtmlContent = getReviewBrowserHtml();
  if (!reviewHtmlContent) {
    throw new Error(
      "Plannotator code review browser is unavailable in this session."
    );
  }

  const source = await loadReviewSource(ctx, options);
  const server = await startServerWithSelfPreemption(
    async () =>
      await startReviewServer({
        initialBaseExplicit: false,
        prPatchIncomplete: false,
        ...source,
        ...(options.sessionBridge === undefined
          ? {}
          : { sessionBridge: options.sessionBridge }),
        origin: "pi",
        project: detectProjectName(
          options.includeReviewDirectory === true
            ? (source.gitContext?.cwd ?? source.workspace?.root ?? options.cwd)
            : options.cwd
        ),
        ...(options.includeReviewDirectory === undefined
          ? {}
          : { includeReviewDirectory: options.includeReviewDirectory }),
        openStatePinned: hasOpenStateFlags(options),
        ...(options.gitRemoteCheck === undefined
          ? {}
          : { gitRemoteCheck: options.gitRemoteCheck }),
        htmlContent: reviewHtmlContent,
        ...sharingOptions(),
        // Pi's review consumer (index.ts) sends approve-time feedback after the
        // approved prompt, so the advert is unconditional — same shape as the
        // annotate session's advert below (spec §6.4).
        approvalNotesSupported: true,
      })
  );

  return startBrowserDecisionSession(server, ctx, server.waitForDecision);
};

export const openMarkdownAnnotation = async (
  ctx: ExtensionContext,
  filePath: string,
  markdown: string,
  mode: AnnotateMode,
  folderPath?: string,
  sourceInfo?: string,
  sourceConverted?: boolean,
  gate?: boolean
): Promise<AnnotateDecision> => {
  const session = await startMarkdownAnnotationSession(
    ctx,
    filePath,
    markdown,
    mode,
    folderPath,
    sourceInfo,
    sourceConverted,
    gate
  );
  return await session.waitForDecision();
};

export const startMarkdownAnnotationSession = async (
  ctx: ExtensionContext,
  filePath: string,
  markdown: string,
  mode: AnnotateMode,
  folderPath?: string,
  sourceInfo?: string,
  sourceConverted?: boolean,
  gate?: boolean,
  rawHtml?: string,
  renderHtml?: boolean,
  convertHtml?: boolean,
  recentMessages?: { messageId: string; text: string; timestamp?: string }[],
  /** Live app session (mode "annotate-app"): the loopback dev-server URL to
   * proxy. The bridge sources are loaded here from the vendored
   * bridge-script module, mirroring how the Bun CLI supplies them. */
  liveTargetUrl?: string,
  /** "Ask this session": the bridge to the Pi session that opened this annotation. */
  sessionBridge?: SessionBridge,
  /** Several files reviewed as one (mode "annotate-bundle"), in review order. */
  bundleFiles?: AnnotateBundleFile[]
): Promise<BrowserDecisionSession<AnnotateDecision>> => {
  if (!ctx.hasUI) {
    throw new Error(
      "Plannotator annotation browser is unavailable in this session."
    );
  }
  const planHtmlContent = getPlanBrowserHtml();
  if (!planHtmlContent) {
    throw new Error(
      "Plannotator annotation browser is unavailable in this session."
    );
  }

  // Live sessions serve the page through the proxy; the bridge constants are
  // lazy-imported so plain annotate sessions never pay for the ~large
  // string module.
  let liveApp:
    | {
        targetUrl: string;
        bridgeScript: string;
        bridgeBootstrap: string;
        annotationCss: string;
      }
    | undefined;
  if (mode === "annotate-app" && hasText(liveTargetUrl)) {
    const bridge = await import("./generated/bridge-script.ts");
    liveApp = {
      targetUrl: liveTargetUrl,
      bridgeScript: bridge.BRIDGE_SCRIPT,
      bridgeBootstrap: bridge.LIVE_BRIDGE_BOOTSTRAP,
      annotationCss: bridge.ANNOTATION_HIGHLIGHT_CSS,
    };
  }

  let resolvedMarkdown = markdown;
  if (renderHtml !== true && !resolvedMarkdown.trim() && existsSync(filePath)) {
    try {
      const fileStat = statSync(filePath);
      if (!fileStat.isDirectory()) {
        resolvedMarkdown = readFileSync(filePath, "utf-8");
      }
    } catch {
      // fall back to provided markdown
    }
  }

  const server = await startServerWithSelfPreemption(
    async () =>
      await startAnnotateServer({
        ...(sessionBridge === undefined ? {} : { sessionBridge }),
        markdown: resolvedMarkdown,
        filePath,
        origin: "pi",
        mode,
        ...(liveApp === undefined ? {} : { liveApp }),
        ...(folderPath === undefined ? {} : { folderPath }),
        ...(bundleFiles === undefined ? {} : { bundleFiles }),
        ...(recentMessages === undefined ? {} : { recentMessages }),
        ...(sourceInfo === undefined ? {} : { sourceInfo }),
        ...(sourceConverted === undefined ? {} : { sourceConverted }),
        ...(gate === undefined ? {} : { gate }),
        approvalNotesSupported: true,
        clientLeaseSupported: gate === true && !isRemoteSession(),
        ...(rawHtml === undefined ? {} : { rawHtml }),
        ...(renderHtml === undefined ? {} : { renderHtml }),
        ...(convertHtml === undefined ? {} : { convertHtml }),
        htmlContent: planHtmlContent,
        ...sharingOptions(),
        agentCwd: ctx.cwd,
        project: detectProjectName(),
      })
  );

  return startBrowserDecisionSession(server, ctx, server.waitForDecision);
};

export const openLastMessageAnnotation = async (
  ctx: ExtensionContext,
  lastText: string,
  gate?: boolean,
  recentMessages?: { messageId: string; text: string; timestamp?: string }[]
): Promise<AnnotateDecision> => {
  const session = await startLastMessageAnnotationSession(
    ctx,
    lastText,
    gate,
    recentMessages
  );
  return await session.waitForDecision();
};

export const startLastMessageAnnotationSession = async (
  ctx: ExtensionContext,
  lastText: string,
  gate?: boolean,
  recentMessages?: { messageId: string; text: string; timestamp?: string }[],
  sessionBridge?: SessionBridge
): Promise<BrowserDecisionSession<AnnotateDecision>> =>
  await startMarkdownAnnotationSession(
    ctx,
    "last-message",
    lastText,
    "annotate-last",
    undefined,
    undefined,
    undefined,
    gate,
    undefined,
    undefined,
    undefined,
    recentMessages,
    undefined,
    sessionBridge
  );

export const openArchiveBrowserAction = async (
  ctx: ExtensionContext,
  customPlanPath?: string
): Promise<{ opened: boolean }> => {
  if (!ctx.hasUI) {
    throw new Error(
      "Plannotator archive browser is unavailable in this session."
    );
  }
  const planHtmlContent = getPlanBrowserHtml();
  if (!planHtmlContent) {
    throw new Error(
      "Plannotator archive browser is unavailable in this session."
    );
  }

  const server = await startServerWithSelfPreemption(
    async () =>
      await startPlanReviewServer({
        plan: "",
        htmlContent: planHtmlContent,
        origin: "pi",
        mode: "archive",
        ...(customPlanPath === undefined ? {} : { customPlanPath }),
        ...sharingOptions(),
      })
  );

  return await openBrowserAndWait(server, ctx, async () => {
    if (server.waitForDone) {
      await server.waitForDone();
    }
    return { opened: true };
  });
};
