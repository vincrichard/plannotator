/** Helpers the bun tests of the CLI (`server/`) and of the mod (`hooks/mod/`) share. */

import { readFileSync } from "node:fs";

import {
  hasText,
  isList,
  isRecord,
  messageOf,
  untilAnswered,
} from "../hooks/mod/values";

/** A value the test cannot go on without. */
export const required = <T>(value: T | null | undefined): T => {
  if (value === undefined || value === null) {
    throw new Error("Missing expected test value");
  }
  return value;
};

export const recordOf = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new TypeError("Expected an object");
  }
  return value;
};

export const listOf = (value: unknown): unknown[] => {
  if (!isList(value)) {
    throw new TypeError("Expected a list");
  }
  return value;
};

export const textOf = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new TypeError("Expected a string");
  }
  return value;
};

export const numberOf = (value: unknown): number => {
  if (typeof value !== "number") {
    throw new TypeError("Expected a number");
  }
  return value;
};

/** A JSON object's fields. */
export const parseRecord = (text: string): Record<string, unknown> =>
  recordOf(JSON.parse(text));

export const readRecord = (path: string): Record<string, unknown> =>
  parseRecord(readFileSync(path, "utf-8"));

/** The JSON object an HTTP answer carries. */
export const recordFrom = async (
  response: Response
): Promise<Record<string, unknown>> => recordOf(await response.json());

/** What a promise rejects with; a test failure when it does not. */
export const rejection = async (
  promise: Promise<unknown>
): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
};

/** A promise that never settles, for work a test leaves hanging. */
export const never = async (): Promise<never> =>
  await Promise.withResolvers<never>().promise;

/** The value at a path of keys and indexes inside parsed JSON; undefined when it is not there. */
export const at = (value: unknown, ...path: (string | number)[]): unknown => {
  let inner = value;
  for (const key of path) {
    inner = isRecord(inner) ? inner[key] : undefined;
  }
  return inner;
};

/** Whether `condition` comes to hold within `ms`; it is checked at least once. */
export const holdsWithin = async (
  condition: () => boolean | Promise<boolean>,
  ms: number,
  every = 25
): Promise<boolean> => {
  const deadline = Date.now() + ms;
  return await untilAnswered(async () => {
    if (await condition()) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await Bun.sleep(every);
    return null;
  });
};

/** The first value `read` gives that is not empty; a test failure after `ms`. */
export const waitFor = async <T>(
  read: () => T | null | undefined | Promise<T | null | undefined>,
  ms = 20_000
): Promise<T> => {
  const deadline = Date.now() + ms;
  return await untilAnswered(async () => {
    const value = await read();
    if (value !== null && value !== undefined && value !== "") {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error("timed out");
    }
    await Bun.sleep(25);
    return null;
  });
};

/** What the `name` group of `pattern` matches, everywhere in `text`. */
export const namesIn = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].flatMap((match) =>
    hasText(match.groups?.name) ? [match.groups.name] : []
  );

/** The message a promise rejects with. */
export const rejectionMessage = async (
  promise: Promise<unknown>
): Promise<string> => messageOf(await rejection(promise));
