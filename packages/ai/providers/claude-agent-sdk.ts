import { execFile } from "node:child_process";

import type {
  EffortLevel,
  SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
/**
 * Claude Agent SDK provider — the first concrete AIProvider implementation.
 *
 * Uses @anthropic-ai/claude-agent-sdk to create sessions that can:
 * - Start fresh with Plannotator context as the system prompt
 * - Fork from a parent Claude Code session (preserving full history)
 * - Resume a previous Plannotator inline chat session
 * - Stream text deltas back to the UI in real time
 *
 * Sessions are read-only by default (tools limited to Read, Glob, Grep)
 * to keep inline chat safe and cost-bounded.
 */
import {
  CLAUDE_FALLBACK_MODELS,
  claudeCatalogFromSdk,
  cliVersionFrom,
} from "@plannotator/core/model-catalog";
import type {
  CatalogModel,
  ClaudeSdkModelInfo,
} from "@plannotator/core/model-catalog";

import { ProviderSession } from "../base-session.ts";
import {
  buildSystemPrompt,
  buildForkPreamble,
  buildEffectivePrompt,
} from "../context.ts";
import { registerProviderFactory } from "../provider.ts";
import {
  fromCallback,
  readString,
  asRecord,
  records,
  requireRecord,
  hasValue,
} from "../types.ts";
// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
import type {
  AIProvider,
  AIProviderCapabilities,
  AISession,
  AIMessage,
  CreateSessionOptions,
  ClaudeAgentSDKConfig,
} from "../types.ts";

const PROVIDER_NAME = "claude-agent-sdk";

/**
 * Default tools for inline chat. Read-only investigation plus *scoped* read-only
 * git so the agent can inspect the changes itself (e.g. `git diff`) instead of
 * having the whole diff pasted into the prompt — which matters because large
 * diffs don't fit in the prompt budget.
 *
 * These are deliberately NOT bare `Bash`. In the Agent SDK, `allowedTools`
 * pre-approves matching calls; anything that doesn't match falls through to the
 * permission flow. So `Bash(git diff:*)` auto-approves `git diff …`, while any
 * other shell command (including a write git command or an injected compound
 * command) surfaces an Allow/Deny card instead of running silently.
 */
const DEFAULT_ALLOWED_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "WebSearch",
  "Bash(git diff:*)",
  "Bash(git show:*)",
  "Bash(git log:*)",
  "Bash(git status:*)",
  "Bash(git rev-parse:*)",
  "Bash(git merge-base:*)",
  "Bash(git ls-files:*)",
];

const DEFAULT_MAX_TURNS = 99;
const DEFAULT_MODEL = "sonnet";
/** Model discovery must never hang a picker: bound the `claude` spawn + reply. */
const MODEL_DISCOVERY_TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------
// Bedrock / Vertex model resolution
// ---------------------------------------------------------------------------

/** Env-var truthiness, matching Claude Code's own `1`/`true` convention. */
const isTruthyEnv = (value: string | undefined): boolean => {
  if (!hasValue(value)) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
};

/**
 * A model string that already names a Bedrock/Vertex target — a full ARN
 * (`arn:aws:bedrock:...`) or any inference-profile / publisher id containing
 * `anthropic.` (e.g. `us.anthropic.claude-...`). Bare aliases like
 * `claude-sonnet-4-6` deliberately do NOT match.
 */
const isCloudModelId = (model: string): boolean =>
  model.startsWith("arn:") || model.includes("anthropic.");

