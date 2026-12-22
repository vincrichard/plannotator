import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import {
  getLastAssistantMessageText,
  getRecentAssistantMessages,
} from "./assistant-message.ts";
import {
  getStartupErrorMessage,
  loadPlannotatorBrowser,
} from "./plannotator-browser-runtime.ts";
import type { PlanReviewDecision } from "./plannotator-browser.ts";
import type { DiffType, VcsSelection } from "./server.ts";
import {
  errorCode,
  hasText,
  isJsonObject,
  isRecord,
  required,
} from "./values.ts";

export { getLastAssistantMessageText } from "./assistant-message.ts";
export {
  getStartupErrorMessage,
  hasPlanBrowserHtml,
  hasReviewBrowserHtml,
} from "./plannotator-browser-runtime.ts";

type PlannotatorBrowserModule = typeof import("./plannotator-browser.ts");

/** Start a plan-review browser session after loading the browser/server graph on demand. */
export const startPlanReviewBrowserSession = async (
  ...args: Parameters<PlannotatorBrowserModule["startPlanReviewBrowserSession"]>
): ReturnType<PlannotatorBrowserModule["startPlanReviewBrowserSession"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.startPlanReviewBrowserSession(...args)
  );

/** Open a plan review after loading the browser/server graph on demand. */
export const openPlanReviewBrowser = async (
  ...args: Parameters<PlannotatorBrowserModule["openPlanReviewBrowser"]>
): ReturnType<PlannotatorBrowserModule["openPlanReviewBrowser"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.openPlanReviewBrowser(...args)
  );

/** Start a code-review browser session after loading the browser/server graph on demand. */
export const startCodeReviewBrowserSession = async (
  ...args: Parameters<PlannotatorBrowserModule["startCodeReviewBrowserSession"]>
): ReturnType<PlannotatorBrowserModule["startCodeReviewBrowserSession"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.startCodeReviewBrowserSession(...args)
  );

/** Open a code review after loading the browser/server graph on demand. */
export const openCodeReview = async (
  ...args: Parameters<PlannotatorBrowserModule["openCodeReview"]>
): ReturnType<PlannotatorBrowserModule["openCodeReview"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.openCodeReview(...args)
  );

/** Start a markdown-annotation session after loading the browser/server graph on demand. */
export const startMarkdownAnnotationSession = async (
  ...args: Parameters<
    PlannotatorBrowserModule["startMarkdownAnnotationSession"]
  >
): ReturnType<PlannotatorBrowserModule["startMarkdownAnnotationSession"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.startMarkdownAnnotationSession(...args)
  );

/** Open a markdown annotation after loading the browser/server graph on demand. */
export const openMarkdownAnnotation = async (
  ...args: Parameters<PlannotatorBrowserModule["openMarkdownAnnotation"]>
): ReturnType<PlannotatorBrowserModule["openMarkdownAnnotation"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.openMarkdownAnnotation(...args)
  );

/** Start a last-message annotation session after loading the browser/server graph on demand. */
export const startLastMessageAnnotationSession = async (
  ...args: Parameters<
    PlannotatorBrowserModule["startLastMessageAnnotationSession"]
  >
): ReturnType<PlannotatorBrowserModule["startLastMessageAnnotationSession"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.startLastMessageAnnotationSession(...args)
  );

/** Open a last-message annotation after loading the browser/server graph on demand. */
export const openLastMessageAnnotation = async (
  ...args: Parameters<PlannotatorBrowserModule["openLastMessageAnnotation"]>
): ReturnType<PlannotatorBrowserModule["openLastMessageAnnotation"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.openLastMessageAnnotation(...args)
  );

/** Open the plan archive after loading the browser/server graph on demand. */
export const openArchiveBrowserAction = async (
  ...args: Parameters<PlannotatorBrowserModule["openArchiveBrowserAction"]>
): ReturnType<PlannotatorBrowserModule["openArchiveBrowserAction"]> =>
  await loadPlannotatorBrowser().then(
    async (browser) => await browser.openArchiveBrowserAction(...args)
  );

export const PLANNOTATOR_REQUEST_CHANNEL = "plannotator:request" as const;
export const PLANNOTATOR_REVIEW_RESULT_CHANNEL =
  "plannotator:review-result" as const;
export const PLANNOTATOR_PLAN_APPROVED_CHANNEL =
  "plannotator:plan-approved" as const;
export const PLANNOTATOR_TIMEOUT_MS = 5000;

export type PlannotatorAction =
  | "plan-mode"
  | "plan-review"
  | "review-status"
  | "code-review"
  | "annotate"
  | "annotate-last"
  | "archive";

