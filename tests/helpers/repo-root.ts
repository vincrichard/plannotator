import { existsSync } from "node:fs";
import nodePath from "node:path";

const { dirname, join } = nodePath;

/**
 * The repository root, looked up from the working directory. The Playwright
 * specs load as CommonJS, where `import.meta` does not exist.
 */
export const repoRootFrom = (start: string): string => {
  if (existsSync(join(start, "tests", "e2e", "playwright.config.ts"))) {
    return start;
  }
  const parent = dirname(start);
  if (parent === start) {
    throw new Error("Run the Playwright specs from inside the repository");
  }
  return repoRootFrom(parent);
};

export const repoRoot = repoRootFrom(process.cwd());
