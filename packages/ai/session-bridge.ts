import { SessionBridgeSession } from "./context.ts";
import type {
  AIProvider,
  AIProviderCapabilities,
  AISession,
  CreateSessionOptions,
} from "./types.ts";
import { unsupportedSession } from "./types.ts";

export {
  SessionBridgeSession,
  SESSION_BRIDGE_ERROR,
  SESSION_ASK_TAKEN_OVER_TEXT,
  SESSION_ASK_HEADER,
  SESSION_ASK_TRANSIENT_NOTE,
  SESSION_ASK_DRAFTS_LABEL,
  SESSION_ASK_DRAFTS_END,
  SESSION_ASK_DRAFTS_CLEARED,
  MAX_SESSION_ASK_DRAFTS_CHARS,
  formatSessionAskText,
} from "./context.ts";
/**
 * "Ask this session": an Ask AI provider answered by the agent session that
 * opened Plannotator, instead of a separate SDK agent.
 *
 * The host (Pi today; OpenCode and Claude Code mods later) implements the
 * small, host-neutral `SessionBridge` interface below. `SessionBridgeProvider`
 * wraps it as an ordinary `AIProvider`, so it rides the existing
 * `/api/ai/session` + `/api/ai/query` endpoints unchanged.
 *
 * Rules the provider enforces (not the host):
 * - one question at a time across every Ask AI thread of the server;
 * - a busy agent is never interrupted implicitly: the first attempt answers
 *   `agent_busy`, and the client re-asks with an explicit `busyPolicy`
 *   ("wait" holds the question until the session is idle, "interrupt" asks the
 *   host to stop the session's current work first);
 * - abort cancels only our own question (the host decides how).
 */

// ---------------------------------------------------------------------------
// Host interface
// ---------------------------------------------------------------------------

/**
 * - `ready`: idle, a question can run now.
 * - `busy`: the agent is mid-turn on something else; a question waits or interrupts.
 * - `blocked`: the session is waiting on THIS Plannotator decision, so a real
 *   turn can never run (only a transient answer could).
 * - `gone`: the session ended or was replaced.
 */
export type SessionBridgeStatus = "ready" | "busy" | "blocked" | "gone";

export type SessionBridgeHost = "pi" | "opencode" | "claude-code" | "t3";

export type SessionBridgeAskMode = "turn" | "transient";

/**
 * `taken_over`: someone else's prompt (the person typing into the session, a
 * peer, another plugin) entered the turn that was answering our question, so
 * the rest of that turn answers them. The host stops streaming at once, keeps
 * what it already sent, and settles with this code; the client shows the
 * partial answer with a note, not an error.
 */
export type SessionBridgeErrorCode =
  | "busy"
  | "blocked"
  | "gone"
  | "aborted"
  | "failed"
  | "taken_over";

export interface SessionBridgeSink {
  delta: (text: string) => void;
  tool?: (name: string) => void;
  done: (answer: string) => void;
  error: (code: SessionBridgeErrorCode, message?: string) => void;
}

export interface SessionBridgeAskRequest {
  askId: string;
  /** The full message to put in the session, header included. */
  text: string;
  mode: SessionBridgeAskMode;
}

export interface SessionBridge {
  host: SessionBridgeHost;
  status: () => SessionBridgeStatus;
  /** `turn` = a real message with tools, kept in the transcript; `transient` = an answer from context, no tools, no transcript. */
  modes: { turn: boolean; transient: boolean };
  /**
   * Send one question. The host reports through `sink` exactly once with
   * `done` or `error`. Aborting `signal` cancels OUR question only: drop it if
   * it was not delivered yet, stop the turn only if the running turn is ours.
   *
   * Take-over rule (every host): once a prompt we did not send enters the
   * turn that is answering the question, that turn is no longer ours. The
   * host stops streaming, settles with `error("taken_over")`, and from then
   * on neither an abort of this question nor `interrupt()` stops that turn.
   * When the answer had already finished (the turn's last model response
   * called no tools) before the other message entered, it settles `done`.
   */
  ask: (
    req: SessionBridgeAskRequest,
    sink: SessionBridgeSink,
    signal: AbortSignal
  ) => void;
  /**
   * Stop the session's current work so a question can run now ("Interrupt
   * and ask now"). Hosts that cannot interrupt omit it; the provider then
   * refuses an interrupt request.
   */
  interrupt?: () => void | Promise<void>;
  /**
   * `false` when the host never stops the session's work (T3 Code): the
   * client then offers neither "Interrupt and ask now" nor a Stop that
   * claims to stop the turn. Absent means it can, as before.
   */
  readonly interruptible?: boolean | undefined;
  /**
   * The server is about to deliver the reviewer's decision (or shut down):
   * drop any question that has not reached the session yet, and leave a turn
   * that is already running alone. Optional; in-process hosts deliver at once.
   */
  detach?: () => void;
}

