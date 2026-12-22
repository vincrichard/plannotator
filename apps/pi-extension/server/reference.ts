/**
 * Document and reference handlers (Node.js equivalents of packages/server/reference-handlers.ts).
 * VaultNode, buildFileTree, walkMarkdownFiles, handleDocRequest,
 * detectObsidianVaults, handleObsidian*, handleFileBrowserRequest
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import type { ServerResponse, IncomingMessage } from "node:http";
import path from "node:path";

import { preloadFile } from "@pierre/diffs/ssr";

import {
  diagramRenderKindForPath,
  isDiagramRenderKind,
} from "../generated/annotatable.ts";
import type { AnnotateHistoryResult } from "../generated/annotate-history.ts";
import { parseCodePath } from "../generated/code-file.ts";
import type { ParsedCodePath } from "../generated/code-file.ts";
import {
  DOC_ACCESS_DENIED,
  DOC_TOO_LARGE,
  docResolutionError,
  getAllowedRootPaths,
  getTrustedBaseDir,
  isPathAllowed,
  relativizeToAllowedRoots,
  resolveCodeFileInRoots,
  resolveDocTarget,
} from "../generated/doc-resolve.ts";
import type { DocErrorPayload } from "../generated/doc-resolve.ts";
import { htmlToMarkdown } from "../generated/html-to-markdown.ts";
import { detectObsidianVaults } from "../generated/integrations-common.ts";
import {
  buildFileTree,
  isFileBrowserExcludedPath,
} from "../generated/reference-common.ts";
import {
  resolveUserPath,
  warmFileListCache,
  getAnnotatableDocRegex,
  MAX_ANNOTATABLE_FILE_BYTES,
  isAnnotatableTextPath,
} from "../generated/resolve-file.ts";
import {
  createBundleSourceSaveCapability,
  createSourceSaveCapability,
  createSourceSaveCapabilityFromSnapshot,
  readSourceFileSnapshot,
  resolveExistingSourceSaveFile,
} from "../generated/source-save-node.ts";
import { disabledSourceSave } from "../generated/source-save.ts";
import type {
  SourceFileSnapshot,
  SourceSaveCapability,
} from "../generated/source-save.ts";
import {
  filterWorkspaceStatusForDirectory,
  getWorkspaceStatusForDirectory,
  getWorkspaceStatusRelativePaths,
} from "../generated/workspace-status.ts";
import type { WorkspaceFileChange } from "../generated/workspace-status.ts";
import { hasText, required } from "../values.ts";
import { json, parseBody } from "./helpers.ts";

// Re-exported for the annotate version endpoints, which import it from here.
export { resolveAllowedDocPath } from "../generated/doc-resolve.ts";
export type { ResolveAllowedDocPathResult } from "../generated/doc-resolve.ts";

/**
 * Subset of AnnotateHistoryResult the folder /api/doc path actually needs.
 * `diffCurrent` is omitted: it always equals the request's own `content` and
 * the client never reads it off this response (the single-file /api/plan
 * payload still returns the full AnnotateHistoryResult, `diffCurrent`
 * included, for legacy shape parity — see server-annotate.ts). Mirrors
 * packages/server/reference-handlers.ts.
 */
export type FolderAnnotateHistory = Omit<AnnotateHistoryResult, "diffCurrent">;

type Res = ServerResponse;

// History eligibility for folder /api/doc documents is `isAnnotatableTextPath`
// (ANNOTATABLE_TEXT_REGEX in @plannotator/core/annotatable) — the exact set the
// single-file pipeline snapshots (.md/.mdx/.txt plus the plain-text config
// formats; no HTML, no .env). Reusing the canonical predicate keeps cross-mode
// slug continuity: a .yaml with single-file history must diff when opened via
// its folder too. Mirrors packages/server/reference-handlers.ts.

