import { existsSync, readFileSync } from "node:fs";
/**
 * Plannotator Plugin for OpenCode
 *
 * POC: Edit-based submit_plan. The tool accepts line-range edits instead of
 * full plan text or file paths. A backing file is managed by the plugin;
 * the agent never touches it directly. On denial, the tool response includes
 * the plan with line numbers so the agent can target surgical edits.
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" for remote, "0"/"false" for local
 *   PLANNOTATOR_PORT   - Fixed port to use (default: random locally, 19432 for remote)
 *   PLANNOTATOR_PLAN_TIMEOUT_SECONDS - Max wait for approval (default: 345600, set 0 to disable)
 *   PLANNOTATOR_ALLOW_SUBAGENTS - Set to "1" to allow subagents to see submit_plan
 *

 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { tool } from "@opencode-ai/plugin";
import type { Hooks, Plugin } from "@opencode-ai/plugin";
import {
  loadConfig,
  resolveInboxReminder,
  resolveSharingEnabled,
} from "@plannotator/shared/config";
import { readImprovementHook } from "@plannotator/shared/improvement-hooks";
import { inboxAgentTool } from "@plannotator/shared/inbox/connection";
import { composeImproveContext } from "@plannotator/shared/pfm-reminder";

import { resolveValidatedTargetAgent } from "./agent-switch";
import type {
  OpenCodeBridgeContext,
  OpenCodePlanReviewResult,
} from "./cli-bridge";
import { handleCliCommand, runCliPlanReview } from "./cli-bridge";
import {
  appendCommandFeedback,
  CommandMessageAgents,
  createCommandTurnClient,
  resolveFeedbackTarget,
  retargetCommandMessage,
} from "./command-turn";
import type {
  CommandModelRef,
  FeedbackTarget,
  PendingCommandFeedback,
} from "./command-turn";
import type { CommandClient } from "./commands";
import {
  addInboxReminderOpenCode1,
  findInboxConnection,
  inboxToolArgs,
  openCode1AgentHasInbox,
} from "./inbox";
import {
  composeSystemPrompt,
  stripConflictingPlanModeRules,
} from "./plan-mode";
import { getPlanningPrompt } from "./planning-prompt";
import { shouldFallbackAfterEmbeddedError } from "./prompt-delivery-error";
import { announceSessionUrl } from "./session-url";
import { executeSubmitPlan } from "./submit-plan-executor";
import { hasText, isRecord } from "./values";
import {
  applyWorkflowConfig,
  isPlanningAgent,
  normalizeWorkflowOptions,
  shouldApplyToolDefinitionRewrites,
  shouldInjectFullPlanningPrompt,
  shouldInjectGenericPlanReminder,
  shouldModifyPrompts,
  shouldRegisterSubmitPlan,
} from "./workflow";
import type { RuntimeMode, PlannotatorOpenCodeOptions } from "./workflow";

// Lazy-load HTML at first use instead of embedding in the bundle.
// The two SPA files are ~20 MB combined — inlining them as string literals
// adds ~160ms to module parse time (see GitHub issue #410).
let _planHtml: string | null = null;
let _reviewHtml: string | null = null;
const moduleDir = import.meta.dirname;

const resolveBundledHtmlPath = (filename: string): string => {
  const candidates = [
    path.join(moduleDir, filename),
    path.join(moduleDir, "..", filename),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Could not find bundled HTML asset: ${filename}`);
};

const readBundledHtml = (filename: string): string =>
  readFileSync(resolveBundledHtmlPath(filename), "utf-8");

/** Best-effort warm of the sync cache. Never throws, on any failure. */
const preloadBundledHtml = (
  filename: string,
  assign: (html: string) => void
): void => {
  try {
    readFile(resolveBundledHtmlPath(filename), "utf-8")
      .then(assign)
      .catch(() => {
        /* A sync read retries on demand. */
      });
  } catch {
    // The asset is not on disk. The lazy getters raise a clear error if and
    // when a code path actually needs it.
  }
};

const getPlanHtml = (): string => {
  if (!hasText(_planHtml)) {
    _planHtml = readBundledHtml("plannotator.html");
  }
  return _planHtml;
};

