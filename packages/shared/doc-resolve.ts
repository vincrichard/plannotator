/**
 * Document resolution and containment for `/api/doc` and `/api/doc/exists`,
 * shared by the Bun and node:http servers.
 *
 * Resolving which file a path names is separated from reading it so
 * authorization sits on one seam: every reachable path comes from
 * `resolveDocTarget`, and `isPathAllowed` alone decides whether it is served.
 * Resolution may `stat`; it never reads contents (`readPlanFile` reads the
 * plan file once, at server start).
 *
 * Plan review adds one path outside the roots: when the harness reports the
 * plan's own file (Claude Code writes it under `~/.claude/plans/`),
 * `resolvePlanLinkedDoc` serves the documents the plan links from that
 * directory. Only exact link targets are served, the directory never becomes
 * an allowed root, and a named file there shadows a project document of the
 * same relative name. That base is not used for root resolution.
 */

import { readFileSync, realpathSync, statSync } from "node:fs";
import nodePath from "node:path";

import { parseCodePath } from "./code-file";
import type { ParsedCodePath } from "./code-file";
import { hasValue } from "./project.ts";
import {
  getAnnotatableDocRegex,
  getExtraMarkdownExtensions,
  isAbsoluteUserPath,
  isAnnotatableTextPath,
  isCodeFilePath,
  isWithinProjectRoot,
  MAX_ANNOTATABLE_FILE_BYTES,
  resolveCodeFile,
  resolveMarkdownFile,
  resolveUserPath,
} from "./resolve-file";

/** How a resolved file is rendered: an annotatable document, or a code-file popout. */
export type DocRender = "document" | "code";

export type DocResolution =
  | { kind: "file"; path: string; render: "document" }
  | { kind: "file"; path: string; render: "code"; code: ParsedCodePath }
  // `path` is set when the input named one path that does not exist; it is
  // gated like a found path so an escaping name is denied, not reported absent.
  | { kind: "not_found"; input: string; path?: string }
  | { kind: "ambiguous"; input: string; matches: string[]; render: DocRender }
  | { kind: "unavailable"; input: string };

export interface DocResolveOptions {
  /** Base directory for relative paths, already vetted by `getTrustedBaseDir`. */
  base?: string | null;
  /** `?doc=1`. Renders annotatable plain text for extensions that overlap code files. */
  forceDoc?: boolean;
  roots: string[];
}

export interface DocErrorPayload {
  status: number;
  body: Record<string, unknown>;
}

export const DOC_ACCESS_DENIED: DocErrorPayload = {
  status: 403,
  body: { error: "Access denied: path is outside project root" },
};

export const DOC_TOO_LARGE: DocErrorPayload = {
  status: 413,
  body: { error: "File too large (max 2MB)" },
};

/**
 * Realpath the deepest existing ancestor and re-join the rest, so a candidate
 * whose leaf need not exist still resolves through symlinked parents. Any
 * failure other than a missing entry fails closed.
 */
const realpathAllowingMissingLeaf = (candidate: string): string | null => {
  if (!candidate) {
    return null;
  }
  let current = candidate;
  const missing: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return missing.length > 0 ? nodePath.join(real, ...missing) : real;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      )) {
        return null;
      }
      const parent = nodePath.dirname(current);
      if (parent === current) {
        return null;
      }
      missing.unshift(nodePath.basename(current));
      current = parent;
    }
  }
};

export const getAllowedRootPaths = (options?: {
  rootPath?: string;
  rootPaths?: string[];
}): string[] => {
  const rawRoots = hasValue(options?.rootPaths?.length)
    ? options.rootPaths
    : [options?.rootPath ?? process.cwd()];
  const roots: string[] = [];
  const addRoot = (root: string) => {
    const resolved = resolveUserPath(root);
    if (!resolved) {
      return;
    }
    if (!roots.includes(resolved)) {
      roots.push(resolved);
    }
    // A root reachable through a symlink contributes both spellings, or a
    // request naming either one fails the half it does not match.
    const real = realpathAllowingMissingLeaf(resolved);
    if (hasValue(real) && !roots.includes(real)) {
      roots.push(real);
    }
  };
  for (const root of rawRoots) {
    if (typeof root !== "string" || root.length === 0) {
      continue;
    }
    addRoot(root);
  }
  if (roots.length === 0) {
    addRoot(process.cwd());
  }
  return roots;
};