export interface HandleDocOptions {
  rewriteHtml?: (html: string, filepath: string) => string;
  sourceSaveFilePath?: string;
  sourceSaveFolderPath?: string;
  /** A review of several files: the real paths of its own files that source save may write
   *  (`resolveBundleSourceSavePaths`). Every other document stays read-only. */
  sourceSaveBundlePaths?: ReadonlySet<string>;
  onSourceDocumentServed?: (path: string) => void;
  rootPaths?: string[];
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
   * version diff. Every other document is untouched. Mirrors the Bun
   * handler in packages/server/reference-handlers.ts.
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

const sendDocError = (res: Res, payload: DocErrorPayload): void => {
  json(res, payload.body, payload.status);
};

type DocData = Record<string, unknown>;

/**
 * Root-document version diff (see HandleDocOptions.rootHtmlVersionDiff):
 * computed on the raw bytes, before the asset rewrite, because the diff
 * renderer rewrites its own output the same way.
 */
const rootVersionDiff = (data: DocData, options: HandleDocOptions): DocData =>
  options.rootHtmlVersionDiff &&
  data.renderAs === "html" &&
  typeof data.rawHtml === "string" &&
  data.filepath === options.rootHtmlVersionDiff.path
    ? options.rootHtmlVersionDiff.compute(data.rawHtml)
    : {};

/**
 * Annotate version history (folder mode only — see HandleDocOptions.annotateHistory).
 * Independent of the source-save decision: only markdown-branch
 * documents (not HTML, not converted) with an annotatable plain-text
 * extension are eligible — the same set the single-file pipeline
 * snapshots. The 2MB annotatable-file size cap is already enforced by the
 * caller before any of these responses are built, so no separate check is
 * needed here. Mirrors packages/server/reference-handlers.ts.
 */
const versionHistory = (data: DocData, options: HandleDocOptions): DocData => {
  if (
    !options.annotateHistory ||
    typeof data.filepath !== "string" ||
    typeof data.markdown !== "string" ||
    data.isConverted === true ||
    // Diagram sources (.mmd/.dot) take the markdown branch's raw text, so
    // they keep per-file version history exactly like a .txt.
    !(data.renderAs === "markdown" || isDiagramRenderKind(data.renderAs)) ||
    !isAnnotatableTextPath(data.filepath)
  ) {
    return {};
  }
  const history = options.annotateHistory.compute(data.filepath, data.markdown);
  return history
    ? { previousPlan: history.previousPlan, versionInfo: history.versionInfo }
    : {};
};

const savesSource = (options: HandleDocOptions): boolean =>
  hasText(options.sourceSaveFolderPath) ||
  hasText(options.sourceSaveFilePath) ||
  options.sourceSaveBundlePaths !== undefined;

/** The reviewed file itself, in a single-file session. */
const singleFileSourceSave = (
  filepath: string,
  options: HandleDocOptions,
  snapshot: SourceFileSnapshot | undefined
): SourceSaveCapability | undefined => {
  if (!hasText(options.sourceSaveFilePath)) {
    return undefined;
  }
  const sourcePath = resolveExistingSourceSaveFile(
    "single-file",
    options.sourceSaveFilePath
  );
  const doc = snapshot
    ? createSourceSaveCapabilityFromSnapshot("single-file", filepath, snapshot)
    : createSourceSaveCapability("single-file", filepath);
  return hasText(sourcePath) && doc.enabled && sourcePath === doc.path
    ? doc
    : undefined;
};

/** One of the reviewed files, in a review of several. */
const bundleSourceSave = (
  filepath: string,
  options: HandleDocOptions,
  snapshot: SourceFileSnapshot | undefined
): SourceSaveCapability | undefined => {
  const doc = options.sourceSaveBundlePaths
    ? createBundleSourceSaveCapability(
        filepath,
        options.sourceSaveBundlePaths,
        snapshot
      )
    : undefined;
  return doc?.enabled === true ? doc : undefined;
};

const folderSourceSave = (
  filepath: string,
  options: HandleDocOptions,
  snapshot: SourceFileSnapshot | undefined
): SourceSaveCapability | undefined => {
  if (!hasText(options.sourceSaveFolderPath)) {
    return undefined;
  }
  return snapshot
    ? createSourceSaveCapabilityFromSnapshot(
        "folder-file",
        filepath,
        snapshot,
        options.sourceSaveFolderPath
      )
    : createSourceSaveCapability(
        "folder-file",
        filepath,
        options.sourceSaveFolderPath
      );
};

/** Whether Edit Mode may write this document back, or undefined when the session never says. */
const sourceSaveOf = (
  data: DocData,
  options: HandleDocOptions,
  snapshot: SourceFileSnapshot | undefined
): SourceSaveCapability | undefined => {
  if (typeof data.filepath !== "string") {
    return savesSource(options)
      ? disabledSourceSave("not-local-file")
      : undefined;
  }
  if (data.renderAs === "html") {
    return disabledSourceSave("html-render");
  }
  if (data.isConverted === true) {
    return disabledSourceSave("converted-source");
  }
  return (
    singleFileSourceSave(data.filepath, options, snapshot) ??
    bundleSourceSave(data.filepath, options, snapshot) ??
    folderSourceSave(data.filepath, options, snapshot)
  );
};

const applyDocOptions = (
  data: DocData,
  options: HandleDocOptions = {},
  sourceSnapshot?: SourceFileSnapshot
): DocData => {
  const next: DocData = { ...data, ...rootVersionDiff(data, options) };
  if (
    typeof next.rawHtml === "string" &&
    typeof next.filepath === "string" &&
    options.rewriteHtml
  ) {
    next.rawHtml = options.rewriteHtml(next.rawHtml, next.filepath);
  }
  Object.assign(next, versionHistory(data, options));
  const sourceSave = sourceSaveOf(data, options, sourceSnapshot);
  if (sourceSave === undefined) {
    return next;
  }
  if (sourceSave.enabled) {
    options.onSourceDocumentServed?.(sourceSave.path);
  }
  return { ...next, sourceSave };
};

const jsonDoc = (
  res: Res,
  data: Record<string, unknown>,
  options?: HandleDocOptions,
  status?: number,
  sourceSnapshot?: SourceFileSnapshot
): void => {
  json(res, applyDocOptions(data, options, sourceSnapshot), status);
};

/**
 * Recursively walk a directory collecting files by extension, skipping ignored
 * dirs. The default matcher is resolved per call, not captured at module load:
 * it includes the user's configured extra markdown extensions (#1307).
 */
const walkMarkdownFiles = (
  dir: string,
  root: string,
  results: string[],
  extensions: RegExp = getAnnotatableDocRegex()
): void => {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const relative = path
      .join(dir, entry.name)
      .slice(root.length + 1)
      .replaceAll("\\", "/");
    if (entry.isDirectory()) {
      if (isFileBrowserExcludedPath(relative)) {
        continue;
      }
      walkMarkdownFiles(path.join(dir, entry.name), root, results, extensions);
    } else if (entry.isFile() && extensions.test(entry.name)) {
      if (isFileBrowserExcludedPath(relative)) {
        continue;
      }
      results.push(relative);
    }
  }
};

