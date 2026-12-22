/** Options for waiting on a plan-review decision with bounded lifetime signals. */
import { fromCallback } from "./single-flight";

export interface PlanReviewWaitOptions<T> {
  /** The browser decision owned by the running plan server. */
  waitForDecision: () => Promise<T>;
  /** Optional configured timeout. `null` keeps the review open indefinitely. */
  timeoutMs: number | null;
  /** Result returned when the configured timeout expires. */
  timeoutResult: T;
  /** Optional host cancellation signal for the tool invocation. */
  signal?: AbortSignal;
}

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("The operation was aborted", "AbortError");

/**
 * Wait for a plan decision, configured timeout, or host cancellation.
 *
 * The caller retains ownership of the server and must stop it in `finally`.
 * This function owns and removes the timeout and abort listener it creates.
 */
export const waitForPlanReviewDecision = async <T>(
  options: PlanReviewWaitOptions<T>
): Promise<T> => {
  const { signal } = options;
  if (signal?.aborted === true) {
    throw abortReason(signal);
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  const contenders: Promise<T>[] = [options.waitForDecision()];

  const { timeoutMs } = options;
  if (timeoutMs !== null) {
    contenders.push(
      fromCallback<T>((resolve) => {
        timeoutId = setTimeout(() => {
          resolve(options.timeoutResult);
        }, timeoutMs);
      })
    );
  }

  if (signal) {
    contenders.push(
      fromCallback<T>((_resolve, reject) => {
        abortListener = () => {
          reject(abortReason(signal));
        };
        signal.addEventListener("abort", abortListener, { once: true });
        if (signal.aborted) {
          abortListener();
        }
      })
    );
  }

  try {
    return await Promise.race(contenders);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
    if (signal && abortListener) {
      signal.removeEventListener("abort", abortListener);
    }
  }
};

/**
 * Keep the browser response visible briefly after a decision while still
 * allowing host cancellation to release the server immediately.
 */
export const waitForPlanReviewCloseDelay = async (
  delayMs: number,
  signal?: AbortSignal
): Promise<void> => {
  if (signal?.aborted === true) {
    throw abortReason(signal);
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;

  try {
    await fromCallback((resolve, reject) => {
      timeoutId = setTimeout(resolve, delayMs);
      if (!signal) {
        return;
      }
      abortListener = () => {
        reject(abortReason(signal));
      };
      signal.addEventListener("abort", abortListener, { once: true });
      if (signal.aborted) {
        abortListener();
      }
    });
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
    if (signal && abortListener) {
      signal.removeEventListener("abort", abortListener);
    }
  }
};