/**
 * The containment gate: a path must sit inside an allowed root both as written
 * and after symlink resolution. Lexical containment alone reads a symlink
 * planted under a root through to whatever it points at.
 *
 * Path-based, so it does not survive a local writer swapping the path between
 * this check and the reader's open.
 */
export const isPathAllowed = (candidate: string, roots: string[]): boolean => {
  if (!candidate) {
    return false;
  }
  if (!roots.some((root) => isWithinProjectRoot(candidate, root))) {
    return false;
  }
  const real = realpathAllowingMissingLeaf(candidate);
  if (!hasValue(real)) {
    return false;
  }
  return roots.some((root) => isWithinProjectRoot(real, root));
};

export const getTrustedBaseDir = (
  base: string | null | undefined,
  roots: string[]
): string | null => {
  if (!hasValue(base)) {
    return null;
  }
  const resolvedBase = resolveUserPath(base);
  return isPathAllowed(resolvedBase, roots) ? resolvedBase : null;
};

/**
 * A plan file on disk whose contents match the plan under review. Its
 * directory serves the documents the plan links, but is never an allowed root.
 */
export interface PlanFile {
  dir: string;
  /** The plan's link targets, computed once (`planLinkTargets`). */
  targets: Set<string>;
}

// A link target and a requested path compare equal after this: no fragment or
// query, percent-decoded, and `./` or `a/../` segments collapsed.
const normalizeLinkTarget = (target: string): string => {
  let path = target.trim().replace(/[?#].*$/u, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape stays literal.
  }
  return path ? nodePath.posix.normalize(path) : "";
};

// Code renders as text, so a link written inside a fence or a code span is not
// one. A line scan rather than one regex: a fence regex backtracks
// quadratically on a long run of backticks or tildes.
const stripCode = (plan: string): string => {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of plan.split("\n")) {
    const opener = /^ {0,3}(?<fence>`{3,}|~{3,})(?<info>.*)$/u.exec(line);
    const openFence = opener?.[1];
    const openInfo = opener?.[2];
    if (fence !== null) {
      if (
        openFence !== undefined &&
        openInfo !== undefined &&
        openFence.startsWith(fence.slice(0, 1)) &&
        openFence.length >= fence.length &&
        !openInfo.trim()
      ) {
        fence = null;
      }
      continue;
    }
    // A backtick fence's info string cannot contain a backtick (CommonMark).
    if (
      openFence !== undefined &&
      openInfo !== undefined &&
      !(openFence.startsWith("`") && openInfo.includes("`"))
    ) {
      fence = openFence;
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").replaceAll(/`[^`\n]*`/gu, "");
};

// Wiki-link targets without an extension open as `.md`, as the renderer does.
const WIKI_LINK_DOC_EXTENSION = /\.(?:mdx?|txt|html?)$/iu;

/**
 * The link targets the plan text makes clickable: markdown links
 * `[label](target)`, wiki links `[[target]]` / `[[target|label]]`, and
 * `href` attributes in raw HTML. Plain mentions of a filename do not count,
 * and neither does a longer name that contains the requested one, or a link
 * written inside code.
 */
export const planLinkTargets = (plan: string): Set<string> => {
  const targets = new Set<string>();
  const text = stripCode(plan);
  const add = (target: string) => {
    const normalized = normalizeLinkTarget(target);
    if (normalized) {
      targets.add(normalized);
    }
  };
  // One level of balanced parentheses, as the renderer allows in a destination.
  for (const match of text.matchAll(
    /\]\((?<target>(?:[^()\n]|\([^()\n]*\))+)\)/gu
  )) {
    if (match[1] !== undefined) {
      add(match[1]);
    }
  }
  for (const match of text.matchAll(
    /\[\[(?<target>[^\]|[\n]+)(?:\|[^\]\n]+)?\]\]/gu
  )) {
    if (match[1] === undefined) {
      continue;
    }
    const target = match[1].trim();
    const hasExtension =
      WIKI_LINK_DOC_EXTENSION.test(target) ||
      getExtraMarkdownExtensions().some((ext) =>
        target.toLowerCase().endsWith(ext)
      );
    add(hasExtension ? target : `${target}.md`);
  }
  for (const match of text.matchAll(
    /\bhref\s*=\s*(?:"(?<double>[^"\n]*)"|'(?<single>[^'\n]*)')/giu
  )) {
    const href = match[1] ?? match[2];
    if (href !== undefined) {
      add(href);
    }
  }
  return targets;
};