const includeWorkspaceFile = (
  relativePath: string,
  _change: WorkspaceFileChange
): boolean =>
  getAnnotatableDocRegex().test(relativePath) &&
  !isFileBrowserExcludedPath(relativePath);

/** The render decision is a pure function of resolved path plus `?convert=1`. */
const readDocument = (
  res: Res,
  file: string,
  convert: boolean,
  options: HandleDocOptions
): void => {
  try {
    if (statSync(file).size > MAX_ANNOTATABLE_FILE_BYTES) {
      sendDocError(res, DOC_TOO_LARGE);
      return;
    }
    const snapshot = readSourceFileSnapshot(file);
    if (/\.html?$/iu.test(file)) {
      if (convert) {
        jsonDoc(
          res,
          {
            markdown: htmlToMarkdown(snapshot.text),
            filepath: file,
            isConverted: true,
            renderAs: "markdown",
          },
          options
        );
      } else {
        jsonDoc(
          res,
          { rawHtml: snapshot.text, renderAs: "html", filepath: file },
          options
        );
      }
      return;
    }
    // A diagram source is served as its raw text with the engine named in
    // `renderAs`; the editor renders it through the same DiagramBlock a
    // ```mermaid fence uses instead of the markdown pipeline.
    const diagramKind = diagramRenderKindForPath(file);
    jsonDoc(
      res,
      {
        markdown: snapshot.text,
        filepath: file,
        renderAs: diagramKind ?? "markdown",
      },
      options,
      undefined,
      snapshot
    );
  } catch {
    json(res, { error: "Failed to read file" }, 500);
  }
};

