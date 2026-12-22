import type { SessionBridge } from "@plannotator/ai/session-bridge";
import {
  waitForPlanReviewCloseDelay,
  waitForPlanReviewDecision,
} from "@plannotator/shared/plan-review-lifecycle";
import {
  getAnnotateApprovedWithNotesPrompt,
  getAnnotateMessageFeedbackPrompt,
} from "@plannotator/shared/prompts";

import type { OpenCodeClient } from "./cli-bridge";
import type { CommandDeps, CommandEvent } from "./commands";
import { recoverNativeFetchConstructors } from "./fetch-shim";
import { deliverOpenCodePrompt } from "./prompt-delivery-error";
import { hasText } from "./values";

export interface EmbeddedPlanReviewInput {
  client: NonNullable<
    Parameters<
      typeof import("@plannotator/server").startPlannotatorServer
    >[0]["opencodeClient"]
  >;
  planContent: string;
  sharingEnabled: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
  htmlContent: string;
  timeoutSeconds: number | null;
  abortSignal?: AbortSignal;
  logReady: (url: string, isRemote: boolean, port: number) => void;
  /** "Ask this session": in-process bridge to the session (quick answers while the plan waits). */
  sessionBridge?: SessionBridge;
  /** The host can register the `plannotator` tool: serverConfig advertises its switch. */
  opencodeToolCapable?: boolean;
}

export interface EmbeddedPlanReviewResult {
  approved: boolean;
  feedback?: string;
  savedPath?: string;
  agentSwitch?: string;
  answersOnly?: boolean;
}

const loadPlanServer = async () => {
  recoverNativeFetchConstructors();
  return await import("@plannotator/server");
};

const loadCommandHandlers = async () => {
  recoverNativeFetchConstructors();
  return await import("./commands");
};

export const deliverEmbeddedAnnotateMessagePrompt = async (input: {
  client: OpenCodeClient;
  sessionId: string;
  approved: boolean;
  feedback: string;
  /** The agent that wrote the annotated message, when known and addressable (#1612). */
  agent?: string;
}): Promise<void> => {
  const text = input.approved
    ? getAnnotateApprovedWithNotesPrompt("opencode", undefined, {
        feedback: input.feedback,
      })
    : getAnnotateMessageFeedbackPrompt("opencode", undefined, {
        feedback: input.feedback,
      });

  await deliverOpenCodePrompt({
    client: input.client,
    prompt: {
      path: { id: input.sessionId },
      body: {
        ...(hasText(input.agent) && { agent: input.agent }),
        parts: [{ type: "text", text }],
      },
    },
    failureMessage: input.approved
      ? "Could not deliver approved annotation notes to the OpenCode session."
      : "Could not deliver annotation feedback to the OpenCode session.",
  });
};

export const runEmbeddedPlanReview = async (
  input: EmbeddedPlanReviewInput
): Promise<EmbeddedPlanReviewResult> => {
  input.abortSignal?.throwIfAborted();
  const { startPlannotatorServer, handleServerReady } = await loadPlanServer();
  const server = await startPlannotatorServer({
    plan: input.planContent,
    origin: "opencode",
    sharingEnabled: input.sharingEnabled,
    ...(input.shareBaseUrl === undefined
      ? {}
      : { shareBaseUrl: input.shareBaseUrl }),
    ...(input.pasteApiUrl === undefined
      ? {}
      : { pasteApiUrl: input.pasteApiUrl }),
    htmlContent: input.htmlContent,
    opencodeClient: input.client,
    ...(input.sessionBridge === undefined
      ? {}
      : { sessionBridge: input.sessionBridge }),
    ...(input.opencodeToolCapable === true
      ? { opencodeToolCapable: true }
      : {}),
    onReady: async (url, isRemote, port) => {
      await handleServerReady(url, isRemote, port);
      input.logReady(url, isRemote, port);
    },
  });

  const timeoutMs =
    input.timeoutSeconds === null ? null : input.timeoutSeconds * 1000;
  try {
    const result = await waitForPlanReviewDecision({
      waitForDecision: server.waitForDecision,
      timeoutMs,
      timeoutResult: {
        approved: false,
        feedback: `[Plannotator] No response within ${input.timeoutSeconds} seconds. Port released automatically. Please call submit_plan again.`,
      },
      ...(input.abortSignal === undefined ? {} : { signal: input.abortSignal }),
    });

    await waitForPlanReviewCloseDelay(1500, input.abortSignal);
    return result;
  } finally {
    await server.stop();
  }
};

export const handleEmbeddedCommand = async (
  command: string,
  event: CommandEvent,
  deps: CommandDeps
): Promise<{
  approved?: boolean;
  feedback?: string | null;
  agent?: string;
}> => {
  const {
    handleReviewCommand,
    handleAnnotateCommand,
    handleAnnotateLastCommand,
  } = await loadCommandHandlers();

  if (command === "plannotator-last") {
    return (await handleAnnotateLastCommand(event, deps)) ?? {};
  }

  if (command === "plannotator-annotate") {
    await handleAnnotateCommand(event, deps);
    return {};
  }

  if (command === "plannotator-review") {
    await handleReviewCommand(event, deps);
    return {};
  }

  return {};
};
