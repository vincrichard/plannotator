import type { AIContext } from "@plannotator/core";
import { isRecord } from "@plannotator/core/project";
import {
  useLayoutEffect,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type { AIQuestion, AIResponse } from "../types";
import { SESSION_ASK_ERROR_CODES } from "../utils/ai-provider";
import { runWithCleanup } from "../utils/async";
import { generateId } from "../utils/generate-id";
import { requireValue, hasText } from "../utils/values";

export interface AIChatEntry {
  question: AIQuestion;
  response: AIResponse;
}

export interface PendingPermission {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  displayName?: string;
  description?: string;
  toolUseId: string;
  decided?: "allow" | "deny";
}

export interface AIChatThread {
  id: string;
  title: string;
  sessionId: string | null;
  messages: AIChatEntry[];
  permissionRequests: PendingPermission[];
}

export interface AskAIParams {
  prompt: string;
  filePath?: string;
  lineStart?: number;
  lineEnd?: number;
  side?: "old" | "new";
  selectedCode?: string;
  scope?: AIQuestion["scope"];
  contextUpdate?: string;
  /** What the user is currently viewing (changes mid-session, so it rides with
   *  each question rather than the once-created session context). */
  viewing?: { scope: "all" | "file"; filePath?: string };
  /** Context block prepended to the message (e.g. the "changes under review"
   *  description). Rides with each question so it reflects the live view. */
  contextPreamble?: string;
  /** "Ask this session" only: what to do when the host session is busy
   *  ("wait" = ask when it finishes, "interrupt" = stop its turn and ask now). */
  busyPolicy?: "wait" | "interrupt";
  /** "Ask this session" only: the reviewer's CURRENT unsubmitted annotations
   *  as a plain list (`formatDraftAnnotationsForAsk`; '' when there are none).
   *  The hook sends it only when it differs from what this session last
   *  received, and the server frames it as read-only context, never as
   *  feedback (#1748). Leave unset for every other provider. */
  draftAnnotations?: string;
}

/** What to send as `draftAnnotations` for one question: the list when this
 *  session has not received it yet, '' once to clear drafts it saw earlier,
 *  nothing when it already has the current list. */
export const draftAnnotationsToSend = (
  delivered: { sessionId: string; text: string } | null,
  sessionId: string,
  current: string | undefined
): string | undefined => {
  if (current === undefined) {
    return undefined;
  }
  const seen = delivered?.sessionId === sessionId ? delivered.text : "";
  return current === seen ? undefined : current;
};

/** `draftAnnotationsToSend` key for "Ask this session": one host session per page. */
const BRIDGE_DRAFTS_KEY = "session-bridge";

/** Stream messages that show the session received the question. */
const DELIVERED_MESSAGE_TYPES = new Set([
  "text_delta",
  "text",
  "tool_use",
  "tool_result",
  "result",
]);

/** Overrides for re-asking a question that ended in a busy/gone/blocked answer. */
export interface AIRetryOptions {
  busyPolicy?: "wait" | "interrupt";
  /** Ask a different provider instead (a fresh session is created for it). */
  providerId?: string;
  /** Replace parts of the original question (e.g. a provider-specific preamble). */
  params?: Partial<AskAIParams>;
}

interface UseAIChatOptions {
  context: AIContext | null;
  providerId?: string | null;
  model?: string | null;
  reasoningEffort?: string | null;
  buildPrompt?: (params: AskAIParams) => string;
  threadTitle?: string;
}

/** `line 41` / `lines 41–44` (the export's spelling) for a selection's
 *  source lines; `null` when the scope carries no valid line. */
const selectionLinesLabel = (
  lineStart: unknown,
  lineEnd: unknown
): string | null => {
  if (
    typeof lineStart !== "number" ||
    !Number.isInteger(lineStart) ||
    lineStart < 1
  ) {
    return null;
  }
  const end =
    typeof lineEnd === "number" &&
    Number.isInteger(lineEnd) &&
    lineEnd > lineStart
      ? lineEnd
      : lineStart;
  return end === lineStart ? `line ${lineStart}` : `lines ${lineStart}–${end}`;
};

export const buildDefaultPrompt = (params: AskAIParams): string => {
  // The "changes under review" context (and any other preamble) leads the
  // message, so the agent is oriented to the live view before the question and
  // the existing file/line/viewing notes.
  const pre = hasText(params.contextPreamble?.trim())
    ? `${params.contextPreamble.trim()}\n\n`
    : "";

  const base = ((): string => {
    if (
      hasText(params.filePath) &&
      params.lineStart !== null &&
      params.lineStart !== undefined &&
      params.lineEnd !== null &&
      params.lineEnd !== undefined
    ) {
      const lineRef =
        params.lineStart === params.lineEnd
          ? `line ${params.lineStart}`
          : `lines ${params.lineStart}-${params.lineEnd}`;
      const sideLabel = params.side === "new" ? "new (added)" : "old (removed)";
      const codeBlock = hasText(params.selectedCode)
        ? `\n\`\`\`\n${params.selectedCode}\n\`\`\`\n`
        : "";
      return `Re: ${params.filePath}, ${lineRef} (${sideLabel} side)${codeBlock}\n${params.prompt}`;
    }

    if (hasText(params.filePath)) {
      return `Re: ${params.filePath} (entire file)\n\n${params.prompt}`;
    }

    if (params.scope?.kind === "selection") {
      const label = hasText(params.scope.label)
        ? `Re: ${params.scope.label}`
        : "Re: selected text";
      const lines = selectionLinesLabel(
        params.scope.lineStart,
        params.scope.lineEnd
      );
      const sourceParts = [params.scope.sourcePath, lines].filter(Boolean);
      const source =
        sourceParts.length > 0 ? `\nSource: ${sourceParts.join(", ")}` : "";
      const selection = hasText(params.scope.text)
        ? `\n\nSelected text:\n\`\`\`\n${params.scope.text}\n\`\`\``
        : "";
      const detail = hasText(params.scope.detail?.trim())
        ? `\n\nSelected element:\n${params.scope.detail.trim()}`
        : "";
      return `${label}${source}${selection}${detail}\n\n${params.prompt}`;
    }

    // General question (no explicit file/line/selection): tell the agent what the
    // user is currently looking at so it can scope its own investigation.
    if (params.viewing) {
      const note =
        params.viewing.scope === "file" && hasText(params.viewing.filePath)
          ? `[The user is currently viewing ${params.viewing.filePath}]`
          : "[The user is currently viewing all changed files]";
      return `${note}\n${params.prompt}`;
    }

    return params.prompt;
  })();

  return pre + base;
};

const createThread = (title = "Chat"): AIChatThread => ({
  id: generateId("ai-thread"),
  title,
  sessionId: null,
  messages: [],
  permissionRequests: [],
});

const createAbortError = (message: string): Error => {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
};

/**
 * Transport for the AI chat wire. Each method maps to one Plannotator
 * `/api/ai/*` endpoint. The default reproduces today's fetches verbatim;
 * a host (e.g. Workspaces) calls `setAITransport` once at startup to route
 * AI traffic through its own backend. The SSE reader loop, epoch guards, and
 * supersede-abort position in the hook are unaffected — only the wire is swapped.
 */
export interface AITransport {
  /** POST /api/ai/session — create or fork a session. */
  session: (body: unknown, signal: AbortSignal) => Promise<Response>;
  /** POST /api/ai/query — send a message; returns the streaming SSE response. */
  query: (body: unknown, signal: AbortSignal) => Promise<Response>;
  /** POST /api/ai/abort — abort a session (supersede + standalone). Resolves once
      the server acknowledges so a following query can await it (best-effort, never rejects). */
  abort: (body: unknown) => Promise<unknown>;
  /** POST /api/ai/permission — respond to a permission request. Fire-and-forget. */
  permission: (body: unknown) => void;
}

/** Default transport — Plannotator's local `/api/ai/*` fetches, verbatim. */
const defaultAITransport: AITransport = {
  session: async (body, signal) =>
    await fetch("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
  query: async (body, signal) =>
    await fetch("/api/ai/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
  abort: async (body) =>
    await fetch("/api/ai/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {
      /* No action required. */
    }),
  permission: (body) => {
    fetch("/api/ai/permission", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {
      /* No action required. */
    });
  },
};

// Module-level transport, stable identity. Defaults to Plannotator's behavior so
// the hook and its callers are unchanged. A host overrides it once at startup.
let aiTransport: AITransport = defaultAITransport;
const requestError = async (
  res: Response,
  fallback: string
): Promise<Error> => {
  const data: unknown = await res.json().catch(() => ({ error: fallback }));
  const message =
    isRecord(data) && typeof data.error === "string" ? data.error : "";
  return new Error(message || `HTTP ${res.status}`);
};

type ChatMessage = Record<string, unknown> & { type: string };

const isChatMessage = (value: unknown): value is ChatMessage =>
  isRecord(value) && typeof value.type === "string";

const readChatStream = async (
  stream: ReadableStream<Uint8Array>,
  onMessage: (msg: ChatMessage) => void
) => {
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = stream.getReader();
  const chunks = {
    [Symbol.asyncIterator]() {
      return {
        next: async (): Promise<IteratorResult<Uint8Array>> => {
          const result = await reader.read();
          return result.done ? { done: true, value: undefined } : result;
        },
      };
    },
  };
  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = requireValue(lines.pop());
    for (const line of lines) {
      if (!line.startsWith("data: ") || line === "data: [DONE]") {
        continue;
      }
      try {
        const message: unknown = JSON.parse(line.slice(6));
        if (isChatMessage(message)) {
          onMessage(message);
        }
      } catch {
        // Ignore malformed SSE lines.
      }
    }
  }
};

const parsePermission = (message: ChatMessage): PendingPermission | null => {
  const {
    requestId,
    toolName,
    toolInput,
    toolUseId,
    title,
    displayName,
    description,
  } = message;
  if (
    typeof requestId !== "string" ||
    typeof toolName !== "string" ||
    !isRecord(toolInput) ||
    typeof toolUseId !== "string"
  ) {
    return null;
  }
  return {
    requestId,
    toolName,
    toolInput,
    toolUseId,
    ...(typeof title === "string" && { title }),
    ...(typeof displayName === "string" && { displayName }),
    ...(typeof description === "string" && { description }),
  };
};

type UpdateResponse = (response: AIResponse) => AIResponse;

const responseUpdate = (message: ChatMessage): UpdateResponse | null => {
  const { type, status, delta, text, error, code, result } = message;
  switch (type) {
    case "text_delta": {
      return ({ status: _status, ...rest }) => ({
        ...rest,
        text: rest.text + (typeof delta === "string" ? delta : ""),
      });
    }
    case "status": {
      return ({ status: _status, ...rest }) =>
        status === "waiting" || status === "interrupting"
          ? { ...rest, status }
          : rest;
    }
    case "text": {
      return (response) =>
        response.text || typeof text !== "string"
          ? response
          : { ...response, text };
    }
    case "error": {
      // When the user takes over the session, keep the partial answer and show a notice.
      if (code === SESSION_ASK_ERROR_CODES.takenOver) {
        return ({ status: _status, notice: _notice, ...rest }) => ({
          ...rest,
          isStreaming: false,
          ...(typeof error === "string" && { notice: error }),
        });
      }
      return ({ status: _status, ...rest }) => ({
        ...rest,
        isStreaming: false,
        ...(typeof error === "string" && { error }),
        ...(typeof code === "string" && { errorCode: code }),
      });
    }
    case "result": {
      return (response) => ({
        ...response,
        text: response.text || (typeof result === "string" ? result : ""),
        isStreaming: false,
      });
    }
    default: {
      return null;
    }
  }
};

/** Override the AI chat transport. Call once at app startup. */
export const setAITransport = (transport: AITransport): void => {
  aiTransport = transport;
};

/** Reset to the default (Plannotator local `/api/ai/*`) transport. Mainly for tests. */
export const resetAITransport = (): void => {
  aiTransport = defaultAITransport;
};

/**
 * Dispatch the abort transport without ever rejecting. A host transport whose
 * `abort` throws — synchronously (deferred into `.then`) or asynchronously
 * (`.catch`) — must not surface as an unhandled rejection, and the await site in
 * ask() relies on this resolving. Single-sourced so every abort call site stays
 * hardened. Reads `aiTransport` at call time so a late override is honored.
 */
const safeAbort = async (sessionId: string): Promise<unknown> =>
  await Promise.resolve()
    .then(async () => await aiTransport.abort({ sessionId }))
    .catch(() => {
      /* No action required. */
    });

export const useAIChat = ({
  context,
  providerId,
  model,
  reasoningEffort,
  buildPrompt = buildDefaultPrompt,
  threadTitle = "Chat",
}: UseAIChatOptions) => {
  const [thread, setThread] = useState<AIChatThread>(() =>
    createThread(threadTitle)
  );
  const [isCreatingSession, setIsCreatingSession] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  // In-flight server abort (from Stop or a superseding question). The next ask()
  // waits on it so a new query can't race the still-active turn into busy.
  const pendingAbortRef = useRef<Promise<unknown> | null>(null);
  const sessionEpochRef = useRef(0);
  const createRequestRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    sessionIdRef.current = thread.sessionId;
  });

  const updateMessages = useCallback(
    (updater: (messages: AIChatEntry[]) => AIChatEntry[]) => {
      setThread((prev) => ({ ...prev, messages: updater(prev.messages) }));
    },
    []
  );

  const updatePermissions = useCallback(
    (updater: (permissions: PendingPermission[]) => PendingPermission[]) => {
      setThread((prev) => ({
        ...prev,
        permissionRequests: updater(prev.permissionRequests),
      }));
    },
    []
  );

  const setSessionId = useCallback((sessionId: string | null) => {
    sessionIdRef.current = sessionId;
    setThread((prev) => ({ ...prev, sessionId }));
  }, []);

  const createSession = useCallback(
    async (
      signal: AbortSignal,
      epoch: number,
      providerOverride?: string
    ): Promise<string> => {
      if (!context) {
        throw new Error("AI context is unavailable");
      }

      createRequestRef.current += 1;
      const requestId = createRequestRef.current;
      setIsCreatingSession(true);
      return await runWithCleanup(
        async () => {
          const res = await aiTransport.session(
            hasText(providerOverride)
              ? {
                  context,
                  providerId: providerOverride,
                }
              : {
                  context,
                  ...(hasText(providerId) && { providerId }),
                  ...(hasText(model) && { model }),
                  ...(hasText(reasoningEffort) && { reasoningEffort }),
                },
            signal
          );

          if (!res.ok) {
            throw await requestError(res, "Failed to create AI session");
          }

          const data: unknown = await res.json();
          if (!isRecord(data) || typeof data.sessionId !== "string") {
            throw new Error("Invalid AI session response");
          }
          if (signal.aborted || epoch !== sessionEpochRef.current) {
            // fire-and-forget cleanup of the orphaned session
            void safeAbort(data.sessionId);
            throw createAbortError("AI session creation was superseded");
          }
          setSessionId(data.sessionId);
          return data.sessionId;
        },
        () => {
          if (createRequestRef.current === requestId) {
            setIsCreatingSession(false);
          }
        }
      );
    },
    [context, model, providerId, reasoningEffort, setSessionId]
  );

  // Tell the server to stop the current session's in-flight turn, and resolve
  // once it has. Used by the Stop button and when a new question supersedes a
  // streaming one — aborting the browser fetch alone leaves the agent's turn
  // running. The /api/ai/abort handler clears the session's active flag before
  // it responds, so awaiting this guarantees a following query won't race it
  // into a session_busy error. Best-effort (never rejects).
  const postServerAbort = useCallback(async (): Promise<unknown> => {
    // capture the session being aborted now
    const sessionId = sessionIdRef.current;
    if (!hasText(sessionId)) {
      await Promise.resolve();
      return undefined;
    }
    return await safeAbort(sessionId);
  }, []);

  // The params each question was asked with, so a busy answer can be
  // re-asked ("Ask when it finishes", "Interrupt and ask now").
  const paramsByQuestionRef = useRef(new Map<string, AskAIParams>());
  // The draft list the agent session last RECEIVED, so an unchanged list is
  // not pasted into it again on every question. Kept for the page, not per
  // Plannotator AI session: every Ask AI session (a new thread, a document
  // switch in a folder or bundle) reaches the SAME host agent session through
  // the bridge, which keeps what it already read. Per AI session, a new thread
  // re-sent the whole list, and drafts cleared after one never reached the
  // session as cleared.
  const deliveredDraftsRef = useRef<{ sessionId: string; text: string } | null>(
    null
  );

  const ask = useCallback(
    async (params: AskAIParams, askOptions?: { providerId?: string }) => {
      if (abortRef.current) {
        abortRef.current.abort();
        // Supersede: stop the server-side turn (not just the browser fetch).
        pendingAbortRef.current = postServerAbort();
      }
      // Wait for any in-flight server abort — from this supersede OR a prior Stop
      // click — so the query below doesn't race the still-active turn into a
      // session_busy error. Stopping still kills the turn; chatting right after
      // just waits the one round-trip for the stop to land.
      if (pendingAbortRef.current) {
        await pendingAbortRef.current;
        pendingAbortRef.current = null;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const epoch = sessionEpochRef.current;
      setError(null);

      const questionId = generateId("ai-question");
      paramsByQuestionRef.current.set(questionId, params);
      const question: AIQuestion = {
        id: questionId,
        prompt: params.prompt,
        ...(params.scope === undefined ? {} : { scope: params.scope }),
        ...(params.filePath === undefined ? {} : { filePath: params.filePath }),
        ...(params.lineStart === undefined
          ? {}
          : { lineStart: params.lineStart }),
        ...(params.lineEnd === undefined ? {} : { lineEnd: params.lineEnd }),
        ...(params.side === undefined ? {} : { side: params.side }),
        ...(params.selectedCode === undefined
          ? {}
          : { selectedCode: params.selectedCode }),
        createdAt: Date.now(),
      };

      const response: AIResponse = {
        questionId,
        text: "",
        isStreaming: true,
        createdAt: Date.now(),
      };

      updateMessages((prev) => [...prev, { question, response }]);
      setIsStreaming(true);

      await runWithCleanup(
        async () => {
          try {
            let sid = sessionIdRef.current;
            if (hasText(askOptions?.providerId)) {
              sid = await createSession(
                controller.signal,
                epoch,
                askOptions.providerId
              );
            } else if (!hasText(sid)) {
              sid = await createSession(controller.signal, epoch);
            }

            if (
              controller.signal.aborted ||
              epoch !== sessionEpochRef.current
            ) {
              await Promise.reject(
                createAbortError("AI question was superseded")
              );
              return;
            }

            const fullPrompt = buildPrompt(params);
            const drafts = draftAnnotationsToSend(
              deliveredDraftsRef.current,
              BRIDGE_DRAFTS_KEY,
              params.draftAnnotations
            );
            // Recorded once the session shows it received the question, so a busy,
            // gone or failed ask sends the list again next time.
            const markDraftsDelivered = (msg: {
              type?: unknown;
              code?: unknown;
            }) => {
              if (drafts === undefined) {
                return;
              }
              const received =
                DELIVERED_MESSAGE_TYPES.has(
                  typeof msg.type === "string" ? msg.type : ""
                ) ||
                (msg.type === "error" &&
                  msg.code === SESSION_ASK_ERROR_CODES.takenOver);
              if (received) {
                deliveredDraftsRef.current = {
                  sessionId: BRIDGE_DRAFTS_KEY,
                  text: drafts,
                };
              }
            };
            const res = await aiTransport.query(
              {
                sessionId: sid,
                prompt: fullPrompt,
                ...(hasText(params.contextUpdate) && {
                  contextUpdate: params.contextUpdate,
                }),
                ...(params.busyPolicy && { busyPolicy: params.busyPolicy }),
                ...(drafts !== undefined && { draftAnnotations: drafts }),
              },
              controller.signal
            );

            if (!res.ok || !res.body) {
              await Promise.reject(await requestError(res, "Query failed"));
              return;
            }

            await readChatStream(res.body, (message) => {
              markDraftsDelivered(message);
              if (message.type === "permission_request") {
                const permission = parsePermission(message);
                if (permission) {
                  updatePermissions((prev) => [...prev, permission]);
                }
                return;
              }
              const apply = responseUpdate(message);
              if (!apply) {
                return;
              }
              updateMessages((prev) =>
                prev.map((entry) =>
                  entry.question.id === questionId
                    ? { ...entry, response: apply(entry.response) }
                    : entry
                )
              );
              if (
                message.type === "error" &&
                message.code !== SESSION_ASK_ERROR_CODES.takenOver &&
                typeof message.error === "string"
              ) {
                setError(message.error);
              }
            });

            updateMessages((prev) =>
              prev.map((m) => {
                if (
                  m.question.id !== questionId ||
                  (!m.response.isStreaming && !m.response.status)
                ) {
                  return m;
                }
                const { status: _dropStatus, ...restResponse } = m.response;
                return {
                  ...m,
                  response: {
                    ...restResponse,
                    isStreaming: false,
                  },
                };
              })
            );
          } catch (error_) {
            if (error_ instanceof Error && error_.name === "AbortError") {
              updateMessages((prev) =>
                prev.map((m) => {
                  if (m.question.id !== questionId) {
                    return m;
                  }
                  const { status: _dropStatus, ...restResponse } = m.response;
                  return {
                    ...m,
                    response: {
                      ...restResponse,
                      isStreaming: false,
                    },
                  };
                })
              );
              return;
            }

            const message =
              error_ instanceof Error ? error_.message : String(error_);
            setError(message);
            updateMessages((prev) =>
              prev.map((m) =>
                m.question.id === questionId
                  ? {
                      ...m,
                      response: {
                        ...m.response,
                        error: message,
                        isStreaming: false,
                      },
                    }
                  : m
              )
            );
          }
        },
        () => {
          if (abortRef.current === controller) {
            setIsStreaming(false);
            abortRef.current = null;
          }
        }
      );
    },
    [
      buildPrompt,
      createSession,
      updateMessages,
      updatePermissions,
      postServerAbort,
    ]
  );

  /**
   * Re-ask an earlier question in place of its answer: the busy-session choice
   * ("Ask when it finishes" / "Interrupt and ask now"). `providerId` re-asks
   * on another provider for hosts that offer one.
   */
  const retry = useCallback(
    (
      questionId: string,
      options: AIRetryOptions = {}
    ): ReturnType<typeof ask> | undefined => {
      const original = paramsByQuestionRef.current.get(questionId);
      if (!original) {
        return undefined;
      }
      paramsByQuestionRef.current.delete(questionId);
      updateMessages((prev) =>
        prev.filter((m) => m.question.id !== questionId)
      );
      const { busyPolicy: _previousPolicy, ...base } = original;
      const params: AskAIParams = {
        ...base,
        ...options.params,
        ...(options.busyPolicy && { busyPolicy: options.busyPolicy }),
      };
      return ask(
        params,
        hasText(options.providerId)
          ? { providerId: options.providerId }
          : undefined
      );
    },
    [ask, updateMessages]
  );

  const abort = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      setIsStreaming(false);
    }

    // Drop any still-undecided permission cards: abort cancels them server-side,
    // so leaving them on screen would be a dead Allow/Deny the agent never hears.
    updatePermissions((prev) => prev.filter((p) => p.decided));

    // Record the abort so a quick follow-up question waits for it (see ask()).
    pendingAbortRef.current = postServerAbort();
  }, [updatePermissions, postServerAbort]);

  const respondToPermission = useCallback(
    (requestId: string, allow: boolean) => {
      if (!hasText(sessionIdRef.current)) {
        return;
      }

      updatePermissions((prev) =>
        prev.map((p) =>
          p.requestId === requestId
            ? { ...p, decided: allow ? "allow" : "deny" }
            : p
        )
      );

      aiTransport.permission({
        sessionId: sessionIdRef.current,
        requestId,
        allow,
      });
    },
    [updatePermissions]
  );

  const resetSession = useCallback(() => {
    sessionEpochRef.current += 1;
    createRequestRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      pendingAbortRef.current = postServerAbort();
    }
    setSessionId(null);
    setIsCreatingSession(false);
    setIsStreaming(false);
  }, [postServerAbort, setSessionId]);

  const resetThread = useCallback(() => {
    sessionEpochRef.current += 1;
    createRequestRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      pendingAbortRef.current = postServerAbort();
    }
    paramsByQuestionRef.current.clear();
    setThread(createThread(threadTitle));
    setIsCreatingSession(false);
    setIsStreaming(false);
    setError(null);
  }, [postServerAbort, threadTitle]);

  useEffect(
    () => () => {
      sessionEpochRef.current += 1;
      createRequestRef.current += 1;
      if (abortRef.current) {
        abortRef.current.abort();
      }
    },
    []
  );

  return {
    thread,
    messages: thread.messages,
    isCreatingSession,
    isStreaming,
    error,
    permissionRequests: thread.permissionRequests,
    respondToPermission,
    ask,
    retry,
    abort,
    resetSession,
    resetThread,
    sessionId: thread.sessionId,
  };
};