export interface PlannotatorHandledResponse<T> {
  status: "handled";
  result: T;
}

export interface PlannotatorUnavailableResponse {
  status: "unavailable";
  error?: string;
}

export interface PlannotatorErrorResponse {
  status: "error";
  error: string;
}

export type PlannotatorResponse<T> =
  | PlannotatorHandledResponse<T>
  | PlannotatorUnavailableResponse
  | PlannotatorErrorResponse;

export interface PlannotatorRequestBase<A extends PlannotatorAction, P, R> {
  requestId: string;
  action: A;
  payload: P;
  respond: (response: PlannotatorResponse<R>) => void;
}

export interface PlannotatorPlanModePayload {
  mode?: "enter" | "exit" | "toggle" | "status";
}

export interface PlannotatorPlanModeResult {
  phase: "idle" | "planning" | "executing";
}

export interface PlannotatorPlanReviewPayload {
  planFilePath?: string;
  planContent: string;
  origin?: string;
}

export interface PlannotatorPlanReviewStartResult {
  status: "pending";
  reviewId: string;
}

export interface PlannotatorReviewResultEvent {
  reviewId: string;
  approved: boolean;
  feedback?: string;
  savedPath?: string;
  agentSwitch?: string;
  permissionMode?: string;
  /** Not approved, and the reviewer's only feedback was answers to the plan's
   *  questions: compose the reply with `composePlanDeniedMessage`. */
  answersOnly?: boolean;
}

export interface PlannotatorPlanApprovedEvent {
  cwd: string;
  planFilePath: string;
  planContent: string;
  feedback?: string;
}

export interface PlannotatorReviewStatusPayload {
  reviewId: string;
}

export type PlannotatorReviewStatusResult =
  | { status: "pending" }
  | ({ status: "completed" } & PlannotatorReviewResultEvent)
  | { status: "missing" };

export interface PlannotatorCodeReviewPayload {
  diffType?: DiffType;
  defaultBranch?: string;
  vcsType?: VcsSelection;
  useLocal?: boolean;
  cwd?: string;
  prUrl?: string;
  /** Path to a unified-diff file — static patch mode (no repo required).
   * Mutually exclusive with `prUrl`. Read by the host at request time,
   * resolved against payload.cwd (or the session cwd). */
  patchFile?: string;
}

export interface PlannotatorCodeReviewResult {
  approved: boolean;
  feedback?: string;
  annotations?: unknown[];
  agentSwitch?: string;
  /**
   * Present (true) only when the reviewer posted the review to the PR
   * platform; `feedback` is then just the status line. Use this, never an
   * empty `annotations`, to tell it apart: PR description, PR comment and
   * editor comments ride only in `feedback`.
   */
  platform?: true;
}

export interface PlannotatorAnnotatePayload {
  filePath: string;
  markdown?: string;
  mode?: "annotate" | "annotate-folder" | "annotate-last";
  folderPath?: string;
  /** Enable review-gate UX (Approve / Annotate / Close). */
  gate?: boolean;
}

export interface PlannotatorAnnotationResult {
  feedback: string;
  /** True when the reviewer closed the session without providing feedback. */
  exit?: boolean;
  /** True when the reviewer clicked Approve in review-gate mode. */
  approved?: boolean;
}

export interface PlannotatorArchivePayload {
  customPlanPath?: string;
}

export interface PlannotatorArchiveResult {
  opened: boolean;
}

export interface PlannotatorRequestMap {
  "plan-mode": PlannotatorRequestBase<
    "plan-mode",
    PlannotatorPlanModePayload,
    PlannotatorPlanModeResult
  >;
  "plan-review": PlannotatorRequestBase<
    "plan-review",
    PlannotatorPlanReviewPayload,
    PlannotatorPlanReviewStartResult
  >;
  "review-status": PlannotatorRequestBase<
    "review-status",
    PlannotatorReviewStatusPayload,
    PlannotatorReviewStatusResult
  >;
  "code-review": PlannotatorRequestBase<
    "code-review",
    PlannotatorCodeReviewPayload,
    PlannotatorCodeReviewResult
  >;
  annotate: PlannotatorRequestBase<
    "annotate",
    PlannotatorAnnotatePayload,
    PlannotatorAnnotationResult
  >;
  "annotate-last": PlannotatorRequestBase<
    "annotate-last",
    PlannotatorAnnotatePayload,
    PlannotatorAnnotationResult
  >;
  archive: PlannotatorRequestBase<
    "archive",
    PlannotatorArchivePayload,
    PlannotatorArchiveResult
  >;
}
export type PlannotatorRequest = PlannotatorRequestMap[PlannotatorAction];
export interface PlannotatorResponseMap {
  "plan-mode": PlannotatorResponse<PlannotatorPlanModeResult>;
  "plan-review": PlannotatorResponse<PlannotatorPlanReviewStartResult>;
  "review-status": PlannotatorResponse<PlannotatorReviewStatusResult>;
  "code-review": PlannotatorResponse<PlannotatorCodeReviewResult>;
  annotate: PlannotatorResponse<PlannotatorAnnotationResult>;
  "annotate-last": PlannotatorResponse<PlannotatorAnnotationResult>;
  archive: PlannotatorResponse<PlannotatorArchiveResult>;
}
const isPlannotatorAction = (value: unknown): value is PlannotatorAction =>
  value === "plan-mode" ||
  value === "plan-review" ||
  value === "review-status" ||
  value === "code-review" ||
  value === "annotate" ||
  value === "annotate-last" ||
  value === "archive";

