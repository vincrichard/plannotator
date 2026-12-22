import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";

import { supportsAnnotateAgentTerminalMode } from "../generated/agent-terminal.ts";
import type { AgentTerminalCapability } from "../generated/agent-terminal.ts";
import type { SessionBridge } from "../generated/ai/session-bridge.ts";
import { annotateDiagramRenderKind } from "../generated/annotatable.ts";
import {
  annotateBundleDocumentCounts,
  annotateBundleRoot,
} from "../generated/annotate-bundle.ts";
import type { AnnotateBundleFile } from "../generated/annotate-bundle.ts";
import {
  ANNOTATE_CLIENT_LEASE_GRACE_MS,
  ANNOTATE_CLIENT_LEASE_HEARTBEAT_MS,
  ANNOTATE_CLIENT_LEASE_STREAM_PATH,
  createAnnotateClientLeaseStreamSession,
  createAnnotateClientLeaseTracker,
} from "../generated/annotate-client-lease.ts";
import {
  createAnnotateDecisionSettler,
  isNothingToSendFeedbackBody,
} from "../generated/annotate-decision.ts";
import {
  annotateDraftFilePath,
  createAnnotateDraftSession,
} from "../generated/annotate-draft.ts";
import {
  computeAnnotateHistory,
  deriveAnnotateHistorySlug,
  persistAnnotateSubmission,
} from "../generated/annotate-history.ts";
import type { AnnotateHistoryResult } from "../generated/annotate-history.ts";
import { getAnnotateReferenceRootPaths } from "../generated/annotate-reference-roots-node.ts";
import {
  likelyAppHtmlEncoding,
  prewarmAppHtml,
} from "../generated/app-html.ts";
import {
  agentToolSaveFailed,
  saveConfig,
  detectGitUser,
  getServerConfig,
  isAgentTerminalSide,
  loadConfig,
  resolveAIEnabled,
  resolveAnnotateHistory,
  resolveFeedbackHistory,
} from "../generated/config.ts";
import type { PromptRuntime } from "../generated/config.ts";
import { isPathAllowed } from "../generated/doc-resolve.ts";
import { contentHash } from "../generated/draft.ts";
import { isFaviconStyle } from "../generated/favicon.ts";
import type { FaviconStyle } from "../generated/favicon.ts";
import { appendFeedbackRecord } from "../generated/feedback-archive.ts";
import type {
  FeedbackDecision,
  FeedbackSurface,
  FeedbackTarget,
} from "../generated/feedback-archive.ts";
import {
  countUnsentDraftComments,
  hostSessionClosedEvent,
} from "../generated/host-control.ts";
import {
  folderSessionAssetAllowed,
  htmlAssetContext,
  inlineHtmlLocalAssets,
  isWithinDirectory,
  MAX_HTML_ASSET_BYTES,
  resolveOpenInTarget,
} from "../generated/html-assets-node.ts";
import {
  HTML_ASSET_DOCUMENT_CSP,
  HTML_ASSET_ERROR_CSP,
  HTML_ASSET_ROUTE_PREFIX,
  buildHtmlAssetErrorDocument,
  encodeHtmlAssetPath,
  htmlAssetBaseHref,
  htmlAssetDocumentHeaders,
  isFramedEmbeddedDocumentRequest,
  resolveHtmlAssetRoute,
  rewriteHtmlAssetReferences,
} from "../generated/html-assets.ts";
import { htmlDiff } from "../generated/html-diff.ts";
import {
  buildLiveAppUrl,
  buildLiveEditorOrigins,
  composeLiveBridgeJs,
  liveAppDraftIdentity,
} from "../generated/live-proxy-core.ts";
import type { LiveAppProxy } from "../generated/live-proxy-core.ts";
import { startLiveAppProxyNode } from "../generated/live-proxy-node.ts";
import {
  getAnnotateFileFeedbackTemplate,
  getAnnotateMessageFeedbackTemplate,
  PLAN_TOOL_NAMES,
} from "../generated/prompts.ts";
import { isSameOriginOrNoOrigin } from "../generated/request-origin.ts";
import {
  getExtraMarkdownExtensions,
  isAnnotatableTextPath,
  MAX_ANNOTATABLE_FILE_BYTES,
  resolveUserPath,
  warmFileListCache,
} from "../generated/resolve-file.ts";
import {
  checkServerSession,
  createServerSessionNonce,
  serverSessionMismatchBody,
} from "../generated/server-session.ts";
import {
  createSourceSaveCapability,
  createSourceSaveCapabilityFromText,
  readSourceFileSnapshot,
  resolveBundleSourceSavePaths,
  resolveBundleSourceSaveTarget,
  resolveFolderSourceFile,
  resolveFolderSourceFileForSave,
  saveSourceFileAtomic,
} from "../generated/source-save-node.ts";
import {
  disabledSourceSave,
  sourceSaveCrossOriginResponse,
  sourceSaveDecidedResponse,
} from "../generated/source-save.ts";
import type { SourceSaveCapability } from "../generated/source-save.ts";
import {
  getPlanVersion,
  getVersionCount,
  listVersions,
} from "../generated/storage.ts";
import { currentPiHost } from "../pi-host.ts";
import {
  hasText,
  isJsonObject,
  isList,
  leadingInteger,
  nonEmpty,
  required,
} from "../values.ts";
import { createNodeAgentTerminalBridge } from "./agent-terminal.ts";
import { createPiAIRuntime, handlePiAIRequest } from "./ai-runtime.ts";
import { createExternalAnnotationHandler } from "./external-annotations.ts";
import {
  closeAllFileBrowserWatchers,
  handleFileBrowserStreamRequest,
} from "./file-browser-watch.ts";
import {
  handleFavicon,
  handleImageRequest,
  handleReferenceSkillsRequest,
  handleReferenceSkillContentRequest,
  readDraftGenerationFromBody,
  readDraftGenerationFromUrl,
  handleSaveNotesRequest,
  handleUploadRequest,
} from "./handlers.ts";
import {
  handleApiNotFound,
  html,
  json,
  parseBody,
  readBody,
} from "./helpers.ts";
import { handleHostControl, resolveHostControlToken } from "./host-control.ts";
import type { HostControl } from "./host-control.ts";
import {
  buildAdvertisedUrl,
  isRemoteSession,
  listenOnPort,
} from "./network.ts";
import { getAvailableOpenInApps, openFileInApp } from "./open-in-apps.ts";
import { getRepoInfo } from "./project.ts";
import {
  handleDocRequest,
  handleDocExistsRequest,
  handleFileBrowserRequest,
  handleObsidianVaultsRequest,
  handleObsidianFilesRequest,
  handleObsidianDocRequest,
  resolveAllowedDocPath,
} from "./reference.ts";
import type { FolderAnnotateHistory, HandleDocOptions } from "./reference.ts";
import { createRoutedServer } from "./routes.ts";
import type { Route, RouteContext } from "./routes.ts";
import { resolveSharing } from "./sharing.ts";
import { piUpdateAdvert } from "./update-advert.ts";

export interface AnnotateServerResult {
  port: number;
  portSource: "env" | "remote-default" | "random";
  url: string;
  waitForDecision: () => Promise<AnnotateOutcome>;
  stop: () => void;
  /** Host-only status and close (packages/shared/host-control.ts), for Pi to call in-process. */
  hostControl: HostControl;
}

const parseOptionalApprovalBody = async (
  req: IncomingMessage
): Promise<Record<string, unknown>> => {
  const data = await readBody(req);
  if (!data.trim()) {
    return {};
  }
  const parsed: unknown = JSON.parse(data);
  if (!isJsonObject(parsed)) {
    throw new Error("Expected a JSON object.");
  }
  return parsed;
};

/** node:http repeats some headers; the asset route only ever wants the first. */
const firstHeader = (value: string | string[] | undefined): string | null => {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return value ?? null;
};