const getReviewHtml = (): string => {
  if (!hasText(_reviewHtml)) {
    _reviewHtml = readBundledHtml("review-editor.html");
  }
  return _reviewHtml;
};

// 96 hours
const DEFAULT_PLAN_TIMEOUT_SECONDS = 345_600;

// ── Plugin ────────────────────────────────────────────────────────────────

const readObjectProperty = (value: unknown, key: string): unknown => {
  if (typeof value === "object" && value !== null && key in value) {
    return Reflect.get(value, key);
  }
  return undefined;
};

const getLastUserAgentFromMessages = (
  messages: { info?: { role?: string; agent?: string } }[] | undefined
): string | undefined => {
  if (!messages) {
    return undefined;
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.info?.role === "user" && typeof msg.info.agent === "string") {
      return msg.info.agent;
    }
  }
  return undefined;
};

const hasEmbeddedRuntime = (): boolean =>
  typeof globalThis.Bun?.serve === "function";

const shouldUseEmbeddedRuntime = (runtime: RuntimeMode): boolean =>
  runtime !== "cli" && hasEmbeddedRuntime();

const getEmbeddedRuntimeError = (): string =>
  'runtime "embedded" requires a Bun-hosted OpenCode plugin runtime. Use runtime "auto" or "cli" with this OpenCode host.';

type EmbeddedRuntimeModule = typeof import("./embedded");
const isEmbeddedModule = (value: unknown): value is EmbeddedRuntimeModule =>
  isRecord(value) &&
  typeof value.runEmbeddedPlanReview === "function" &&
  typeof value.handleEmbeddedCommand === "function" &&
  typeof value.deliverEmbeddedAnnotateMessagePrompt === "function";

const importEmbeddedRuntime = async (): Promise<EmbeddedRuntimeModule> => {
  const builtPath = path.join(moduleDir, "embedded.js");
  const specifier = existsSync(builtPath)
    ? pathToFileURL(builtPath).href
    : "./embedded";
  const loaded: unknown = await import(specifier);
  if (!isEmbeddedModule(loaded)) {
    throw new TypeError("Invalid embedded runtime module");
  }
  return loaded;
};

/** Run one OpenCode plan review in the configured runtime. */
const runPlanReview = async (input: {
  client: CommandClient;
  runtime: RuntimeMode;
  planContent: string;
  sharingEnabled: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
  htmlContent: string;
  timeoutSeconds: number | null;
  abortSignal: AbortSignal;
  cwd?: string;
  bridge: OpenCodeBridgeContext;
}): Promise<OpenCodePlanReviewResult> => {
  input.abortSignal.throwIfAborted();
  if (input.runtime === "embedded" && !hasEmbeddedRuntime()) {
    throw new Error(getEmbeddedRuntimeError());
  }

  if (shouldUseEmbeddedRuntime(input.runtime)) {
    try {
      const embedded = await importEmbeddedRuntime();
      return await embedded.runEmbeddedPlanReview({
        client: input.client,
        planContent: input.planContent,
        sharingEnabled: input.sharingEnabled,
        ...(input.shareBaseUrl === undefined
          ? {}
          : { shareBaseUrl: input.shareBaseUrl }),
        ...(input.pasteApiUrl === undefined
          ? {}
          : { pasteApiUrl: input.pasteApiUrl }),
        htmlContent: input.htmlContent,
        timeoutSeconds: input.timeoutSeconds,
        abortSignal: input.abortSignal,
        logReady: (url) => {
          announceSessionUrl(input.client, "plan review", url);
        },
      });
    } catch (error) {
      input.abortSignal.throwIfAborted();
      if (input.runtime === "embedded") {
        throw error;
      }
      try {
        void input.client.app.log({
          level: "error",
          message: `[Plannotator] Embedded runtime unavailable; falling back to CLI: ${error instanceof Error ? error.message : String(error)}`,
        });
      } catch {
        // Logging is best-effort.
      }
    }
  }

  return await runCliPlanReview({
    client: input.client,
    planContent: input.planContent,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    timeoutSeconds: input.timeoutSeconds,
    abortSignal: input.abortSignal,
    bridge: input.bridge,
  });
};

