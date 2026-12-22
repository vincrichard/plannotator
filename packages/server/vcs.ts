import {
  createGitButlerProvider,
  createGitProvider,
  createJjProvider,
  createVcsApi,
} from "@plannotator/shared/vcs-core";
import type {
  DiffType,
  GitDiffOptions,
  VcsProvider,
} from "@plannotator/shared/vcs-core";

import { runtime as gitRuntime } from "./git";
import { runtime as gitButlerRuntime } from "./gitbutler";
import { runtime as jjRuntime } from "./jj";
import {
  detectP4Workspace,
  getP4Context,
  getP4FileContentsForDiff,
  runP4Diff,
} from "./p4";

const p4Provider: VcsProvider = {
  id: "p4",

  async detect(cwd?: string): Promise<boolean> {
    return (await detectP4Workspace(cwd)) !== null;
  },

  ownsDiffType(diffType: string): boolean {
    return diffType === "p4-default" || diffType.startsWith("p4-changelist:");
  },

  getContext: getP4Context,

  async runDiff(
    diffType: DiffType,
    _defaultBranch: string,
    cwd?: string,
    _options?: GitDiffOptions
  ) {
    return await runP4Diff(diffType, cwd);
  },

  async getFileContents(diffType, _defaultBranch, filePath, _oldPath?, cwd?) {
    return await getP4FileContentsForDiff(diffType, filePath, cwd);
  },
};

const api = createVcsApi([
  createJjProvider(jjRuntime, gitRuntime),
  createGitButlerProvider(gitButlerRuntime),
  createGitProvider(gitRuntime),
  p4Provider,
]);

export const detectVcs = api.detectVcs.bind(api);
export const detectManagedVcs = api.detectManagedVcs.bind(api);
export const vcsOwnsDiffType = api.vcsOwnsDiffType.bind(api);
export const getVcsContext = api.getVcsContext.bind(api);
export const detectRemoteDefaultCompareTarget =
  api.detectRemoteDefaultCompareTarget.bind(api);
export const prepareLocalReviewDiff = api.prepareLocalReviewDiff.bind(api);
export const runVcsDiff = api.runVcsDiff.bind(api);
export const getVcsFileContentsForDiff =
  api.getVcsFileContentsForDiff.bind(api);
export const getVcsFileBytesForDiff = api.getVcsFileBytesForDiff.bind(api);
export const getVcsDiffFingerprint = api.getVcsDiffFingerprint.bind(api);
export const canStageFiles = api.canStageFiles.bind(api);
export const stageFile = api.stageFile.bind(api);
export const unstageFile = api.unstageFile.bind(api);
export const resolveVcsCwd = api.resolveVcsCwd.bind(api);
export const vcsSupportsSnapshot = api.vcsSupportsSnapshot.bind(api);
export const materializeVcsSnapshot = api.materializeVcsSnapshot.bind(api);

export {
  resolveAvailableDiffType,
  resolveInitialDiffType,
} from "@plannotator/shared/vcs-core";
export { runtime as gitRuntime } from "./git";

export type {
  DiffOption,
  DiffType,
  GitContext,
  GitDiffOptions,
  VcsProvider,
  VcsSelection,
  WorktreeInfo,
} from "@plannotator/shared/vcs-core";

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
} from "@plannotator/shared/vcs-core";
