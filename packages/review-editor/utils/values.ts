/** String truthiness at optional API and UI boundaries: absent and empty both read as no text. */
export const hasText = (value: string | null | undefined): value is string =>
  Boolean(value);

export const textOr = (
  value: string | null | undefined,
  fallback: string
): string => (hasText(value) ? value : fallback);

/** Number truthiness for optional counts and line numbers: absent, zero and NaN read as none. */
export const hasNumber = (value: number | null | undefined): value is number =>
  Boolean(value);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const noop = (): void => {
  // Intentionally does nothing.
};

export const defined = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) {
    throw new Error("Missing required review data");
  }
  return value;
};

/** Adapt an asynchronous operation to a synchronous UI event handler. */
export const runAsync =
  <Args extends unknown[]>(operation: (...args: Args) => Promise<unknown>) =>
  (...args: Args): void => {
    void operation(...args);
  };

export const instanceOrNull = <T>(
  value: unknown,
  kind: abstract new (...args: never[]) => T
): T | null => (value instanceof kind ? value : null);

export const requireInstance = <T>(
  value: unknown,
  kind: abstract new (...args: never[]) => T
): T => defined(instanceOrNull(value, kind));

export const customStyle = (
  properties: Record<`--${string}`, string | number>
): React.CSSProperties & Record<`--${string}`, string | number> => properties;

export const failReview: (message: string) => never = (message) => {
  throw new Error(message);
};

export const withCleanup = async <T>(
  work: () => Promise<T>,
  cleanup: () => void
): Promise<T> => {
  try {
    return await work();
  } finally {
    cleanup();
  }
};

/** Deliver a result to a side-effect-only handler. Propagate errors to the
 * caller's catch/finally chain. */
export const consume = async <T>(
  pending: Promise<T>,
  apply: (value: T) => unknown
): Promise<void> => {
  const result = apply(await pending);
  if (result instanceof Promise) {
    await result;
  }
};

export const readJson = async (res: Response): Promise<unknown> => {
  const result: unknown = await res.json();
  return result;
};

export const readPixels = (value: string): number =>
  Number(/^[+-]?(?:\d+\.?\d*|\.\d+)/u.exec(value)?.[0] ?? Number.NaN);
