import { ReviewAgentJobDetailPanel } from "./panels/ReviewAgentJobDetailPanel";
import { ReviewAllFilesDiffPanel } from "./panels/ReviewAllFilesDiffPanel";
import { ReviewCallFlowPanel } from "./panels/ReviewCallFlowPanel";
import { ReviewCodeNavPanel } from "./panels/ReviewCodeNavPanel";
import { ReviewDiffPanel } from "./panels/ReviewDiffPanel";
import { ReviewPRArtifactsPanel } from "./panels/ReviewPRArtifactsPanel";
import { ReviewPROverviewPanel } from "./panels/ReviewPROverviewPanel";
import { ReviewSemanticDiffPanel } from "./panels/ReviewSemanticDiffPanel";
import { REVIEW_PANEL_TYPES } from "./reviewPanelTypes";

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
