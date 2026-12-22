import { existsSync, statSync } from "node:fs";
/**
 * Reference/document route handlers for the plan server.
 *
 * Handles /api/doc, /api/obsidian/vaults, /api/reference/obsidian/files,
 * /api/reference/obsidian/doc, and /api/reference/files. Extracted from index.ts for modularity.
 */
import { readdir } from "node:fs/promises";
import nodePath from "node:path";

import { preloadFile } from "@pierre/diffs/ssr";
import { inOrder } from "@plannotator/ai/types";
import { requireRecord, hasValue } from "@plannotator/core/project";
import {
  diagramRenderKindForPath,
  isDiagramRenderKind,
} from "@plannotator/shared/annotatable";
import type { AnnotateHistoryResult } from "@plannotator/shared/annotate-history";
import { parseCodePath } from "@plannotator/shared/code-file";
import type { ParsedCodePath } from "@plannotator/shared/code-file";
import {
  DOC_ACCESS_DENIED,
  DOC_TOO_LARGE,
  docResolutionError,
  getAllowedRootPaths,
  getTrustedBaseDir,
  isPathAllowed,
  isPlanDirBase,
  relativizeToAllowedRoots,
  resolvePlanLinkedDoc,
  resolveCodeFileInRoots,
  resolveDocTarget,
} from "@plannotator/shared/doc-resolve";
import type {
  PlanFile,
  DocErrorPayload,
} from "@plannotator/shared/doc-resolve";
import { htmlToMarkdown } from "@plannotator/shared/html-to-markdown";
import {
  buildFileTree,
  isFileBrowserExcludedPath,
} from "@plannotator/shared/reference-common";
import {
  resolveUserPath,
  getFileBrowserMaxFiles,
  warmFileListCache,
  getAnnotatableDocRegex,
  MAX_ANNOTATABLE_FILE_BYTES,
  isAnnotatableTextPath,
} from "@plannotator/shared/resolve-file";
import { disabledSourceSave } from "@plannotator/shared/source-save";
import type {
  SourceFileSnapshot,
  SourceSaveCapability,
} from "@plannotator/shared/source-save";
import {
  createBundleSourceSaveCapability,
  createSourceSaveCapability,
  createSourceSaveCapabilityFromSnapshot,
  readSourceFileSnapshot,
  resolveExistingSourceSaveFile,
} from "@plannotator/shared/source-save-node";
import {
  filterWorkspaceStatusForDirectory,
  getWorkspaceStatusForDirectory,
  getWorkspaceStatusRelativePaths,
} from "@plannotator/shared/workspace-status";
import type { WorkspaceFileChange } from "@plannotator/shared/workspace-status";

import { detectObsidianVaults } from "./integrations";
import { nonEmpty } from "./path-utils";

const { join, relative, resolve } = nodePath;

/**
 * Subset of AnnotateHistoryResult the folder /api/doc path actually needs.
 * `diffCurrent` is omitted: it always equals the request's own `content` and
 * the client never reads it off this response (the single-file /api/plan
 * payload still returns the full AnnotateHistoryResult, `diffCurrent`
 * included, for legacy shape parity — see annotate.ts).
 */
export type FolderAnnotateHistory = Omit<AnnotateHistoryResult, "diffCurrent">;

// --- Route handlers ---

// History eligibility for folder /api/doc documents is `isAnnotatableTextPath`
// (ANNOTATABLE_TEXT_REGEX in @plannotator/core/annotatable) — the exact set the
// single-file pipeline snapshots (.md/.mdx/.txt plus the plain-text config
// formats; no HTML, no .env). Reusing the canonical predicate keeps cross-mode
// slug continuity: a .yaml with single-file history must diff when opened via
// its folder too.

