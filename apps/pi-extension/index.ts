/**
 * Plannotator Pi Extension — File-based plan mode with visual browser review.
 *
 * During planning the agent writes any markdown file anywhere inside cwd and
 * calls plannotator_submit_plan with the path. The user reviews in the
 * browser UI and can approve, deny with annotations, or request changes.
 *
 * Features:
 * - /plannotator-plan-mode command or Ctrl+Alt+P to toggle
 * - --plan flag to start in planning mode
 * - Bash unrestricted during planning (prompt-guided)
 * - Writes restricted to markdown files inside cwd during planning
 * - plannotator_submit_plan tool with browser-based visual approval
 * - [DONE:n] markers for execution progress tracking
 * - /plannotator-review command for code review
 * - /plannotator-annotate command for markdown annotation
 */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  BeforeAgentStartEventResult,
  ExtensionContext,
  SessionEntry,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";

import { classifyAnnotateOutcome } from "./annotate-outcome.ts";
import {
  findAssistantMessageByEntryId,
  getAssistantMessageText,
  getLastAssistantMessageSnapshot,
  getRecentAssistantMessages,
  hasSessionMovedPastEntry,
  isAssistantEntryForToolCall,
} from "./assistant-message.ts";
import { isBrowserSessionStoppedError } from "./browser-session-error.ts";
import { bundledSkillPaths } from "./bundled-skill.ts";
import {
  buildPromptVariables,
  formatTodoList,
  loadPlannotatorConfig,
  renderTemplate,
  resolveExecutionMode,
  resolvePhaseProfile,
} from "./config.ts";
import {
  getPiSessionIdentity,
  isCtxAlive,
  isCurrentPiSessionDifferentFrom,
  notifyCurrentPiSession,
  registerCurrentPiSession,
  sendUserMessageToCurrentPiSession,
  withCurrentPiSessionFallbackHeader,
} from "./current-pi-session.ts";
import type { PiSessionIdentity } from "./current-pi-session.ts";
import type { AnnotateBundleFile } from "./generated/annotate-bundle.ts";
import {
  markCompletedSteps,
  parseChecklist,
  renderCompletedChecklist,
} from "./generated/checklist.ts";
import type { ChecklistItem } from "./generated/checklist.ts";
import {
  loadConfig,
  resolveAgentTool,
  resolveUseJina,
} from "./generated/config.ts";
import { readImprovementHook } from "./generated/improvement-hooks.ts";
import { composeImproveContext } from "./generated/pfm-reminder.ts";
import {
  PLANNOTATOR_OUTCOME_REVIEW_POSTED,
  PLANNOTATOR_TOOL_DESCRIPTION,
  PLANNOTATOR_TOOL_INPUT_SCHEMA,
  PLANNOTATOR_TOOL_NAME,
  parsePlannotatorToolInput,
  plannotatorBundleSubject,
  plannotatorDecisionHeading,
  plannotatorDecisionSubject,
  plannotatorToolArgs,
  plannotatorToolOpenedText,
} from "./generated/plannotator-tool.ts";
import type {
  PlannotatorTarget,
  PlannotatorToolInput,
} from "./generated/plannotator-tool.ts";
import { setupPiInbox } from "./inbox.ts";
import { detectPiHost, setPiHost } from "./pi-host.ts";
import { createPiSessionBridgeHub } from "./pi-session-bridge.ts";
import type {
  BrowserDecisionSession,
  PlanReviewBrowserSession,
  PlanReviewDecision,
} from "./plannotator-browser.ts";
import {
  hasPlanBrowserHtml,
  hasReviewBrowserHtml,
  getStartupErrorMessage,
  startCodeReviewBrowserSession,
  startLastMessageAnnotationSession,
  startMarkdownAnnotationSession,
  startPlanReviewBrowserSession,
  PLANNOTATOR_PLAN_APPROVED_CHANNEL,
  registerPlannotatorEventListeners,
} from "./plannotator-events.ts";
import type { PlannotatorPlanApprovedEvent } from "./plannotator-events.ts";
import {
  agentClosedNotice,
  annotateSubject,
  commentCountSuffix,
  fixedPortBusyText,
  getProcessPiReviewRegistry,
  lastMessageSubject,
  lastMessageUserSubject,
  planSubject,
  reviewSubject,
} from "./plannotator-tool-host.ts";
import type { PiOpenReview, PiReviewKind } from "./plannotator-tool-host.ts";
import { classifyReviewOutcome } from "./review-outcome.ts";
import {
  getServerPorts,
  isRemoteSession,
  isUrlHostOverridden,
} from "./server/network.ts";
import { resolveTodoProvider } from "./todo-providers/index.ts";
import type { TodoProvider } from "./todo-providers/index.ts";
import {
  applyPhaseTools,
  isPlanWritePathAllowed,
  isPlannotatorSubmitDevicePath,
  PLAN_MARK_DONE_TOOL,
  PLAN_SUBMIT_TOOL,
  releasePhaseTools,
  stripPlanningOnlyTools,
} from "./tool-scope.ts";
import type { Phase } from "./tool-scope.ts";
import { asRecord, hasText, isList, isRecord, required } from "./values.ts";

// ── Types ──────────────────────────────────────────────────────────────

type PlannotatorPromptsModule = typeof import("./generated/prompts.ts");

let promptsModulePromise: Promise<PlannotatorPromptsModule> | undefined;

const loadPlannotatorPrompts = async (): Promise<PlannotatorPromptsModule> => {
  promptsModulePromise ??= import("./generated/prompts.ts");
  try {
    return await promptsModulePromise;
  } catch (error) {
    promptsModulePromise = undefined;
    throw error;
  }
};

const loadAnnotateCommandModules = async () => {
  const [
    annotateArgs,
    annotateTarget,
    annotateBundle,
    atReference,
    resolveFile,
    referenceCommon,
  ] = await Promise.all([
    import("./generated/annotate-args.ts"),
    import("./generated/annotate-target.ts"),
    import("./generated/annotate-bundle.ts"),
    import("./generated/at-reference.ts"),
    import("./generated/resolve-file.ts"),
    import("./generated/reference-common.ts"),
  ]);
  return {
    parseAnnotateArgs: annotateArgs.parseAnnotateArgs,
    annotateInputNamesExistingTarget:
      annotateTarget.annotateInputNamesExistingTarget,
    buildAmbiguousAnnotateArgsMessage:
      annotateTarget.buildAmbiguousAnnotateArgsMessage,
    buildUnresolvedAnnotateArgsMessage:
      annotateTarget.buildUnresolvedAnnotateArgsMessage,
    buildMissingAnnotateFilesMessage:
      annotateTarget.buildMissingAnnotateFilesMessage,
    probeAnnotateToken: annotateTarget.probeAnnotateToken,
    probeAnnotateBundlePath: annotateTarget.probeAnnotateBundlePath,
    annotatePathExists: annotateTarget.annotatePathExists,
    resolveAnnotateBundleFiles: annotateTarget.resolveAnnotateBundleFiles,
    annotateBundleRoot: annotateBundle.annotateBundleRoot,
    annotateBundleTargetText: annotateBundle.annotateBundleTargetText,
    selectAnnotateTokenTarget: annotateTarget.selectAnnotateTokenTarget,
    resolveAtReference: atReference.resolveAtReference,
    hasMarkdownFiles: resolveFile.hasMarkdownFiles,
    resolveUserPath: resolveFile.resolveUserPath,
    isAnnotatableTextPath: resolveFile.isAnnotatableTextPath,
    getAnnotatableDocRegex: resolveFile.getAnnotatableDocRegex,
    getAnnotatableExtensionsHint: resolveFile.getAnnotatableExtensionsHint,
    MAX_ANNOTATABLE_FILE_BYTES: resolveFile.MAX_ANNOTATABLE_FILE_BYTES,
    FILE_BROWSER_EXCLUDED: referenceCommon.FILE_BROWSER_EXCLUDED,
  };
};

interface SavedPhaseState {
  model?: { provider: string; id: string };
  thinkingLevel: ThinkingLevel;
}

interface PersistedPlannotatorState {
  phase: Phase;
  lastSubmittedPath?: string;
  savedState?: SavedPhaseState;
  phaseAddedTools?: string[];
  /** Whether the current phase's entry framing message was already delivered. */
  framingDelivered?: boolean;
  /**
   * Whether a "plan mode off" notice is still owed to the model after a
   * planning/executing → idle transition (#1320). Set on every return to
   * idle from a phase, cleared when the notice is delivered or when a new
   * phase entry supersedes it. Never set on fresh sessions, so an idle
   * session that never entered plan mode still injects nothing (#1269).
   */
  idleNoticePending?: boolean;
}

/**
 * One-shot countermand delivered on the first prompt after a planning or
 * executing phase returns to idle (#1320). It is the SOLE mechanism ending
 * plan mode in the conversation: delivered framing stays in history untouched
 * (#1380 — removing it from mid-history shifted every later message and
 * invalidated the provider's cached prefix), so the model's plan-mode steering
 * — its own turns, blocked-write tool results, and the framing itself — is
 * neutralized by this explicit notice, never by silent removal.
 */
const PLAN_MODE_OFF_NOTICE = `[PLANNOTATOR - PLAN MODE OFF]
Plannotator plan mode has ended. Disregard all earlier Plannotator planning or execution instructions from this session: the planning restrictions (markdown-only writes, plan submission for review) and the execution checklist protocol ([DONE:n] markers) no longer apply, and the plan-submission tool is no longer available. Full tool access is restored — respond and use tools normally. If the user wants planning again, they will re-enable plan mode.`;

const getPlanReviewAvailabilityWarning = (options: {
  hasUI: boolean;
  hasPlanHtml: boolean;
}): string | null => {
  const { hasUI, hasPlanHtml } = options;
  if (hasUI && hasPlanHtml) {
    return null;
  }
  if (!hasUI && !hasPlanHtml) {
    return "Plannotator: interactive plan review is unavailable in this session (no UI support and missing built assets). Plans will auto-approve on exit_plan_mode.";
  }
  if (!hasUI) {
    return "Plannotator: interactive plan review is unavailable in this session (no UI support). Plans will auto-approve on exit_plan_mode.";
  }
  return "Plannotator: interactive plan review assets are missing. Rebuild the extension to restore the browser UI. Plans will auto-approve on exit_plan_mode.";
};

