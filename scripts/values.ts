export const hasText = (value: string | undefined | null): value is string =>
  typeof value === "string" && value.length > 0;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const isList = (value: unknown): value is unknown[] =>
  Array.isArray(value);

export const record = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new TypeError("Expected an object");
  }
  return value;
};
export const records = (value: unknown): Record<string, unknown>[] => {
  if (!isList(value) || !value.every(isRecord)) {
    throw new TypeError("Expected a list of objects");
  }
  return value;
};
export const stringValue = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new TypeError("Expected a string");
  }
  return value;
};
export const required = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) {
    throw new Error("Missing required value");
  }
  return value;
};
export const fetchObject = async (
  url: string
): Promise<Record<string, unknown>> => {
  const response = await fetch(url);
  return record(await response.json());
};

/** Run dependent operations in input order, propagating the first failure. */
export const eachInOrder = async <T>(
  values: Iterable<T>,
  visit: (value: T) => Promise<void>
): Promise<void> => {
  const iterator = values[Symbol.iterator]();
  const advance = async (): Promise<void> => {
    const step = iterator.next();
    if (step.done !== true) {
      await visit(step.value);
      await advance();
    }
  };
  await advance();
};

/** Yield one completed poll at a time, so long-running polls retain no promise chain. */
export const pollWhile = async (
  running: () => boolean,
  poll: () => Promise<void>
): Promise<void> => {
  const polls = async function* polls() {
    while (running()) {
      yield poll();
    }
  };
  for await (const _response of polls()) {
    // Advancing the iterator starts the next poll.
  }
};
