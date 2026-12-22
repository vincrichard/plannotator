import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import { registerProviderFactory } from "../provider.ts";
import { fromCallback, readString, asRecord, requireRecord } from "../types.ts";
import { guardChildStreams, writeChildLine } from "./child-io.ts";
import {
  buildWindowsCommandScriptSpawnCommand,
  killWindowsProcessTree,
  resolveWindowsCommandShim,
} from "./command-path.ts";
import { createPiProvider } from "./pi-version.ts";

// Re-export mapPiEvent from shared (runtime-agnostic)
export { mapPiEvent } from "./pi-events.ts";

const PROVIDER_NAME = "pi-sdk";
const PI_PROCESS_LABEL = "Pi process";

// ---------------------------------------------------------------------------
// JSONL subprocess wrapper (Node.js)
// ---------------------------------------------------------------------------

type EventListener = (event: Record<string, unknown>) => void;

/** Exported for the stdio-failure regression tests (#1378). */
export class PiProcessNode {
  private proc: ChildProcess | null = null;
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
    let proc: ChildProcess;
    try {
      const [file, ...args] = command;
      // stderr is "ignore", not "pipe": we never read it, and an
      // un-drained stderr pipe deadlocks the child once its buffer fills
      // (same reasoning as codex-app-server.ts).
      proc = spawn(file, args, {
        cwd,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch (error_) {
      const error =
        error_ instanceof Error ? error_ : new Error(String(error_));
      this.handleProcessEnd(error);
      throw error;
    }

    this.proc = proc;
    // Cover every pipe BEFORE the spawn handshake: an `error` event on a
    // child stream with no listener becomes an uncaughtException and kills
    // the host agent process, not just this provider (#1378).
    guardChildStreams(proc, PI_PROCESS_LABEL, this.failProcess.bind(this));
    proc.once("exit", () => {
      this.handleProcessEnd(new Error("Pi process exited unexpectedly"));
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
  }

  /**
   * A pipe to the child broke. Resolve it as a provider failure: reject
   * everything in flight, tell listeners the process ended, and reap the
   * child so it cannot linger with an unusable RPC channel. `alive` flips
   * false, so the next query re-spawns a fresh process.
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
    for (const listener of this.listeners) {
      listener({ type: "process_exited" });
    }
  }

  private readStream(): void {
    if (!this.proc?.stdout) {
      return;
    }

    this.proc.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString();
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
    });
  }

  private routeMessage(msg: Record<string, unknown>): void {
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

    for (const listener of this.listeners) {
      listener(msg);
    }
  }

  /**
   * Send a command without waiting for a response.
   *
   * A closed or broken stdin is a provider failure, never a throw at the
   * caller and never an unhandled stream error: both the synchronous throw
   * and the asynchronous `error`/write-callback paths land in failProcess,
   * which rejects anything in flight (including the `sendAndWait` request
   * this call may be carrying).
   */
  send(command: Record<string, unknown>): void {
    const error = writeChildLine(
      this.proc,
      `${JSON.stringify(command)}\n`,
      PI_PROCESS_LABEL,
      this.failProcess.bind(this)
    );
    if (error) {
      this.failProcess(error);
    }
  }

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
const NodeProvider = createPiProvider(PiProcessNode);
export type PiSDKNodeProvider = InstanceType<typeof NodeProvider>;
export { NodeProvider as PiSDKNodeProvider };
registerProviderFactory(
  PROVIDER_NAME,
  async (config) =>
    await Promise.resolve(new NodeProvider({ ...config, type: PROVIDER_NAME }))
);
