import {
  CODEX_FALLBACK_MODELS,
  cliVersionFrom,
  effortList,
} from "@plannotator/core/model-catalog";
/**
 * Codex provider — `codex app-server` transport (registered as "codex-sdk").
 *
 * Why this replaces the old `@openai/codex-sdk` (codex exec) provider:
 *   The SDK ran `codex exec`, a headless one-shot mode that hard-codes
 *   `approval_policy = never`. In enterprise-managed Codex environments that
 *   ban `never`, Ask AI broke (GitHub #971). `codex exec` also has no channel
 *   to ask a human for approval.
 *
 * This provider instead drives a long-lived `codex app-server` process over
 * newline-delimited JSON-RPC 2.0 (stdio). The fix for #971 is simply to OMIT
 * `approvalPolicy` at `thread/start` so Codex resolves the user's + company's
 * configured policy itself; we pin `sandbox: "read-only"` to keep Ask AI safe.
 * Codex's approval prompts arrive as server→client JSON-RPC *requests*, which
 * we surface as the existing `permission_request` AIMessage and answer through
 * the existing `respondToPermission` path (same Allow/Deny UI as Claude).
 *
 * The registry name stays "codex-sdk" (it is the persisted cookie providerId,
 * the key in agents.ts, and the UI reasoning-effort gate) — only the transport
 * changed. Implemented with node:child_process so the same transport works under
 * both the Bun server and the Node (Pi) extension.
 *
 * Note: `codex app-server`'s `thread/start` has no `skipGitRepoCheck` param —
 * unlike `codex exec`, it does not gate on being inside a git repo, so the
 * #965 "Ask AI outside git repos" fix needs no special handling here.
 */
import type { CatalogModel } from "@plannotator/core/model-catalog";

import { messageQueue, ProviderSession } from "../base-session.ts";
import { buildEffectivePrompt, buildSystemPrompt } from "../context.ts";
import { registerProviderFactory } from "../provider.ts";
import {
  records,
  attempts,
  unsupportedSession,
  readString,
  asRecord,
  readNumber,
  hasValue,
} from "../types.ts";
import type {
  AIMessage,
  AIPermissionRequestMessage,
  AIProvider,
  AIProviderCapabilities,
  AISession,
  CodexSDKConfig,
  CreateSessionOptions,
} from "../types.ts";
import { CodexAppServerProcess } from "./child-io.ts";
import type { RpcMessage } from "./child-io.ts";

export { CodexAppServerProcess, classifyRpcMessage } from "./child-io.ts";
export type { RpcMessage, RpcClassification } from "./child-io.ts";

const PROVIDER_NAME = "codex-sdk";
const DEFAULT_MODEL = "gpt-5.6-sol";
/** Kill an idle app-server process after this long with no query. */
const IDLE_TIMEOUT_MS = 10 * 60_000;
/** Model discovery must not gate the AI panel: cap its handshake + model/list
 *  RPCs much shorter than RPC_TIMEOUT_MS so a codex that's installed but not
 *  logged in (or otherwise unresponsive) falls back to the static model list
 *  fast instead of blocking /api/ai/capabilities for the full timeout. */
const MODEL_DISCOVERY_TIMEOUT_MS = 6000;

const CMD_APPROVAL_METHOD = "item/commandExecution/requestApproval";
const FILE_APPROVAL_METHOD = "item/fileChange/requestApproval";
// Permission-profile escalation (extra network/filesystem access). Distinct
// response shape from the two above ({permissions} grant, not {decision}).
const PERMISSIONS_APPROVAL_METHOD = "item/permissions/requestApproval";

// ---------------------------------------------------------------------------
// Pure helpers (exported for testing)
// ---------------------------------------------------------------------------