/**
 * Read a harness-supplied plan path, returning null unless the file holds the
 * plan under review. The path is model-generated tool input, so without the
 * content check it could name any directory as the plan's own.
 */
export const readPlanFile = (
  planFilePath: unknown,
  plan: string
): PlanFile | null => {
  if (typeof planFilePath !== "string" || !plan) {
    return null;
  }
  if (!isAbsoluteUserPath(planFilePath) || !/\.md$/iu.test(planFilePath)) {
    return null;
  }
  const path = resolveUserPath(planFilePath);
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_ANNOTATABLE_FILE_BYTES) {
      return null;
    }
    if (readFileSync(path, "utf-8").trimEnd() !== plan.trimEnd()) {
      return null;
    }
    const real = realpathSync(path);
    return { dir: nodePath.dirname(real), targets: planLinkTargets(plan) };
  } catch {
    return null;
  }
};

/** Whether `base` is the plan file's directory, the base the plan review client sends. */
export const isPlanDirBase = (
  base: string | null | undefined,
  planFile: PlanFile | null | undefined
): boolean =>
  !!planFile && hasValue(base) && resolveUserPath(base) === planFile.dir;

const isReadableFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * A document the plan links relative to its own directory. Only a relative
 * path that is exactly one of the plan's link targets is served, and it must
 * stay inside that directory after symlink resolution, so the directory's
 * other files (other plans in `~/.claude/plans/`) stay unreachable.
 *
 * This runs before root resolution, so a linked file beside the plan shadows
 * a project document of the same relative name.
 */
export const resolvePlanLinkedDoc = (
  requestedPath: string,
  base: string | null | undefined,
  planFile: PlanFile | null | undefined
): string | null => {
  if (!planFile || !isPlanDirBase(base, planFile)) {
    return null;
  }
  // Everything below reads the normalized key, never the raw request: the raw
  // string's `?` or `#` suffix would still reach the path join, where
  // `linked.md?/../other.md` collapses to a sibling the plan never linked.
  const key = normalizeLinkTarget(requestedPath);
  if (!key || isAbsoluteUserPath(key)) {
    return null;
  }
  if (!getAnnotatableDocRegex().test(key) && !/\.html?$/iu.test(key)) {
    return null;
  }
  if (!planFile.targets.has(key)) {
    return null;
  }
  const candidate = resolveUserPath(key, planFile.dir);
  if (!isPathAllowed(candidate, [planFile.dir])) {
    return null;
  }
  return isReadableFile(candidate) ? candidate : null;
};

export type ResolveAllowedDocPathResult =
  | { kind: "resolved"; path: string }
  | { kind: "denied" };

/**
 * Resolve a path through the same gate `/api/doc` uses, for callers needing the
 * canonical contained path without reading the file. The annotate version
 * endpoints derive a history slug from it, since the history dir lookup joins
 * the slug into a path unsanitized.
 */
export const resolveAllowedDocPath = (
  requestedPath: string,
  base: string | null,
  options?: { rootPaths?: string[] }
): ResolveAllowedDocPathResult => {
  const allowedRoots = getAllowedRootPaths(options);
  const resolvedBase = getTrustedBaseDir(base, allowedRoots);
  const candidate = resolveUserPath(requestedPath, resolvedBase ?? undefined);
  return isPathAllowed(candidate, allowedRoots)
    ? { kind: "resolved", path: candidate }
    : { kind: "denied" };
};

