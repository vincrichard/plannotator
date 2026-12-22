/**
 * Small checked readers for tests: what a test expects to be there is checked
 * at runtime and fails with a clear message, instead of being asserted away
 * in the types. Node-safe (no Bun APIs): the Playwright specs use it too.
 * Never call these inside `page.evaluate`: that code runs in the browser.
 */
import { readFileSync } from "node:fs";

export const hasText = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.length > 0;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The value, or a failure when a test finds nothing where it expects one. */
export const required = <T>(
  value: T | null | undefined,
  what = "expected test value"
): T => {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${what}`);
  }
  return value;
};

/** Truthy, as an `if` would read it, with the falsy cases taken out of the type. */
export const isTruthy = <T>(value: T | null | undefined | false): value is T =>
  Boolean(value);

/** The `code` a Node error carries (`ENOENT`, `EPERM`…). */
export const errorCode = (error: unknown): unknown =>
  isRecord(error) ? error.code : undefined;

export type Guard<T> = (value: unknown) => value is T;
type Guarded<G> = G extends Guard<infer T> ? T : never;

export const isAnything = (_value: unknown): _value is unknown => true;
export const isText = (value: unknown): value is string =>
  typeof value === "string";
export const isNumber = (value: unknown): value is number =>
  typeof value === "number";
export const isFlag = (value: unknown): value is boolean =>
  typeof value === "boolean";
export const isNullable =
  <T>(guard: Guard<T>): Guard<T | null> =>
  (value): value is T | null =>
    value === null || guard(value);
export const isOptional =
  <T>(guard: Guard<T>): Guard<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || guard(value);
export const isListOf =
  <T>(guard: Guard<T>): Guard<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every((item) => guard(item));
/** An object whose named fields each pass their guard; other fields are left alone. */
export const isShape =
  <S extends Record<string, Guard<unknown>>>(
    fields: S
  ): Guard<{ [K in keyof S]: Guarded<S[K]> }> =>
  (value): value is { [K in keyof S]: Guarded<S[K]> } =>
    isRecord(value) &&
    Object.entries(fields).every(([name, guard]) => guard(value[name]));

/** `value`, once `guard` accepts it. */
export const checked = <T>(guard: Guard<T>, value: unknown): T => {
  if (!guard(value)) {
    throw new TypeError(
      `Unexpected shape: ${JSON.stringify(value)?.slice(0, 500) ?? "undefined"}`
    );
  }
  return value;
};

export const parseAs = <T>(guard: Guard<T>, text: string): T =>
  checked(guard, JSON.parse(text));

export const readJsonFile = <T>(guard: Guard<T>, file: string): T =>
  parseAs(guard, readFileSync(file, "utf-8"));

/** The JSON body of a fetch or Playwright response. */
export const bodyAs = async <T>(
  guard: Guard<T>,
  response: { json: () => Promise<unknown> }
): Promise<T> => checked(guard, await response.json());

export const fetchAs = async <T>(
  guard: Guard<T>,
  url: string | URL,
  init?: RequestInit
): Promise<T> => await bodyAs(guard, await fetch(url, init));
