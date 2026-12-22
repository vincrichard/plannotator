import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import type { SessionBridge } from "../generated/ai/session-bridge.ts";
import { fromCallback } from "../generated/ai/types.ts";
import {
  likelyAppHtmlEncoding,
  prewarmAppHtml,
} from "../generated/app-html.ts";
import { isArchiveDocumentMutation } from "../generated/archive-mode.ts";
import {
  agentToolSaveFailed,
  loadConfig,
  saveConfig,
  detectGitUser,
  getServerConfig,
  resolveAIEnabled,
  resolveFeedbackHistory,
} from "../generated/config.ts";
import { contentHash, deleteDraft, loadDraft } from "../generated/draft.ts";
import { isFaviconStyle } from "../generated/favicon.ts";
import type { FaviconStyle } from "../generated/favicon.ts";
import { appendFeedbackRecord } from "../generated/feedback-archive.ts";
import type { FeedbackDecision } from "../generated/feedback-archive.ts";
import {
  countUnsentDraftComments,
  hostSessionClosedEvent,
} from "../generated/host-control.ts";
import type { HostCloseOutcome } from "../generated/host-control.ts";
import {
  readImprovementHook,
  getImprovementHookExpectedPath,
} from "../generated/improvement-hooks.ts";
import { composeImproveContext } from "../generated/pfm-reminder.ts";
import { isSameOriginOrNoOrigin } from "../generated/request-origin.ts";
import { warmFileListCache } from "../generated/resolve-file.ts";
import {
  checkServerSession,
  createServerSessionNonce,
  serverSessionMismatchBody,
} from "../generated/server-session.ts";
import {
  generateSlug,
  getPlanVersion,
  getPlanVersionPath,
  getVersionCount,
  listArchivedPlans,
  listVersions,
  readArchivedPlan,
  saveAnnotations,
  saveFinalSnapshot,
  saveToHistory,
} from "../generated/storage.ts";
import type { ArchivedPlan } from "../generated/storage.ts";
import { currentPiHost } from "../pi-host.ts";
import { asRecord, hasText, leadingInteger, nonEmpty } from "../values.ts";
import { createPiAIRuntime, handlePiAIRequest } from "./ai-runtime.ts";
import { createEditorAnnotationHandler } from "./annotations.ts";
import { createExternalAnnotationHandler } from "./external-annotations.ts";
import {
  closeAllFileBrowserWatchers,
  handleFileBrowserStreamRequest,
} from "./file-browser-watch.ts";
import {
  handleDraftRequest,
  handleFavicon,
  handleImageRequest,
  handleReferenceSkillsRequest,
  handleReferenceSkillContentRequest,
  readDraftGenerationFromBody,
  handleSaveNotesRequest,
  handleUploadRequest,
} from "./handlers.ts";
import { handleApiNotFound, html, json, parseBody } from "./helpers.ts";
import { handleHostControl, resolveHostControlToken } from "./host-control.ts";
import type { HostControl } from "./host-control.ts";
import { openEditorDiff } from "./ide.ts";
import { saveToNoteApps } from "./integrations.ts";
import {
  buildAdvertisedUrl,
  isRemoteSession,
  listenOnPort,
} from "./network.ts";
import { detectProjectName, getRepoInfo } from "./project.ts";
import {
  handleDocRequest,
  handleDocExistsRequest,
  handleFileBrowserRequest,
  handleObsidianDocRequest,
  handleObsidianFilesRequest,
  handleObsidianVaultsRequest,
} from "./reference.ts";
import { createRoutedServer } from "./routes.ts";
import type { Route, RouteContext } from "./routes.ts";
import { resolveSharing } from "./sharing.ts";
import { piUpdateAdvert } from "./update-advert.ts";

export interface PlanReviewDecision {
  approved: boolean;
  feedback?: string;
  savedPath?: string;
  agentSwitch?: string;
  permissionMode?: string;
  /** The reviewer only answered the plan's questions (`answersOnly: true` on /api/deny). */
  answersOnly?: boolean;
  /**
   * The exact plan text the decision was made on (the revision on screen;
   * revisions pushed by `updatePlan` change it). Execution works from this
   * snapshot, never from the plan file, which may hold unreviewed edits.
   */
  plan?: string;
}

