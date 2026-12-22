/**
 * Review-specific dockview panel type constants and ID factory functions.
 *
 * The "review-" prefix scopes these to the code review context,
 * distinguishing them from any future plan editor panel types.
 */

import type { DiffFile } from "../types";
import { fileAt } from "../utils/patch-files";

export const REVIEW_PANEL_TYPES = {
  DIFF: "review-diff",
  AGENT_JOB_DETAIL: "review-agent-job-detail",
  PR_OVERVIEW: "review-pr-overview",
  PR_ARTIFACTS: "review-pr-artifacts",
  ALL_FILES: "review-all-files",
  CODE_NAV: "review-code-nav",
  SEMANTIC_DIFF: "review-semantic-diff",
  CALL_FLOW: "review-call-flow",
} as const;

export const REVIEW_DIFF_PANEL_ID = "review-diff";

export interface ReviewDiffPanelParams {
  filePath: string;
  /** Which of the file's diffs, when several commits of a patch change it; absent means the first. */
  fileOccurrence?: number;
}

export const makeReviewAgentJobPanelId = (jobId: string) =>
  `review-agent-job:${jobId}`;

export const REVIEW_PR_OVERVIEW_PANEL_ID = "review-pr-overview";
export const REVIEW_PR_ARTIFACTS_PANEL_ID = "review-pr-artifacts";
export const REVIEW_ALL_FILES_PANEL_ID = "review-all-files";
export const REVIEW_CODE_NAV_PANEL_ID = "review-code-nav";
export const REVIEW_SEMANTIC_DIFF_PANEL_ID = "review-semantic-diff";
export const REVIEW_CALL_FLOW_PANEL_ID = "review-call-flow";

export const isReviewDiffPanelId = (panelId: string): boolean =>
  panelId === REVIEW_DIFF_PANEL_ID;

export const getReviewDiffPanelFilePath = (params: unknown): string | null => {
  if (
    params === null ||
    typeof params !== "object" ||
    !("filePath" in params)
  ) {
    return null;
  }
  const { filePath } = params;
  return typeof filePath === "string" ? filePath : null;
};

/** The diff a panel's params name. */
export const findReviewDiffPanelFile = (
  files: readonly DiffFile[],
  params: unknown
): DiffFile | undefined => {
  const filePath = getReviewDiffPanelFilePath(params);
  return filePath === null
    ? undefined
    : fileAt(
        files,
        filePath,
        typeof params === "object" &&
          params !== null &&
          "fileOccurrence" in params &&
          typeof params.fileOccurrence === "number"
          ? params.fileOccurrence
          : undefined
      );
};
