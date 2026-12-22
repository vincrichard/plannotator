import type { PRReviewAction } from "@plannotator/shared/pr-types";
import { SERVER_SESSION_MISMATCH_CODE } from "@plannotator/shared/server-session";
import {
  markServerSessionReplaced,
  withServerSession,
} from "@plannotator/ui/utils/server-session";

import type { SubmissionTarget } from "../components/review-submission-dialog";
import { buildPRActionRequest } from "../components/review-submission-dialog";
import { parsePRActionSuccess, readPRActionError } from "./pr-action-response";
import { buildReviewSubmissionRecovery } from "./review-submission-recovery";
import type { ReviewSubmissionRecovery } from "./review-submission-recovery";
import { isRecord, hasText } from "./values";

const UNKNOWN_RESULT_ERROR =
  "The platform may have accepted part of this review, but Plannotator could not confirm the result. Automatic retry is blocked to avoid duplicate comments. Inspect the pull request or merge request before starting another review.";

/** Fetch-compatible capability used to submit one platform review target. */
export type PlatformReviewFetch = (
  input: string,
  init: RequestInit
) => Promise<Response>;

/** Caller-visible result of submitting one target through `/api/pr-action`. */
export interface PlatformReviewTargetResult {
  target: SubmissionTarget;
  prUrl?: string;
}

/** Result of one complete multi-target platform submission attempt. */
export interface PlatformReviewAttemptResult {
  targets: SubmissionTarget[];
  allComplete: boolean;
  recovery: ReviewSubmissionRecovery | null;
  openUrls: string[];
}

/**
 * Preserve an existing narrowed retry after a server-confirmed safe failure.
 * A first-attempt failure has no known mutation and remains broadly retryable.
 */
export const markPlatformReviewSafeFailure = (
  target: SubmissionTarget,
  error: string
): SubmissionTarget => {
  if (target.partial) {
    return { ...target, status: "partial", error };
  }
  const { partial: _partial, ...rest } = target;
  return { ...rest, status: "failed", error };
};

/** Block replay when the platform may have mutated but no result was confirmed. */
export const markPlatformReviewAmbiguous = (
  target: SubmissionTarget,
  error = UNKNOWN_RESULT_ERROR
): SubmissionTarget => ({ ...target, status: "blocked", error });

/**
 * Submit one platform target and translate the HTTP boundary into a retry-safe
 * target state. Network loss and unrecognized 2xx payloads block automatic
 * replay because the remote mutation outcome is unknowable.
 */
export const submitPlatformReviewTarget = async (options: {
  target: SubmissionTarget;
  action: PRReviewAction;
  body: string;
  fetchReview?: PlatformReviewFetch;
}): Promise<PlatformReviewTargetResult> => {
  const { target, action, body, fetchReview = fetch } = options;
  if (target.status === "success" || target.status === "blocked") {
    return { target };
  }

  let response: Response;
  try {
    response = await fetchReview("/api/pr-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // The stale-tab guard: a server that took over this port refuses it.
      body: JSON.stringify(
        withServerSession(buildPRActionRequest(action, body, target))
      ),
    });
  } catch {
    return { target: markPlatformReviewAmbiguous(target) };
  }

  let rawResponse: unknown;
  try {
    rawResponse = await response.json();
  } catch {
    return {
      target: response.ok
        ? markPlatformReviewAmbiguous(target)
        : markPlatformReviewSafeFailure(target, "Failed to submit review"),
    };
  }

  if (!response.ok) {
    // Nothing was posted: this tab's server was replaced. Show the reload prompt.
    if (
      response.status === 409 &&
      isRecord(rawResponse) &&
      rawResponse.code === SERVER_SESSION_MISMATCH_CODE
    ) {
      markServerSessionReplaced();
    }
    return {
      target: markPlatformReviewSafeFailure(
        target,
        readPRActionError(rawResponse) ?? "Failed to submit review"
      ),
    };
  }

  const parsed = parsePRActionSuccess(rawResponse);
  if (!parsed) {
    return { target: markPlatformReviewAmbiguous(target) };
  }
  if (parsed.submission.status === "partial") {
    const { error: _error, ...rest } = target;
    return {
      target: {
        ...rest,
        status: "partial",
        partial: parsed.submission,
      },
      ...(hasText(parsed.prUrl) ? { prUrl: parsed.prUrl } : {}),
    };
  }
  const { error: _error, partial: _partial, ...rest } = target;
  return {
    target: {
      ...rest,
      status: "success",
    },
    ...(hasText(parsed.prUrl) ? { prUrl: parsed.prUrl } : {}),
  };
};

/**
 * Execute the multi-target submission step used by `handlePlatformAction` and
 * derive the exact progress record that must survive dialog close or refresh.
 */
export const submitPlatformReviewTargets = async (options: {
  targets: SubmissionTarget[];
  action: PRReviewAction;
  generalComment: string;
  bodyForTarget: (target: SubmissionTarget) => string;
  fetchReview?: PlatformReviewFetch;
}): Promise<PlatformReviewAttemptResult> => {
  const { targets, action, generalComment, bodyForTarget, fetchReview } =
    options;
  const results = await Promise.allSettled(
    targets.map(
      async (target) =>
        await submitPlatformReviewTarget({
          target,
          action,
          body: bodyForTarget(target),
          ...(fetchReview ? { fetchReview } : {}),
        })
    )
  );
  const openUrls: string[] = [];
  const updatedTargets = results.map((result, index) => {
    if (result.status === "rejected") {
      const target = targets[index];
      if (!target) {
        throw new Error(`Missing submission target at index ${index}`);
      }
      return markPlatformReviewAmbiguous(target);
    }
    if (hasText(result.value.prUrl)) {
      openUrls.push(result.value.prUrl);
    }
    return result.value.target;
  });
  const allComplete = updatedTargets.every(
    (target) => target.status === "success"
  );
  return {
    targets: updatedTargets,
    allComplete,
    recovery: allComplete
      ? null
      : buildReviewSubmissionRecovery(action, generalComment, updatedTargets),
    openUrls,
  };
};
