/// <reference lib="es2023.array" />
/// <reference lib="es2024.promise" />
/**
 * Core types for the Plannotator AI provider layer.
 *
 * This module defines the abstract interfaces that any agent runtime
 * (Claude Agent SDK, OpenCode, future providers) must implement to
 * power AI features inside Plannotator's plan review and code review UIs.
 */

// ---------------------------------------------------------------------------
// Context — what the AI session knows about
// ---------------------------------------------------------------------------

import { hasValue } from "@plannotator/core/ai-context";
import type { AIContext } from "@plannotator/core/ai-context";
import type { CatalogModel } from "@plannotator/core/model-catalog";

export { hasValue, required } from "@plannotator/core/ai-context";
export type {
  AIContext,
  AIContextMode,
  PlanContext,
  CodeReviewContext,
  AnnotateContext,
  ParentSession,
} from "@plannotator/core/ai-context";
export type { CatalogModel } from "@plannotator/core/model-catalog";

// ---------------------------------------------------------------------------
// Messages — what streams back from the AI
// ---------------------------------------------------------------------------

export interface AITextMessage {
  type: "text";
  text: string;
}

export interface AITextDeltaMessage {
  type: "text_delta";
  delta: string;
}

export interface AIToolUseMessage {
  type: "tool_use";
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string;
}

export interface AIToolResultMessage {
  type: "tool_result";
  toolUseId?: string;
  result: string;
}

export interface AIErrorMessage {
  type: "error";
  error: string;
  code?: string;
}

export interface AIResultMessage {
  type: "result";
  sessionId: string;
  success: boolean;
  /** The final text result (if success). */
  result?: string;
  /** Total cost in USD (if available). */
  costUsd?: number;
  /** Number of agentic turns used. */
  turns?: number;
}

export interface AIPermissionRequestMessage {
  type: "permission_request";
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  displayName?: string;
  description?: string;
  toolUseId: string;
}

/**
 * Progress of a question that has not started answering yet. Only the
 * "Ask this session" provider emits it: `waiting` while a busy session
 * finishes its turn, `interrupting` while it is being stopped, `running`
 * once the question was delivered.
 */
export interface AIStatusMessage {
  type: "status";
  status: "waiting" | "interrupting" | "running";
}

export interface AIUnknownMessage {
  type: "unknown";
  /** The raw message from the provider, for debugging/transparency. */
  raw: Record<string, unknown>;
}

export type AIMessage =
  | AITextMessage
  | AITextDeltaMessage
  | AIToolUseMessage
  | AIToolResultMessage
  | AIErrorMessage
  | AIResultMessage
  | AIPermissionRequestMessage
  | AIStatusMessage
  | AIUnknownMessage;

/** Per-question options. Providers that do not understand a field ignore it. */
export interface AIQueryOptions {
  /**
   * What to do when the host session is busy ("Ask this session" only):
   * `wait` holds the question until the session is idle, `interrupt` stops
   * the session's current work first. Absent: report `agent_busy` and let the
   * reviewer choose.
   */
  busyPolicy?: "wait" | "interrupt";
  /**
   * "Ask this session" only: the reviewer's unsubmitted (draft) annotations,
   * as the plain list `formatDraftAnnotationsForAsk` builds. The bridge wraps
   * it in a read-only frame (`formatSessionAskText`), never as feedback. An
   * empty string means the drafts sent earlier were all removed; absent means
   * nothing changed since the session last saw them.
   */
  draftAnnotations?: string;
}

// ---------------------------------------------------------------------------
// Session — a live conversation with the AI
// ---------------------------------------------------------------------------

export interface AISession {
  /** Unique identifier for this session. */
  readonly id: string;

  /**
   * The parent session this was forked from, if any.
   * Null for fresh sessions.
   */
  readonly parentSessionId: string | null;

  /**
   * Send a prompt and stream back messages.
   * The returned async iterable yields messages as they arrive.
   */
  query: (prompt: string, options?: AIQueryOptions) => AsyncIterable<AIMessage>;

  /**
   * Abort the current in-flight query.
   * Safe to call if no query is running (no-op).
   */
  abort: () => void;

  /** Whether a query is currently in progress. */
  readonly isActive: boolean;

  /**
   * Respond to a permission request from the provider.
   * Called when the user approves or denies a tool use in the UI.
   */
  respondToPermission?: (
    requestId: string,
    allow: boolean,
    message?: string
  ) => void;

  /**
   * Release any long-lived resources held by this session (e.g. a spawned
   * subprocess). Called by the SessionManager when a session is evicted or
   * removed. Optional — providers without persistent resources omit it.
   */
  dispose?: () => void;

  /**
   * Callback invoked when the real session ID is resolved from the provider.
   * Set by the SessionManager to remap its internal tracking key.
   */
  onIdResolved?: (oldId: string, newId: string) => void;
}

// ---------------------------------------------------------------------------
// Provider — the pluggable backend
// ---------------------------------------------------------------------------

