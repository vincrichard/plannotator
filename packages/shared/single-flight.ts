/**
 * Coalesce concurrent async work for the same key without caching its result.
 * A different key starts independently, and a settled operation is never reused.
 */
export class SingleFlight<T> {
  private active: { key: string; promise: Promise<T> } | null = null;

  /** Run an operation or join the currently running operation for the same key. */
  async run(key: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.active;
    if (existing?.key === key) {
      return await existing.promise;
    }

    const promise = operation();
    this.active = { key, promise };
    try {
      return await promise;
    } finally {
      if (this.active?.promise === promise) {
        this.active = null;
      }
    }
  }

  /** Stop new callers from joining the current operation. The operation itself continues. */
  clear(): void {
    this.active = null;
  }
}

/** For a promise whose outcome, or a callback whose call, is deliberately dropped. */
export const ignore = (): undefined => undefined;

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

/** The first answer other than null that `action` gives, asking about one item at a time. */
export const firstAnswer = async <T, R>(
  items: Iterable<T>,
  action: (item: T) => Promise<R | null>
): Promise<R | null> => {
  const steps = async function* steps() {
    for (const item of items) {
      yield action(item);
    }
  };
  for await (const answer of steps()) {
    if (answer !== null) {
      return answer;
    }
  }
  return null;
};
export const fromCallback = async <T = void>(
  register: (
    resolve: (value: T) => void,
    reject: (error: unknown) => void
  ) => void
): Promise<T> => {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  try {
    register(resolve, reject);
  } catch (error) {
    reject(error);
  }
  return await promise;
};

// Use a single 32-bit slot for synchronous integer operations. No intermediate arrays per token.
const word = new Uint32Array(1);
export const intersection = (a: number, b: number): number => {
  word[0] = a;
  Atomics.and(word, 0, b);
  return word[0] ?? 0;
};
export const union = (a: number, b: number): number => {
  word[0] = a;
  Atomics.or(word, 0, b);
  return word[0] ?? 0;
};
export const xor = (a: number, b: number): number => {
  word[0] = a;
  Atomics.xor(word, 0, b);
  return word[0] ?? 0;
};

/** Pull one item only when the preceding operation has finished.
 * @yields {unknown} Each value in sequence.
 */
export const sequential = async function* sequential<T>(items: Iterable<T>) {
  yield* items;
};

/** A bounded sequence of attempts, or unbounded until the consumer stops.
 * @yields {unknown} Each value in sequence.
 */
export const attempts = async function* attempts(
  limit = Number.POSITIVE_INFINITY
) {
  for (let i = 0; i < limit; i += 1) {
    yield i;
  }
};

/** Pull from an asynchronous source until the consumer stops.
 * @yields {unknown} Each value in sequence.
 */
export const repeated = async function* repeated<T>(read: () => Promise<T>) {
  for (;;) {
    yield read();
  }
};