const readCodeFile = async (
  res: Res,
  file: string,
  input: string,
  parsed: ParsedCodePath
): Promise<void> => {
  try {
    if (statSync(file).size > MAX_ANNOTATABLE_FILE_BYTES) {
      sendDocError(res, DOC_TOO_LARGE);
      return;
    }
    const contents = readFileSync(file, "utf-8");
    const displayName = (file.split("/").pop() ?? "") || file;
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
    json(res, {
      codeFile: true,
      contents,
      filepath: file,
      prerenderedHTML,
      line: parsed.line,
      lineEnd: parsed.lineEnd,
    });
  } catch {
    json(res, { error: `File not found: ${input}` }, 404);
  }
};

/** Uses the shared doc resolver for parity with the Bun server. */
export const handleDocRequest = async (
  res: Res,
  url: URL,
  options: HandleDocOptions = {}
): Promise<void> => {
  const requestedPath = url.searchParams.get("path");
  if (!hasText(requestedPath)) {
    json(res, { error: "Missing path parameter" }, 400);
    return;
  }

  const allowedRoots = getAllowedRootPaths(options);
  // Side-channel: warm the code-file walk so /api/doc/exists POSTs land warm.
  for (const root of allowedRoots) {
    void warmFileListCache(root, "code");
  }

  // A base is only honored when it is itself inside an allowed root.
  const resolvedBase = getTrustedBaseDir(
    url.searchParams.get("base"),
    allowedRoots
  );
  const convert = url.searchParams.get("convert") === "1";
  // `?doc=1` (set by the file browser) forces annotatable plain-text rendering
  // for extensions that overlap CODE_FILE_REGEX (.yaml, .json, .toml, .ini,
  // .xml). Without it, those paths keep the syntax-highlighted code-file
  // popout response, so code-file links inside documents are unaffected.
  const forceDoc = url.searchParams.get("doc") === "1";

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
    sendDocError(res, DOC_ACCESS_DENIED);
    return;
  }
  if (resolution.kind !== "file") {
    sendDocError(res, docResolutionError(resolution, allowedRoots));
    return;
  }
  if (resolution.render === "code") {
    await readCodeFile(res, resolution.path, requestedPath, resolution.code);
    return;
  }
  readDocument(res, resolution.path, convert, options);
};

/**
 * Batch existence check for code-file paths the renderer wants to linkify.
 * POST /api/doc/exists with { paths: string[] }.
 */
export const handleDocExistsRequest = async (
  res: Res,
  req: IncomingMessage,
  options?: HandleDocExistsOptions
): Promise<void> => {
  const body = await parseBody(req);
  const { paths } = body;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) {
    json(res, { error: "Expected { paths: string[] }" }, 400);
    return;
  }
  if (paths.length > 500) {
    json(res, { error: "Too many paths (max 500)" }, 400);
    return;
  }
  const allowedRoots = getAllowedRootPaths(options);
  const baseRaw = body.base;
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
          matches: r.matches.map((m: string) =>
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

  json(res, { results });
};

export const handleObsidianVaultsRequest = (res: Res): void => {
  json(res, { vaults: detectObsidianVaults() });
};

