/**
 * Server-only PR/MR dispatch.
 *
 * Each platform is one `PRProvider` implementation (pr-github.ts,
 * pr-gitlab.ts, pr-bitbucket.ts) registered in `PROVIDERS`; the exported
 * functions look the provider up from `PRRef.platform` and delegate. Optional
 * provider methods are capabilities: a platform that omits one gets the
 * documented neutral answer (no viewed state, no stack, empty PR list), and
 * the UI hides the feature through `getPRPlatformCapabilities` (pr-types.ts).
 *
 * These implementations may use Node built-ins (fs, os, path) for things
 * like persisting failed comments — they must never be imported
 * from browser code.
 *
 * Pure types and label helpers live in pr-types.ts, which is
 * browser-safe.
 */

import {
  checkBbAuth,
  getBbUser,
  fetchBbPR,
  fetchBbPRContext,
  fetchBbFileContent,
  fetchBbFileBytes,
  submitBbPRReview,
  fetchBbPRList,
} from "./pr-bitbucket";
import {
  checkGhAuth,
  getGhUser,
  fetchGhPR,
  fetchGhPRContext,
  fetchGhPRFileContent,
  fetchGhPRFileBytes,
  submitGhPRReview,
  foldFileLevelComments,
  fetchGhPRViewedFiles,
  markGhFilesViewed,
  fetchGhPRStack,
  fetchGhPRList,
} from "./pr-github";
import {
  checkGlAuth,
  getGlUser,
  fetchGlMR,
  fetchGlMRContext,
  fetchGlFileContent,
  fetchGlFileBytes,
  submitGlMRReview,
} from "./pr-gitlab";
import type {
  BitbucketPRRef,
  GithubPRRef,
  GitlabMRRef,
  PRFileBytesResult,
  PRRuntime,
  PRRef,
  PRMetadata,
  PRContext,
  PRReviewFileComment,
  PRReviewFileLevelComment,
  PRReviewAction,
  PRReviewSubmissionResult,
  PRStackTree,
  PRListItem,
} from "./pr-types";

// Re-export the browser-safe surface so server callers can keep using
// pr-provider as a single facade. Browser code imports from pr-types
// directly to avoid pulling pr-github / pr-gitlab into the client bundle.
export * from "./pr-types";

// --- Provider contract ---

/** One PR platform's server implementation. */
export interface PRProvider<R extends PRRef = PRRef> {
  checkAuth: (runtime: PRRuntime, ref: R) => Promise<void>;
  getUser: (runtime: PRRuntime, ref: R) => Promise<string | null>;
  fetchPR: (
    runtime: PRRuntime,
    ref: R
  ) => Promise<{
    metadata: PRMetadata;
    rawPatch: string;
    patchIncomplete?: boolean;
  }>;
  fetchContext: (runtime: PRRuntime, ref: R) => Promise<PRContext>;
  fetchFileContent: (
    runtime: PRRuntime,
    ref: R,
    sha: string,
    filePath: string
  ) => Promise<string | null>;
  fetchFileBytes: (
    runtime: PRRuntime,
    ref: R,
    sha: string,
    filePath: string,
    maxBytes: number
  ) => Promise<PRFileBytesResult>;
  submitReview: (
    runtime: PRRuntime,
    ref: R,
    headSha: string,
    action: PRReviewAction,
    body: string,
    fileComments: PRReviewFileComment[],
    fileLevelComments: PRReviewFileLevelComment[]
  ) => Promise<PRReviewSubmissionResult>;
  /** Server-side per-file viewed state. Absent: no viewed sync. */
  fetchViewedFiles?: (
    runtime: PRRuntime,
    ref: R
  ) => Promise<Record<string, boolean>>;
  markFilesViewed?: (
    runtime: PRRuntime,
    ref: R,
    prNodeId: string,
    filePaths: string[],
    viewed: boolean
  ) => Promise<void>;
  /** Stack discovery. Absent: the client falls back to a branch-inferred stack. */
  fetchStack?: (
    runtime: PRRuntime,
    ref: R,
    metadata: PRMetadata
  ) => Promise<PRStackTree | null>;
  /** Recent PRs for the switcher. Absent: an empty list. */
  fetchList?: (runtime: PRRuntime, ref: R) => Promise<PRListItem[]>;
}

const githubProvider: PRProvider<GithubPRRef> = {
  checkAuth: async (runtime, ref) => {
    await checkGhAuth(runtime, ref.host);
  },
  getUser: async (runtime, ref) => await getGhUser(runtime, ref.host),
  fetchPR: fetchGhPR,
  fetchContext: fetchGhPRContext,
  fetchFileContent: fetchGhPRFileContent,
  fetchFileBytes: fetchGhPRFileBytes,
  submitReview: submitGhPRReview,
  fetchViewedFiles: fetchGhPRViewedFiles,
  markFilesViewed: markGhFilesViewed,
  fetchStack: fetchGhPRStack,
  fetchList: fetchGhPRList,
};

const gitlabProvider: PRProvider<GitlabMRRef> = {
  checkAuth: async (runtime, ref) => {
    await checkGlAuth(runtime, ref.host);
  },
  getUser: async (runtime, ref) => await getGlUser(runtime, ref.host),
  fetchPR: fetchGlMR,
  fetchContext: fetchGlMRContext,
  fetchFileContent: fetchGlFileContent,
  fetchFileBytes: fetchGlFileBytes,
  // GitLab has no file-level discussion: file comments ride the body (#1599).
  submitReview: async (
    runtime,
    ref,
    headSha,
    action,
    body,
    fileComments,
    fileLevelComments
  ) =>
    await submitGlMRReview(
      runtime,
      ref,
      headSha,
      action,
      foldFileLevelComments(body, fileLevelComments),
      fileComments
    ),
};

