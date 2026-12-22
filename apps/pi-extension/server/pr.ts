/**
 * PR/MR provider for Node.js runtime.
 * Node.js PRRuntime + bound dispatch functions from shared pr-provider.
 */

import { spawn } from "node:child_process";

import { fromCallback } from "../generated/ai/types.ts";
import {
  checkAuth as checkAuthCore,
  fetchPRContext as fetchPRContextCore,
  fetchPR as fetchPRCore,
  fetchPRFileContent as fetchPRFileContentCore,
  fetchPRFileBytes as fetchPRFileBytesCore,
  fetchPRViewedFiles as fetchPRViewedFilesCore,
  fetchPRStack as fetchPRStackCore,
  fetchPRList as fetchPRListCore,
  getUser as getUserCore,
  markPRFilesViewed as markPRFilesViewedCore,
  submitPRReview as submitPRReviewCore,
} from "../generated/pr-provider.ts";
import type {
  PRMetadata,
  PRRef,
  PRReviewFileComment,
  PRReviewFileLevelComment,
  PRReviewAction,
  PRReviewSubmissionResult,
  PRRuntime,
  PRStackTree,
  PRListItem,
} from "../generated/pr-types.ts";

export {
  parsePRUrl,
  parseFileLevelComments,
  parsePRReviewAction,
} from "../generated/pr-types.ts";

const prRuntime: PRRuntime = {
  async runCommand(cmd, args) {
    return await fromCallback((resolve, reject) => {
      const proc = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      proc.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      proc.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      proc.on("error", reject);
      proc.on("close", (exitCode) => {
        resolve({ stdout, stderr, exitCode: exitCode ?? 1 });
      });
    });
  },
  async runCommandWithInput(cmd, args, input) {
    return await fromCallback((resolve, reject) => {
      const proc = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      proc.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      proc.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      proc.on("error", reject);
      proc.on("close", (exitCode) => {
        resolve({ stdout, stderr, exitCode: exitCode ?? 1 });
      });
      proc.stdin?.write(input);
      proc.stdin?.end();
    });
  },
};

/** The Node command runner, exported for non-PR CLI consumers (commit avatars). */
export const prCommandRuntime: PRRuntime = prRuntime;

export const checkPRAuth = async (ref: PRRef) => {
  await checkAuthCore(prRuntime, ref);
};
export const getPRUser = async (ref: PRRef) =>
  await getUserCore(prRuntime, ref);
export const fetchPR = async (ref: PRRef) => await fetchPRCore(prRuntime, ref);
export const fetchPRContext = async (ref: PRRef) =>
  await fetchPRContextCore(prRuntime, ref);
export const fetchPRFileContent = async (
  ref: PRRef,
  sha: string,
  filePath: string
) => await fetchPRFileContentCore(prRuntime, ref, sha, filePath);
export const fetchPRFileBytes = async (
  ref: PRRef,
  sha: string,
  filePath: string,
  maxBytes: number
) => await fetchPRFileBytesCore(prRuntime, ref, sha, filePath, maxBytes);
/** Submit a review through the Pi Node.js command runtime. */
export const submitPRReview = async (
  ref: PRRef,
  headSha: string,
  action: PRReviewAction,
  body: string,
  fileComments: PRReviewFileComment[],
  fileLevelComments: PRReviewFileLevelComment[] = []
): Promise<PRReviewSubmissionResult> =>
  await submitPRReviewCore(
    prRuntime,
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
  await fetchPRViewedFilesCore(prRuntime, ref);

export const markPRFilesViewed = async (
  ref: PRRef,
  prNodeId: string,
  filePaths: string[],
  viewed: boolean
): Promise<void> => {
  await markPRFilesViewedCore(prRuntime, ref, prNodeId, filePaths, viewed);
};

export const fetchPRStack = async (
  ref: PRRef,
  metadata: PRMetadata
): Promise<PRStackTree | null> =>
  await fetchPRStackCore(prRuntime, ref, metadata);

export const fetchPRList = async (ref: PRRef): Promise<PRListItem[]> =>
  await fetchPRListCore(prRuntime, ref);
