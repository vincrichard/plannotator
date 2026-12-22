import type { InboxAgentConnection } from "./inbox/agent-link";
import {
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_POLL_PATH,
  inboxWakeText,
  parseInboxBridgeCommands,
} from "./inbox/connection";
import type { InboxReplyCommand } from "./inbox/connection";
import { isLoopbackHostHeader } from "./loopback-host";
/**
 * Host-only session control: `GET /api/host/status` and `POST /api/host/close`.
 *
 * The agent session that launched a review (the Claude Code mod today; Pi and
 * OpenCode 2 through the same functions in-process) can ask what the review
 * holds and close it when it no longer needs it. Closing is the reviewer's
 * Close (decision `dismissed`, nothing sent to the agent) except that it is
 * marked `closedBy: "agent"` and the annotation draft is KEPT (it is not
 * deleted; whether a later session restores it follows that surface's own
 * draft key: annotate by document content, code review by patch or PR).
 *
 * Guarded exactly like the pull bridge (packages/ai/session-bridge-pull.ts):
 * a loopback Host header naming this server's port (DNS-rebinding guard), no
 * `Origin` header (a browser page is never the host), and
 * `Authorization: Bearer <token>`, the per-launch secret the host started the
 * server with (`PLANNOTATOR_SESSION_BRIDGE_TOKEN`). Without a token the paths
 * answer 404 with `code: "host_control_disabled"`, which a host reads as
 * "turned off" (an uncoded 404 is "an older Plannotator"). Available wherever
 * the host launched the server with that token, including under
 * `PLANNOTATOR_AI=disabled` (which turns the pull bridge itself off); never in
 * remote mode or a `--tailscale` session (which discards the token).
 *
 * Privacy: status carries counts, never comment text.
 *
 * Runtime-agnostic (vendored to Pi): plain data in and out; each server turns
 * the answer into its own response type.
 */
import { hasValue, isRecord } from "./project.ts";
import { union, xor, ignore, inOrder } from "./single-flight";

export const HOST_STATUS_PATH = "/api/host/status";
export const HOST_CLOSE_PATH = "/api/host/close";
/** The `code` of the 404 the endpoints answer while turned off (remote mode, no token). */
export const HOST_CONTROL_DISABLED_CODE = "host_control_disabled";

export type HostSessionKind = "plan" | "annotate" | "annotate-last" | "review";

/** `GET /api/host/status`. */
export interface HostSessionStatus {
  kind: HostSessionKind;
  /** What the session shows: the file(s), folder or URL; empty for plan, message and code review. */
  documents: string[];
  /** Comments the reviewer wrote and has not sent (from the autosaved draft). */
  unsentAnnotations: number;
  /** The reviewer (or an earlier close) already decided; the server is shutting down. */
  decided: boolean;
}

/** What `close()` reports. */
export type HostCloseOutcome =
  | { closed: true; unsentAnnotations: number }
  | { closed: false; reason: "decided" | "not-closable" };

export interface HostControl {
  status: () => HostSessionStatus;
  /** Absent: this kind of session cannot be closed by the host (plan review). */
  close?: () => HostCloseOutcome;
}
const count = (list: unknown) =>
  Array.isArray(list)
    ? list.filter((entry) => {
        if (!isRecord(entry)) {
          return false;
        }
        const { source } = entry;
        return typeof source !== "string" || source.length === 0;
      }).length
    : 0;

/**
 * The comments a draft holds that the REVIEWER wrote and has not sent:
 * document annotations, code annotations, and code review's PR description
 * and PR comment notes. Entries carrying a `source` (review agents, WebMCP
 * browser agents, linters and other external tools) are not the reviewer's
 * and are not counted.
 */
export const countUnsentDraftComments = (draft: unknown): number => {
  if (!isRecord(draft)) {
    return 0;
  }
  const value = draft;

  return (
    count(value.annotations) +
    count(value.codeAnnotations) +
    count(value.descriptionAnnotations) +
    count(value.commentAnnotations)
  );
};