export const relativizeToAllowedRoots = (
  path: string,
  roots: string[]
): string => {
  for (const root of roots) {
    const prefix = `${root}/`;
    if (path.startsWith(prefix)) {
      return path.slice(prefix.length);
    }
    if (path === root) {
      return ".";
    }
  }
  return path;
};

// A symlinked root is searched under both spellings; the same file found twice
// that way is one match, not an ambiguity.
const matchKey = (path: string): string => {
  if (!isAbsoluteUserPath(path)) {
    return path;
  }
  return realpathAllowingMissingLeaf(path) ?? path;
};

export type RootSearchResult =
  | { kind: "found"; path: string }
  | { kind: "not_found" }
  | { kind: "ambiguous"; matches: string[] }
  | { kind: "unavailable" };

const collectRootSearch = (
  found: Map<string, string>,
  ambiguous: Map<string, string>,
  results: readonly {
    root: string;
    result: ReturnType<typeof resolveMarkdownFile>;
  }[]
): boolean => {
  let unavailable = false;
  for (const { root, result } of results) {
    if (result.kind === "found") {
      if (!isWithinProjectRoot(result.path, root)) {
        continue;
      }
      const key = matchKey(result.path);
      if (!found.has(key)) {
        found.set(key, result.path);
      }
    } else if (result.kind === "ambiguous") {
      for (const match of result.matches) {
        const key = matchKey(match);
        if (!ambiguous.has(key)) {
          ambiguous.set(key, match);
        }
      }
    } else if (result.kind === "unavailable") {
      unavailable = true;
    }
  }
  return unavailable;
};

const summarizeRootSearch = (
  found: Map<string, string>,
  ambiguous: Map<string, string>,
  unavailable: boolean
): RootSearchResult => {
  const [onlyFound] = found.values();
  if (found.size === 1 && onlyFound !== undefined) {
    return { kind: "found", path: onlyFound };
  }
  if (found.size > 1) {
    return { kind: "ambiguous", matches: [...found.values()] };
  }
  if (ambiguous.size > 0) {
    return { kind: "ambiguous", matches: [...ambiguous.values()] };
  }
  if (unavailable) {
    return { kind: "unavailable" };
  }
  return { kind: "not_found" };
};

export const resolveCodeFileInRoots = async (
  input: string,
  roots: string[],
  baseDir: string | null
): Promise<RootSearchResult> => {
  const results = await Promise.all(
    roots.map(async (root) => {
      const rootBase =
        hasValue(baseDir) && isWithinProjectRoot(baseDir, root)
          ? baseDir
          : undefined;
      return { root, result: await resolveCodeFile(input, root, rootBase) };
    })
  );
  const found = new Map<string, string>();
  const ambiguous = new Map<string, string>();
  const unavailable = collectRootSearch(found, ambiguous, results);
  return summarizeRootSearch(found, ambiguous, unavailable);
};

const searchMarkdownFile = (
  input: string,
  roots: string[]
): RootSearchResult => {
  const results = roots.map((root) => ({
    root,
    result: resolveMarkdownFile(input, root),
  }));
  const found = new Map<string, string>();
  const ambiguous = new Map<string, string>();
  const unavailable = collectRootSearch(found, ambiguous, results);
  return summarizeRootSearch(found, ambiguous, unavailable);
};

