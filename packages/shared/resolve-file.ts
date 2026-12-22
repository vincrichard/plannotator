/**
 * Smart markdown file resolution.
 *
 * Resolves a user-provided path to an absolute file path using three strategies:
 * 1. Exact path (absolute or relative to cwd)
 * 2. Case-insensitive relative path search within project root
 * 3. Case-insensitive bare filename search within project root
 *
 * Used by both the CLI (`plannotator annotate`) and the `/api/doc` endpoint.
 */

import { existsSync, readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import nodePath from "node:path";

import { buildAnnotatableTextRegex } from "./annotatable";
import { CODE_FILE_REGEX as CODE_FILE_BASENAME_REGEX } from "./code-file";
import { getExtraMarkdownExtensions } from "./markdown-extensions";
import { required, hasValue } from "./project.ts";
import { sequential } from "./single-flight";

export { CODE_FILE_REGEX, isCodeFilePath } from "./code-file";
export { MAX_ANNOTATABLE_FILE_BYTES } from "./annotatable";
/**
 * Extension predicates re-exported here are the CONFIG-AWARE ones (#1307):
 * they honor the user's `markdownExtensions` on top of the built-in set. The
 * pure built-in constants stay in @plannotator/core/annotatable for browser
 * code; server code must go through these so a configured `.livemd` is
 * accepted everywhere `.md` is.
 */
export {
  getAnnotatableTextRegex,
  getAnnotatableDocRegex,
  getAnnotatableExtensionsHint,
  getExtraMarkdownExtensions,
  isAnnotatableTextPath,
  isAnnotatableDocPath,
} from "./markdown-extensions";

const WINDOWS_DRIVE_PATH_PATTERNS = [
  /^\/cygdrive\/(?<drive>[a-zA-Z])\/(?<rest>.+)$/u,
  /^\/(?<drive>[a-zA-Z])\/(?<rest>.+)$/u,
];

const IGNORED_DIRS = [
  "node_modules/",
  ".git/",
  "dist/",
  "build/",
  ".next/",
  "__pycache__/",
  ".obsidian/",
  ".trash/",
];

const CODE_IGNORED_DIRS = [
  ...IGNORED_DIRS,
  ".turbo/",
  ".cache/",
  "target/",
  "vendor/",
  "coverage/",
  ".venv/",
  ".pytest_cache/",
];

const DEFAULT_FILE_BROWSER_MAX_FILES = 5000;

/**
 * Return the shared file-traversal budget used by resolution, cache warming,
 * and file-browser discovery. Invalid or non-positive overrides fall back to
 * the default.
 */
export const getFileBrowserMaxFiles = (): number => {
  const value = Number(
    /^\s*[+-]?\d+/u.exec(
      process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES ?? ""
    )?.[0]
  );
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_FILE_BROWSER_MAX_FILES;
};

export type ResolveResult =
  | { kind: "found"; path: string }
  | { kind: "not_found"; input: string }
  | { kind: "ambiguous"; input: string; matches: string[] }
  | { kind: "unavailable"; input: string };

const normalizeSeparators = (input: string): string =>
  input.replaceAll("\\", "/");

const stripTrailingSlashes = (input: string): string =>
  input.replace(/\/+$/u, "");

export const expandHomePath = (input: string, home = homedir()): string => {
  if (input === "~") {
    return home;
  }

  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return nodePath.join(home, input.slice(2));
  }

  return input;
};

export const stripWrappingQuotes = (input: string): string => {
  if (input.length < 2) {
    return input;
  }

  const [first] = input;
  const last = input.at(-1);
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return input.slice(1, -1);
  }

  return input;
};

export const normalizeUserPathInput = (
  input: string,
  platform = process.platform
): string => {
  const trimmedInput = input.trim();
  const unquotedInput = stripWrappingQuotes(trimmedInput);
  const expandedInput = expandHomePath(unquotedInput);

  if (platform !== "win32") {
    return expandedInput;
  }

  for (const pattern of WINDOWS_DRIVE_PATH_PATTERNS) {
    const match = expandedInput.match(pattern);
    if (!match) {
      continue;
    }

    const [, driveLetter, rest = ""] = match;
    if (!hasValue(driveLetter)) {
      continue;
    }
    return `${driveLetter.toUpperCase()}:/${rest}`;
  }

  return expandedInput;
};