/** Constant-time comparison of two short ASCII tokens. */
const tokensEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff = union(
      diff,
      xor(
        a[index]?.codePointAt(0) ?? Number.NaN,
        b[index]?.codePointAt(0) ?? Number.NaN
      )
    );
  }
  return diff === 0;
};

export interface HostControlRequest {
  method: string;
  pathname: string;
  host: string | null;
  origin: string | null;
  authorization: string | null;
}

export interface HostControlAnswer {
  status: number;
  body: unknown;
}

export interface HostControlRoute {
  /** The launch's token; undefined turns the endpoints off (404). */
  token: string | undefined;
  getServerPort: () => number | undefined;
  control: HostControl;
}

/** True for the two host-control paths. */
export const isHostControlPath = (pathname: string): boolean =>
  pathname === HOST_STATUS_PATH || pathname === HOST_CLOSE_PATH;

/**
 * Answer a host-control request, or null when the path is not one. Guards in
 * order: off (404), Host (403), Origin (403), token (401), then method (405).
 */
export const handleHostControlRequest = (
  request: HostControlRequest,
  route: HostControlRoute
): HostControlAnswer | null => {
  if (!isHostControlPath(request.pathname)) {
    return null;
  }
  // Off (remote mode, or launched without a token): a 404 like an unknown
  // path, but with a code, so a host can tell "this Plannotator turned host
  // control off" from "this Plannotator predates it" and not fall back to
  // signalling its process.
  if (!hasValue(route.token)) {
    return {
      status: 404,
      body: { error: "Not found", code: HOST_CONTROL_DISABLED_CODE },
    };
  }
  if (!isLoopbackHostHeader(request.host, route.getServerPort())) {
    return {
      status: 403,
      body: {
        error: "Host control answers only this machine.",
        code: "host_control_forbidden_host",
      },
    };
  }
  if (hasValue(request.origin)) {
    return {
      status: 403,
      body: {
        error: "Browser requests are not accepted here.",
        code: "host_control_forbidden_origin",
      },
    };
  }
  const match = /^Bearer\s+(?<token>\S+)$/iu.exec(
    (request.authorization ?? "").trim()
  );
  if (!hasValue(match?.[1]) || !tokensEqual(match[1], route.token)) {
    return {
      status: 401,
      body: {
        error: "Missing or wrong host token.",
        code: "host_control_unauthorized",
      },
    };
  }

  if (request.pathname === HOST_STATUS_PATH) {
    if (request.method !== "GET") {
      return { status: 405, body: { error: "Use GET." } };
    }
    return { status: 200, body: route.control.status() };
  }

  if (request.method !== "POST") {
    return { status: 405, body: { error: "Use POST." } };
  }
  const { close } = route.control;
  if (!close) {
    return {
      status: 409,
      body: {
        error: "This session ends only with the reviewer's decision.",
        code: "not_closable",
      },
    };
  }
  const outcome = close();
  if (!outcome.closed) {
    return outcome.reason === "decided"
      ? {
          status: 409,
          body: {
            error: "This session has already been decided.",
            code: "already_decided",
          },
        }
      : {
          status: 409,
          body: {
            error: "This session ends only with the reviewer's decision.",
            code: "not_closable",
          },
        };
  }
  return {
    status: 200,
    body: { unsentAnnotations: outcome.unsentAnnotations },
  };
};

/**
 * The external-annotation SSE event that tells open tabs the review was
 * closed: by the agent (`POST /api/host/close`, the `plannotator` tool) or,
 * `"session"`, because plan mode or the agent session itself ended.
 */
export interface HostSessionClosedEvent {
  type: "session-closed";
  by: "agent" | "session";
  unsentAnnotations: number;
}

export const hostSessionClosedEvent = (
  unsentAnnotations: number,
  by: HostSessionClosedEvent["by"] = "agent"
): HostSessionClosedEvent => ({
  type: "session-closed",
  by,
  unsentAnnotations,
});