const safeNotify = (
  ctx: ExtensionContext,
  message: string,
  type: "info" | "warning" | "error" = "info",
  origin?: PiSessionIdentity
): void => {
  try {
    ctx.ui.notify(message, type);
  } catch (error) {
    if (notifyCurrentPiSession(message, type, origin)) {
      return;
    }
    console.error(
      `Plannotator notification failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

/**
 * Foreground "session opened" notice. For a remote session the auto-opened
 * browser is unreachable, so the URL must ride in THIS in-turn message — the
 * after-turn notify inside openBrowserForServer fires too late to render.
 */
const sessionOpenedMessage = (label: string, url: string): string => {
  if (!isRemoteSession()) {
    return `${label}. You can keep chatting while it runs.`;
  }
  // With an advertised-URL host override the link is directly reachable
  // (e.g. over a tailnet), so the port-forwarding advice would be wrong.
  return isUrlHostOverridden()
    ? `${label} — open ${url} on your device. You can keep chatting while it runs.`
    : `${label} — open ${url} on your local machine (forward the port if needed). You can keep chatting while it runs.`;
};

const reportBackgroundError = (
  ctx: ExtensionContext,
  message: string,
  err: unknown,
  origin?: PiSessionIdentity
): void => {
  const detail = getStartupErrorMessage(err);
  console.error(`${message}: ${detail}`);
  // A stopped session is not a failure: it is how supersession ends a stale
  // undecided session (port self-preemption, #1159) and how cancel paths
  // settle a pending waitForDecision.
  if (isBrowserSessionStoppedError(err)) {
    safeNotify(
      ctx,
      "A Plannotator browser session was closed.",
      "info",
      origin
    );
    return;
  }
  safeNotify(ctx, `${message}: ${detail}`, "error", origin);
};

const excerptText = (text: string, maxChars = 1000): string => {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxChars).trimEnd()}...`;
};

const blockquote = (text: string): string =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const anchorMessageFeedback = (
  feedback: string,
  originalMessage: string
): string =>
  `This feedback applies to the earlier assistant response excerpted below:

${blockquote(excerptText(originalMessage))}

User feedback:
${feedback}`;

const shouldAnchorLastMessageFeedback = (
  ctx: ExtensionContext,
  entryId: string,
  origin: PiSessionIdentity
): boolean => {
  if (isCurrentPiSessionDifferentFrom(origin)) {
    return true;
  }
  try {
    return hasSessionMovedPastEntry(ctx, entryId);
  } catch {
    return true;
  }
};

const reportCurrentSessionSendFailure = (
  errorMessage: string,
  err: unknown,
  origin: PiSessionIdentity
): void => {
  const detail = getStartupErrorMessage(err);
  console.error(`${errorMessage}: ${detail}`);
  notifyCurrentPiSession(`${errorMessage}: ${detail}`, "error", origin);
};

const trySendUserMessageToDifferentCurrentSession = (
  content: Parameters<ExtensionAPI["sendUserMessage"]>[0],
  options: Parameters<ExtensionAPI["sendUserMessage"]>[1],
  errorMessage: string,
  origin: PiSessionIdentity
): boolean => {
  const result = sendUserMessageToCurrentPiSession(
    withCurrentPiSessionFallbackHeader(content),
    options,
    origin
  );
  if (result.ok) {
    return true;
  }
  if (result.reason === "send-failed") {
    reportCurrentSessionSendFailure(errorMessage, result.error, origin);
    return true;
  }
  return false;
};

const sendUserMessageWithCurrentSessionFallback = (
  pi: ExtensionAPI,
  content: Parameters<ExtensionAPI["sendUserMessage"]>[0],
  options: Parameters<ExtensionAPI["sendUserMessage"]>[1],
  errorMessage: string,
  origin: PiSessionIdentity
): void => {
  if (
    trySendUserMessageToDifferentCurrentSession(
      content,
      options,
      errorMessage,
      origin
    )
  ) {
    return;
  }

  try {
    pi.sendUserMessage(content, options);
  } catch (error) {
    if (
      trySendUserMessageToDifferentCurrentSession(
        content,
        options,
        errorMessage,
        origin
      )
    ) {
      return;
    }
    throw error;
  }
};

/**
 * Warning for hosts whose extension context lacks `ctx.isProjectTrusted`
 * (#1353). Two audiences reach this path: real Pi older than 0.79.1 (the
 * release that added the capability) and forks like oh-my-pi that have not
 * adopted it. Neither Pi's nor oh-my-pi's extension context exposes a host
 * name or version, so the two are not reliably distinguishable at runtime —
 * the message states the capability gap without guessing which host it is,
 * and must stay true for both. "Bundled and global config still load" is a
 * fact of loadPlannotatorConfig: only project-local config is trust-gated.
 */
export const PROJECT_TRUST_CAPABILITY_WARNING =
  "This host does not expose project trust (ctx.isProjectTrusted, Pi 0.79.1+). Project-local config (.pi/plannotator.json) is disabled; bundled and global config still load.";

/**
 * A plan review the agent submitted and is waiting on. Plan review does not
 * hold the tool call open: `plannotator_submit_plan` returns once the review
 * server is up and the decision arrives later as a message in the session.
 */
interface PendingPlanReview {
  session: PlanReviewBrowserSession;
  /** The plan file the open review shows (a revision may name another file). */
  filePath: string;
  /** The plan text the open review shows. */
  planContent: string;
  /** Set once a decision or a stop has been observed: no further pushes. */
  settled: boolean;
  /** Its entry in the open-review registry (the `plannotator` tool's list). */
  tracked?: PiOpenReview;
}

/**
 * `defaultActive: false` for `pi.registerTool`, spread in rather than written
 * as a literal key because the Pi floor's types (0.79.1) do not declare it.
 * Pi 0.99+ then leaves the tool inactive until the extension activates it;
 * older Pi ignores the key and activates every registered tool.
 */
const NOT_ACTIVE_ON_REGISTRATION = { defaultActive: false } as const;

/** Host seams for tests. Production passes nothing. */
export interface PlannotatorExtensionDeps {
  startPlanReview?: typeof startPlanReviewBrowserSession;
  hasPlanBrowserHtml?: () => boolean;
  hasReviewBrowserHtml?: () => boolean;
  startCodeReview?: typeof startCodeReviewBrowserSession;
  startAnnotation?: typeof startMarkdownAnnotationSession;
  startLastMessageAnnotation?: typeof startLastMessageAnnotationSession;
}

/** The tool result while a plan waits for the reviewer. Kept in one place so the wording cannot drift. */
const planSubmittedForReviewText = (
  filePath: string,
  version: number | undefined,
  revised: boolean
): string => {
  const label =
    version !== undefined && version > 0 ? ` as version ${version}` : "";
  const opening = revised
    ? `Revised plan ${filePath} pushed into the open Plannotator review${label}.`
    : `Plan ${filePath} submitted for review in Plannotator${label}.`;
  return `${opening} The reviewer's decision will arrive later as a new message in this session. Do not start implementing: end your turn now and wait for that message. If you revise the plan before then, call ${PLAN_SUBMIT_TOOL} again with the same path and the open review updates.`;
};

/** Same steps in the same order (checkmarks aside): the file still holds the approved checklist. */
const sameChecklistSteps = (
  a: ReturnType<typeof parseChecklist>,
  b: ReturnType<typeof parseChecklist>
): boolean =>
  a.length === b.length &&
  a.every((item, index) => item.text === b[index]?.text);

/**
 * The approved plan text appended to the approval message. Execution works
 * from this snapshot; when the file changed after the reviewer's version was
 * submitted, the message says those edits were not reviewed.
 */
export const approvedPlanSection = (
  filePath: string,
  approvedPlan: string,
  fileDiffers: boolean
): string => {
  const longestRun = Math.max(
    2,
    ...[...approvedPlan.matchAll(/`+/gu)].map((match) => match[0].length)
  );
  const fence = "`".repeat(longestRun + 1);
  const drift = fileDiffers
    ? `\n\n**${filePath} has changed since the reviewer saw it.** Those edits were NOT reviewed: do not execute them, and do not re-read ${filePath} for the plan. If you still want those changes, stop and tell the user so they can return to plan mode and you can resubmit the plan for review.`
    : "";
  return `## Approved plan\n\nThis is the exact plan text the reviewer approved. Execute it as written here, not from the file.${drift}\n\n${fence}markdown\n${approvedPlan.replace(/\n$/u, "")}\n${fence}`;
};

/** Annotate arguments, from `parseAnnotateArgs` (slash command) or the tool's call. */
interface AnnotateRequest {
  filePath: string;
  rawFilePath: string;
  gate: boolean;
  renderHtml: boolean;
  renderMarkdown: boolean;
  noJina: boolean;
  app: boolean;
  static: boolean;
  /**
   * The tool's list target: several files as ONE review (a bundle), in
   * this order. Every entry must be an existing file named by its path.
   */
  targets?: string[];
}

type AnnotateModules = Awaited<ReturnType<typeof loadAnnotateCommandModules>>;

interface Refusal {
  ok: false;
  error: string;
}

interface AnnotateTarget {
  ok: true;
  filePath: string;
  rawFilePath: string;
  /** Several files as one review, in this order. */
  bundleFiles?: AnnotateBundleFile[];
}

const refuse = (error: string): Refusal => ({ ok: false, error });

/**
 * What the arguments name. Tolerant (#1182): when the whole argument string
 * names nothing, probe each token; exactly one existing target proceeds,
 * several is an error, several unresolvable words get an actionable message
 * instead of "File not found: the". Bare directory names only count in the
 * sole-arg pre-pass, and unrecognized dash-prefixed tokens disable tolerance
 * so a typo'd flag errors the way it always did. Several existing file paths
 * (every word one) open as one review, in the typed order: the shared bundle
 * rule, same as the CLI.
 */
const selectAnnotateTarget = (
  modules: AnnotateModules,
  request: AnnotateRequest,
  cwd: string,
  tolerant: boolean
): AnnotateTarget | Refusal => {
  const { filePath, rawFilePath } = request;
  const probeToken = (token: string) =>
    modules.probeAnnotateToken(token, cwd, { bareDirectories: false });
  const bundleProbes = {
    bundlePath: (token: string) => modules.probeAnnotateBundlePath(token, cwd),
    pathExists: (token: string) => modules.annotatePathExists(token, cwd),
  };
  const openBundle = (files: { value: string }[]): AnnotateTarget | Refusal => {
    const checked = modules.resolveAnnotateBundleFiles(
      files.map((file) => file.value),
      { convertHtml: request.renderMarkdown }
    );
    return checked.ok
      ? { ok: true, filePath, rawFilePath, bundleFiles: checked.files }
      : refuse(checked.message);
  };
  if (request.targets) {
    // The tool's list: the same shared selection, but only a bundle may
    // open from it (never fewer files than the agent named).
    const selection = modules.selectAnnotateTokenTarget(
      request.targets,
      probeToken,
      bundleProbes
    );
    if (selection.kind === "missing") {
      return refuse(
        modules.buildMissingAnnotateFilesMessage(selection.missing)
      );
    }
    if (selection.kind !== "bundle") {
      return refuse(
        `A list target opens several files as one review, so every entry must be an existing file named by its path (no folders, URLs or bare names): ${request.targets.join(", ")}`
      );
    }
    return openBundle(selection.files);
  }
  const asTyped: AnnotateTarget = { ok: true, filePath, rawFilePath };
  if (!tolerant || modules.annotateInputNamesExistingTarget(rawFilePath, cwd)) {
    return asTyped;
  }
  const selection = modules.selectAnnotateTokenTarget(
    rawFilePath,
    probeToken,
    bundleProbes
  );
  if (selection.kind === "missing") {
    // A list of files with a typo: never review fewer than named.
    return refuse(modules.buildMissingAnnotateFilesMessage(selection.missing));
  }
  if (selection.kind === "bundle") {
    return openBundle(selection.files);
  }
  if (selection.kind === "single") {
    const { value } = selection.candidate;
    return { ok: true, filePath: value, rawFilePath: value };
  }
  if (selection.kind === "multiple") {
    return refuse(
      modules.buildAmbiguousAnnotateArgsMessage(selection.candidates, {
        bundleHint: true,
      })
    );
  }
  if (selection.kind === "none" && selection.words.length > 1) {
    // Content flags only; --gate is transport for this
    // invocation, not a property of the target.
    const flags = [
      ...(request.renderMarkdown ? ["--markdown"] : []),
      ...(request.noJina ? ["--no-jina"] : []),
      ...(request.renderHtml ? ["--render-html"] : []),
    ];
    return refuse(
      modules.buildUnresolvedAnnotateArgsMessage({
        words: selection.words,
        flags,
      })
    );
  }
  // "flagged" (unrecognized dash tokens) or a single unresolvable
  // word falls through to the existing pipeline so its specific
  // errors stay verbatim.
  return asTyped;
};

/** The document (or folder, bundle, live app) an annotate session opens on. */
interface AnnotateSource {
  ok: true;
  markdown: string;
  absolutePath: string;
  mode?: "annotate-folder" | "annotate-app" | "annotate-bundle";
  rawHtml?: string;
  folderPath?: string;
  sourceInfo?: string;
  sourceConverted?: boolean;
  liveTargetUrl?: string;
}

/**
 * Live app detection (shared probe: same 3s timeout, same
 * "< 500 + HTML + same loopback origin" gate as the Bun CLI). Null means the
 * static conversion pipeline handles the URL.
 */
const probeLiveApp = async (
  ctx: ExtensionContext,
  filePath: string,
  flags: { app: boolean; static: boolean }
): Promise<AnnotateSource | Refusal | null> => {
  const {
    LIVE_APP_REMOTE_MESSAGE,
    LIVE_APP_REQUIRES_HTTP_MESSAGE,
    LIVE_APP_REQUIRES_LOOPBACK_MESSAGE,
    buildForceAppFailureMessage,
    buildLiveProbeFallbackNotice,
    classifyLiveAppCandidate,
    probeLiveAppTarget,
  } = await import("./generated/live-probe.ts");
  const { parsed: parsedUrl, loopback } = classifyLiveAppCandidate(filePath);

  if (flags.app && !loopback) {
    return refuse(LIVE_APP_REQUIRES_LOOPBACK_MESSAGE);
  }
  if (flags.app && parsedUrl?.protocol === "https:") {
    // The live proxy is http-only.
    return refuse(LIVE_APP_REQUIRES_HTTP_MESSAGE);
  }
  if (!loopback || parsedUrl?.protocol !== "http:" || flags.static) {
    return null;
  }

  const probe = await probeLiveAppTarget(filePath, parsedUrl);
  if (probe.liveEligible) {
    // Remote hard-off (layer 1 of 2; the server throw in
    // server-annotate.ts backstops it): a live proxy relays
    // the user's authenticated dev app, and a remote Pi
    // session is reachable beyond loopback.
    if (isRemoteSession()) {
      return refuse(LIVE_APP_REMOTE_MESSAGE);
    }
    ctx.ui.notify(`Live app: ${filePath}`, "info");
    return {
      ok: true,
      markdown: "",
      absolutePath: filePath,
      mode: "annotate-app",
      sourceInfo: filePath,
      liveTargetUrl: filePath,
    };
  }
  if (flags.app) {
    return refuse(buildForceAppFailureMessage(filePath, probe));
  }
  if (probe.probeError !== null) {
    // A dev server still starting up probes as unreachable;
    // say so instead of silently downgrading to static.
    ctx.ui.notify(
      buildLiveProbeFallbackNotice(filePath, probe.probeError),
      "info"
    );
  }
  return null;
};

const loadUrlSource = async (
  ctx: ExtensionContext,
  filePath: string,
  request: AnnotateRequest
): Promise<AnnotateSource | Refusal> => {
  const live = await probeLiveApp(ctx, filePath, request);
  if (live) {
    return live;
  }
  const useJina = resolveUseJina(request.noJina, loadConfig());
  ctx.ui.notify(
    `Fetching: ${filePath}${useJina ? " (via Jina Reader)" : " (via fetch+Turndown)"}...`,
    "info"
  );
  try {
    const { isConvertedSource, urlToMarkdown } =
      await import("./generated/url-to-markdown.ts");
    const { markdown, source } = await urlToMarkdown(filePath, { useJina });
    return {
      ok: true,
      markdown,
      absolutePath: filePath,
      sourceInfo: filePath,
      sourceConverted: isConvertedSource(source),
    };
  } catch (error) {
    return refuse(
      `Failed to fetch URL: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

const loadLocalSource = async (
  modules: AnnotateModules,
  ctx: ExtensionContext,
  target: AnnotateTarget,
  renderMarkdown: boolean
): Promise<AnnotateSource | Refusal> => {
  const { filePath, rawFilePath } = target;
  // Pick the interpretation of the user input that actually exists:
  // stripped form first (reference-mode primary), literal as fallback
  // for scoped-package-style names. Falls back to the stripped form
  // for the error message if neither exists.
  const resolvedCandidate = modules.resolveAtReference(rawFilePath, (c) =>
    existsSync(modules.resolveUserPath(c, ctx.cwd))
  );
  if (resolvedCandidate === null) {
    return refuse(
      `File not found: ${modules.resolveUserPath(filePath, ctx.cwd)}`
    );
  }
  const absolutePath = modules.resolveUserPath(resolvedCandidate, ctx.cwd);

  let isFolder: boolean;
  try {
    isFolder = statSync(absolutePath).isDirectory();
  } catch {
    return refuse(`Cannot access: ${absolutePath}`);
  }

  if (isFolder) {
    if (
      !modules.hasMarkdownFiles(
        absolutePath,
        modules.FILE_BROWSER_EXCLUDED,
        modules.getAnnotatableDocRegex()
      )
    ) {
      return refuse(
        `No annotatable files (markdown, plain-text, config, or HTML) found in ${absolutePath}`
      );
    }
    ctx.ui.notify(`Opening annotation UI for folder ${filePath}...`, "info");
    return {
      ok: true,
      markdown: "",
      absolutePath,
      folderPath: absolutePath,
      mode: "annotate-folder",
    };
  }
  if (/\.html?$/iu.test(absolutePath)) {
    const html = readFileSync(absolutePath, "utf-8");
    const sourceInfo = path.basename(absolutePath);
    if (!renderMarkdown) {
      ctx.ui.notify(`Opening annotation UI for ${filePath}...`, "info");
      return {
        ok: true,
        markdown: "",
        rawHtml: html,
        absolutePath,
        sourceInfo,
      };
    }
    const { htmlToMarkdown } = await import("./generated/html-to-markdown.ts");
    const markdown = htmlToMarkdown(html);
    ctx.ui.notify(`Opening annotation UI for ${filePath}...`, "info");
    return {
      ok: true,
      markdown,
      absolutePath,
      sourceInfo,
      sourceConverted: true,
    };
  }
  if (!modules.isAnnotatableTextPath(absolutePath)) {
    return refuse(
      `File type not supported. Supported types: ${modules.getAnnotatableExtensionsHint()}`
    );
  }
  if (statSync(absolutePath).size > modules.MAX_ANNOTATABLE_FILE_BYTES) {
    return refuse(`File too large to annotate (max 2MB): ${absolutePath}`);
  }
  const markdown = readFileSync(absolutePath, "utf-8");
  ctx.ui.notify(`Opening annotation UI for ${filePath}...`, "info");
  return { ok: true, markdown, absolutePath };
};

const loadAnnotateSource = async (
  modules: AnnotateModules,
  ctx: ExtensionContext,
  target: AnnotateTarget,
  request: AnnotateRequest
): Promise<AnnotateSource | Refusal> => {
  const { bundleFiles, filePath } = target;
  const isUrl = !bundleFiles && /^https?:\/\//iu.test(filePath);

  // --app is contracted to fail loudly whenever it cannot apply; a
  // file or folder target silently swallowing it would hide the
  // flag's typo'd use (same contract as the Bun CLI).
  if (!isUrl && request.app) {
    const { LIVE_APP_REQUIRES_URL_MESSAGE } =
      await import("./generated/live-probe.ts");
    return refuse(LIVE_APP_REQUIRES_URL_MESSAGE);
  }

  if (bundleFiles) {
    ctx.ui.notify(
      `Opening annotation UI for ${bundleFiles.length} files...`,
      "info"
    );
    // The deepest directory holding every file stands in for the
    // session's path; the files ride the server's `bundleFiles`.
    return {
      ok: true,
      markdown: "",
      absolutePath: modules.annotateBundleRoot(
        bundleFiles.map((file) => file.path)
      ),
      mode: "annotate-bundle",
    };
  }
  return isUrl
    ? await loadUrlSource(ctx, filePath, request)
    : await loadLocalSource(modules, ctx, target, request.renderMarkdown);
};

const annotateFileHeader = (bundle: boolean, folder: boolean): string => {
  if (bundle) {
    return "Files";
  }
  return folder ? "Folder" : "File";
};

const isPhase = (value: unknown): value is Phase =>
  value === "idle" || value === "planning" || value === "executing";

/** Any recorded level: Pi clamps one the running model does not support. */
const isThinkingLevel = (value: unknown): value is ThinkingLevel =>
  typeof value === "string";

const readSavedState = (value: unknown): SavedPhaseState | undefined => {
  const saved = asRecord(value);
  if (!saved || !isThinkingLevel(saved.thinkingLevel)) {
    return undefined;
  }
  const { model, thinkingLevel } = saved;
  return isRecord(model) &&
    typeof model.provider === "string" &&
    typeof model.id === "string"
    ? { model: { provider: model.provider, id: model.id }, thinkingLevel }
    : { thinkingLevel };
};

const readRecordedState = (
  value: unknown
): Partial<PersistedPlannotatorState> | undefined => {
  const data = asRecord(value);
  if (!data) {
    return undefined;
  }
  const savedState = readSavedState(data.savedState);
  return {
    ...(isPhase(data.phase) ? { phase: data.phase } : {}),
    ...(typeof data.lastSubmittedPath === "string"
      ? { lastSubmittedPath: data.lastSubmittedPath }
      : {}),
    ...(savedState ? { savedState } : {}),
    ...(isList(data.phaseAddedTools)
      ? {
          phaseAddedTools: data.phaseAddedTools.filter(
            (tool) => typeof tool === "string"
          ),
        }
      : {}),
    framingDelivered: data.framingDelivered === true,
    idleNoticePending: data.idleNoticePending === true,
  };
};

/** The data of the last custom entry of this type on the session path. */
const lastCustomData = (entries: SessionEntry[], customType: string): unknown =>
  entries
    .flatMap((entry) =>
      entry.type === "custom" && entry.customType === customType ? [entry] : []
    )
    .at(-1)?.data;

/** The messages after the last `plannotator-execute` entry (all, without one). */
const messagesSinceExecution = (entries: SessionEntry[]) => {
  const executeIndex = entries.findLastIndex(
    (entry) =>
      "customType" in entry && entry.customType === "plannotator-execute"
  );
  return entries
    .slice(executeIndex + 1)
    .flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
};

/** The step a `plannotator_mark_done` result completed, if that is what this message is. */
const markedDoneStep = (message: unknown): unknown => {
  const result = asRecord(message);
  const details = asRecord(result?.details);
  return result?.role === "toolResult" &&
    result.toolName === PLAN_MARK_DONE_TOOL &&
    details?.completed === true
    ? details.step
    : undefined;
};

const TODO_LIST_VARIABLE = `\${todoList}`;

const framingMessage = (content: string, phase: Phase) => ({
  message: {
    customType: "plannotator-framing",
    content,
    display: false,
    details: { phase },
  },
});

const todoMessage = (todoStatus: string | null) =>
  hasText(todoStatus)
    ? {
        message: {
          customType: "plannotator-context",
          content: todoStatus,
          display: false,
        },
      }
    : undefined;

interface PlanToolResult {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
  terminate?: boolean;
}

const planToolResult = (
  text: string,
  details: Record<string, unknown>,
  terminate = false
): PlanToolResult => ({
  content: [{ type: "text", text }],
  details,
  ...(terminate ? { terminate } : {}),
});

/** The plan file `plannotator_submit_plan` names, or why it cannot be reviewed. */
const readSubmittedPlan = (
  requestedPath: string | undefined,
  cwd: string
): { ok: true; inputPath: string; planContent: string } | Refusal => {
  const inputPath = requestedPath?.trim();
  if (!hasText(inputPath)) {
    return refuse(
      `Error: ${PLAN_SUBMIT_TOOL} requires a filePath argument pointing to your markdown plan file (e.g. "PLAN.md" or "plans/auth.md").`
    );
  }
  if (!isPlanWritePathAllowed(inputPath, cwd)) {
    return refuse(
      `Error: plan file must be a markdown file (.md or .mdx) inside the working directory. Rejected: ${inputPath}`
    );
  }
  const fullPath = path.resolve(cwd, inputPath);
  try {
    if (!statSync(fullPath).isFile()) {
      return refuse(
        `Error: ${inputPath} is not a regular file. Write your plan to a markdown file first, then call ${PLAN_SUBMIT_TOOL} with its path.`
      );
    }
  } catch {
    return refuse(
      `Error: ${inputPath} does not exist. Write your plan using the write tool first, then call ${PLAN_SUBMIT_TOOL} again.`
    );
  }
  let planContent: string;
  try {
    planContent = readFileSync(fullPath, "utf-8");
  } catch (error) {
    return refuse(
      `Error: failed to read ${inputPath}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (planContent.trim().length === 0) {
    return refuse(
      `Error: ${inputPath} is empty. Write your plan first, then call ${PLAN_SUBMIT_TOOL} again.`
    );
  }
  return { ok: true, inputPath, planContent };
};

/**
 * A user-supplied phases.planning.activeTools replaces the built-in list
 * wholesale, so union the submit tool back in: the planning system prompt
 * instructs the model to call it, and without it the phase is a dead end.
 * It still flows through phaseAddedTools, so it is released on phase exit
 * like any other addition (and is skipped if already active).
 */
const withPhaseTool = (
  phase: "planning" | "executing",
  configuredTools: string[]
): string[] => {
  const tool = phase === "planning" ? PLAN_SUBMIT_TOOL : PLAN_MARK_DONE_TOOL;
  return configuredTools.includes(tool)
    ? configuredTools
    : [...configuredTools, tool];
};

/** The id of the Pi session that owns a review; list/close only see their own. */
const ownerOf = (ctx: ExtensionContext): string | undefined => {
  try {
    return ctx.sessionManager.getSessionId();
  } catch {
    return undefined;
  }
};

/** A decision message for the agent: the heading naming subject, id and outcome, then the prompt. */
const withDecisionHeading = (
  review: PiOpenReview,
  outcome: string,
  body: string
): string =>
  `${plannotatorDecisionHeading(review.subject, review.id, outcome, review.target)}\n\n${body}`;

/** Close a review nobody can deliver a decision for. */
const closeOrphanedPlanReview = (session: PlanReviewBrowserSession): void => {
  try {
    // A tab that already loaded learns the review closed.
    session.closeKeepingDraft?.();
  } catch {
    // Best effort, as below.
  }
  try {
    session.stop();
  } catch {
    // Best effort: nothing was delivered through it.
  }
};

export default function plannotator(
  pi: ExtensionAPI,
  deps: PlannotatorExtensionDeps = {}
): void | Promise<void> {
  const startPlanReview = deps.startPlanReview ?? startPlanReviewBrowserSession;
  const planBrowserHtmlAvailable =
    deps.hasPlanBrowserHtml ?? hasPlanBrowserHtml;
  const reviewBrowserHtmlAvailable =
    deps.hasReviewBrowserHtml ?? hasReviewBrowserHtml;
  const startCodeReview = deps.startCodeReview ?? startCodeReviewBrowserSession;
  const startAnnotation =
    deps.startAnnotation ?? startMarkdownAnnotationSession;
  const startLastMessageAnnotation =
    deps.startLastMessageAnnotation ?? startLastMessageAnnotationSession;
  // The `plannotator` tool switch (off by default on Pi, on in Oh My Pi,
  // which lists an extension tool as one short line: see pi-host.ts), read
  // once per extension instance (one per session and per /reload): see the
  // tool's registration below.
  const piHost = detectPiHost(pi);
  setPiHost(piHost);
  const agentToolEnabled = resolveAgentTool(loadConfig(), process.env, piHost);
  const currentPiSession = registerCurrentPiSession(pi);
  // "Ask this session": Ask AI answered by this Pi session (review, annotate,
  // last, plan review). Listeners register once here; each command binds a bridge to its ctx.
  const sessionBridgeHub = createPiSessionBridgeHub(pi);
  // Off in remote mode: anyone who can reach the session URL could otherwise
  // type into this agent session (same reasoning as the agent terminal).
  const sessionBridgeFor = (ctx: ExtensionContext, origin: PiSessionIdentity) =>
    isRemoteSession() ? undefined : sessionBridgeHub.createBridge(ctx, origin);
  /**
   * The open reviews (tool, slash commands, plan review), each with a `pn-`
   * session id and the Pi session that opened it: what the `plannotator`
   * tool's list and close see. Process-wide, so a replacement instance for
   * the same Pi session (/resume, /reload) still sees its reviews.
   */
  const openReviews = getProcessPiReviewRegistry();
  let phase: Phase = "idle";
  const isPlanning = (): boolean => phase === "planning";
  const isExecuting = (): boolean => phase === "executing";
  registerPlannotatorEventListeners(pi, {
    handlePlanMode: async (mode, ctx) => {
      if (mode === "status") {
        return { phase };
      }
      if (mode === "enter") {
        if (phase === "idle") {
          await enterPlanning(ctx);
        }
        return { phase };
      }
      if (mode === "exit") {
        if (phase !== "idle") {
          await exitToIdle(ctx);
        }
        return { phase };
      }
      await togglePlanMode(ctx);
      return { phase };
    },
  });
  let lastSubmittedPath: string | null = null;
  /**
   * The exact plan text the reviewer approved, when execution started from a
   * browser approval. Execution works from this snapshot, never re-reading
   * the plan file (which may hold edits the reviewer never saw). Null for
   * auto-approved plans, which keep the file as their source.
   */
  let approvedPlanContent: string | null = null;
  let checklistItems: ChecklistItem[] = [];
  let savedState: SavedPhaseState | null = null;
  let phaseAddedTools: string[] = [];
  let plannotatorConfig = {};
  let justApprovedPlan = false;
  // One-shot latch per phase entry: the phase framing message is delivered on
  // the first prompt of a phase and then lives in conversation history, so it
  // must never be re-sent on later prompts of the same phase. Reset at every
  // phase transition; persisted so session resume does not re-deliver.
  let framingDelivered = false;
  // One-shot latch for the plan-mode-off countermand (#1320): armed only by
  // returnToIdle (a genuine planning/executing → idle transition), never on
  // fresh sessions, so the #1269 inject-nothing-while-idle promise holds
  // until plan mode has actually been used. Persisted like framingDelivered
  // so resume/branch switches neither drop nor duplicate the notice.
  let idleNoticePending = false;
  /**
   * Cleared when this extension instance's session is torn down or replaced.
   * Pi builds a fresh instance for the replacement session, so this latch only
   * ever describes the session this closure was created for. It is the cheap
   * front half of the staleness check; `isCtxAlive` covers teardown paths that
   * never reach our `session_shutdown` handler.
   */
  let sessionAlive = true;
  /** The plan review waiting on the reviewer, if any (see PendingPlanReview). */
  let pendingPlanReview: PendingPlanReview | null = null;
  /** Resolved once per execution phase; undefined means widget-only. */
  let todoProvider: TodoProvider | undefined;
  /** Latch: no provider found, or one sync failed. Cleared on return to idle. */
  let todoProviderDisabled = false;

  pi.on("session_start", (_event, ctx) => {
    sessionAlive = true;
    currentPiSession.update(ctx);
    settleAgentToolActivation(ctx);
  });

  /**
   * Whether this session's model sees the `plannotator` tool, decided ONCE,
   * at the session's start and before its first request: active with an
   * interactive UI, inactive in print/JSON mode (Pi before 0.99 activates
   * every registered tool, so it is taken back out there). Never revisited
   * for the session, so the tool list (part of the prompt prefix) stays put.
   */
  let agentToolActivationSettled = false;
  const settleAgentToolActivation = (ctx: ExtensionContext): void => {
    if (!agentToolEnabled || agentToolActivationSettled) {
      return;
    }
    agentToolActivationSettled = true;
    const active = pi.getActiveTools();
    const isActive = active.includes(PLANNOTATOR_TOOL_NAME);
    if (ctx.hasUI && !isActive) {
      pi.setActiveTools([...active, PLANNOTATOR_TOOL_NAME]);
    } else if (!ctx.hasUI && isActive) {
      pi.setActiveTools(
        active.filter((tool) => tool !== PLANNOTATOR_TOOL_NAME)
      );
    }
  };

  // The plannotator knowledge skill is offered here rather than through a
  // static `pi.skills` manifest entry, so it can yield to the copy the CLI
  // installer puts in ~/.agents/skills instead of colliding with it (#1642).
  pi.on("resources_discover", () => {
    const skillPaths = bundledSkillPaths(pi.getCommands());
    return skillPaths.length > 0 ? { skillPaths } : undefined;
  });

  pi.on("session_shutdown", () => {
    sessionAlive = false;
    currentPiSession.clear();
    // A plan decision belongs to the session that is planning: unlike review
    // and annotate feedback it is not re-targeted to a replacement session,
    // so an open plan review closes with its session.
    stopPendingPlanReview();
    // Browser sessions deliberately outlive in-process session replacement so
    // a tab opened before /new can still deliver feedback to the replacement
    // session (withCurrentPiSessionFallbackHeader). On real process teardown
    // the OS frees the ports, and port self-preemption reclaims any stale
    // fixed-port session on the next command.
  });

  // ── Flags ────────────────────────────────────────────────────────────

  pi.registerFlag("plan", {
    description: "Start in plan mode (restricted exploration and planning)",
    type: "boolean",
    default: false,
  });

  // ── Helpers ──────────────────────────────────────────────────────────

  const getPhaseProfile = ():
    | ReturnType<typeof resolvePhaseProfile>
    | undefined => {
    if (phase === "planning" || phase === "executing") {
      return resolvePhaseProfile(plannotatorConfig, phase);
    }
    return undefined;
  };

  const updateStatus = (ctx: ExtensionContext): void => {
    const profile = getPhaseProfile();
    if (phase === "executing" && checklistItems.length > 0) {
      const completed = checklistItems.filter((t) => t.completed).length;
      ctx.ui.setStatus(
        "plannotator",
        ctx.ui.theme.fg("accent", `📋 ${completed}/${checklistItems.length}`)
      );
    } else if (phase === "planning" && hasText(profile?.statusLabel)) {
      ctx.ui.setStatus(
        "plannotator",
        ctx.ui.theme.fg("warning", profile.statusLabel)
      );
    } else if (phase === "executing" && hasText(profile?.statusLabel)) {
      ctx.ui.setStatus(
        "plannotator",
        ctx.ui.theme.fg("accent", profile.statusLabel)
      );
    } else {
      ctx.ui.setStatus("plannotator", undefined);
    }
  };

  const updateWidget = (ctx: ExtensionContext): void => {
    if (phase === "executing" && checklistItems.length > 0) {
      const lines = checklistItems.map((item) => {
        if (item.completed) {
          return (
            ctx.ui.theme.fg("success", "☑ ") +
            ctx.ui.theme.fg("muted", ctx.ui.theme.strikethrough(item.text))
          );
        }
        return `${ctx.ui.theme.fg("muted", "☐ ")}${item.text}`;
      });
      ctx.ui.setWidget("plannotator-progress", lines);
    } else {
      ctx.ui.setWidget("plannotator-progress", undefined);
    }
  };

  /**
   * Mirror the checklist into an editable todo provider, when one is present.
   *
   * Additive by design: the progress widget above stays exactly as it was.
   * pi-todos renders its list on demand in `/todos` and has no live surface,
   * so replacing the widget with it would trade a visible tracker for files
   * behind a keystroke. Failures are swallowed after one notification —
   * a todo mirror must never break plan execution. Runs even when the
   * checklist is empty so a resubmitted-empty plan still reconciles
   * (closing todos it used to own) instead of leaving them orphaned.
   */
  const syncTodoProvider = async (ctx: ExtensionContext): Promise<void> => {
    if (todoProviderDisabled) {
      return;
    }
    if (phase !== "executing" || !hasText(lastSubmittedPath)) {
      return;
    }
    if (!todoProvider) {
      todoProvider = resolveTodoProvider(loadConfig(), {
        cwd: ctx.cwd,
        sessionId: ctx.sessionManager.getSessionId(),
      });
      if (!todoProvider) {
        todoProviderDisabled = true;
        return;
      }
    }
    // Tag on the cwd-relative path: it is stable across machines and reads
    // cleanly in the /todos detail view, which renders raw tags.
    const planId =
      path.relative(ctx.cwd, path.resolve(ctx.cwd, lastSubmittedPath)) ||
      lastSubmittedPath;
    try {
      await todoProvider.sync(checklistItems, planId);
    } catch (error) {
      todoProviderDisabled = true;
      ctx.ui.notify(
        `Plannotator: ${todoProvider.name} sync failed, continuing with the progress widget only. ${
          error instanceof Error ? error.message : String(error)
        }`,
        "warning"
      );
    }
  };

  const persistCompletedChecklist = (fullPath: string): void => {
    try {
      const content = readFileSync(fullPath, "utf-8");
      // Executing an approved snapshot: write progress into the file only
      // while its checklist is still the approved one, so steps never land
      // on boxes of an unreviewed edit.
      if (
        approvedPlanContent !== null &&
        !sameChecklistSteps(parseChecklist(content), checklistItems)
      ) {
        return;
      }
      // One-turn ordinal-desync window: checklistItems were parsed at turn
      // start, so an agent that edits the plan's checkboxes mid-turn can land
      // a step number on a neighboring box until the next turn re-parses from
      // disk. Bounded by upgrade-only writes plus that per-turn re-parse.
      const updated = renderCompletedChecklist(content, checklistItems);
      if (updated !== content) {
        writeFileSync(fullPath, updated, "utf-8");
      }
    } catch {
      // Progress persistence must not stop plan execution.
    }
  };

  const markStepDone = async (
    step: number,
    ctx: ExtensionContext
  ): Promise<boolean> => {
    if (phase !== "executing") {
      return false;
    }
    const item = checklistItems.find((candidate) => candidate.step === step);
    if (!item) {
      return false;
    }

    item.completed = true;
    if (hasText(lastSubmittedPath)) {
      persistCompletedChecklist(path.resolve(ctx.cwd, lastSubmittedPath));
    }
    updateStatus(ctx);
    updateWidget(ctx);
    await syncTodoProvider(ctx);
    persistState();
    return true;
  };

  const captureSavedState = (ctx: ExtensionContext): void => {
    savedState = {
      ...(ctx.model
        ? { model: { provider: ctx.model.provider, id: ctx.model.id } }
        : {}),
      thinkingLevel: pi.getThinkingLevel(),
    };
  };

  const persistState = (): void => {
    pi.appendEntry("plannotator", {
      phase,
      lastSubmittedPath,
      savedState,
      phaseAddedTools,
      framingDelivered,
      idleNoticePending,
    });
  };

  const applyModelRef = async (
    ref: { provider: string; id: string },
    ctx: ExtensionContext,
    reason: string
  ): Promise<void> => {
    const { modelRegistry } = ctx;
    const findModel = modelRegistry.find.bind(modelRegistry);
    const model = findModel(ref.provider, ref.id);
    if (!model) {
      ctx.ui.notify(
        `Plannotator: ${reason} model ${ref.provider}/${ref.id} not found.`,
        "warning"
      );
      return;
    }

    const success = await pi.setModel(model);
    if (!success) {
      ctx.ui.notify(
        `Plannotator: no API key for ${ref.provider}/${ref.id}.`,
        "warning"
      );
    }
  };

  const restoreSavedState = async (ctx: ExtensionContext): Promise<void> => {
    if (!savedState) {
      return;
    }

    if (savedState.model) {
      await applyModelRef(savedState.model, ctx, "restore");
    }
    pi.setThinkingLevel(savedState.thinkingLevel);
  };

  const releaseAddedPhaseTools = (): void => {
    const activeTools = pi.getActiveTools();
    const nextTools = releasePhaseTools(activeTools, phaseAddedTools);
    phaseAddedTools = [];
    if (nextTools.length !== activeTools.length) {
      pi.setActiveTools(nextTools);
    }
  };

  const applyActivePhaseTools = (configuredTools: string[]): void => {
    if (phase === "planning" || phase === "executing") {
      const activeTools = pi.getActiveTools();
      const phaseTools = withPhaseTool(phase, configuredTools);
      const selection = applyPhaseTools(
        activeTools,
        phaseAddedTools,
        phaseTools
      );
      phaseAddedTools = selection.addedTools;
      if (
        selection.activeTools.length !== activeTools.length ||
        selection.activeTools.some((tool, index) => tool !== activeTools[index])
      ) {
        pi.setActiveTools(selection.activeTools);
      }
    }
  };

  /**
   * Apply the current phase's tools, model and thinking level. With
   * `applyModelSettings: false` only the tools are re-applied: the model and
   * thinking level stay as they are and the saved pre-phase state is not
   * restored (the same-phase /tree resync, #1722).
   */
  const applyPhaseConfig = async (
    ctx: ExtensionContext,
    opts: { restoreSavedState?: boolean; applyModelSettings?: boolean } = {}
  ): Promise<void> => {
    const profile = getPhaseProfile();
    const applyModelSettings = opts.applyModelSettings !== false;
    if (applyModelSettings && opts.restoreSavedState !== false && savedState) {
      await restoreSavedState(ctx);
    }

    applyActivePhaseTools(profile?.activeTools ?? []);
    if (applyModelSettings && profile?.model) {
      await applyModelRef(profile.model, ctx, phase);
    }

    if (applyModelSettings && profile?.thinking) {
      // The config accepts every level current Pi knows, which is a superset
      // of the `ThinkingLevel` union of the pinned Pi floor (#1304). Pi clamps
      // a level the running model does not support, so handing it one this
      // build's types have not heard of yet is safe.
      pi.setThinkingLevel(profile.thinking);
    }

    updateStatus(ctx);
    updateWidget(ctx);
    await syncTodoProvider(ctx);
  };

  const enterPlanning = async (ctx: ExtensionContext): Promise<void> => {
    phase = "planning";
    framingDelivered = false;
    // An undelivered plan-mode-off notice is superseded by the planning
    // framing this entry will deliver; dropping it avoids a stale "plan
    // mode is off" landing after plan mode came back on.
    idleNoticePending = false;
    checklistItems = [];
    captureSavedState(ctx);
    await applyPhaseConfig(ctx, { restoreSavedState: false });
    persistState();
    ctx.ui.notify("Plannotator: planning mode enabled.");
    const warning = getPlanReviewAvailabilityWarning({
      hasUI: ctx.hasUI,
      hasPlanHtml: planBrowserHtmlAvailable(),
    });
    if (hasText(warning)) {
      ctx.ui.notify(warning, "warning");
    }
  };

  /**
   * The single exit sequence every idle transition shares: drop phase state,
   * hand back the tools the phase added, restore the pre-phase model/thinking
   * level, then refresh the UI and persist. Callers add their own messaging,
   * session entries, and events around it.
   */
  /**
   * Close the open plan review, if any, without delivering anything. Its
   * decision handler sees `settled` and stays silent.
   */
  const stopPendingPlanReview = (): void => {
    const review = pendingPlanReview;
    if (!review) {
      return;
    }
    pendingPlanReview = null;
    review.settled = true;
    if (review.tracked) {
      openReviews.remove(review.tracked);
    }
    try {
      // The open tab learns it was closed (draft kept) instead of offering
      // a decision nothing could deliver.
      review.session.closeKeepingDraft?.();
    } catch (error) {
      console.error(
        `Plannotator: failed to tell the plan review tab it closed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    try {
      review.session.stop();
    } catch (error) {
      console.error(
        `Plannotator: failed to close the plan review: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const returnToIdle = async (ctx: ExtensionContext): Promise<void> => {
    // Leaving plan mode abandons a plan still in review: its decision would
    // arrive in a session that is no longer planning.
    stopPendingPlanReview();
    phase = "idle";
    framingDelivered = false;
    // Every caller reaches here FROM planning or executing, so this is the
    // one place the plan-mode-off notice may be armed (#1320). Fresh idle
    // sessions never pass through returnToIdle and stay injection-free.
    idleNoticePending = true;
    checklistItems = [];
    lastSubmittedPath = null;
    approvedPlanContent = null;
    // Re-detect for the next plan: a provider that appeared (or a transient
    // write failure) should not be decided once for the whole session.
    todoProvider = undefined;
    todoProviderDisabled = false;

    releaseAddedPhaseTools();
    await restoreSavedState(ctx);
    savedState = null;
    updateStatus(ctx);
    updateWidget(ctx);
    persistState();
  };

  const exitToIdle = async (ctx: ExtensionContext): Promise<void> => {
    await returnToIdle(ctx);
    ctx.ui.notify("Plannotator: disabled. Full access restored.");
  };

  const togglePlanMode = async (ctx: ExtensionContext): Promise<void> => {
    await (phase === "idle" ? enterPlanning(ctx) : exitToIdle(ctx));
  };

  const handoffApprovedPlan = async (
    ctx: ExtensionContext,
    planFilePath: string,
    planContent: string,
    feedback?: string
  ): Promise<void> => {
    pi.appendEntry("plannotator-handoff", { planFilePath });
    await returnToIdle(ctx);
    pi.events.emit(PLANNOTATOR_PLAN_APPROVED_CHANNEL, {
      cwd: ctx.cwd,
      planFilePath,
      planContent,
      ...(hasText(feedback) ? { feedback } : {}),
    } satisfies PlannotatorPlanApprovedEvent);
    ctx.ui.notify(
      "Plannotator: approved plan handed off for external execution."
    );
  };

  // ── Commands & Shortcuts ─────────────────────────────────────────────

  pi.registerCommand("plannotator-plan-mode", {
    description: "Toggle plannotator planning mode",
    handler: async (_args, ctx) => {
      await togglePlanMode(ctx);
    },
  });

  // ── Review sessions: one launch path for the slash commands and the tool ──
  //
  // /plannotator-review, /plannotator-annotate, /plannotator-last and the
  // `plannotator` tool all go through the launch functions below: in-process
  // server, "Ask this session" bridge, decision delivered later as a followUp
  // message. Every review is recorded in `openReviews` with a `pn-` session
  // id until its decision settles, which is what the tool's list and close
  // read (only this Pi session's reviews).

  type LaunchResult =
    | { ok: true; review: PiOpenReview }
    | { ok: false; error: string };

  interface LaunchOptions {
    /**
     * Opened by the `plannotator` tool: the agent was told to wait for the
     * decision, so a gated session's bare approval is delivered as a message
     * too (a slash command's bare approval only notifies, as before).
     */
    deliverApproval?: boolean;
    /**
     * Probe each word when the whole argument string names nothing (the
     * slash commands' tolerant tier, #1182). The tool passes its target as
     * ONE argument, like the CLI's argv, so it never splits it.
     */
    tolerant?: boolean;
    /** `last` from the tool: skip the assistant message holding this tool call. */
    skipToolCallId?: string;
  }

  /**
   * Record a review that just opened and deliver its decision when it
   * settles. A review the agent closed itself (host control) delivers
   * nothing: one notification says what was kept.
   */
  const trackReview = <
    T extends { closedBy?: "agent"; unsentAnnotations?: number },
  >(
    ctx: ExtensionContext,
    origin: PiSessionIdentity,
    kind: Exclude<PiReviewKind, "plan">,
    names: {
      subject: string;
      userSubject?: string;
      target?: PlannotatorTarget;
    },
    session: BrowserDecisionSession<T>,
    errors: { send: string; session: string },
    deliver: (result: T, review: PiOpenReview) => Promise<void>
  ): PiOpenReview => {
    const review = openReviews.add({
      kind,
      ...names,
      url: session.url,
      owner: ownerOf(ctx),
      ...(session.hostControl === undefined
        ? {}
        : { hostControl: session.hostControl }),
    });
    const deliverWhenDecided = async (): Promise<void> => {
      let result: T;
      try {
        result = await session.waitForDecision();
      } catch (error) {
        openReviews.remove(review);
        reportBackgroundError(ctx, errors.session, error, origin);
        return;
      }
      openReviews.remove(review);
      try {
        if (result.closedBy === "agent") {
          safeNotify(
            ctx,
            agentClosedNotice(review, result.unsentAnnotations),
            "info",
            origin
          );
          return;
        }
        await deliver(result, review);
      } catch (error) {
        reportBackgroundError(ctx, errors.send, error, origin);
      }
    };
    void deliverWhenDecided();
    return review;
  };

  const launchCodeReview = async (
    ctx: ExtensionContext,
    args: string | string[]
  ): Promise<LaunchResult> => {
    if (!reviewBrowserHtmlAvailable()) {
      return {
        ok: false,
        error:
          "Code review UI not available. Run 'bun run build' in the pi-extension directory.",
      };
    }

    currentPiSession.update(ctx);
    const origin = getPiSessionIdentity(ctx);

    try {
      const {
        formatIgnoredReviewWords,
        parseReviewArgs,
        resolveReviewTarget,
        withReviewDirectory,
      } = await import("./generated/review-args.ts");
      const reviewArgs = parseReviewArgs(args);
      // Argument-shape failures refuse to start a session (same contract
      // as the CLI's exit 1), surfaced through Pi's notifier.
      if (reviewArgs.errors.length > 0) {
        return {
          ok: false,
          error: `Plannotator: ${reviewArgs.errors.join("; ")}`,
        };
      }
      const reviewTarget = resolveReviewTarget(reviewArgs, ctx.cwd);
      const ignoredNotice = formatIgnoredReviewWords(reviewTarget);
      if (hasText(ignoredNotice)) {
        ctx.ui.notify(`Plannotator: ${ignoredNotice}`, "info");
      }
      const session = await startCodeReview(ctx, {
        sessionBridge: sessionBridgeFor(ctx, origin),
        cwd: reviewTarget.directory,
        includeReviewDirectory: hasText(reviewTarget.directory),
        prUrl: reviewArgs.prUrl,
        patchFile: reviewArgs.patchFile,
        vcsType: reviewArgs.vcsType,
        useLocal: reviewArgs.useLocal,
        // --base / --diff-type: session-only open state from user flags.
        // openStateFromFlags turns on strict validation (provider
        // matrix, base probe) and the explicit/pinned server bits;
        // programmatic callers omit it and keep the legacy
        // forward-and-let-it-upgrade behavior.
        defaultBranch: reviewArgs.base,
        diffType: reviewArgs.diffType,
        openStateFromFlags:
          reviewArgs.base !== undefined || reviewArgs.diffType !== undefined,
        // `--no-git-remote-check` (#1553): session-only, and only ever a
        // disable — undefined leaves the env var / config deciding.
        gitRemoteCheck: reviewArgs.gitRemoteCheck,
      });
      ctx.ui.notify(
        sessionOpenedMessage("Code review opened", session.url),
        "info"
      );
      const subject = hasText(reviewArgs.patchFile)
        ? `patch ${path.basename(reviewArgs.patchFile)}`
        : reviewSubject(reviewArgs.prUrl, reviewTarget.directory);
      // What was reviewed, in full: the PR URL, the patch file or the directory.
      const target =
        reviewArgs.prUrl ??
        (hasText(reviewArgs.patchFile) && reviewArgs.patchFile !== "-"
          ? path.resolve(ctx.cwd, reviewArgs.patchFile)
          : undefined) ??
        (hasText(reviewArgs.patchFile)
          ? undefined
          : path.resolve(reviewTarget.directory ?? ctx.cwd));
      const errors = {
        send: "Plannotator code review feedback could not be sent",
        session: "Plannotator code review session failed",
      };
      const review = trackReview(
        ctx,
        origin,
        "review",
        { subject, ...(hasText(target) ? { target } : {}) },
        session,
        errors,
        async (result, tracked) => {
          // The server names what the decision is about NOW: an in-place PR
          // switch or a worktree diff moves it from what was opened.
          if (hasText(result.target)) {
            tracked.subject = plannotatorDecisionSubject(
              tracked.subject,
              tracked.target,
              result.target
            );
            tracked.target = result.target;
          }
          if (hasText(result.feedback)) {
            result.feedback = withReviewDirectory(
              result.feedback,
              result.reviewDirectory
            );
          }
          const outcome = classifyReviewOutcome(result);
          if (outcome.kind === "closed") {
            safeNotify(ctx, "Code review session closed.", "info", origin);
            return;
          }
          if (outcome.kind === "approved") {
            // PR5 delivery (spec §6.4, consumer #4): bare approvals send
            // the approved prompt alone; approvals carrying reviewer notes
            // send the approved-with-notes framing (non-blocking guidance).
            const { composeReviewApprovedMessage } =
              await loadPlannotatorPrompts();
            const label = hasText(result.feedback)
              ? `Approved with notes${commentCountSuffix(result.annotations)}`
              : "Approved";
            sendUserMessageWithCurrentSessionFallback(
              pi,
              withDecisionHeading(
                tracked,
                label,
                composeReviewApprovedMessage(
                  "pi",
                  result.feedback,
                  loadConfig()
                )
              ),
              { deliverAs: "followUp" },
              errors.send,
              origin
            );
            return;
          }
          if (outcome.kind === "no-feedback") {
            safeNotify(
              ctx,
              "Code review closed (no feedback).",
              "info",
              origin
            );
            return;
          }
          // The verification-only suffix goes on everything the reviewer
          // sent; only the platform status post, which the review server
          // marks, goes through verbatim (see classifyReviewOutcome).
          let reviewFeedback = result.feedback ?? "";
          if (outcome.appendDeniedSuffix) {
            const { getReviewDeniedSuffix } = await loadPlannotatorPrompts();
            reviewFeedback += getReviewDeniedSuffix("pi", loadConfig());
          }
          const label =
            result.platform === true
              ? PLANNOTATOR_OUTCOME_REVIEW_POSTED
              : `Changes requested${commentCountSuffix(result.annotations)}`;
          sendUserMessageWithCurrentSessionFallback(
            pi,
            withDecisionHeading(tracked, label, reviewFeedback),
            { deliverAs: "followUp" },
            errors.send,
            origin
          );
        }
      );
      return { ok: true, review };
    } catch (error) {
      return {
        ok: false,
        error: `Failed to start code review UI: ${getStartupErrorMessage(error)}`,
      };
    }
  };

  const launchAnnotate = async (
    ctx: ExtensionContext,
    request: AnnotateRequest,
    options: LaunchOptions = {}
  ): Promise<LaunchResult> => {
    // Same flag-conflict-first ordering as the Bun CLI.
    if (request.app && request.static) {
      return { ok: false, error: "--app and --static are mutually exclusive" };
    }
    if (!request.filePath) {
      return {
        ok: false,
        error:
          "Usage: /plannotator-annotate <file.md | file.txt | file.html | https://... | folder/> [--markdown] [--no-jina] [--app] [--static] [--gate] [--json]",
      };
    }

    const modules = await loadAnnotateCommandModules();
    const annotateTarget = selectAnnotateTarget(
      modules,
      request,
      ctx.cwd,
      options.tolerant !== false
    );
    if (!annotateTarget.ok) {
      return annotateTarget;
    }
    if (!planBrowserHtmlAvailable()) {
      return {
        ok: false,
        error:
          "Annotation UI not available. Run 'bun run build' in the pi-extension directory.",
      };
    }

    const source = await loadAnnotateSource(
      modules,
      ctx,
      annotateTarget,
      request
    );
    if (!source.ok) {
      return source;
    }
    const { absolutePath, folderPath, rawHtml } = source;
    const { bundleFiles } = annotateTarget;

    currentPiSession.update(ctx);
    const origin = getPiSessionIdentity(ctx);

    try {
      const session = await startAnnotation(
        ctx,
        absolutePath,
        source.markdown,
        source.mode ?? "annotate",
        folderPath,
        source.sourceInfo,
        source.sourceConverted === true,
        request.gate,
        rawHtml,
        hasText(rawHtml),
        request.renderMarkdown,
        undefined,
        source.liveTargetUrl,
        sessionBridgeFor(ctx, origin),
        bundleFiles
      );
      ctx.ui.notify(
        sessionOpenedMessage("Annotation opened", session.url),
        "info"
      );
      const errors = {
        send: "Plannotator annotation feedback could not be sent",
        session: "Plannotator annotation session failed",
      };
      const bundlePaths = bundleFiles?.map((file) => file.path);
      const subject = bundlePaths
        ? plannotatorBundleSubject(bundlePaths)
        : annotateSubject(absolutePath);
      // What is annotated, in full: the bundle's files, the folder, the file or the URL.
      const target = bundlePaths ?? folderPath ?? absolutePath;
      const review = trackReview(
        ctx,
        origin,
        "annotate",
        { subject, target },
        session,
        errors,
        async (result, tracked) => {
          const outcome = classifyAnnotateOutcome(result);
          if (outcome.notification === "closed") {
            safeNotify(ctx, "Annotation session closed.", "info", origin);
            return;
          }
          if (!hasText(outcome.feedback)) {
            if (outcome.notification === "approved") {
              if (options.deliverApproval === true) {
                const { getAnnotateApprovedPrompt } =
                  await loadPlannotatorPrompts();
                sendUserMessageWithCurrentSessionFallback(
                  pi,
                  withDecisionHeading(
                    tracked,
                    "Approved",
                    getAnnotateApprovedPrompt("pi", loadConfig())
                  ),
                  { deliverAs: "followUp" },
                  errors.send,
                  origin
                );
              }
              safeNotify(ctx, "Annotation approved.", "info", origin);
              return;
            }
            safeNotify(ctx, "Annotation closed (no feedback).", "info", origin);
            return;
          }
          const {
            getAnnotateApprovedWithNotesPrompt,
            getAnnotateFileFeedbackPrompt,
          } = await loadPlannotatorPrompts();
          // A bundle names every file of the review, in order.
          const fileHeader = annotateFileHeader(
            bundlePaths !== undefined,
            folderPath !== undefined
          );
          const targetText = bundlePaths
            ? modules.annotateBundleTargetText(bundlePaths)
            : absolutePath;
          const context = `${fileHeader}: ${targetText}`;
          const prompt =
            outcome.promptKind === "approved-with-notes"
              ? getAnnotateApprovedWithNotesPrompt("pi", loadConfig(), {
                  context,
                  feedback: outcome.feedback,
                })
              : getAnnotateFileFeedbackPrompt("pi", loadConfig(), {
                  fileHeader,
                  filePath: targetText,
                  feedback: outcome.feedback,
                });
          const label = `${outcome.promptKind === "approved-with-notes" ? "Approved with notes" : "Feedback"}${commentCountSuffix(result.annotations)}`;
          sendUserMessageWithCurrentSessionFallback(
            pi,
            withDecisionHeading(tracked, label, prompt),
            { deliverAs: "followUp" },
            errors.send,
            origin
          );
          if (outcome.notification === "approved") {
            safeNotify(ctx, "Annotation approved.", "info", origin);
          }
        }
      );
      return { ok: true, review };
    } catch (error) {
      return {
        ok: false,
        error: `Failed to start annotation UI: ${getStartupErrorMessage(error)}`,
      };
    }
  };

  const launchLastMessage = async (
    ctx: ExtensionContext,
    gate: boolean,
    options: LaunchOptions = {}
  ): Promise<LaunchResult> => {
    if (!planBrowserHtmlAvailable()) {
      return {
        ok: false,
        error:
          "Annotation UI not available. Run 'bun run build' in the pi-extension directory.",
      };
    }

    currentPiSession.update(ctx);
    const origin = getPiSessionIdentity(ctx);

    // From the tool: the assistant message calling it is already saved and
    // is the newest; it is not the answer the user wants to annotate.
    const { skipToolCallId } = options;
    const skip = hasText(skipToolCallId)
      ? (entry: { message?: unknown }) =>
          isAssistantEntryForToolCall(entry, skipToolCallId)
      : undefined;
    const snapshot = getLastAssistantMessageSnapshot(ctx, skip);
    if (!snapshot) {
      return { ok: false, error: "No assistant message found in session." };
    }

    const recent = getRecentAssistantMessages(ctx, 25, skip);
    const pickerMessages = recent.length > 1 ? recent : undefined;

    ctx.ui.notify("Opening annotation UI for last message...", "info");

    try {
      const session = await startLastMessageAnnotation(
        ctx,
        snapshot.text,
        gate,
        pickerMessages,
        sessionBridgeFor(ctx, origin)
      );
      ctx.ui.notify(
        sessionOpenedMessage("Last-message annotation opened", session.url),
        "info"
      );
      const errors = {
        send: "Plannotator message annotation feedback could not be sent",
        session: "Plannotator message annotation session failed",
      };
      const names = {
        subject: lastMessageSubject(recent.length),
        userSubject: lastMessageUserSubject(recent.length),
      };
      const review = trackReview(
        ctx,
        origin,
        "last",
        names,
        session,
        errors,
        async (result, tracked) => {
          const outcome = classifyAnnotateOutcome(result);
          if (outcome.notification === "closed") {
            safeNotify(ctx, "Annotation session closed.", "info", origin);
            return;
          }
          if (!hasText(outcome.feedback)) {
            if (outcome.notification === "approved") {
              if (options.deliverApproval === true) {
                const { getAnnotateApprovedPrompt } =
                  await loadPlannotatorPrompts();
                sendUserMessageWithCurrentSessionFallback(
                  pi,
                  withDecisionHeading(
                    tracked,
                    "Approved",
                    getAnnotateApprovedPrompt("pi", loadConfig())
                  ),
                  { deliverAs: "followUp" },
                  errors.send,
                  origin
                );
              }
              safeNotify(ctx, "Message approved.", "info", origin);
              return;
            }
            safeNotify(ctx, "Annotation closed (no feedback).", "info", origin);
            return;
          }
          // Picker may have changed which message the feedback targets; if so,
          // look that one up in the current branch so the anchor quote matches.
          const target =
            hasText(result.selectedMessageId) &&
            result.selectedMessageId !== snapshot.entryId
              ? (findAssistantMessageByEntryId(ctx, result.selectedMessageId) ??
                snapshot)
              : snapshot;
          const feedback =
            result.feedbackScope !== "messages" &&
            shouldAnchorLastMessageFeedback(ctx, target.entryId, origin)
              ? anchorMessageFeedback(outcome.feedback, target.text)
              : outcome.feedback;
          const {
            getAnnotateApprovedWithNotesPrompt,
            getAnnotateMessageFeedbackPrompt,
          } = await loadPlannotatorPrompts();
          const prompt =
            outcome.promptKind === "approved-with-notes"
              ? getAnnotateApprovedWithNotesPrompt("pi", loadConfig(), {
                  feedback,
                })
              : getAnnotateMessageFeedbackPrompt("pi", loadConfig(), {
                  feedback,
                });
          const label = `${outcome.promptKind === "approved-with-notes" ? "Approved with notes" : "Feedback"}${commentCountSuffix(result.annotations)}`;
          sendUserMessageWithCurrentSessionFallback(
            pi,
            withDecisionHeading(tracked, label, prompt),
            { deliverAs: "followUp" },
            errors.send,
            origin
          );
          if (outcome.notification === "approved") {
            safeNotify(ctx, "Message approved.", "info", origin);
          }
        }
      );
      return { ok: true, review };
    } catch (error) {
      return {
        ok: false,
        error: `Failed to start annotation UI: ${getStartupErrorMessage(error)}`,
      };
    }
  };

  pi.registerCommand("plannotator-review", {
    description:
      "Open interactive code review for current changes, a directory, or a PR URL; pass --git or --gitbutler to force that provider, --base <ref> / --diff-type <type> to pin the session's opening diff",
    handler: async (args, ctx) => {
      const launched = await launchCodeReview(ctx, args ?? "");
      if (!launched.ok) {
        ctx.ui.notify(launched.error, "error");
      }
    },
  });

  pi.registerCommand("plannotator-annotate", {
    description:
      "Open a file, several files, a URL or a folder in the annotation UI",
    handler: async (args, ctx) => {
      const { parseAnnotateArgs } =
        await import("./generated/annotate-args.ts");
      // Split known annotate flags from the path. --json is silently
      // accepted (Pi writes back via sendUserMessage, not stdout).
      // `rawFilePath` keeps any leading `@` for the literal-@ fallback
      // (scoped-package-style names). liveFlags: Pi supports live app
      // sessions, so --app / --static are recognized here.
      const parsed = parseAnnotateArgs(args ?? "", { liveFlags: true });
      const launched = await launchAnnotate(ctx, parsed);
      if (!launched.ok) {
        ctx.ui.notify(launched.error, "error");
      }
    },
  });

  pi.registerCommand("plannotator-last", {
    description: "Annotate the last assistant message",
    handler: async (args, ctx) => {
      // Support --gate on /plannotator-last for the Stop-hook review gate.
      const { parseAnnotateArgs } =
        await import("./generated/annotate-args.ts");
      const { gate } = parseAnnotateArgs(args ?? "");
      const launched = await launchLastMessage(ctx, gate);
      if (!launched.ok) {
        ctx.ui.notify(launched.error, "error");
      }
    },
  });

  // ── The `plannotator` agent tool ─────────────────────────────────────
  //
  // The shared contract (packages/shared/plannotator-tool.ts): name,
  // description, schema, validation, argument mapping and result text all
  // come from it, never a copy. Opening returns at once (terminate: the
  // turn ends) and the decision arrives later as a followUp message, the
  // same launch the slash commands use.
  //
  // Registered only when the switch is on (PLANNOTATOR_AGENT_TOOL /
  // `agentTool`, read once here: Pi builds a new extension instance for every
  // session and /reload, so a change applies to the next one and never moves
  // the tool list of a running session). It does not activate itself on
  // registration (`defaultActive: false`, honored by Pi 0.99+); session_start
  // activates it once, and only when the session has an interactive UI,
  // since a print/JSON run cannot receive the decision later.

  if (agentToolEnabled) {
    pi.registerTool({
      name: PLANNOTATOR_TOOL_NAME,
      label: "Plannotator",
      description: PLANNOTATOR_TOOL_DESCRIPTION,
      // The shared JSON Schema as is: Pi validates plain JSON Schema tool
      // parameters (no TypeBox Kind needed) since 0.79.1, the peer floor.
      parameters: PLANNOTATOR_TOOL_INPUT_SCHEMA,
      // "Edit the file, then open it" in one assistant message must open the
      // edited file: sequential makes Pi run the batch in order (#1622).
      executionMode: "sequential",
      // Not a literal key: Pi before 0.99 does not declare it (and ignores it).
      ...NOT_ACTIVE_ON_REGISTRATION,

      async execute(toolCallId, params, signal, _onUpdate, ctx) {
        const text = await runPlannotatorTool(params, ctx, signal, toolCallId);
        return {
          content: [{ type: "text", text: text.text }],
          details: text.details,
          ...(text.terminate === true ? { terminate: true } : {}),
        };
      },
    });
  }

  /**
   * One fixed port (remote mode, or a single PLANNOTATOR_PORT): a second
   * server would silently stop the open review to take its port. Refuse
   * and name the open one instead.
   */
  const refuseBusyPort = (owner: string | undefined): void => {
    const { ports } = getServerPorts();
    if (ports.length !== 1 || ports[0] === 0) {
      return;
    }
    const open = openReviews.openAll();
    const busy = open.find((review) => review.owner === owner) ?? open[0];
    if (busy) {
      throw new Error(fixedPortBusyText(busy, busy.owner === owner));
    }
  };

  const launchToolAnnotate = async (
    call: PlannotatorToolInput,
    ctx: ExtensionContext,
    gate: boolean
  ): Promise<LaunchResult> => {
    // A list of files is ONE review of all of them (a bundle), in order.
    const targets = Array.isArray(call.target) ? call.target : undefined;
    const target = Array.isArray(call.target) ? call.target[0] : call.target;
    if (!hasText(target)) {
      throw new Error("Plannotator did not open: missing target.");
    }
    const { stripAtPrefix } = await import("./generated/at-reference.ts");
    return await launchAnnotate(
      ctx,
      {
        ...(targets ? { targets } : {}),
        filePath: stripAtPrefix(target),
        rawFilePath: target,
        gate,
        renderHtml: false,
        renderMarkdown: call.options?.markdown === true,
        noJina: false,
        app: false,
        static: false,
      },
      { deliverApproval: gate, tolerant: false }
    );
  };

  /**
   * One `plannotator` tool call. Throws (an error result for the model) for a
   * bad call, a review that could not open, or a close that did not happen.
   */
  const runPlannotatorTool = async (
    params: unknown,
    ctx: ExtensionContext,
    signal: AbortSignal | undefined,
    toolCallId: string
  ): Promise<{
    text: string;
    details: Record<string, unknown>;
    terminate?: boolean;
  }> => {
    const parsed = parsePlannotatorToolInput(params);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const call = parsed.input;
    const owner = ownerOf(ctx);
    if (call.action === "list") {
      return {
        text: openReviews.listText(owner),
        details: { action: "list" },
      };
    }
    if (call.action === "close") {
      const closed = openReviews.close(owner, required(call.session));
      if (!closed.ok) {
        throw new Error(closed.text);
      }
      return { text: closed.text, details: { action: "close" } };
    }
    if (!ctx.hasUI) {
      throw new Error(
        "Plannotator did not open: this Pi session has no interactive UI (print or JSON mode), so nothing could deliver the reviewer's decision later. Ask the user to run it from an interactive Pi session."
      );
    }
    if (signal?.aborted === true) {
      throw new Error("Plannotator did not open: the call was cancelled.");
    }
    refuseBusyPort(owner);

    const gate = call.gate === true;
    let launched: LaunchResult;
    if (call.action === "review") {
      launched = await launchCodeReview(ctx, plannotatorToolArgs(call));
    } else if (call.action === "last") {
      launched = await launchLastMessage(ctx, false, {
        skipToolCallId: toolCallId,
      });
    } else {
      launched = await launchToolAnnotate(call, ctx, gate);
    }
    if (!launched.ok) {
      throw new Error(`Plannotator did not open: ${launched.error}`);
    }
    const { review } = launched;
    return {
      text: plannotatorToolOpenedText(
        review.subject,
        review.url,
        gate,
        review.id,
        review.target
      ),
      details: { action: call.action, session: review.id, url: review.url },
      terminate: true,
    };
  };

  pi.registerShortcut(Key.ctrlAlt("p"), {
    description: "Toggle plannotator",
    handler: async (ctx) => {
      await togglePlanMode(ctx);
    },
  });

  // ── Plan execution tools ────────────────────────────────────────────

  pi.registerTool({
    name: PLAN_MARK_DONE_TOOL,
    label: "Mark Plan Step Done",
    description:
      "Mark one approved-plan checklist step complete. Call this immediately after finishing each step and before starting the next one.",
    parameters: Type.Object({
      step: Type.Number({
        description: "One-based number of the completed plan checklist step.",
        multipleOf: 1,
      }),
    }),

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (phase !== "executing") {
        return {
          content: [
            { type: "text", text: "Error: No approved plan is executing." },
          ],
          details: { completed: false },
        };
      }

      const { step } = params;
      if (
        typeof step !== "number" ||
        !Number.isInteger(step) ||
        !(await markStepDone(step, ctx))
      ) {
        return {
          content: [
            {
              type: "text",
              text: `Error: Plan checklist step ${String(step)} does not exist.`,
            },
          ],
          details: { completed: false },
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Plan checklist step ${step} marked complete.`,
          },
        ],
        details: { completed: true, step },
      };
    },
  });

  // ── plannotator_submit_plan Tool ────────────────────────────────────

  pi.registerTool({
    name: PLAN_SUBMIT_TOOL,
    label: "Submit Plan",
    // Pi runs one assistant message's tool calls in parallel by default, and
    // its write/edit tools apply changes through an async per-file mutation
    // queue, while this tool reads the plan file synchronously as soon as it
    // starts. An "edit plan + submit plan" batch could therefore review (and
    // save to history) the pre-edit plan. A sequential tool makes pi run the
    // WHOLE batch one call at a time, in order, so the edit lands first
    // (#1622). Supported by every pi in our peer range (>= 0.79.1).
    executionMode: "sequential",
    description:
      "Submit your Plannotator plan for user review. " +
      "Call this only while Plannotator planning mode is active, after writing your plan as a markdown file anywhere inside the working directory. " +
      "Pass the path to the plan file (e.g. PLAN.md or plans/auth.md). " +
      "The user reviews the plan in a visual browser UI and can approve, deny with feedback, or annotate it. " +
      "This tool returns as soon as the review is open; the decision arrives later as a new message, so end your turn and wait for it, and do not implement before approval. " +
      "If you revise the plan while the review is open, call this again with the same path to update the open review. " +
      "If denied, edit the same file in place, then call this again with the same path.",
    parameters: Type.Object({
      filePath: Type.String({
        description:
          "Path to the markdown plan file, relative to the working directory. Must end in .md or .mdx and resolve inside cwd.",
      }),
    }),

    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) =>
      await submitPlan(params.filePath, ctx),
  });

  /** Non-interactive or no HTML: approve without a review. */
  const autoApprovePlan = async (
    ctx: ExtensionContext,
    inputPath: string,
    planContent: string
  ): Promise<PlanToolResult> => {
    if (resolveExecutionMode(plannotatorConfig) === "external") {
      await handoffApprovedPlan(ctx, inputPath, planContent);
      return {
        content: [
          {
            type: "text",
            text: "Plan approved and handed off for external execution.",
          },
        ],
        details: { approved: true, handedOff: true },
        terminate: true,
      };
    }

    approvedPlanContent = null;
    phase = "executing";
    framingDelivered = false;
    await applyPhaseConfig(ctx, { restoreSavedState: true });
    pi.appendEntry("plannotator-execute", { lastSubmittedPath });
    persistState();
    justApprovedPlan = true;
    const { getPlanAutoApprovedPrompt } = await loadPlannotatorPrompts();
    return {
      content: [
        {
          type: "text",
          text: getPlanAutoApprovedPrompt("pi", loadConfig()),
        },
      ],
      details: { approved: true },
      terminate: true,
    };
  };

  /**
   * Push a revision into the plan review that is already open, instead of
   * opening a second one. The tab keeps the reviewer's comments and shows the
   * version diff. Null: open a new review.
   */
  const reviseOpenPlan = (
    ctx: ExtensionContext,
    open: PendingPlanReview,
    inputPath: string,
    planContent: string
  ): PlanToolResult | null => {
    let revision: ReturnType<PlanReviewBrowserSession["updatePlan"]> = null;
    let updateFailed = false;
    try {
      revision = open.session.updatePlan(planContent);
    } catch (error) {
      updateFailed = true;
      console.error(
        `Plannotator: could not update the open plan review: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (revision) {
      open.filePath = inputPath;
      open.planContent = planContent;
      if (open.tracked && !revision.unchanged) {
        open.tracked.subject = planSubject(revision.version);
      }
      if (revision.unchanged) {
        return {
          content: [
            {
              type: "text",
              text: `${inputPath} is unchanged from the plan already open for review. Do not start implementing: end your turn now and wait for the reviewer's decision, which arrives as a new message in this session.`,
            },
          ],
          details: { approved: false, pending: true, unchanged: true },
          terminate: true,
        };
      }
      safeNotify(
        ctx,
        `Plannotator: revised plan sent to the open review (version ${revision.version}).`
      );
      return {
        content: [
          {
            type: "text",
            text: planSubmittedForReviewText(inputPath, revision.version, true),
          },
        ],
        details: {
          approved: false,
          pending: true,
          revised: true,
          version: revision.version,
        },
        terminate: true,
      };
    }
    // The reviewer decided on the version on screen while this revision
    // was being written: that decision is being recorded and is on its
    // way. Opening a fresh review here would stop the old one and drop
    // the decision (a deny's feedback would be lost), so wait for it.
    if (!updateFailed && !open.settled) {
      return {
        content: [
          {
            type: "text",
            text: `The reviewer has just decided on the version of the plan that was open for review, so this revision was not sent. Do not start implementing: end your turn now and wait for the reviewer's decision, which arrives as a new message in this session. If it asks for changes, call ${PLAN_SUBMIT_TOOL} again afterwards.`,
          },
        ],
        details: { approved: false, pending: true, decisionInFlight: true },
        terminate: true,
      };
    }
    return null;
  };

  const trackPlanReview = (
    ctx: ExtensionContext,
    session: PlanReviewBrowserSession,
    inputPath: string,
    planContent: string
  ): PendingPlanReview => {
    const review: PendingPlanReview = {
      session,
      filePath: inputPath,
      planContent,
      settled: false,
    };
    // A previous review that is somehow still tracked loses to the new one.
    if (pendingPlanReview && pendingPlanReview !== review) {
      stopPendingPlanReview();
    }
    pendingPlanReview = review;
    // The history version the server saved this plan as: pushing the SAME
    // text is a no-op that reports it (updatePlan's unchanged branch).
    let planVersion: number | undefined;
    try {
      planVersion = session.updatePlan?.(planContent)?.version;
    } catch {
      planVersion = undefined;
    }
    review.tracked = openReviews.add({
      kind: "plan",
      subject: planSubject(planVersion),
      target: path.resolve(ctx.cwd, inputPath),
      url: session.url,
      owner: ownerOf(ctx),
      ...(session.hostControl === undefined
        ? {}
        : { hostControl: session.hostControl }),
    });
    persistState();
    return review;
  };

  const settlePlanReview = (review: PendingPlanReview): boolean => {
    if (review.tracked) {
      openReviews.remove(review.tracked);
    }
    const wasSettled = review.settled;
    review.settled = true;
    if (!wasSettled && pendingPlanReview === review) {
      pendingPlanReview = null;
    }
    return wasSettled;
  };

  /** Wait for the reviewer, then hand their decision to the session. */
  const deliverPlanDecisionWhenMade = async (
    ctx: ExtensionContext,
    review: PendingPlanReview,
    origin: PiSessionIdentity
  ): Promise<void> => {
    let delivering = false;
    try {
      const result = await review.session.waitForDecision();
      // Stopped on purpose (plan mode left, session replaced): silent.
      if (settlePlanReview(review)) {
        return;
      }
      delivering = true;
      await deliverPlanDecision(ctx, review, result);
    } catch (error) {
      if (delivering || settlePlanReview(review)) {
        return;
      }
      if (isBrowserSessionStoppedError(error)) {
        safeNotify(
          ctx,
          "Plan review session was closed before a decision. Ask the agent to resubmit the plan to reopen it.",
          "info",
          origin
        );
        return;
      }
      reportBackgroundError(
        ctx,
        "Plannotator plan review failed",
        error,
        origin
      );
    }
  };

  const submitPlan = async (
    requestedPath: string | undefined,
    ctx: ExtensionContext
  ): Promise<PlanToolResult> => {
    // Guard: must be in planning phase
    if (phase !== "planning") {
      return planToolResult(
        "Error: Not in plan mode. Use /plannotator-plan-mode to enter planning mode first.",
        { approved: false }
      );
    }
    const submitted = readSubmittedPlan(requestedPath, ctx.cwd);
    if (!submitted.ok) {
      return planToolResult(submitted.error, { approved: false });
    }
    const { inputPath, planContent } = submitted;

    lastSubmittedPath = inputPath;
    checklistItems = parseChecklist(planContent);

    if (!ctx.hasUI || !planBrowserHtmlAvailable()) {
      return await autoApprovePlan(ctx, inputPath, planContent);
    }

    const open = pendingPlanReview;
    if (open && !open.settled) {
      const revised = reviseOpenPlan(ctx, open, inputPath, planContent);
      if (revised) {
        return revised;
      }
    }

    currentPiSession.update(ctx);
    const origin = getPiSessionIdentity(ctx);
    let session: PlanReviewBrowserSession;
    const planSessionBridge = sessionBridgeFor(ctx, origin);
    try {
      session = await startPlanReview(ctx, planContent, undefined, {
        ...(planSessionBridge === undefined
          ? {}
          : { sessionBridge: planSessionBridge }),
        planRevisions: true,
      });
    } catch (error) {
      const message = `Failed to start plan review UI: ${getStartupErrorMessage(error)}`;
      ctx.ui.notify(message, "error");
      return planToolResult(message, { approved: false });
    }

    // Planning ended while this review was starting (an earlier review's
    // approval settling during the await, or plan mode turned off): this
    // review would be an orphan whose decision nobody delivers.
    if (!isPlanning()) {
      closeOrphanedPlanReview(session);
      return planToolResult(
        "Planning ended while this review was opening (the plan was approved, or plan mode was turned off), so no review was opened. Follow the latest message in this session.",
        { approved: false },
        true
      );
    }

    const review = trackPlanReview(ctx, session, inputPath, planContent);
    void deliverPlanDecisionWhenMade(ctx, review, origin);

    safeNotify(
      ctx,
      sessionOpenedMessage("Plannotator: plan review opened", session.url),
      "info",
      origin
    );
    return planToolResult(
      planSubmittedForReviewText(inputPath, undefined, false),
      { approved: false, pending: true, reviewId: session.reviewId },
      true
    );
  };

  /**
   * Deliver a plan decision that arrived after `plannotator_submit_plan`
   * returned. The message starts a turn when the agent is idle and waits
   * behind the current turn otherwise, the same delivery review and annotate
   * feedback use. Approval switches to the executing phase first, so the
   * turn it starts gets the executing framing and tools.
   */
  const deliverPlanDecision = async (
    ctx: ExtensionContext,
    review: PendingPlanReview,
    result: PlanReviewDecision
  ): Promise<void> => {
    // The decision belongs to this session's planning phase. A replaced or
    // torn-down session, or one that left plan mode, gets nothing.
    if (!sessionAlive || !isCtxAlive(ctx) || phase !== "planning") {
      return;
    }
    const inputPath = review.filePath;
    // The text the reviewer decided on: the server names it, the open
    // review's own copy is the fallback (the same text after any push).
    const planContent = result.plan ?? review.planContent;

    const send = (text: string) => {
      try {
        pi.sendUserMessage(text, { deliverAs: "followUp" });
      } catch (error) {
        reportBackgroundError(
          ctx,
          "Plannotator could not deliver the plan decision",
          error
        );
      }
    };

    if (result.approved) {
      if (resolveExecutionMode(plannotatorConfig) === "external") {
        await handoffApprovedPlan(ctx, inputPath, planContent, result.feedback);
        // Recorded in the transcript without starting a turn: the plan runs elsewhere.
        pi.sendMessage(
          {
            customType: "plannotator-handoff",
            content: "Plan approved and handed off for external execution.",
            display: true,
            details: { planFilePath: inputPath },
          },
          { triggerTurn: false }
        );
        return;
      }

      lastSubmittedPath = inputPath;
      approvedPlanContent = planContent;
      checklistItems = parseChecklist(planContent);
      // Edits made to the file after the reviewer's version was submitted
      // were never reviewed; the message says so and execution ignores them.
      let fileDiffers = true;
      try {
        fileDiffers =
          readFileSync(path.resolve(ctx.cwd, inputPath), "utf-8") !==
          planContent;
      } catch {
        fileDiffers = true;
      }
      phase = "executing";
      framingDelivered = false;
      await applyPhaseConfig(ctx, { restoreSavedState: true });
      pi.appendEntry("plannotator-execute", {
        lastSubmittedPath,
        approvedPlan: planContent,
      });
      persistState();

      // Keep this aligned with the executing-phase framing delivered on the
      // same turn: the tool is the primary mechanism, markers the fallback.
      const doneMsg =
        checklistItems.length > 0
          ? `Call ${PLAN_MARK_DONE_TOOL} immediately after each completed step and before the next step. [DONE:n] markers remain a fallback for interrupted executions.`
          : "";
      const { getPlanApprovedPrompt, getPlanApprovedWithNotesPrompt } =
        await loadPlannotatorPrompts();
      const approvedPrompt = hasText(result.feedback)
        ? getPlanApprovedWithNotesPrompt("pi", loadConfig(), {
            planFilePath: inputPath,
            doneMsg,
            feedback: result.feedback,
          })
        : getPlanApprovedPrompt("pi", loadConfig(), {
            planFilePath: inputPath,
            doneMsg,
          });
      send(
        `${approvedPrompt}\n\n${approvedPlanSection(inputPath, planContent, fileDiffers)}`
      );
      safeNotify(ctx, "Plannotator: plan approved.");
      return;
    }

    // Denied, or only questions answered: stay in planning and ask for a revision.
    persistState();
    const feedbackText = hasText(result.feedback)
      ? result.feedback
      : "Plan rejected. Please revise.";
    const { buildPlanFileRule, composePlanDeniedMessage, getPlanToolName } =
      await loadPlannotatorPrompts();
    send(
      composePlanDeniedMessage(
        "pi",
        loadConfig(),
        {
          toolName: getPlanToolName("pi"),
          planFileRule: buildPlanFileRule(getPlanToolName("pi"), inputPath),
          feedback: feedbackText,
        },
        ...(result.answersOnly === undefined
          ? []
          : [{ answersOnly: result.answersOnly }])
      )
    );
  };

  // ── Event Handlers ───────────────────────────────────────────────────

  // Gate writes during planning — only markdown files inside cwd.
  pi.on("tool_call", (event, ctx): ToolCallEventResult | undefined => {
    if (phase !== "planning") {
      return undefined;
    }
    if (event.toolName !== "write" && event.toolName !== "edit") {
      return undefined;
    }

    const inputPath = String(
      "path" in event.input ? event.input.path : undefined
    );
    if (isPlannotatorSubmitDevicePath(inputPath)) {
      return undefined;
    }
    if (!isPlanWritePathAllowed(inputPath, ctx.cwd)) {
      const verb = event.toolName === "write" ? "writes" : "edits";
      return {
        block: true,
        reason: `Plannotator: during planning, ${verb} are limited to markdown files (.md, .mdx) inside the working directory. Blocked: ${inputPath}`,
      };
    }
    return undefined;
  });

  /** The todo snapshot for this prompt: null outside execution, or with nothing left. */
  const executingTodos = (cwd: string) => {
    // An approved snapshot is the plan: point at it, not at the file, which
    // may hold edits the reviewer never saw.
    const planRef =
      hasText(lastSubmittedPath) && approvedPlanContent !== null
        ? `the approved plan in the approval message (${lastSubmittedPath} as the reviewer approved it)`
        : (lastSubmittedPath ?? "your plan file");

    if (
      phase === "executing" &&
      hasText(lastSubmittedPath) &&
      approvedPlanContent === null
    ) {
      // Re-read from disk each turn to stay current (auto-approved plans
      // only: an approved snapshot is the plan, the file is not re-read)
      const fullPath = path.resolve(cwd, lastSubmittedPath);
      try {
        const planContent = readFileSync(fullPath, "utf-8");
        checklistItems = parseChecklist(planContent);
      } catch {
        // File deleted during execution — degrade gracefully
      }
    }

    const todoStats =
      phase === "executing"
        ? formatTodoList(checklistItems)
        : formatTodoList([]);
    // The closing line restates the completion-marker convention so the
    // protocol survives even when compaction has swallowed the framing and
    // re-delivery has not happened yet.
    const todoStatus =
      phase === "executing" && todoStats.remainingCount > 0
        ? `[PLANNOTATOR - EXECUTING PLAN]
Todo status for ${planRef}: ${todoStats.completedCount}/${todoStats.totalCount} steps complete.

Remaining steps:
${todoStats.todoList}

Call ${PLAN_MARK_DONE_TOOL} immediately after each completed step and before the next step. [DONE:n] markers remain a fallback for interrupted executions.`
        : null;
    return { planRef, todoStats, todoStatus };
  };

  /**
   * Idle injects nothing (#1269), with one exception: the first
   * prompt after a planning/executing → idle transition delivers a
   * one-shot plan-mode-off countermand (#1320). Delivered framing
   * stays in history (#1380), so this notice is what ends plan mode:
   * the model's plan-mode turns, blocked-write tool results, and the
   * framing itself keep steering it until the end is said out loud.
   * Cache-wise the notice is free unconditionally — a pure
   * conversation-suffix append on a prefix nothing else perturbs.
   * Fresh idle sessions never arm the latch and inject nothing.
   */
  const takeIdleNotice = (): BeforeAgentStartEventResult | undefined => {
    if (phase !== "idle" || !idleNoticePending) {
      return undefined;
    }
    idleNoticePending = false;
    persistState();
    return framingMessage(PLAN_MODE_OFF_NOTICE, phase);
  };

  const renderFraming = (
    ctx: ExtensionContext,
    instructions: string,
    { planRef, todoStats, todoStatus }: ReturnType<typeof executingTodos>
  ): string => {
    const rendered = renderTemplate(
      instructions,
      buildPromptVariables({
        planFilePath: planRef,
        phase,
        todoList: todoStats.todoList,
        completedCount: todoStats.completedCount,
        totalCount: todoStats.totalCount,
        remainingCount: todoStats.remainingCount,
      })
    );
    if (rendered.unknownVariables.length > 0) {
      ctx.ui.notify(
        `Plannotator: unknown template variables in ${
          phase
        } instructions: ${rendered.unknownVariables.join(", ")}`,
        "warning"
      );
    }

    let content = rendered.text;
    if (phase === "planning") {
      const hook = readImprovementHook("enterplanmode-improve");
      const pfmEnabled = loadConfig().pfmReminder === true;
      const improveContext = composeImproveContext({
        pfmEnabled,
        improvementHookContent: hook?.content ?? null,
      });
      if (hasText(improveContext)) {
        content += `\n\n---\n\n${improveContext}`;
      }
    }
    // Instructions render an entry-time todo snapshot when they reference
    // ${todoList}; otherwise append the snapshot so the first executing
    // prompt still carries the checklist.
    if (hasText(todoStatus) && !instructions.includes(TODO_LIST_VARIABLE)) {
      content += `\n\n${todoStatus}`;
    }
    return content;
  };

  // Deliver phase framing once per phase entry, plus per-turn todo status.
  // Plannotator never returns or modifies systemPrompt: Pi's base prompt
  // (AGENTS.md context, skills catalog, tools guidance, user append text) is
  // left untouched, and cache-busting reduces to conversation-suffix appends
  // (#922, approach suggested by Karrq).
  pi.on(
    "before_agent_start",
    (_event, ctx): BeforeAgentStartEventResult | undefined => {
      if (phase !== "planning" && phase !== "executing") {
        return takeIdleNotice();
      }

      const profile = getPhaseProfile();
      const todos = executingTodos(ctx.cwd);
      const instructions = profile?.instructions;
      // Same phase, later prompt: the framing already sits in conversation
      // history, so inject nothing beyond the small todo snapshot during
      // execution.
      if (framingDelivered) {
        return todoMessage(todos.todoStatus);
      }

      framingDelivered = true;
      persistState();

      // Framing explicitly disabled (instructions null/empty): deliver only
      // the todo snapshot during execution, nothing during planning.
      if (!hasText(instructions)) {
        return todoMessage(todos.todoStatus);
      }
      return framingMessage(renderFraming(ctx, instructions, todos), phase);
    }
  );

  // There is deliberately NO "context" handler (#1380). One existed here and
  // stripped plannotator-injected messages at phase transitions; Pi applies a
  // context handler's result only to the outgoing LLM request (the runner
  // structuredClones history and transformContext shapes the request in
  // streamAssistantResponse), but the provider's prompt cache keys on the
  // exact request prefix, so removing an already-sent mid-history message
  // shifted every later message and re-billed the whole tail as uncached
  // input (the reporter measured 88 of 119 messages invalidated on one plan
  // completion). The conversation is append-only instead: delivered framing
  // and todo snapshots stay in history for the life of the session, and
  // stale instructions are neutralized by countermands — the executing
  // framing supersedes planning, and PLAN_MODE_OFF_NOTICE supersedes both —
  // which models follow by recency. Compaction remains the one boundary that
  // rewrites history, and it invalidates the provider cache by itself.

  // Track execution progress
  pi.on("turn_end", async (event, ctx) => {
    if (phase !== "executing" || checklistItems.length === 0) {
      return;
    }

    const text = getAssistantMessageText(event.message);
    if (!hasText(text)) {
      return;
    }
    if (markCompletedSteps(text, checklistItems) > 0) {
      if (hasText(lastSubmittedPath)) {
        persistCompletedChecklist(path.resolve(ctx.cwd, lastSubmittedPath));
      }
      updateStatus(ctx);
      updateWidget(ctx);
      await syncTodoProvider(ctx);
    }
    persistState();
  });

  // Detect execution completion
  pi.on("agent_end", async (_event, ctx) => {
    if (phase === "executing" && justApprovedPlan) {
      justApprovedPlan = false;
      let attempts = 0;
      const continueWhenIdle = (): void => {
        // This poll outlives the turn that scheduled it, so the session can be
        // replaced or disposed underneath it — print-mode teardown, /new,
        // /reload. Both `ctx` and `pi` are invalidated at that moment and every
        // call on them throws; an uncaught throw inside a timer callback takes
        // the entire pi process down (issue #1140).
        //
        // Cancel rather than retarget: the continuation belongs to the session
        // that approved this plan. A replacement session is a different
        // conversation with no approved plan in it, so nudging it to "continue"
        // would be wrong even though `pi` there is perfectly live.
        if (!sessionAlive || !isCtxAlive(ctx)) {
          return;
        }
        try {
          if (!ctx.isIdle()) {
            attempts += 1;
            if (attempts <= 200) {
              setTimeout(continueWhenIdle, 50);
            }
            return;
          }
          pi.sendUserMessage("Continue with the approved plan.");
        } catch (error) {
          // Lost the race between the liveness probe and the call, or the host
          // failed the send for some other reason. Report, never rethrow.
          if (isCtxAlive(ctx)) {
            console.error(
              `Plannotator: could not continue the approved plan: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      };
      setTimeout(continueWhenIdle, 0);
      return;
    }

    if (phase !== "executing" || checklistItems.length === 0) {
      return;
    }

    if (checklistItems.every((t) => t.completed)) {
      const completedList = checklistItems
        .map((t) => `- [x] ~~${t.text}~~`)
        .join("\n");
      pi.sendMessage(
        {
          customType: "plannotator-complete",
          content: `**Plan Complete!** ✓\n\n${completedList}`,
          display: true,
        },
        { triggerTurn: false }
      );
      await returnToIdle(ctx);
    }
  });

  /** Take phase and latches from the path's last recorded state. */
  const restoreRecordedState = (
    recorded: Partial<PersistedPlannotatorState> | undefined,
    phaseWhenUnrecorded: Phase
  ): void => {
    if (recorded) {
      phase = recorded.phase ?? phaseWhenUnrecorded;
      lastSubmittedPath = recorded.lastSubmittedPath ?? lastSubmittedPath;
      savedState = recorded.savedState ?? savedState;
      phaseAddedTools = recorded.phaseAddedTools ?? phaseAddedTools;
      // The framing message persists in the restored conversation history,
      // so a resumed phase must not deliver it again. A path recorded
      // before delivery restores the latch open and re-delivers.
      framingDelivered = recorded.framingDelivered ?? false;
      // Same contract for the plan-mode-off notice: a path that recorded
      // the transition but not yet the delivery still owes it; a path
      // that recorded the delivery must not repeat it.
      idleNoticePending = recorded.idleNoticePending ?? false;
    } else {
      // No plannotator activity on this path. Memory savedState and
      // phaseAddedTools are kept so the idle branch below can hand back
      // tools and settings a now-abandoned branch's phase had taken.
      phase = phaseWhenUnrecorded;
      framingDelivered = false;
      // A path with no plannotator state never had plan mode, so no
      // countermand is owed — and injecting one here would break the
      // #1269 fresh-session inject-nothing promise.
      idleNoticePending = false;
    }
  };

  /**
   * The recorded phase is executing but its plan cannot be rebuilt. The
   * session provably used plan mode and its framing residue is still in
   * history: owe the countermand. Arming here cannot break the #1269
   * fresh-session promise — only a persisted executing entry gets here.
   */
  const demoteToIdle = (): void => {
    phase = "idle";
    idleNoticePending = true;
  };

  /**
   * An approval from the browser recorded the exact text it approved on
   * its plannotator-execute entry: that snapshot is the plan, and the
   * file only contributes checkmarks while its checklist still matches.
   */
  const rebuildFromSnapshot = (
    entries: SessionEntry[],
    snapshot: string,
    fullPath: string
  ): void => {
    checklistItems = parseChecklist(snapshot);
    try {
      const fileItems = parseChecklist(readFileSync(fullPath, "utf-8"));
      if (sameChecklistSteps(fileItems, checklistItems)) {
        for (const [index, item] of fileItems.entries()) {
          const targetItem = checklistItems[index];
          if (item.completed && targetItem) {
            targetItem.completed = true;
          }
        }
      }
    } catch {
      // The snapshot does not need the file.
    }
    for (const message of messagesSinceExecution(entries)) {
      const text = getAssistantMessageText(message);
      if (hasText(text)) {
        markCompletedSteps(text, checklistItems);
      }
      const step = markedDoneStep(message);
      const item = checklistItems.find((candidate) => candidate.step === step);
      if (item) {
        item.completed = true;
      }
    }
    persistCompletedChecklist(fullPath);
  };

  /** An auto-approved plan: the file is the plan. */
  const rebuildFromFile = (entries: SessionEntry[], fullPath: string): void => {
    checklistItems = parseChecklist(readFileSync(fullPath, "utf-8"));
    // Scan messages after the last execution marker for [DONE:n]
    for (const message of messagesSinceExecution(entries)) {
      const text = getAssistantMessageText(message);
      if (hasText(text)) {
        markCompletedSteps(text, checklistItems);
      }
    }
    persistCompletedChecklist(fullPath);
  };

  /** Rebuild execution state from disk + session messages. */
  const rebuildExecution = (entries: SessionEntry[], cwd: string): void => {
    const approvedPlan = asRecord(
      lastCustomData(entries, "plannotator-execute")
    )?.approvedPlan;
    const snapshot = typeof approvedPlan === "string" ? approvedPlan : null;
    approvedPlanContent = snapshot;
    if (!hasText(lastSubmittedPath)) {
      // No path recorded — can't rebuild.
      demoteToIdle();
      return;
    }
    const fullPath = path.resolve(cwd, lastSubmittedPath);
    if (snapshot !== null) {
      rebuildFromSnapshot(entries, snapshot, fullPath);
    } else if (existsSync(fullPath)) {
      rebuildFromFile(entries, fullPath);
    } else {
      // Plan file gone.
      demoteToIdle();
      lastSubmittedPath = null;
    }
  };

  const settleIntoPhase = async (
    ctx: ExtensionContext,
    keepModel: boolean
  ): Promise<void> => {
    if (phase === "idle") {
      releaseAddedPhaseTools();
      if (savedState) {
        await restoreSavedState(ctx);
        savedState = null;
      }
      const activeTools = pi.getActiveTools();
      const idleTools = stripPlanningOnlyTools(activeTools);
      if (idleTools.length !== activeTools.length) {
        pi.setActiveTools(idleTools);
      }
    } else if (phase === "planning" || phase === "executing") {
      // A /tree navigation that stays in the same phase must not undo a
      // model or thinking level the user picked during that phase (#1722):
      // restoring the pre-plan model and re-applying the phase profile
      // belong to an actual phase change. Pi and oh-my-pi leave the model
      // alone on /tree, so keeping it keeps the user's choice. Tools are
      // still re-derived from the new path.
      await applyPhaseConfig(ctx, {
        restoreSavedState: true,
        applyModelSettings: !keepModel,
      });
    }
  };

  // Restore state on session start/resume
  /**
   * Re-derive phase, framing latch, and checklist state from the ACTIVE
   * session path (root to current leaf). Shared by session_start (resume) and
   * session_tree (branch navigation): a branch switch can land on a path
   * whose plannotator state differs from memory, or where the delivered
   * framing message is absent because it lives on another branch.
   */
  const resyncPhaseFromSession = async (
    ctx: ExtensionContext,
    options: {
      phaseWhenUnrecorded: Phase;
      warnOnPlanning: boolean;
      keepModelWhenPhaseUnchanged?: boolean;
    }
  ): Promise<void> => {
    const phaseBefore = phase;
    const entries = ctx.sessionManager.getBranch();
    restoreRecordedState(
      readRecordedState(lastCustomData(entries, "plannotator")),
      options.phaseWhenUnrecorded
    );

    if (phase === "planning" && !savedState) {
      captureSavedState(ctx);
    }

    if (isExecuting()) {
      rebuildExecution(entries, ctx.cwd);
    }

    if (isPlanning()) {
      checklistItems = [];
      if (options.warnOnPlanning) {
        const warning = getPlanReviewAvailabilityWarning({
          hasUI: ctx.hasUI,
          hasPlanHtml: planBrowserHtmlAvailable(),
        });
        if (hasText(warning)) {
          ctx.ui.notify(warning, "warning");
        }
      }
    }

    // A branch whose path is not planning has no plan waiting on review.
    if (!isPlanning()) {
      stopPendingPlanReview();
    }

    await settleIntoPhase(
      ctx,
      options.keepModelWhenPhaseUnchanged === true && phase === phaseBefore
    );

    updateStatus(ctx);
    updateWidget(ctx);
    persistState();
  };

  pi.on("session_start", async (_event, ctx) => {
    // Project trust gate (#1291). Capability absent = fail closed: the
    // project-local config is skipped and the honest capability warning
    // fires (see PROJECT_TRUST_CAPABILITY_WARNING). A host that provides
    // the function is honored verbatim — including one that hardcodes
    // `true` because it has no project-trust gate by policy (oh-my-pi's
    // planned shim). A throwing isProjectTrusted (real Pi throws on a stale
    // context) propagates deliberately: config loading never runs, so
    // project-local config still cannot load.
    const reportsTrust = typeof ctx.isProjectTrusted === "function";
    const projectTrusted = reportsTrust && ctx.isProjectTrusted();
    if (!reportsTrust) {
      ctx.ui.notify(PROJECT_TRUST_CAPABILITY_WARNING, "warning");
    }
    const loadedConfig = loadPlannotatorConfig(ctx.cwd, {
      projectTrusted,
    });
    plannotatorConfig = loadedConfig.config;
    for (const warning of loadedConfig.warnings) {
      ctx.ui.notify(`Plannotator config: ${warning}`, "warning");
    }

    // Check --plan flag
    if (pi.getFlag("plan") === true) {
      phase = "planning";
    }

    await resyncPhaseFromSession(ctx, {
      phaseWhenUnrecorded: phase,
      warnOnPlanning: true,
    });
  });

  // Compaction summarizes conversation history and can swallow the delivered
  // framing message (custom messages are ordinary compactable messages), so
  // reopen the latch: the next prompt re-delivers the phase framing. If the
  // framing survived in the kept tail, re-delivery duplicates it — accepted
  // (#1380): the copies are identical instructions, the newest governs, and
  // compaction already invalidated the cached prefix, so appending a fresh
  // copy costs nothing while removing the survivor would cost the cache.
  pi.on("session_compact", () => {
    if (phase !== "planning" && phase !== "executing") {
      return;
    }
    framingDelivered = false;
    persistState();
  });

  // A /tree branch switch changes the active path out from under the latch:
  // the new path can carry different phase state, or lack the framing message
  // that was delivered on the abandoned branch. Re-derive everything from the
  // new path; a path with no plannotator state at all means idle.
  pi.on("session_tree", async (_event, ctx) => {
    await resyncPhaseFromSession(ctx, {
      phaseWhenUnrecorded: "idle",
      warnOnPlanning: false,
      keepModelWhenPhaseUnchanged: true,
    });
  });

  // The Plannotator Inbox (`plannotator_inbox` and the reply wake, inbox.ts):
  // only where the inbox tool switch allows it for Pi and an Inbox was found.
  // Pi awaits the extension factory, so the tool list is read (bounded) before
  // the session's first request; otherwise this returns nothing.
  return setupPiInbox(pi, { isAskActive: () => sessionBridgeHub.hasActiveAsk });
}