/** The returned path is not authorized here. */
export const resolveDocTarget = async (
  requestedPath: string,
  options: DocResolveOptions
): Promise<DocResolution> => {
  const { roots } = options;
  const base = options.base ?? null;
  const [projectRoot] = roots;
  const docExtensions = getAnnotatableDocRegex();
  const wantsDocRender = (path: string) =>
    docExtensions.test(path) &&
    (options.forceDoc === true || !isCodeFilePath(path));

  // Relative to the source document's own directory (annotate sibling links).
  if (
    hasValue(base) &&
    !isAbsoluteUserPath(requestedPath) &&
    wantsDocRender(requestedPath)
  ) {
    const fromBase = resolveUserPath(requestedPath, base);
    // An escaping name means only itself, so it never falls through.
    if (!roots.some((root) => isWithinProjectRoot(fromBase, root))) {
      return { kind: "not_found", input: requestedPath, path: fromBase };
    }
    if (isReadableFile(fromBase)) {
      return { kind: "file", path: fromBase, render: "document" };
    }
  }

  // resolveMarkdownFile only handles plain text, so HTML resolves directly.
  if (/\.html?$/iu.test(requestedPath)) {
    const resolvedHtml = resolveUserPath(
      requestedPath,
      hasValue(base) ? base : projectRoot
    );
    return isReadableFile(resolvedHtml)
      ? { kind: "file", path: resolvedHtml, render: "document" }
      : { kind: "not_found", input: requestedPath, path: resolvedHtml };
  }

  // Literal path first; on a miss the smart resolver walks the roots for
  // case-insensitive and suffix matches.
  if (
    isCodeFilePath(requestedPath) &&
    !(options.forceDoc === true && isAnnotatableTextPath(requestedPath))
  ) {
    const resolveCodeTarget = async (): Promise<DocResolution> => {
      const parsed = parseCodePath(requestedPath);
      const cleanPath = parsed.filePath;
      const literalPath = resolveUserPath(
        cleanPath,
        hasValue(base) ? base : projectRoot
      );
      if (
        roots.some((root) => isWithinProjectRoot(literalPath, root)) &&
        isReadableFile(literalPath)
      ) {
        return {
          kind: "file",
          path: literalPath,
          render: "code",
          code: parsed,
        };
      }
      if (isAbsoluteUserPath(cleanPath)) {
        const absolutePath = resolveUserPath(cleanPath);
        return isReadableFile(absolutePath)
          ? { kind: "file", path: absolutePath, render: "code", code: parsed }
          : { kind: "not_found", input: requestedPath, path: absolutePath };
      }
      const search = await resolveCodeFileInRoots(cleanPath, roots, base);
      if (search.kind === "found") {
        return {
          kind: "file",
          path: search.path,
          render: "code",
          code: parsed,
        };
      }
      if (search.kind === "ambiguous") {
        return {
          kind: "ambiguous",
          input: requestedPath,
          matches: search.matches,
          render: "code",
        };
      }
      if (search.kind === "unavailable") {
        return { kind: "unavailable", input: requestedPath };
      }
      return { kind: "not_found", input: requestedPath };
    };
    return await resolveCodeTarget();
  }

  // An absolute path names one file, so it skips the fuzzy search.
  if (isAbsoluteUserPath(requestedPath)) {
    const trimmed = requestedPath.trim();
    const absolutePath = resolveUserPath(trimmed);
    return isAnnotatableTextPath(trimmed) && isReadableFile(absolutePath)
      ? { kind: "file", path: absolutePath, render: "document" }
      : { kind: "not_found", input: requestedPath, path: absolutePath };
  }

  const search = searchMarkdownFile(requestedPath, roots);
  if (search.kind === "found") {
    return { kind: "file", path: search.path, render: "document" };
  }
  if (search.kind === "ambiguous") {
    return {
      kind: "ambiguous",
      input: requestedPath,
      matches: search.matches,
      render: "document",
    };
  }
  if (search.kind === "unavailable") {
    return { kind: "unavailable", input: requestedPath };
  }
  return { kind: "not_found", input: requestedPath };
};

/** The response both transports send for a non-`file` resolution. */
export const docResolutionError = (
  resolution: Exclude<DocResolution, { kind: "file" }>,
  roots: string[]
): DocErrorPayload => {
  if (resolution.kind === "ambiguous") {
    const matches = resolution.matches.map((match) =>
      relativizeToAllowedRoots(match, roots)
    );
    return resolution.render === "code"
      ? {
          status: 400,
          body: { error: `Ambiguous path '${resolution.input}'`, matches },
        }
      : {
          status: 400,
          body: {
            error: `Ambiguous filename '${resolution.input}': found ${resolution.matches.length} matches`,
            matches,
          },
        };
  }
  if (resolution.kind === "unavailable") {
    return {
      status: 503,
      body: {
        error: `Cannot scan project: ${resolution.input}`,
        reason: "unavailable",
      },
    };
  }
  return {
    status: 404,
    body: { error: `File not found: ${resolution.input}` },
  };
};