export interface HandleDocOptions {
  rewriteHtml?: (html: string, filepath: string) => string;
  sourceSaveFilePath?: string;
  sourceSaveFolderPath?: string;
  /** A review of several files: the real paths of its own files that source save may write
   *  (`resolveBundleSourceSavePaths`). Every other document stays read-only. */
  sourceSaveBundlePaths?: ReadonlySet<string>;
  onSourceDocumentServed?: (path: string) => void;
  rootPaths?: string[];
  /** Plan review: the plan file on disk, whose directory serves the documents the plan links. */
  planFile?: PlanFile | null;
  /**
   * When set, /api/doc runs annotate's per-file version-history pipeline for
   * eligible markdown-branch documents (local file under an allowed root,
   * any annotatable plain-text extension per `isAnnotatableTextPath`, not
   * HTML, not a converted doc, under the annotatable size cap already
   * enforced above) and merges `previousPlan`/`versionInfo` into the
   * response — the same field names the single-file /api/plan payload uses
   * (which additionally returns `diffCurrent`; the folder path omits it
   * since it always equals the document's own content and the client never
   * reads it). `compute` is expected to memoize per resolved path itself
   * (the annotate server keys its cache by path in its own closure); this
   * module only decides *whether* to call it.
   */
  annotateHistory?: {
    compute: (
      resolvedFilePath: string,
      content: string
    ) => FolderAnnotateHistory | null;
  };
  /**
   * Single-file rendered-HTML sessions: when /api/doc serves the session's
   * ROOT document (`path` equals the resolved root path) as raw HTML, merge
   * the version-diff fields `compute` derives from the bytes just read
   * (`previousPlan`/`versionInfo`/`diffHtml`, the same names /api/plan
   * uses) into the response. This is what lets the in-app Refresh keep the
   * version diff. Every other document is untouched.
   */
  rootHtmlVersionDiff?: {
    path: string;
    compute: (currentHtml: string) => Record<string, unknown>;
  };
}

interface HandleDocExistsOptions {
  rootPath?: string;
  rootPaths?: string[];
}

// Re-exported for the annotate version endpoints, which import it from here.
export {
  resolveAllowedDocPath,
  type ResolveAllowedDocPathResult,
} from "@plannotator/shared/doc-resolve";

const errorResponse = (payload: DocErrorPayload): Response =>
  Response.json(payload.body, { status: payload.status });

type DocOptionsResult<T> = T & {
  sourceSave?: SourceSaveCapability;
  previousPlan?: string | null;
  versionInfo?: AnnotateHistoryResult["versionInfo"];
};

