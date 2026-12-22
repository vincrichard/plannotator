import { statSync } from "node:fs";
/**
 * Command Handlers for OpenCode Plugin
 *
 * Handles /plannotator-review, /plannotator-annotate, and /plannotator-last
 * slash commands. Extracted from the event hook for modularity.
 */
import path from "node:path";

import {
  startAnnotateServer,
  handleAnnotateServerReady,
} from "@plannotator/server/annotate";
import {
  parsePRUrl,
  checkPRAuth,
  fetchPR,
  getCliName,
  getMRLabel,
  getMRNumberLabel,
  getDisplayRepo,
} from "@plannotator/server/pr";
import { detectProjectName } from "@plannotator/server/project";
import {
  startReviewServer,
  handleReviewServerReady,
} from "@plannotator/server/review";
import { buildLocalWorkspaceReview } from "@plannotator/server/review-workspace";
import type { WorkspaceDiffType } from "@plannotator/server/review-workspace";
import {
  prepareLocalReviewDiff,
  detectManagedVcs,
  gitRuntime,
} from "@plannotator/server/vcs";
import type { DiffType } from "@plannotator/server/vcs";
import { parseAnnotateArgs } from "@plannotator/shared/annotate-args";
import {
  annotateBundleRoot,
  annotateBundleTargetText,
} from "@plannotator/shared/annotate-bundle";
import type { AnnotateBundleFile } from "@plannotator/shared/annotate-bundle";
import {
  annotateInputNamesExistingTarget,
  annotatePathExists,
  buildAmbiguousAnnotateArgsMessage,
  buildMissingAnnotateFilesMessage,
  buildUnresolvedAnnotateArgsMessage,
  probeAnnotateBundlePath,
  probeAnnotateToken,
  resolveAnnotateBundleFiles,
  selectAnnotateTokenTarget,
} from "@plannotator/shared/annotate-target";
import {
  loadConfig,
  resolveDefaultDiffType,
  resolveUseJina,
} from "@plannotator/shared/config";
import { htmlToMarkdown } from "@plannotator/shared/html-to-markdown";
import {
  composeReviewApprovedMessage,
  getAnnotateApprovedWithNotesPrompt,
  getReviewDeniedSuffix,
  getAnnotateFileFeedbackPrompt,
} from "@plannotator/shared/prompts";
import { FILE_BROWSER_EXCLUDED } from "@plannotator/shared/reference-common";
import {
  resolveMarkdownFile,
  resolveUserPath,
  hasMarkdownFiles,
  getAnnotatableDocRegex,
  MAX_ANNOTATABLE_FILE_BYTES,
} from "@plannotator/shared/resolve-file";
import {
  formatIgnoredReviewWords,
  parseReviewArgs,
  resolveReviewTarget,
  withReviewDirectory,
} from "@plannotator/shared/review-args";
import { resolveReviewOpenState } from "@plannotator/shared/review-open-state";
import {
  urlToMarkdown,
  isConvertedSource,
} from "@plannotator/shared/url-to-markdown";

import { resolveValidatedTargetAgent } from "./agent-switch";
import type { OpenCodeClient } from "./cli-bridge";
import {
  assistantMessage,
  readLastUserAgent,
  readMessageAgent,
  resolveAddressableAgent,
  resolveAnnotatedMessageAgent,
} from "./message-agent";
import { deliverOpenCodePrompt } from "./prompt-delivery-error";
import { announceSessionUrl } from "./session-url";
import { hasText, isCatchable } from "./values";

export interface CommandClient extends OpenCodeClient {
  app: {
    agents: (
      input?: unknown
    ) => Promise<{ data: { name: string; mode: string }[] }>;
    log: (entry: { level: "info" | "error"; message: string }) => unknown;
  };
  session: Required<NonNullable<OpenCodeClient["session"]>>;
}
/** Shared dependencies injected by the plugin */
export interface CommandDeps {
  client: CommandClient;
  htmlContent: string;
  reviewHtmlContent: string;
  getSharingEnabled: () => Promise<boolean>;
  getShareBaseUrl: () => string | undefined;
  getPasteApiUrl: () => string | undefined;
  directory?: string | undefined;
  /**
   * Annotate server starter. Injectable so tests can supply a stub without a
   * global `mock.module` (which Bun cannot scope per-file or unset, and which
   * would leak into other suites). Defaults to the real annotate server.
   */
  startAnnotateServer?: (
    options: Parameters<typeof startAnnotateServer>[0]
  ) => Promise<
    Omit<Awaited<ReturnType<typeof startAnnotateServer>>, "hostControl">
  >;
  /** Review server starter — injectable for the same reason. */
  startReviewServer?: (
    options: Parameters<typeof startReviewServer>[0]
  ) => Promise<
    Omit<Awaited<ReturnType<typeof startReviewServer>>, "hostControl">
  >;
}

