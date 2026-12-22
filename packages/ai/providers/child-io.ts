import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import {
  readString,
  asRecord,
  hasValue,
  fromCallback,
  requireRecord,
} from "../types.ts";
import {
  buildWindowsCommandScriptSpawnCommand,
  killWindowsProcessTree,
  resolveWindowsCommandShim,
} from "./command-path.ts";
/**
 * Stdio guards for the JSONL/JSON-RPC child processes the AI providers drive.
 *
 * Both `PiProcessNode` (pi-sdk-node.ts) and `CodexAppServerProcess` below talk to a nested agent over pipes, and a pipe can
 * break at any instant — the child exits, is killed, or closes stdin while a
 * command is in flight. Two Node behaviors turn that ordinary condition into
 * a host-killing crash:
 *
 *  1. `stream.write()` on a broken pipe reports `EPIPE` either synchronously
 *     (throw) or asynchronously (an `error` event on the stream), and which
 *     one you get is a timing race. A `destroyed` check before the write
 *     cannot close that race: the child can close the pipe between the check
 *     and the write.
 *  2. An `error` event on a Node stream (or on the `ChildProcess` itself)
 *     with NO listener is re-thrown as an `uncaughtException`. Inside an
 *     embedded extension that is not "the provider failed" — it terminates
 *     the HOST agent process.
 *
 * That is issue #1378: a Plannotator plan review opened from Pi on Windows
 * took the whole Pi host down with `write EPIPE` out of `PiProcessNode.send()`.
 * Windows only made it likelier to land on the async path during teardown;
 * the mechanism is platform-independent.
 *
 * The contract these helpers enforce: a broken pipe is a PROVIDER failure.
 * It never escalates past the provider, it is reported exactly like any other
 * process end (in-flight requests reject, listeners see the process end), and
 * the provider is left dead so the next query re-spawns it.
 */

interface ErrorSource {
  on: (event: "error", handler: (error: Error) => void) => unknown;
}
interface ChildInput {
  destroyed: boolean;
  writableEnded: boolean;
  write: (line: string, callback: (error?: Error | null) => void) => boolean;
}

/** Normalize an unknown thrown/emitted value to an Error. */
export const toChildError = (err: unknown): Error =>
  err instanceof Error ? err : new Error(String(err));

/**
 * Attach `error` listeners to the child process and every piped stream so a
 * broken pipe can never reach `uncaughtException`.
 *
 * Call this immediately after `spawn()` returns — before awaiting the spawn
 * handshake — so a stream that fails during startup is already covered. The
 * spawn handshake may register its own one-shot `error` listener; Node allows
 * several, and `onFailure` is expected to be idempotent.
 */
export const guardChildStreams = (
  proc: ErrorSource & {
    stdin: ErrorSource | null;
    stdout: ErrorSource | null;
    stderr: ErrorSource | null;
  },
  label: string,
  onFailure: (error: Error) => void
): void => {
  const report = (stream: string) => (err: unknown) => {
    onFailure(
      new Error(`${label} ${stream} failed: ${toChildError(err).message}`)
    );
  };
  proc.on("error", report("process"));
  proc.stdin?.on("error", report("stdin"));
  proc.stdout?.on("error", report("stdout"));
  proc.stderr?.on("error", report("stderr"));
};

/**
 * Write one already-newline-terminated line to a child's stdin.
 *
 * Returns the Error the write failed with, or `null` when the bytes were
 * accepted by the stream. Failures that only surface later (the write
 * callback, or an `error` event covered by {@link guardChildStreams}) are
 * reported through `onAsyncFailure` instead, so BOTH the sync-throw and the
 * async-event paths end up at the caller's failure handling.
 */
export const writeChildLine = (
  proc: { stdin: ChildInput | null | undefined } | null,
  line: string,
  label: string,
  onAsyncFailure: (error: Error) => void
): Error | null => {
  const stdin = proc?.stdin;
  if (!stdin || stdin.destroyed || stdin.writableEnded) {
    return new Error(`${label} stdin is closed`);
  }
  try {
    const onWrite = (err?: Error | null) => {
      if (err) {
        onAsyncFailure(
          new Error(`${label} stdin write failed: ${toChildError(err).message}`)
        );
      }
    };
    stdin.write(line, onWrite);
  } catch (error) {
    return new Error(
      `${label} stdin write failed: ${toChildError(error).message}`
    );
  }
  return null;
};
const CODEX_PROCESS_LABEL = "Codex app-server";
const CLIENT_NAME = "plannotator";
/** Reject a JSON-RPC request that gets no response in this long (RPC acks are
 *  fast — turn output streams via notifications, not the turn/start response). */
const RPC_TIMEOUT_MS = 30_000;
export type RpcMessage = Record<string, unknown>;
export type RpcClassification =
  | { kind: "response"; id: string | number }
  | { kind: "request"; id: string | number; method: string; params: RpcMessage }
  | { kind: "notification"; method: string; params: RpcMessage }
  | { kind: "unknown" };