/** Map Codex `model/list` entries to the shared catalog shape. */
export const codexCatalogFromModelList = (
  data: readonly RpcMessage[]
): CatalogModel[] =>
  data
    .filter(
      (m) => !hasValue(m.hidden) && typeof m.id === "string" && m.id.length > 0
    )
    .map((m) => {
      const efforts = (records(m.supportedReasoningEfforts) ?? [])
        .map((e) => e.reasoningEffort)
        .filter((e): e is string => typeof e === "string" && !!e);
      // Codex's own ModelPreset::supports_fast_mode: a `serviceTiers` entry whose
      // id is the fast tier's request value ("priority"; "fast" is its alias),
      // or the deprecated `additionalSpeedTiers` containing "fast".
      const serviceTiers = Array.isArray(m.serviceTiers)
        ? records(m.serviceTiers)
        : [];
      const speedTiers = Array.isArray(m.additionalSpeedTiers)
        ? m.additionalSpeedTiers
        : [];
      const fast =
        serviceTiers.some((t) => t?.id === "priority" || t?.id === "fast") ||
        speedTiers.includes("fast");
      return {
        id: readString(m.id) ?? "",
        label: (readString(m.displayName) ?? "") || (readString(m.id) ?? ""),
        ...(hasValue(m.isDefault) ? { default: true } : {}),
        ...(efforts.length ? { reasoningEfforts: effortList(efforts) } : {}),
        ...(typeof m.defaultReasoningEffort === "string" &&
        m.defaultReasoningEffort
          ? { defaultReasoningEffort: m.defaultReasoningEffort }
          : {}),
        ...(fast ? { fastMode: true } : {}),
      };
    });

const completedItem = (params: RpcMessage): AIMessage[] => {
  const item = asRecord(params.item);
  if (item?.type === "commandExecution") {
    const output = readString(item.aggregatedOutput) ?? "";
    const exitCode = readNumber(item.exitCode);
    return [
      {
        type: "tool_result",
        toolUseId: readString(item.id) ?? "",
        result:
          exitCode === null || exitCode === undefined
            ? output
            : `${output}\n[exit code: ${exitCode}]`,
      },
    ];
  }
  if (item?.type === "error") {
    return [{ type: "error", error: readString(item.message) ?? "Error" }];
  }
  // agentMessage / fileChange / reasoning: streamed via deltas or shown
  // via approvals — nothing to emit on completion.
  return [];
};

/**
 * Map a Codex app-server notification (`{ method, params }`) to AIMessages.
 * `sessionId` is the resolved thread id, injected into the terminal result.
 */
const codexError = (params: RpcMessage): AIMessage[] => {
  // Transient errors carry willRetry=true: Codex retries on its own and the
  // turn keeps going, so don't surface them — that would flash a spurious
  // failure right before the real answer arrives.
  if (params.willRetry === true) {
    return [];
  }
  // Codex's ErrorNotification nests the text under `error` (a TurnError with
  // a `message`); fall back to a top-level message for forward-compat.
  const errObj = asRecord(params.error);
  return [
    {
      type: "error",
      error:
        readString(errObj?.message) ??
        readString(params.message) ??
        "Unknown error",
      code: "codex_error",
    },
  ];
};
const IGNORED_EVENTS = new Set([
  "thread/started",
  "turn/started",
  "turn/diff/updated",
  "turn/plan/updated",
  "item/reasoning/textDelta",
  "item/reasoning/summaryTextDelta",
  "thread/tokenUsage/updated",
]);
export const mapCodexAppServerEvent = (
  notification: { method: string; params?: RpcMessage },
  sessionId: string
): AIMessage[] => {
  const { method } = notification;
  const params = notification.params ?? {};

  if (IGNORED_EVENTS.has(method)) {
    return [];
  }
  switch (method) {
    case "item/agentMessage/delta": {
      const delta = readString(params.delta);
      return hasValue(delta) ? [{ type: "text_delta", delta }] : [];
    }

    case "item/started": {
      const item = asRecord(params.item);
      if (item?.type === "commandExecution") {
        return [
          {
            type: "tool_use",
            toolName: "Bash",
            toolInput: { command: item.command ?? "" },
            toolUseId: readString(item.id) ?? "",
          },
        ];
      }
      return [];
    }

    case "item/completed": {
      return completedItem(params);
    }

    case "turn/completed": {
      const turn = asRecord(params.turn);
      const status = readString(turn?.status);
      if (status === "failed") {
        const error = asRecord(turn?.error);
        return [
          {
            type: "error",
            error: readString(error?.message) ?? "Turn failed",
            code: "turn_failed",
          },
        ];
      }
      return [{ type: "result", sessionId, success: true }];
    }

    case "error": {
      return codexError(params);
    }

    case "process_exited": {
      return [
        {
          type: "error",
          error: "Codex app-server process exited unexpectedly.",
          code: "provider_error",
        },
      ];
    }

    // Streaming-only / informational notifications we intentionally ignore.

    default: {
      return [{ type: "unknown", raw: notification }];
    }
  }
};

