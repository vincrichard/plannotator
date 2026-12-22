import type { OpencodeClient } from "@opencode-ai/sdk";

import { ProviderSession } from "../base-session.ts";
/**
 * OpenCode provider — bridges Plannotator's AI layer with OpenCode's agent server.
 *
 * Uses @opencode-ai/sdk to spawn a dedicated `opencode serve` on an
 * OS-assigned port. One server is shared across all sessions of this process,
 * closed on dispose and on process exit. This provider deliberately never
 * attaches to a server it did not spawn: an attached server cannot be cleaned
 * up by us, and opencode's per-directory instances accumulate in it without
 * eviction, so a shared long-lived server grows without bound. The user must
 * have the `opencode` CLI installed and authenticated.
 */
import { buildSystemPrompt } from "../context.ts";
import { registerProviderFactory } from "../provider.ts";
import { readString, asRecord, hasValue } from "../types.ts";
// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
import type {
  AIMessage,
  AIProvider,
  AIProviderCapabilities,
  AISession,
  CreateSessionOptions,
  OpenCodeConfig,
} from "../types.ts";

const PROVIDER_NAME = "opencode-sdk";

// ---------------------------------------------------------------------------
// SDK import cache — resolve once, reuse across all sessions
// ---------------------------------------------------------------------------

type OpenCodeSDK = typeof import("@opencode-ai/sdk");

let sdk: OpenCodeSDK | null = null;

