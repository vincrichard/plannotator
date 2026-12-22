import { BaseSession, messageQueue } from "./base-session.ts";
import type {
  SessionBridge,
  SessionBridgeStatus,
  SessionBridgeSink,
  SessionBridgeProvider,
  SessionBridgeAskMode,
} from "./session-bridge.ts";
import { hasValue, fromCallback, required } from "./types.ts";
import type { AIMessage, AIQueryOptions, AIContext } from "./types.ts";
/**
 * Context builders — translate Plannotator review state into system prompts
 * that give the AI session the right background for answering questions.
 *
 * These are provider-agnostic: any AIProvider implementation can use them
 * to build the system prompt it needs.
 */

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Build a system prompt from the given context.
 *
 * The prompt tells the AI:
 * - What role it plays (plan reviewer, code reviewer, etc.)
 * - The content it should reference (plan markdown, diff patch, file)
 * - Any annotations the user has already made
 * - That it's operating inside Plannotator (not a general coding session)
 */
export const buildSystemPrompt = (ctx: AIContext): string => {
  switch (ctx.mode) {
    case "plan-review": {
      return buildPlanReviewPrompt(ctx);
    }
    case "code-review": {
      return buildCodeReviewPrompt();
    }
    case "annotate": {
      return buildAnnotatePrompt(ctx);
    }
    default: {
      throw new Error("Unknown AI context mode");
    }
  }
};

/**
 * Build a compact context summary suitable for injecting into a fork prompt.
 *
 * When forking from a parent session, we don't need a full system prompt
 * (the parent's history already provides context). Instead, we inject a
 * short "you are now in Plannotator" preamble with the relevant content.
 */
export const buildForkPreamble = (ctx: AIContext): string => {
  const lines: string[] = [
    "The user is now reviewing your work in Plannotator and has a question.",
    "Answer the user's message directly and concisely based on the conversation " +
      "history and the context below. Do not re-review or summarize the work unless they ask.",
    "",
  ];

  switch (ctx.mode) {
    case "plan-review": {
      lines.push("## Current Plan Under Review");
      if (hasValue(ctx.plan.version)) {
        const total = hasValue(ctx.plan.totalVersions)
          ? ` of ${ctx.plan.totalVersions}`
          : "";
        lines.push(`Plan version: ${ctx.plan.version}${total}`);
      }
      if (hasValue(ctx.plan.project)) {
        lines.push(`Project: ${ctx.plan.project}`);
      }
      lines.push("", truncate(ctx.plan.plan, MAX_PLAN_CHARS));
      if (hasValue(ctx.plan.annotations)) {
        lines.push("", "## User Annotations So Far", ctx.plan.annotations);
      }
      break;
    }
    case "code-review": {
      if (hasValue(ctx.review.filePath)) {
        lines.push(`## Reviewing: ${ctx.review.filePath}`);
      }
      if (hasValue(ctx.review.selectedCode)) {
        lines.push(
          "",
          "### Selected Code",
          "```",
          ctx.review.selectedCode,
          "```"
        );
      }
      if (ctx.review.lineRange) {
        const { start, end, side } = ctx.review.lineRange;
        lines.push(`Lines ${start}-${end} (${side} side)`);
      }
      lines.push(
        "",
        "## Diff Patch",
        "```diff",
        truncate(ctx.review.patch, MAX_DIFF_CHARS),
        "```"
      );
      if (hasValue(ctx.review.annotations)) {
        lines.push("", "## User Annotations So Far", ctx.review.annotations);
      }
      break;
    }
    case "annotate": {
      lines.push(`## Annotating: ${ctx.annotate.filePath}`);
      if (ctx.annotate.bundlePosition) {
        lines.push(
          `File ${ctx.annotate.bundlePosition.index} of ${ctx.annotate.bundlePosition.total} in a review of several files.`
        );
      }
      if (hasValue(ctx.annotate.sourceInfo)) {
        lines.push(`Source: ${ctx.annotate.sourceInfo}`);
      }
      if (ctx.annotate.renderAs) {
        lines.push(`Render mode: ${ctx.annotate.renderAs}`);
      }
      if (ctx.annotate.sourceConverted === true) {
        lines.push(
          "Note: this content was converted before annotation, so source line numbers may not match the original document."
        );
      }
      lines.push("", truncate(ctx.annotate.content, MAX_PLAN_CHARS));
      if (hasValue(ctx.annotate.annotations)) {
        lines.push("", "## User Annotations So Far", ctx.annotate.annotations);
      }
      break;
    }
    default: {
      break;
    }
  }

  return lines.join("\n");
};