type HostAgent = NonNullable<
  Awaited<ReturnType<Parameters<Plugin>[0]["client"]["app"]["agents"]>>["data"]
>[number];
// SDK generations have different declarations for the same runtime domains.
const hasCommandAPI = (value: unknown): value is CommandClient =>
  isRecord(value) &&
  isRecord(value.app) &&
  typeof value.app.agents === "function" &&
  typeof value.app.log === "function" &&
  isRecord(value.session) &&
  typeof value.session.messages === "function" &&
  typeof value.session.prompt === "function";
const commandClient = (client: unknown): CommandClient => {
  if (!hasCommandAPI(client)) {
    throw new TypeError("OpenCode command API unavailable");
  }
  return client;
};

const allowSubagents = (): boolean => {
  const val = process.env.PLANNOTATOR_ALLOW_SUBAGENTS?.trim();
  return val === "1" || val === "true";
};

const getPlanTimeoutSeconds = (): number | null => {
  const raw = process.env.PLANNOTATOR_PLAN_TIMEOUT_SECONDS?.trim();
  if (!hasText(raw)) {
    return DEFAULT_PLAN_TIMEOUT_SECONDS;
  }

  const parsed = Number(/^[+-]?\d+/u.exec(raw)?.[0]);
  if (!Number.isFinite(parsed) || parsed < 0) {
    console.error(
      `[Plannotator] Invalid PLANNOTATOR_PLAN_TIMEOUT_SECONDS="${raw}". Using default ${DEFAULT_PLAN_TIMEOUT_SECONDS}s.`
    );
    return DEFAULT_PLAN_TIMEOUT_SECONDS;
  }

  if (parsed === 0) {
    return null;
  }
  return parsed;
};

const getPasteApiUrl = (): string | undefined =>
  hasText(process.env.PLANNOTATOR_PASTE_URL)
    ? process.env.PLANNOTATOR_PASTE_URL
    : undefined;

const getShareBaseUrl = (): string | undefined =>
  hasText(process.env.PLANNOTATOR_SHARE_URL)
    ? process.env.PLANNOTATOR_SHARE_URL
    : undefined;

const readModel = (value: unknown): CommandModelRef | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const modelID =
    typeof value?.modelID === "string" ? value.modelID : value?.id;
  return typeof value?.providerID === "string" &&
    typeof modelID === "string" &&
    value.providerID &&
    modelID
    ? { providerID: value.providerID, modelID }
    : undefined;
};

