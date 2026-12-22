/**
 * PR/MR provider for Bun runtimes
 *
 * Thin wrapper around shared pr-provider.ts, same pattern as git.ts.
 * Pre-binds a Bun-based runtime so consumers get a clean API.
 */

import {
  checkAuth as checkAuthCore,
  getUser as getUserCore,
  fetchPR as fetchPRCore,
  fetchPRContext as fetchPRContextCore,
  fetchPRFileContent as fetchPRFileContentCore,
  fetchPRFileBytes as fetchPRFileBytesCore,
  submitPRReview as submitPRReviewCore,
  fetchPRViewedFiles as fetchPRViewedFilesCore,
  markPRFilesViewed as markPRFilesViewedCore,
  fetchPRStack as fetchPRStackCore,
  fetchPRList as fetchPRListCore,
} from "@plannotator/shared/pr-provider";
import type {
  PRRef,
  PRMetadata,
  PRContext,
  PRRuntime,
  PRReviewFileComment,
  PRReviewFileLevelComment,
  PRReviewAction,
  PRReviewSubmissionResult,
  PRStackTree,
  PRListItem,
} from "@plannotator/shared/pr-types";

export type {
  PRRef,
  PRMetadata,
  PRContext,
  PRReviewFileComment,
  PRReviewFileLevelComment,
  PRReviewSubmissionResult,
  PRStackTree,
  PRListItem,
} from "@plannotator/shared/pr-types";
export {
  prRefFromMetadata,
  isSameProject,
  getPlatformLabel,
  getMRLabel,
  getMRNumberLabel,
  getDisplayRepo,
  getCliName,
  getCliInstallUrl,
  getPRNumber,
  getPRPlatformCapabilities,
  getPRHeadFetchSpec,
  getPRCloneCommand,
} from "@plannotator/shared/pr-types";
export type { GithubPRMetadata } from "@plannotator/shared/pr-types";

const runtime: PRRuntime = {
  async runCommand(cmd, args) {
    const proc = Bun.spawn([cmd, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    return { stdout, stderr, exitCode };
  },

  async runCommandWithInput(cmd, args, input) {
    const proc = Bun.spawn([cmd, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "pipe",
    });

    void proc.stdin.write(input);
    void proc.stdin.end();

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    return { stdout, stderr, exitCode };
  },
};

/** The Bun command runner, exported for non-PR CLI consumers (commit avatars). */
export const prCommandRuntime: PRRuntime = runtime;

export {
  parsePRUrl,
  parseFileLevelComments,
  parsePRReviewAction,
} from "@plannotator/shared/pr-types";

export const checkPRAuth = async (ref: PRRef): Promise<void> => {
  await checkAuthCore(runtime, ref);
};

export const getPRUser = async (ref: PRRef): Promise<string | null> =>
  await getUserCore(runtime, ref);

export const fetchPR = async (
  ref: PRRef
): Promise<{
  metadata: PRMetadata;
  rawPatch: string;
  patchIncomplete?: boolean;
}> => await fetchPRCore(runtime, ref);

export const fetchPRContext = async (ref: PRRef): Promise<PRContext> =>
  await fetchPRContextCore(runtime, ref);

export const fetchPRFileContent = async (
  ref: PRRef,
  sha: string,
  filePath: string
): Promise<string | null> =>
  await fetchPRFileContentCore(runtime, ref, sha, filePath);

export const fetchPRFileBytes = async (
  ref: PRRef,
  sha: string,
  filePath: string,
  maxBytes: number
) => await fetchPRFileBytesCore(runtime, ref, sha, filePath, maxBytes);

/** Submit a review through the Bun command runtime. */
export const submitPRReview = async (
  ref: PRRef,
  headSha: string,
  action: PRReviewAction,
  body: string,
  fileComments: PRReviewFileComment[],
  fileLevelComments: PRReviewFileLevelComment[] = []
): Promise<PRReviewSubmissionResult> =>
  await submitPRReviewCore(
    runtime,
    ref,
    headSha,
    action,
    body,
    fileComments,
    fileLevelComments
  );

export const fetchPRViewedFiles = async (
  ref: PRRef
): Promise<Record<string, boolean>> =>
  await fetchPRViewedFilesCore(runtime, ref);

export const markPRFilesViewed = async (
  ref: PRRef,
  prNodeId: string,
  filePaths: string[],
  viewed: boolean
): Promise<void> => {
  await markPRFilesViewedCore(runtime, ref, prNodeId, filePaths, viewed);
};

export const fetchPRStack = async (
  ref: PRRef,
  metadata: PRMetadata
): Promise<PRStackTree | null> =>
  await fetchPRStackCore(runtime, ref, metadata);

export const fetchPRList = async (ref: PRRef): Promise<PRListItem[]> =>
  await fetchPRListCore(runtime, ref);