const createHtmlAssetRegistry = (folderPath?: string) => {
  const rootsByToken = new Map<string, string>();
  const tokensByScope = new Map<string, string>();
  /** Folder-session tokens: one per (selected folder, document directory), as in the Bun registry. */
  const docDirByToken = new Map<string, string>();

  const register = (baseDir: string, docDir: string | null = null): string => {
    const root = path.resolve(baseDir);
    const scope = hasText(docDir) ? `${root}\0${docDir}` : root;
    const existing = tokensByScope.get(scope);
    if (hasText(existing)) {
      return existing;
    }
    const token = randomUUID().replaceAll("-", "").slice(0, 16);
    tokensByScope.set(scope, token);
    rootsByToken.set(token, root);
    if (hasText(docDir)) {
      docDirByToken.set(token, docDir);
    }
    return token;
  };

  const rewriteHtml = (htmlContent: string, htmlFilePath: string): string => {
    if (/^https?:\/\//iu.test(htmlFilePath)) {
      return htmlContent;
    }
    try {
      const { root, basePath, docDir } = htmlAssetContext(
        htmlFilePath,
        folderPath
      );
      const token = register(root, docDir);
      return rewriteHtmlAssetReferences(
        htmlContent,
        (assetPath) =>
          `${HTML_ASSET_ROUTE_PREFIX}/${token}/${encodeHtmlAssetPath(assetPath)}`,
        // Root-relative on purpose: a srcdoc document resolves its own
        // <base href> against the PARENT's URL, which is this server.
        {
          baseHref:
            htmlAssetBaseHref(token) +
            (basePath ? `${encodeHtmlAssetPath(basePath)}/` : ""),
          assetBasePath: basePath,
        }
      );
    } catch {
      return htmlContent;
    }
  };

  const inlineHtml = (htmlContent: string, htmlFilePath: string): string =>
    inlineHtmlLocalAssets(htmlContent, htmlFilePath, folderPath);

  const handle = (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
    url: URL
  ): boolean => {
    const decision = resolveHtmlAssetRoute(
      {
        pathname: url.pathname,
        secFetchDest: firstHeader(req.headers["sec-fetch-dest"]),
      },
      (token) => rootsByToken.get(token)
    );
    if (decision.kind === "not-asset-route") {
      return false;
    }
    if (decision.kind === "error") {
      assetError(
        res,
        decision.status,
        decision.message,
        decision.asDocument,
        decision.name
      );
      return true;
    }

    const {
      token,
      root,
      assetPath,
      contentType,
      document,
      asDocument,
      maxBytes,
    } = decision;
    const resolved = path.resolve(root, assetPath);
    if (!isWithinDirectory(resolved, root)) {
      assetError(res, 403, "Access denied", asDocument, assetPath);
      return true;
    }
    // A folder session: the page's own directory as before, the rest of the
    // folder minus hidden paths and the dotenv family (mirrors the Bun route).
    const docDir = docDirByToken.get(token);
    if (
      hasText(docDir) &&
      !folderSessionAssetAllowed(root, docDir, assetPath)
    ) {
      assetError(res, 404, "Not found", asDocument, assetPath);
      return true;
    }

    try {
      if (!existsSync(resolved)) {
        assetError(res, 404, "Not found", asDocument, assetPath);
        return true;
      }
      const stat = statSync(resolved);
      if (stat.size > Math.min(maxBytes, MAX_HTML_ASSET_BYTES)) {
        assetError(res, 413, "Asset too large", asDocument, assetPath);
        return true;
      }
      res.writeHead(
        200,
        document
          ? {
              ...htmlAssetDocumentHeaders(HTML_ASSET_DOCUMENT_CSP),
              "Access-Control-Allow-Origin": "*",
            }
          : {
              "Content-Type": contentType,
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Access-Control-Allow-Origin": "*",
            }
      );
      res.end(readFileSync(resolved));
    } catch {
      assetError(res, 500, "Failed to read asset", asDocument, assetPath);
    }
    return true;
  };

  return { rewriteHtml, inlineHtml, handle };
};

export interface AnnotateServerOptions {
  /** "Ask this session": the in-process bridge to the Pi session that opened this annotation. */
  sessionBridge?: SessionBridge;
  /** Turns on `/api/host/status` and `/api/host/close` for a caller in another process (never in remote mode). */
  hostControlToken?: string;
  markdown: string;
  filePath: string;
  htmlContent: string;
  origin?: string;
  mode?: string;
  folderPath?: string | undefined;
  /** `annotate-bundle`: the files in review order (mirrors packages/server/annotate.ts). */
  bundleFiles?: AnnotateBundleFile[] | undefined;
  recentMessages?:
    | { messageId: string; text: string; timestamp?: string }[]
    | undefined;
  sharingEnabled?: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
  sourceInfo?: string;
  sourceConverted?: boolean;
  gate?: boolean | undefined;
  approvalNotesSupported?: boolean;
  clientLeaseSupported?: boolean;
  /** Test-only timing overrides for the client-lease grace/heartbeat intervals — never sleeps real 30s in tests. */
  clientLeaseTestOverrides?: { graceMs?: number; heartbeatMs?: number };
  rawHtml?: string;
  renderHtml?: boolean;
  convertHtml?: boolean;
  agentCwd?: string;
  /** Project name for keying per-file version history (powers the annotate version diff). */
  project?: string;
  /**
   * Live local app annotation (mode "annotate-app"): the server starts a
   * loopback reverse proxy (node:http transport over the shared core)
   * mirroring targetUrl and serves the composed bridge body from it. The
   * caller supplies the bridge sources; the server owns the per-session
   * token. Refused outright in remote mode.
   */
  liveApp?: {
    targetUrl: string;
    bridgeScript: string;
    bridgeBootstrap: string;
    annotationCss: string;
  };
}

/** The reviewer's decision, as `waitForDecision` resolves it. */
interface AnnotateOutcome {
  feedback: string;
  annotations: unknown[];
  exit?: boolean;
  approved?: boolean;
  selectedMessageId?: string;
  feedbackScope?: "message" | "messages";
  /** A Done with nothing to send (see isNothingToSendFeedbackBody). */
  nothingToSend?: boolean;
  /** The host closed the session: an `exit` that keeps the draft. */
  closedBy?: "agent";
  /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
  unsentAnnotations?: number;
}

const isUrl = (target: string): boolean => /^https?:\/\//iu.test(target);

/** The page a rendered-HTML session shows, or undefined for every other session. */
const renderedHtml = (options: AnnotateServerOptions): string | undefined =>
  options.renderHtml === true ? nonEmpty(options.rawHtml) : undefined;

const sessionMode = (options: AnnotateServerOptions): string =>
  nonEmpty(options.mode) ?? "annotate";

/** The folder a folder session reviews. */
const reviewedFolder = (options: AnnotateServerOptions): string | undefined =>
  options.mode === "annotate-folder" ? nonEmpty(options.folderPath) : undefined;

/** The app a live session mirrors. */
const reviewedApp = (options: AnnotateServerOptions) =>
  options.mode === "annotate-app" ? options.liveApp : undefined;

/** One document on disk, reviewed on its own. */
const isSingleLocalFile = (options: AnnotateServerOptions): boolean =>
  sessionMode(options) === "annotate" && !isUrl(options.filePath);

/** Several files reviewed as one, in review order: mirror of packages/server/annotate.ts. */
interface ReviewedBundle {
  files: AnnotateBundleFile[];
  paths: string[];
  root: string;
}

const reviewedBundle = (
  options: AnnotateServerOptions
): ReviewedBundle | null => {
  if (options.mode !== "annotate-bundle") {
    return null;
  }
  const files = [...(options.bundleFiles ?? [])];
  if (files.length < 2) {
    throw new Error("An annotate bundle needs at least two files");
  }
  const paths = files.map((file) => file.path);
  return { files, paths, root: annotateBundleRoot(paths) };
};

/**
 * Draft identity. Content-derived for the modes that HAVE content, and
 * path-derived for the modes that do not: a live app session resolves
 * `markdown` to "" by construction (the page lives behind the proxy), so
 * its target is its identity — hashing the empty body would give every
 * live session on the machine one shared draft slot. Folder sessions key
 * by folder path for the same reason. liveAppDraftIdentity is the shared
 * normalization, so Bun and Pi sessions key the same target identically.
 */
const draftIdentity = (
  options: AnnotateServerOptions,
  bundle: ReviewedBundle | null
): string => {
  const app = reviewedApp(options);
  if (app) {
    return `annotate-app\0${liveAppDraftIdentity(app.targetUrl)}`;
  }
  const folder = reviewedFolder(options);
  if (hasText(folder)) {
    return `folder:${path.resolve(folder)}`;
  }
  if (bundle) {
    return `bundle:\0${bundle.paths.join("\0")}`;
  }
  return renderedHtml(options) ?? options.markdown;
};

/**
 * Drafts follow the file as well as its text: mirror of the Bun server
 * (packages/server/annotate.ts), logic in annotate-draft.ts. Not governed
 * by PLANNOTATOR_ANNOTATE_HISTORY: drafts are crash recovery.
 */
const createDrafts = (
  options: AnnotateServerOptions,
  bundle: ReviewedBundle | null,
  isAllowed: (file: string) => boolean
) => {
  const filePath = annotateDraftFilePath({
    mode: sessionMode(options),
    filePath: options.filePath,
  });
  const hasDocuments =
    filePath !== null || hasText(reviewedFolder(options)) || bundle !== null;
  return createAnnotateDraftSession({
    contentKey: contentHash(draftIdentity(options, bundle)),
    filePath,
    documents: hasDocuments ? { isAllowed } : null,
  });
};

/** What a host is told this session reviews. */
const hostDocuments = (
  options: AnnotateServerOptions,
  bundle: ReviewedBundle | null
): string[] => {
  if (options.mode === "annotate-last") {
    return [];
  }
  if (bundle) {
    return [...bundle.paths];
  }
  const target =
    reviewedFolder(options) ??
    reviewedApp(options)?.targetUrl ??
    options.filePath;
  return target ? [target] : [];
};

const feedbackSurface = (
  options: AnnotateServerOptions,
  bundle: ReviewedBundle | null
): FeedbackSurface => {
  if (
    options.mode === "annotate-app" ||
    options.mode === "annotate-last" ||
    options.mode === "annotate-folder"
  ) {
    return options.mode;
  }
  if (bundle) {
    return "annotate-bundle";
  }
  return isSingleLocalFile(options) ? "annotate" : "annotate-url";
};

/** What the feedback archive says an annotate decision was about. */
const feedbackTarget = (
  options: AnnotateServerOptions,
  bundle: ReviewedBundle | null,
  annotations: unknown[]
): FeedbackTarget => {
  const app = reviewedApp(options);
  if (app) {
    return { url: app.targetUrl };
  }
  if (bundle) {
    return {
      documents: annotateBundleDocumentCounts(bundle.paths, annotations),
    };
  }
  if (isUrl(options.filePath)) {
    return { url: options.filePath };
  }
  return {
    filePath:
      options.mode === "annotate-last"
        ? options.filePath
        : path.resolve(options.filePath),
  };
};