export const handleObsidianFilesRequest = (res: Res, url: URL): void => {
  const vaultPath = url.searchParams.get("vaultPath");
  if (!hasText(vaultPath)) {
    json(res, { error: "Missing vaultPath parameter" }, 400);
    return;
  }
  const resolvedVault = resolveUserPath(vaultPath);
  if (!existsSync(resolvedVault) || !statSync(resolvedVault).isDirectory()) {
    json(res, { error: "Invalid vault path" }, 400);
    return;
  }
  try {
    const files: string[] = [];
    walkMarkdownFiles(resolvedVault, resolvedVault, files, /\.mdx?$/iu);
    files.sort();
    json(res, { tree: buildFileTree(files) });
  } catch {
    json(res, { error: "Failed to list vault files" }, 500);
  }
};

export const handleObsidianDocRequest = (res: Res, url: URL): void => {
  const vaultPath = url.searchParams.get("vaultPath");
  const filePath = url.searchParams.get("path");
  if (!hasText(vaultPath) || !hasText(filePath)) {
    json(res, { error: "Missing vaultPath or path parameter" }, 400);
    return;
  }
  if (!/\.mdx?$/iu.test(filePath)) {
    json(res, { error: "Only markdown files are supported" }, 400);
    return;
  }
  const resolvedVault = resolveUserPath(vaultPath);
  let resolvedFile = path.resolve(resolvedVault, filePath);

  // Bare filename search within vault
  if (!existsSync(resolvedFile) && !filePath.includes("/")) {
    const files: string[] = [];
    walkMarkdownFiles(resolvedVault, resolvedVault, files, /\.mdx?$/iu);
    const matches = files.filter(
      (f) =>
        required(f.split("/").pop()).toLowerCase() === filePath.toLowerCase()
    );
    const singleMatch = matches.length === 1 ? matches[0] : undefined;
    if (singleMatch !== undefined) {
      resolvedFile = path.resolve(resolvedVault, singleMatch);
    } else if (matches.length > 1) {
      json(
        res,
        {
          error: `Ambiguous filename '${filePath}': found ${matches.length} matches`,
          matches,
        },
        400
      );
      return;
    }
  }

  // Security: must be within vault
  if (
    !resolvedFile.startsWith(`${resolvedVault}/`) &&
    resolvedFile !== resolvedVault
  ) {
    json(res, { error: "Access denied: path is outside vault" }, 403);
    return;
  }

  if (!existsSync(resolvedFile)) {
    json(res, { error: `File not found: ${filePath}` }, 404);
    return;
  }
  try {
    const markdown = readFileSync(resolvedFile, "utf-8");
    json(res, { markdown, filepath: resolvedFile });
  } catch {
    json(res, { error: "Failed to read file" }, 500);
  }
};

export const handleFileBrowserRequest = async (
  res: Res,
  url: URL
): Promise<void> => {
  const dirPath = url.searchParams.get("dirPath");
  if (!hasText(dirPath)) {
    json(res, { error: "Missing dirPath parameter" }, 400);
    return;
  }
  const resolvedDir = resolveUserPath(dirPath);
  if (!existsSync(resolvedDir) || !statSync(resolvedDir).isDirectory()) {
    json(res, { error: "Invalid directory path" }, 400);
    return;
  }
  try {
    const files = new Set<string>();
    const diskFiles: string[] = [];
    walkMarkdownFiles(resolvedDir, resolvedDir, diskFiles);
    for (const file of diskFiles) {
      files.add(file);
    }
    const workspaceStatus = filterWorkspaceStatusForDirectory(
      await getWorkspaceStatusForDirectory(resolvedDir),
      resolvedDir,
      includeWorkspaceFile
    );
    for (const file of getWorkspaceStatusRelativePaths(
      workspaceStatus,
      resolvedDir,
      includeWorkspaceFile
    )) {
      files.add(file);
    }
    json(res, { tree: buildFileTree([...files].toSorted()), workspaceStatus });
  } catch {
    json(res, { error: "Failed to list directory files" }, 500);
  }
};
