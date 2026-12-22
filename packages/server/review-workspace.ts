import { WorkspaceReviewSession } from "@plannotator/shared/review-workspace";
import type { WorkspaceReviewBuildOptions } from "@plannotator/shared/review-workspace";

import {
  canStageFiles,
  detectManagedVcs,
  getVcsContext,
  getVcsDiffFingerprint,
  getVcsFileContentsForDiff,
  getVcsFileBytesForDiff,
  runVcsDiff,
  stageFile,
  unstageFile,
} from "./vcs";

export {
  WorkspaceReviewSession,
  isRepoRelative,
  mapRepoDiffTypeToWorkspaceMode,
  mapWorkspaceModeToRepoDiffType,
  resolveWorkspaceInitialDiffType,
  type WorkspaceDiffType,
  type WorkspaceRepoRuntimeState,
  type WorkspaceReviewPromptContext,
} from "@plannotator/shared/review-workspace";

export {
  aggregateWorkspacePatch,
  discoverWorkspaceRepoPaths,
  prefixWorkspacePatchPaths as prefixPatchPaths,
  resolveWorkspaceFilePath,
  type WorkspacePatchAggregate,
} from "@plannotator/shared/review-workspace-node";

export type LocalWorkspaceReview = WorkspaceReviewSession;

const workspaceRuntime = {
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
};

export const buildLocalWorkspaceReview = async (
  root: string,
  options: WorkspaceReviewBuildOptions = {}
): Promise<WorkspaceReviewSession> =>
  await WorkspaceReviewSession.create(workspaceRuntime, root, options);