/** Check if a path looks like a Windows absolute path (e.g. C:\ or C:/) */
const hasWindowsDriveLetter = (input: string): boolean =>
  /^[a-zA-Z]:[/\\]/u.test(input);

const isAbsoluteNormalizedUserPath = (
  input: string,
  platform = process.platform
): boolean => {
  if (hasWindowsDriveLetter(input)) {
    return true;
  }

  return platform === "win32"
    ? nodePath.win32.isAbsolute(input)
    : nodePath.isAbsolute(input);
};

export const isAbsoluteUserPath = (
  input: string,
  platform = process.platform
): boolean =>
  isAbsoluteNormalizedUserPath(
    normalizeUserPathInput(input, platform),
    platform
  );

const resolveAbsolutePath = (
  input: string,
  platform = process.platform
): string =>
  // Use win32.resolve for Windows paths regardless of reported platform
  platform === "win32" || hasWindowsDriveLetter(input)
    ? nodePath.win32.resolve(input)
    : nodePath.resolve(input);

export const resolveUserPath = (
  input: string,
  baseDir = process.cwd(),
  platform = process.platform
): string => {
  const normalizedInput = normalizeUserPathInput(input, platform);
  if (!normalizedInput) {
    return "";
  }
  return isAbsoluteNormalizedUserPath(normalizedInput, platform)
    ? resolveAbsolutePath(normalizedInput, platform)
    : nodePath.resolve(baseDir, normalizedInput);
};

const normalizeComparablePath = (input: string): string =>
  stripTrailingSlashes(normalizeSeparators(resolveUserPath(input)));

export const isWithinProjectRoot = (
  candidate: string,
  projectRoot: string
): boolean => {
  const normalizedCandidate = normalizeComparablePath(candidate);
  const normalizedProjectRoot = normalizeComparablePath(projectRoot);
  return (
    normalizedCandidate === normalizedProjectRoot ||
    normalizedCandidate.startsWith(`${normalizedProjectRoot}/`)
  );
};

const getLowercaseBasename = (input: string): string => {
  const normalizedInput = normalizeSeparators(input);
  return required(normalizedInput.split("/").pop()).toLowerCase();
};

const getLookupKey = (input: string, isBareFilename: boolean): string =>
  isBareFilename ? getLowercaseBasename(input) : input.toLowerCase();

/**
 * The set of files single-file annotate resolution accepts. Wider than
 * markdown proper (#1029): any unambiguously plain-text format renders the
 * way .txt does, plus the user's configured extra markdown extensions
 * (#1307). HTML is excluded — it has its own resolution branch at the call
 * sites.
 */
const isSearchableMarkdownPath = (
  input: string,
  extra: readonly string[]
): boolean => buildAnnotatableTextRegex(extra).test(input.trim());

/** Cross-platform file existence check using Node fs (more reliable than Bun.file in compiled exes) */
const fileExists = (filePath: string): boolean => {
  try {
    return existsSync(filePath);
  } catch {
    return false;
  }
};

interface FileWalkState {
  visitedFiles: number;
  readonly limit: number;
}

/** Recursively walk a directory collecting files matching `fileMatcher`, skipping ignored dirs. */
const walkFiles = (
  dir: string,
  root: string,
  results: string[],
  ignoredDirs: string[],
  fileMatcher: (name: string) => boolean,
  state: FileWalkState
): void => {
  if (state.visitedFiles >= state.limit) {
    return;
  }
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (state.visitedFiles >= state.limit) {
      return;
    }
    if (entry.isDirectory()) {
      if (ignoredDirs.some((d) => d === `${entry.name}/`)) {
        continue;
      }
      try {
        walkFiles(
          nodePath.join(dir, entry.name),
          root,
          results,
          ignoredDirs,
          fileMatcher,
          state
        );
      } catch {
        /* skip dirs we can't read */
      }
    } else if (entry.isFile()) {
      state.visitedFiles += 1;
      if (fileMatcher(entry.name)) {
        const relative = nodePath
          .join(dir, entry.name)
          .slice(root.length + 1)
          .replaceAll("\\", "/");
        results.push(relative);
      }
    }
  }
};

