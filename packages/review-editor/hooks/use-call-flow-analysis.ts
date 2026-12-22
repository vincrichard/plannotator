import type { CallFlowResponse } from "@plannotator/shared/call-flow-types";
import { useMemo, useCallback, useState } from "react";

import { readResponse, isCallFlow } from "../utils/api-responses";
import { consume, noop, hasText } from "../utils/values";
import { useOnChange } from "./use-on-change";

export type CallFlowAnalysisState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: Extract<CallFlowResponse, { status: "ok" }> }
  | {
      status: "error";
      error: Exclude<CallFlowResponse, { status: "ok" }> | Error;
    };

export interface CallFlowAnalysisController {
  readonly state: CallFlowAnalysisState;
  /** Start a fresh client request without changing the shared review snapshot. */
  readonly retry: () => void;
}

/** Run once per visible review snapshot; all Dock/Lens consumers share this state. */
export const useCallFlowAnalysis = (
  snapshotId: string | undefined,
  available: boolean
): CallFlowAnalysisController => {
  const [state, setState] = useState<CallFlowAnalysisState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  useOnChange(
    useMemo(
      () => [attempt, available, snapshotId],
      [attempt, available, snapshotId]
    ),
    () => {
      if (!available || !hasText(snapshotId)) {
        setState({ status: "idle" });
        return noop;
      }
      const controller = new AbortController();
      setState({ status: "loading" });
      consume(
        fetch(
          `/api/call-flow?snapshot=${encodeURIComponent(snapshotId)}&attempt=${attempt}`,
          { signal: controller.signal }
        ).then(async (response) => {
          const payload = await readResponse(response, isCallFlow);
          return payload;
        }),
        (payload) => {
          if (controller.signal.aborted) {
            return;
          }
          setState(
            payload.status === "ok"
              ? { status: "ready", data: payload }
              : { status: "error", error: payload }
          );
        }
      ).catch((error_: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({
          status: "error",
          error: error_ instanceof Error ? error_ : new Error(String(error_)),
        });
      });
      return () => {
        controller.abort();
      };
    }
  );

  return { state, retry };
};