const defaultReviewStatusPath = (): string =>
  path.join(homedir(), ".pi", "plannotator-review-status.json");

type StoredReviewStatus = Record<string, PlannotatorReviewStatusResult>;

type StoredReviewStatusRead =
  | { ok: true; statuses: StoredReviewStatus }
  /** The file exists but cannot be read or parsed (torn, hand-edited). */
  | { ok: false; error: string };

/**
 * Any JSON object counts as the status file: its entries are kept as written,
 * so a file from another version is never thrown away.
 */
const isStoredReviewStatus = (value: unknown): value is StoredReviewStatus =>
  isJsonObject(value);

const readStoredReviewStatuses = (file: string): StoredReviewStatusRead => {
  let raw: string;
  try {
    raw = readFileSync(file, "utf-8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return { ok: true, statuses: {} };
    }
    return { ok: false, error: describeError(error) };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isStoredReviewStatus(parsed)) {
      return { ok: false, error: "not a JSON object" };
    }
    return { ok: true, statuses: parsed };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
};

/**
 * Replace the status file atomically: a same-directory temp file, then a
 * rename, so a reader (or a crash mid-write) never sees a torn file. The temp
 * file is removed when either step fails. Exported for tests.
 */
export const writeReviewStatusesAtomically = (
  file: string,
  statuses: StoredReviewStatus
): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(statuses, null, 2));
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

const setStoredReviewStatus = (
  file: string,
  reviewId: string,
  status: PlannotatorReviewStatusResult
): void => {
  const read = readStoredReviewStatuses(file);
  if (!read.ok) {
    // Never start over from {}: that would wipe every other review's
    // recovery data. Leave the file for a person to look at.
    console.error(
      `Plannotator: ${file} could not be read (${read.error}); left it as it is and did not record review ${reviewId}.`
    );
    return;
  }
  read.statuses[reviewId] = status;
  writeReviewStatusesAtomically(file, read.statuses);
};

const getStoredReviewStatus = (
  file: string,
  reviewId: string
): PlannotatorReviewStatusResult => {
  const read = readStoredReviewStatuses(file);
  return (
    (read.ok ? read.statuses[reviewId] : undefined) ?? { status: "missing" }
  );
};

const describeError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** What a caller puts on the request channel: nothing about its payload is trusted yet. */
type IncomingRequest = {
  [A in PlannotatorAction]: {
    action: A;
    payload?: Partial<PlannotatorRequestMap[A]["payload"]> | null;
    respond: (response: unknown) => void;
  };
}[PlannotatorAction];

type IncomingPayload<A extends PlannotatorAction> = Extract<
  IncomingRequest,
  { action: A }
>["payload"];

const isIncomingRequest = (data: unknown): data is IncomingRequest =>
  isRecord(data) &&
  typeof data.respond === "function" &&
  isPlannotatorAction(data.action);

const annotateForRequest = async (
  payload: IncomingPayload<"annotate">,
  ctx: ExtensionContext
): Promise<PlannotatorResponse<PlannotatorAnnotationResult>> => {
  if (!hasText(payload?.filePath)) {
    return {
      status: "error",
      error: "Missing filePath for annotate request.",
    };
  }
  const sourceConverted =
    /\.html?$/iu.test(payload.filePath) ||
    /^https?:\/\//iu.test(payload.filePath);
  const result = await openMarkdownAnnotation(
    ctx,
    payload.filePath,
    payload.markdown ?? "",
    payload.mode ?? "annotate",
    payload.folderPath,
    undefined,
    sourceConverted,
    payload.gate
  );
  return { status: "handled", result };
};