const feedbackDecision = (
  approved: boolean,
  hasContent: boolean
): FeedbackDecision => {
  if (!approved) {
    return "feedback";
  }
  return hasContent ? "approved-with-notes" : "approved";
};

/**
 * Per-file version history → powers the native version diff in annotate mode.
 * Unlike the plan flow (slug = first-heading + date), annotate keys history by
 * file path so re-opening the same file groups its versions across edits even
 * when headings change. Diff content is the markdown, or the raw HTML source
 * when rendering HTML. Single local file sessions are the only ones snapshotted
 * eagerly: URL, agent-message, and live-app sessions never write session
 * content to the data dir, and folder sessions do it lazily through /api/doc
 * (createDocumentHistory).
 *
 * History is an enhancement, never a gate: a read-only/full data dir
 * must degrade to stateless annotate (no version diff), not fail the
 * whole session before the UI ever opens. (computeAnnotateHistory never
 * throws — it logs and returns null on any storage error.)
 */
const snapshotReviewedFile = (
  options: AnnotateServerOptions,
  project: string
): AnnotateHistoryResult | null => {
  const content = renderedHtml(options) ?? options.markdown;
  return isSingleLocalFile(options) && content.length > 0
    ? computeAnnotateHistory(project, path.resolve(options.filePath), content)
    : null;
};

/**
 * The same per-file version history for the documents of a folder or bundle
 * session: run the first time a file is opened via /api/doc (not eagerly for
 * every file in a folder) and memoized per resolved absolute path for the life
 * of this server — reopening the same file in this session never re-snapshots.
 * The memo drops `diffCurrent` (it always equals the request's own content
 * and the client never reads it off /api/doc) — only slug/previousPlan/
 * versionInfo are retained.
 */
const createDocumentHistory = (project: string) => {
  const cache = new Map<string, FolderAnnotateHistory | null>();
  return (file: string, content: string): FolderAnnotateHistory | null => {
    const cached = cache.get(file);
    if (cached !== undefined) {
      return cached;
    }
    const full = computeAnnotateHistory(project, file, content);
    const result: FolderAnnotateHistory | null = full
      ? {
          slug: full.slug,
          previousPlan: full.previousPlan,
          versionInfo: full.versionInfo,
        }
      : null;
    cache.set(file, result);
    return result;
  };
};

/** A bundle saves each text file's version history when it opens (mirrors packages/server/annotate.ts). */
const snapshotBundle = (
  bundle: ReviewedBundle,
  snapshot: ReturnType<typeof createDocumentHistory>
): void => {
  for (const file of bundle.files) {
    if (file.renderAs === "html" || !isAnnotatableTextPath(file.path)) {
      continue;
    }
    try {
      snapshot(file.path, readFileSync(file.path, "utf-8"));
    } catch {
      // Unreadable now: /api/doc reports the problem when it is opened.
    }
  }
};

type RootHtmlRead =
  | { kind: "current"; html: string }
  | { kind: "snapshot"; reason: "missing" | "too-large" | "unreadable" };

/**
 * A local rendered-HTML root is served from its CURRENT bytes, not the
 * startup snapshot: the reviewer can Refresh in-app or reload the tab after
 * an agent edits the file, and both /api/plan and /api/share-html must then
 * describe the page the annotations were placed on. The snapshot is only
 * the fallback when the file is gone or has grown past the annotate cap.
 */
const createRootHtmlReader = (options: AnnotateServerOptions) => {
  const file =
    hasText(renderedHtml(options)) && !isUrl(options.filePath)
      ? path.resolve(options.filePath)
      : null;
  // The fallback is silent to the reviewer, so the reason is logged once per
  // session: a genuine bug in the read must not hide behind the snapshot.
  let warned = false;
  const warnUnreadable = (err: unknown): void => {
    if (warned) {
      return;
    }
    warned = true;
    const message = err instanceof Error ? err.message : String(err);
    console.warn(
      `[plannotator] could not read the HTML root ${file}; serving the startup snapshot instead: ${message}`
    );
  };
  const read = (): RootHtmlRead | null => {
    if (!hasText(file)) {
      return null;
    }
    // A present-but-unreadable root (permissions revoked, the path replaced
    // by a directory) is the same fallback as a missing one: the startup
    // snapshot, with its version diff. The read must never throw out of the
    // request handler: an unhandled rejection there leaves /api/plan
    // unanswered and the tab hangs on reload.
    try {
      if (!existsSync(file)) {
        return { kind: "snapshot", reason: "missing" };
      }
      if (statSync(file).size > MAX_ANNOTATABLE_FILE_BYTES) {
        return { kind: "snapshot", reason: "too-large" };
      }
      return { kind: "current", html: readFileSync(file, "utf-8") };
    } catch (error) {
      warnUnreadable(error);
      return { kind: "snapshot", reason: "unreadable" };
    }
  };
  return { file, read };
};

/** Where Edit Mode writes in a single-file session; null when the session has no one source file. */
const singleSourceFile = (options: AnnotateServerOptions): string | null => {
  if (
    !isSingleLocalFile(options) ||
    options.sourceConverted === true ||
    hasText(renderedHtml(options))
  ) {
    return null;
  }
  const capability = createSourceSaveCapability(
    "single-file",
    options.filePath
  );
  return capability.enabled
    ? capability.path
    : resolveUserPath(options.filePath);
};

/** Why this session's own document is never written back, or null when it may be. */
const readOnlySourceReason = (options: AnnotateServerOptions) => {
  if (options.mode === "annotate-last") {
    return "message-mode";
  }
  if (
    options.mode === "annotate-folder" ||
    options.mode === "annotate-bundle"
  ) {
    return "folder-mode";
  }
  if (hasText(renderedHtml(options))) {
    return "html-render";
  }
  if (options.sourceConverted === true) {
    return "converted-source";
  }
  return isUrl(options.filePath) ? "not-local-file" : null;
};

/** The session's own document as it is on disk now, and whether Edit Mode may save it. */
const readPrimarySource = (
  options: AnnotateServerOptions,
  sourceFile: string | null
): { plan: string; sourceSave: SourceSaveCapability } => {
  const plan = options.markdown;
  const reason = readOnlySourceReason(options);
  if (reason !== null) {
    return { plan, sourceSave: disabledSourceSave(reason) };
  }

  const sourceSave = createSourceSaveCapability(
    "single-file",
    sourceFile ?? options.filePath
  );
  if (!sourceSave.enabled) {
    if (sourceSave.reason === "missing-file" && hasText(sourceFile)) {
      const missing = createSourceSaveCapabilityFromText(
        "single-file",
        sourceFile,
        plan
      );
      if (missing.enabled) {
        return { plan, sourceSave: missing };
      }
    }
    return { plan, sourceSave };
  }

  try {
    const snapshot = readSourceFileSnapshot(sourceSave.path);
    return {
      plan: snapshot.text,
      sourceSave: {
        ...sourceSave,
        hash: snapshot.hash,
        mtimeMs: snapshot.mtimeMs,
        size: snapshot.size,
        eol: snapshot.eol,
      },
    };
  } catch {
    return { plan, sourceSave: disabledSourceSave("unreadable-file") };
  }
};

const isPromptRuntime = (value: string): value is PromptRuntime =>
  Object.hasOwn(PLAN_TOOL_NAMES, value);

/**
 * Resolved copy-wrapper templates (config-aware, placeholders
 * intact) so clipboard Copy matches what Send Feedback produces
 * instead of the plan-deny wrap (#1107). Resolved per request so
 * config edits mid-session behave like Send Feedback (which
 * resolves at submit time).
 */
const feedbackTemplates = (origin: string) => {
  const runtime = isPromptRuntime(origin) ? origin : undefined;
  return {
    fileFeedback: getAnnotateFileFeedbackTemplate(runtime),
    messageFeedback: getAnnotateMessageFeedbackTemplate(runtime),
  };
};

/** Which messages a multi-message annotate-last decision covers. */
const messageScope = (
  body: Record<string, unknown>
): Pick<AnnotateOutcome, "selectedMessageId" | "feedbackScope"> => ({
  ...(typeof body.selectedMessageId === "string"
    ? { selectedMessageId: body.selectedMessageId }
    : {}),
  ...(body.feedbackScope === "messages" || body.feedbackScope === "message"
    ? { feedbackScope: body.feedbackScope }
    : {}),
});

const isOptionalList = (value: unknown): boolean =>
  value === undefined || Array.isArray(value);

const isApprovalBody = (body: Record<string, unknown>): boolean =>
  (body.feedback === undefined || typeof body.feedback === "string") &&
  isOptionalList(body.annotations) &&
  isOptionalList(body.codeAnnotations) &&
  (body.draftGeneration === undefined ||
    typeof body.draftGeneration === "number");

const SOURCE_SAVE_STATUS: Partial<Record<string, number>> = {
  conflict: 409,
  "invalid-request": 400,
  "not-writable": 403,
};

const hasAllowedOrigin = (req: IncomingMessage): boolean =>
  isSameOriginOrNoOrigin(
    req.headers.origin ?? null,
    req.headers.host ?? "",
    req.headers["sec-fetch-site"]
  );

const assetError = (
  res: import("node:http").ServerResponse,
  status: number,
  message: string,
  asDocument: boolean,
  name?: string
): void => {
  if (!asDocument) {
    json(res, { error: message }, status);
    return;
  }
  res.writeHead(status, htmlAssetDocumentHeaders(HTML_ASSET_ERROR_CSP));
  res.end(buildHtmlAssetErrorDocument(status, message, name));
};

