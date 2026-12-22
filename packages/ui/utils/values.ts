export const isPresent = <T>(value: T): value is NonNullable<T> =>
  value !== null && value !== undefined;

export const requireValue = <T>(value: T): NonNullable<T> => {
  if (!isPresent(value)) {
    throw new Error("Expected a value");
  }
  return value;
};

// Preserve empty-string and zero fallback semantics when using ??.
export const nonEmpty = <T>(value: T): T | undefined => {
  const present = Boolean(value);
  return present ? value : undefined;
};

export const hasText = (
  value: string | null | undefined
): value is string & { readonly 0: string } => Boolean(value);

// DOM selectors also accept XML elements, which have no dataset.
export const elementData = (
  element: Element | null | undefined
): DOMStringMap => {
  if (element instanceof HTMLElement || element instanceof SVGElement) {
    return element.dataset;
  }
  return {};
};

export const asInstance = <T>(
  value: unknown,
  constructor: abstract new (...args: never[]) => T
): T | null => (value instanceof constructor ? value : null);

export const requireInstance = <T>(
  value: unknown,
  constructor: abstract new (...args: never[]) => T
): T => requireValue(asInstance(value, constructor));

// CSS and SVG lengths can carry units. Keep the leading decimal and its
// optional exponent, returning NaN for keywords such as "auto".
export const numericLength = (value: string): number =>
  Number(
    /^\s*(?<number>[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|Infinity))/iu.exec(
      value
    )?.[1]
  );

export const decimalPrefix = (value: string): number =>
  Number(/^\s*(?<digits>[+-]?\d+)/u.exec(value)?.[1]);

const headingTags = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

export const headingTag = (level: number) => headingTags[level - 1] ?? "h1";

export const choice = <const T extends string>(
  raw: string | null,
  options: readonly T[],
  fallback: T
): T => options.find((option) => option === raw) ?? fallback;

export const stringField = (
  value: Record<string, unknown>,
  key: string
): string => {
  const field = value[key];
  if (typeof field !== "string") {
    throw new TypeError(`Expected string field ${key}`);
  }
  return field;
};

export const unreachable = (value: never): never => {
  throw new Error(`Unhandled case: ${String(value)}`);
};

// A host can handle an action synchronously without reporting an outcome,
// or return a value (including an asynchronous result) to the caller.
export type CallbackResult<T> = ReturnType<(() => void) | (() => T)>;

// DOM position and syntax-highlighting flags are individual powers of two.
export const hasFlag = (bits: number, flag: number): boolean =>
  Math.abs(Math.trunc(bits / flag) % 2) === 1;
