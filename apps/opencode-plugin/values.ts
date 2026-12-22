export const hasText = (value: string | undefined | null): value is string =>
  typeof value === "string" && value.length > 0;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const isList = (value: unknown): value is unknown[] =>
  Array.isArray(value);

export const isCatchable = (
  value: unknown
): value is { catch: (handler: (reason: unknown) => void) => unknown } =>
  isRecord(value) && typeof value.catch === "function";

export const isCallable = (
  value: unknown
): value is (...args: unknown[]) => unknown => typeof value === "function";

export const parseObject = (text: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) {
    throw new TypeError("Expected a JSON object");
  }
  return value;
};