/**
 * Build the effective prompt for a query, prepending a preamble on the first
 * message. Used by providers that inject context via the prompt itself (Codex,
 * Pi) rather than a separate system-prompt channel (Claude).
 */
export const buildEffectivePrompt = (
  userPrompt: string,
  preamble: string | null,
  firstQuerySent: boolean
): string => {
  if (!firstQuerySent && hasValue(preamble)) {
    return `${preamble}\n\n---\n\nUser question: ${userPrompt}`;
  }
  return userPrompt;
};

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const MAX_PLAN_CHARS = 60_000;
const MAX_DIFF_CHARS = 40_000;

/**
 * Leading instruction for every Ask AI session. Ask AI is a chat assistant —
 * it must respond to the user's message, not launch an unprompted review of the
 * material it was given for context.
 */
const ANSWER_DIRECTLY =
  "You are a helpful assistant inside Plannotator. Respond to the user's message directly and concisely. " +
  "The material below is context for what the user is looking at — do NOT review, summarize, or critique it unless the user's message asks you to. " +
  "Only investigate further (read files, run git) if the user's question actually requires it.";

const truncate = (text: string, max: number): string => {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}\n\n... [truncated for context window]`;
};

const buildPlanReviewPrompt = (
  ctx: Extract<AIContext, { mode: "plan-review" }>
): string => {
  const sections: string[] = [
    ANSWER_DIRECTLY,
    "",
    "The user is reviewing an implementation plan in Plannotator.",
    "",
    "## Plan Under Review",
  ];

  if (hasValue(ctx.plan.version)) {
    const total = hasValue(ctx.plan.totalVersions)
      ? ` of ${ctx.plan.totalVersions}`
      : "";
    sections.push(`Plan version: ${ctx.plan.version}${total}`);
  }

  if (hasValue(ctx.plan.project)) {
    sections.push(`Project: ${ctx.plan.project}`);
  }

  sections.push("", truncate(ctx.plan.plan, MAX_PLAN_CHARS));

  if (hasValue(ctx.plan.previousPlan)) {
    sections.push(
      "",
      "## Previous Plan Version (for reference)",
      truncate(ctx.plan.previousPlan, MAX_PLAN_CHARS / 2)
    );
  }

  if (hasValue(ctx.plan.annotations)) {
    sections.push("", "## User Annotations", ctx.plan.annotations);
  }

  return sections.join("\n");
};

/**
 * Code-review system prompt: role only. The actual changeset and how to inspect
 * it are NOT in the system prompt — they ride on the user's messages, where the
 * review server's shared agent-review prompt machine describes the *current*
 * view (a git command to run, or the diff inline for modes git can't reproduce)
 * and the client latches it on. See packages/server/review.ts
 * `buildCurrentAiReviewContext` and packages/ui/utils/ai-prompt.ts.
 */
const buildCodeReviewPrompt = (): string =>
  [
    ANSWER_DIRECTLY,
    "",
    "The user is reviewing a set of code changes in Plannotator. Their messages " +
      "describe the changeset under review and how to inspect it — either a git " +
      "command to run, or the diff inline.",
  ].join("\n");

const buildAnnotatePrompt = (
  ctx: Extract<AIContext, { mode: "annotate" }>
): string => {
  const sections: string[] = [
    ANSWER_DIRECTLY,
    "",
    "The user is annotating a markdown document in Plannotator.",
    "",
    `## Document: ${ctx.annotate.filePath}`,
  ];

  if (ctx.annotate.bundlePosition) {
    sections.push(
      `File ${ctx.annotate.bundlePosition.index} of ${ctx.annotate.bundlePosition.total} in a review of several files.`
    );
  }

  if (hasValue(ctx.annotate.sourceInfo)) {
    sections.push(`Source: ${ctx.annotate.sourceInfo}`);
  }

  if (ctx.annotate.renderAs) {
    sections.push(`Render mode: ${ctx.annotate.renderAs}`);
  }

  if (ctx.annotate.sourceConverted === true) {
    sections.push(
      "Note: this content was converted before annotation, so source line numbers may not match the original document."
    );
  }

  sections.push("", truncate(ctx.annotate.content, MAX_PLAN_CHARS));

  if (hasValue(ctx.annotate.annotations)) {
    sections.push("", "## User Annotations", ctx.annotate.annotations);
  }

  return sections.join("\n");
};
/** Error codes the client turns into actions (busy choice, fallback). */
export const SESSION_BRIDGE_ERROR = {
  agentBusy: "agent_busy",
  blocked: "session_blocked",
  gone: "session_gone",
  inFlight: "ask_in_flight",
  failed: "session_ask_failed",
  takenOver: "session_taken_over",
} as const;

