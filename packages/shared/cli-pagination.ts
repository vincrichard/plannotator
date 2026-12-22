/**
 * Parse output of `gh api --paginate` / `glab api --paginate`.
 *
 * Both CLIs concatenate pages as adjacent JSON arrays (`[...][...]`) which is
 * not valid JSON. Walk the output, split it into top-level arrays, and merge
 * them. Single-page output (the common case) round-trips through the same path.
 */
export const parsePaginatedArray = <T>(stdout: string): T[] => {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return [];
  }

  const slices: string[] = [];
  let depth = 0;
  let inString = false;
  let escape = false;
  let start = -1;

  const collectPages = () => {
    for (let i = 0; i < trimmed.length; i += 1) {
      const c = trimmed[i];
      if (inString) {
        if (escape) {
          escape = false;
        } else if (c === "\\") {
          escape = true;
        } else if (c === '"') {
          inString = false;
        }
        continue;
      }
      if (c === '"') {
        inString = true;
        continue;
      }
      if (c === "[" || c === "{") {
        if (depth === 0 && c === "[") {
          start = i;
        }
        depth += 1;
      } else if (c === "]" || c === "}") {
        depth -= 1;
        if (depth === 0 && c === "]" && start !== -1) {
          slices.push(trimmed.slice(start, i + 1));
          start = -1;
        }
      }
    }
  };
  collectPages();

  if (slices.length === 0) {
    const page: unknown = JSON.parse(trimmed);
    if (!Array.isArray(page)) {
      throw new TypeError("Expected a JSON array");
    }
    return page.map((item: T) => item);
  }

  const merged: T[] = [];
  for (const slice of slices) {
    const page: unknown = JSON.parse(slice);
    if (Array.isArray(page)) {
      merged.push(...page.map((entry: T) => entry));
    }
  }
  return merged;
};