/**
 * Map an inbound approval REQUEST to a `permission_request` AIMessage so the
 * existing PermissionCard renders it. `requestId` correlates the user's later
 * decision back to the JSON-RPC request id.
 */
export const mapApprovalRequest = (
  method: string,
  params: RpcMessage,
  requestId: string
): AIPermissionRequestMessage => {
  const toolUseId = readString(params.itemId) ?? requestId;
  const reason = readString(params.reason);

  if (method === CMD_APPROVAL_METHOD) {
    return {
      type: "permission_request",
      requestId,
      toolName: "Bash",
      toolInput: {
        command: params.command ?? "",
        ...(hasValue(params.cwd) ? { cwd: params.cwd } : {}),
      },
      ...(hasValue(reason) ? { description: reason } : {}),
      toolUseId,
    };
  }

  if (method === FILE_APPROVAL_METHOD) {
    return {
      type: "permission_request",
      requestId,
      toolName: "FileChange",
      toolInput: {},
      title: reason ?? "Approve file changes",
      toolUseId,
    };
  }

  // Generic fallback for any other approval-shaped request.
  return {
    type: "permission_request",
    requestId,
    toolName: method,
    toolInput: params,
    ...(hasValue(reason) ? { description: reason } : {}),
    toolUseId,
  };
};

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class CodexAppServerProvider implements AIProvider {
  readonly name = PROVIDER_NAME;
  readonly capabilities: AIProviderCapabilities = {
    // thread/fork needs a shared thread store — out of scope
    fork: false,
    resume: true,
    streaming: true,
    tools: true,
  };
  // Fallback used only until fetchModels() replaces it with Codex's real list
  // (model/list).
  models: CatalogModel[] = CODEX_FALLBACK_MODELS;
  modelsSource: "fallback" | "discovered" = "fallback";
  /** The codex version, read from the discovery handshake's userAgent. */
  toolVersion: string | undefined;

  private readonly config: CodexSDKConfig;
  private readonly sessions = new Set<ProviderSession>();

  constructor(config: CodexSDKConfig) {
    this.config = config;
  }

  /**
   * Populate `models` from Codex's `model/list` — the real models plus each
   * model's actual supportedReasoningEfforts + defaultReasoningEffort. Spawns a
   * throwaway app-server (like the Pi/OpenCode providers' fetchModels). On
   * failure the static fallback stays and the error propagates, so the
   * runtime's once-wrapper may retry later.
   */
  async fetchModels(): Promise<void> {
    const proc = new CodexAppServerProcess();
    // Published together with the outcome (in `finally`), never before
    // model/list returns: a capabilities answer in between would pair the
    // version with the still-fallback list and the picker would say so.
    let version: string | undefined;
    try {
      await proc.start(
        this.config.codexExecutablePath ?? "codex",
        this.config.cwd ?? process.cwd(),
        MODEL_DISCOVERY_TIMEOUT_MS
      );
      // Kept even if model/list fails: the version explains a fallback list.
      version = cliVersionFrom(proc.userAgent);
      // model/list is paginated (nextCursor); aggregate every page into one list
      // so larger model catalogs aren't silently truncated. The page guard is a
      // safety stop against a misbehaving cursor, not an expected limit.
      const data: RpcMessage[] = [];
      let cursor: string | undefined;
      for await (const _page of attempts((index) => index < 50)) {
        const res = await proc.sendAndWait(
          {
            method: "model/list",
            params: {
              includeHidden: false,
              ...(hasValue(cursor) ? { cursor } : {}),
            },
          },
          MODEL_DISCOVERY_TIMEOUT_MS
        );
        data.push(...(records(res.data) ?? []));
        cursor = readString(res.nextCursor) ?? undefined;
        if (!hasValue(cursor)) {
          break;
        }
      }
      const models = codexCatalogFromModelList(data);
      if (models.length === 0) {
        throw new Error("codex reported no models");
      }
      this.models = models;
      this.modelsSource = "discovered";
    } finally {
      if (hasValue(version)) {
        this.toolVersion = version;
      }
      proc.kill();
    }
  }

  async createSession(options: CreateSessionOptions): Promise<AISession> {
    const session = createCodexSession({
      systemPrompt: buildSystemPrompt(options.context),
      cwd: options.cwd ?? this.config.cwd ?? process.cwd(),
      parentSessionId: null,
      codexExecutablePath: this.config.codexExecutablePath ?? "codex",
      model: options.model ?? this.config.model ?? DEFAULT_MODEL,
      ...(options.reasoningEffort !== undefined && {
        reasoningEffort: options.reasoningEffort,
      }),
      onClosed: (s) => {
        this.sessions.delete(s);
      },
    });
    this.sessions.add(session);
    return await Promise.resolve(session);
  }

  forkSession = unsupportedSession(
    "Codex does not support session forking. The endpoint layer should fall back to createSession()."
  );

  async resumeSession(sessionId: string): Promise<AISession> {
    const session = createCodexSession({
      // resumed thread already carries its context
      systemPrompt: null,
      cwd: this.config.cwd ?? process.cwd(),
      parentSessionId: null,
      codexExecutablePath: this.config.codexExecutablePath ?? "codex",
      model: this.config.model ?? DEFAULT_MODEL,
      resumeThreadId: sessionId,
      onClosed: (s) => {
        this.sessions.delete(s);
      },
    });
    this.sessions.add(session);
    return await Promise.resolve(session);
  }

  dispose(): void {
    for (const session of this.sessions) {
      session.dispose();
    }
    this.sessions.clear();
  }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface SessionConfig {
  systemPrompt: string | null;
  cwd: string;
  parentSessionId: string | null;
  codexExecutablePath: string;
  model: string;
  reasoningEffort?: string;
  resumeThreadId?: string;
  onClosed: (session: ProviderSession) => void;
}
const eventTurnId = (notif: {
  method: string;
  params: RpcMessage;
}): string | undefined =>
  notif.method === "turn/completed"
    ? readString(asRecord(notif.params.turn)?.id)
    : readString(notif.params.turnId);

const createCodexSession = (config: SessionConfig) => {
  let transport: CodexAppServerProcess | null = null;
  let threadStarted = false;
  /**
   * The thread id used on the wire for turn/start + turn/interrupt. Usually
   * equal to the client-facing `id`, but decoupled so a resume failure can
   * fall back to a fresh thread without breaking the client's session id.
   */
  let liveThreadId: string | null = null;
  let activeTurnId: string | null = null;
  /** A turn we aborted; its still-arriving events must be ignored (it may keep
   *  flushing output on the shared thread before Codex stops it). */
  let abandonedTurnId: string | null = null;
  /** requestId → inbound JSON-RPC request id awaiting a decision. */
  const pendingApprovals = new Map<string, string | number>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const threadStartParams = (): RpcMessage => ({
    method: "thread/start",
    params: {
      model: config.model,
      cwd: config.cwd,
      sandbox: "read-only",
    },
  });
  const ensureThread = async (): Promise<void> => {
    if (transport?.alive === true && threadStarted) {
      return;
    }

    if (!transport || !transport.alive) {
      transport = new CodexAppServerProcess();
      await transport.start(config.codexExecutablePath, config.cwd);
      threadStarted = false;
    }
    if (threadStarted) {
      return;
    }

    if (hasValue(session.resolvedId)) {
      // Resume an existing thread (explicit resume, or after an idle restart).
      try {
        await transport.sendAndWait({
          method: "thread/resume",
          params: { threadId: session.resolvedId },
        });
        liveThreadId = session.resolvedId;
      } catch {
        // The stored rollout is unavailable — start a fresh thread on the wire
        // but keep the client-facing session id stable (history is lost, but
        // the chat keeps working).
        const res = await transport.sendAndWait(threadStartParams());
        liveThreadId =
          readString(asRecord(res.thread)?.id) ?? session.resolvedId;
      }
    } else {
      const res = await transport.sendAndWait(threadStartParams());
      const threadId = readString(asRecord(res.thread)?.id);
      if (hasValue(threadId)) {
        session.identify(threadId);
        liveThreadId = threadId;
      }
    }
    threadStarted = true;
  };
  const interruptActiveTurn = (): void => {
    const threadId = liveThreadId ?? session.resolvedId;
    if (transport && hasValue(activeTurnId) && hasValue(threadId)) {
      transport
        .sendAndWait({
          method: "turn/interrupt",
          params: { threadId, turnId: activeTurnId },
        })
        .catch(() => {
          /* Already interrupted. */
        });
    }
  };
  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const scheduleIdleTimer = () => {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      // Kill the idle transport but keep the session resumable: the next query
      // re-spawns and `thread/resume`s the persisted thread id.
      transport?.kill();
      transport = null;
      threadStarted = false;
    }, IDLE_TIMEOUT_MS);
    // Don't keep the event loop alive solely for the idle timer.
    idleTimer.unref?.();
  };
  const session = new ProviderSession(
    {
      parentSessionId: config.parentSessionId,
      ...(config.resumeThreadId === undefined
        ? {}
        : {
            initialId: config.resumeThreadId,
            resolvedId: config.resumeThreadId,
          }),
    },
    {
      async *query(current, prompt, controller) {
        const { signal } = controller;
        const gen = current.generation;
        clearIdleTimer();
        await ensureThread();
        // Stopped (or superseded by a newer query) during startup — bail before
        // creating a turn so Codex doesn't run one in the background.
        if (signal.aborted) {
          return;
        }

        const proc = transport;
        if (!proc || !proc.alive) {
          yield {
            type: "error",
            error:
              "Codex app-server exited during startup. Check that Codex is installed and authenticated (`codex login`).",
            code: "codex_startup_error",
          };
          return;
        }

        const effectivePrompt = buildEffectivePrompt(
          prompt,
          config.systemPrompt,
          session.hasSentPrompt
        );

        const { push, close: finish, drain } = messageQueue();
        // Generation guard: once a newer query starts (or this one is aborted and
        // superseded), this turn's listeners must not push to its queue, end the
        // wrong turn, or mutate shared session state.
        const isCurrent = () => session.generation === gen;

        // Set once turn/start returns. Events that carry a different turn id —
        // e.g. a just-aborted turn still flushing output on the same thread — are
        // then ignored, so an old turn can't pollute or end this one.
        let myTurnId: string | null = null;

        const unsubEvents = proc.onEvent((notif) => {
          if (!isCurrent()) {
            return;
          }
          if (notif.method !== "process_exited") {
            const evTurn = eventTurnId(notif);
            // Reject an aborted turn's stragglers, or — once our turn id is known —
            // any event from a different turn.
            if (
              hasValue(evTurn) &&
              (evTurn === abandonedTurnId ||
                (hasValue(myTurnId) && evTurn !== myTurnId))
            ) {
              return;
            }
          }
          for (const msg of mapCodexAppServerEvent(notif, session.id)) {
            push(msg);
          }
          if (
            notif.method === "turn/completed" ||
            notif.method === "process_exited"
          ) {
            finish();
          }
        });
        const unsubRequests = proc.onRequest((method, id, params) => {
          // Permission-profile escalation (network/fs). Ask AI runs read-only, so
          // deny it by granting nothing — this is exactly Codex's own cancel
          // response (empty profile + turn scope), which lets the turn continue
          // sandboxed instead of failing with "Unsupported request". An interactive
          // grant card is deferred (Phase 2). Answered regardless of generation.
          if (method === PERMISSIONS_APPROVAL_METHOD) {
            proc.respond(id, { permissions: {}, scope: "turn" });
            return;
          }
          const isApproval =
            method === CMD_APPROVAL_METHOD || method === FILE_APPROVAL_METHOD;
          // Cancel approvals from a superseded generation or a different turn
          // (e.g. a just-aborted turn) instead of surfacing them to this UI.
          const evTurn = readString(params.turnId);
          const staleTurn =
            isApproval &&
            hasValue(evTurn) &&
            (evTurn === abandonedTurnId ||
              (hasValue(myTurnId) && evTurn !== myTurnId));
          if (!isCurrent() || staleTurn) {
            if (isApproval) {
              proc.respond(id, { decision: "cancel" });
            } else {
              proc.respondError(id, `Unsupported request: ${method}`);
            }
            return;
          }
          if (isApproval) {
            const requestId = String(id);
            pendingApprovals.set(requestId, id);
            push(mapApprovalRequest(method, params, requestId));
          } else {
            proc.respondError(id, `Unsupported request: ${method}`);
          }
        });

        // End the drain loop promptly on abort instead of waiting for turn/completed
        // (which may never arrive if startup was interrupted).
        const onAbort = () => {
          finish();
        };
        signal.addEventListener("abort", onAbort);

        const cleanup = () => {
          signal.removeEventListener("abort", onAbort);
          unsubEvents();
          unsubRequests();
          // Only the current turn owns the shared session state; a superseded turn
          // must not wipe the live turn's id or approvals.
          if (isCurrent()) {
            activeTurnId = null;
            pendingApprovals.clear();
          }
        };

        try {
          const res = await proc.sendAndWait({
            method: "turn/start",
            params: {
              threadId: liveThreadId ?? session.id,
              input: [
                { type: "text", text: effectivePrompt, text_elements: [] },
              ],
              ...(hasValue(config.reasoningEffort) && {
                effort: config.reasoningEffort,
              }),
            },
          });
          myTurnId = readString(asRecord(res.turn)?.id) ?? null;
          activeTurnId = myTurnId;
        } catch (error) {
          cleanup();
          yield {
            type: "error",
            error: `Codex rejected the turn: ${error instanceof Error ? error.message : String(error)}`,
            code: "codex_turn_rejected",
          };
          return;
        }
        session.markSent();

        // Aborted while turn/start was in flight — now that we know the turn id,
        // interrupt it and stop, instead of streaming a turn the user cancelled.
        if (signal.aborted) {
          if (hasValue(myTurnId)) {
            abandonedTurnId = myTurnId;
          }
          interruptActiveTurn();
          cleanup();
          return;
        }

        try {
          yield* drain();
        } finally {
          cleanup();
        }
      },
      afterQuery: scheduleIdleTimer,
      respondToPermission(requestId: string, allow: boolean): void {
        const id = pendingApprovals.get(requestId);
        if (id === undefined || !transport) {
          return;
        }
        pendingApprovals.delete(requestId);
        transport.respond(id, { decision: allow ? "accept" : "decline" });
      },
      abort(): void {
        // Tear down the turn cleanly: cancel outstanding approvals so Codex doesn't
        // hang, interrupt the active turn, but keep the transport alive (resumable).
        if (transport) {
          for (const [, id] of pendingApprovals) {
            transport.respond(id, { decision: "cancel" });
          }
          pendingApprovals.clear();
          // Remember the turn so any output it keeps flushing is ignored.
          if (hasValue(activeTurnId)) {
            abandonedTurnId = activeTurnId;
          }
          interruptActiveTurn();
        }
      },
      /** Kill the transport and release the session (idle timeout, evict, dispose). */
      dispose(): void {
        clearIdleTimer();
        transport?.kill();
        transport = null;
        threadStarted = false;
        pendingApprovals.clear();
        config.onClosed(session);
      },
    }
  );
  return session;
};

// ---------------------------------------------------------------------------
// Factory registration (same name as the old SDK provider)
// ---------------------------------------------------------------------------

registerProviderFactory(
  PROVIDER_NAME,
  async (config) =>
    await Promise.resolve(
      new CodexAppServerProvider({ ...config, type: PROVIDER_NAME })
    )
);