const annotateLastForRequest = async (
  payload: IncomingPayload<"annotate-last">,
  ctx: ExtensionContext
): Promise<PlannotatorResponse<PlannotatorAnnotationResult>> => {
  const usePayloadText = hasText(payload?.markdown?.trim());
  const lastText = usePayloadText
    ? required(payload?.markdown)
    : getLastAssistantMessageText(ctx);
  if (!hasText(lastText)) {
    return {
      status: "unavailable",
      error: "No assistant message found in session.",
    };
  }
  const recent = usePayloadText ? [] : getRecentAssistantMessages(ctx, 25);
  const pickerMessages = recent.length > 1 ? recent : undefined;
  const result = await openLastMessageAnnotation(
    ctx,
    lastText,
    payload?.gate,
    pickerMessages
  );
  return { status: "handled", result };
};

const openCodeReviewForRequest = async (
  payload: IncomingPayload<"code-review">,
  ctx: ExtensionContext
): Promise<PlannotatorResponse<PlannotatorCodeReviewResult>> => {
  const result = await openCodeReview(ctx, {
    cwd: payload?.cwd,
    defaultBranch: payload?.defaultBranch,
    diffType: payload?.diffType,
    vcsType: payload?.vcsType,
    useLocal: payload?.useLocal,
    prUrl: payload?.prUrl,
    patchFile: payload?.patchFile,
  });
  return { status: "handled", result };
};

const failureResponse = (error: unknown): PlannotatorResponse<never> => {
  const message = getStartupErrorMessage(error);
  return {
    status: /unavailable|not available/iu.test(message)
      ? "unavailable"
      : "error",
    error: message,
  };
};

const reviewResultEvent = (
  reviewId: string,
  result: PlanReviewDecision
): PlannotatorReviewResultEvent => ({
  reviewId,
  approved: result.approved,
  ...(result.feedback === undefined ? {} : { feedback: result.feedback }),
  ...(result.savedPath === undefined ? {} : { savedPath: result.savedPath }),
  ...(result.agentSwitch === undefined
    ? {}
    : { agentSwitch: result.agentSwitch }),
  ...(result.permissionMode === undefined
    ? {}
    : { permissionMode: result.permissionMode }),
  ...(result.answersOnly === true ? { answersOnly: true } : {}),
});

const createActiveSessionContext = () => {
  let currentCtx: ExtensionContext | undefined;

  return {
    set(ctx: ExtensionContext): void {
      currentCtx = ctx;
    },
    clear(): void {
      currentCtx = undefined;
    },
    get(): ExtensionContext | undefined {
      return currentCtx;
    },
  };
};

export interface PlannotatorEventListenerOptions {
  handlePlanMode?: (
    mode: NonNullable<PlannotatorPlanModePayload["mode"]>,
    ctx: ExtensionContext
  ) => Promise<PlannotatorPlanModeResult> | PlannotatorPlanModeResult;
  /** Test seam: where `review-status` is kept (default `~/.pi/plannotator-review-status.json`). */
  reviewStatusPath?: string;
  /** Test seam: starts the `plan-review` browser session (default: the real plan server). */
  startPlanReviewSession?: typeof startPlanReviewBrowserSession;
}