/**
 * Resolve the model identifier to hand the Claude Agent SDK.
 *
 * Plannotator's model picker uses bare aliases (`claude-sonnet-4-6`). Those
 * are valid against the first-party Anthropic API but are rejected by Bedrock
 * and Vertex, which require a full inference-profile id / ARN — producing
 * `400 The provided model identifier is invalid`. Claude Code itself reads
 * those identifiers from `ANTHROPIC_MODEL` and the
 * `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL` env vars; we mirror that here:
 *
 *   - Off Bedrock/Vertex: return the requested model unchanged.
 *   - Already a cloud identifier (ARN / `anthropic.` profile): pass through.
 *   - A bare family alias (opus/sonnet/haiku): map to the matching
 *     `ANTHROPIC_DEFAULT_*_MODEL` env var when set.
 *   - Anything else: fall back to `ANTHROPIC_MODEL`, or `undefined` so the SDK
 *     inherits the environment's default model.
 *
 * Returning `undefined` is meaningful: the caller omits `--model` entirely,
 * letting the spawned `claude` resolve the model from its own env config.
 */
export const resolveSDKModel = (
  requestedModel: string | undefined,
  env: Record<string, string | undefined> = process.env
): string | undefined => {
  const onCloud =
    isTruthyEnv(env.CLAUDE_CODE_USE_BEDROCK) ||
    isTruthyEnv(env.CLAUDE_CODE_USE_VERTEX);
  if (!onCloud) {
    return requestedModel;
  }

  // Already a Bedrock/Vertex identifier — trust it as-is.
  if (hasValue(requestedModel) && isCloudModelId(requestedModel)) {
    return requestedModel;
  }

  // Map a bare family alias to the user's configured default ARN.
  if (hasValue(requestedModel)) {
    const family = requestedModel.toLowerCase();
    if (family.includes("opus") && hasValue(env.ANTHROPIC_DEFAULT_OPUS_MODEL)) {
      return env.ANTHROPIC_DEFAULT_OPUS_MODEL;
    }
    if (
      family.includes("sonnet") &&
      hasValue(env.ANTHROPIC_DEFAULT_SONNET_MODEL)
    ) {
      return env.ANTHROPIC_DEFAULT_SONNET_MODEL;
    }
    if (
      family.includes("haiku") &&
      hasValue(env.ANTHROPIC_DEFAULT_HAIKU_MODEL)
    ) {
      return env.ANTHROPIC_DEFAULT_HAIKU_MODEL;
    }
  }

  // Fall back to the env default model, or let the SDK inherit from the env.
  return (env.ANTHROPIC_MODEL ?? "") || undefined;
};

// ---------------------------------------------------------------------------
// SDK query options — typed to catch typos at compile time
// ---------------------------------------------------------------------------

const parseEffortLevel = (
  value: string | undefined
): EffortLevel | undefined => {
  if (
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
  ) {
    return value;
  }
  return undefined;
};

const parseSettingSources = (
  values: string[] | undefined
): SettingSource[] | undefined => {
  if (!values) {
    return undefined;
  }
  return values.filter(
    (v): v is SettingSource => v === "user" || v === "project" || v === "local"
  );
};

