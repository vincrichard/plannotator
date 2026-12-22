/** Small value helpers the window's modules share. */

import type { CSSProperties } from "react";

/** Text worth showing or sending: not absent and not empty. */
export const hasText = (value: string | null | undefined): value is string =>
  value !== null && value !== undefined && value !== "";

/** The text, or `otherwise` when there is none. */
export const textOr = <T>(
  value: string | null | undefined,
  otherwise: T
): string | T => (hasText(value) ? value : otherwise);

/** An inline style that also sets CSS custom properties. */
export type StyleWithVariables = CSSProperties &
  Record<`--${string}`, string | number>;

export const noop = (): void => {
  // Nothing to do.
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A sorted copy. */
export const sorted = <T>(
  items: Iterable<T>,
  compare: (a: T, b: T) => number
): T[] => {
  const copy = [...items];
  copy.sort(compare);
  return copy;
};

/** A copy, last first. */
export const reversed = <T>(items: Iterable<T>): T[] => {
  const copy = [...items];
  copy.reverse();
  return copy;
};

/** Do `work` for each item, one after the other: the next starts once the last one ended. */
export const inOrder = async <T>(
  items: readonly T[],
  work: (item: T) => Promise<void>
): Promise<void> => {
  const [first, ...rest] = items;
  if (first === undefined) {
    return;
  }
  await work(first);
  await inOrder(rest, work);
};

/** What went wrong, in the error's own words, else in ours. */
export const errorWords = (error: unknown, otherwise = String(error)): string =>
  error instanceof Error ? error.message : otherwise;