/**
 * The note shown under a partial answer whose turn another message took over.
 * Neutral: most hosts cannot tell the person typing from another extension's
 * steer or a peer session's message.
 */
export const SESSION_ASK_TAKEN_OVER_TEXT =
  "Another message entered this session while it was answering, so the rest of the reply went to that message.";

// ---------------------------------------------------------------------------
// Message shape
// ---------------------------------------------------------------------------

export const SESSION_ASK_HEADER =
  "[Plannotator Ask AI] A question from the reviewer in Plannotator. Answer it briefly, here in the session. Do not edit files or start new work unless the question asks you to.";

/**
 * Added to a transient (quick-answer) question. The host answers from the
 * session's context in one completion: a tool call there yields no answer at
 * all, and a tool call the session is waiting on may still look unfinished.
 */
export const SESSION_ASK_TRANSIENT_NOTE =
  "Answer in plain text only. Tools are not available for this reply, so do not call any. If a tool call of yours looks unfinished, it is still waiting on this review.";

const describeSurface = (context: AIContext): string | null => {
  switch (context.mode) {
    case "code-review": {
      return "Surface: code review";
    }
    case "plan-review": {
      return "Surface: plan review";
    }
    case "annotate": {
      const { filePath, sourceInfo, bundlePosition } = context.annotate;
      if (filePath === "last-message") {
        return "Surface: annotating your last message";
      }
      const where =
        hasValue(sourceInfo) && /^https?:\/\//iu.test(sourceInfo)
          ? sourceInfo
          : filePath;
      // A review of several files names the open file's place in it.
      const position = bundlePosition
        ? `, file ${bundlePosition.index} of ${bundlePosition.total}`
        : "";
      return where
        ? `Surface: annotating ${where}${position}`
        : "Surface: annotating a document";
    }
    default: {
      return null;
    }
  }
};

/**
 * Opens the reviewer's unsubmitted annotations (#1748). The session that
 * receives an Ask is the agent the review is for, with its tools, so drafts
 * are framed as read-only context and never in the submitted-feedback format:
 * the reviewer sends them, as feedback, when ready.
 */
export const SESSION_ASK_DRAFTS_LABEL =
  "[Draft annotations the reviewer has not submitted yet. They are context for the question only. Do not act on them; the reviewer will send them when ready. This list replaces any draft list sent earlier.]";

/** Closes the draft list, so the question after it reads as the question. */
export const SESSION_ASK_DRAFTS_END = "[End of draft annotations]";

/** Sent once when every draft the session saw earlier was removed. */
export const SESSION_ASK_DRAFTS_CLEARED =
  "[The reviewer has no draft annotations now. Disregard any draft list sent earlier.]";

/** Upper bound on the draft list in one question; a longer one is cut. */
export const MAX_SESSION_ASK_DRAFTS_CHARS = 16_000;

/** Text inside a draft list that reads like the end marker. */
const DRAFTS_END_LOOKALIKE =
  /\[\s*end\s+of\s+(?:the\s+)?draft\s+annotations?\b[^\]\n]*\]/giu;