interface ClaudeSDKQueryOptions {
  /** Omitted when undefined so the SDK inherits the env's default model (Bedrock/Vertex). */
  model?: string;
  maxTurns: number;
  allowedTools: string[];
  cwd: string;
  abortController: AbortController;
  includePartialMessages: boolean;
  persistSession: boolean;
  maxBudgetUsd?: number;
  systemPrompt?:
    | string
    | { type: "preset"; preset: "claude_code"; append?: string };
  resume?: string;
  forkSession?: boolean;
  permissionMode?: NonNullable<ClaudeAgentSDKConfig["permissionMode"]>;
  allowDangerouslySkipPermissions?: boolean;
  pathToClaudeCodeExecutable?: string;
  settingSources?: SettingSource[];
  effort?: EffortLevel;
  strictMcpConfig?: boolean;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class ClaudeAgentSDKProvider implements AIProvider {
  readonly name = PROVIDER_NAME;
  readonly capabilities: AIProviderCapabilities = {
    fork: true,
    resume: true,
    streaming: true,
    tools: true,
  };
  // Fallback used only until fetchModels() replaces it with the installed
  // `claude`'s own list (the SDK's supportedModels()).
  models: CatalogModel[] = CLAUDE_FALLBACK_MODELS;
  modelsSource: "fallback" | "discovered" = "fallback";
  /** The installed `claude`'s version, from `claude --version` during discovery. */
  toolVersion: string | undefined;

  private readonly config: ClaudeAgentSDKConfig;

  constructor(config: ClaudeAgentSDKConfig) {
    this.config = config;
  }

  async createSession(options: CreateSessionOptions): Promise<AISession> {
    return await Promise.resolve(
      createClaudeSession({
        ...this.baseConfig(options),
        systemPrompt: buildSystemPrompt(options.context),
        cwd: options.cwd ?? this.config.cwd ?? process.cwd(),
        parentSessionId: null,
        forkFromSession: null,
      })
    );
  }

  async forkSession(options: CreateSessionOptions): Promise<AISession> {
    const { parent } = options.context;
    if (!parent) {
      return await Promise.reject(
        new Error(
          "Cannot fork: no parent session provided in context. " +
            "Use createSession() for standalone sessions."
        )
      );
    }

    return await Promise.resolve(
      createClaudeSession({
        ...this.baseConfig(options),
        systemPrompt: null,
        forkPreamble: buildForkPreamble(options.context),
        cwd: parent.cwd,
        parentSessionId: parent.sessionId,
        forkFromSession: parent.sessionId,
      })
    );
  }

  async resumeSession(sessionId: string): Promise<AISession> {
    return await Promise.resolve(
      createClaudeSession({
        ...this.baseConfig(),
        systemPrompt: null,
        cwd: this.config.cwd ?? process.cwd(),
        parentSessionId: null,
        forkFromSession: null,
        resumeSessionId: sessionId,
      })
    );
  }

  /**
   * Populate `models` from the installed `claude` via the SDK's
   * supportedModels(). Starts a throwaway CLI process with no prompt, no
   * settings sources (so no user hooks or plugins run) and no MCP servers,
   * reads the list from the initialize handshake, and closes it. Bounded by
   * MODEL_DISCOVERY_TIMEOUT_MS. On failure the static fallback stays and the
   * error propagates, so the runtime's once-wrapper may retry later.
   */
  async fetchModels(): Promise<void> {
    // `claude --version` runs alongside discovery (once, since a success is
    // kept for the process) and is kept even if discovery fails.
    const versionProbe = hasValue(this.toolVersion)
      ? undefined
      : this.probeToolVersion();
    try {
      await this.discoverModels();
    } finally {
      const version = await versionProbe;
      if (hasValue(version)) {
        this.toolVersion = version;
      }
    }
  }

  /** The installed `claude`'s version; undefined without a path or on any failure. */
  private async probeToolVersion(): Promise<string | undefined> {
    const path = this.config.claudeExecutablePath;
    if (!hasValue(path)) {
      return undefined;
    }
    return await fromCallback((resolve) => {
      try {
        execFile(
          path,
          ["--version"],
          { timeout: MODEL_DISCOVERY_TIMEOUT_MS, windowsHide: true },
          (err, stdout) => {
            resolve(err ? undefined : cliVersionFrom(stdout, /claude code/iu));
          }
        );
      } catch {
        resolve(undefined);
      }
    });
  }

  private async discoverModels(): Promise<void> {
    const abortController = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let q: {
      supportedModels: () => Promise<ClaudeSdkModelInfo[]>;
      close: () => void;
    } | null = null;
    try {
      const queryFn = await getSDKQuery();
      q = queryFn({
        prompt: idlePrompt(abortController.signal),
        options: {
          cwd: this.config.cwd ?? process.cwd(),
          abortController,
          persistSession: false,
          settingSources: [],
          strictMcpConfig: true,
          ...(hasValue(this.config.claudeExecutablePath) && {
            pathToClaudeCodeExecutable: this.config.claudeExecutablePath,
          }),
        },
      });
      const infos = await Promise.race([
        q.supportedModels(),
        fromCallback<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("model discovery timed out"));
          }, MODEL_DISCOVERY_TIMEOUT_MS);
        }),
      ]);
      const models = claudeCatalogFromSdk(infos ?? []);
      if (models.length === 0) {
        throw new Error("claude reported no models");
      }
      this.models = models;
      this.modelsSource = "discovered";
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      abortController.abort();
      try {
        q?.close();
      } catch {
        /* already closed */
      }
    }
  }

  dispose = noResources;

  private baseConfig(options?: CreateSessionOptions) {
    return {
      model: options?.model ?? this.config.model ?? DEFAULT_MODEL,
      ...(options?.reasoningEffort !== undefined && {
        effort: options.reasoningEffort,
      }),
      maxTurns: options?.maxTurns ?? DEFAULT_MAX_TURNS,
      ...(options?.maxBudgetUsd !== undefined && {
        maxBudgetUsd: options.maxBudgetUsd,
      }),
      allowedTools: this.config.allowedTools ?? DEFAULT_ALLOWED_TOOLS,
      permissionMode: this.config.permissionMode ?? "default",
      ...(this.config.claudeExecutablePath !== undefined && {
        claudeExecutablePath: this.config.claudeExecutablePath,
      }),
      settingSources: this.config.settingSources ?? ["user", "project"],
    };
  }
}