const walkMarkdownFiles = (
  dir: string,
  root: string,
  results: string[],
  ignoredDirs: string[],
  extra: readonly string[]
): void => {
  const matcher = buildAnnotatableTextRegex(extra);
  try {
    walkFiles(dir, root, results, ignoredDirs, (name) => matcher.test(name), {
      visitedFiles: 0,
      limit: getFileBrowserMaxFiles(),
    });
  } catch {
    /* fail soft for markdown — preserves existing behavior */
  }
};

// --- Code-file resolution (async, cached) ---

const FILE_LIST_CACHE_TTL_MS = 30_000;
const fileListCache = new Map<
  string,
  { promise: Promise<string[] | null>; startedAt: number }
>();

const fileListCacheKey = (projectRoot: string, kind: string): string =>
  `${projectRoot}|${kind}`;

const walkCodeFiles = async (
  dir: string,
  root: string,
  results: string[],
  state: FileWalkState
): Promise<void> => {
  if (state.visitedFiles >= state.limit) {
    return;
  }
  const entries = await readdir(dir, { withFileTypes: true });
  for await (const entry of sequential(entries)) {
    if (state.visitedFiles >= state.limit) {
      return;
    }
    if (entry.isDirectory()) {
      if (CODE_IGNORED_DIRS.some((d) => d === `${entry.name}/`)) {
        continue;
      }
      try {
        await walkCodeFiles(
          nodePath.join(dir, entry.name),
          root,
          results,
          state
        );
      } catch {
        /* skip dirs we can't read */
      }
    } else if (entry.isFile()) {
      state.visitedFiles += 1;
      if (CODE_FILE_BASENAME_REGEX.test(entry.name)) {
        const relative = nodePath
          .join(dir, entry.name)
          .slice(root.length + 1)
          .replaceAll("\\", "/");
        results.push(relative);
      }
    }
  }
};

const startCodeWalk = async (projectRoot: string): Promise<string[] | null> => {
  try {
    const results: string[] = [];
    await walkCodeFiles(projectRoot, projectRoot, results, {
      visitedFiles: 0,
      limit: getFileBrowserMaxFiles(),
    });
    return results;
  } catch {
    return null;
  }
};

/**
 * Trigger (or return the in-flight) walk of `projectRoot` for code files.
 * Cached for `FILE_LIST_CACHE_TTL_MS`. Storing a Promise (not a value) makes
 * concurrent callers piggyback on the same walk — first arrival wins.
 *
 * Returns `null` (wrapped in Promise) when the walk fails (perms, etc).
 */
export const warmFileListCache = async (
  projectRoot: string,
  kind: "code"
): Promise<string[] | null> => {
  const key = fileListCacheKey(projectRoot, kind);
  const entry = fileListCache.get(key);
  if (entry && Date.now() - entry.startedAt < FILE_LIST_CACHE_TTL_MS) {
    return await entry.promise;
  }
  const promise = startCodeWalk(projectRoot);
  fileListCache.set(key, { promise, startedAt: Date.now() });
  return await promise;
};

/**
 * Resolve a code-file path within a project root.
 *
 * Strategies:
 *   1. Absolute path → use as-is.
 *   2. Exact relative from project root.
 *   3. If `baseDir` provided, literal `<baseDir>/<input>` existence check —
 *      lets out-of-tree linked docs resolve their own relative references
 *      (e.g. `../script.ts` in `~/notes/foo.md` finds `~/script.ts`).
 *   4. Case-insensitive suffix match against the cached file list:
 *      - bare basename input → match any file with that basename;
 *      - input with `/` → match files whose path equals or ends with `/<input>`
 *        on a segment boundary (so `editor/App.tsx` matches `packages/editor/App.tsx`
 *        but not `myeditor/App.tsx`).
 *
 * `..` segments in the input are honored: only `./` is stripped before suffix
 * matching. `../foo.ts` without a `baseDir` correctly falls through to
 * not_found rather than fabricating a match against `foo.ts` somewhere in cwd.
 */