/** What `updatePlan` did with a revised plan pushed into the open review. */
export interface PlanRevisionResult {
  /** Revision counter the browser tab compares against (0 = the plan the server started with). */
  revision: number;
  /** History version number of the plan now under review. */
  version: number;
  /** The pushed plan matched the one already under review: nothing changed. */
  unchanged: boolean;
}

export interface PlanServerResult {
  reviewId: string;
  port: number;
  portSource: "env" | "remote-default" | "random";
  url: string;
  waitForDecision: () => Promise<PlanReviewDecision>;
  onDecision: (
    listener: (result: PlanReviewDecision) => void | Promise<void>
  ) => () => void;
  /**
   * Push a revised plan into this still-open review (non-blocking Pi plan
   * review). Saved to version history like a resubmission; the open tab
   * picks it up through `/api/plan/revision`. Returns null once a decision
   * has settled (or in archive mode): the caller opens a new review instead.
   */
  updatePlan: (plan: string) => PlanRevisionResult | null;
  waitForDone?: () => Promise<void>;
  stop: () => void;
  /** Host-only status (no close: a plan review ends with the reviewer's decision). */
  hostControl: HostControl;
  /**
   * In-process only (over HTTP a plan review stays unclosable): the Pi
   * session that opened this review is going away (/reload, a session
   * switch, leaving plan mode), so nothing could deliver a decision. Tells
   * open tabs over the external-annotation stream (`session-closed` with
   * `by: "session"`: the tab says the agent session ended and keeps its saved draft)
   * and refuses any later decision. The caller stops the server afterwards.
   */
  closeKeepingDraft: () => HostCloseOutcome;
}

/** The plan under review in version history, and the version its diff compares with. */
interface PlanHistory {
  slug: string;
  /** The history file of this version. */
  path: string;
  version: number;
  previousPlan: string | null;
  versionInfo: {
    version: number;
    totalVersions: number;
    project: string;
  } | null;
}

/** Archive mode records nothing. */
const NO_HISTORY: PlanHistory = {
  slug: "",
  path: "",
  version: 0,
  previousPlan: null,
  versionInfo: null,
};

/**
 * Save a plan to history: slug from its heading, a new version, and the
 * previous version of that slug as the diff base.
 */
const recordPlanVersion = (project: string, plan: string): PlanHistory => {
  const slug = generateSlug(plan);
  const { version, path } = saveToHistory(project, slug, plan);
  return {
    slug,
    path,
    version,
    previousPlan:
      version > 1 ? getPlanVersion(project, slug, version - 1) : null,
    versionInfo: {
      version,
      totalVersions: getVersionCount(project, slug),
      project,
    },
  };
};

/** The fields of an approve or deny request this server acts on. */
interface DecisionBody {
  feedback?: string | undefined;
  agentSwitch?: string | undefined;
  permissionMode?: string | undefined;
  planSaveEnabled: boolean;
  planSaveCustomPath?: string | undefined;
  draftGeneration?: number | undefined;
}

const textField = (value: unknown): string | undefined =>
  typeof value === "string" ? nonEmpty(value) : undefined;

const readDecisionBody = (body: Record<string, unknown>): DecisionBody => {
  const planSave = asRecord(body.planSave);
  return {
    feedback: textField(body.feedback),
    agentSwitch: textField(body.agentSwitch),
    permissionMode: textField(body.permissionMode),
    planSaveEnabled: planSave ? planSave.enabled === true : true,
    planSaveCustomPath: textField(planSave?.customPath),
    draftGeneration: readDraftGenerationFromBody(body),
  };
};

/**
 * Each listener runs on a microtask, so a SYNCHRONOUS throw becomes a
 * rejection caught here. Decisions are published inside an HTTP handler: a
 * listener that throws there (a replaced Pi runtime's stale-ctx emit, #1864)
 * must never escape into it, where it kills the Pi process.
 */
const notifyDecision = async (
  listener: (result: PlanReviewDecision) => void | Promise<void>,
  result: PlanReviewDecision
): Promise<void> => {
  try {
    await Promise.resolve();
    await listener(result);
  } catch (error) {
    console.error("[Plan Review] Decision listener failed:", error);
  }
};