const getSDK = async () => {
  sdk ??= await import("@opencode-ai/sdk");
  return sdk;
};

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class OpenCodeProvider implements AIProvider {
  readonly name = PROVIDER_NAME;
  readonly capabilities: AIProviderCapabilities = {
    fork: true,
    resume: true,
    streaming: true,
    tools: true,
  };
  models?: { id: string; label: string; default?: boolean }[];

  private readonly config: OpenCodeConfig;
  private server: { url: string; close: () => void } | null = null;
  private client: OpencodeClient | null = null;
  private startPromise: Promise<void> | null = null;
  private exitHandler: (() => void) | null = null;
  /**
   * Bumped by dispose() to invalidate an in-flight doStart: a spawn that
   * completes after its epoch has passed reaps its own server instead of
   * resurrecting a provider the runtime already considers disposed.
   */
  private startEpoch = 0;

  constructor(config: OpenCodeConfig) {
    this.config = config;
  }

  /** Spawn this process's OpenCode server if it is not already running. */
  async ensureServer(): Promise<void> {
    if (this.client) {
      return;
    }
    this.startPromise ??= this.doStart();
    try {
      await this.startPromise;
    } catch (error) {
      this.startPromise = null;
      throw error;
    }
  }

  private async doStart(): Promise<void> {
    const epoch = this.startEpoch;
    const { createOpencodeServer, createOpencodeClient } = await getSDK();
    // port 0 asks opencode for an OS-assigned free port (the SDK reads the
    // real URL back from the child's "listening" line), so every Plannotator
    // process gets its own server instead of piling onto a shared default
    // port. An explicitly configured port is still honored verbatim.
    let server: { url: string; close: () => void };
    try {
      server = await createOpencodeServer({
        hostname: this.config.hostname ?? "127.0.0.1",
        port: this.config.port ?? 0,
        timeout: 15_000,
      });
    } catch (error: unknown) {
      // A missing CLI is a spawn error with code ENOENT in every runtime
      // (Node: "spawn opencode ENOENT"; Bun: "Executable not found in
      // $PATH"; cross-spawn re-emits the Windows cmd.exe miss the same
      // way). Match the code only: the SDK's other failures embed the
      // child's stderr in the message, which can say "not found" for
      // reasons that have nothing to do with the binary.
      if (asRecord(error)?.code === "ENOENT") {
        throw new Error(
          "OpenCode CLI (`opencode`) was not found on PATH. Install it (https://opencode.ai) or choose a different AI provider.",
          { cause: error }
        );
      }
      throw error;
    }
    // A SIGINT/SIGTERM death is routed through process.exit() by the CLI, so
    // an "exit" handler is what keeps Ctrl-C from orphaning the spawned
    // `opencode serve` child (server.close() kills it synchronously). The
    // closure captures ITS server — never `this.server`, which a failed
    // retry could have replaced, leaving the first child unreachable by any
    // cleanup. No SIGHUP listener: that would override the ignored
    // disposition `nohup` depends on.
    const exitHandler = () => {
      try {
        server.close();
      } catch {
        // Best effort — the process is exiting either way.
      }
    };
    process.once("exit", exitHandler);

    const reap = () => {
      process.removeListener("exit", exitHandler);
      try {
        server.close();
      } catch {
        // Best effort — the child may already be gone.
      }
    };

    if (epoch !== this.startEpoch) {
      // dispose() ran while the spawn was in flight: the runtime no longer
      // wants this provider, so reap the just-spawned server instead of
      // resurrecting a disposed provider with a live child.
      reap();
      throw new Error("OpenCode provider was disposed during startup.");
    }

    try {
      this.client = createOpencodeClient({
        baseUrl: server.url,
        directory: this.config.cwd ?? process.cwd(),
      });
    } catch (error) {
      // A post-spawn failure must not leak the child: close it and drop the
      // handler so a retry starts from a clean slate.
      reap();
      throw error;
    }
    this.server = server;
    this.exitHandler = exitHandler;
  }

  private getClient(): OpencodeClient {
    if (!this.client) {
      throw new Error("OpenCode client is not initialized.");
    }
    return this.client;
  }

  async createSession(options: CreateSessionOptions): Promise<AISession> {
    await this.ensureServer();
    const client = this.getClient();

    const result = await client.session.create({
      query: { directory: options.cwd ?? this.config.cwd ?? process.cwd() },
    });
    const sessionData = result.data;
    if (!sessionData) {
      throw new Error("OpenCode did not return session data.");
    }

    const session = createOpenCodeSession({
      sessionId: sessionData.id,
      systemPrompt: buildSystemPrompt(options.context),
      client,
      ...(options.model !== undefined && { model: options.model }),
      parentSessionId: null,
    });
    return session;
  }

  async forkSession(options: CreateSessionOptions): Promise<AISession> {
    await this.ensureServer();
    const client = this.getClient();

    const parentId = options.context.parent?.sessionId;
    if (!hasValue(parentId)) {
      throw new Error("Fork requires a parent session ID.");
    }

    const result = await client.session.fork({
      path: { id: parentId },
    });
    const sessionData = result.data;
    if (!sessionData) {
      throw new Error("OpenCode did not return forked session data.");
    }

    return createOpenCodeSession({
      sessionId: sessionData.id,
      systemPrompt: buildSystemPrompt(options.context),
      client,
      ...(options.model !== undefined && { model: options.model }),
      parentSessionId: parentId,
    });
  }

  async resumeSession(sessionId: string): Promise<AISession> {
    await this.ensureServer();
    const client = this.getClient();

    // Verify session exists
    await client.session.get({ path: { id: sessionId } });

    return createOpenCodeSession({
      sessionId,
      systemPrompt: null,
      client,
      parentSessionId: null,
    });
  }

  dispose(): void {
    // Invalidate any in-flight doStart so a spawn completing after this
    // point reaps itself instead of resurrecting the provider.
    this.startEpoch += 1;
    if (this.exitHandler) {
      process.removeListener("exit", this.exitHandler);
      this.exitHandler = null;
    }
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    this.client = null;
    this.startPromise = null;
  }

  /** Fetch available models from OpenCode. Call before registering the provider. */
  async fetchModels(): Promise<void> {
    try {
      await this.ensureServer();
      const client = this.getClient();

      const result = await client.provider.list({
        query: { directory: this.config.cwd ?? process.cwd() },
      });
      const { data } = result;
      if (!data) {
        return;
      }
      const connected = new Set(data.connected);
      const allProviders = data.all ?? [];

      const models: { id: string; label: string; default?: boolean }[] = [];
      for (const provider of allProviders) {
        if (!connected.has(provider.id)) {
          continue;
        }
        for (const model of Object.values(provider.models)) {
          models.push({
            id: `${provider.id}/${model.id}`,
            // include the provider name: different providers can expose
            // models with the same name (e.g. deepseek-v4-pro via
            // DeepSeek and via OpenRouter), which would otherwise be
            // indistinguishable in the dropdown
            label: `${model.name ?? model.id} (${provider.name})`,
          });
        }
      }

      const [firstModel] = models;
      if (firstModel) {
        // Mark first model as default
        firstModel.default = true;
        this.models = models;
      }
    } catch {
      // OpenCode not configured or no models available
    }
  }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface SessionConfig {
  sessionId: string;
  systemPrompt: string | null;
  client: OpencodeClient;
  /** Model in "providerID/modelID" format. */
  model?: string;
  parentSessionId: string | null;
}

const createOpenCodeSession = (config: SessionConfig) =>
  new ProviderSession(
    {
      parentSessionId: config.parentSessionId,
      initialId: config.sessionId,
      resolvedId: config.sessionId,
    },
    {
      async *query(session, prompt) {
        const modelParam = parseModel(config.model);

        // Subscribe to SSE events
        const { stream } = await config.client.event.subscribe();

        try {
          // Send prompt asynchronously
          try {
            await config.client.session.promptAsync({
              path: { id: config.sessionId },
              body: {
                ...(!session.hasSentPrompt &&
                  hasValue(config.systemPrompt) && {
                    system: config.systemPrompt,
                  }),
                ...(modelParam && { model: modelParam }),
                parts: [{ type: "text", text: prompt }],
              },
            });
          } catch (error) {
            yield {
              type: "error",
              error: `OpenCode rejected prompt: ${error instanceof Error ? error.message : String(error)}`,
              code: "opencode_prompt_rejected",
            };
            return;
          }
          session.markSent();

          // Drain SSE events filtered by session ID
          for await (const event of stream) {
            const eventType = event.type;
            const props = asRecord(event.properties);
            if (!props) {
              continue;
            }

            // Filter: only events for our session
            const eventSessionId =
              readString(props.sessionID) ??
              readString(asRecord(props.info)?.sessionID) ??
              readString(asRecord(props.part)?.sessionID);
            if (
              hasValue(eventSessionId) &&
              eventSessionId !== config.sessionId
            ) {
              continue;
            }

            const mapped = mapOpenCodeEvent(eventType, props, session.id);
            for (const msg of mapped) {
              yield msg;
              if (
                msg.type === "result" ||
                (msg.type === "error" && isTerminalEvent(eventType))
              ) {
                return;
              }
            }
          }
        } finally {
          void stream.return?.(undefined);
        }
      },
      abort() {
        config.client.session
          .abort({ path: { id: config.sessionId } })
          .catch(() => {
            /* Already closed. */
          });
      },

      respondToPermission(
        requestId: string,
        allow: boolean,
        _message?: string
      ): void {
        config.client
          .postSessionIdPermissionsPermissionId({
            path: { id: config.sessionId, permissionID: requestId },
            body: { response: allow ? "once" : "reject" },
          })
          .catch(() => {
            /* Already closed. */
          });
      },
    }
  );

// ---------------------------------------------------------------------------
// Event mapping
// ---------------------------------------------------------------------------

/** Returns true for events that should terminate the query when mapped to an error. */
const isTerminalEvent = (eventType: string): boolean =>
  eventType === "session.error" || eventType === "session.status";

/**
 * Map an OpenCode SSE event to AIMessage[].
 *
 * Key events:
 *   message.part.delta  → text_delta (streaming text)
 *   message.part.updated → tool_use / tool_result (tool lifecycle)
 *   permission.updated   → permission_request
 *   session.status        → result (when idle)
 *   message.updated       → error (when message has error)
 */
export const mapOpenCodeEvent = (
  eventType: string,
  props: Record<string, unknown>,
  sessionId: string
): AIMessage[] => {
  switch (eventType) {
    case "message.part.delta": {
      const field = readString(props.field) ?? "";
      const delta = readString(props.delta) ?? "";
      if (field === "text" && delta) {
        return [{ type: "text_delta", delta }];
      }
      return [];
    }

    case "message.part.updated": {
      return mapPart(props);
    }

    case "permission.updated": {
      return permissionUpdated(props);
    }

    case "session.status": {
      const status = asRecord(props.status);
      if (status?.type === "idle") {
        return [
          {
            type: "result",
            sessionId,
            success: true,
          },
        ];
      }
      return [];
    }

    case "session.error": {
      const error = asRecord(props.error);
      const message =
        readString(error?.message) ??
        readString(props.message) ??
        "Session error";
      return [
        {
          type: "error",
          error: message,
          code: "opencode_session_error",
        },
      ];
    }

    case "message.updated": {
      return messageUpdated(props);
    }

    default: {
      return [];
    }
  }
};
const permissionUpdated = (props: Record<string, unknown>): AIMessage[] => {
  const id = readString(props.id) ?? "";
  const permType = readString(props.type) ?? "unknown";
  const title = readString(props.title);
  const callID = readString(props.callID);
  const metadata = asRecord(props.metadata) ?? {};

  return [
    {
      type: "permission_request",
      requestId: id,
      toolName: permType,
      toolInput: metadata,
      title: title ?? permType,
      toolUseId: callID ?? id,
    },
  ];
};
const parseModel = (model?: string) => {
  const [providerID, ...rest] = (model ?? "").split("/");
  const modelID = rest.join("/");
  return hasValue(providerID) && modelID ? { providerID, modelID } : undefined;
};
const messageUpdated = (props: Record<string, unknown>): AIMessage[] => {
  const info = asRecord(props.info);
  if (!info) {
    return [];
  }

  const msgError = asRecord(info.error);
  if (msgError) {
    const errorData = asRecord(msgError.data);
    const message =
      readString(errorData?.message) ??
      readString(msgError.name) ??
      "Message error";
    return [
      {
        type: "error",
        error: message,
        code: "opencode_message_error",
      },
    ];
  }
  return [];
};
const mapPart = (props: Record<string, unknown>): AIMessage[] => {
  const part = asRecord(props.part);
  if (!part) {
    return [];
  }

  const partType = readString(part.type) ?? "";

  if (partType === "tool") {
    const state = asRecord(part.state);
    if (!state) {
      return [];
    }

    const status = readString(state.status) ?? "";
    const callID = readString(part.callID) ?? readString(part.id) ?? "";
    const toolName = readString(part.tool);

    switch (status) {
      case "running": {
        return [
          {
            type: "tool_use",
            toolName: toolName ?? "unknown",
            toolInput: asRecord(state.input) ?? {},
            toolUseId: callID,
          },
        ];
      }

      case "completed": {
        const output = readString(state.output) ?? "";
        return [
          {
            type: "tool_result",
            toolUseId: callID,
            result: output,
          },
        ];
      }

      case "error": {
        const error = readString(state.error) ?? "Tool execution failed";
        return [
          {
            type: "tool_result",
            toolUseId: callID,
            result: `[Error] ${error}`,
          },
        ];
      }

      default: {
        return [];
      }
    }
  }

  return [];
};

// ---------------------------------------------------------------------------
// Factory registration
// ---------------------------------------------------------------------------

registerProviderFactory(
  PROVIDER_NAME,
  async (config) =>
    await Promise.resolve(
      new OpenCodeProvider({ ...config, type: PROVIDER_NAME })
    )
);
