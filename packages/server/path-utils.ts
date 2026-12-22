/**
 * Strip a cwd prefix from an absolute path to get a repo-relative path.
 * Used by review agent transforms to convert absolute file paths from
 * agent output into diff-compatible relative paths.
 *
 * Uses path.relative for cross-platform support (Windows backslashes)
 * and normalizes to forward slashes for git diff path matching.
 */
import nodePath from "node:path";

import { hasValue } from "@plannotator/core/project";

const { relative } = nodePath;

export const toRelativePath = (absolutePath: string, cwd?: string): string => {
  if (!hasValue(cwd)) {
    return absolutePath;
  }
  const rel = relative(cwd, absolutePath);
  // Don't relativize if the result goes outside cwd (different drive, symlink escape)
  if (rel.startsWith("..")) {
    return absolutePath;
  }
  // Normalize to forward slashes for diff path matching
  return rel.replaceAll("\\", "/");
};

/** Retain truthy fallback semantics for optional paths and other settings. */
export const nonEmpty = <T>(value: T): T | undefined =>
  hasValue(value) ? value : undefined;