export interface AIProviderCapabilities {
  /** Whether the provider supports forking from a parent session. */
  fork: boolean;
  /** Whether the provider supports resuming a prior session by ID. */
  resume: boolean;
  /** Whether the provider streams partial text deltas. */
  streaming: boolean;
  /** Whether the provider can execute tools (read files, search, etc.). */
  tools: boolean;
}

export interface CreateSessionOptions {
  /** The context (plan, diff, file) to seed the session with. */
  context: AIContext;
  /**
   * Working directory override for the agent session.
   * Falls back to the provider's configured cwd if omitted.
   */
  cwd?: string;
  /**
   * Model override. Provider-specific string.
   * Falls back to provider default if omitted.
   */
  model?: string;
  /**
   * Maximum agentic turns for the session.
   * Keeps inline chat cost-bounded.
   */
  maxTurns?: number;
  /**
   * Maximum budget in USD for this session.
   */
  maxBudgetUsd?: number;
  /**
   * Reasoning effort level — one of the selected model's `reasoningEfforts`.
   * Controls how much thinking the model does before responding.
   */
  reasoningEffort?: string;
}

/**
 * An AI provider implements the bridge between Plannotator and a specific
 * agent runtime. The provider is responsible for:
 *
 * 1. Creating new AI sessions seeded with review context
 * 2. Forking from parent agent sessions to maintain conversation history
 * 3. Streaming responses back as AIMessage events
 *
 * Providers are registered by name and selected at runtime based on the
 * host environment (Claude Code → "claude-agent-sdk", OpenCode → "opencode-sdk").
 */
export interface AIProvider {
  /** Unique name for this provider (e.g. "claude-agent-sdk"). */
  readonly name: string;

  /** What this provider can do. */
  readonly capabilities: AIProviderCapabilities;

  /** Available models for this provider. */
  readonly models?: readonly CatalogModel[];

  /**
   * Where `models` came from, for providers that start on a static fallback:
   * `fallback` until discovery succeeds, then `discovered`. Clients use it to
   * retry a fallback answer on a later load instead of caching it.
   */
  readonly modelsSource?: "fallback" | "discovered";

  /**
   * The installed CLI's version, captured once during model discovery (never
   * spawned on its own). Absent until discovery has run, or when the tool
   * did not report one.
   */
  readonly toolVersion?: string | undefined;

  /** Display label overriding the provider-name lookup (e.g. "Ask this session · Pi"). */
  readonly label?: string;

  /**
   * Present only on the "Ask this session" provider: the live host status,
   * reported by `/api/ai/capabilities` so the client can default to it.
   */
  readonly sessionBridge?: {
    host: string;
    status: "ready" | "busy" | "blocked" | "gone";
    modes: { turn: boolean; transient: boolean };
    /** `false` only when the host never interrupts the session's work. */
    interruptible?: false;
  };

  /**
   * Create a fresh session (no parent history).
   * Context is injected via the system prompt.
   */
  createSession: (options: CreateSessionOptions) => Promise<AISession>;

  /**
   * Fork from a parent agent session.
   *
   * The new session inherits the parent's full conversation history
   * (files read, analysis performed, decisions made) and additionally
   * receives the Plannotator review context. This enables the user to
   * ask contextual questions like "why did you change this function?"
   * without the AI losing insight.
   *
   * Providers that don't support real forking MUST throw. The endpoint
   * layer checks `capabilities.fork` before calling this, so it should
   * only be reached by providers that genuinely support history inheritance.
   */
  forkSession: (options: CreateSessionOptions) => Promise<AISession>;

  /**
   * Resume a previously created Plannotator AI session by its ID.
   * Used when the user returns to a conversation they started earlier.
   *
   * If the provider doesn't support resuming, this should throw.
   */
  resumeSession: (sessionId: string) => Promise<AISession>;

  /**
   * Clean up any resources held by the provider.
   * Called when the server shuts down.
   */
  dispose: () => void;
}

// ---------------------------------------------------------------------------
// Provider configuration
// ---------------------------------------------------------------------------

/**
 * Configuration passed to a provider factory.
 * Each provider type may extend this with its own fields.
 */
export interface AIProviderConfig {
  /** Provider type identifier (matches AIProvider.name). */
  type: string;
  /** Working directory for the agent. */
  cwd?: string;
  /** Default model to use. */
  model?: string;
}

export interface ClaudeAgentSDKConfig extends AIProviderConfig {
  type: "claude-agent-sdk";
  /**
   * Tools the AI session is allowed to use.
   * Defaults to read-only tools for safety in inline chat.
   */
  allowedTools?: string[];
  /**
   * Permission mode for the session.
   * Defaults to "default" (inherits user's existing permission rules).
   */
  permissionMode?: "default" | "plan" | "bypassPermissions";
  /**
   * Explicit path to the claude CLI binary.
   * Required when running inside a compiled binary where PATH resolution
   * doesn't work the same way (e.g., bun build --compile).
   */
  claudeExecutablePath?: string;
  /**
   * Setting sources to load permission rules from.
   * Loads user's existing Claude Code permission rules so inline chat
   * inherits what they've already approved.
   */
  settingSources?: string[];
}