/**
 * Classify an incoming JSON-RPC message by SHAPE (not by a `type` field):
 *   - response:     has `id`, no `method`
 *   - server request: has both `id` and `method`
 *   - notification: has `method`, no `id`
 * Client-sent ids and server-sent ids live in separate id spaces, so a message
 * carrying `method` is NEVER treated as a response to one of our requests.
 */
export const classifyRpcMessage = (msg: RpcMessage): RpcClassification => {
  const { id } = msg;
  const hasId = typeof id === "string" || typeof id === "number";
  const hasMethod = typeof msg.method === "string";
  if (hasId && !hasMethod) {
    return { kind: "response", id };
  }
  if (hasId && hasMethod) {
    return {
      kind: "request",
      id,
      method: readString(msg.method) ?? "",
      params: asRecord(msg.params) ?? {},
    };
  }
  if (hasMethod) {
    return {
      kind: "notification",
      method: readString(msg.method) ?? "",
      params: asRecord(msg.params) ?? {},
    };
  }
  return { kind: "unknown" };
};
// ---------------------------------------------------------------------------
// JSON-RPC over stdio (bidirectional: responses, notifications, server requests)
// ---------------------------------------------------------------------------

type NotificationListener = (notification: {
  method: string;
  params: RpcMessage;
}) => void;
type RequestHandler = (
  method: string,
  id: string | number,
  params: RpcMessage
) => void;

export class CodexAppServerProcess {
  private proc: ChildProcess | null = null;
  private readonly listeners: NotificationListener[] = [];
  private readonly requestHandlers: RequestHandler[] = [];
  private readonly pendingRequests = new Map<
    string,
    { resolve: (data: RpcMessage) => void; reject: (err: Error) => void }
  >();
  private nextId = 0;
  private buffer = "";
  // Streaming decoder: a multi-byte UTF-8 char can split across stdout chunks;
  // decoding per-chunk with toString() would corrupt the boundary into U+FFFD.
  private readonly decoder = new TextDecoder();
  private _alive = false;
  private startPromise: Promise<void> | null = null;
  /** The initialize response's `userAgent` ("plannotator/<codex version> (…)"). */
  userAgent: string | undefined;

  /** Spawn + JSON-RPC initialize handshake, once. `initTimeoutMs` bounds the
   *  initialize wait (model discovery passes a short value so it can't hang). */
  async start(
    codexPath: string,
    cwd: string,
    initTimeoutMs?: number,
    args: string[] = []
  ): Promise<void> {
    this.startPromise ??= this.doStart(codexPath, cwd, initTimeoutMs, args);
    try {
      await this.startPromise;
    } catch (error) {
      this.startPromise = null;
      throw error;
    }
  }

  private async doStart(
    codexPath: string,
    cwd: string,
    initTimeoutMs?: number,
    extraArgs: string[] = []
  ): Promise<void> {
    const commandPath = resolveWindowsCommandShim(codexPath);
    const command = buildWindowsCommandScriptSpawnCommand(commandPath, [
      "app-server",
      ...extraArgs,
    ]) ?? [commandPath, "app-server", ...extraArgs];

    let proc: ChildProcess;
    try {
      const [file, ...args] = command;
      // stderr is "ignore", not "pipe": we never read it, and an un-drained
      // stderr pipe deadlocks the child once its buffer fills.
      proc = spawn(file, args, { cwd, stdio: ["pipe", "pipe", "ignore"] });
    } catch (error_) {
      const error =
        error_ instanceof Error ? error_ : new Error(String(error_));
      this.handleProcessEnd(error);
      throw error;
    }

    this.proc = proc;
    // Cover every pipe BEFORE the spawn handshake: an `error` event on a child
    // stream with no listener becomes an uncaughtException and kills the host
    // process, not just this provider (#1378).
    guardChildStreams(proc, CODEX_PROCESS_LABEL, this.failProcess.bind(this));
    proc.once("exit", () => {
      this.handleProcessEnd(new Error("Codex app-server exited unexpectedly"));
    });

    await fromCallback((resolve, reject) => {
      const cleanup = () => {
        proc.off("spawn", onSpawn);
        proc.off("error", onError);
      };
      const onSpawn = () => {
        cleanup();
        this._alive = true;
        this.readStream();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        this.handleProcessEnd(err);
        reject(err);
      };
      proc.once("spawn", onSpawn);
      proc.once("error", onError);
    });

    // JSON-RPC handshake: initialize (request) then initialized (notification).
    // If initialize times out or rejects, the OS process is still alive but
    // never usable. Kill it here so `_alive` flips back to false — otherwise
    // ensureThread() sees a live process, skips re-spawn, and every subsequent
    // query hangs on the uninitialized handshake until the idle timer fires.
    try {
      const init = await this.sendAndWait(
        {
          method: "initialize",
          params: {
            clientInfo: {
              name: CLIENT_NAME,
              title: "Plannotator",
              version: "1.0.0",
            },
          },
        },
        initTimeoutMs
      );
      if (typeof init.userAgent === "string") {
        this.userAgent = init.userAgent;
      }
    } catch (error) {
      this.kill();
      throw error;
    }
    this.send({ method: "initialized", params: {} });
  }

