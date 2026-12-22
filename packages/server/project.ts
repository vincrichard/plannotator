import { hasValue } from "@plannotator/core/project";
import {
  sanitizeTag as sanitizeProjectTag,
  extractRepoName,
  extractDirName,
} from "@plannotator/shared/project";
/**
 * Project Detection Utility
 *
 * Detects the current project name for tagging plans.
 * Priority: git repo name > directory name > null
 *
 * Pure string functions re-exported from @plannotator/shared/project.
 * detectProjectName() is Bun-specific (uses Bun.$).
 */
import { $ } from "bun";

export { extractRepoName, extractDirName } from "@plannotator/shared/project";

/**
 * Detect project name from current context
 *
 * Priority:
 * 1. Git repository name (most reliable)
 * 2. Current directory name (fallback)
 * 3. null (if nothing useful found)
 */
export const detectProjectName = async (
  cwd = process.cwd()
): Promise<string | null> => {
  // Try git repo name first
  try {
    const result = await $`git rev-parse --show-toplevel`
      .cwd(cwd)
      .quiet()
      .nothrow();
    if (result.exitCode === 0) {
      const repoName = extractRepoName(result.stdout.toString());
      if (hasValue(repoName)) {
        return repoName;
      }
    }
  } catch {
    // Git not available or not in a repo - continue to fallback
  }

  // Fallback to current directory name
  try {
    const dirName = extractDirName(cwd);
    if (hasValue(dirName)) {
      return dirName;
    }
  } catch {
    // process.cwd() failed (rare)
  }

  return null;
};
export const sanitizeTag = (name: string | null | undefined) =>
  name === null || name === undefined ? null : sanitizeProjectTag(name);