const sendAlreadyDecided = (res: import("node:http").ServerResponse): void => {
  json(res, { error: "This review session has already been decided." }, 409);
};

const routePostConfig = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches = url.pathname === "/api/config" && req.method === "POST";
  if (!matches) {
    return false;
  }
  if (!hasAllowedOrigin(req)) {
    json(res, { error: "Cross-origin config writes are not allowed" }, 403);
    return true;
  }
  try {
    const body = (await parseBody(req)) as {
      displayName?: string;
      diffOptions?: Record<string, unknown>;
      theme?: Record<string, unknown>;
      favicon?: FaviconStyle;
      autoUpdate?: unknown;
      updateCheck?: unknown;
      agentTool?: unknown;
      conventionalComments?: boolean;
      agentTerminalSide?: unknown;
      agentTerminalDefaultAgent?: unknown;
    };
    const toSave: Record<string, unknown> = {};
    if (body.displayName !== undefined) {
      toSave.displayName = body.displayName;
    }
    if (body.diffOptions !== undefined) {
      toSave.diffOptions = body.diffOptions;
    }
    if (body.theme !== undefined) {
      toSave.theme = body.theme;
    }
    if (isFaviconStyle(body.favicon)) {
      toSave.favicon = body.favicon;
    }
    if (typeof body.autoUpdate === "boolean") {
      toSave.autoUpdate = body.autoUpdate;
    }
    if (typeof body.updateCheck === "boolean") {
      toSave.updateCheck = body.updateCheck;
    }
    // The agent tool switch: boolean only; it applies to the next session.
    if (typeof body.agentTool === "boolean") {
      toSave.agentTool = body.agentTool;
    }
    if (body.conventionalComments !== undefined) {
      toSave.conventionalComments = body.conventionalComments;
    }
    if (isAgentTerminalSide(body.agentTerminalSide)) {
      toSave.agentTerminalSide = body.agentTerminalSide;
    }
    if (typeof body.agentTerminalDefaultAgent === "string") {
      toSave.agentTerminalDefaultAgent = body.agentTerminalDefaultAgent;
    }
    if (Object.keys(toSave).length > 0) {
      saveConfig(toSave);
    }
    if (agentToolSaveFailed(toSave)) {
      json(res, { error: "Could not save the setting to config.json." }, 500);
      return true;
    }
    json(res, { ok: true });
  } catch {
    json(res, { error: "Invalid request" }, 400);
  }

  return true;
};

const routeImage = ({ res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/image";
  if (!matches) {
    return false;
  }
  handleImageRequest(res, url);

  return true;
};

const routePostUpload = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches = url.pathname === "/api/upload" && req.method === "POST";
  if (!matches) {
    return false;
  }
  await handleUploadRequest(req, res);

  return true;
};

