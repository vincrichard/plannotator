/** Helpers shared by this extension's tests; never shipped (see `files` in package.json). */
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { requireRecord } from "./generated/ai/types.ts";
import { isRecord, required } from "./values.ts";

/** A response's JSON body, which must be an object. */
export const jsonRecord = async (
  response: Response
): Promise<Record<string, unknown>> => requireRecord(await response.json());

/** The JSON object a GET (or `init`'s request) answers with. */
export const fetchRecord = async (
  url: string,
  init?: RequestInit
): Promise<Record<string, unknown>> => await jsonRecord(await fetch(url, init));

/** A value that must be a string. */
export const requireText = (value: unknown): string =>
  required(typeof value === "string" ? value : undefined);

/** A value that must be a list. */
export const requireList = (value: unknown): unknown[] =>
  required(Array.isArray(value) ? value : undefined);

/**
 * How a promise settled, as a function that throws what it rejected with: for
 * `expect(await settled(promise)).toThrow(...)`.
 */
export const settled = async (
  promise: Promise<unknown>
): Promise<() => unknown> => {
  try {
    const value = await promise;
    return () => value;
  } catch (error) {
    const reason = error instanceof Error ? error : new Error(String(error));
    return () => {
      throw reason;
    };
  }
};

/** What a promise that must reject rejected with, as it was thrown. */
export const rejectionOf = async (
  promise: Promise<unknown>
): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("The promise resolved");
};

/** What a parsed payload holds at a path of keys; undefined where it ends early. */
export const at = (value: unknown, ...keys: (string | number)[]): unknown => {
  let current = value;
  for (const key of keys) {
    current = isRecord(current) ? current[key] : undefined;
  }
  return current;
};

/** One field of every item in a parsed list. */
export const pluck = (list: unknown, key: string): unknown[] =>
  requireList(list).map((item) => at(item, key));

const isExtensionApi = (fake: object): fake is ExtensionAPI => "on" in fake;

const isExtensionContext = (fake: object): fake is ExtensionContext =>
  "cwd" in fake || "isIdle" in fake || "hasUI" in fake;

/** A fake Pi, passed where the extension takes the real one: a test fakes only what its path calls. */
export const asExtensionApi = (fake: object): ExtensionAPI => {
  if (!isExtensionApi(fake)) {
    throw new TypeError("A fake Pi needs at least `on`");
  }
  return fake;
};

/** A fake session context, as {@link asExtensionApi} for the API. */
export const asExtensionContext = (fake: object): ExtensionContext => {
  if (!isExtensionContext(fake)) {
    throw new TypeError("A fake context needs a cwd, `hasUI` or `isIdle`");
  }
  return fake;
};
