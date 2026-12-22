import { spawn } from "node:child_process";

import { requireRecord } from "@plannotator/core/project";

import { guardChildStreams, writeChildLine } from "../ai/providers/child-io";
import { killWindowsProcessTree } from "../ai/providers/command-path";

export const STARTUP_TIMEOUT_MS = 2 * 60_000;
export type JsonMessage = Record<string, unknown>;

export interface JsonLinesRun {
  executable: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Names the CLI in errors, e.g. "Claude discussion". */
  label: string;
  /** Appended to the exit error to say what to check. */
  hint: string;
  signal: AbortSignal;
  /** Written to stdin first. */
  input: string;
  /** Keep stdin open for a conversation; the child is stopped once `onLine` returns a result. */
  conversation?: boolean;
  /** Returns the result once a line carries it; throwing fails the run. */
  onLine: (
    message: JsonMessage,
    write: (message: JsonMessage) => void
  ) => string | null;
}

/** Runs a CLI that prints one JSON object per line, with the startup, size and cancellation limits every discussion fork shares. */
export const runJsonLines = async (run: JsonLinesRun): Promise<string> => {
  const child = spawn(run.executable, run.args, {
    cwd: run.cwd,
    env: run.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return await runWithResult<string>((resolve, reject) => {
    let buffer = "";
    let result: string | null = null;
    let stopped = false;
    let failure: Error | undefined;
    const kill = () => {
      if (!killWindowsProcessTree(child.pid)) {
        child.kill("SIGKILL");
      }
    };
    const fail = (error: Error) => {
      failure ??= error;
      kill();
    };
    const startupTimer = setTimeout(() => {
      fail(new Error(`${run.label} did not start within 2 minutes`));
    }, STARTUP_TIMEOUT_MS);
    startupTimer.unref?.();
    const abort = () => {
      fail(new Error("Answer cancelled"));
    };
    run.signal.addEventListener("abort", abort, { once: true });
    const send = (line: string) => {
      const error = writeChildLine(child, line, run.label, fail);
      if (error) {
        fail(error);
      }
    };
    guardChildStreams(child, run.label, fail);
    child.on("error", (error) => {
      clearTimeout(startupTimer);
      run.signal.removeEventListener("abort", abort);
      reject(error);
    });
    child.stdout.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) {
        fail(new Error(`${run.label} output exceeded the limit`));
        return;
      }
      let boundary: number;
      while ((boundary = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 1);
        if (!line.trim() || result !== null) {
          continue;
        }
        try {
          clearTimeout(startupTimer);
          result = run.onLine(requireRecord(JSON.parse(line)), (message) => {
            send(`${JSON.stringify(message)}\n`);
          });
          if (result !== null && run.conversation === true) {
            stopped = true;
            kill();
          }
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
    child.on("close", (code) => {
      clearTimeout(startupTimer);
      run.signal.removeEventListener("abort", abort);
      if (failure) {
        reject(failure);
      } else if (result !== null && (code === 0 || stopped)) {
        resolve(result);
      } else {
        reject(
          new Error(`${run.label} exited with status ${code}; ${run.hint}`)
        );
      }
    });
    send(run.input);
    if (!(run.conversation === true)) {
      child.stdin.end();
    }
    if (run.signal.aborted) {
      abort();
    }
  });
};
export const runWithResult = async <T = void>(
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
