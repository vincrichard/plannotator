/**
 * "Ask this session" pull bridge, host half: drives an in-process
 * `SessionBridge` against a Plannotator server running in ANOTHER process.
 *
 * The host (e.g. the OpenCode plugin) implements `SessionBridge` over its own
 * session API exactly as an in-process host would, starts the server process
 * with the bridge token in its environment (`SESSION_BRIDGE_TOKEN_ENV`), and
 * once the server is listening calls `runPullSessionBridgeClient`. The client
 * long-polls `/api/ai/bridge/poll`, runs the commands it receives through the
 * bridge, and posts progress to `/api/ai/bridge/event`. Protocol:
 * session-bridge-pull.ts.
 *
 * It stops when the signal aborts, when the server says it is closing, on an
 * auth or not-found answer, or after the server stops answering at all. It
 * never stops a question already running in the session when it stops: the
 * reviewer's decision goes to that same session next.
 */
import type { BridgeCommand, BridgeHostEvent } from "./session-bridge-pull.ts";
import {
  SESSION_BRIDGE_EVENT_PATH,
  SESSION_BRIDGE_POLL_PATH,
} from "./session-bridge-pull.ts";
import type {
  SessionBridge,
  SessionBridgeErrorCode,
  SessionBridgeStatus,
} from "./session-bridge.ts";
import {
  fromCallback,
  hasValue,
  attempts,
  asRecord,
  records,
} from "./types.ts";

export interface PullSessionBridgeClientOptions {
  /** Server origin, e.g. `http://127.0.0.1:4321`. Always a loopback URL. */
  baseUrl: string;
  token: string;
  bridge: SessionBridge;
  signal: AbortSignal;
  /** How long each poll may wait on the server. Default 25s. */
  pollWaitMs?: number;
  /** How often status changes are pushed between polls. Default 500ms. */
  statusIntervalMs?: number;
  /** Deltas are batched for this long before posting. Default 40ms. */
  deltaFlushMs?: number;
  /** Consecutive failed polls before giving up. Default 6 (backoff 0.5s..4s). */
  maxFailures?: number;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  log?: (message: string) => void;
}

interface HostAsk {
  controller: AbortController;
  finished: boolean;
  /** What streamed so far: the answer a `taken_over` fallback settles with. */
  text: string;
}

/** Used when a host sends `taken_over` without a message (in-process hosts rely on the provider's). */
const TAKEN_OVER_FALLBACK_NOTE =
  "Another message entered this session while it was answering, so the rest of the reply went to that message.";

/**
 * A server that does not advertise `taken_over` reads it as `failed`, and its
 * UI then replaces the partial answer with the error. Settle as an answer
 * instead: what streamed, plus the note as its last paragraph.
 */
export const takenOverFallback = (
  streamed: string,
  message: string | undefined
): { delta: string; answer: string } => {
  const note = `_${((message ?? "") || TAKEN_OVER_FALLBACK_NOTE).trim()}_`;
  const delta = streamed ? `\n\n${note}` : note;
  return { delta, answer: `${streamed}${delta}` };
};

