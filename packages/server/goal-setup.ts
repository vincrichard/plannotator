import { fromCallback } from "@plannotator/ai/types";
import { isRecord, requireRecord, required } from "@plannotator/core/project";
/**
 * Goal Setup Server
 *
 * Serves the Plannotator shell in a goal-setup mode for the setup-goal skill.
 * The interview and facts phases use the same endpoint surface so agents can
 * launch a browser session, wait, and receive a structured JSON result.
 */
import type { Origin } from "@plannotator/shared/agents";
import {
  appHtmlResponse,
  likelyAppHtmlEncoding,
  prewarmAppHtml,
} from "@plannotator/shared/app-html";
import { isFaviconStyle } from "@plannotator/shared/favicon";
import {
  createFactsResult,
  createInterviewResult,
} from "@plannotator/shared/goal-setup";
import type {
  GoalSetupBundle,
  GoalSetupFactResult,
  GoalSetupQuestionAnswer,
  GoalSetupResult,
} from "@plannotator/shared/goal-setup";

import { agentToolHostForServer } from "./ai-runtime";
import { isWSL } from "./browser";
import { detectGitUser, getServerConfig, saveConfig } from "./config";
import {
  isRemoteSession,
  getServerHostname,
  startBunServerOnAvailablePort,
  buildAdvertisedUrl,
} from "./remote";
import { getRepoInfo } from "./repo";
import { createRequestHostGuard } from "./request-host-guard";
import { handleFavicon, handleImage, handleUpload } from "./shared-handlers";

export { handleServerReady as handleGoalSetupServerReady } from "./shared-handlers";

export interface GoalSetupServerOptions {
  bundle: GoalSetupBundle;
  htmlContent: string;
  origin?: Origin;
  onReady?: (url: string, isRemote: boolean, port: number) => void;
}

export interface GoalSetupServerResult {
  port: number;
  url: string;
  isRemote: boolean;
  waitForDecision: () => Promise<{
    result?: GoalSetupResult;
    exit?: boolean;
  }>;
  stop: () => void;
}

