import { ReviewAgentJobDetailPanel } from "./panels/review-agent-job-detail-panel";
import { ReviewAllFilesDiffPanel } from "./panels/review-all-files-diff-panel";
import { ReviewCallFlowPanel } from "./panels/review-call-flow-panel";
import { ReviewCodeNavPanel } from "./panels/review-code-nav-panel";
import { ReviewDiffPanel } from "./panels/review-diff-panel";
import { ReviewPRArtifactsPanel } from "./panels/review-pr-artifacts-panel";
import { ReviewPROverviewPanel } from "./panels/review-pr-overview-panel";
import { ReviewSemanticDiffPanel } from "./panels/review-semantic-diff-panel";
import { REVIEW_PANEL_TYPES } from "./review-panel-types";

/**
 * Component registry for dockview — maps panel type strings to React components.
 * Passed to <DockviewReact components={...} />.
 */
export const reviewPanelComponents = {
  [REVIEW_PANEL_TYPES.DIFF]: ReviewDiffPanel,
  [REVIEW_PANEL_TYPES.AGENT_JOB_DETAIL]: ReviewAgentJobDetailPanel,
  [REVIEW_PANEL_TYPES.PR_OVERVIEW]: ReviewPROverviewPanel,
  [REVIEW_PANEL_TYPES.PR_ARTIFACTS]: ReviewPRArtifactsPanel,
  [REVIEW_PANEL_TYPES.ALL_FILES]: ReviewAllFilesDiffPanel,
  [REVIEW_PANEL_TYPES.CODE_NAV]: ReviewCodeNavPanel,
  [REVIEW_PANEL_TYPES.SEMANTIC_DIFF]: ReviewSemanticDiffPanel,
  [REVIEW_PANEL_TYPES.CALL_FLOW]: ReviewCallFlowPanel,
} as const;