// ---------------------------------------------------------------------------
// SDK import cache — resolve once, reuse across all queries
// ---------------------------------------------------------------------------

type SDKQueryFn = typeof import("@anthropic-ai/claude-agent-sdk").query;

let sdkQueryFn: SDKQueryFn | null = null;

const getSDKQuery = async () => {
  if (!sdkQueryFn) {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    sdkQueryFn = sdk.query;
  }
  return sdkQueryFn;
};

// Send no prompt and end when aborted.
const idlePrompt = async function* idlePrompt(
  signal: AbortSignal
): AsyncGenerator<never> {
  await fromCallback((resolve) => {
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true }
      );
    }
  });
  yield* [];
};

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface SessionConfig {
  systemPrompt: string | null;
  forkPreamble?: string;
  model: string;
  effort?: string;
  maxTurns: number;
  maxBudgetUsd?: number;
  allowedTools: string[];
  permissionMode: ClaudeAgentSDKConfig["permissionMode"];
  cwd: string;
  parentSessionId: string | null;
  forkFromSession: string | null;
  resumeSessionId?: string;
  claudeExecutablePath?: string;
  settingSources?: string[];
}

const createClaudeSession = (config: SessionConfig) => {
  let activeQuery: ReturnType<SDKQueryFn> | null = null;
  const applyPermissionMode = (
    opts: ClaudeSDKQueryOptions
  ): ClaudeSDKQueryOptions => {
    if (config.permissionMode === "bypassPermissions") {
      opts.permissionMode = "bypassPermissions";
      opts.allowDangerouslySkipPermissions = true;
    } else if (config.permissionMode === "plan") {
      opts.permissionMode = "plan";
    }
    return opts;
  };
  const buildQueryOptions = (
    session: ProviderSession,
    controller: AbortController
  ): ClaudeSDKQueryOptions => {
    // On Bedrock/Vertex, bare aliases (e.g. "claude-sonnet-4-6") are rejected
    // with a 400; resolveSDKModel() maps them to the configured ARN or returns
    // undefined so the SDK inherits the environment's default model.
    const resolvedModel = resolveSDKModel(config.model);
    const effort = parseEffortLevel(config.effort);
    const settingSources = parseSettingSources(config.settingSources);
    const opts: ClaudeSDKQueryOptions = {
      ...(resolvedModel !== undefined && { model: resolvedModel }),
      ...(effort && { effort }),
      maxTurns: config.maxTurns,
      allowedTools: config.allowedTools,
      cwd: config.cwd,
      abortController: controller,
      includePartialMessages: true,
      persistSession: true,
      ...(hasValue(config.claudeExecutablePath) && {
        pathToClaudeCodeExecutable: config.claudeExecutablePath,
      }),
      ...(settingSources && { settingSources }),
    };

    if (hasValue(config.maxBudgetUsd)) {
      opts.maxBudgetUsd = config.maxBudgetUsd;
    }

    // After the first query resolves a real session ID, all subsequent
    // queries must resume that session to continue the conversation.
    if (hasValue(session.resolvedId)) {
      opts.resume = session.resolvedId;
      return applyPermissionMode(opts);
    }

    // First query: use Claude Code's built-in prompt with our context appended
    if (hasValue(config.systemPrompt)) {
      opts.systemPrompt = {
        type: "preset",
        preset: "claude_code",
        append: config.systemPrompt,
      };
    }

    if (hasValue(config.forkFromSession)) {
      opts.resume = config.forkFromSession;
      opts.forkSession = true;
    }

    if (hasValue(config.resumeSessionId)) {
      opts.resume = config.resumeSessionId;
    }

    return applyPermissionMode(opts);
  };
  return new ProviderSession(
    {
      parentSessionId: config.parentSessionId,
      ...(config.resumeSessionId !== undefined && {
        initialId: config.resumeSessionId,
      }),
    },
    {
      async *query(session, prompt, controller) {
        const queryFn = await getSDKQuery();

        const queryPrompt = buildEffectivePrompt(
          prompt,
          config.forkPreamble ?? null,
          session.hasSentPrompt
        );
        const options = buildQueryOptions(session, controller);
        const stream = queryFn({ prompt: queryPrompt, options });
        activeQuery = stream;
        session.markSent();
        for await (const raw of stream) {
          const message = requireRecord(raw);
          const mapped = mapSDKMessage(message);

          // Capture the real session ID from the init message
          if (
            !hasValue(session.resolvedId) &&
            "session_id" in message &&
            typeof message.session_id === "string" &&
            message.session_id
          ) {
            session.identify(message.session_id);
          }

          for (const msg of mapped) {
            yield msg;
          }
        }
      },
      afterQuery() {
        activeQuery = null;
      },
      abort() {
        activeQuery = null;
      },
      respondToPermission(
        requestId: string,
        allow: boolean,
        message?: string
      ): void {
        // The SDK also transports control replies on its input stream.
        if (!canSendControl(activeQuery)) {
          return;
        }

        const response = allow
          ? {
              type: "control_response",
              response: {
                subtype: "success",
                request_id: requestId,
                response: { behavior: "allow" },
              },
            }
          : {
              type: "control_response",
              response: {
                subtype: "success",
                request_id: requestId,
                response: {
                  behavior: "deny",
                  message: message ?? "User denied this action",
                },
              },
            };

        activeQuery
          .streamInput(
            (async function* permissionResponse() {
              yield response;
            })()
          )
          .catch(() => {
            /* Query ended before the permission reply. */
          });
      },
    }
  );
};