export const registerPlannotatorEventListeners = (
  pi: ExtensionAPI,
  options: PlannotatorEventListenerOptions = {}
): void => {
  const activeSessionContext = createActiveSessionContext();
  const reviewStatusPath =
    options.reviewStatusPath ?? defaultReviewStatusPath();
  const startPlanReview =
    options.startPlanReviewSession ?? startPlanReviewBrowserSession;
  /**
   * Cleared when this extension instance's session ends. Pi builds a new
   * instance (with its own listeners) for the replacement session, and this
   * instance's `pi` and `ctx` go stale: every use throws. Event-API reviews
   * deliberately outlive it: a decision made in a tab left open across
   * /reload is still recorded, and the replacement asks `review-status`.
   */
  let sessionLive = true;

  // Results go to whoever asked, through Pi's event bus or the request's own
  // callback. Both run code another extension instance owns, which throws
  // once that instance was replaced (/reload, a session switch: Pi's
  // stale-ctx guard). Nothing here may let that escape: these run from HTTP
  // handlers and timers, where an uncaught throw ends the Pi process (#1864).
  const emitReviewResult = (result: PlannotatorReviewResultEvent): void => {
    try {
      pi.events.emit(PLANNOTATOR_REVIEW_RESULT_CHANNEL, result);
    } catch (error) {
      console.error(
        `Plannotator: could not emit the review result for ${result.reviewId}: ${describeError(error)}`
      );
    }
  };
  const respond = (request: IncomingRequest, response: unknown): void => {
    try {
      request.respond(response);
    } catch (error) {
      console.error(
        `Plannotator: could not answer a ${PLANNOTATOR_REQUEST_CHANNEL} request: ${describeError(error)}`
      );
    }
  };
  const storeReviewStatus = (
    reviewId: string,
    status: PlannotatorReviewStatusResult
  ): void => {
    try {
      setStoredReviewStatus(reviewStatusPath, reviewId, status);
    } catch (error) {
      console.error(
        `Plannotator: could not record the status of review ${reviewId}: ${describeError(error)}`
      );
    }
  };

  const readReviewStatus = (
    payload: IncomingPayload<"review-status">
  ): PlannotatorResponse<PlannotatorReviewStatusResult> => {
    const reviewId = payload?.reviewId;
    if (typeof reviewId !== "string" || !reviewId.trim()) {
      return {
        status: "error",
        error: "Missing reviewId for review-status request.",
      };
    }
    return {
      status: "handled",
      result: getStoredReviewStatus(reviewStatusPath, reviewId),
    };
  };

  const setPlanMode = async (
    payload: IncomingPayload<"plan-mode">,
    ctx: ExtensionContext
  ): Promise<PlannotatorResponse<PlannotatorPlanModeResult>> => {
    if (!options.handlePlanMode) {
      return {
        status: "unavailable",
        error: "Plan mode control is not available in this session.",
      };
    }
    const mode = payload?.mode ?? "toggle";
    if (
      mode !== "enter" &&
      mode !== "exit" &&
      mode !== "toggle" &&
      mode !== "status"
    ) {
      return { status: "error", error: "Invalid plan-mode payload.mode." };
    }
    const result = await options.handlePlanMode(mode, ctx);
    return { status: "handled", result };
  };

  const reviewPlan = async (
    payload: IncomingPayload<"plan-review">,
    ctx: ExtensionContext
  ): Promise<PlannotatorResponse<PlannotatorPlanReviewStartResult>> => {
    const planContent = payload?.planContent;
    if (typeof planContent !== "string" || !planContent.trim()) {
      return {
        status: "error",
        error: "Missing planContent for plan-review request.",
      };
    }
    const session = await startPlanReview(ctx, planContent);
    storeReviewStatus(session.reviewId, { status: "pending" });
    session.onDecision((result) => {
      const reviewResult = reviewResultEvent(session.reviewId, result);
      // Recorded first, so `review-status` reports it whatever happens next.
      storeReviewStatus(session.reviewId, {
        status: "completed",
        ...reviewResult,
      });
      // A replaced session's bus is gone; its replacement asks `review-status`.
      if (sessionLive) {
        emitReviewResult(reviewResult);
      }
    });
    return {
      status: "handled",
      result: { status: "pending", reviewId: session.reviewId },
    };
  };

  const answerRequest = async (
    request: IncomingRequest
  ): Promise<PlannotatorResponse<unknown>> => {
    if (request.action === "review-status") {
      return readReviewStatus(request.payload);
    }
    const ctx = activeSessionContext.get();
    if (!ctx) {
      return {
        status: "unavailable",
        error: "Plannotator context is not ready yet.",
      };
    }
    switch (request.action) {
      case "plan-mode": {
        return await setPlanMode(request.payload, ctx);
      }
      case "plan-review": {
        return await reviewPlan(request.payload, ctx);
      }
      case "code-review": {
        return await openCodeReviewForRequest(request.payload, ctx);
      }
      case "annotate": {
        return await annotateForRequest(request.payload, ctx);
      }
      case "annotate-last": {
        return await annotateLastForRequest(request.payload, ctx);
      }
      case "archive": {
        const result = await openArchiveBrowserAction(
          ctx,
          request.payload?.customPlanPath
        );
        return { status: "handled", result };
      }
      default: {
        // Unreachable: isIncomingRequest admits only the actions above.
        const unknownRequest: never = request;
        return unknownRequest;
      }
    }
  };

  const handleRequest = async (data: unknown): Promise<void> => {
    if (!isIncomingRequest(data)) {
      return;
    }
    let response: PlannotatorResponse<unknown>;
    try {
      response = await answerRequest(data);
    } catch (error) {
      response = failureResponse(error);
    }
    respond(data, response);
  };

  // Plannotator event requests are handled against the latest active session.
  // The active context is intentionally session-scoped and replaced on each session_start.
  pi.on("session_start", async (_event, ctx) => {
    sessionLive = true;
    activeSessionContext.set(ctx);
    await Promise.resolve();
  });
  pi.on("session_shutdown", () => {
    sessionLive = false;
  });
  pi.events.on(PLANNOTATOR_REQUEST_CHANNEL, (data) => {
    void handleRequest(data);
  });
};