const applyDocOptions = <T extends Record<string, unknown>>(
  data: T,
  options: HandleDocOptions = {},
  sourceSnapshot?: SourceFileSnapshot
): DocOptionsResult<T> => {
  const next: DocOptionsResult<T> & { rawHtml?: unknown } = { ...data };
  // Root-document version diff (see HandleDocOptions.rootHtmlVersionDiff):
  // computed on the raw bytes, before the asset rewrite below, because the
  // diff renderer rewrites its own output the same way.

  const applyVersionHistory = () => {
    if (
      options.rootHtmlVersionDiff &&
      data.renderAs === "html" &&
      typeof data.rawHtml === "string" &&
      data.filepath === options.rootHtmlVersionDiff.path
    ) {
      Object.assign(next, options.rootHtmlVersionDiff.compute(data.rawHtml));
    }

    if (
      typeof next.rawHtml === "string" &&
      typeof next.filepath === "string" &&
      options.rewriteHtml
    ) {
      next.rawHtml = options.rewriteHtml(next.rawHtml, next.filepath);
    }
    // Annotate version history (folder mode only — see HandleDocOptions.annotateHistory).
    // Independent of the sourceSave branching below: only markdown-branch
    // documents (not HTML, not converted) with an annotatable plain-text
    // extension are eligible — the same set the single-file pipeline
    // snapshots. The 2MB annotatable-file size cap is already enforced by the
    // caller before any of these responses are built, so no separate check is
    // needed here.

    if (
      options.annotateHistory &&
      typeof data.filepath === "string" &&
      // Diagram sources (.mmd/.dot) take the markdown branch's raw text, so
      // they keep per-file version history exactly like a .txt.
      (data.renderAs === "markdown" || isDiagramRenderKind(data.renderAs)) &&
      data.isConverted !== true &&
      typeof data.markdown === "string" &&
      isAnnotatableTextPath(data.filepath)
    ) {
      const history = options.annotateHistory.compute(
        data.filepath,
        data.markdown
      );
      if (history) {
        next.previousPlan = history.previousPlan;
        next.versionInfo = history.versionInfo;
      }
    }
  };
  applyVersionHistory();
  if (typeof data.filepath !== "string") {
    const fileResponse = () =>
      hasValue(options.sourceSaveFolderPath) ||
      hasValue(options.sourceSaveFilePath) ||
      options.sourceSaveBundlePaths
        ? { ...next, sourceSave: disabledSourceSave("not-local-file") }
        : next;
    return fileResponse();
  }
  if (data.renderAs === "html") {
    return {
      ...next,
      sourceSave: disabledSourceSave("html-render"),
    };
  }
  if (data.isConverted === true) {
    return {
      ...next,
      sourceSave: disabledSourceSave("converted-source"),
    };
  }
  if (hasValue(options.sourceSaveFilePath)) {
    const sourcePath = resolveExistingSourceSaveFile(
      "single-file",
      options.sourceSaveFilePath
    );
    const doc = sourceSnapshot
      ? createSourceSaveCapabilityFromSnapshot(
          "single-file",
          data.filepath,
          sourceSnapshot
        )
      : createSourceSaveCapability("single-file", data.filepath);

    if (hasValue(sourcePath) && doc.enabled && sourcePath === doc.path) {
      options.onSourceDocumentServed?.(doc.path);
      return { ...next, sourceSave: doc };
    }
  }
  if (options.sourceSaveBundlePaths) {
    const doc = createBundleSourceSaveCapability(
      data.filepath,
      options.sourceSaveBundlePaths,
      sourceSnapshot
    );
    if (doc?.enabled === true) {
      options.onSourceDocumentServed?.(doc.path);
      return { ...next, sourceSave: doc };
    }
  }
  if (!hasValue(options.sourceSaveFolderPath)) {
    return next;
  }
  const sourceSave = sourceSnapshot
    ? createSourceSaveCapabilityFromSnapshot(
        "folder-file",
        data.filepath,
        sourceSnapshot,
        options.sourceSaveFolderPath
      )
    : createSourceSaveCapability(
        "folder-file",
        data.filepath,
        options.sourceSaveFolderPath
      );
  if (sourceSave.enabled) {
    options.onSourceDocumentServed?.(sourceSave.path);
  }
  return {
    ...next,
    sourceSave,
  };
};

const docJson = (
  data: Record<string, unknown>,
  options?: HandleDocOptions,
  sourceSnapshot?: SourceFileSnapshot
): Response => Response.json(applyDocOptions(data, options, sourceSnapshot));

/** The render decision is a pure function of resolved path plus `?convert=1`. */
const readDocument = async (
  path: string,
  convert: boolean,
  options: HandleDocOptions
): Promise<Response> => {
  if (Bun.file(path).size > MAX_ANNOTATABLE_FILE_BYTES) {
    return await Promise.resolve(errorResponse(DOC_TOO_LARGE));
  }
  try {
    const snapshot = readSourceFileSnapshot(path);
    if (/\.html?$/iu.test(path)) {
      return await Promise.resolve(
        convert
          ? docJson(
              {
                markdown: htmlToMarkdown(snapshot.text),
                filepath: path,
                isConverted: true,
                renderAs: "markdown",
              },
              options
            )
          : docJson(
              { rawHtml: snapshot.text, renderAs: "html", filepath: path },
              options
            )
      );
    }
    // A diagram source is served as its raw text with the engine named in
    // `renderAs`; the editor renders it through the same DiagramBlock a
    // ```mermaid fence uses instead of the markdown pipeline.
    const diagramKind = diagramRenderKindForPath(path);
    return await Promise.resolve(
      docJson(
        {
          markdown: snapshot.text,
          filepath: path,
          renderAs: diagramKind ?? "markdown",
        },
        options,
        snapshot
      )
    );
  } catch {
    return await Promise.resolve(
      Response.json({ error: "Failed to read file" }, { status: 500 })
    );
  }
};

