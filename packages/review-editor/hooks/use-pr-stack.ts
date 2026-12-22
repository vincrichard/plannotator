import type { PRDiffScope } from "@plannotator/shared/pr-stack";
import type { CodeDraftTargetState } from "@plannotator/ui/hooks/use-code-annotation-draft";
import { useState, useCallback } from "react";
import type { RefObject } from "react";

import { readPRSwitch } from "../utils/api-responses";
import { withCleanup } from "../utils/values";
import type { PRSessionUpdate } from "./use-pr-session";
import type { ReviewSnapshotResponse } from "./use-review-snapshot";

export interface PRSwitchResponse
  extends PRSessionUpdate, ReviewSnapshotResponse {
  repoInfo?: { display: string; branch?: string };
  viewedFiles?: string[];
  error?: string;
  agentCwd?: string | null;
  draftState?: CodeDraftTargetState;
}

export interface PRStackCallbacks {
  applyPRResponse: (data: PRSwitchResponse) => void;
  onError: (message: string) => void;
  beforeSwitch?: () => Promise<void>;
}

export const usePRStack = (
  callbacksRef: RefObject<PRStackCallbacks | null>
) => {
  const [isSwitchingPRScope, setIsSwitchingPRScope] = useState(false);
  const [isLoadingFullDiff, setIsLoadingFullDiff] = useState(false);

  const handleScopeSelect = useCallback(
    async (scope: PRDiffScope) => {
      const cb = callbacksRef.current;
      if (!cb) {
        return;
      }
      setIsSwitchingPRScope(true);
      await withCleanup(
        async () => {
          try {
            await cb.beforeSwitch?.();
            const res = await fetch("/api/pr-diff-scope", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ scope }),
            });
            const data = await readPRSwitch(
              res,
              "Failed to switch PR diff scope"
            );
            cb.applyPRResponse(data);
          } catch (error) {
            cb.onError(
              error instanceof Error
                ? error.message
                : "Failed to switch PR diff scope"
            );
          }
        },
        () => {
          setIsSwitchingPRScope(false);
        }
      );
    },
    [callbacksRef]
  );

  // Partial-diff upgrade: same layer re-POST as handleScopeSelect, but with
  // its own loading flag so the full-screen PRSwitchOverlay does NOT render.
  // The request can park for minutes behind the checkout warmup — the user
  // keeps reviewing the partial diff while the notice shows progress.
  const handleLoadFullDiff = useCallback(async () => {
    const cb = callbacksRef.current;
    if (!cb) {
      return;
    }
    setIsLoadingFullDiff(true);
    await withCleanup(
      async () => {
        try {
          await cb.beforeSwitch?.();
          const res = await fetch("/api/pr-diff-scope", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope: "layer" }),
          });
          const data = await readPRSwitch(res, "Failed to load the full diff");
          cb.applyPRResponse(data);
        } catch (error) {
          cb.onError(
            error instanceof Error
              ? error.message
              : "Failed to load the full diff"
          );
        }
      },
      () => {
        setIsLoadingFullDiff(false);
      }
    );
  }, [callbacksRef]);

  const handlePRSwitch = useCallback(
    async (prUrl: string) => {
      const cb = callbacksRef.current;
      if (!cb) {
        return;
      }
      setIsSwitchingPRScope(true);
      await withCleanup(
        async () => {
          try {
            await cb.beforeSwitch?.();
            const res = await fetch("/api/pr-switch", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ url: prUrl }),
            });
            const data = await readPRSwitch(res, "Failed to switch PR");
            cb.applyPRResponse(data);
          } catch (error) {
            cb.onError(
              error instanceof Error ? error.message : "Failed to switch PR"
            );
          }
        },
        () => {
          setIsSwitchingPRScope(false);
        }
      );
    },
    [callbacksRef]
  );

  return {
    isSwitchingPRScope,
    isLoadingFullDiff,
    handleScopeSelect,
    handleLoadFullDiff,
    handlePRSwitch,
  };
};