const formatDraftBlock = (
  draftAnnotations: string | undefined
): string | null => {
  if (draftAnnotations === undefined) {
    return null;
  }
  // The list's own text cannot close the frame early, in any spelling a
  // reader would take for the end marker (case, spacing, a suffix).
  let list = draftAnnotations
    .replaceAll(DRAFTS_END_LOOKALIKE, "(quoted: end of draft annotations)")
    .trim();
  if (!list) {
    return SESSION_ASK_DRAFTS_CLEARED;
  }
  if (list.length > MAX_SESSION_ASK_DRAFTS_CHARS) {
    list = `${list.slice(0, MAX_SESSION_ASK_DRAFTS_CHARS)}\n… (the rest of the draft list was cut)`;
  }
  return [SESSION_ASK_DRAFTS_LABEL, list, SESSION_ASK_DRAFTS_END].join("\n");
};

/**
 * The message the session receives. There is no system prompt: the host's own
 * prompt is in effect, so the header carries the framing. `draftAnnotations`
 * (the reviewer's unsubmitted annotations, when they changed since the session
 * last saw them) rides in its read-only frame between the surface and the
 * question, so the question stays the last thing the session reads.
 */
export const formatSessionAskText = (
  context: AIContext,
  prompt: string,
  mode: SessionBridgeAskMode = "turn",
  draftAnnotations?: string
): string => {
  const surface = describeSurface(context);
  const note = mode === "transient" ? SESSION_ASK_TRANSIENT_NOTE : null;
  const drafts = formatDraftBlock(draftAnnotations);
  return [
    SESSION_ASK_HEADER,
    note,
    surface,
    "",
    drafts,
    drafts === null ? null : "",
    prompt.trim(),
  ]
    .filter((line) => line !== null)
    .join("\n");
};
const questionMode = (
  bridge: SessionBridge,
  status: SessionBridgeStatus
): SessionBridgeAskMode | undefined => {
  if (bridge.modes.turn && status !== "blocked") {
    return "turn";
  }
  return bridge.modes.transient ? "transient" : undefined;
};
type WaitOutcome = "ready" | "gone" | "blocked" | "aborted";

const readStatus = (bridge: SessionBridge): SessionBridgeStatus => {
  try {
    return bridge.status();
  } catch {
    return "gone";
  }
};