  /**
   * A pipe to the child broke: resolve it as a provider failure and reap the
   * child, leaving `alive` false so the next query re-spawns (#1378).
   */
  private failProcess(error: Error): void {
    const { proc } = this;
    this.startPromise = null;
    this.handleProcessEnd(error);
    if (proc) {
      try {
        if (!killWindowsProcessTree(proc.pid)) {
          proc.kill();
        }
      } catch {
        // Already gone.
      }
    }
  }

  private handleProcessEnd(error: Error): void {
    if (!this.proc && this.pendingRequests.size === 0) {
      return;
    }
    this._alive = false;
    this.proc = null;
    for (const [, pending] of this.pendingRequests) {
      pending.reject(error);
    }
    this.pendingRequests.clear();
    for (const listener of this.listeners) {
      listener({
        method: "process_exited",
        params: { message: error.message },
      });
    }
  }

  private readStream(): void {
    if (!this.proc?.stdout) {
      return;
    }
    this.proc.stdout.on("data", (chunk: Buffer) => {
      this.buffer += this.decoder.decode(chunk, { stream: true });
      const lines = this.buffer.split("\n");
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.replace(/\r$/u, "");
        if (!trimmed) {
          continue;
        }
        try {
          this.routeMessage(requireRecord(JSON.parse(trimmed)));
        } catch {
          // Ignore malformed lines.
        }
      }
    });
  }

  private routeMessage(msg: RpcMessage): void {
    const classified = classifyRpcMessage(msg);
    if (classified.kind === "response") {
      const pending = this.pendingRequests.get(String(classified.id));
      if (!pending) {
        return;
      }
      this.pendingRequests.delete(String(classified.id));
      if (hasValue(msg.error)) {
        const err = asRecord(msg.error) ?? {};
        pending.reject(new Error(readString(err.message) ?? "RPC error"));
      } else {
        pending.resolve(asRecord(msg.result) ?? {});
      }
      return;
    }
    if (classified.kind === "request") {
      for (const handler of this.requestHandlers) {
        handler(classified.method, classified.id, classified.params);
      }
      return;
    }
    if (classified.kind === "notification") {
      for (const listener of this.listeners) {
        listener({ method: classified.method, params: classified.params });
      }
    }
  }

  /**
   * Send a JSON-RPC message without waiting for a response.
   *
   * A closed or broken stdin is a provider failure, never a throw at the
   * caller and never an unhandled stream error: both the synchronous throw
   * and the asynchronous `error`/write-callback paths land in failProcess,
   * which rejects anything in flight.
   */
  send(message: RpcMessage): void {
    const error = writeChildLine(
      this.proc,
      `${JSON.stringify(message)}\n`,
      CODEX_PROCESS_LABEL,
      this.failProcess.bind(this)
    );
    if (error) {
      this.failProcess(error);
    }
  }

  async sendAndWait(
    message: RpcMessage,
    timeoutMs = RPC_TIMEOUT_MS
  ): Promise<RpcMessage> {
    this.nextId += 1;
    const id = this.nextId;
    const key = String(id);
    return await fromCallback((resolve, reject) => {
      // Guard against a process that's alive but unresponsive (e.g. stalled on
      // auth, or a turn queued behind an interrupting turn) — without a timer
      // the request would hang forever.
      const timer = setTimeout(() => {
        if (this.pendingRequests.delete(key)) {
          reject(
            new Error(
              `Codex app-server did not respond to ${String(message.method)} in ${timeoutMs}ms`
            )
          );
        }
      }, timeoutMs);
      timer.unref?.();
      this.pendingRequests.set(key, {
        resolve: (data) => {
          clearTimeout(timer);
          resolve(data);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.send({ ...message, id });
    });
  }

  /** Answer an inbound server request with a JSON-RPC result. */
  respond(id: string | number, result: RpcMessage): void {
    this.send({ id, result });
  }

  /** Answer an inbound server request with a JSON-RPC error. */
  respondError(id: string | number, message: string): void {
    this.send({ id, error: { code: -32_601, message } });
  }

  onEvent(listener: NotificationListener): () => void {
    this.listeners.push(listener);
    return () => {
      const idx = this.listeners.indexOf(listener);
      if (idx !== -1) {
        this.listeners.splice(idx, 1);
      }
    };
  }

  onRequest(handler: RequestHandler): () => void {
    this.requestHandlers.push(handler);
    return () => {
      const idx = this.requestHandlers.indexOf(handler);
      if (idx !== -1) {
        this.requestHandlers.splice(idx, 1);
      }
    };
  }

  get alive(): boolean {
    return this._alive;
  }

  kill(): void {
    this._alive = false;
    this.startPromise = null;
    const { proc } = this;
    this.proc = null;
    if (proc && !killWindowsProcessTree(proc.pid)) {
      proc.kill();
    }
    this.listeners.length = 0;
    this.requestHandlers.length = 0;
    for (const [, pending] of this.pendingRequests) {
      pending.reject(new Error("Process killed"));
    }
    this.pendingRequests.clear();
  }
}