export interface CommandEvent {
  arguments?: string | undefined;
  properties?: {
    arguments?: string | undefined;
    sessionID?: string;
  };
}

const readEventArguments = (
  event: CommandEvent,
  includeTopLevel = false
): string => {
  const propArgs = event.properties?.arguments;
  if (typeof propArgs === "string" && propArgs.length > 0) {
    return propArgs;
  }
  if (includeTopLevel && typeof event.arguments === "string") {
    return event.arguments;
  }
  return "";
};

const readEventSessionId = (event: CommandEvent): string | undefined => {
  const sessionId = event.properties?.sessionID;
  return typeof sessionId === "string" ? sessionId : undefined;
};

export const handleReviewCommand = async (
  event: CommandEvent,
  deps: CommandDeps
) => {
  const {
    client,
    reviewHtmlContent,
    getSharingEnabled,
    getShareBaseUrl,
    directory,
  } = deps;

  const reviewArgs = parseReviewArgs(readEventArguments(event));
  const urlArg = reviewArgs.prUrl;
  let reviewDirectory: string | undefined;
  const resolveDirectory = () => {
    // Argument-shape failures refuse to start a session (same contract as the
    // CLI's exit 1) — surfaced through the plugin's existing log path.
    if (reviewArgs.errors.length > 0) {
      for (const parseError of reviewArgs.errors) {
        client.app.log({
          level: "error",
          message: `[Plannotator] ${parseError}`,
        });
      }
      return false;
    }

    try {
      const target = resolveReviewTarget(
        reviewArgs,
        directory ?? process.cwd()
      );
      reviewDirectory = target.directory;
      const notice = formatIgnoredReviewWords(target);
      if (hasText(notice)) {
        client.app.log({ level: "info", message: `[Plannotator] ${notice}` });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      client.app.log({ level: "error", message });
      // app.log never reaches the TUI; toast so a refused target is visible.
      try {
        const result = client.tui?.showToast?.({
          body: { title: "Plannotator", message, variant: "error" },
        });
        if (isCatchable(result)) {
          result.catch(() => {
            // Toast delivery is best-effort.
          });
        }
      } catch {
        // Toast delivery is best-effort.
      }
      return false;
    }
    return true;
  };
  if (!resolveDirectory()) {
    return;
  }
  let reviewCwd = reviewDirectory ?? directory ?? process.cwd();
  const isPRMode = urlArg !== undefined;
  // Caller-pinned open state (--base/--diff-type): session-only seed, same
  // contract as the CLI. Fatal validation failures surface through the
  // plugin's existing log path and refuse to start a session.
  const openStatePinned =
    reviewArgs.base !== undefined || reviewArgs.diffType !== undefined;
  let initialBaseFromFlags: string | undefined;

  let rawPatch = "";
  let gitRef = "";
  let diffError: string | undefined;
  let initialFingerprint: string | undefined;
  let initialFileIdentities: Record<string, string> | undefined;
  let userDiffType: DiffType | WorkspaceDiffType | undefined;
  let gitContext:
    | Awaited<ReturnType<typeof prepareLocalReviewDiff>>["gitContext"]
    | undefined;
  let prMetadata: Awaited<ReturnType<typeof fetchPR>>["metadata"] | undefined;
  let workspace:
    | Awaited<ReturnType<typeof buildLocalWorkspaceReview>>
    | undefined;
  let agentCwd: string | undefined;

  const preparePullRequest = async (url: string) => {
    if (openStatePinned) {
      const openState = resolveReviewOpenState({
        parsed: reviewArgs,
        isPRMode: true,
        isWorkspace: false,
        resolvedDefaultDiffType: resolveDefaultDiffType(loadConfig()),
      });
      if (hasText(openState.error)) {
        client.app.log({
          level: "error",
          message: `[Plannotator] ${openState.error}`,
        });
        return false;
      }
    }
    const prRef = parsePRUrl(url);
    if (!prRef) {
      client.app.log({
        level: "error",
        message: `Invalid PR/MR URL: ${url}`,
      });
      return false;
    }

    client.app.log({
      level: "info",
      message: `Fetching ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)} from ${getDisplayRepo(prRef)}...`,
    });

    try {
      await checkPRAuth(prRef);
    } catch (error) {
      const cliName = getCliName(prRef);
      client.app.log({
        level: "error",
        message:
          error instanceof Error
            ? error.message
            : `${cliName} auth check failed`,
      });
      return false;
    }

    try {
      const pr = await fetchPR(prRef);
      ({ rawPatch } = pr);
      gitRef = `${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`;
      prMetadata = pr.metadata;
    } catch (error) {
      client.app.log({
        level: "error",
        message:
          error instanceof Error
            ? error.message
            : `Failed to fetch ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`,
      });
      return false;
    }
    return true;
  };
  const prepareLocal = async () => {
    client.app.log({ level: "info", message: "Opening code review UI..." });

    const config = loadConfig();
    const managedVcs = await detectManagedVcs(reviewCwd, reviewArgs.vcsType);
    if (hasText(reviewDirectory)) {
      reviewCwd = (await managedVcs?.getRoot?.(reviewCwd)) ?? reviewCwd;
    }
    const cwd = reviewCwd;
    const forcedVcs = !!reviewArgs.vcsType && reviewArgs.vcsType !== "auto";
    const prepareRepository = async () => {
      const provider = managedVcs?.id ?? reviewArgs.vcsType;
      const providerId =
        provider === "git" ||
        provider === "gitbutler" ||
        provider === "jj" ||
        provider === "p4"
          ? provider
          : undefined;
      let baseResolves: boolean | undefined;
      if (
        openStatePinned &&
        reviewArgs.base !== undefined &&
        providerId === "git"
      ) {
        // --end-of-options blocks flag injection; the probe keeps a typo'd
        // base from producing a mislabelled merge-base→HEAD diff.
        const probe = await gitRuntime.runGit(
          [
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            `${reviewArgs.base}^{commit}`,
          ],
          { cwd }
        );
        baseResolves = probe.exitCode === 0;
      }
      const openState = resolveReviewOpenState({
        parsed: reviewArgs,
        isPRMode: false,
        isWorkspace: false,
        ...(providerId === undefined ? {} : { providerId }),
        resolvedDefaultDiffType: resolveDefaultDiffType(config),
        ...(baseResolves === undefined ? {} : { baseResolves }),
      });
      if (hasText(openState.error)) {
        client.app.log({
          level: "error",
          message: `[Plannotator] ${openState.error}`,
        });
        return false;
      }
      for (const notice of openState.notices) {
        client.app.log({ level: "info", message: `[Plannotator] ${notice}` });
      }
      try {
        const diffResult = await prepareLocalReviewDiff({
          cwd,
          vcsType: reviewArgs.vcsType,
          requestedDiffType: openState.requestedDiffType,
          requestedBase: openState.requestedBase,
          configuredDiffType: resolveDefaultDiffType(config),
          hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
        });
        ({ gitContext, rawPatch, gitRef } = diffResult);
        userDiffType = diffResult.diffType;

        diffError = diffResult.error;
        initialFingerprint = diffResult.fingerprint;
        // Forward the base the patch was computed against — without it the
        // server serves this patch under the detected default: a mixed-base
        // review.
        if (openState.requestedBase !== undefined) {
          initialBaseFromFlags = diffResult.base;
        }
        initialFileIdentities = diffResult.fileIdentities;
      } catch (error) {
        client.app.log({
          level: "error",
          message:
            error instanceof Error
              ? error.message
              : "Failed to prepare local review diff",
        });
        return false;
      }
      return true;
    };
    if (managedVcs || forcedVcs) {
      return await prepareRepository();
    }
    if (openStatePinned) {
      const openState = resolveReviewOpenState({
        parsed: reviewArgs,
        isPRMode: false,
        isWorkspace: true,
        resolvedDefaultDiffType: resolveDefaultDiffType(config),
      });
      if (hasText(openState.error)) {
        client.app.log({
          level: "error",
          message: `[Plannotator] ${openState.error}`,
        });
        return false;
      }
    }
    workspace = await buildLocalWorkspaceReview(cwd, {
      configuredDiffType: resolveDefaultDiffType(config),
      hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
    });
    if (workspace.repos.length === 0) {
      client.app.log({
        level: "error",
        message:
          "Not in a VCS repo and no nested Git/JJ/GitButler repositories were found.",
      });
      return false;
    }
    ({ rawPatch, gitRef } = workspace);
    diffError = workspace.error;
    userDiffType = workspace.diffType;
    agentCwd = workspace.root;
    return true;
  };
  const prepared = isPRMode
    ? await preparePullRequest(urlArg)
    : await prepareLocal();
  if (!prepared) {
    return;
  }

  const sessionId = readEventSessionId(event);

  const openReview = async () => {
    const startServer = deps.startReviewServer ?? startReviewServer;
    const reviewProject =
      (await detectProjectName(
        hasText(reviewDirectory) ? reviewCwd : undefined
      )) ?? undefined;
    const reviewDiffType = isPRMode ? undefined : userDiffType;
    const reviewShareBaseUrl = getShareBaseUrl();
    return await startServer({
      rawPatch,
      gitRef,
      ...(diffError === undefined ? {} : { error: diffError }),
      origin: "opencode",
      ...(reviewProject === undefined ? {} : { project: reviewProject }),
      includeReviewDirectory: hasText(reviewDirectory),
      ...(reviewDiffType === undefined ? {} : { diffType: reviewDiffType }),
      ...(gitContext === undefined ? {} : { gitContext }),
      ...(initialBaseFromFlags === undefined
        ? {}
        : { initialBase: initialBaseFromFlags }),
      initialBaseExplicit: initialBaseFromFlags !== undefined,
      openStatePinned,
      // `--no-git-remote-check` (#1553): session-only, and only ever a disable —
      // undefined leaves PLANNOTATOR_GIT_REMOTE_CHECK / config.gitRemoteCheck deciding.
      ...(reviewArgs.gitRemoteCheck === undefined
        ? {}
        : { gitRemoteCheck: reviewArgs.gitRemoteCheck }),
      ...(initialFingerprint === undefined ? {} : { initialFingerprint }),
      ...(initialFileIdentities === undefined ? {} : { initialFileIdentities }),
      ...(prMetadata === undefined ? {} : { prMetadata }),
      ...(workspace === undefined ? {} : { workspace }),
      ...(agentCwd === undefined ? {} : { agentCwd }),
      sharingEnabled: await getSharingEnabled(),
      ...(reviewShareBaseUrl === undefined
        ? {}
        : { shareBaseUrl: reviewShareBaseUrl }),
      // Approve-time notes are delivered below only when there is a session to
      // prompt into — same per-session gating as the annotate command's advert.
      approvalNotesSupported: Boolean(sessionId),
      htmlContent: reviewHtmlContent,
      opencodeClient: client,
      opencodeSessionId: sessionId ?? "",
      onReady: (url, isRemote, port) => {
        void handleReviewServerReady(url, isRemote, port);
        announceSessionUrl(client, "code review", url);
      },
    });
  };
  const server = await openReview();

  const result = await server.waitForDecision();
  result.feedback = withReviewDirectory(
    result.feedback,
    result.reviewDirectory
  );
  await Bun.sleep(1500);
  server.stop();

  if (result.exit === true) {
    return;
  }

  // An approval must be delivered even with an empty feedback string: the
  // old feedback-only gate rode on the removed LGTM placeholder making
  // `feedback` truthy on every approval — with the placeholder gone (PR5,
  // spec §6.4), gating on feedback alone would silently drop bare approvals.
  if ((result.feedback || result.approved) && hasText(sessionId)) {
    const targetAgent = await resolveValidatedTargetAgent({
      client,
      ...(result.agentSwitch === undefined
        ? {}
        : { targetAgent: result.agentSwitch }),
      ...(directory === undefined ? {} : { directory }),
    });

    // Append the verification-only suffix to everything the reviewer sent
    // (PR mode included, and feedback with no code annotations: PR
    // description, PR comment and editor comments ride only in `feedback`).
    // The platform path's status post, which the review server marks
    // `platform: true`, goes through verbatim, no suffix.
    // Approvals carry the reviewer's approve-time notes after the prompt.
    let message = result.feedback;
    if (result.approved) {
      message = composeReviewApprovedMessage("opencode", result.feedback);
    } else if (result.platform !== true) {
      message += getReviewDeniedSuffix("opencode");
    }

    try {
      await client.session.prompt({
        path: { id: sessionId },
        body: {
          ...(hasText(targetAgent) && { agent: targetAgent }),
          parts: [{ type: "text", text: message }],
        },
      });
    } catch {
      // Session may not be available
    }
  }
};

export const handleAnnotateCommand = async (
  event: CommandEvent,
  deps: CommandDeps
) => {
  const {
    client,
    htmlContent,
    getSharingEnabled,
    getShareBaseUrl,
    getPasteApiUrl,
    directory,
  } = deps;
  const startServer = deps.startAnnotateServer ?? startAnnotateServer;

  const rawArgs = readEventArguments(event, true);
  // Split known annotate flags out of the args; rest is the file path.
  // --json is accepted silently (OpenCode writes to session, not stdout).
  // parseAnnotateArgs strips leading @ on filePath (reference-mode convention).
  // `rawFilePath` preserves it for the scoped-package markdown fallback.
  const parsed = parseAnnotateArgs(rawArgs);
  let { filePath, rawFilePath } = parsed;
  const {
    gate,
    renderHtml: renderHtmlFlag,
    renderMarkdown: renderMarkdownFlag,
    noJina,
  } = parsed;
  const sessionId = readEventSessionId(event);

  if (!filePath) {
    client.app.log({
      level: "error",
      message:
        "Usage: /plannotator-annotate <file.md | file.txt | file.html | https://... | folder/> [--markdown] [--no-jina] [--gate] [--json]",
    });
    return;
  }

  // Tolerant fallback (#1182): when the whole argument string names nothing,
  // probe each token; exactly one existing target proceeds, several is an
  // error, several unresolvable words get an actionable message instead of
  // "File not found: the". Bare directory names only count in the sole-arg
  // pre-pass, and unrecognized dash-prefixed tokens disable tolerance so a
  // typo'd flag errors the way it always did.
  const tolerantRoot = hasText(directory) ? directory : process.cwd();
  // Several existing file paths (every word one) open as one review, in the
  // typed order: the shared bundle rule, same as the CLI.
  let bundleFiles: AnnotateBundleFile[] | undefined;
  const selectTarget = () => {
    if (!annotateInputNamesExistingTarget(rawFilePath, tolerantRoot)) {
      const selection = selectAnnotateTokenTarget(
        rawFilePath,
        (token) =>
          probeAnnotateToken(token, tolerantRoot, { bareDirectories: false }),
        {
          bundlePath: (token) => probeAnnotateBundlePath(token, tolerantRoot),
          pathExists: (token) => annotatePathExists(token, tolerantRoot),
        }
      );
      if (selection.kind === "missing") {
        // A list of files with a typo: never review fewer than were named.
        client.app.log({
          level: "error",
          message: buildMissingAnnotateFilesMessage(selection.missing),
        });
        return false;
      } else if (selection.kind === "bundle") {
        const checked = resolveAnnotateBundleFiles(
          selection.files.map((file) => file.value),
          { convertHtml: renderMarkdownFlag }
        );
        if (!checked.ok) {
          client.app.log({ level: "error", message: checked.message });
          return false;
        }
        bundleFiles = checked.files;
      } else if (selection.kind === "single") {
        filePath = selection.candidate.value;
        rawFilePath = selection.candidate.value;
      } else if (selection.kind === "multiple") {
        client.app.log({
          level: "error",
          message: buildAmbiguousAnnotateArgsMessage(selection.candidates, {
            bundleHint: true,
          }),
        });
        return false;
      } else if (selection.kind === "none" && selection.words.length > 1) {
        // Content flags only; --gate is transport for this invocation, not a
        // property of the target.
        const flags = [
          ...(renderMarkdownFlag ? ["--markdown"] : []),
          ...(noJina ? ["--no-jina"] : []),
          ...(renderHtmlFlag ? ["--render-html"] : []),
        ];
        client.app.log({
          level: "error",
          message: buildUnresolvedAnnotateArgsMessage({
            words: selection.words,
            flags,
          }),
        });
        return false;
      }
      // "flagged" (unrecognized dash tokens) or a single unresolvable word
      // falls through to the existing pipeline so its specific errors
      // ("File not found", unsupported type) stay verbatim.
    }
    return true;
  };
  if (!selectTarget()) {
    return;
  }

  let markdown = "";
  let rawHtml: string | undefined;
  let absolutePath = "";
  let folderPath: string | undefined;
  let annotateMode: "annotate" | "annotate-folder" | "annotate-bundle" =
    "annotate";
  let isFolder = false;
  let sourceInfo: string | undefined;
  let sourceConverted = false;
  const agentCwd = hasText(directory) ? directory : process.cwd();

  // --- URL annotation ---
  const isUrl = !bundleFiles && /^https?:\/\//iu.test(filePath);

  const loadMarkdown = async (projectRoot: string) => {
    // Markdown file annotation
    client.app.log({
      level: "info",
      message: `Opening annotation UI for ${filePath}...`,
    });
    // Strip-first with literal-@ fallback (scoped-package-style names).
    let resolved = await Promise.resolve(
      resolveMarkdownFile(filePath, projectRoot)
    );
    if (resolved.kind === "not_found" && rawFilePath !== filePath) {
      resolved = await Promise.resolve(
        resolveMarkdownFile(rawFilePath, projectRoot)
      );
    }

    if (resolved.kind === "ambiguous") {
      client.app.log({
        level: "error",
        message: `Ambiguous filename "${resolved.input}" — found ${resolved.matches.length} matches:\n${resolved.matches.map((m) => `  ${m}`).join("\n")}`,
      });
      return false;
    }
    if (resolved.kind !== "found") {
      client.app.log({
        level: "error",
        message: `File not found: ${resolved.input}`,
      });
      return false;
    }

    absolutePath = resolved.path;
    if (Bun.file(absolutePath).size > MAX_ANNOTATABLE_FILE_BYTES) {
      client.app.log({
        level: "error",
        message: `File too large to annotate (max 2MB): ${absolutePath}`,
      });
      return false;
    }
    client.app.log({ level: "info", message: `Resolved: ${absolutePath}` });
    markdown = await Bun.file(absolutePath).text();
    return true;
  };
  const loadLocal = async () => {
    const projectRoot = agentCwd;
    const resolvedArg = resolveUserPath(filePath, projectRoot);

    try {
      isFolder = statSync(resolvedArg).isDirectory();
    } catch {
      // Not a directory, fall through to file resolution.
    }

    if (isFolder) {
      if (
        !hasMarkdownFiles(
          resolvedArg,
          FILE_BROWSER_EXCLUDED,
          getAnnotatableDocRegex()
        )
      ) {
        client.app.log({
          level: "error",
          message: `No annotatable files (markdown, plain-text, config, or HTML) found in ${resolvedArg}`,
        });
        return false;
      }
      folderPath = resolvedArg;
      absolutePath = resolvedArg;
      markdown = "";
      annotateMode = "annotate-folder";
      client.app.log({
        level: "info",
        message: `Opening annotation UI for folder ${resolvedArg}...`,
      });
    } else if (/\.html?$/iu.test(resolvedArg)) {
      try {
        statSync(resolvedArg);
      } catch {
        client.app.log({
          level: "error",
          message: `File not found: ${filePath}`,
        });
        return false;
      }
      const html = await Bun.file(resolvedArg).text();
      const renderHtmlForFile = !renderMarkdownFlag;
      if (renderHtmlForFile) {
        rawHtml = html;
        markdown = "";
      } else {
        markdown = htmlToMarkdown(html);
        sourceConverted = true;
      }
      absolutePath = resolvedArg;
      sourceInfo = path.basename(resolvedArg);
      client.app.log({
        level: "info",
        message: `${renderHtmlForFile ? "Raw HTML" : "Converted"}: ${absolutePath}`,
      });
    } else {
      return await loadMarkdown(projectRoot);
    }
    return true;
  };
  if (bundleFiles) {
    // The deepest directory holding every file stands in for the session's
    // path; the files ride the server's `bundleFiles`.
    markdown = "";
    absolutePath = annotateBundleRoot(bundleFiles.map((file) => file.path));
    annotateMode = "annotate-bundle";
    client.app.log({
      level: "info",
      message: `Opening annotation UI for ${bundleFiles.length} files...`,
    });
  } else if (isUrl) {
    const useJina = resolveUseJina(noJina, loadConfig());
    client.app.log({
      level: "info",
      message: `Fetching: ${filePath}${useJina ? " (via Jina Reader)" : " (via fetch+Turndown)"}...`,
    });
    try {
      const result = await urlToMarkdown(filePath, { useJina });
      ({ markdown } = result);
      sourceConverted = isConvertedSource(result.source);
    } catch (error) {
      client.app.log({
        level: "error",
        message: `Failed to fetch URL: ${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }
    absolutePath = filePath;
    sourceInfo = filePath;
  } else if (!(await loadLocal())) {
    return;
  }

  const openAnnotation = async () => {
    // Per-project scoping for the annotate version history — matches the hook
    // and Pi runtimes, which both pass it (otherwise history lands in the
    // shared "_unknown" bucket).
    const annotateProject = (await detectProjectName()) ?? undefined;
    const annotateShareBaseUrl = getShareBaseUrl();
    const annotatePasteApiUrl = getPasteApiUrl();
    return await startServer({
      markdown,
      filePath: absolutePath,
      origin: "opencode",
      mode: annotateMode,
      ...(annotateProject === undefined ? {} : { project: annotateProject }),
      ...(folderPath === undefined ? {} : { folderPath }),
      ...(bundleFiles === undefined ? {} : { bundleFiles }),
      ...(sourceInfo === undefined ? {} : { sourceInfo }),
      sourceConverted,
      ...(rawHtml === undefined ? {} : { rawHtml }),
      renderHtml: hasText(rawHtml),
      convertHtml: renderMarkdownFlag,
      sharingEnabled: await getSharingEnabled(),
      ...(annotateShareBaseUrl === undefined
        ? {}
        : { shareBaseUrl: annotateShareBaseUrl }),
      ...(annotatePasteApiUrl === undefined
        ? {}
        : { pasteApiUrl: annotatePasteApiUrl }),
      gate,
      approvalNotesSupported: Boolean(sessionId),
      ...(agentCwd === undefined ? {} : { agentCwd }),
      htmlContent,
      onReady: (url, isRemote, port) => {
        void handleAnnotateServerReady(url, isRemote, port);
        announceSessionUrl(client, "annotation UI", url);
      },
    });
  };
  const server = await openAnnotation();

  const result = await server.waitForDecision();
  await Bun.sleep(1500);
  server.stop();

  const deliverFeedback = async () => {
    // A Done with nothing to send (#1701) carries the zero-state sentence as
    // feedback; it is not something the agent should act on.
    if (
      result.exit === true ||
      (result.approved === true && !result.feedback) ||
      result.nothingToSend === true
    ) {
      return;
    }

    if (result.feedback && hasText(sessionId)) {
      // The agent the user is talking to reads the feedback, not OpenCode's
      // default agent (#1612). Unknown leaves the prompt unnamed as before.
      let sessionAgent: string | undefined;
      try {
        const response = await client.session?.messages?.({
          path: { id: sessionId },
        });
        sessionAgent = readLastUserAgent(response?.data);
      } catch {
        sessionAgent = undefined;
      }
      const agent = await resolveAddressableAgent({
        client,
        ...(sessionAgent === undefined ? {} : { agent: sessionAgent }),
        ...(directory === undefined ? {} : { directory }),
      });
      // A bundle names every file of the review, in order.
      const singleHeader = isFolder ? "Folder" : "File";
      const fileHeader = bundleFiles ? "Files" : singleHeader;
      const targetText = bundleFiles
        ? annotateBundleTargetText(bundleFiles.map((file) => file.path))
        : absolutePath;
      const text =
        result.approved === true
          ? getAnnotateApprovedWithNotesPrompt("opencode", undefined, {
              context: `${fileHeader}: ${targetText}`,
              feedback: result.feedback,
            })
          : getAnnotateFileFeedbackPrompt("opencode", undefined, {
              fileHeader,
              filePath: targetText,
              feedback: result.feedback,
            });
      await deliverOpenCodePrompt({
        client,
        prompt: {
          path: { id: sessionId },
          body: {
            ...(hasText(agent) && { agent }),
            parts: [
              {
                type: "text",
                text,
              },
            ],
          },
        },
        failureMessage:
          result.approved === true
            ? "Could not deliver approved annotation notes to the OpenCode session."
            : "Could not deliver annotation feedback to the OpenCode session.",
      });
    }
  };
  await deliverFeedback();
};

/**
 * Handle /plannotator-last command.
 * Called from command.execute.before — returns approval-aware feedback so the
 * caller can choose the correct prompt semantics before injecting it.
 */
export const handleAnnotateLastCommand = async (
  event: CommandEvent,
  deps: CommandDeps
): Promise<{ approved: boolean; feedback: string; agent?: string } | null> => {
  const {
    client,
    htmlContent,
    getSharingEnabled,
    getShareBaseUrl,
    getPasteApiUrl,
    directory,
  } = deps;
  const startServer = deps.startAnnotateServer ?? startAnnotateServer;

  const rawArgs = readEventArguments(event, true);
  // Support --gate on /plannotator-last (Stop-hook review-gate pattern).
  const { gate } = parseAnnotateArgs(rawArgs);

  const sessionId = readEventSessionId(event);
  if (!hasText(sessionId)) {
    client.app.log({ level: "error", message: "No active session." });
    return null;
  }

  // Fetch messages from session
  const messagesResponse = await client.session.messages({
    path: { id: sessionId },
  });
  const messages = messagesResponse.data;

  const collectRecentMessages = () => {
    const RECENT_LIMIT = 25;
    const recentMessages: {
      messageId: string;
      text: string;
      timestamp?: string;
    }[] = [];
    // Who wrote each candidate message (#1612), kept beside the payload rather
    // than in it: the annotate server has no use for it.
    const messageAgents: { messageId: string; agent?: string }[] = [];
    if (messages) {
      for (
        let i = messages.length - 1;
        i >= 0 && recentMessages.length < RECENT_LIMIT;
        i -= 1
      ) {
        const msg = assistantMessage(messages[i]);
        if (!msg) {
          continue;
        }
        const { textParts } = msg;
        if (textParts.length === 0) {
          continue;
        }
        const messageId = msg.id ?? `opencode-${i}`;
        const { timestamp } = msg;
        recentMessages.push({
          messageId,
          text: textParts.join("\n"),
          ...(timestamp === undefined ? {} : { timestamp }),
        });
        const messageAgent = readMessageAgent(msg.info);
        messageAgents.push({
          messageId,
          ...(messageAgent === undefined ? {} : { agent: messageAgent }),
        });
      }
    }
    return { recentMessages, messageAgents };
  };
  const { recentMessages, messageAgents } = collectRecentMessages();

  const lastText = recentMessages[0]?.text ?? null;
  if (!hasText(lastText)) {
    client.app.log({
      level: "error",
      message: "No assistant message found in session.",
    });
    return null;
  }

  client.app.log({
    level: "info",
    message: "Opening annotation UI for last message...",
  });

  const pickerMessages = recentMessages.length > 1 ? recentMessages : undefined;

  const lastProject = (await detectProjectName()) ?? undefined;
  const lastShareBaseUrl = getShareBaseUrl();
  const lastPasteApiUrl = getPasteApiUrl();
  const server = await startServer({
    markdown: lastText,
    filePath: "last-message",
    origin: "opencode",
    mode: "annotate-last",
    ...(lastProject === undefined ? {} : { project: lastProject }),
    ...(pickerMessages === undefined ? {} : { recentMessages: pickerMessages }),
    sharingEnabled: await getSharingEnabled(),
    ...(lastShareBaseUrl === undefined
      ? {}
      : { shareBaseUrl: lastShareBaseUrl }),
    ...(lastPasteApiUrl === undefined ? {} : { pasteApiUrl: lastPasteApiUrl }),
    gate,
    approvalNotesSupported: true,
    htmlContent,
    onReady: (url, isRemote, port) => {
      void handleAnnotateServerReady(url, isRemote, port);
      announceSessionUrl(client, "annotation UI", url);
    },
  });

  const result = await server.waitForDecision();
  await Bun.sleep(1500);
  server.stop();

  if (
    result.exit === true ||
    (result.approved === true && !result.feedback) ||
    result.nothingToSend === true
  ) {
    return null;
  }

  if (!result.feedback) {
    return null;
  }

  // The agent that wrote the annotated message answers the feedback (#1612);
  // unknown or no longer addressable leaves the prompt unnamed as before.
  const resolvedMessageAgent = resolveAnnotatedMessageAgent(
    messageAgents,
    result
  );
  const agent = await resolveAddressableAgent({
    client,
    ...(resolvedMessageAgent === undefined
      ? {}
      : { agent: resolvedMessageAgent }),
    ...(directory === undefined ? {} : { directory }),
  });
  return {
    approved: Boolean(result.approved),
    feedback: result.feedback,
    ...(hasText(agent) && { agent }),
  };
};