// --- Host side: reading the answers (a host that calls over HTTP) ------------

/** An HTTP answer as a host saw it: status and body text. */
export interface HostHttpAnswer {
  status: number;
  text: string;
}

/** What `POST /api/host/close` told a host. */
export type HostCloseAnswer =
  | { kind: "closed"; unsent: number }
  /** The reviewer (or an earlier close) decided first; that decision is on its way. */
  | { kind: "decided" }
  /** A Plannotator without the endpoint answered: a JSON 404 (0.24+) or its app page (0.19.24 to 0.23.x). */
  | { kind: "older" }
  /** A Plannotator WITH the endpoint, turned off (remote mode, launched without a token). */
  | { kind: "disabled" }
  | { kind: "refused"; status: number }
  /** Nothing answered on the port. */
  | { kind: "unreachable" };

const jsonObjectOf = (text: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(text) as unknown;
    return isRecord(value) && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

/**
 * Read a close answer (null: nothing answered). Only a JSON body with a
 * numeric `unsentAnnotations` is a close: a CLI before the `/api/*` 404 guard
 * (#748) serves its app page with 200 for any path, which must never read as
 * closed. Only `older` is proof enough for a host to fall back to stopping the
 * process itself; every other kind leaves it running. The Claude Code mod keeps
 * the same rule in `apps/hook/hooks/mod/controller.ts` (a hooks module imports
 * only its own folder).
 */
export const classifyHostCloseAnswer = (
  answer: HostHttpAnswer | null
): HostCloseAnswer => {
  if (!answer) {
    return { kind: "unreachable" };
  }
  const ok = answer.status >= 200 && answer.status < 300;
  const body = jsonObjectOf(answer.text);
  if (body) {
    if (ok && typeof body.unsentAnnotations === "number") {
      return { kind: "closed", unsent: body.unsentAnnotations };
    }
    if (answer.status === 409 && body.code === "already_decided") {
      return { kind: "decided" };
    }
    if (answer.status === 404 && body.code === HOST_CONTROL_DISABLED_CODE) {
      return { kind: "disabled" };
    }
    if (answer.status === 404 && typeof body.error === "string") {
      return { kind: "older" };
    }
    return { kind: "refused", status: answer.status };
  }
  if (answer.status === 200 && /<html|<!doctype html/iu.test(answer.text)) {
    return { kind: "older" };
  }
  return { kind: "refused", status: answer.status };
};

/** A status answer's counts, or null when the server cannot say (an older Plannotator, turned off, not answering). */
export const readHostStatusAnswer = (
  answer: HostHttpAnswer | null
): { unsent: number; decided: boolean } | null => {
  if (!answer || answer.status < 200 || answer.status >= 300) {
    return null;
  }
  const body = jsonObjectOf(answer.text);
  if (!body || typeof body.unsentAnnotations !== "number") {
    return null;
  }
  return { unsent: body.unsentAnnotations, decided: body.decided === true };
};

// Host session wake. The connection owns the filesystem lease and delivery claims.
/** Poll wait asked of the bridge (the server holds at most 25 s). */
export const INBOX_POLL_WAIT_MS = 20_000;
/** After a failed poll: 5 s, doubling to 60 s while the Inbox stays away, never giving up. */
export const INBOX_RETRY_MS = { first: 5000, max: 60_000 } as const;
/** The wake's tick. A reply goes in after two idle ticks in a row. */
export const INBOX_TICK_MS = 1000;
/** How often a wake renews or re-reads its session's lease (the mod's 5 s). */
export const INBOX_LEASE_EVERY_MS = 5000;
/** A lease not renewed for this long belongs to a process that exited, slept or hung (the mod's 20 s). */
export const INBOX_LEASE_STALE_MS = 20_000;
/** What a host gives one session's wake. */
export interface InboxWakeTarget {
  /** A turn runs, a prompt waits, or the session cannot take a turn now. */
  isBusy: () => boolean | Promise<boolean>;
  /** Put the wake text into the session as a turn; resolves once it entered, rejects when it could not. */
  deliver: (text: string, command: InboxReplyCommand) => Promise<void>;
  /** A line for the person, outside the model's context (a toast, a notice). */
  notify: (message: string) => void;
}
/**
 * The reply wake for one agent session: polls the bridge, waits for idle,
 * delivers each reply once, acknowledges it. Never interrupts a turn.
 */
export class InboxWake {
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private ticking = false;
  private polling = false;
  private delivering = false;
  private retryAt = 0;
  private backoffMs = 0;
  private idleTicks = 0;
  private readonly abort = new AbortController();
  /** Handed out by the Inbox and not yet settled here, in arrival order. */
  private readonly pending = new Map<string, InboxReplyCommand>();
  /** Settled here: delivered, claimed by another process, or reported. */
  private readonly settled = new Set<string>();
  /** Delivered, not yet acknowledged to the Inbox. */
  private readonly unacked = new Set<string>();
  /** Names this wake in the session's lease. */
  private readonly instanceId = crypto.randomUUID();
  private readonly lease: ReturnType<InboxAgentConnection["leaseFor"]>;
  private leader = false;
  private leaseCheckedAt = Number.NEGATIVE_INFINITY;
  /** When the person last acted in this process; the most recent touch wins the lease. */
  private touchedAt = 0;

  private readonly connection: InboxAgentConnection;
  readonly sessionId: string;
  private readonly target: InboxWakeTarget;
  private readonly tickMs: number;
  constructor(
    connection: InboxAgentConnection,
    sessionId: string,
    target: InboxWakeTarget,
    tickMs = INBOX_TICK_MS
  ) {
    this.connection = connection;
    this.sessionId = sessionId;
    this.target = target;
    this.tickMs = tickMs;
    this.lease = connection.leaseFor(sessionId);
  }
  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Start the tick. The person is in this process now. */
  start(): void {
    if (this.timer || this.disposed) {
      return;
    }
    this.touch();
    this.timer = setInterval(() => {
      if (this.ticking) {
        return;
      }
      this.ticking = true;
      // A throw in a timer would take the host down: every failure is a retry.
      void this.tick()
        .catch(ignore)
        .finally(() => {
          this.ticking = false;
        });
    }, this.tickMs);
    this.timer.unref?.();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
    }
    this.timer = null;
    this.abort.abort();
    // Let another process on this session take over at once.
    if (this.leader) {
      this.lease.write({ owner: null, at: 0, touchedAt: 0 });
    }
    this.leader = false;
  }

  /** The person acted in this process (typed, or its agent called the tool): replies land here from now on. */
  touch(): void {
    this.touchedAt = Date.now();
    if (!this.disposed) {
      this.holdLease(this.touchedAt);
    }
  }

  /**
   * Whether this process polls and delivers: it holds the session's lease
   * unless another live process does and the person touched that one at
   * least as recently.
   */
  private holdLease(now: number): boolean {
    this.leaseCheckedAt = now;
    const lease = this.lease.read();
    const foreign =
      hasValue(lease?.owner) &&
      lease.owner !== this.instanceId &&
      Math.abs(now - lease.at) < INBOX_LEASE_STALE_MS;
    if (foreign && hasValue(lease) && lease.touchedAt >= this.touchedAt) {
      this.leader = false;
      return false;
    }
    this.lease.write({
      owner: this.instanceId,
      at: now,
      touchedAt: this.touchedAt,
    });
    this.leader = true;
    return true;
  }

  /** Someone else's prompt is entering the session: the idle count starts over. */
  onForeignPrompt(): void {
    this.idleTicks = 0;
  }

  private async tick(): Promise<void> {
    if (this.disposed) {
      return;
    }
    // The session is only asked while a reply waits: idle for two ticks in a row, then it goes in.
    this.idleTicks =
      this.pending.size === 0 || (await this.target.isBusy())
        ? 0
        : this.idleTicks + 1;
    await inOrder([...this.unacked], async (id) => {
      await this.acknowledge(id);
    });
    const now = Date.now();
    if (now - this.leaseCheckedAt >= INBOX_LEASE_EVERY_MS) {
      this.holdLease(now);
    }
    if (!this.leader) {
      return;
    }
    if (!this.polling && now >= this.retryAt) {
      void this.poll();
    }
    if (!this.delivering && this.pending.size > 0 && this.idleTicks >= 2) {
      this.delivering = true;
      try {
        await this.deliverNext();
      } finally {
        this.delivering = false;
      }
    }
  }

  private async pendingNow(
    waitMs: number
  ): Promise<InboxReplyCommand[] | null> {
    const signal = AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(waitMs + 10_000),
    ]);
    const response = await this.connection.bridge(
      INBOX_BRIDGE_POLL_PATH,
      this.sessionId,
      { waitMs },
      signal
    );
    return response && response.status === 200
      ? parseInboxBridgeCommands(response.text)
      : null;
  }

  private async poll(): Promise<void> {
    this.polling = true;
    try {
      const commands = await this.pendingNow(INBOX_POLL_WAIT_MS);
      if (this.disposed) {
        return;
      }
      if (commands === null) {
        // No registry, a stopped Inbox, an older one without the route, a
        // rotated token: wait and try again, longer each time, never for good.
        this.backoffMs = this.backoffMs
          ? Math.min(this.backoffMs * 2, INBOX_RETRY_MS.max)
          : INBOX_RETRY_MS.first;
        this.retryAt = Date.now() + this.backoffMs;
        return;
      }
      this.backoffMs = 0;
      this.retryAt = 0;
      for (const command of commands) {
        if (!this.settled.has(command.id)) {
          this.pending.set(command.id, command);
        }
      }
    } finally {
      this.polling = false;
    }
  }

  private settle(id: string): void {
    this.pending.delete(id);
    this.settled.add(id);
  }

  /** Deliver the oldest waiting reply as a turn, once. */
  private async deliverNext(): Promise<void> {
    const command = this.pending.values().next().value;
    if (!command) {
      return;
    }
    // Still waiting? An agent may have read it through the tool meanwhile, or
    // another process delivered it.
    const fresh = await this.pendingNow(0);
    if (fresh === null || this.disposed) {
      return;
    }
    if (!fresh.some((candidate) => candidate.id === command.id)) {
      this.settle(command.id);
      return;
    }
    if (await this.target.isBusy()) {
      this.idleTicks = 0;
      return;
    }
    // The person may have moved to another process since the last tick.
    if (this.disposed || !this.holdLease(Date.now())) {
      return;
    }
    const claim = this.connection.claimReply(command.id);
    if (claim === "taken") {
      this.settle(command.id);
      return;
    }
    if (claim === null) {
      return;
    }
    try {
      await this.target.deliver(inboxWakeText(command), command);
    } catch (error) {
      this.settle(command.id);
      claim("reported", "1");
      this.target.notify(
        `A reply in the Plannotator Inbox (${command.subject ?? "a thread"}) could not be delivered to this session (${error instanceof Error ? error.message : String(error)}). Read it in the Inbox: ${command.url}`
      );
      return;
    }
    claim("delivered", new Date().toISOString());
    this.settle(command.id);
    this.unacked.add(command.id);
    await this.acknowledge(command.id);
  }

  /** Tell the Inbox a reply was delivered (retried every tick until it answers). */
  private async acknowledge(id: string): Promise<void> {
    const response = await this.connection.bridge(
      INBOX_BRIDGE_EVENT_PATH,
      this.sessionId,
      { type: "delivered", id }
    );
    if (!response) {
      return;
    }
    // 200, or a refusal that will not change (the reply is gone or not ours): done.
    if (
      response.status === 200 ||
      (response.status >= 400 &&
        response.status < 500 &&
        response.status !== 401)
    ) {
      this.unacked.delete(id);
    }
  }
}
