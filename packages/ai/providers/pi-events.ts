import { BaseSession, messageQueue } from "../base-session.ts";
import { buildEffectivePrompt } from "../context.ts";
import { readString, asRecord, records, hasValue } from "../types.ts";
/**
 * Pi event mapping — shared between Bun and Node.js Pi providers.
 *
 * Pure function, no runtime-specific dependencies.
 */
import type { AIMessage } from "../types.ts";

/**
 * Map a Pi AgentEvent (received as JSONL) to AIMessage[].
 *
 * Pi event hierarchy:
 *   agent_start > turn_start > message_start > message_update* > message_end
 *     > tool_execution_start > tool_execution_end > turn_end > agent_end
 *
 * We extract:
 * - text_delta from message_update.assistantMessageEvent
 * - text from completed assistant messages when no stream deltas arrived
 * - tool_use from toolcall_end
 * - tool_result from tool_execution_end
 * - result from agent_end
 */
export const mapPiEvent = (
  event: Record<string, unknown>,
  sessionId: string
): AIMessage[] => {
  const eventType = readString(event.type) ?? "";

  switch (eventType) {
    case "message_update": {
      return messageUpdate(event);
    }

    case "message_end": {
      return messageEnd(event);
    }

    case "tool_execution_end": {
      const { result } = event;
      const isError = event.isError === true;
      const content = result ?? "";
      const resultStr =
        typeof content === "string" ? content : JSON.stringify(content);

      return [
        {
          type: "tool_result",
          toolUseId: readString(event.toolCallId) ?? "",
          result: isError
            ? `[Error] ${resultStr || "Tool execution failed"}`
            : resultStr,
        },
      ];
    }

    case "agent_end": {
      return [
        {
          type: "result",
          sessionId,
          success: true,
        },
      ];
    }

    case "process_exited": {
      return [
        {
          type: "error",
          error: "Pi process exited unexpectedly.",
          code: "pi_process_exit",
        },
      ];
    }

    default: {
      return [];
    }
  }
};
const messageUpdate = (event: Record<string, unknown>): AIMessage[] => {
  const ame = asRecord(event.assistantMessageEvent);
  if (!ame) {
    return [];
  }

  const subType = readString(ame.type) ?? "";

  switch (subType) {
    case "text_delta": {
      return [{ type: "text_delta", delta: readString(ame.delta) ?? "" }];
    }

    case "toolcall_end": {
      const tc = asRecord(ame.toolCall);
      if (!tc) {
        return [];
      }
      return [
        {
          type: "tool_use",
          toolName: readString(tc.name) ?? "",
          toolInput: asRecord(tc.arguments) ?? {},
          toolUseId: readString(tc.id) ?? "",
        },
      ];
    }

    case "error": {
      const partial = asRecord(ame.error);
      const errorMessage = readString(partial?.errorMessage) ?? "Stream error";
      return [{ type: "error", error: errorMessage, code: "pi_stream_error" }];
    }

    default: {
      return [];
    }
  }
};
const messageEnd = (event: Record<string, unknown>): AIMessage[] => {
  const message = asRecord(event.message);
  if (message?.role !== "assistant") {
    return [];
  }
  if (message.stopReason === "error") {
    return [
      {
        type: "error",
        error:
          typeof message.errorMessage === "string"
            ? message.errorMessage
            : "Pi request failed",
        code: "pi_request_error",
      },
    ];
  }
  if (!Array.isArray(message.content)) {
    return [];
  }

  const text = records(message.content)
    .filter((block) => block.type === "text")
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .join("");
  return text ? [{ type: "text", text }] : [];
};
export interface PiProcess {
  readonly alive: boolean;
  spawn: (path: string, cwd: string) => Promise<void>;
  send: (command: Record<string, unknown>) => void;
  sendAndWait: (
    command: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  onEvent: (listener: (event: Record<string, unknown>) => void) => () => void;
  kill: () => void;
}
// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface SessionConfig {
  createProcess: () => PiProcess;
  systemPrompt: string;
  cwd: string;
  parentSessionId: string | null;
  piExecutablePath: string;
  /** Model in "provider/modelId" format, e.g. "anthropic/claude-haiku-4-5". */
  model?: string;
  /**
   * A thinking level the selected model lists (`piSupportedThinkingLevels`).
   * Unset means Auto: nothing is sent and pi keeps the user's default.
   */
  reasoningEffort?: string;
  /** Whether the installed pi takes `set_thinking_level` session-scoped. */
  thinkingLevelsSupported: () => Promise<boolean>;
}

