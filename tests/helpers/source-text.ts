/**
 * For tests that pin a guarantee only the source text can show. They compare
 * code, not layout, so a formatter must not be able to break or bypass them.
 */

/** Source with one quote style and no whitespace, optional commas or `/>`. */
export const normalizeSource = (source: string): string =>
  source
    .replaceAll('"', "'")
    .replaceAll(/\s+/gu, "")
    .replaceAll(/,(?=[)\]}])|;(?=\})|\/(?=>)/gu, "");

/** The normalized arguments of every `name(...)` call in `source`. */
export const callArguments = (source: string, name: string): string[] => {
  const text = normalizeSource(source);
  const calls: string[] = [];
  const opener = `${name}(`;
  let from = text.indexOf(opener);
  while (from !== -1) {
    const start = from + opener.length;
    let end = start;
    for (let depth = 1; end < text.length; end += 1) {
      if (text[end] === "(") {
        depth += 1;
      } else if (text[end] === ")") {
        depth -= 1;
      }
      if (depth === 0) {
        break;
      }
    }
    calls.push(text.slice(start, end));
    from = text.indexOf(opener, start);
  }
  return calls;
};