const sleep = async (ms: number, signal: AbortSignal): Promise<void> => {
  await fromCallback((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
};

const readStatus = (bridge: SessionBridge): SessionBridgeStatus => {
  try {
    return bridge.status();
  } catch {
    return "gone";
  }
};

const readPoll = async (response: Response) => {
  try {
    return asRecord(await response.json()) ?? {};
  } catch {
    return {};
  }
};
const isCommand = (event: Record<string, unknown>): event is BridgeCommand => {
  if (event.type === "interrupt") {
    return typeof event.interruptId === "string";
  }
  if (typeof event.askId !== "string") {
    return false;
  }
  return (
    event.type === "cancel" ||
    (event.type === "ask" &&
      typeof event.text === "string" &&
      (event.mode === "turn" || event.mode === "transient"))
  );
};
const ignoreClose = () => {
  /* Stream already closed. */
};
const terminalStatus = new Set([401, 403, 404, 405, 503]);

export const runPullSessionBridgeClient = async (
  options: PullSessionBridgeClientOptions
): Promise<void> => {
  const doFetch = options.fetch ?? fetch;
  const base = options.baseUrl.replace(/\/+$/u, "");
  const pollWaitMs = options.pollWaitMs ?? 25_000;
  const maxFailures = options.maxFailures ?? 6;
  const deltaFlushMs = options.deltaFlushMs ?? 40;
  const { bridge, signal } = options;
  const log =
    options.log ??
    (() => {
      /* Logging is optional. */
    });
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${options.token}`,
  };

  /** Questions this host has seen (commands are re-sent until acknowledged). */
  const asks = new Map<string, HostAsk>();
  const interrupts = new Set<string>();

  /** From the latest poll answer's `features` (SESSION_BRIDGE_POLL_FEATURES). */
  let serverTakesTakenOver = false;

  // One ordered outbox: events reach the server in the order they happened.
  let outbox: BridgeHostEvent[] = [];
  let sending: Promise<void> = Promise.resolve();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const post = async (events: BridgeHostEvent[]): Promise<void> => {
    if (events.length === 0) {
      return;
    }
    try {
      const res = await doFetch(`${base}${SESSION_BRIDGE_EVENT_PATH}`, {
        method: "POST",
        headers,
        body: JSON.stringify(events.length === 1 ? events[0] : { events }),
      });
      if (res.status === 409) {
        // The server no longer runs a question we are answering (the reviewer
        // stopped it before we confirmed it): stop ours.
        for (const event of events) {
          if ("askId" in event) {
            stopAsk(event.askId);
          }
        }
      }
      await res.body?.cancel().catch(ignoreClose);
    } catch (error) {
      log(
        `[Plannotator] Session bridge event failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const sendAfter = async (
    previous: Promise<void>,
    events: BridgeHostEvent[]
  ) => {
    await previous;
    await post(events);
  };
  const flushOutbox = async (): Promise<void> => {
    if (flushTimer) {
      clearTimeout(flushTimer);
    }
    flushTimer = null;
    const batch = outbox;
    outbox = [];
    sending = sendAfter(sending, batch);
    await sending;
  };

  const emit = (event: BridgeHostEvent, immediate = true) => {
    // Coalesce consecutive deltas of the same question.
    const last = outbox.at(-1);
    if (
      event.type === "delta" &&
      last?.type === "delta" &&
      last.askId === event.askId
    ) {
      last.text += event.text;
    } else {
      outbox.push(event.type === "delta" ? { ...event } : event);
    }
    if (immediate) {
      void flushOutbox();
    } else {
      flushTimer ??= setTimeout(() => {
        void flushOutbox();
      }, deltaFlushMs);
    }
  };

  const stopAsk = (askId: string) => {
    const ask = asks.get(askId);
    if (ask && !ask.finished) {
      ask.controller.abort();
    }
  };

  const runAsk = (command: Extract<BridgeCommand, { type: "ask" }>) => {
    if (asks.has(command.askId)) {
      return;
    }
    const controller = new AbortController();
    const ask: HostAsk = { controller, finished: false, text: "" };
    asks.set(command.askId, ask);
    emit({ type: "started", askId: command.askId });
    const finish = (event: BridgeHostEvent) => {
      if (ask.finished) {
        return;
      }
      ask.finished = true;
      emit(event);
    };
    try {
      bridge.ask(
        { askId: command.askId, text: command.text, mode: command.mode },
        {
          delta: (text) => {
            if (ask.finished || !text) {
              return;
            }
            ask.text += text;
            emit({ type: "delta", askId: command.askId, text }, false);
          },
          tool: (name) => {
            if (!ask.finished && name) {
              emit({ type: "tool", askId: command.askId, name });
            }
          },
          done: (answer) => {
            finish({ type: "done", askId: command.askId, answer });
          },
          error: (code: SessionBridgeErrorCode, message?: string) => {
            if (code === "taken_over" && !serverTakesTakenOver) {
              if (ask.finished) {
                return;
              }
              const fallback = takenOverFallback(ask.text, message);
              emit(
                { type: "delta", askId: command.askId, text: fallback.delta },
                false
              );
              finish({
                type: "done",
                askId: command.askId,
                answer: fallback.answer,
              });
              return;
            }
            finish({
              type: "error",
              askId: command.askId,
              code,
              ...(hasValue(message) ? { message } : {}),
            });
          },
        },
        controller.signal
      );
    } catch (error) {
      finish({
        type: "error",
        askId: command.askId,
        code: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const runInterrupt = async (interruptId: string) => {
    if (interrupts.has(interruptId)) {
      return;
    }
    interrupts.add(interruptId);
    if (!bridge.interrupt) {
      emit({
        type: "interrupted",
        interruptId,
        ok: false,
        message: "This session cannot be interrupted.",
      });
      return;
    }
    try {
      await bridge.interrupt();
      emit({ type: "interrupted", interruptId, ok: true });
    } catch (error) {
      emit({
        type: "interrupted",
        interruptId,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleCommand = (command: BridgeCommand) => {
    switch (command.type) {
      case "ask": {
        runAsk(command);
        break;
      }
      case "cancel": {
        const ask = asks.get(command.askId);
        if (!ask) {
          // Never started here: confirm so the server frees the slot.
          emit({ type: "error", askId: command.askId, code: "aborted" });
        } else if (ask.finished) {
          // Already answered: the server only needs to hear it again.
          emit({ type: "error", askId: command.askId, code: "aborted" });
        } else {
          ask.controller.abort();
        }
        break;
      }
      case "interrupt": {
        void runInterrupt(command.interruptId);
        break;
      }
      default: {
        break;
      }
    }
  };

  // Push status changes between polls so a busy -> ready transition is seen
  // within a fraction of a second, not at the next poll.
  let lastStatus = readStatus(bridge);
  const statusTimer = setInterval(() => {
    const status = readStatus(bridge);
    if (status === lastStatus) {
      return;
    }
    lastStatus = status;
    emit({ type: "status", status });
  }, options.statusIntervalMs ?? 500);
  statusTimer.unref?.();

  let failures = 0;
  const poll = async (): Promise<boolean> => {
    let res: Response;
    try {
      lastStatus = readStatus(bridge);
      res = await doFetch(`${base}${SESSION_BRIDGE_POLL_PATH}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          status: lastStatus,
          modes: bridge.modes,
          waitMs: pollWaitMs,
          ...(bridge.interruptible === false ? { interruptible: false } : {}),
        }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) {
        return false;
      }
      failures += 1;
      if (failures >= maxFailures) {
        log(
          `[Plannotator] Session bridge stopped: the Plannotator server is not answering (${error instanceof Error ? error.message : String(error)}).`
        );
        return false;
      }
      await sleep(Math.min(4000, 500 * 2 ** (failures - 1)), signal);
      return true;
    }
    if (terminalStatus.has(res.status)) {
      // Wrong token, not loopback, an older binary with no bridge, or AI disabled.
      await res.body?.cancel().catch(ignoreClose);
      if (res.status !== 404 && res.status !== 503) {
        log(`[Plannotator] Session bridge refused (HTTP ${res.status}).`);
      }
      return false;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(ignoreClose);
      failures += 1;
      if (failures >= maxFailures) {
        return false;
      }
      await sleep(Math.min(4000, 500 * 2 ** (failures - 1)), signal);
      return true;
    }
    failures = 0;
    const body = await readPoll(res);
    serverTakesTakenOver =
      Array.isArray(body.features) && body.features.includes("taken_over");
    for (const command of records(body.commands).filter(isCommand)) {
      handleCommand(command);
    }
    return body.closing !== true;
  };
  try {
    for await (const _attempt of attempts(() => !signal.aborted)) {
      if (!(await poll())) {
        break;
      }
    }
  } finally {
    clearInterval(statusTimer);
    await flushOutbox().catch(ignoreClose);
  }
};