const readCodeFile = async (
  path: string,
  input: string,
  parsed: ParsedCodePath
): Promise<Response> => {
  try {
    const file = Bun.file(path);
    if (file.size > MAX_ANNOTATABLE_FILE_BYTES) {
      return errorResponse(DOC_TOO_LARGE);
    }
    const contents = await file.text();
    const displayName = nonEmpty(path.split("/").pop()) ?? path;
    let prerenderedHTML: string | undefined;
    try {
      const result = await preloadFile({
        file: { name: displayName, contents },
        options: { disableFileHeader: true },
      });
      ({ prerenderedHTML } = result);
    } catch {
      // Fall back to client-side rendering
    }
    return Response.json({
      codeFile: true,
      contents,
      filepath: path,
      prerenderedHTML,
      line: parsed.line,
      lineEnd: parsed.lineEnd,
    });
  } catch {
    return Response.json(
      { error: `File not found: ${input}` },
      { status: 404 }
    );
  }
};

/** Serve a linked markdown document. Resolves absolute, relative, or bare filename paths. */
export const handleDoc = async (
  req: Request,
  options: HandleDocOptions = {}
): Promise<Response> => {
  const url = new URL(req.url);
  const requestedPath = url.searchParams.get("path");
  if (!hasValue(requestedPath)) {
    return Response.json({ error: "Missing path parameter" }, { status: 400 });
  }

  const allowedRoots = getAllowedRootPaths(options);
  // Side-channel: kick off a code-file walk for the project root so that any
  // /api/doc/exists POST issued by the rendered linked-doc lands on warm cache.
  for (const root of allowedRoots) {
    void warmFileListCache(root, "code");
  }

  const base = url.searchParams.get("base");
  // A base is only honored when it is itself inside an allowed root. The plan
  // directory base is for the plan's own links (below): root resolution runs
  // without it, so a plan stored inside the project keeps the project-root
  // fallback, HTML links included.
  const resolvedBase = isPlanDirBase(base, options.planFile)
    ? null
    : getTrustedBaseDir(base, allowedRoots);
  // HTML renders raw by default; `?convert=1` (set by the frontend when the session's
  // --markdown preference is on) forces Turndown conversion instead.
  const convert = url.searchParams.get("convert") === "1";
  // `?doc=1` (set by the file browser) forces annotatable plain-text rendering
  // for extensions that overlap CODE_FILE_REGEX (.yaml, .json, .toml, .ini,
  // .xml). Without it, those paths keep the syntax-highlighted code-file
  // popout response, so code-file links inside documents are unaffected.
  const forceDoc = url.searchParams.get("doc") === "1";

  // The plan's own directory is usually outside every root, so a document it
  // links is served here rather than through root resolution. A linked file
  // beside the plan shadows a project document of the same relative name.
  const planDoc = resolvePlanLinkedDoc(requestedPath, base, options.planFile);
  if (hasValue(planDoc)) {
    return await readDocument(planDoc, convert, options);
  }

  const resolution = await resolveDocTarget(requestedPath, {
    base: resolvedBase,
    forceDoc,
    roots: allowedRoots,
  });
  // The one authorization site. A named path is gated whether or not it
  // exists, so an escaping name is denied rather than reported absent.
  const named =
    resolution.kind === "file" || resolution.kind === "not_found"
      ? resolution.path
      : undefined;
  if (named !== undefined && !isPathAllowed(named, allowedRoots)) {
    return errorResponse(DOC_ACCESS_DENIED);
  }
  if (resolution.kind !== "file") {
    return errorResponse(docResolutionError(resolution, allowedRoots));
  }
  return resolution.render === "code"
    ? await readCodeFile(resolution.path, requestedPath, resolution.code)
    : await readDocument(resolution.path, convert, options);
};

/**
 * Batch existence check for code-file paths the renderer wants to linkify.
 * POST /api/doc/exists with { paths: string[] } returns { results: { [path]: ValidationEntry } }.
 * Reads from the warm file-list cache populated at plan/annotate load.
 */
