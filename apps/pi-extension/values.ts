export const hasText = (value: string | null | undefined): value is string =>
  value !== undefined && value !== null && value !== "";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A JSON object: a record that is not an array. */
export const isJsonObject = (
  value: unknown
): value is Record<string, unknown> => isRecord(value) && !Array.isArray(value);

export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;

export const isList = (value: unknown): value is unknown[] =>
  Array.isArray(value);

export const required = <T>(value: T | null | undefined): T => {
  if (value === undefined || value === null) {
    throw new TypeError("Expected a value");
  }
  return value;
};

export const nonEmpty = (
  value: string | null | undefined
): string | undefined => (hasText(value) ? value : undefined);

/** The `code` of a Node system error (`"ENOENT"`, `"EEXIST"`), whatever was thrown. */
export const errorCode = (error: unknown): unknown => asRecord(error)?.code;

/** Whether a file mode grants execute permission to anyone (owner, group or other). */
export const isExecutableMode = (mode: number): boolean =>
  /[1357]/u.test((mode % 0o1000).toString(8));

/** The whole number a string starts with (`"12"`, `"12px"`), or NaN. */
export const leadingInteger = (text: string): number =>
  Number(/^\s*[+-]?\d+/u.exec(text)?.[0] ?? Number.NaN);