export class PiSDKSession extends BaseSession {
  private readonly config: SessionConfig;
  private process: PiProcess | null = null;

  constructor(config: SessionConfig) {
    super({ parentSessionId: config.parentSessionId });
    this.config = config;
  }

  private async startProcess(): Promise<PiProcess> {
    // The version check runs alongside the spawn, and only when a
    // level was picked.
    const levelAllowed = hasValue(this.config.reasoningEffort)
      ? this.config.thinkingLevelsSupported().catch(() => false)
      : Promise.resolve(false);
    this.process = this.config.createProcess();
    await this.process.spawn(this.config.piExecutablePath, this.config.cwd);

    // Set model if specified (format: "provider/modelId").
    // Note: before pi 0.84.3 RPC `set_model` also rewrote the user's
    // global default model (the same bug as `set_thinking_level`,
    // below). It is left as is here: picking a model is the
    // provider's core job, and that gate is a separate decision.
    if (hasValue(this.config.model)) {
      const [provider, ...rest] = this.config.model.split("/");
      const modelId = rest.join("/");
      if (hasValue(provider) && modelId) {
        try {
          await this.process.sendAndWait({
            type: "set_model",
            provider,
            modelId,
          });
        } catch {
          // Continue with Pi's default model
        }
      }
    }

    // Set the thinking level after the model: the levels a model
    // accepts depend on which model is selected. Only on a pi that
    // keeps it session-scoped (>= 0.84.3): older pi wrote it to the
    // user's global settings, so there the level is not offered
    // and, should one arrive anyway, not sent.
    if (hasValue(this.config.reasoningEffort) && (await levelAllowed)) {
      try {
        await this.process.sendAndWait({
          type: "set_thinking_level",
          level: this.config.reasoningEffort,
        });
      } catch {
        // Continue with Pi's own default thinking level
      }
    }

    // Get session ID
    try {
      const state = await this.process.sendAndWait({ type: "get_state" });
      if (typeof state.sessionId === "string") {
        this.resolveId(state.sessionId);
      }
    } catch {
      // Continue with placeholder ID
    }

    return this.process;
  }
  async *query(prompt: string): AsyncIterable<AIMessage> {
    const started = this.startQuery();
    if (!started) {
      yield BaseSession.BUSY_ERROR;
      return;
    }
    const { gen } = started;

    try {
      // Lazy-spawn subprocess
      if (!this.process || !this.process.alive) {
        this.process = await this.startProcess();
        if (!this.process.alive) {
          yield {
            type: "error",
            error:
              "Pi process exited during startup. Check that Pi is configured correctly (API keys, models).",
            code: "pi_startup_error",
          };
          return;
        }
      }

      // Build effective prompt (prepend system prompt on first query)
      const effectivePrompt = buildEffectivePrompt(
        prompt,
        this.config.systemPrompt,
        this._firstQuerySent
      );

      // Set up async queue to bridge callback events → async iterable
      const { push, close: finish, drain } = messageQueue();

      const unsubscribe = this.process.onEvent((event) => {
        const mapped = mapPiEvent(event, this.id);
        for (const msg of mapped) {
          push(msg);
          if (
            msg.type === "result" ||
            (msg.type === "error" &&
              (event.type === "agent_end" || event.type === "process_exited"))
          ) {
            finish();
          }
        }
      });

      // Send prompt — use sendAndWait to catch RPC-level rejections
      // (e.g. expired credentials, invalid session)
      try {
        await this.process.sendAndWait({
          type: "prompt",
          message: effectivePrompt,
        });
      } catch (error) {
        unsubscribe();
        yield {
          type: "error",
          error: `Pi rejected prompt: ${error instanceof Error ? error.message : String(error)}`,
          code: "pi_prompt_rejected",
        };
        return;
      }
      this._firstQuerySent = true;

      // Drain queue
      try {
        yield* drain();
      } finally {
        unsubscribe();
      }
    } catch (error) {
      yield {
        type: "error",
        error: error instanceof Error ? error.message : String(error),
        code: "provider_error",
      };
    } finally {
      this.endQuery(gen);
    }
  }

  abort(): void {
    if (this.process?.alive === true) {
      this.process.send({ type: "abort" });
    }
    super.abort();
  }

  /** Kill the subprocess. Called by the provider on dispose. */
  killProcess(): void {
    this.process?.kill();
    this.process = null;
  }
}