const waitUntilReady = async (
  bridge: SessionBridge,
  signal: AbortSignal,
  pollMs: number
): Promise<WaitOutcome> =>
  await fromCallback((resolve) => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const finish = (outcome: WaitOutcome) => {
      if (timer) {
        clearInterval(timer);
      }
      signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const onAbort = () => {
      finish("aborted");
    };
    const check = (): boolean => {
      if (signal.aborted) {
        finish("aborted");
        return true;
      }
      const status = readStatus(bridge);
      if (status === "busy") {
        return false;
      }
      finish(status);
      return true;
    };
    if (check()) {
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    timer = setInterval(() => {
      check();
    }, pollMs);
  });

/** A tiny single-consumer async queue that also closes on abort. */
const errorMessage = (code: string, error: string): AIMessage => ({
  type: "error",
  code,
  error,
});

const GONE_TEXT =
  "This session is no longer available (it was closed, replaced, or resumed elsewhere).";
const BLOCKED_TEXT =
  "This session is waiting on this Plannotator decision, so it cannot answer right now.";
const BUSY_TEXT = "The session is busy with another turn.";

export class SessionBridgeSession extends BaseSession {
  private readonly provider: SessionBridgeProvider;
  private readonly context: AIContext;

  constructor(provider: SessionBridgeProvider, context: AIContext) {
    super({ parentSessionId: null });
    this.provider = provider;
    this.context = context;
  }

  private async *waitForTurn(
    signal: AbortSignal,
    options?: AIQueryOptions
  ): AsyncGenerator<AIMessage, boolean> {
    const { provider } = this;
    const { bridge } = provider;
    const policy = options?.busyPolicy;
    if (!policy || (policy === "interrupt" && !bridge.interrupt)) {
      yield errorMessage(SESSION_BRIDGE_ERROR.agentBusy, BUSY_TEXT);
      return false;
    }
    if (policy === "interrupt") {
      yield { type: "status", status: "interrupting" };
      try {
        await required(bridge.interrupt)();
      } catch (error) {
        yield errorMessage(
          SESSION_BRIDGE_ERROR.failed,
          `Could not interrupt the session: ${error instanceof Error ? error.message : String(error)}`
        );
        return false;
      }
    } else {
      yield { type: "status", status: "waiting" };
    }
    const outcome = await waitUntilReady(
      bridge,
      signal,
      provider.pollIntervalMs
    );
    if (outcome === "aborted") {
      return false;
    }
    if (outcome === "gone") {
      yield errorMessage(SESSION_BRIDGE_ERROR.gone, GONE_TEXT);
      return false;
    }
    if (outcome === "blocked") {
      yield errorMessage(SESSION_BRIDGE_ERROR.blocked, BLOCKED_TEXT);
      return false;
    }
    yield { type: "status", status: "running" };
    return true;
  }
  async *query(
    prompt: string,
    options?: AIQueryOptions
  ): AsyncIterable<AIMessage> {
    const started = this.startQuery();
    if (!started) {
      yield BaseSession.BUSY_ERROR;
      return;
    }
    const { gen, signal } = started;
    const { provider } = this;
    const { bridge } = provider;

    if (!provider.claim(this)) {
      this.endQuery(gen);
      yield errorMessage(
        SESSION_BRIDGE_ERROR.inFlight,
        "Another question to this session is still running. Wait for it, or stop it first."
      );
      return;
    }

    try {
      const status = readStatus(bridge);
      if (status === "gone") {
        yield errorMessage(SESSION_BRIDGE_ERROR.gone, GONE_TEXT);
        return;
      }

      const mode = questionMode(bridge, status);
      if (!mode) {
        yield errorMessage(SESSION_BRIDGE_ERROR.blocked, BLOCKED_TEXT);
        return;
      }

      if (
        mode === "turn" &&
        status === "busy" &&
        !(yield* this.waitForTurn(signal, options))
      ) {
        return;
      }

      if (signal.aborted) {
        return;
      }

      const queue = messageQueue();
      let settled = false;
      let toolCount = 0;
      const settle = (message: AIMessage) => {
        if (settled) {
          return;
        }
        settled = true;
        queue.push(message);
        queue.close();
      };
      const sink: SessionBridgeSink = {
        delta: (text) => {
          if (!settled && text) {
            queue.push({ type: "text_delta", delta: text });
          }
        },
        tool: (name) => {
          if (settled) {
            return;
          }
          toolCount += 1;
          queue.push({
            type: "tool_use",
            toolName: name,
            toolInput: {},
            toolUseId: `${this.id}:${gen}-tool-${toolCount}`,
          });
        },
        done: (answer) => {
          settle({
            type: "result",
            sessionId: this.id,
            success: true,
            result: answer,
          });
        },
        error: (code, message) => {
          if (code === "aborted") {
            settled = true;
            queue.close();
            return;
          }
          const responses = {
            gone: [SESSION_BRIDGE_ERROR.gone, GONE_TEXT],
            blocked: [SESSION_BRIDGE_ERROR.blocked, BLOCKED_TEXT],
            busy: [SESSION_BRIDGE_ERROR.agentBusy, BUSY_TEXT],
            taken_over: [
              SESSION_BRIDGE_ERROR.takenOver,
              SESSION_ASK_TAKEN_OVER_TEXT,
            ],
            failed: [
              SESSION_BRIDGE_ERROR.failed,
              "The session could not answer.",
            ],
          } as const;
          const [errorCode, fallback] = responses[code];
          settle(errorMessage(errorCode, (message ?? "") || fallback));
        },
      };
      const onAbort = () => {
        settled = true;
        queue.close();
      };
      signal.addEventListener("abort", onAbort, { once: true });

      // The host sees an abort only when the reviewer stopped THIS question.
      // After the runtime detached (decision / shutdown) a running turn is
      // left alone; only an undelivered question is dropped.
      const hostAbort = new AbortController();
      signal.addEventListener(
        "abort",
        () => {
          if (!provider.isClosing) {
            hostAbort.abort();
          }
        },
        { once: true }
      );

      try {
        bridge.ask(
          {
            askId: `${this.id}:${gen}`,
            text: formatSessionAskText(
              this.context,
              prompt,
              mode,
              options?.draftAnnotations
            ),
            mode,
          },
          sink,
          hostAbort.signal
        );
      } catch (error) {
        sink.error(
          "failed",
          error instanceof Error ? error.message : String(error)
        );
      }

      try {
        for await (const message of queue.drain()) {
          yield message;
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    } finally {
      provider.release(this);
      this.endQuery(gen);
    }
  }
}
