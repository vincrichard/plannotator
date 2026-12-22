/**
 * Quoting one line of source in a search result, and finding that line again
 * in a file. Both halves live here because they must agree: the server quotes,
 * the browser matches. Browser-safe and dependency-free.
 */

const MAX_QUOTE_CHARS = 200;

export interface SourceLineQuote {
  snippet: string;
  /** Present only when `snippet` is cut: identifies the whole line, which shares its start with others. */
  lineHash?: string;
}

/** A leading BOM is part of the file's bytes, but never of what a search quotes. */
const normalized = (line: string) => line.replace(/^\uFEFF/u, "").trimEnd();

/** 64 bits of FNV-1a over UTF-16 units: tells lines apart, proves nothing. */
const hashLine = (text: string): string => {
  let a = 0x81_1c_9d_c5;
  let b = 0x01_00_01_93;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    a = Math.imul(a ^ unit, 0x01_00_01_93);
    b = Math.imul(b ^ unit, 0x85_eb_ca_6b);
  }
  return [a, b]
    .map((half) => (half >>> 0).toString(16).padStart(8, "0"))
    .join("");
};

export const quoteSourceLine = (line: string): SourceLineQuote => {
  const text = normalized(line);
  return text.length > MAX_QUOTE_CHARS
    ? {
        snippet: `${text.slice(0, MAX_QUOTE_CHARS)}…`,
        lineHash: hashLine(text),
      }
    : { snippet: text };
};

/**
 * Whether a source line is the one a quote was taken from. "prefix" means only
 * that its start matches a cut quote that carries no hash: other lines may too.
 */
export const matchSourceLine = (
  line: string | null | undefined,
  quote: SourceLineQuote
): "line" | "prefix" | null => {
  if (line == null) {
    return null;
  }
  const text = normalized(line);
  const snippet = quote.snippet.trimEnd();
  // First, since another line can spell out the cut quote, its "…" included.
  if (quote.lineHash !== undefined && hashLine(text) !== quote.lineHash) {
    return null;
  }
  if (text === snippet) {
    return "line";
  }
  if (
    snippet.length !== MAX_QUOTE_CHARS + 1 ||
    !snippet.endsWith("…") ||
    !text.startsWith(snippet.slice(0, -1))
  ) {
    return null;
  }
  return quote.lineHash === undefined ? "prefix" : "line";
};