// ---------------------------------------------------------------------------
// Wire constants shared with the client
// ---------------------------------------------------------------------------

export const SESSION_BRIDGE_PROVIDER_NAME = "session-bridge";

/** The same note when the host knows the person typed it (Claude Code: the prompt box, Remote Control). */
export const SESSION_ASK_TAKEN_OVER_BY_PERSON_TEXT =
  "You typed into this session while it was answering, so the rest of the reply went to your prompt.";

/** Why "Interrupt and ask now" refuses a turn another message took over. */
export const SESSION_ASK_TAKEN_OVER_INTERRUPT_TEXT =
  "The session is now answering another message, so Plannotator will not stop it. Ask when it finishes instead.";

const HOST_LABELS: Record<SessionBridgeHost, string> = {
  pi: "Pi",
  opencode: "OpenCode",
  "claude-code": "Claude Code",
  t3: "T3 Code",
};

const DEFAULT_MODES = { turn: true, transient: false };
export const sessionBridgeLabel = (
  host: SessionBridgeHost,
  modes = DEFAULT_MODES
): string => {
  const name = HOST_LABELS[host] ?? host;
  // A transient-only bridge (e.g. OpenCode plan review) answers from context,
  // with no tools and nothing written to the transcript: say so.
  return !modes.turn && modes.transient
    ? `Quick answer from this session · ${name}`
    : `Ask this session · ${name}`;
};

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface SessionBridgeProviderOptions {
  /** How often to re-check `status()` while a question waits. Default 250ms. */
  pollIntervalMs?: number;
}

export interface SessionBridgeInfo {
  host: SessionBridgeHost;
  status: SessionBridgeStatus;
  modes: { turn: boolean; transient: boolean };
  /** Present (`false`) only when the host said it never interrupts; absent = interruptible. */
  interruptible?: false;
}

export class SessionBridgeProvider implements AIProvider {
  readonly name = SESSION_BRIDGE_PROVIDER_NAME;
  readonly models = [] as const;
  readonly capabilities: AIProviderCapabilities;
  readonly label: string;
  readonly pollIntervalMs: number;

  private inFlight: SessionBridgeSession | null = null;
  private closing = false;

  // Explicit fields, not parameter properties: Pi's AI runtime (which
  // imports this through endpoints.ts) must also load under Node's
  // strip-only TypeScript.
  readonly bridge: SessionBridge;

  constructor(
    bridge: SessionBridge,
    options: SessionBridgeProviderOptions = {}
  ) {
    this.bridge = bridge;
    this.capabilities = {
      fork: false,
      resume: false,
      streaming: true,
      tools: bridge.modes.turn,
    };
    this.label = sessionBridgeLabel(bridge.host, bridge.modes);
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
  }

  /** Live status for `/api/ai/capabilities`. */
  get sessionBridge(): SessionBridgeInfo {
    let status: SessionBridgeStatus;
    try {
      status = this.bridge.status();
    } catch {
      status = "gone";
    }
    return {
      host: this.bridge.host,
      status,
      modes: { ...this.bridge.modes },
      ...(this.bridge.interruptible === false
        ? { interruptible: false as const }
        : {}),
    };
  }

  /** One question at a time across every session of this provider.
   * @internal
   */
  claim(session: SessionBridgeSession): boolean {
    if (this.inFlight && this.inFlight !== session) {
      return false;
    }
    this.inFlight = session;
    return true;
  }

  /** @internal */
  release(session: SessionBridgeSession): void {
    if (this.inFlight === session) {
      this.inFlight = null;
    }
  }

  /** @internal */
  get isClosing(): boolean {
    return this.closing;
  }

  /**
   * Called by the server runtime before its sessions are torn down (decision,
   * exit, shutdown). From here on an abort still drops a question that has
   * not reached the session, but never stops a turn already running: the
   * reviewer's decision is about to be delivered to that same session.
   */
  detach(): void {
    this.closing = true;
    try {
      this.bridge.detach?.();
    } catch {
      // Best effort: the decision must go out regardless.
    }
  }

  async createSession(options: CreateSessionOptions): Promise<AISession> {
    return await Promise.resolve(
      new SessionBridgeSession(this, options.context)
    );
  }

  forkSession = unsupportedSession(
    "Ask this session does not fork; it already is the session."
  );
  resumeSession = unsupportedSession(
    "Ask this session does not resume threads."
  );

  dispose(): void {
    this.closing = true;
    this.inFlight = null;
  }
}
