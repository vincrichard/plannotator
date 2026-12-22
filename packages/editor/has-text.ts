/** Preserve string truthiness at optional API and UI boundaries, including whitespace. */
export const hasText = (value: string | null | undefined): value is string =>
  Boolean(value);

export const textOr = (
  value: string | null | undefined,
  fallback: string
): string => (hasText(value) ? value : fallback);
