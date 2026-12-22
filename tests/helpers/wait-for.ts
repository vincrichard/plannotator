import { setTimeout as sleep } from "node:timers/promises";

import { stepsWhile } from "./in-order";
import { isTruthy } from "./values";

/** Look every 100 ms until `check` finds something, and return it; fails with `what` after `timeoutMs`. */
export const waitFor = async <T>(
  what: string,
  check: () => T | null | undefined | false,
  timeoutMs = 15_000
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  let value = check();
  for await (const _step of stepsWhile(
    () => !isTruthy(value) && Date.now() <= deadline
  )) {
    await sleep(100);
    value = check();
  }
  if (!isTruthy(value)) {
    throw new Error(`timed out waiting for ${what}`);
  }
  return value;
};
