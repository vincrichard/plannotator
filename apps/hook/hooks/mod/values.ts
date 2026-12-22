/**
 * Narrowing helpers for values the mod reads from outside its own types: the
 * engine's `$` answers, JSON files and HTTP bodies. The mod imports only its
 * own files, so these are local copies of helpers other packages also have.
 */

/** A non-empty string. */
export const hasText = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

/** Any object, arrays included (what `value && typeof value === "object"` accepts). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const isList = (value: unknown): value is unknown[] =>
  Array.isArray(value);

/** For a promise whose failure (or value) is deliberately dropped. */
export const ignore = (): undefined => undefined;

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A non-empty list of strings that are not blank. */
export const isTextList = (value: unknown): value is string[] =>
  isList(value) &&
  value.length > 0 &&
  value.every((item) => typeof item === "string" && item.trim() !== "");

/** The branch of a switch that no value reaches; the type says so. */
export const unreachable = (value: never): never => {
  throw new Error(`Unexpected value: ${String(value)}`);
};

/** Runs `action` for each item, each one finished before the next begins. */
export const inOrder = async <T, R>(
  items: Iterable<T>,
  action: (item: T) => Promise<R>
): Promise<R[]> => {
  const steps = async function* steps() {
    for (const item of items) {
      yield action(item);
    }
  };
  const results: R[] = [];
  for await (const result of steps()) {
    results.push(result);
  }
  return results;
};

/** Runs `step` again and again, one at a time, until it answers something other than null. */
export const untilAnswered = async <T>(
  step: () => Promise<T | null>
): Promise<T> => {
  const steps = async function* steps() {
    for (;;) {
      yield step();
    }
  };
  for await (const answer of steps()) {
    if (answer !== null) {
      return answer;
    }
  }
  throw new Error("The steps ended without an answer");
};
