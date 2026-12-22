import { act as reactAct } from "react";

// Always use async act, including for synchronous DOM interactions, so pending
// effects and microtasks are flushed before the next assertion.
export const act = async (work: () => unknown): Promise<void> => {
  await reactAct(async () => {
    await work();
  });
};

export const repeat = async (
  count: number,
  step: () => Promise<void>,
  shouldContinue: () => boolean = () => true
): Promise<void> => {
  if (count > 0 && shouldContinue()) {
    await step();
    await repeat(count - 1, step, shouldContinue);
  }
};

export { forEachSerial } from "../for-each-serial";
