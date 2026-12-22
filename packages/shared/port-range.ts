/** A whole-string fixed port or inclusive range parsed from configuration. */
export type ParsedPortSelection =
  | { readonly kind: "fixed"; readonly ports: [number] }
  | { readonly kind: "range"; readonly ports: number[] };

/**
 * Parse a fixed TCP port or an inclusive bounded port range.
 *
 * Fixed ports accept 0 for an ephemeral port. Ranges require concrete ports,
 * so both bounds must be between 1 and 65535. Returns null when any part of
 * the trimmed input is malformed or outside those bounds.
 */
export const parsePortSelection = (
  value: string
): ParsedPortSelection | null => {
  const trimmed = value.trim();
  const rangeMatch = /^(?<start>\d+)-(?<end>\d+)$/u.exec(trimmed);

  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (start < 1 || end > 65_535 || start > end) {
      return null;
    }

    return {
      kind: "range",
      ports: Array.from(
        { length: end - start + 1 },
        (_, index) => start + index
      ),
    };
  }

  if (!/^\d+$/u.test(trimmed)) {
    return null;
  }

  const port = Number(trimmed);
  return port <= 65_535 ? { kind: "fixed", ports: [port] } : null;
};
