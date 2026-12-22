import { act } from "react";

/**
 * Runs `change` inside an async act, so React also flushes what its promises
 * start before the test goes on.
 */
export const actAsync = async (change: () => unknown): Promise<void> => {
  await act(async () => {
    await change();
  });
};

/** Let `ms` pass inside act. */
export const pause = async (ms = 0): Promise<void> => {
  await act(async () => {
    await Bun.sleep(ms);
  });
};

/** Runs `step` `times` times, one after the other. */
export const repeat = async (
  times: number,
  step: () => Promise<void>
): Promise<void> => {
  if (times > 0) {
    await step();
    await repeat(times - 1, step);
  }
};

/** `step` for each item, one after the other. */
export const eachInTurn = async <T>(
  items: Iterable<T>,
  step: (item: T) => Promise<void> | void
): Promise<void> => {
  const [first, ...rest] = items;
  if (first !== undefined) {
    await step(first);
    await eachInTurn(rest, step);
  }
};

/** Let the window's reads from another process land. */
export const settle = async (ms = 40): Promise<void> => {
  await repeat(6, async () => {
    await pause(ms);
  });
};

/** Act until `check` holds (the window's reads go to another process), or fail after `tries` waits of 50 ms. */
export const until = async (
  check: () => boolean | Promise<boolean>,
  what: string,
  tries = 100
): Promise<void> => {
  if (tries === 0) {
    throw new Error(`timed out waiting for ${what}`);
  }
  if (await check()) {
    return;
  }
  await pause(50);
  await until(check, what, tries - 1);
};