export const handleDocExists = async (
  req: Request,
  options?: HandleDocExistsOptions
): Promise<Response> => {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const paths = requireRecord(body)?.paths;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) {
    return Response.json(
      { error: "Expected { paths: string[] }" },
      { status: 400 }
    );
  }
  if (paths.length > 500) {
    return Response.json(
      { error: "Too many paths (max 500)" },
      { status: 400 }
    );
  }
  const allowedRoots = getAllowedRootPaths(options);
  const baseRaw = requireRecord(body)?.base;
  const baseDir =
    typeof baseRaw === "string" && baseRaw.length > 0
      ? getTrustedBaseDir(baseRaw, allowedRoots)
      : null;
  const results: Record<
    string,
    | { status: "found"; resolved: string }
    | { status: "ambiguous"; matches: string[] }
    | { status: "missing" }
    | { status: "unavailable" }
  > = {};

  await Promise.all(
    paths.map(async (p) => {
      const r = await resolveCodeFileInRoots(
        parseCodePath(p).filePath,
        allowedRoots,
        baseDir
      );
      if (r.kind === "found") {
        results[p] = isPathAllowed(r.path, allowedRoots)
          ? { status: "found", resolved: r.path }
          : { status: "missing" };
      } else if (r.kind === "ambiguous") {
        results[p] = {
          status: "ambiguous",
          matches: r.matches.map((m) =>
            relativizeToAllowedRoots(m, allowedRoots)
          ),
        };
      } else if (r.kind === "unavailable") {
        results[p] = { status: "unavailable" };
      } else {
        results[p] = { status: "missing" };
      }
    })
  );

  return Response.json({ results });
};

/** Detect available Obsidian vaults. */
export const handleObsidianVaults = (): Response => {
  const vaults = detectObsidianVaults();
  return Response.json({ vaults });
};

/** List Obsidian vault files as a nested tree. */
export const handleObsidianFiles = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const vaultPath = url.searchParams.get("vaultPath");
  if (!hasValue(vaultPath)) {
    return Response.json(
      { error: "Missing vaultPath parameter" },
      { status: 400 }
    );
  }

  const resolvedVault = resolveUserPath(vaultPath);
  if (!existsSync(resolvedVault) || !statSync(resolvedVault).isDirectory()) {
    return Response.json({ error: "Invalid vault path" }, { status: 400 });
  }

  try {
    const glob = new Bun.Glob("**/*.{md,mdx}");
    const files: string[] = [];
    for await (const match of glob.scan({
      cwd: resolvedVault,
      onlyFiles: true,
    })) {
      if (match.includes(".obsidian/") || match.includes(".trash/")) {
        continue;
      }
      files.push(match);
    }
    files.sort();

    const tree = buildFileTree(files);
    return Response.json({ tree });
  } catch {
    return Response.json(
      { error: "Failed to list vault files" },
      { status: 500 }
    );
  }
};

/** Read an Obsidian vault document. Supports direct path and bare filename search. */
export const handleObsidianDoc = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const vaultPath = url.searchParams.get("vaultPath");
  const filePath = url.searchParams.get("path");
  if (!hasValue(vaultPath) || !hasValue(filePath)) {
    return Response.json(
      { error: "Missing vaultPath or path parameter" },
      { status: 400 }
    );
  }
  if (!/\.mdx?$/iu.test(filePath)) {
    return Response.json(
      { error: "Only markdown files are supported" },
      { status: 400 }
    );
  }

  const resolvedVault = resolveUserPath(vaultPath);
  let resolvedFile = resolve(resolvedVault, filePath);

  // If direct path doesn't exist and it's a bare filename, search the vault
  if (!existsSync(resolvedFile) && !filePath.includes("/")) {
    const glob = new Bun.Glob(`**/${filePath}`);
    const matches: string[] = [];
    for await (const match of glob.scan({
      cwd: resolvedVault,
      onlyFiles: true,
    })) {
      if (match.includes(".obsidian/") || match.includes(".trash/")) {
        continue;
      }
      matches.push(resolve(resolvedVault, match));
    }
    const [onlyMatch] = matches;
    if (matches.length === 1 && onlyMatch !== undefined) {
      resolvedFile = onlyMatch;
    } else if (matches.length > 1) {
      const relativePaths = matches.map((m) =>
        m.replace(`${resolvedVault}/`, "")
      );
      return Response.json(
        {
          error: `Ambiguous filename '${filePath}': found ${matches.length} matches`,
          matches: relativePaths,
        },
        { status: 400 }
      );
    }
  }

  // Security: must be within vault
  if (!resolvedFile.startsWith(`${resolvedVault}/`)) {
    return Response.json(
      { error: "Access denied: path is outside vault" },
      { status: 403 }
    );
  }

  try {
    const file = Bun.file(resolvedFile);
    if (!(await file.exists())) {
      return Response.json(
        { error: `File not found: ${filePath}` },
        { status: 404 }
      );
    }
    const markdown = await file.text();
    return Response.json({ markdown, filepath: resolvedFile });
  } catch {
    return Response.json({ error: "Failed to read file" }, { status: 500 });
  }
};