// ---------------------------------------------------------------------------
// Message mapping
// ---------------------------------------------------------------------------

/**
 * Map an SDK message to one or more AIMessages.
 *
 * An SDK assistant message can contain both text and tool_use content blocks
 * in a single response. We emit each block as a separate AIMessage so no
 * content is dropped.
 */
const assistantMessages = (msg: Record<string, unknown>): AIMessage[] => {
  const message = asRecord(msg.message);
  if (!message) {
    return [{ type: "unknown", raw: msg }];
  }
  const content = records(message.content);
  if (!Array.isArray(message.content)) {
    return [{ type: "unknown", raw: msg }];
  }

  const messages: AIMessage[] = [];
  const textParts: string[] = [];

  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") {
      textParts.push(block.text);
    } else if (block.type === "tool_use") {
      // Flush accumulated text before the tool_use block
      if (textParts.length > 0) {
        messages.push({ type: "text", text: textParts.join("") });
        textParts.length = 0;
      }
      messages.push({
        type: "tool_use",
        toolName: readString(block.name) ?? "",
        toolInput: asRecord(block.input) ?? {},
        toolUseId: readString(block.id) ?? "",
      });
    }
  }

  // Flush any remaining text after the last block
  if (textParts.length > 0) {
    messages.push({ type: "text", text: textParts.join("") });
  }

  return messages.length > 0 ? messages : [{ type: "unknown", raw: msg }];
};