export interface CodexSDKConfig extends AIProviderConfig {
  type: "codex-sdk";
  /**
   * Sandbox mode controls what the Codex agent can do.
   * Defaults to "read-only" for safety in inline chat.
   */
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  /**
   * Explicit path to the codex CLI binary.
   * Required when running inside a compiled binary where PATH resolution
   * doesn't work the same way (e.g., bun build --compile).
   */
  codexExecutablePath?: string;
}

export interface PiSDKConfig extends AIProviderConfig {
  type: "pi-sdk";
  /**
   * Explicit path to the pi CLI binary.
   * Required when running inside a compiled binary where PATH resolution
   * doesn't work the same way (e.g., bun build --compile).
   */
  piExecutablePath?: string;
}

export interface OpenCodeConfig extends AIProviderConfig {
  type: "opencode-sdk";
  /** Hostname for the OpenCode server. Default: "127.0.0.1". */
  hostname?: string;
  /** Port for the spawned OpenCode server. Default: 0 (OS-assigned free port). */
  port?: number;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const requireRecord = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new TypeError("Expected an object");
  }
  return value;
};
export const asRecord = (value: unknown) =>
  isRecord(value) ? value : undefined;
export const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
export const readString = (value: unknown) =>
  typeof value === "string" ? value : undefined;
export const readNumber = (value: unknown) =>
  typeof value === "number" ? value : undefined;

export const unsupportedSession =
  (reason: string) => async (): Promise<never> =>
    await Promise.reject(new Error(reason));
export const attempts = async function* attempts(
  shouldContinue: (index: number) => boolean
) {
  for (let index = 0; shouldContinue(index); index += 1) {
    yield index;
  }
};
export const inOrder = async function* inOrder<T>(items: Iterable<T>) {
  yield* items;
};
export const fromCallback = async <T = void>(
  register: (
    resolve: (value: T) => void,
    reject: (error: unknown) => void
  ) => void
): Promise<T> => {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  try {
    register(resolve, reject);
  } catch (error) {
    reject(error);
  }
  return await promise;
};
/**
 * Shared session base class — extracts the common lifecycle, abort, and
 * ID-resolution logic that every AIProvider session needs.
 *
 * Concrete providers extend this and implement query().
 */
export abstract class BaseSession implements AISession {
  readonly parentSessionId: string | null;
  onIdResolved?: (oldId: string, newId: string) => void;

  protected _placeholderId: string;
  protected _resolvedId: string | null = null;
  protected _isActive = false;
  protected _currentAbort: AbortController | null = null;
  protected _queryGen = 0;
  protected _firstQuerySent = false;

  constructor(opts: { parentSessionId: string | null; initialId?: string }) {
    this.parentSessionId = opts.parentSessionId;
    this._placeholderId = opts.initialId ?? crypto.randomUUID();
  }

  get id(): string {
    return this._resolvedId ?? this._placeholderId;
  }

  get isActive(): boolean {
    return this._isActive;
  }

  // ---------------------------------------------------------------------------
  // Query lifecycle helpers — call from concrete query() implementations
  // ---------------------------------------------------------------------------

  /** Error message returned when a query is already active. */
  static readonly BUSY_ERROR: AIMessage = {
    type: "error",
    error:
      "A query is already in progress. Abort the current query before sending a new one.",
    code: "session_busy",
  };

  /**
   * Call at the start of query(). Returns the generation number and abort
   * signal, or null if the session is busy.
   */
  protected startQuery(): { gen: number; signal: AbortSignal } | null {
    if (this._isActive) {
      return null;
    }

    this._queryGen += 1;
    const gen = this._queryGen;
    this._isActive = true;
    this._currentAbort = new AbortController();
    return { gen, signal: this._currentAbort.signal };
  }

  /**
   * Call in the finally block of query(). Only clears state if the
   * generation matches (prevents a stale finally from clobbering a newer query).
   */
  protected endQuery(gen: number): void {
    if (this._queryGen === gen) {
      this._isActive = false;
      this._currentAbort = null;
    }
  }

  /**
   * Call when the provider resolves the real session ID from the backend.
   * Fires the onIdResolved callback so the SessionManager can remap its key.
   */
  protected resolveId(newId: string): void {
    if (hasValue(this._resolvedId)) {
      return;
      // Already resolved
    }
    const oldId = this._placeholderId;
    this._resolvedId = newId;
    this.onIdResolved?.(oldId, newId);
  }

  /**
   * Abort the current in-flight query. Subclasses should call super.abort()
   * after any provider-specific cleanup.
   */
  abort(): void {
    if (this._currentAbort) {
      this._currentAbort.abort();
      this._isActive = false;
      this._currentAbort = null;
    }
  }

  abstract query(
    prompt: string,
    options?: AIQueryOptions
  ): AsyncIterable<AIMessage>;
}