export const resolveCodeFile = async (
  input: string,
  projectRoot: string,
  baseDir?: string
): Promise<ResolveResult> => {
  const originalInput = input.trim();
  const unquotedInput = stripWrappingQuotes(originalInput);
  const normalizedInput = normalizeUserPathInput(unquotedInput);
  const searchInput = normalizeSeparators(normalizedInput);

  if (!searchInput) {
    return { kind: "not_found", input: originalInput };
  }

  if (isAbsoluteNormalizedUserPath(normalizedInput)) {
    const absolutePath = resolveAbsolutePath(normalizedInput);
    if (fileExists(absolutePath)) {
      return { kind: "found", path: absolutePath };
    }
    return { kind: "not_found", input: originalInput };
  }

  const fromRoot = nodePath.resolve(projectRoot, searchInput);
  if (isWithinProjectRoot(fromRoot, projectRoot) && fileExists(fromRoot)) {
    return { kind: "found", path: fromRoot };
  }

  if (hasValue(baseDir)) {
    const fromBase = nodePath.resolve(baseDir, searchInput);
    if (fileExists(fromBase)) {
      return { kind: "found", path: fromBase };
    }
  }

  const fileList = await warmFileListCache(projectRoot, "code");
  if (fileList === null) {
    return { kind: "unavailable", input: originalInput };
  }

  // Strip leading `./` so suffix matching works on inputs like
  // `./editor/App.tsx` — file list entries never carry that segment.
  // `../` is intentionally NOT stripped: `..` is meaningful (escape parent),
  // not noise. If we can't honor it via baseDir, the input has no
  // suffix-match equivalent in the in-tree file list.
  const cleanedInput = searchInput.replace(/^(?:\.\/)+/u, "");
  if (!cleanedInput || cleanedInput.startsWith("../")) {
    return { kind: "not_found", input: originalInput };
  }
  const target = cleanedInput.toLowerCase();
  const isBareFilename = !cleanedInput.includes("/");
  const matches: string[] = [];

  for (const f of fileList) {
    const fl = f.toLowerCase();
    if (isBareFilename) {
      const base = fl.split("/").pop();
      if (base === target) {
        matches.push(nodePath.resolve(projectRoot, f));
      }
    } else if (fl === target || fl.endsWith(`/${target}`)) {
      matches.push(nodePath.resolve(projectRoot, f));
    }
  }

  const [onlyMatch] = matches;
  if (matches.length === 1 && onlyMatch !== undefined) {
    return { kind: "found", path: onlyMatch };
  }
  if (matches.length > 1) {
    return { kind: "ambiguous", input: originalInput, matches };
  }
  return { kind: "not_found", input: originalInput };
};

/**
 * Resolve a markdown file path within a project root.
 *
 * @param input - User-provided path (absolute, relative, or bare filename)
 * @param projectRoot - Project root directory to search within
 */