export const startGoalSetupServer = async (
  options: GoalSetupServerOptions
): Promise<GoalSetupServerResult> => {
  const { bundle, htmlContent, origin = "claude-code", onReady } = options;
  const isRemote = isRemoteSession();
  const wslFlag = await isWSL();
  const repoInfo = await getRepoInfo();
  const gitUser = detectGitUser();

  let settled = false;
  let resolveDecision: (result: {
    result?: GoalSetupResult;
    exit?: boolean;
  }) => void;
  const decisionPromise = fromCallback<{
    result?: GoalSetupResult;
    exit?: boolean;
  }>((resolve) => {
    resolveDecision = resolve;
  });

  const resolveOnce = (result: {
    result?: GoalSetupResult;
    exit?: boolean;
  }) => {
    if (settled) {
      return;
    }
    settled = true;
    resolveDecision(result);
  };

  const requestHostGuard = createRequestHostGuard();
  const server = await startBunServerOnAvailablePort((port) =>
    Bun.serve({
      hostname: getServerHostname(),
      port,
      // Bun's default 10s idleTimeout kills long-running requests.
      idleTimeout: 0,

      async fetch(req) {
        // Host allowlist first, before any route (request-host-guard.ts).
        const hostRefusal = requestHostGuard.check(req);
        if (hostRefusal) {
          return hostRefusal;
        }

        const url = new URL(req.url);

        if (
          (url.pathname === "/api/plan" ||
            url.pathname === "/api/goal-setup") &&
          req.method === "GET"
        ) {
          return Response.json({
            plan: "",
            origin,
            mode: "goal-setup",
            goalSetup: bundle,
            repoInfo,
            projectRoot: process.cwd(),
            isWSL: wslFlag,
            serverConfig: getServerConfig(gitUser, agentToolHostForServer()),
            sharingEnabled: false,
          });
        }

        if (url.pathname === "/api/config" && req.method === "POST") {
          const saveSettings = async () => {
            try {
              const body = requireRecord(await req.json());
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
              if (body.conventionalComments !== undefined) {
                toSave.conventionalComments = body.conventionalComments;
              }
              if (body.conventionalLabels !== undefined) {
                toSave.conventionalLabels = body.conventionalLabels;
              }
              if (Object.keys(toSave).length > 0) {
                saveConfig(toSave);
              }
              return Response.json({ ok: true });
            } catch {
              return Response.json(
                { error: "Invalid request" },
                { status: 400 }
              );
            }
          };
          return await saveSettings();
        }

        if (url.pathname === "/api/image") {
          return await handleImage(req);
        }
        if (url.pathname === "/api/upload" && req.method === "POST") {
          return await handleUpload(req);
        }

        if (
          url.pathname === "/api/goal-setup/submit" &&
          req.method === "POST"
        ) {
          try {
            const body: unknown = await req.json();
            const result =
              bundle.stage === "interview"
                ? createInterviewResult(bundle, coerceAnswers(body))
                : createFactsResult(bundle, coerceFacts(body));
            resolveOnce({ result });
            return Response.json({ ok: true, result });
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "Failed to submit result";
            return Response.json({ error: message }, { status: 400 });
          }
        }

        if (url.pathname === "/api/exit" && req.method === "POST") {
          resolveOnce({ exit: true });
          return Response.json({ ok: true });
        }

        if (url.pathname === "/favicon.png") {
          return handleFavicon();
        }

        return await appHtmlResponse(req, htmlContent, isRemote);
      },

      error(err) {
        console.error("[plannotator] Goal setup server error:", err);
        return new Response(
          `Internal Server Error: ${err instanceof Error ? err.message : String(err)}`,
          { status: 500, headers: { "Content-Type": "text/plain" } }
        );
      },
    })
  );

  const port = required(server.port);
  const serverUrl = buildAdvertisedUrl(port);
  // Remote sessions serve the app page compressed (#1617); start the likely
  // encoding (gzip over plain http) now so the first load does not wait.
  if (isRemote) {
    prewarmAppHtml(htmlContent, likelyAppHtmlEncoding(false));
  }
  onReady?.(serverUrl, isRemote, port);

  return {
    port,
    url: serverUrl,
    isRemote,
    waitForDecision: async () => await decisionPromise,
    stop: () => {
      void server.stop();
    },
  };
};

const resultRows = (body: unknown, field: "answers" | "facts"): unknown[] => {
  if (!isRecord(body)) {
    return [];
  }
  if (Array.isArray(body[field])) {
    return body[field];
  }
  const nested = isRecord(body.result) ? body.result[field] : undefined;
  return Array.isArray(nested) ? nested : [];
};
const coerceAnswers = (body: unknown) =>
  resultRows(body, "answers").filter(
    (row): row is GoalSetupQuestionAnswer =>
      isRecord(row) &&
      typeof row.questionId === "string" &&
      typeof row.answer === "string" &&
      typeof row.customAnswer === "string" &&
      typeof row.completed === "boolean" &&
      Array.isArray(row.selectedOptionIds) &&
      row.selectedOptionIds.every((id) => typeof id === "string") &&
      (row.note === undefined || typeof row.note === "string") &&
      (row.skipped === undefined || typeof row.skipped === "boolean")
  );
const coerceFacts = (body: unknown) =>
  resultRows(body, "facts").filter(
    (row): row is GoalSetupFactResult =>
      isRecord(row) &&
      typeof row.id === "string" &&
      typeof row.text === "string" &&
      typeof row.accepted === "boolean" &&
      typeof row.removed === "boolean" &&
      typeof row.automatedVerification === "boolean" &&
      (row.comment === undefined || typeof row.comment === "string") &&
      (row.recommendedAutomatedVerification === undefined ||
        typeof row.recommendedAutomatedVerification === "boolean")
  );
