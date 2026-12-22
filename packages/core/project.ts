/// <reference lib="es2023.array" />
/**
 * Project Utility — Pure Functions
 *
 * String sanitization and path extraction helpers.
 * Runtime-agnostic: no Bun or Node-specific APIs.
 */

/**
 * Sanitize a string for use as a tag
 * - lowercase
 * - replace spaces/underscores with hyphens
 * - remove special characters
 * - trim to reasonable length
 */
export const sanitizeTag = (name: string): string | null => {
  if (!name || typeof name !== "string") {
    return null;
  }

  const sanitized = name
    .toLowerCase()
    .trim()
    // spaces/underscores -> hyphens
    .replaceAll(/[\s_]+/gu, "-")
    // remove special chars
    .replaceAll(/[^a-z0-9-]/gu, "")
    // collapse multiple hyphens
    .replaceAll(/-+/gu, "-")
    // trim leading/trailing hyphens
    .replaceAll(/^-|-$/gu, "")
    // max 30 chars
    .slice(0, 30);

  return sanitized.length >= 2 ? sanitized : null;
};

/**
 * Extract repo name from a git root path
 */
export const extractRepoName = (gitRootPath: string): string | null => {
  if (!gitRootPath || typeof gitRootPath !== "string") {
    return null;
  }

  // remove trailing slashes
  const trimmed = gitRootPath.trim().replace(/\/+$/u, "");
  const parts = trimmed.split("/");
  const name = parts.at(-1) ?? "";

  return sanitizeTag(name);
};

/**
 * Extract directory name from a path
 */
export const extractDirName = (path: string): string | null => {
  if (!path || typeof path !== "string") {
    return null;
  }

  const trimmed = path.trim().replace(/\/+$/u, "");
  if (trimmed === "" || trimmed === "/") {
    return null;
  }

  const parts = trimmed.split("/");
  const name = parts.at(-1) ?? "";

  // Skip generic names
  const skipNames = new Set(["home", "users", "user", "root", "tmp", "var"]);
  if (skipNames.has(name.toLowerCase())) {
    return null;
  }

  return sanitizeTag(name);
};

/**
 * Extract hostname from a URL string, or return the original string on failure.
 */
export const hostnameOrFallback = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/** Check a required value at the point where an invariant is relied upon. */
export const required = <T>(value: T | null | undefined): T => {
  if (value === undefined || value === null) {
    throw new Error("Missing required value");
  }
  return value;
};

/** Preserve truthiness checks on optional fields, including empty strings and zero. */
export const hasValue = <T>(value: T): value is NonNullable<T> =>
  Boolean(value);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const requireRecord = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new TypeError("Expected an object");
  }
  return value;
};