const resolveMarkdownFileCore = (
  input: string,
  projectRoot: string,
  extra: readonly string[]
): ResolveResult => {
  const normalizedInput = normalizeUserPathInput(input);
  const searchInput = normalizeSeparators(normalizedInput);
  const isBareFilename = !searchInput.includes("/");
  const targetLookupKey = getLookupKey(searchInput, isBareFilename);

  // Restrict to annotatable plain-text files (markdown + config formats)
  if (!isSearchableMarkdownPath(normalizedInput, extra)) {
    return { kind: "not_found", input };
  }

  // 1. Absolute path — use as-is (no project root restriction;
  //    the user explicitly typed the full path)
  if (isAbsoluteNormalizedUserPath(normalizedInput)) {
    const absolutePath = resolveAbsolutePath(normalizedInput);
    if (fileExists(absolutePath)) {
      return { kind: "found", path: absolutePath };
    }
    return { kind: "not_found", input };
  }

  // 2. Exact relative path from project root. An explicit path the user
  //    typed (one containing a separator, including `../` that escapes the
  //    root) is honored when it exists — the same trust already extended to
  //    absolute paths above. Bare filenames stay restricted to the fuzzy
  //    in-root search below so a stray `notes.md` can't resolve to a parent.
  const fromRoot = nodePath.resolve(projectRoot, searchInput);
  if (
    fileExists(fromRoot) &&
    (isWithinProjectRoot(fromRoot, projectRoot) || searchInput.includes("/"))
  ) {
    return { kind: "found", path: fromRoot };
  }

  // 3. Case-insensitive search (only scan markdown files)
  const allFiles: string[] = [];
  walkMarkdownFiles(projectRoot, projectRoot, allFiles, IGNORED_DIRS, extra);
  const matches: string[] = [];

  for (const match of allFiles) {
    const normalizedMatch = normalizeSeparators(match);
    const matchLookupKey = getLookupKey(normalizedMatch, isBareFilename);

    if (matchLookupKey === targetLookupKey) {
      const full = nodePath.resolve(projectRoot, normalizedMatch);
      if (isWithinProjectRoot(full, projectRoot)) {
        matches.push(full);
      }
    }
  }

  const [onlyMatch] = matches;
  if (matches.length === 1 && onlyMatch !== undefined) {
    return { kind: "found", path: onlyMatch };
  }
  if (matches.length > 1) {
    const projectRootPrefix = `${normalizeComparablePath(projectRoot)}/`;
    const relative = matches.map((match) =>
      normalizeComparablePath(match).replace(projectRootPrefix, "")
    );
    return { kind: "ambiguous", input, matches: relative };
  }

  return { kind: "not_found", input };
};

/**
 * Resolve a markdown file path within a project root.
 *
 * @param input - User-provided path (absolute, relative, or bare filename)
 * @param projectRoot - Project root directory to search within
 * @param options.extraMarkdownExtensions - Configured extra markdown
 *   extensions (#1307). Defaults to the process-wide set resolved from
 *   `config.json`; pass an explicit list to resolve against a specific one.
 */
export const resolveMarkdownFile = (
  input: string,
  projectRoot: string,
  options?: { extraMarkdownExtensions?: readonly string[] }
): ResolveResult => {
  const originalInput = input.trim();
  const unquotedInput = stripWrappingQuotes(originalInput);
  const extra =
    options?.extraMarkdownExtensions ?? getExtraMarkdownExtensions();

  const primary = resolveMarkdownFileCore(unquotedInput, projectRoot, extra);
  if (primary.kind === "found") {
    return primary;
  }
  if (primary.kind === "ambiguous") {
    return { ...primary, input: originalInput };
  }

  if (!unquotedInput.startsWith("@")) {
    return { kind: "not_found", input: originalInput };
  }

  const normalizedInput = unquotedInput.replace(/^@+/u, "");
  if (!normalizedInput) {
    return { kind: "not_found", input: originalInput };
  }

  const fallback = resolveMarkdownFileCore(normalizedInput, projectRoot, extra);
  if (fallback.kind === "found") {
    return fallback;
  }
  if (fallback.kind === "ambiguous") {
    return { ...fallback, input: originalInput };
  }

  return { kind: "not_found", input: originalInput };
};

/**
 * Check if a directory contains at least one file matching the given extensions.
 * Used to validate folder annotation targets.
 *
 * @param dirPath - Directory to search
 * @param excludedDirs - Directory names to skip (with trailing slash, e.g. "node_modules/")
 * @param extensions - Regex to match file extensions (default: markdown only)
 */
export const hasMarkdownFiles = (
  dirPath: string,
  excludedDirs: string[] = IGNORED_DIRS,
  extensions = /\.mdx?$/iu
): boolean => {
  const state: FileWalkState = {
    visitedFiles: 0,
    limit: getFileBrowserMaxFiles(),
  };

  const walk = (dir: string): boolean => {
    if (state.visitedFiles >= state.limit) {
      return false;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (state.visitedFiles >= state.limit) {
        return false;
      }
      if (entry.isDirectory()) {
        if (excludedDirs.some((d) => d === `${entry.name}/`)) {
          continue;
        }
        if (walk(nodePath.join(dir, entry.name))) {
          return true;
        }
      } else if (entry.isFile()) {
        state.visitedFiles += 1;
        if (extensions.test(entry.name)) {
          return true;
        }
      }
    }
    return false;
  };
  return walk(dirPath);
};