const canSendControl = (
  query: unknown
): query is {
  streamInput: (
    messages: AsyncIterable<{ type: string; response: object }>
  ) => Promise<void>;
} => typeof asRecord(query)?.streamInput === "function";
const noResources = () => {
  /* This SDK has no persistent resources to dispose. */
};
const controlRequest = (msg: Record<string, unknown>): AIMessage[] => {
  const request = asRecord(msg.request);
  if (request?.subtype === "can_use_tool") {
    const title = typeof request.title === "string" ? request.title : undefined;
    const displayName =
      typeof request.display_name === "string"
        ? request.display_name
        : undefined;
    const description =
      typeof request.description === "string" ? request.description : undefined;
    return [
      {
        type: "permission_request",
        requestId: readString(msg.request_id) ?? "",
        toolName: readString(request.tool_name) ?? "",
        toolInput: asRecord(request.input) ?? {},
        ...(title !== undefined && { title }),
        ...(displayName !== undefined && { displayName }),
        ...(description !== undefined && { description }),
        toolUseId: readString(request.tool_use_id) ?? "",
      },
    ];
  }
  return [{ type: "unknown", raw: msg }];
};
const sdkResult = (msg: Record<string, unknown>): AIMessage[] => {
  const sessionId = readString(msg.session_id) ?? "";
  const subtype = readString(msg.subtype) ?? "";
  const result = typeof msg.result === "string" ? msg.result : undefined;
  const costUsd =
    typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined;
  const turns = typeof msg.num_turns === "number" ? msg.num_turns : undefined;
  return [
    {
      type: "result",
      sessionId,
      success: subtype === "success",
      ...(result !== undefined && { result }),
      ...(costUsd !== undefined && { costUsd }),
      ...(turns !== undefined && { turns }),
    },
  ];
};
const mapSDKMessage = (msg: Record<string, unknown>): AIMessage[] => {
  const type = readString(msg.type) ?? "";

  switch (type) {
    case "assistant": {
      return assistantMessages(msg);
    }

    case "stream_event": {
      const event = asRecord(msg.event);
      if (!event) {
        return [{ type: "unknown", raw: msg }];
      }
      const eventType = readString(event.type) ?? "";

      if (eventType === "content_block_delta") {
        const delta = asRecord(event.delta);
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          return [{ type: "text_delta", delta: delta.text }];
        }
      }
      return [{ type: "unknown", raw: msg }];
    }

    case "user": {
      // SDK wraps tool results in SDKUserMessage (type: "user")
      if (msg.tool_use_result !== null && msg.tool_use_result !== undefined) {
        return [
          {
            type: "tool_result",
            result:
              typeof msg.tool_use_result === "string"
                ? msg.tool_use_result
                : JSON.stringify(msg.tool_use_result),
          },
        ];
      }
      return [{ type: "unknown", raw: msg }];
    }

    case "control_request": {
      return controlRequest(msg);
    }

    case "result": {
      return sdkResult(msg);
    }

    default: {
      return [{ type: "unknown", raw: msg }];
    }
  }
};

// ---------------------------------------------------------------------------
// Factory registration
// ---------------------------------------------------------------------------

registerProviderFactory(
  PROVIDER_NAME,
  async (config) =>
    await Promise.resolve(
      new ClaudeAgentSDKProvider({ ...config, type: PROVIDER_NAME })
    )
);