const routeObsidianVaults = ({ res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/obsidian/vaults";
  if (!matches) {
    return false;
  }
  handleObsidianVaultsRequest(res);

  return true;
};

const routeGetSkills = ({ req, res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/skills" && req.method === "GET";
  if (!matches) {
    return false;
  }
  handleReferenceSkillsRequest(res);

  return true;
};

const routeGetSkillsContent = ({ req, res, url }: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/skills/content" && req.method === "GET";
  if (!matches) {
    return false;
  }
  handleReferenceSkillContentRequest(res, url);

  return true;
};

const routeGetReferenceObsidianFiles = ({
  req,
  res,
  url,
}: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/reference/obsidian/files" && req.method === "GET";
  if (!matches) {
    return false;
  }
  handleObsidianFilesRequest(res, url);

  return true;
};

const routeGetReferenceObsidianDoc = ({
  req,
  res,
  url,
}: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/reference/obsidian/doc" && req.method === "GET";
  if (!matches) {
    return false;
  }
  handleObsidianDocRequest(res, url);

  return true;
};

const routeGetReferenceFiles = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches =
    url.pathname === "/api/reference/files" && req.method === "GET";
  if (!matches) {
    return false;
  }
  await handleFileBrowserRequest(res, url);

  return true;
};

const routeGetReferenceFilesStream = ({
  req,
  res,
  url,
}: RouteContext): boolean => {
  const matches =
    url.pathname === "/api/reference/files/stream" && req.method === "GET";
  if (!matches) {
    return false;
  }
  handleFileBrowserStreamRequest(req, res, url);

  return true;
};

const routeFaviconPng = ({ res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/favicon.png";
  if (!matches) {
    return false;
  }
  handleFavicon(res);

  return true;
};

const routePostSaveNotes = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches = url.pathname === "/api/save-notes" && req.method === "POST";
  if (!matches) {
    return false;
  }
  await handleSaveNotesRequest(req, res);

  return true;
};

const refuseRemoteLiveApp = (options: AnnotateServerOptions): void => {
  // Remote hard-off, defense in depth behind the command-side check: a live
  // proxy relays the user's authenticated dev app, so it must never coexist
  // with a beyond-loopback annotate bind. No override env var exists on
  // purpose (mirrors packages/server/annotate.ts).
  if (options.liveApp && isRemoteSession()) {
    throw new Error("Live app annotation is unavailable in remote mode");
  }
};

const CLIENT_LEASE_TIMINGS = {
  graceMs: ANNOTATE_CLIENT_LEASE_GRACE_MS,
  heartbeatMs: ANNOTATE_CLIENT_LEASE_HEARTBEAT_MS,
};

// Diagram sources (.mmd/.mermaid/.dot/.gv) render through the diagram
// engine rather than the markdown pipeline: the document body stays the
// raw file text and /api/plan names the engine in `renderAs`. Mirrors
// packages/server/annotate.ts; the decision itself is shared and pure.
const diagramKindOf = (options: AnnotateServerOptions) =>
  annotateDiagramRenderKind({
    filePath: options.filePath,
    mode: sessionMode(options),
    ...(options.renderHtml === undefined
      ? {}
      : { renderHtml: options.renderHtml }),
    ...(options.sourceConverted === undefined
      ? {}
      : { sourceConverted: options.sourceConverted }),
  });

const routeMissingEmbed = ({ req, res, url }: RouteContext): boolean => {
  if (
    !isFramedEmbeddedDocumentRequest(
      firstHeader(req.headers["sec-fetch-dest"]),
      url.pathname
    )
  ) {
    return false;
  }
  // Nested-document guard: a request the browser will render inside a
  // frame AND whose path names a file must never receive the editor
  // app. Relative embeds are anchored at their own directory by the
  // asset-route <base href>, so anything reaching here names a file
  // that genuinely is not there. The path condition keeps the app
  // document itself (`/`, which is how the VS Code extension frames a
  // session) out of the guard — see pathNamesEmbeddedDocument.
  const name = url.pathname.split("/").findLast((segment) => segment !== "");
  res.writeHead(404, htmlAssetDocumentHeaders(HTML_ASSET_ERROR_CSP));
  res.end(buildHtmlAssetErrorDocument(404, "Not found", name));

  return true;
};

const routeUnknownApi = ({ res, url }: RouteContext): boolean => {
  if (!url.pathname.startsWith("/api/")) {
    return false;
  }
  handleApiNotFound(res, url.pathname);

  return true;
};

export const startAnnotateServer = async (
  options: AnnotateServerOptions
): Promise<AnnotateServerResult> => {
  refuseRemoteLiveApp(options);
  const bundle = reviewedBundle(options);
  const mode = sessionMode(options);
  const origin = options.origin ?? "pi";

  const gitUser = detectGitUser();
  const { sharingEnabled, shareBaseUrl, pasteApiUrl } = resolveSharing(options);

  const { promise: decisionPromise, resolve: resolveDecision } =
    Promise.withResolvers<AnnotateOutcome>();

  // Every decision producer goes through this: connected tabs and the client
  // lease below race, and a producer that loses must not delete the reviewer's
  // draft or report success for an outcome the caller never received.
  const decision = createAnnotateDecisionSettler(resolveDecision);
  // Stale-tab guard (packages/core/server-session.ts): advertised on
  // /api/plan and echoed by every decision; a different nonce is refused
  // with 409 session_mismatch before anything settles. Missing is accepted.
  const serverSession = createServerSessionNonce();
  // Last-client abandonment lease: once the tab's client-lease stream
  // disconnects (as reported by the transport) and stays disconnected for the
  // grace period with no reconnect, the decision resolves as dismissed
  // instead of hanging the Pi orchestration forever. Grace timing is bounded
  // only for clean disconnects; abrupt/half-open connection loss is detected
  // on a best-effort basis by the transport and can take longer than
  // graceMs to be noticed at all. See packages/shared/annotate-client-lease.ts
  // (vendored to generated/annotate-client-lease.ts by vendor.sh).
  const { graceMs: clientLeaseGraceMs, heartbeatMs: clientLeaseHeartbeatMs } = {
    ...CLIENT_LEASE_TIMINGS,
    ...options.clientLeaseTestOverrides,
  };

  const diagramRenderKind = diagramKindOf(options);
  const clientLease = createAnnotateClientLeaseTracker(
    () => {
      decision.settle({ feedback: "", annotations: [], exit: true });
    },
    { graceMs: clientLeaseGraceMs }
  );

  const annotateDrafts = createDrafts(options, bundle, (file) =>
    isPathAllowed(file, getReferenceRootPaths())
  );

  // Host-only session control: mirrors packages/server/annotate.ts. Closing
  // is the reviewer's Close, marked closedBy "agent", WITHOUT deleting the
  // draft or archiving a decision the reviewer never made.
  const hostControlToken = resolveHostControlToken(options.hostControlToken);
  const hostControl: HostControl = {
    status: () => ({
      kind: options.mode === "annotate-last" ? "annotate-last" : "annotate",
      documents: hostDocuments(options, bundle),
      unsentAnnotations: annotateDrafts.countUnsent(countUnsentDraftComments),
      decided: decision.isSettled(),
    }),
    close: () => {
      const unsentAnnotations = annotateDrafts.countUnsent(
        countUnsentDraftComments
      );
      if (
        !decision.settle({
          feedback: "",
          annotations: [],
          exit: true,
          closedBy: "agent",
          unsentAnnotations,
        })
      ) {
        return { closed: false, reason: "decided" };
      }
      // Nothing is deleted, and a save still in flight from the tab lands:
      // the draft, its path copy and the document copies are all kept.
      annotateDrafts.closeKeepingDraft();
      clientLease.cancel();
      externalAnnotations.broadcast(hostSessionClosedEvent(unsentAnnotations));
      return { closed: true, unsentAnnotations };
    },
  };

  const annotateProjectName = options.project ?? "_unknown";
  const annotateHistoryEnabled = resolveAnnotateHistory(loadConfig());
  const annotateHistory = annotateHistoryEnabled
    ? snapshotReviewedFile(options, annotateProjectName)
    : null;
  const documentHistory = createDocumentHistory(annotateProjectName);
  if (bundle && annotateHistoryEnabled) {
    snapshotBundle(bundle, documentHistory);
  }

  // Durable submit records (#678): the caller consuming waitForDecision() may
  // be gone (agent-side timeout) by the time the reviewer clicks submit —
  // settling the promise then deleting the draft would leave the submitted
  // feedback existing nowhere. persistAnnotateSubmission writes the record to
  // {DATA_DIR}/history/{project}/{slug}/submissions/{timestamp}.md (next to
  // the file's annotate version history) BEFORE the draft delete.
  //
  // annotateHistory opt-out policy: PLANNOTATOR_ANNOTATE_HISTORY=0 means "do
  // not write annotated content to the data dir", and submitted feedback
  // quotes that content, so the record is skipped and the legacy submit
  // behavior (draft deleted) is preserved unchanged. A missing/timed-out
  // consumer is not detectable in-process (the server cannot know its caller
  // stopped reading), so there is no narrower condition to key off.
  //
  // Scope: identical to the version-history gate above — single local files
  // only. annotate-last / URL / folder sessions never wrote submit
  // records and still do not: their submissions quote agent messages or
  // fetched pages, which this record was never meant to persist. (Folder
  // sessions do write lazy per-file version history via /api/doc; that is
  // a separate, documented pipeline with its own gate.)
  //
  // Returns whether the draft delete may proceed: true when the record was
  // written, when there was no user content to lose, or when the session
  // does not persist; false only when a durable write was expected and
  // failed — the draft then stays behind as the recovery copy.
  // --- Durable feedback archive (Node mirror of packages/server/annotate.ts) ---
  //
  // Unlike the legacy #678 record above, the archive covers EVERY annotate
  // session type: it stores what the reviewer submitted, not a copy of the
  // annotated document. Both gates apply — PLANNOTATOR_ANNOTATE_HISTORY=0
  // still means "no annotate content in the data dir at all", and submitted
  // feedback quotes that content, so the fully-stateless annotate promise
  // stays verbatim true.
  const archiveAnnotateDecision = (
    feedbackText: string,
    annotationList: unknown[],
    outcome: FeedbackDecision
  ): boolean => {
    if (!resolveFeedbackHistory(loadConfig()) || !annotateHistoryEnabled) {
      return true;
    }
    return (
      appendFeedbackRecord({
        project: annotateProjectName,
        ...(options.origin === undefined ? {} : { origin: options.origin }),
        surface: feedbackSurface(options, bundle),
        decision: outcome,
        target: feedbackTarget(options, bundle, annotationList),
        feedback: feedbackText,
        annotations: annotationList,
      }) !== null
    );
  };

  const persistSubmittedDecision = (
    feedbackText: string,
    annotationList: unknown[],
    approved: boolean
  ): boolean => {
    const hasContent =
      feedbackText.trim().length > 0 || annotationList.length > 0;
    const archived = archiveAnnotateDecision(
      feedbackText,
      annotationList,
      feedbackDecision(approved, hasContent)
    );
    // Legacy #678 record: unchanged scope (single local files with content).
    let legacyDurable = true;
    if (hasContent && annotateHistoryEnabled && isSingleLocalFile(options)) {
      legacyDurable =
        persistAnnotateSubmission({
          project: annotateProjectName,
          sessionPath: path.resolve(options.filePath),
          feedback: feedbackText,
          annotations: annotationList,
          approved,
        }) !== null;
    }
    // A failed write only holds the draft back when there was content to lose.
    return legacyDurable && (archived || !hasContent);
  };

  // Detect repo info (cached for this session)
  const repoInfo = getRepoInfo();

  const externalAnnotations = createExternalAnnotationHandler("plan");
  // Set once bound: "Ask this session" answers only a loopback Host with this port.
  const bound: { port?: number } = {};
  const aiRuntime = resolveAIEnabled()
    ? await createPiAIRuntime({
        ...(options.sessionBridge === undefined
          ? {}
          : { sessionBridge: options.sessionBridge }),
        getServerPort: () => bound.port,
      })
    : null;
  const htmlAssets = createHtmlAssetRegistry(
    options.mode === "annotate-folder" ? options.folderPath : undefined
  );
  let agentTerminalCapability: AgentTerminalCapability = {
    enabled: false,
    reason: "unsupported-runtime",
  };

  const isAllowedHtmlSharePath = (targetPath: string): boolean => {
    const roots = new Set<string>([process.cwd()]);
    if (hasText(options.folderPath)) {
      roots.add(options.folderPath);
    }
    for (const file of bundle?.paths ?? []) {
      roots.add(path.dirname(file));
    }
    if (!bundle && !isUrl(options.filePath)) {
      roots.add(path.dirname(options.filePath));
    }
    for (const root of roots) {
      if (isWithinDirectory(targetPath, root)) {
        return true;
      }
    }
    return false;
  };

  const rootHtml = createRootHtmlReader(options);

  // The in-app Refresh re-reads the root through /api/doc. For the ROOT
  // document only (linked docs are unchanged), the response also carries the
  // version-diff fields /api/plan serves, recomputed against the bytes just
  // read, so a refresh keeps the "Show changes" toggle exactly like a reload.
  const rootHtmlVersionDiff =
    hasText(rootHtml.file) && annotateHistory
      ? {
          path: rootHtml.file,
          compute: (currentHtml: string) => ({
            previousPlan: annotateHistory.previousPlan,
            versionInfo: annotateHistory.versionInfo,
            ...(hasText(annotateHistory.previousPlan)
              ? {
                  diffHtml: htmlAssets.rewriteHtml(
                    htmlDiff(annotateHistory.previousPlan, currentHtml),
                    options.filePath
                  ),
                }
              : {}),
          }),
        }
      : undefined;

  const handleShareHtml = (
    res: import("node:http").ServerResponse,
    url: URL
  ): void => {
    if (isUrl(options.filePath)) {
      json(
        res,
        { error: "Raw HTML sharing is unavailable for URL annotations" },
        400
      );
      return;
    }

    const sourcePath = path.resolve(options.filePath);
    const requestedPath = hasText(url.searchParams.get("path"))
      ? path.resolve(required(url.searchParams.get("path")))
      : sourcePath;
    if (!/\.html?$/iu.test(requestedPath)) {
      json(
        res,
        { error: "Share HTML is only available for HTML documents" },
        400
      );
      return;
    }
    if (!isAllowedHtmlSharePath(requestedPath)) {
      json(res, { error: "Access denied" }, 403);
      return;
    }

    try {
      let htmlContent: string;
      if (hasText(rootHtml.file) && requestedPath === rootHtml.file) {
        const read = rootHtml.read();
        if (read?.kind === "snapshot" && read.reason === "too-large") {
          json(res, { error: "File too large to share (max 2MB)" }, 413);
          return;
        }
        htmlContent =
          read?.kind === "current" ? read.html : required(options.rawHtml);
      } else {
        htmlContent = readFileSync(requestedPath, "utf-8");
      }
      json(res, {
        shareHtml: htmlAssets.inlineHtml(htmlContent, requestedPath),
      });
    } catch {
      json(res, { error: "Failed to prepare share HTML" }, 500);
    }
  };

  const sourceFile = singleSourceFile(options);
  // A review of several files: Edit Mode may write exactly the bundle's own
  // files (real paths, captured now, as a single-file session captures its
  // one file), never a document they link to.
  const bundleSourceSavePaths = bundle
    ? resolveBundleSourceSavePaths(bundle.paths)
    : null;
  const openedSourceFilePaths = new Set<string>(
    hasText(sourceFile) ? [sourceFile] : []
  );

  const getReferenceRootPaths = () =>
    getAnnotateReferenceRootPaths({
      mode,
      filePath: options.filePath,
      ...(options.folderPath === undefined
        ? {}
        : { folderPath: options.folderPath }),
      initialSingleFileSourcePath: sourceFile,
      bundlePaths: bundle?.paths ?? [],
    });

  // Live app session state, populated after the annotate port is known (the
  // editor origins carry the port) and before the URL is returned to the
  // caller for advertisement.
  let liveProxy: LiveAppProxy | null = null;
  let liveSessionToken = "";
  let liveAppUrl = "";

  const routeHostControl = ({ req, res, url }: RouteContext): boolean => {
    if (
      !handleHostControl(req, res, url, {
        token: hostControlToken,
        getServerPort: () => bound.port,
        control: hostControl,
      })
    ) {
      return false;
    }
    return true;
  };

  const routeExternalAnnotations = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    if (!(await externalAnnotations.handle(req, res, url))) {
      return false;
    }
    return true;
  };

  const routePiAIRequest = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    if (
      !url.pathname.startsWith("/api/ai/") ||
      !(await handlePiAIRequest(req, res, url, aiRuntime))
    ) {
      return false;
    }
    return true;
  };

  // API: Client-lease SSE — see generated/annotate-client-lease.ts.
  // Only local direct structured annotate gates advertise and serve
  // this; other sessions get a 404.
  const routeClientLease = ({ req, res, url }: RouteContext): boolean => {
    const matches =
      url.pathname === ANNOTATE_CLIENT_LEASE_STREAM_PATH &&
      req.method === "GET";
    if (!matches) {
      return false;
    }
    if (options.clientLeaseSupported !== true) {
      res.writeHead(404);
      res.end("Client lease unavailable");
      return true;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.setTimeout(0);

    const session = createAnnotateClientLeaseStreamSession({
      tracker: clientLease,
      heartbeatMs: clientLeaseHeartbeatMs,
      write: (chunk) => {
        res.write(chunk);
      },
      endStream: () => {
        res.end();
      },
    });

    // `req.on("close")` reliably fires on client disconnect; `res.on("close")`
    // is registered too as defense-in-depth for Node runtimes/versions where
    // only the response object emits it. `session.close()` is idempotent so a
    // double-fire is harmless.
    req.on("close", () => {
      session.close();
    });
    res.on("close", () => {
      session.close();
    });

    return true;
  };

  /** What every /api/plan answer carries, whatever the session reviews. */
  const sessionFields = () => ({
    origin,
    filePath: options.filePath,
    serverSession,
    gate: options.gate ?? false,
    approvalNotesSupported: options.approvalNotesSupported ?? false,
    clientLease:
      options.clientLeaseSupported === true
        ? { enabled: true, reconnectGraceMs: clientLeaseGraceMs }
        : { enabled: false },
    repoInfo,
    serverConfig: getServerConfig(gitUser, currentPiHost()),
    ...piUpdateAdvert(options.origin),
    agentTerminal: agentTerminalCapability,
    feedbackTemplates: feedbackTemplates(origin),
  });

  const routeGetLiveApp = ({ req, res, url }: RouteContext): boolean => {
    const app = reviewedApp(options);
    const matches =
      url.pathname === "/api/plan" && req.method === "GET" && app !== undefined;
    if (!matches) {
      return false;
    }
    // Live app session: no rawHtml, no renderAs, no version fields,
    // sharing off. The client frames appUrl (the loopback proxy) and
    // authenticates the bridge with liveToken. Mirrors the Bun
    // server's annotate-app payload (packages/server/annotate.ts).
    json(res, {
      ...sessionFields(),
      plan: "",
      mode: options.mode,
      sourceInfo: options.sourceInfo ?? app.targetUrl,
      appUrl: liveAppUrl,
      targetUrl: app.targetUrl,
      liveToken: liveSessionToken,
      sharingEnabled: false,
      convertHtml: false,
      projectRoot: process.cwd(),
    });

    return true;
  };

  /**
   * The page a rendered-HTML session shows and its version diff. Local
   * rendered-HTML roots serve their current bytes (see
   * createRootHtmlReader); every other session serves what it started with.
   *
   * The version-diff fields describe the SAVED baseline: previousPlan
   * and versionInfo name the version history saved at startup, which
   * stays the correct "previous version" however often the file is
   * edited afterwards. When the served bytes differ from the startup
   * snapshot the diff is RECOMPUTED against them (htmlDiff is pure,
   * and a GET never writes history), so a tab reload after an agent
   * edit keeps the "Show changes" toggle instead of losing it for
   * the rest of the session. The in-app Refresh reads the same
   * fields off /api/doc (rootHtmlVersionDiff), so refresh and
   * reload converge on the same state. Mirrors packages/server/annotate.ts.
   */
  const htmlFields = (servedHtml: string | undefined) => {
    if (options.renderHtml !== true || !hasText(servedHtml)) {
      return { renderAs: diagramRenderKind ?? "markdown" };
    }
    const previousHtml = annotateHistory?.previousPlan;
    return {
      renderAs: "html",
      rawHtml: htmlAssets.rewriteHtml(servedHtml, options.filePath),
      // Render the version diff as the real page with inline
      // <ins>/<del> highlights (tag-aware htmlDiff), asset-rewritten the
      // same way as the live page so it renders identically.
      ...(hasText(previousHtml)
        ? {
            diffHtml: htmlAssets.rewriteHtml(
              htmlDiff(previousHtml, servedHtml),
              options.filePath
            ),
          }
        : {}),
    };
  };

  const historyFields = (servedHtml: string | undefined) =>
    annotateHistory
      ? {
          previousPlan: annotateHistory.previousPlan,
          versionInfo: annotateHistory.versionInfo,
          diffCurrent:
            servedHtml === options.rawHtml || !hasText(servedHtml)
              ? annotateHistory.diffCurrent
              : servedHtml,
        }
      : {};

  const routeGetPlan = ({ req, res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/plan" && req.method === "GET";
    if (!matches) {
      return false;
    }
    const rootRead = rootHtml.read();
    const servedHtml =
      rootRead?.kind === "current" ? rootRead.html : options.rawHtml;
    const primarySource = readPrimarySource(options, sourceFile);
    json(res, {
      ...sessionFields(),
      plan: primarySource.plan,
      mode,
      sourceInfo: options.sourceInfo,
      sourceConverted: options.sourceConverted ?? false,
      sourceSave: primarySource.sourceSave,
      ...htmlFields(servedHtml),
      convertHtml: options.convertHtml ?? false,
      ...historyFields(servedHtml),
      sharingEnabled,
      shareBaseUrl,
      pasteApiUrl,
      projectRoot:
        nonEmpty(options.folderPath) ?? nonEmpty(bundle?.root) ?? process.cwd(),
      // The bundle's files in review order (annotate-bundle only).
      ...(bundle ? { bundle: bundle.files } : {}),
      // Extra extensions the user registered as markdown (#1307).
      // The renderer needs them to linkify relative/wiki links to
      // sibling docs the same way it linkifies .md ones.
      markdownExtensions: getExtraMarkdownExtensions(),
      ...(annotateDrafts.documentsEnabled ? { documentDrafts: true } : {}),
      ...(options.recentMessages
        ? { recentMessages: options.recentMessages }
        : {}),
    });

    return true;
  };

  const routeGetPlanVersion = ({ req, res, url }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/plan/version" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // fetch a specific version of the annotated file (version diff base picker)
    //
    // Folder sessions pass `?path=` (optionally `&base=`) to identify which
    // file's history to read, resolved and containment-checked exactly like
    // /api/doc; the slug is always derived server-side from that resolved
    // path — a client-supplied slug is never accepted, since the history
    // lookup joins it into a filesystem path unsanitized. Without `path`,
    // behavior is unchanged: the single session's own history is used.
    const pathParam = url.searchParams.get("path");
    let slug: string;
    if (pathParam === null) {
      if (!annotateHistory) {
        json(res, { error: "No version history" }, 404);
        return true;
      }
      ({ slug } = annotateHistory);
    } else {
      const resolved = resolveAllowedDocPath(
        pathParam,
        url.searchParams.get("base"),
        {
          rootPaths: getReferenceRootPaths(),
        }
      );
      if (resolved.kind === "denied") {
        json(
          res,
          { error: "Access denied: path is outside project root" },
          403
        );
        return true;
      }
      slug = deriveAnnotateHistorySlug(resolved.path);
      if (getVersionCount(annotateProjectName, slug) === 0) {
        json(res, { error: "No version history" }, 404);
        return true;
      }
    }
    const vParam = url.searchParams.get("v");
    const v = leadingInteger(vParam ?? "");
    if (Number.isNaN(v) || v < 1) {
      json(res, { error: "Invalid version number" }, 400);
      return true;
    }
    const content = getPlanVersion(annotateProjectName, slug, v);
    if (content === null) {
      json(res, { error: "Version not found" }, 404);
      return true;
    }
    json(res, { plan: content, version: v });

    return true;
  };

  const routeGetPlanVersions = ({ req, res, url }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/plan/versions" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // list all stored versions of the annotated file (Version Browser)
    // Same `?path=`/`&base=` parameterization as /api/plan/version above.
    const pathParam = url.searchParams.get("path");
    if (pathParam !== null) {
      const resolved = resolveAllowedDocPath(
        pathParam,
        url.searchParams.get("base"),
        {
          rootPaths: getReferenceRootPaths(),
        }
      );
      if (resolved.kind === "denied") {
        json(
          res,
          { error: "Access denied: path is outside project root" },
          403
        );
        return true;
      }
      const slug = deriveAnnotateHistorySlug(resolved.path);
      const versions = listVersions(annotateProjectName, slug);
      json(res, {
        project: annotateProjectName,
        slug: versions.length > 0 ? slug : null,
        versions,
      });
      return true;
    }
    if (!annotateHistory) {
      json(res, { project: annotateProjectName, slug: null, versions: [] });
      return true;
    }
    json(res, {
      project: annotateProjectName,
      slug: annotateHistory.slug,
      versions: listVersions(annotateProjectName, annotateHistory.slug),
    });

    return true;
  };

  const routeGetShareHtml = ({ req, res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/share-html" && req.method === "GET";
    if (!matches) {
      return false;
    }
    handleShareHtml(res, url);

    return true;
  };

  const routeHtmlAssets = ({ req, res, url }: RouteContext): boolean => {
    if (!htmlAssets.handle(req, res, url)) {
      return false;
    }
    return true;
  };

  const routeGetOpenInApps = ({ req, res, url }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/open-in/apps" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // Remote/headless sessions can't open apps on the user's machine, and
    // URL annotations have no local file to reveal — report unavailable so
    // the UI hides the control entirely.
    const urlSource = isUrl(options.filePath);
    if (isRemoteSession() || urlSource) {
      json(res, { available: false, apps: [] });
      return true;
    }
    json(res, { available: true, apps: getAvailableOpenInApps() });

    return true;
  };

  const routePostOpenIn = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/open-in" && req.method === "POST";
    if (!matches) {
      return false;
    }
    if (isRemoteSession() || isUrl(options.filePath)) {
      json(
        res,
        { ok: false, error: "Open in app is unavailable for this source" },
        400
      );
      return true;
    }
    try {
      const body = await parseBody(req);
      const { filePath } = body;
      if (typeof filePath !== "string" || !filePath) {
        json(res, { ok: false, error: "Missing filePath" }, 400);
        return true;
      }
      const appId = typeof body.appId === "string" ? body.appId : undefined;
      // Confine opens to the same reference roots /api/doc serves from,
      // so any linked doc the user can view can also be opened.
      const abs = resolveOpenInTarget(filePath, null, getReferenceRootPaths);
      if (abs === null) {
        json(
          res,
          { ok: false, error: "Path is outside the allowed directory" },
          403
        );
        return true;
      }
      const result = await openFileInApp(abs, appId);
      json(res, result, 200);
    } catch (error) {
      json(
        res,
        {
          ok: false,
          error: error instanceof Error ? error.message : "Failed to open file",
        },
        500
      );
    }

    return true;
  };

  const routeDraft = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/draft";
    if (!matches) {
      return false;
    }
    if (req.method === "POST") {
      try {
        const result = annotateDrafts.saveRequest(await parseBody(req));
        json(res, result.body, result.status);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save draft";
        console.error(`[draft] save failed: ${message}`);
        json(res, { error: message }, 500);
      }
    } else if (req.method === "DELETE") {
      annotateDrafts.remove(readDraftGenerationFromUrl(req));
      json(res, { ok: true });
    } else {
      const loaded = annotateDrafts.load();
      if (loaded.found) {
        json(res, loaded.draft);
      } else {
        json(
          res,
          {
            found: false,
            ...(loaded.draftGeneration === null
              ? {}
              : { draftGeneration: loaded.draftGeneration }),
          },
          404
        );
      }
    }

    return true;
  };

  const routeDraftDocument = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/draft/document";
    if (!matches) {
      return false;
    }
    if (req.method === "GET") {
      const result = annotateDrafts.loadDocument(url.searchParams.get("path"));
      json(res, result.body, result.status);
    } else if (req.method === "POST") {
      let body: unknown;
      try {
        body = await parseBody(req);
      } catch {
        json(res, { ok: false, error: "Invalid JSON" }, 400);
        return true;
      }
      const result = annotateDrafts.saveDocuments(body);
      json(res, result.body, result.status);
    } else {
      json(res, { error: "Method not allowed" }, 405);
    }

    return true;
  };

  const isMultiDocument = options.mode === "annotate-folder" || bundle !== null;
  const documentOptions = (): HandleDocOptions => ({
    rewriteHtml: htmlAssets.rewriteHtml,
    ...(sourceFile === null ? {} : { sourceSaveFilePath: sourceFile }),
    ...(options.mode === "annotate-folder" && options.folderPath !== undefined
      ? { sourceSaveFolderPath: options.folderPath }
      : {}),
    ...(bundleSourceSavePaths
      ? { sourceSaveBundlePaths: bundleSourceSavePaths }
      : {}),
    onSourceDocumentServed: (file) => {
      openedSourceFilePaths.add(file);
    },
    ...(isMultiDocument && annotateHistoryEnabled
      ? { annotateHistory: { compute: documentHistory } }
      : {}),
    ...(rootHtmlVersionDiff === undefined ? {} : { rootHtmlVersionDiff }),
    rootPaths: getReferenceRootPaths(),
  });

  const routeGetDoc = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/doc" && req.method === "GET";
    if (!matches) {
      return false;
    }
    // Inject source file's directory as base for relative path resolution.
    // Skip for URL annotations — there's no local directory to resolve against.
    if (
      !url.searchParams.has("base") &&
      options.filePath &&
      !isUrl(options.filePath)
    ) {
      url.searchParams.set(
        "base",
        reviewedFolder(options) ??
          bundle?.root ??
          path.dirname(path.resolve(options.filePath))
      );
    }
    if (options.convertHtml === true && !url.searchParams.has("convert")) {
      url.searchParams.set("convert", "1");
    }
    await handleDocRequest(res, url, documentOptions());

    return true;
  };

  /** The file an Edit Mode save may write, or null when the document is read-only here. */
  const sourceSaveTarget = (body: Record<string, unknown>): string | null => {
    if (sourceFile !== null) {
      const capability = createSourceSaveCapability("single-file", sourceFile);
      return capability.enabled ? capability.path : sourceFile;
    }
    if (typeof body.path !== "string") {
      return null;
    }
    if (bundleSourceSavePaths) {
      return resolveBundleSourceSaveTarget(body.path, bundleSourceSavePaths);
    }
    const folder = reviewedFolder(options);
    if (!hasText(folder)) {
      return null;
    }
    if (body.allowMissingBase !== true) {
      return resolveFolderSourceFile(body.path, folder);
    }
    // A file that is gone may be recreated only when this session showed it.
    const target = resolveFolderSourceFileForSave(body.path, folder);
    return hasText(target) &&
      !existsSync(target) &&
      !openedSourceFilePaths.has(target)
      ? null
      : target;
  };

  const routePostSourceSave = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/source/save" && req.method === "POST";
    if (!matches) {
      return false;
    }
    // Edit Mode writes the reviewer's files, so a page on another site
    // must never reach this (a preflight-free text/plain POST would).
    if (!hasAllowedOrigin(req)) {
      json(res, sourceSaveCrossOriginResponse(), 403);
      return true;
    }
    const body = await parseBody(req);
    // Stale-tab guard: a tab left open on a reused port must not write
    // files for a session it never showed. Missing is accepted.
    if (checkServerSession(body, serverSession) === "mismatch") {
      json(res, serverSessionMismatchBody(), 409);
      return true;
    }
    // Once the review is decided (feedback, approve, Close, or the
    // agent's close) a tab left open can no longer write the files:
    // the agent may already be editing them itself.
    if (decision.isSettled()) {
      json(res, sourceSaveDecidedResponse(), 409);
      return true;
    }

    if (typeof body.text !== "string" || typeof body.baseHash !== "string") {
      json(
        res,
        {
          ok: false,
          code: "invalid-request",
          message: "Expected text and baseHash.",
        },
        400
      );
      return true;
    }

    const targetPath = sourceSaveTarget(body);
    if (!hasText(targetPath)) {
      json(
        res,
        {
          ok: false,
          code: "not-writable",
          message: "This document cannot be saved to a file.",
        },
        403
      );
      return true;
    }

    const allowedRoot =
      options.mode === "annotate-folder" ? options.folderPath : undefined;
    const result = saveSourceFileAtomic(targetPath, body.text, body.baseHash, {
      allowMissingBase: body.allowMissingBase === true,
      ...(body.baseEol === "lf" || body.baseEol === "crlf"
        ? { missingBaseEol: body.baseEol }
        : {}),
      ...(allowedRoot === undefined ? {} : { allowedRoot }),
      ...(bundleSourceSavePaths ? { allowedFiles: bundleSourceSavePaths } : {}),
    });
    json(
      res,
      result,
      result.ok ? 200 : (SOURCE_SAVE_STATUS[result.code] ?? 500)
    );

    return true;
  };

  const routePostDocExists = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/doc/exists" && req.method === "POST";
    if (!matches) {
      return false;
    }
    await handleDocExistsRequest(res, req, {
      rootPaths: getReferenceRootPaths(),
    });

    return true;
  };

  const routePostExit = ({ req, res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/exit" && req.method === "POST";
    if (!matches) {
      return false;
    }
    // Exit posts carry no body: the nonce rides the query string.
    if (
      checkServerSession(
        { serverSession: url.searchParams.get("serverSession") ?? undefined },
        serverSession
      ) === "mismatch"
    ) {
      json(res, serverSessionMismatchBody(), 409);
      return true;
    }
    if (!decision.settle({ feedback: "", annotations: [], exit: true })) {
      sendAlreadyDecided(res);
      return true;
    }
    // Decision-only line — a dismissal has no content, so a failed
    // write must not change the legacy draft behavior.
    archiveAnnotateDecision("", [], "dismissed");
    annotateDrafts.settle(readDraftGenerationFromUrl(req));
    clientLease.cancel();
    json(res, { ok: true });

    return true;
  };

  const routePostApprove = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/approve" && req.method === "POST";
    if (!matches) {
      return false;
    }
    try {
      const body = await parseOptionalApprovalBody(req);
      if (!isApprovalBody(body)) {
        json(res, { error: "Invalid approval body." }, 400);
        return true;
      }
      if (checkServerSession(body, serverSession) === "mismatch") {
        json(res, serverSessionMismatchBody(), 409);
        return true;
      }

      const feedback = typeof body.feedback === "string" ? body.feedback : "";
      const annotations = isList(body.annotations) ? body.annotations : [];
      const approvalWon = decision.settle({
        feedback,
        annotations,
        approved: true,
        // Approval notes carry the same message scoping as /api/feedback —
        // without it, approve-with-notes in a multi-message annotate-last
        // session anchors to the last message instead of the one the
        // reviewer picked.
        ...messageScope(body),
      });
      if (!approvalWon) {
        sendAlreadyDecided(res);
        return true;
      }
      // Approve-with-notes carries user content — make it durable before
      // the draft (the reviewer's only other copy) is deleted (#678).
      if (persistSubmittedDecision(feedback, annotations, true)) {
        annotateDrafts.settle(readDraftGenerationFromBody(body));
      }
      clientLease.cancel();
      json(res, { ok: true });
    } catch (error) {
      json(
        res,
        {
          error: error instanceof Error ? error.message : "Invalid JSON body.",
        },
        400
      );
    }

    return true;
  };

  const routePostFeedback = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/feedback" && req.method === "POST";
    if (!matches) {
      return false;
    }
    try {
      const body = await parseBody(req);
      if (checkServerSession(body, serverSession) === "mismatch") {
        json(res, serverSessionMismatchBody(), 409);
        return true;
      }
      // Defensive: unlike /api/approve this does not type-validate its body, and
      // a malformed value must degrade to the legacy behavior (settle + delete
      // draft + 200), never throw into a 500.
      const feedback = typeof body.feedback === "string" ? body.feedback : "";
      const annotations = isList(body.annotations) ? body.annotations : [];
      const feedbackWon = decision.settle({
        feedback,
        annotations,
        ...messageScope(body),
        ...(isNothingToSendFeedbackBody(body) && { nothingToSend: true }),
      });
      if (!feedbackWon) {
        sendAlreadyDecided(res);
        return true;
      }
      // Make the submitted feedback durable BEFORE deleting the draft:
      // the decision promise's consumer may have timed out, and this
      // record is then the only surviving copy (#678).
      if (persistSubmittedDecision(feedback, annotations, false)) {
        annotateDrafts.settle(readDraftGenerationFromBody(body));
      }
      clientLease.cancel();
      json(res, { ok: true });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to process feedback";
      json(res, { error: message }, 500);
    }

    return true;
  };

  const routeApp = async ({ req, res }: RouteContext): Promise<boolean> => {
    await html(req, res, options.htmlContent, isRemoteSession());

    return true;
  };

  const routes: Route[] = [
    routeHostControl,
    routeExternalAnnotations,
    routePiAIRequest,
    routeClientLease,
    routeGetLiveApp,
    routeGetPlan,
    routeGetPlanVersion,
    routeGetPlanVersions,
    routeGetShareHtml,
    routePostConfig,
    routeImage,
    routeHtmlAssets,
    routePostUpload,
    routeGetOpenInApps,
    routePostOpenIn,
    routeDraft,
    routeDraftDocument,
    routeGetDoc,
    routePostSourceSave,
    routePostDocExists,
    routeObsidianVaults,
    routeGetSkills,
    routeGetSkillsContent,
    routeGetReferenceObsidianFiles,
    routeGetReferenceObsidianDoc,
    routeGetReferenceFiles,
    routeGetReferenceFilesStream,
    routeFaviconPng,
    routePostExit,
    routePostApprove,
    routePostFeedback,
    routePostSaveNotes,
    routeUnknownApi,
    routeMissingEmbed,
    routeApp,
  ];

  const server = createRoutedServer(routes);
  // Startup failures must not leave anything behind in the long-lived Pi
  // process: every step guarded so the original error is what propagates.
  // File browser watchers are process-wide (other open sessions own some),
  // so only a failure after this server may have served requests closes them.
  const disposeFailedStart = (extra: (() => void)[] = []) => {
    for (const dispose of [
      () => {
        clientLease.cancel();
        clientLease.closeSessions();
      },
      () => aiRuntime?.dispose(),
      ...extra,
    ]) {
      try {
        dispose();
      } catch {
        // startup failure cleanup: best effort
      }
    }
    server.close();
    server.closeAllConnections?.();
  };

  let listened: Awaited<ReturnType<typeof listenOnPort>>;
  try {
    listened = await listenOnPort(server);
  } catch (error) {
    disposeFailedStart();
    throw error;
  }
  const { port, portSource } = listened;
  bound.port = port;

  // Attach the agent terminal only once the port is ours. Its WebSocket
  // server re-emits every http server "error" as its own and has no handler
  // for it, so attached before listen, a busy fixed port (PLANNOTATOR_PORT in
  // a local session) turned the first EADDRINUSE into an unhandled "error"
  // that killed the whole Pi process before the port-in-use retry and the
  // self-preemption that takes the port over could run.
  let agentTerminal: Awaited<ReturnType<typeof createNodeAgentTerminalBridge>>;
  try {
    agentTerminal = await createNodeAgentTerminalBridge({
      enabled: supportsAnnotateAgentTerminalMode(mode),
      cwd: options.agentCwd ?? process.cwd(),
      server,
    });
  } catch (error) {
    disposeFailedStart();
    throw error;
  }
  agentTerminalCapability = agentTerminal.capability;
  // Remote sessions serve the app page compressed (#1617); start gzip (what
  // browsers ask for over plain http) now so the first load does not wait.
  if (isRemoteSession()) {
    prewarmAppHtml(options.htmlContent, likelyAppHtmlEncoding(false));
  }

  const startLiveApp = async (
    app: NonNullable<AnnotateServerOptions["liveApp"]>
  ): Promise<void> => {
    // Compose the proxy-served bridge body via the shared assembly (config
    // prelude with the token this server owns, both editor origin forms
    // with the localhost one first to match the advertised URL, then the
    // bootstrap that installs the CSS, then the bridge itself). A proxy
    // startup failure must not leave the annotate listener hanging.
    try {
      liveSessionToken = randomBytes(16).toString("hex");
      const editorOrigins = buildLiveEditorOrigins(port);
      liveProxy = await startLiveAppProxyNode({
        targetUrl: app.targetUrl,
        editorOrigins,
        bridgeJs: composeLiveBridgeJs({
          token: liveSessionToken,
          editorOrigins,
          annotationCss: app.annotationCss,
          bridgeBootstrap: app.bridgeBootstrap,
          bridgeScript: app.bridgeScript,
        }),
      });
      // Advertise the proxy under the LOCALHOST spelling, carrying the
      // target URL's own path and query (see buildLiveAppUrl in the
      // shared core for the same-site/cookie rationale).
      // PLANNOTATOR_URL_HOST is never applied here.
      liveAppUrl = buildLiveAppUrl(liveProxy.port, app.targetUrl);
    } catch (error) {
      // Same disposal set the normal stop() runs, each step guarded so
      // the original startup error is what propagates.
      disposeFailedStart([
        () => {
          closeAllFileBrowserWatchers();
        },
        () => {
          agentTerminal.dispose();
        },
      ]);
      throw error;
    }
  };
  if (options.liveApp) {
    await startLiveApp(options.liveApp);
  }

  // Mirror the Bun server: bind first, then warm through the async shared walk.
  void warmFileListCache(process.cwd(), "code");

  return {
    port,
    portSource,
    url: buildAdvertisedUrl(port),
    waitForDecision: async () => await decisionPromise,
    hostControl,
    stop: () => {
      // Per-step guard (mirrors the Bun server's runGuardedShutdown): one
      // throwing disposal must not skip the steps after it — agent-terminal
      // teardown is historically fragile (#1314) — and must never leave the
      // listener bound.
      const disposals: [string, () => void][] = [
        // First: watchers hold the embedded host process alive, and a
        // throwing disposal below must not strand them.
        [
          "file browser watchers",
          () => {
            closeAllFileBrowserWatchers();
          },
        ],
        // Long-lived host process: an unclosed lease stream would keep its
        // heartbeat timer and socket alive past the session, and would keep
        // server.close() from ever completing.
        [
          "client lease",
          () => {
            clientLease.cancel();
            clientLease.closeSessions();
          },
        ],
        ["AI runtime", () => aiRuntime?.dispose()],
        [
          "agent terminal",
          () => {
            agentTerminal.dispose();
          },
        ],
        // Live proxy last, mirroring the Bun server's guarded order: a
        // throw in the historically fragile agent-terminal teardown
        // (#1314) must never orphan the proxy's listener or its
        // upstream sockets.
        ["live proxy", () => liveProxy?.stop()],
      ];
      try {
        for (const [name, dispose] of disposals) {
          try {
            dispose();
          } catch (error) {
            console.error(
              `[plannotator] annotate shutdown: ${name} disposal failed:`,
              error
            );
          }
        }
      } finally {
        server.close();
        // close() only stops the listener; drain browser keep-alive sockets so a
        // stopped session's connections die immediately instead of at the
        // browser's whim (parity with Bun's server.stop(), which closes idle
        // connections). Guarded: jiti can run under hosts whose node:http lacks
        // closeAllConnections.
        server.closeAllConnections?.();
      }
    },
  };
};
