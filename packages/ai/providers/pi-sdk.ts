/**
 * Pi SDK provider — bridges Plannotator's AI layer with Pi's coding agent.
 *
 * Spawns `pi --mode rpc` as a subprocess and communicates via JSONL over
 * stdio. No Pi SDK is imported — this is a thin protocol adapter.
 *
 * One subprocess per session. The user must have the `pi` CLI installed.
 */
import { registerProviderFactory } from "../provider.ts";
import {
  fromCallback,
  readString,
  asRecord,
  requireRecord,
  hasValue,
} from "../types.ts";
import {
  buildWindowsCommandScriptSpawnCommand,
  killWindowsProcessTree,
  resolveWindowsCommandShim,
} from "./command-path.ts";
// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
import { createPiProvider } from "./pi-version.ts";

const PROVIDER_NAME = "pi-sdk";

// ---------------------------------------------------------------------------
// JSONL subprocess wrapper
// ---------------------------------------------------------------------------

type EventListener = (event: Record<string, unknown>) => void;

class PiProcess {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private readonly listeners: EventListener[] = [];
  private readonly pendingRequests = new Map<
    string,
    {
      resolve: (data: Record<string, unknown>) => void;
      reject: (err: Error) => void;
    }
  >();
  private nextId = 0;
  private buffer = "";
  private _alive = false;

  async spawn(piPath: string, cwd: string): Promise<void> {
    const commandPath = resolveWindowsCommandShim(piPath);
    const command = buildWindowsCommandScriptSpawnCommand(commandPath, [
      "--mode",
      "rpc",
    ]) ?? [commandPath, "--mode", "rpc"];
    try {
      // stderr is "ignore", not "pipe": we never read it, and an
      // un-drained stderr pipe deadlocks the child once its buffer fills
      // (same reasoning as codex-app-server.ts).
      this.proc = Bun.spawn(command, {
        cwd,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      });
    } catch (error_) {
      const error =
        error_ instanceof Error ? error_ : new Error(String(error_));
      this.handleProcessEnd(error);
      await Promise.reject(error);
      return;
    }
    this._alive = true;

    void this.readStream();
    void this.monitor(this.proc.exited);
  }
  private async monitor(exit: Promise<number>): Promise<void> {
    try {
      await exit;
    } catch (error) {
      this.handleProcessEnd(
        error instanceof Error ? error : new Error(String(error))
      );
      return;
    }
    this.handleProcessEnd(new Error("Pi process exited unexpectedly"));
  }

  /**
   * A pipe to the child broke: resolve it as a provider failure and reap the
   * child, leaving `alive` false so the next query re-spawns.
   */
  private failProcess(error: Error): void {
    const { proc } = this;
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
    // Signal active query listeners so the drain loop exits with an error
    for (const listener of this.listeners) {
      listener({ type: "process_exited" });
    }
  }

  private async readStream(): Promise<void> {
    if (!hasValue(this.proc?.stdout) || typeof this.proc.stdout === "number") {
      return;
    }
    const decoder = new TextDecoder();
    try {
      for await (const value of this.proc.stdout) {
        this.buffer += decoder.decode(value, { stream: true });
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
            // Ignore malformed lines
          }
        }
      }
    } catch {
      // Stream closed
    }
  }

  private routeMessage(msg: Record<string, unknown>): void {
    // Response to a command we sent
    if (msg.type === "response" && typeof msg.id === "string") {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        this.pendingRequests.delete(msg.id);
        if (msg.success === false) {
          pending.reject(new Error(readString(msg.error) ?? "RPC error"));
        } else {
          pending.resolve(asRecord(msg.data) ?? {});
        }
        return;
      }
    }

    // Agent event — forward to listeners
    for (const listener of this.listeners) {
      listener(msg);
    }
  }

  /**
   * Send a command without waiting for a response.
   *
   * The write is guarded for the same reason the Node variant's is (#1378):
   * the child can close the pipe between the liveness check and the write,
   * and a raw EPIPE escaping here would surface as a synchronous throw at
   * the caller (or an unhandled rejection out of flush()) instead of a
   * provider failure. Failing the process rejects anything in flight.
   */
  send(command: Record<string, unknown>): void {
    const stdin = this.proc?.stdin;
    if (!hasValue(stdin) || typeof stdin === "number") {
      this.failProcess(new Error("Pi process stdin is closed"));
      return;
    }
    // Bun.spawn stdin is a FileSink with .write(), not a WritableStream
    try {
      const written = stdin.write(`${JSON.stringify(command)}\n`);
      if (typeof written !== "number") {
        void this.monitorWrite(written);
      }
      const flushed = stdin.flush();
      if (typeof flushed !== "number") {
        void this.monitorWrite(flushed);
      }
    } catch (error) {
      this.failProcess(
        new Error(
          `Pi process stdin write failed: ${error instanceof Error ? error.message : String(error)}`
        )
      );
    }
  }

  private async monitorWrite(flushed: Promise<number>): Promise<void> {
    try {
      await flushed;
    } catch (error) {
      this.failProcess(
        new Error(
          `Pi process stdin write failed: ${error instanceof Error ? error.message : String(error)}`
        )
      );
    }
  }
  /** Send a command and wait for the correlated response. */
  async sendAndWait(
    command: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    this.nextId += 1;
    const id = `req_${this.nextId}`;
    return await fromCallback((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject });
      this.send({ ...command, id });
    });
  }

  /** Register a listener for agent events (non-response messages). */
  onEvent(listener: EventListener): () => void {
    this.listeners.push(listener);
    return () => {
      const idx = this.listeners.indexOf(listener);
      if (idx !== -1) {
        this.listeners.splice(idx, 1);
      }
    };
  }

  get alive(): boolean {
    return this._alive;
  }

  kill(): void {
    this._alive = false;
    const { proc } = this;
    this.proc = null;
    if (proc && !killWindowsProcessTree(proc.pid)) {
      proc.kill();
    }
    this.listeners.length = 0;
    for (const [, pending] of this.pendingRequests) {
      pending.reject(new Error("Process killed"));
    }
    this.pendingRequests.clear();
  }
}
export { mapPiEvent } from "./pi-events.ts";
const BunProvider = createPiProvider(PiProcess);
export type PiSDKProvider = InstanceType<typeof BunProvider>;
export { BunProvider as PiSDKProvider };
registerProviderFactory(
  PROVIDER_NAME,
  async (config) =>
    await Promise.resolve(new BunProvider({ ...config, type: PROVIDER_NAME }))
);
