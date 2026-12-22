import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { hasText } from "./values.ts";

type SendUserMessageContent = Parameters<ExtensionAPI["sendUserMessage"]>[0];
type SendUserMessageOptions = Parameters<ExtensionAPI["sendUserMessage"]>[1];
type NotificationType = "info" | "warning" | "error";

interface CurrentPiSession {
  token: symbol;
  sendUserMessage: (
    content: SendUserMessageContent,
    options?: SendUserMessageOptions
  ) => void;
  notify?: (message: string, type?: NotificationType) => void;
  identity?: PiSessionIdentity;
}

interface CurrentPiSessionStore {
  current?: CurrentPiSession;
}

type PlannotatorGlobal = typeof globalThis & {
  __plannotatorCurrentPiSession?: CurrentPiSessionStore;
};

export interface CurrentPiSessionRegistration {
  token: symbol;
  update: (ctx: ExtensionContext) => void;
  clear: () => void;
}

export interface PiSessionIdentity {
  /** In-process extension runtime identity; changes on reload even when the Pi session ID does not. */
  runtimeToken?: symbol;
  sessionId?: string;
  sessionFile?: string;
  sessionName?: string;
  cwd?: string;
}

const globalStore = globalThis as PlannotatorGlobal;

/**
 * Whether a captured `ctx` still belongs to a live session.
 *
 * Pi invalidates an extension's `ctx` — and the `pi` API object it was created
 * from — the moment its session is replaced or disposed (`/new`, `/reload`,
 * fork, resume, `/quit`, and print-mode teardown all land there). Every guarded
 * accessor on both objects then throws "This extension ctx is stale after
 * session replacement or reload...".
 *
 * Pi exposes no `ctx.isStale` flag. The sanctioned signals are the
 * `session_shutdown` event, which fires just before invalidation, and the
 * `withSession` callback, which only applies to a replacement the extension
 * itself requested. Neither helps a timer or a promise continuation that is
 * already in flight, so probe: read one cheap guarded getter and treat a throw
 * as "this session is gone". `ctx.mode` is a plain property read with no
 * session work behind it, so this is safe to call from a hot poll.
 *
 * On hosts predating the guard nothing ever throws and this always reports
 * alive, which is exactly the old behaviour.
 */
export const isCtxAlive = (ctx: Pick<ExtensionContext, "mode">): boolean => {
  try {
    Reflect.get(ctx, "mode");
    return true;
  } catch {
    return false;
  }
};

const getStore = (): CurrentPiSessionStore => {
  globalStore.__plannotatorCurrentPiSession ??= {};
  return globalStore.__plannotatorCurrentPiSession;
};

const getErrorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

export const getPiSessionIdentity = (
  ctx: ExtensionContext,
  runtimeToken = getStore().current?.token
): PiSessionIdentity => {
  const sessionFile = ctx.sessionManager.getSessionFile();
  const sessionName = ctx.sessionManager.getSessionName();
  return {
    ...(runtimeToken === undefined ? {} : { runtimeToken }),
    sessionId: ctx.sessionManager.getSessionId(),
    ...(sessionFile === undefined ? {} : { sessionFile }),
    ...(sessionName === undefined ? {} : { sessionName }),
    cwd: ctx.cwd,
  };
};

const isDifferentSession = (
  origin: PiSessionIdentity,
  current: PiSessionIdentity | undefined
): boolean => {
  if (!current) {
    return false;
  }
  if (origin.runtimeToken && current.runtimeToken) {
    return origin.runtimeToken !== current.runtimeToken;
  }
  if (hasText(origin.sessionId) && hasText(current.sessionId)) {
    return origin.sessionId !== current.sessionId;
  }
  if (hasText(origin.sessionFile) && hasText(current.sessionFile)) {
    return origin.sessionFile !== current.sessionFile;
  }
  return false;
};

const setCurrentPiSession = (
  token: symbol,
  pi: ExtensionAPI,
  ctx?: ExtensionContext
): void => {
  const current: CurrentPiSession = {
    token,
    sendUserMessage: (content, options) => {
      pi.sendUserMessage(content, options);
    },
  };
  if (ctx) {
    current.notify = (message, type = "info") => {
      ctx.ui.notify(message, type);
    };
    current.identity = getPiSessionIdentity(ctx, token);
  }
  getStore().current = current;
};

export const registerCurrentPiSession = (
  pi: ExtensionAPI
): CurrentPiSessionRegistration => {
  const token = Symbol("plannotator-current-pi-session");
  setCurrentPiSession(token, pi);
  return {
    token,
    update: (ctx) => {
      setCurrentPiSession(token, pi, ctx);
    },
    clear: () => {
      const store = getStore();
      if (store.current?.token === token) {
        delete store.current;
      }
    },
  };
};

export const notifyCurrentPiSession = (
  message: string,
  type: NotificationType = "info",
  origin?: PiSessionIdentity
): boolean => {
  const { current } = getStore();
  if (!current?.notify) {
    return false;
  }
  if (origin && !isDifferentSession(origin, current.identity)) {
    return false;
  }
  try {
    current.notify(message, type);
    return true;
  } catch (error) {
    console.error(
      `Plannotator current-session notification failed: ${getErrorMessage(error)}`
    );
    return false;
  }
};

export const isCurrentPiSessionDifferentFrom = (
  origin: PiSessionIdentity
): boolean => isDifferentSession(origin, getStore().current?.identity);

const getCurrentPiSessionLabel = (): string => {
  const identity = getStore().current?.identity;
  if (!identity) {
    return "unknown";
  }
  return (
    (identity.sessionName ?? "") ||
    (identity.sessionFile ?? "") ||
    (identity.sessionId ?? "") ||
    "current active Pi session"
  );
};

export const withCurrentPiSessionFallbackHeader = (
  content: SendUserMessageContent
): SendUserMessageContent => {
  if (typeof content !== "string") {
    return content;
  }
  return `This Plannotator feedback was submitted from a browser tab opened before Pi switched sessions. It is being delivered to ${getCurrentPiSessionLabel()} because the original Pi session is no longer active.

${content}`;
};

export const sendUserMessageToCurrentPiSession = (
  content: SendUserMessageContent,
  options?: SendUserMessageOptions,
  origin?: PiSessionIdentity
):
  | { ok: true }
  | {
      ok: false;
      reason: "no-current" | "same-session" | "send-failed";
      error: unknown;
    } => {
  const { current } = getStore();
  if (!current) {
    return {
      ok: false,
      reason: "no-current",
      error: new Error("No active Pi session is available."),
    };
  }
  if (origin && !isDifferentSession(origin, current.identity)) {
    return {
      ok: false,
      reason: "same-session",
      error: new Error("No different active Pi session is available."),
    };
  }
  try {
    current.sendUserMessage(content, options);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: "send-failed", error };
  }
};