const bitbucketProvider: PRProvider<BitbucketPRRef> = {
  checkAuth: async (runtime) => {
    await checkBbAuth(runtime);
  },
  getUser: async (runtime) => await getBbUser(runtime),
  fetchPR: fetchBbPR,
  fetchContext: fetchBbPRContext,
  fetchFileContent: fetchBbFileContent,
  fetchFileBytes: fetchBbFileBytes,
  // File comments fold into the body like GitLab (see the capability note).
  submitReview: async (
    runtime,
    ref,
    headSha,
    action,
    body,
    fileComments,
    fileLevelComments
  ) =>
    await submitBbPRReview(
      runtime,
      ref,
      headSha,
      action,
      foldFileLevelComments(body, fileLevelComments),
      fileComments
    ),
  fetchList: fetchBbPRList,
};

/** Hands `visit` the ref with the provider of its own platform. */
const withProvider = async <T>(
  ref: PRRef,
  visit: <R extends PRRef>(provider: PRProvider<R>, own: R) => Promise<T>
): Promise<T> => {
  if (ref.platform === "github") {
    return await visit(githubProvider, ref);
  }
  return ref.platform === "gitlab"
    ? await visit(gitlabProvider, ref)
    : await visit(bitbucketProvider, ref);
};

// --- Dispatch Functions ---

export const checkAuth = async (
  runtime: PRRuntime,
  ref: PRRef
): Promise<void> => {
  await withProvider(ref, async (provider, own) => {
    await provider.checkAuth(runtime, own);
  });
};

export const getUser = async (
  runtime: PRRuntime,
  ref: PRRef
): Promise<string | null> =>
  await withProvider(
    ref,
    async (provider, own) => await provider.getUser(runtime, own)
  );

export const fetchPR = async (
  runtime: PRRuntime,
  ref: PRRef
): Promise<{
  metadata: PRMetadata;
  rawPatch: string;
  patchIncomplete?: boolean;
}> =>
  await withProvider(
    ref,
    async (provider, own) => await provider.fetchPR(runtime, own)
  );

export const fetchPRContext = async (
  runtime: PRRuntime,
  ref: PRRef
): Promise<PRContext> =>
  await withProvider(
    ref,
    async (provider, own) => await provider.fetchContext(runtime, own)
  );

export const fetchPRFileContent = async (
  runtime: PRRuntime,
  ref: PRRef,
  sha: string,
  filePath: string
): Promise<string | null> =>
  await withProvider(
    ref,
    async (provider, own) =>
      await provider.fetchFileContent(runtime, own, sha, filePath)
  );

/** One file at one commit as raw bytes (image preview), capped at `maxBytes`. */
export const fetchPRFileBytes = async (
  runtime: PRRuntime,
  ref: PRRef,
  sha: string,
  filePath: string,
  maxBytes: number
): Promise<PRFileBytesResult> =>
  await withProvider(
    ref,
    async (provider, own) =>
      await provider.fetchFileBytes(runtime, own, sha, filePath, maxBytes)
  );

/** Submit a platform review and preserve any provider-specific partial result. */
export const submitPRReview = async (
  runtime: PRRuntime,
  ref: PRRef,
  headSha: string,
  action: PRReviewAction,
  body: string,
  fileComments: PRReviewFileComment[],
  fileLevelComments: PRReviewFileLevelComment[] = []
): Promise<PRReviewSubmissionResult> =>
  await withProvider(
    ref,
    async (provider, own) =>
      await provider.submitReview(
        runtime,
        own,
        headSha,
        action,
        body,
        fileComments,
        fileLevelComments
      )
  );

/**
 * Fetch per-file "viewed" state for a PR.
 * GitHub: returns { filePath: isViewed } map.
 * Platforms without server-side viewed state (GitLab, Bitbucket): {}.
 */
export const fetchPRViewedFiles = async (
  runtime: PRRuntime,
  ref: PRRef
): Promise<Record<string, boolean>> =>
  await withProvider(ref, async (provider, own) =>
    provider.fetchViewedFiles
      ? await provider.fetchViewedFiles(runtime, own)
      : {}
  );

/**
 * Mark or unmark files as viewed in a PR.
 * GitHub: fires markFileAsViewed / unmarkFileAsViewed GraphQL mutations.
 * Other platforms: no-op (no server-side viewed state API).
 */
export const markPRFilesViewed = async (
  runtime: PRRuntime,
  ref: PRRef,
  prNodeId: string,
  filePaths: string[],
  viewed: boolean
): Promise<void> => {
  await withProvider(ref, async (provider, own) => {
    await provider.markFilesViewed?.(runtime, own, prNodeId, filePaths, viewed);
  });
};

/**
 * Fetch the full stack tree for a stacked PR.
 * Walks up from the current PR to the default branch, resolving
 * PR numbers and titles for each intermediate branch.
 * Returns null if the PR is not stacked, the API call fails, or the
 * platform has no stack discovery.
 */
export const fetchPRStack = async (
  runtime: PRRuntime,
  ref: PRRef,
  metadata: PRMetadata
): Promise<PRStackTree | null> =>
  await withProvider(ref, async (provider, own) =>
    provider.fetchStack
      ? await provider.fetchStack(runtime, own, metadata)
      : null
  );

export const fetchPRList = async (
  runtime: PRRuntime,
  ref: PRRef
): Promise<PRListItem[]> =>
  await withProvider(ref, async (provider, own) =>
    provider.fetchList ? await provider.fetchList(runtime, own) : []
  );