const PlannotatorPlugin: Plugin = async (
  ctx,
  rawOptions?: PlannotatorOpenCodeOptions
) => {
  const workflowOptions = normalizeWorkflowOptions(rawOptions);

  // Preload HTML in background: populates the sync cache before first use.
  // `resolveBundledHtmlPath` THROWS when the asset is absent, and it runs
  // synchronously here, outside the .catch that was meant to absorb exactly
  // that. An unbuilt checkout (or a partial install) therefore took down plugin
  // construction itself, before any code path that needs the HTML. A missing
  // asset must only fail the feature that reads it, which is what the lazy
  // getters already do.
  preloadBundledHtml("plannotator.html", (html) => {
    _planHtml = html;
  });
  preloadBundledHtml("review-editor.html", (html) => {
    _reviewHtml = html;
  });

  let cachedAgents: HostAgent[] | null = null;
  // Feedback a slash command put in its own message, waiting for `chat.message`
  // to give that message the agent/model/variant the feedback prompt would
  // have had. Keyed by session.
  const commandFeedback = new Map<string, PendingCommandFeedback>();
  // The agent each retargeted command message was built with, so later
  // commands still read the user's agent from it. See `CommandMessageAgents`.
  const commandMessageAgents = new CommandMessageAgents();

  /**
   * What OpenCode would have used for the old separate feedback prompt (agent
   * named or not, no model, no variant), read when the feedback is delivered:
   * before the command's own message exists, so the session's model is still
   * the one that prompt would have seen. Every read is best-effort; see
   * `resolveFeedbackTarget` for what a missing answer falls back to.
   */
  const resolveCommandFeedbackTarget = async (
    sessionID: string,
    namedAgent: string | undefined
  ): Promise<FeedbackTarget | undefined> => {
    const query = { query: { directory: ctx.directory } };
    const { client } = ctx;
    const [agents, config, session, providers] = await Promise.allSettled([
      client.app.agents(query),
      hasText(namedAgent)
        ? Promise.resolve(undefined)
        : client.config.get(query),
      client.session.get({ path: { id: sessionID }, ...query }),
      client.config.providers(query),
    ]);
    const resolveAgents = () => {
      const agentList =
        agents.status === "fulfilled" && Array.isArray(agents.value?.data)
          ? agents.value.data
          : [];
      const configured =
        config.status === "fulfilled"
          ? readObjectProperty(config.value?.data, "default_agent")
          : undefined;
      const defaultAgent =
        typeof configured === "string" ? configured : undefined;
      return { agentList, defaultAgent };
    };
    const { agentList, defaultAgent } = resolveAgents();
    // `currentModel`: the session's stored model, else the last user message's.
    const resolveSessionModel = async () => {
      let model =
        session.status === "fulfilled"
          ? readModel(readObjectProperty(session.value?.data, "model"))
          : undefined;
      if (!model) {
        try {
          const listing = await client.session.messages({
            path: { id: sessionID },
            ...query,
          });
          const messages = listing?.data;
          for (let i = (messages?.length ?? 0) - 1; i >= 0 && !model; i -= 1) {
            if (messages?.[i]?.info?.role === "user") {
              model = readModel(
                readObjectProperty(messages?.[i]?.info, "model")
              );
            }
          }
        } catch {
          // Leave it to the message's own model.
        }
      }
      return model;
    };
    const sessionModel = await resolveSessionModel();

    const providerList =
      providers.status === "fulfilled" &&
      Array.isArray(providers.value?.data?.providers)
        ? providers.value.data.providers
        : undefined;
    // How the old prompt picked its variant changed across 1.x (see
    // `agentVariantRule`), so the version matters. OpenCode 1 plugins get the
    // v1 SDK, whose `global` domain has only `event()`, so the running host's
    // version (`/global/health`) is out of reach; the session's own `version`
    // is used instead. It names the OpenCode that CREATED the session, which
    // differs only for a session resumed under another release.
    const sessionVersion =
      session.status === "fulfilled" ? session.value?.data?.version : undefined;
    const hostVersion =
      typeof sessionVersion === "string" ? sessionVersion : undefined;
    return resolveFeedbackTarget({
      ...(namedAgent === undefined ? {} : { namedAgent }),
      agents: agentList,
      ...(defaultAgent === undefined ? {} : { defaultAgent }),
      ...(sessionModel === undefined ? {} : { sessionModel }),
      ...(hostVersion === undefined ? {} : { hostVersion }),
      // `provider.getModel` in createUserMessage: an unknown model offers no
      // variants. Undefined only when the listing itself failed.
      modelVariants: (model) => {
        if (!providerList) {
          return providerList;
        }
        const entry = providerList.find(
          (provider) => provider?.id === model.providerID
        )?.models?.[model.modelID];
        const variants = readObjectProperty(entry, "variants");
        return isRecord(variants) ? Object.keys(variants) : [];
      },
    });
  };

  const getSharingEnabled = async (): Promise<boolean> => {
    try {
      const response = await ctx.client.config.get({
        query: { directory: ctx.directory },
      });
      const share = readObjectProperty(response?.data, "share");
      if (share !== undefined) {
        return share !== "disabled";
      }
    } catch {
      // Config read failed, fall through to env var / plannotator config
    }
    return resolveSharingEnabled(loadConfig());
  };

  const getOpenCodeAgents = async (): Promise<HostAgent[] | undefined> => {
    try {
      if (!cachedAgents) {
        const response = await ctx.client.app.agents({
          query: { directory: ctx.directory },
        });
        cachedAgents = response.data ?? [];
      }
      return cachedAgents;
    } catch {
      return undefined;
    }
  };

  const getBridgeContext = async (): Promise<OpenCodeBridgeContext> => {
    const shareBaseUrl = getShareBaseUrl();
    const pasteApiUrl = getPasteApiUrl();
    const agents = await getOpenCodeAgents();
    return {
      sharingEnabled: await getSharingEnabled(),
      ...(shareBaseUrl === undefined ? {} : { shareBaseUrl }),
      ...(pasteApiUrl === undefined ? {} : { pasteApiUrl }),
      ...(agents === undefined ? {} : { agents }),
    };
  };

  const plugin: Hooks = {
    config: async (opencodeConfig) => {
      applyWorkflowConfig(opencodeConfig, workflowOptions, allowSubagents());
      await Promise.resolve();
    },

    // Replace OpenCode's "STRICTLY FORBIDDEN" plan mode prompt with a version
    // that allows markdown file writing. OpenCode's original blocks ALL file edits,
    // but we need the agent to write plans, specs, docs, etc.
    "experimental.chat.messages.transform": async (input, output) => {
      if (!shouldModifyPrompts(workflowOptions)) {
        return;
      }

      const lastUserAgent = getLastUserAgentFromMessages(output.messages);
      if (
        workflowOptions.workflow === "plan-agent" &&
        !isPlanningAgent(lastUserAgent, workflowOptions)
      ) {
        return;
      }

      for (const message of output.messages) {
        if (message.info.role !== "user") {
          continue;
        }
        for (const part of message.parts) {
          if (
            part.type !== "text" ||
            !part.text?.includes("STRICTLY FORBIDDEN")
          ) {
            continue;
          }
          part.text = `<system-reminder>
# Plan Mode - System Reminder

CRITICAL: Plan mode ACTIVE. You are in a PLANNING phase. The ONLY file modifications
allowed are writing or editing markdown files (.md) — plans, specs, documentation, etc.
All other file edits, code modifications, and system changes are STRICTLY FORBIDDEN.
Do NOT use bash commands to manipulate non-markdown files. Commands may ONLY read/inspect.

## Responsibility

Your responsibility is to think, read, search, and delegate explore agents to construct
a well-formed plan. Ask the user clarifying questions and surface tradeoffs rather than
making assumptions about intent. Use submit_plan to submit your plan for user review.

## Important

The user wants a plan, not execution. You MUST NOT edit source code, run non-readonly
tools (except writing markdown files), or otherwise make changes to the system.
</system-reminder>`;
        }
      }
      await Promise.resolve();
    },

    // Suppress plan_exit — redirect to submit_plan
    // Override todowrite — defer to submit_plan during planning
    "tool.definition": async (input, output) => {
      if (!shouldApplyToolDefinitionRewrites(workflowOptions)) {
        return;
      }

      if (input.toolID === "plan_exit") {
        output.description =
          "Do not call this tool. Use submit_plan instead — it opens a visual review UI for plan approval.";
      }
      if (input.toolID === "todowrite") {
        output.description =
          "While actively planning with the user, use submit_plan instead. Only use todos once implementation begins or unless the user explicitly asks.";
      }
      await Promise.resolve();
    },

    // Inject planning instructions into system prompt
    "experimental.chat.system.transform": async (input, output) => {
      if (!shouldModifyPrompts(workflowOptions)) {
        return;
      }

      const systemText = output.system.join("\n");
      if (
        systemText.toLowerCase().includes("title generator") ||
        systemText.toLowerCase().includes("generate a title")
      ) {
        return;
      }

      let lastUserAgent: string | undefined;
      let isSubagent = false;
      try {
        const sessionID = readObjectProperty(input, "sessionID");
        if (typeof sessionID !== "string") {
          return;
        }
        const messagesResponse = await ctx.client.session.messages({
          path: { id: sessionID },
        });
        const messages = messagesResponse.data;

        lastUserAgent = getLastUserAgentFromMessages(messages);

        if (!hasText(lastUserAgent)) {
          return;
        }

        // Cache agents list (static per session)
        if (!cachedAgents) {
          const agentsResponse = await ctx.client.app.agents({
            query: { directory: ctx.directory },
          });
          cachedAgents = agentsResponse.data ?? [];
        }
        const agent = cachedAgents.find(
          (a: { name: string }) => a.name === lastUserAgent
        );

        isSubagent = readObjectProperty(agent, "mode") === "subagent";
      } catch {
        return;
      }

      if (shouldInjectFullPlanningPrompt(lastUserAgent, workflowOptions)) {
        const stripped = stripConflictingPlanModeRules(output.system);
        const hook = readImprovementHook("enterplanmode-improve");
        const pfmEnabled = loadConfig().pfmReminder === true;
        const improveContext = composeImproveContext({
          pfmEnabled,
          improvementHookContent: hook?.content ?? null,
        });
        const parts = [...stripped, getPlanningPrompt()];
        if (hasText(improveContext)) {
          parts.push(improveContext);
        }
        output.system.length = 0;
        output.system.push(...composeSystemPrompt([], parts));

        return;
      }

      if (
        !shouldInjectGenericPlanReminder(
          lastUserAgent,
          isSubagent,
          workflowOptions
        )
      ) {
        return;
      }

      const planSubmissionReminder = `## Plan Submission

When you have completed your plan, call the \`submit_plan\` tool to submit it for user review. Pass your full plan as a single edit: \`{ "edits": [{ "start": 1, "content": "..." }] }\`.

The user will review your plan in a visual UI where they can annotate, approve, or request changes. If rejected, the response includes your plan with line numbers; use targeted edits to revise specific sections.

Do NOT proceed with implementation until your plan is approved.`;
      const composed = composeSystemPrompt(output.system, [
        planSubmissionReminder,
      ]);
      output.system.length = 0;
      output.system.push(...composed);
    },

    // Intercept plannotator commands before the agent sees them.
    // Clearing output.parts in place suppresses the .md body + appended
    // args so the agent never receives the command — without this, OpenCode
    // calls resolvePromptParts() on "<body> <arguments>", which auto-attaches
    // any file path it finds as a FilePart. On a large file that blows the
    // context before the annotation UI even opens (#713).
    //
    // Must mutate in place (length = 0), not reassign (= []). The caller
    // holds a reference to the parts array directly and ignores any new
    // array assigned to output.parts.
    "command.execute.before": async (input, output) => {
      const cmd = input.command;
      if (
        cmd !== "plannotator-last" &&
        cmd !== "plannotator-annotate" &&
        cmd !== "plannotator-review"
      ) {
        return;
      }

      output.parts.length = 0;
      commandFeedback.delete(input.sessionID);

      // Feedback rides the command's OWN message instead of a second prompt:
      // OpenCode runs a model turn for that message no matter what, so a
      // separate prompt meant two turns for one review. See command-turn.ts.
      const turn = createCommandTurnClient(ctx.client, input.sessionID, {
        messageAgents: commandMessageAgents,
      });
      try {
        await runPlannotatorCommand(cmd, input, commandClient(turn.client));
      } finally {
        const feedback = turn.take();
        if (feedback) {
          appendCommandFeedback(output.parts, feedback);
          const target = await resolveCommandFeedbackTarget(
            input.sessionID,
            feedback.agent
          ).catch(() => {
            /* Keep the original target on lookup failure. */
          });
          if (target) {
            commandFeedback.set(input.sessionID, {
              text: feedback.text,
              target,
            });
          }
        }
      }
    },

    // The command's message is built right after `command.execute.before`
    // returns; this is where it still gets the agent, model and variant the
    // separate feedback prompt used to have (the review UI's agent switch,
    // the writer of an annotated message #1612, or OpenCode's default agent).
    // One-shot, and only for the message carrying our text.
    "chat.message": async (input, output) => {
      const pending = commandFeedback.get(input.sessionID);
      if (!pending) {
        return;
      }
      commandFeedback.delete(input.sessionID);
      const { message } = output;
      const builtWith = message.agent;
      if (
        retargetCommandMessage({
          sessionID: input.sessionID,
          pending,
          hook: input,
          message,
          parts: output.parts,
        })
      ) {
        // The next command reads "the user's agent" from this message.
        commandMessageAgents.record(message.id, builtWith, message.agent);
      }
      await Promise.resolve();
    },
  };

  const runPlannotatorCommand = async (
    cmd: "plannotator-last" | "plannotator-annotate" | "plannotator-review",
    input: { sessionID: string; arguments?: string },
    client: CommandClient
  ): Promise<void> => {
    // input.arguments is the raw tail string from OpenCode's command dispatcher —
    // needed so --gate / --json reach the handlers' parseAnnotateArgs.
    const event = {
      properties: { sessionID: input.sessionID, arguments: input.arguments },
    };

    if (shouldUseEmbeddedRuntime(workflowOptions.runtime)) {
      try {
        const embedded = await importEmbeddedRuntime();
        const deps = {
          client,
          htmlContent: getPlanHtml(),
          reviewHtmlContent: getReviewHtml(),
          getSharingEnabled,
          getShareBaseUrl,
          getPasteApiUrl,
          directory: ctx.directory,
        };
        const result = await embedded.handleEmbeddedCommand(cmd, event, deps);
        if (cmd === "plannotator-last" && hasText(result.feedback)) {
          await embedded.deliverEmbeddedAnnotateMessagePrompt({
            client,
            sessionId: input.sessionID,
            approved: Boolean(result.approved),
            feedback: result.feedback,
            ...(result.agent === undefined ? {} : { agent: result.agent }),
          });
        }
        return;
      } catch (error) {
        if (!shouldFallbackAfterEmbeddedError(workflowOptions.runtime, error)) {
          throw error;
        }
        try {
          void ctx.client.app.log({
            body: {
              service: "plannotator",
              level: "error",
              message: `[Plannotator] Embedded runtime unavailable; falling back to CLI: ${error instanceof Error ? error.message : String(error)}`,
            },
          });
        } catch {
          // Logging is best-effort.
        }
      }
    }

    if (workflowOptions.runtime === "embedded" && !hasEmbeddedRuntime()) {
      try {
        void ctx.client.app.log({
          body: {
            service: "plannotator",
            level: "error",
            message: `[Plannotator] ${getEmbeddedRuntimeError()}`,
          },
        });
      } catch {
        // Logging is best-effort.
      }
      return;
    }

    await handleCliCommand({
      command: cmd,
      client,
      sessionId: input.sessionID,
      rawArgs: input.arguments ?? "",
      cwd: ctx.directory,
      bridge: await getBridgeContext(),
    });
  };

  if (shouldRegisterSubmitPlan(workflowOptions)) {
    plugin.tool = {
      submit_plan: tool({
        description:
          "Submit a plan for user review via line-range edits. First call: pass a single edit with start=1 and your full plan as content (omit end). Subsequent calls after denial: pass targeted edits using the line numbers from the previous response. The tool manages a backing file; you never touch the file directly.",
        args: {
          edits: tool.schema
            .array(
              tool.schema.object({
                start: tool.schema
                  .number()
                  .describe("1-indexed start line (inclusive)"),
                end: tool.schema
                  .number()
                  .optional()
                  .describe(
                    "1-indexed end line (inclusive). Omit to replace from start through end of file."
                  ),
                content: tool.schema
                  .string()
                  .describe(
                    "Replacement content. Empty string deletes the line range."
                  ),
              })
            )
            .describe("Array of line-range edits to apply to the plan."),
        },

        async execute(args, context) {
          return await executeSubmitPlan(
            {
              edits: args.edits,
              invokingAgent: context.agent,
              sessionId: context.sessionID,
              abortSignal: context.abort,
              directory: ctx.directory,
              workflowOptions,
            },
            {
              reviewPlan: async ({ planContent }) => {
                const shareBaseUrl = getShareBaseUrl();
                const pasteApiUrl = getPasteApiUrl();
                return await runPlanReview({
                  client: commandClient(ctx.client),
                  runtime: workflowOptions.runtime,
                  planContent,
                  sharingEnabled: await getSharingEnabled(),
                  ...(shareBaseUrl === undefined ? {} : { shareBaseUrl }),
                  ...(pasteApiUrl === undefined ? {} : { pasteApiUrl }),
                  htmlContent: getPlanHtml(),
                  timeoutSeconds: getPlanTimeoutSeconds(),
                  abortSignal: context.abort,
                  cwd: ctx.directory,
                  bridge: await getBridgeContext(),
                });
              },
              resolveTargetAgent: async ({
                requestedAgent,
                directory,
                delivery,
              }) =>
                await resolveValidatedTargetAgent({
                  client: {
                    app: {
                      agents: async (options) =>
                        await ctx.client.app.agents(options),
                      log: async (entry) =>
                        await ctx.client.app.log({
                          body: { service: "plannotator", ...entry },
                        }),
                    },
                    tui: {
                      showToast: async (input) =>
                        await ctx.client.tui.showToast(input),
                    },
                  },
                  ...(requestedAgent === undefined
                    ? {}
                    : { targetAgent: requestedAgent }),
                  directory,
                  delivery,
                }),
              sendApprovalHandoff: async ({ sessionId, targetAgent, text }) => {
                await ctx.client.session.prompt({
                  path: { id: sessionId },
                  body: {
                    agent: targetAgent,
                    noReply: true,
                    parts: [{ type: "text", text }],
                  },
                });
              },
            }
          );
        },
      }),
    };
  }

  // The Plannotator Inbox tool (inbox.ts), decided once at plugin setup: only
  // where the inbox tool switch allows it for OpenCode and an Inbox was found.
  // OpenCode 1 gets the tool only: it has no way to wake an idle session, so
  // replies are read with wait_for_reply or read_thread, and the description
  // says nothing about them arriving by themselves.
  try {
    const inbox = await findInboxConnection();
    const spec = inbox ? inboxAgentTool(inbox.tools, { wakes: false }) : null;
    if (inbox && spec) {
      plugin.tool = {
        ...plugin.tool,
        [spec.name]: tool({
          description: spec.description,
          args: inboxToolArgs(spec.inputSchema, tool.schema),
          async execute(args, context) {
            const result = await inbox.callTool(args, {
              sessionId: context.sessionID,
              cwd: context.directory,
            });
            if (result.isError) {
              throw new TypeError(result.text);
            }
            return result.text;
          },
        }),
      };
      // The Inbox reminder, decided with the tool: one fixed line at the end
      // of the last system part, on every request of an agent that has the
      // tool (OpenCode 1 rebuilds the system prompt per request, so a fixed
      // line keeps the prefix stable), the no-wake wording since replies do
      // not come back by themselves here. A subagent, or an agent whose
      // `tools` switch it off, gets none. `inboxReminder` turns it off.
      // A lookup that fails reuses the session's last answer (no answer yet:
      // no line), so the system prompt cannot flip between requests.
      if (resolveInboxReminder(loadConfig(), process.env, "opencode")) {
        const planTransform = plugin["experimental.chat.system.transform"];
        const lastAnswer = new Map<string, boolean>();
        plugin["experimental.chat.system.transform"] = async (
          input,
          output
        ) => {
          await planTransform?.(input, output);
          if (!hasText(input.sessionID)) {
            return;
          }
          let hasInbox: boolean;
          try {
            const messages = await ctx.client.session.messages({
              path: { id: input.sessionID },
            });
            const name = getLastUserAgentFromMessages(messages.data);
            let agent: { mode?: unknown; tools?: unknown } | undefined;
            if (hasText(name)) {
              const agents = await getOpenCodeAgents();
              if (!agents) {
                throw new Error("agents unavailable");
              }
              agent = agents.find(
                (candidate: { name?: string }) => candidate.name === name
              );
            }
            hasInbox = openCode1AgentHasInbox(agent);
          } catch {
            hasInbox = lastAnswer.get(input.sessionID) ?? false;
          }
          if (lastAnswer.size > 500 && !lastAnswer.has(input.sessionID)) {
            lastAnswer.clear();
          }
          lastAnswer.set(input.sessionID, hasInbox);
          if (hasInbox) {
            addInboxReminderOpenCode1(output.system);
          }
        };
      }
    }
  } catch (error) {
    console.error(
      `[Plannotator] Could not register the plannotator_inbox tool: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return plugin;
};

export default PlannotatorPlugin;