// --- File Browser ---

// Resolved per call, not captured at module load: the accepted set includes
// the user's configured extra markdown extensions (#1307), which the shared
// resolver reads from config.json on first use.
const includeWorkspaceFile = (
  relativePath: string,
  _change: WorkspaceFileChange
): boolean =>
  getAnnotatableDocRegex().test(relativePath) &&
  !isFileBrowserExcludedPath(relativePath);

interface FileBrowserWalkState {
  files: Set<string>;
  limit: number;
  truncated: boolean;
}

const addFileBrowserFile = (
  state: FileBrowserWalkState,
  relativePath: string
): void => {
  if (state.files.has(relativePath)) {
    return;
  }
  if (state.files.size >= state.limit) {
    state.truncated = true;
    return;
  }
  state.files.add(relativePath);
};

const walkFileBrowserFiles = async (
  dir: string,
  root: string,
  state: FileBrowserWalkState
): Promise<void> => {
  if (state.truncated) {
    return;
  }
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for await (const entry of inOrder(entries)) {
    if (state.truncated) {
      return;
    }
    const fullPath = join(dir, entry.name);
    const relativePath = relative(root, fullPath).replaceAll("\\", "/");
    if (entry.isDirectory()) {
      if (isFileBrowserExcludedPath(relativePath)) {
        continue;
      }
      await walkFileBrowserFiles(fullPath, root, state);
    } else if (entry.isFile() && getAnnotatableDocRegex().test(entry.name)) {
      if (isFileBrowserExcludedPath(relativePath)) {
        continue;
      }
      addFileBrowserFile(state, relativePath);
    }
  }
};

/** List markdown files in a directory as a nested tree. */
export const handleFileBrowserFiles = async (
  req: Request
): Promise<Response> => {
  const url = new URL(req.url);
  const dirPath = url.searchParams.get("dirPath");
  if (!hasValue(dirPath)) {
    return Response.json(
      { error: "Missing dirPath parameter" },
      { status: 400 }
    );
  }

  const resolvedDir = resolveUserPath(dirPath);
  if (!existsSync(resolvedDir) || !statSync(resolvedDir).isDirectory()) {
    return Response.json({ error: "Invalid directory path" }, { status: 400 });
  }

  try {
    const state: FileBrowserWalkState = {
      files: new Set<string>(),
      limit: getFileBrowserMaxFiles(),
      truncated: false,
    };
    // Seed the user's own modified/untracked files BEFORE the bulk walk: the
    // walk fills the cap in raw readdir order and addFileBrowserFile drops
    // everything once the cap latches — the one set of files that must never
    // silently vanish from the browser is the ones the user just touched.
    const workspaceStatus = filterWorkspaceStatusForDirectory(
      await getWorkspaceStatusForDirectory(resolvedDir),
      resolvedDir,
      includeWorkspaceFile
    );
    for (const match of getWorkspaceStatusRelativePaths(
      workspaceStatus,
      resolvedDir,
      includeWorkspaceFile
    )) {
      addFileBrowserFile(state, match);
      if (state.truncated) {
        break;
      }
    }
    await walkFileBrowserFiles(resolvedDir, resolvedDir, state);
    const sortedFiles = [...state.files].toSorted();

    const tree = buildFileTree(sortedFiles);
    return Response.json({
      tree,
      workspaceStatus,
      truncated: state.truncated,
      fileLimit: state.limit,
    });
  } catch {
    return Response.json(
      { error: "Failed to list directory files" },
      { status: 500 }
    );
  }
};
