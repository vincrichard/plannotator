import {
  hasActiveHistoryOverlay,
  isNativeHistoryOwner,
} from "@plannotator/ui/utils/undo-history";
import type { DockviewApi } from "dockview-react";
import { useCallback, useRef } from "react";
import { toast } from "sonner";

import {
  REVIEW_CODE_NAV_PANEL_ID,
  REVIEW_PANEL_TYPES,
} from "../dock/review-panel-types";
import { useReviewEditorShortcuts } from "../shortcuts";
import { hasText } from "../utils/values";
import { useCodeNav } from "./use-code-nav";
import type { CodeNavRequest } from "./use-code-nav";

interface Options {
  dockApi: DockviewApi | null;
  snapshotId?: string;
  sourcePanelId: string;
  /** Something can answer a lookup: a local checkout, or the patch itself in a static patch review. */
  hasReferenceSource: boolean;
  guideOpen: boolean;
  closeTokenHover: () => void;
  onShowReferences: () => void;
}

/** Owns the References dock lifecycle; lookup and visit history stay in useCodeNav. */
export const useReferencePanel = ({
  dockApi,
  snapshotId,
  sourcePanelId,
  hasReferenceSource,
  guideOpen,
  closeTokenHover,
  onShowReferences,
}: Options) => {
  const codeNav = useCodeNav(snapshotId);
  const origin = useRef<{ panelId: string; width?: number } | null>(null);

  const showReferences = useCallback(
    (symbol: string | null, annotationId?: string) => {
      if (!dockApi) {
        return;
      }
      onShowReferences();
      const existing = dockApi.getPanel(REVIEW_CODE_NAV_PANEL_ID);
      if (existing) {
        existing.api.updateParameters({ annotationId });
        if (!hasText(annotationId)) {
          existing.api.setTitle(
            hasText(symbol) ? `References: ${symbol}` : "References"
          );
        }
        existing.api.setActive();
      } else {
        dockApi.addPanel({
          id: REVIEW_CODE_NAV_PANEL_ID,
          component: REVIEW_PANEL_TYPES.CODE_NAV,
          title: hasText(symbol) ? `References: ${symbol}` : "References",
          params: { annotationId },
          position: {
            direction: "right",
            referencePanel:
              dockApi.getPanel(origin.current?.panelId ?? "")?.id ??
              sourcePanelId,
          },
          // Size only on creation so nested jumps preserve the reviewer's layout.
          initialWidth:
            origin.current?.width ?? Math.round(dockApi.width * 0.7),
        });
      }
    },
    [dockApi, sourcePanelId, onShowReferences]
  );

  const codeNavResolve = codeNav.resolve;
  const handleCodeNavRequest = useCallback(
    (request: CodeNavRequest) => {
      // Cancel pending hover dwell as well as its card before opening References.
      closeTokenHover();
      if (!hasReferenceSource) {
        toast("Code navigation requires a local checkout", {
          description: "Re-run with --local for PR reviews",
          duration: 4000,
        });
        return;
      }
      if (
        !dockApi?.getPanel(REVIEW_CODE_NAV_PANEL_ID) &&
        dockApi?.activePanel
      ) {
        origin.current = { panelId: dockApi.activePanel.id };
      }
      void codeNavResolve(request);
      showReferences(request.symbol);
    },
    [
      closeTokenHover,
      hasReferenceSource,
      dockApi,
      codeNavResolve,
      showReferences,
    ]
  );

  const canUseDockShortcut = (event: KeyboardEvent) =>
    !event.defaultPrevented &&
    !event.repeat &&
    !isNativeHistoryOwner(event) &&
    !hasActiveHistoryOverlay(document) &&
    !guideOpen;
  const canNavigateReferences = (event: KeyboardEvent) =>
    canUseDockShortcut(event) &&
    (!!dockApi?.getPanel(REVIEW_CODE_NAV_PANEL_ID) ||
      (codeNav.isAtSource && codeNav.canGoForward && !!origin.current));
  const navigateReferences = (direction: -1 | 1) => {
    closeTokenHover();
    const panel = dockApi?.getPanel(REVIEW_CODE_NAV_PANEL_ID);
    if (
      direction === -1 &&
      (codeNav.backReturnsToSource || codeNav.isAtSource)
    ) {
      if (panel && origin.current) {
        origin.current.width = panel.api.width;
      }
      panel?.api.close();
      dockApi?.getPanel(origin.current?.panelId ?? "")?.api.setActive();
    } else {
      showReferences(codeNav.activeSymbol);
    }
    codeNav.go(direction);
  };

  useReviewEditorShortcuts({
    handlers: {
      referenceBack: {
        when: canNavigateReferences,
        handle: () => {
          if (codeNav.canGoBack || codeNav.isAtSource) {
            navigateReferences(-1);
          }
        },
      },
      referenceForward: {
        when: canNavigateReferences,
        handle: () => {
          if (codeNav.canGoForward) {
            navigateReferences(1);
          }
        },
      },
      closeTab: {
        when: (event) => canUseDockShortcut(event) && !!dockApi?.activePanel,
        handle: () => dockApi?.activePanel?.api.close(),
      },
    },
  });

  return { codeNav, showReferences, handleCodeNavRequest };
};