const refuseClosed = (res: ServerResponse): void => {
  json(
    res,
    {
      error: "This review was closed: the session that opened it ended.",
      code: "already_decided",
    },
    409
  );
};

const routeGetArchivePlan = ({ req, res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/archive/plan" && req.method === "GET";
  if (!matches) {
    return false;
  }
  const filename = url.searchParams.get("filename");
  const customPath = nonEmpty(url.searchParams.get("customPath"));
  if (!hasText(filename)) {
    json(res, { error: "Missing filename" }, 400);
    return true;
  }
  const markdown = readArchivedPlan(filename, customPath);
  if (markdown === null) {
    json(res, { error: "Not found" }, 404);
    return true;
  }
  json(res, { markdown, filepath: filename });

  return true;
};

const routeGetHooksStatus = ({ req, res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/hooks/status" && req.method === "GET";
  if (!matches) {
    return false;
  }
  const config = loadConfig();
  const hook = readImprovementHook("enterplanmode-improve");
  const pfmEnabled = config.pfmReminder === true;
  const composed = composeImproveContext({
    pfmEnabled,
    improvementHookContent: hook?.content ?? null,
  });
  json(res, {
    pfmReminder: { enabled: pfmEnabled },
    improvementHook: {
      present: !!hook,
      filePath:
        hook?.filePath ??
        getImprovementHookExpectedPath("enterplanmode-improve"),
      fileSize: hook?.content?.length ?? null,
      content: hook?.content ?? null,
    },
    composedLength: composed?.length ?? null,
  });

  return true;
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
  if (
    !isSameOriginOrNoOrigin(
      req.headers.origin ?? null,
      req.headers.host ?? "",
      req.headers["sec-fetch-site"]
    )
  ) {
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
      conventionalLabels?: unknown[] | null;
      pfmReminder?: boolean;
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
    if (body.conventionalLabels !== undefined) {
      toSave.conventionalLabels = body.conventionalLabels;
    }
    if (body.pfmReminder !== undefined) {
      toSave.pfmReminder = body.pfmReminder;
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

const routeGetDoc = async ({
  req,
  res,
  url,
}: RouteContext): Promise<boolean> => {
  const matches = url.pathname === "/api/doc" && req.method === "GET";
  if (!matches) {
    return false;
  }
  await handleDocRequest(res, url);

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
  await handleDocExistsRequest(res, req);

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

const routeGetAgents = ({ req, res, url }: RouteContext): boolean => {
  const matches = url.pathname === "/api/agents" && req.method === "GET";
  if (!matches) {
    return false;
  }
  json(res, { agents: [] });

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

const routeUnknownApi = ({ res, url }: RouteContext): boolean => {
  if (!url.pathname.startsWith("/api/")) {
    return false;
  }
  handleApiNotFound(res, url.pathname);

  return true;
};

export const startPlanReviewServer = async (options: {
  /** Turns on `/api/host/status` for a caller in another process (never in remote mode or archive mode). */
  hostControlToken?: string;
  plan: string;
  htmlContent: string;
  origin?: string;
  permissionMode?: string;
  sharingEnabled?: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
  mode?: "archive";
  customPlanPath?: string | null;
  /** "Ask this session": the in-process bridge to the Pi session that submitted this plan. */
  sessionBridge?: SessionBridge;
  /**
   * The caller pushes revised plans into this open review (`updatePlan`).
   * Advertised to the tab as `planRevision` on /api/plan, which makes it poll
   * /api/plan/revision; off by default so a review nobody revises never polls.
   */
  planRevisions?: boolean;
}): Promise<PlanServerResult> => {
  const gitUser = detectGitUser();
  const { sharingEnabled, shareBaseUrl, pasteApiUrl } = resolveSharing(options);

  // --- Archive mode setup ---
  let archivePlans: ArchivedPlan[] = [];
  let initialArchivePlan = "";
  let resolveDone: (() => void) | undefined;
  let donePromise: Promise<void> | undefined;

  if (options.mode === "archive") {
    archivePlans = listArchivedPlans(options.customPlanPath ?? undefined);
    const [firstArchivePlan] = archivePlans;
    initialArchivePlan = firstArchivePlan
      ? (readArchivedPlan(
          firstArchivePlan.filename,
          options.customPlanPath ?? undefined
        ) ?? "")
      : "";
    donePromise = fromCallback((resolve) => {
      resolveDone = resolve;
    });
  }

  // --- Plan review mode setup (skip in archive mode) ---
  // The plan under review, its history slot and the version diff are `let`:
  // a non-blocking Pi plan review stays open while the agent revises, and
  // `updatePlan` swaps all of them for the revised plan (see below).
  let currentPlan = options.plan;
  // Bumped by every accepted `updatePlan`. The tab polls it and echoes the
  // revision it shows on approve/deny, so a decision on a plan the agent has
  // since replaced is refused (409) instead of approving unseen text.
  let planRevision = 0;
  const repoInfo = options.mode === "archive" ? null : getRepoInfo();
  const project = options.mode === "archive" ? "" : detectProjectName();
  let history: PlanHistory =
    options.mode === "archive"
      ? NO_HISTORY
      : recordPlanVersion(project, options.plan);

  // Durable feedback archive (Node mirror of packages/server/index.ts).
  // Appends the decision to feedback/{project}/index.jsonl at settlement
  // time, independent of the client-side planSave setting, and names the
  // history version file rather than copying the plan text. Plan policy on
  // failure: log and proceed — an approval is never blocked on the archive.
  //
  // Data-dir asymmetry worth knowing: getPlanVersionPath resolves against the
  // data directory generated/storage.ts captured at import time, while the
  // archive resolves it per call. They agree in every real run and can only
  // disagree if PLANNOTATOR_DATA_DIR changes mid-process, in which case
  // planVersionFile names where the version file was actually written.
  const archivePlanDecision = (
    decision: FeedbackDecision,
    feedback?: string
  ): void => {
    if (options.mode === "archive") {
      return;
    }
    if (!resolveFeedbackHistory(loadConfig())) {
      return;
    }
    const { slug, version } = history;
    const planVersionFile =
      version > 0 ? getPlanVersionPath(project, slug, version) : null;
    appendFeedbackRecord({
      project,
      origin: options.origin ?? "pi",
      surface: "plan",
      decision,
      target: {
        slug,
        ...(version > 0
          ? {
              planVersion: version,
              ...(hasText(planVersionFile) ? { planVersionFile } : {}),
            }
          : {}),
      },
      ...(feedback === undefined ? {} : { feedback }),
    });
  };

  const reviewId = randomUUID();
  let resolveDecision!: (result: PlanReviewDecision) => void;
  const decisionListeners = new Set<
    (result: PlanReviewDecision) => void | Promise<void>
  >();
  let decisionSettled = false;
  // Set the moment a decision passes the revision check, before its awaits
  // (note integrations): updatePlan then refuses, so the plan a decision
  // names cannot be swapped while that decision is still being recorded.
  let decisionClaimed = false;
  // Stale-tab guard (packages/core/server-session.ts): advertised on
  // /api/plan, echoed by every decision; a different nonce (a tab left open
  // on a port a new server now owns) is refused with 409 session_mismatch.
  // A body without it (an older client) is accepted.
  const serverSession = createServerSessionNonce();
  const decisionPromise = fromCallback<PlanReviewDecision>((r) => {
    resolveDecision = r;
  });
  // Set by closeKeepingDraft: the session that opened the review is gone.
  let closedByHost = false;
  const publishDecision = (result: PlanReviewDecision): boolean => {
    if (decisionSettled) {
      return false;
    }
    decisionSettled = true;
    resolveDecision(result);
    for (const listener of decisionListeners) {
      void notifyDecision(listener, result);
    }
    return true;
  };

  // Draft key for annotation persistence
  const draftKey = options.mode === "archive" ? "" : contentHash(options.plan);

  // Host-only status: mirrors packages/server/index.ts.
  const hostControlToken =
    options.mode === "archive"
      ? undefined
      : resolveHostControlToken(options.hostControlToken);
  const hostControl: HostControl = {
    status: () => ({
      kind: "plan",
      documents: [],
      unsentAnnotations: draftKey
        ? countUnsentDraftComments(loadDraft(draftKey))
        : 0,
      decided: decisionSettled || decisionClaimed,
    }),
  };

  // Editor annotations (in-memory, VS Code integration — skip in archive mode)
  const editorAnnotations =
    options.mode === "archive" ? null : createEditorAnnotationHandler();
  const externalAnnotations =
    options.mode === "archive" ? null : createExternalAnnotationHandler("plan");
  // Set once bound: "Ask this session" answers only a loopback Host with this port.
  const bound: { port?: number } = {};
  const aiRuntime =
    options.mode !== "archive" && resolveAIEnabled()
      ? await createPiAIRuntime({
          ...(options.sessionBridge === undefined
            ? {}
            : { sessionBridge: options.sessionBridge }),
          getServerPort: () => bound.port,
        })
      : null;

  /**
   * A decision body names the revision the tab was showing. A number that
   * differs from the live one means the agent revised the plan after the tab
   * last loaded it: refuse, so the reviewer sees the new text first. A body
   * without the field (an older client, or a host that never revises) passes.
   */
  const isStaleRevision = (body: Record<string, unknown>): boolean =>
    typeof body.planRevision === "number" && body.planRevision !== planRevision;
  const refuseStaleRevision = (res: ServerResponse): void => {
    json(
      res,
      {
        error:
          "The plan was revised while you were reviewing it. Review the new version, then decide again.",
        code: "plan_revised",
        planRevision,
      },
      409
    );
  };

  /** Answer a decision that may not settle this review; false when it may. */
  const refuseDecision = (
    body: Record<string, unknown>,
    res: ServerResponse
  ): boolean => {
    if (checkServerSession(body, serverSession) === "mismatch") {
      json(res, serverSessionMismatchBody(), 409);
      return true;
    }
    if (decisionSettled) {
      json(res, { ok: true, duplicate: true });
      return true;
    }
    if (closedByHost) {
      refuseClosed(res);
      return true;
    }
    if (isStaleRevision(body)) {
      refuseStaleRevision(res);
      return true;
    }
    return false;
  };

  /** Save annotations and the final snapshot, unless the reviewer turned saving off. */
  const savePlanDecision = (
    status: "approved" | "denied",
    annotations: string,
    decision: DecisionBody
  ): string | undefined => {
    if (!decision.planSaveEnabled) {
      return undefined;
    }
    if (annotations) {
      saveAnnotations(history.slug, annotations, decision.planSaveCustomPath);
    }
    return saveFinalSnapshot(
      history.slug,
      status,
      currentPlan,
      annotations,
      decision.planSaveCustomPath
    );
  };

  // Lazy cache for in-session archive tab
  let cachedArchivePlans: ArchivedPlan[] | null = null;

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

  const routePostDone = ({ req, res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/done" && req.method === "POST";
    if (!matches) {
      return false;
    }
    resolveDone?.();
    json(res, { ok: true });

    return true;
  };

  const routeArchiveReadOnly = ({ req, res, url }: RouteContext): boolean => {
    if (
      options.mode !== "archive" ||
      !isArchiveDocumentMutation(req.method ?? "GET", url.pathname)
    ) {
      return false;
    }
    json(res, { error: "Archive is read-only" }, 403);

    return true;
  };

  const routeGetArchivePlans = ({ req, res, url }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/archive/plans" && req.method === "GET";
    if (!matches) {
      return false;
    }
    const customPath = nonEmpty(url.searchParams.get("customPath"));
    cachedArchivePlans ??= listArchivedPlans(customPath);
    json(res, { plans: cachedArchivePlans });

    return true;
  };

  const routePlanVersion = ({ res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/plan/version";
    if (!matches) {
      return false;
    }
    const vParam = url.searchParams.get("v");
    if (!hasText(vParam)) {
      json(res, { error: "Missing v parameter" }, 400);
      return true;
    }
    const v = leadingInteger(vParam);
    if (Number.isNaN(v) || v < 1) {
      json(res, { error: "Invalid version number" }, 400);
      return true;
    }
    const content = getPlanVersion(project, history.slug, v);
    if (content === null) {
      json(res, { error: "Version not found" }, 404);
      return true;
    }
    json(res, { plan: content, version: v });

    return true;
  };

  const routeGetPlanRevision = ({ req, res, url }: RouteContext): boolean => {
    const matches =
      url.pathname === "/api/plan/revision" &&
      req.method === "GET" &&
      options.mode !== "archive";
    if (!matches) {
      return false;
    }
    json(res, { revision: planRevision, decided: decisionSettled });

    return true;
  };

  const routePlanVersions = ({ res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/plan/versions";
    if (!matches) {
      return false;
    }
    const { slug } = history;
    json(res, { project, slug, versions: listVersions(project, slug) });

    return true;
  };

  const routePlan = ({ res, url }: RouteContext): boolean => {
    const matches = url.pathname === "/api/plan";
    if (!matches) {
      return false;
    }
    if (options.mode === "archive") {
      json(res, {
        plan: initialArchivePlan,
        origin: options.origin ?? "pi",
        mode: "archive",
        archivePlans,
        sharingEnabled,
        shareBaseUrl,
        serverConfig: getServerConfig(gitUser, currentPiHost()),
      });
    } else {
      json(res, {
        plan: currentPlan,
        // Advertises that this review receives revised plans while open;
        // the tab then polls /api/plan/revision.
        ...(options.planRevisions === true ? { planRevision } : {}),
        serverSession,
        origin: options.origin ?? "pi",
        permissionMode: options.permissionMode,
        previousPlan: history.previousPlan,
        versionInfo: history.versionInfo,
        sharingEnabled,
        shareBaseUrl,
        pasteApiUrl,
        repoInfo,
        projectRoot: process.cwd(),
        serverConfig: getServerConfig(gitUser, currentPiHost()),
        ...piUpdateAdvert(options.origin),
      });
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
    await handleDraftRequest(req, res, draftKey);

    return true;
  };

  const routeEditorAnnotations = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    if (
      !editorAnnotations ||
      !(await editorAnnotations.handle(req, res, url))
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
    if (
      !externalAnnotations ||
      !(await externalAnnotations.handle(req, res, url))
    ) {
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

  const routePostPlanVscodeDiff = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches =
      url.pathname === "/api/plan/vscode-diff" && req.method === "POST";
    if (!matches) {
      return false;
    }
    try {
      const body = await parseBody(req);
      const { baseVersion } = body;
      if (typeof baseVersion !== "number" || baseVersion === 0) {
        json(res, { error: "Missing baseVersion" }, 400);
        return true;
      }
      const basePath = getPlanVersionPath(project, history.slug, baseVersion);
      if (!hasText(basePath)) {
        json(res, { error: `Version ${baseVersion} not found` }, 404);
        return true;
      }
      const result = await openEditorDiff(basePath, history.path);
      if ("error" in result) {
        json(res, { error: result.error }, 500);
        return true;
      }
      json(res, { ok: true });
    } catch (error) {
      json(
        res,
        {
          error:
            error instanceof Error
              ? error.message
              : "Failed to open VS Code diff",
        },
        500
      );
    }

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
    const body = await parseBody(req);
    if (refuseDecision(body, res)) {
      return true;
    }
    decisionClaimed = true;
    const decision = readDecisionBody(body);
    const { feedback, agentSwitch } = decision;
    try {
      // Run note integrations in parallel
      await saveToNoteApps(body);
    } catch (error) {
      console.error(`[Integration] Error:`, error);
    }
    const savedPath = savePlanDecision("approved", feedback ?? "", decision);
    // Archive before the draft delete (#678 ordering, generalized).
    archivePlanDecision(
      hasText(feedback?.trim()) ? "approved-with-notes" : "approved",
      feedback
    );
    deleteDraft(draftKey, decision.draftGeneration);
    const permissionMode = decision.permissionMode ?? options.permissionMode;
    publishDecision({
      approved: true,
      plan: currentPlan,
      ...(feedback === undefined ? {} : { feedback }),
      ...(savedPath === undefined ? {} : { savedPath }),
      ...(agentSwitch === undefined ? {} : { agentSwitch }),
      ...(permissionMode === undefined ? {} : { permissionMode }),
    });
    json(res, { ok: true, savedPath });

    return true;
  };

  const routePostDeny = async ({
    req,
    res,
    url,
  }: RouteContext): Promise<boolean> => {
    const matches = url.pathname === "/api/deny" && req.method === "POST";
    if (!matches) {
      return false;
    }
    const body = await parseBody(req);
    if (refuseDecision(body, res)) {
      return true;
    }
    decisionClaimed = true;
    const decision = readDecisionBody(body);
    const feedback = decision.feedback ?? "Plan rejected by user";
    const savedPath = savePlanDecision("denied", feedback, decision);
    archivePlanDecision("denied", feedback);
    deleteDraft(draftKey, decision.draftGeneration);
    publishDecision({
      approved: false,
      feedback,
      ...(savedPath === undefined ? {} : { savedPath }),
      ...(body.answersOnly === true ? { answersOnly: true } : {}),
    });
    json(res, { ok: true, savedPath });

    return true;
  };

  const routeApp = async ({ req, res }: RouteContext): Promise<boolean> => {
    await html(req, res, options.htmlContent, isRemoteSession());

    return true;
  };

  const routes: Route[] = [
    routeHostControl,
    routePostDone,
    routeArchiveReadOnly,
    routeGetArchivePlans,
    routeGetArchivePlan,
    routePlanVersion,
    routeGetPlanRevision,
    routePlanVersions,
    routePlan,
    routeGetHooksStatus,
    routePostConfig,
    routeImage,
    routePostUpload,
    routeDraft,
    routeEditorAnnotations,
    routeExternalAnnotations,
    routePiAIRequest,
    routeGetDoc,
    routePostDocExists,
    routeObsidianVaults,
    routeGetSkills,
    routeGetSkillsContent,
    routeGetReferenceObsidianFiles,
    routeGetReferenceObsidianDoc,
    routeGetReferenceFiles,
    routeGetReferenceFilesStream,
    routePostPlanVscodeDiff,
    routeGetAgents,
    routeFaviconPng,
    routePostSaveNotes,
    routePostApprove,
    routePostDeny,
    routeUnknownApi,
    routeApp,
  ];

  const server = createRoutedServer(routes);
  const { port, portSource } = await listenOnPort(server);
  bound.port = port;
  // Remote sessions serve the app page compressed (#1617); start gzip (what
  // browsers ask for over plain http) now so the first load does not wait.
  if (isRemoteSession()) {
    prewarmAppHtml(options.htmlContent, likelyAppHtmlEncoding(false));
  }

  // Mirror the Bun server: bind first, then warm through the async shared walk.
  void warmFileListCache(process.cwd(), "code");

  return {
    reviewId,
    port,
    portSource,
    url: buildAdvertisedUrl(port),
    waitForDecision: async () => await decisionPromise,
    hostControl,
    closeKeepingDraft: () => {
      if (decisionSettled || decisionClaimed) {
        return { closed: false, reason: "decided" };
      }
      if (options.mode === "archive") {
        return { closed: false, reason: "not-closable" };
      }
      closedByHost = true;
      // updatePlan refuses from here on, as after a decision.
      decisionClaimed = true;
      const unsentAnnotations = draftKey
        ? countUnsentDraftComments(loadDraft(draftKey))
        : 0;
      externalAnnotations?.broadcast(
        hostSessionClosedEvent(unsentAnnotations, "session")
      );
      return { closed: true, unsentAnnotations };
    },
    onDecision: (listener) => {
      decisionListeners.add(listener);
      return () => {
        decisionListeners.delete(listener);
      };
    },
    updatePlan: (plan) => {
      if (options.mode === "archive" || decisionSettled || decisionClaimed) {
        return null;
      }
      if (plan === currentPlan) {
        return {
          revision: planRevision,
          version: history.version,
          unchanged: true,
        };
      }
      // Same bookkeeping a resubmission gets from a fresh server.
      history = recordPlanVersion(project, plan);
      currentPlan = plan;
      planRevision += 1;
      return {
        revision: planRevision,
        version: history.version,
        unchanged: false,
      };
    },
    ...(donePromise && {
      waitForDone: async () => {
        await donePromise;
      },
    }),
    stop: () => {
      // try/finally: a throwing dispose must never leave the listener bound.
      try {
        closeAllFileBrowserWatchers();
        aiRuntime?.dispose();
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
