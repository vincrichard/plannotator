/**
 * The opt-in T3 Code connection's per-thread workers, as uninstall and
 * `plannotator t3 logout` see them: each running worker leaves
 * `<data dir>/t3-code/<endpoint>/threads/<thread>/daemon.json`
 * (`{ endpoint, thread, pid, port, token }`, mode 0600) while it listens.
 * A worker is stopped only through its own token-guarded `/stop` route, after
 * its `/health` names the same pid, endpoint and thread; nothing is ever
 * signalled by a pid read from a file.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { requireRecord, isRecord } from "./project.ts";
import { fromCallback, inOrder, sequential, attempts } from "./single-flight";

export interface T3WorkerEntry {
  endpoint: string;
  thread: string;
  pid: number;
  port: number;
  token: string;
  directory: string;
}

const isEntry = (value: unknown): value is Omit<T3WorkerEntry, "directory"> => {
  const v = value;
  return (
    isRecord(v) &&
    typeof v.pid === "number" &&
    typeof v.port === "number" &&
    typeof v.endpoint === "string" &&
    typeof v.thread === "string" &&
    Number.isInteger(v.pid) &&
    v.pid > 0 &&
    Number.isInteger(v.port) &&
    v.port > 0 &&
    v.port < 65_536 &&
    typeof v.token === "string" &&
    v.token.length >= 32
  );
};

const safeReaddir = (path: string): string[] => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};

/** Every worker registry under the data dir (running or left behind by a crash). */
export const listT3Workers = (dataDir: string): T3WorkerEntry[] => {
  const root = nodePath.join(dataDir, "t3-code");
  if (!existsSync(root)) {
    return [];
  }
  const entries: T3WorkerEntry[] = [];
  for (const endpoint of safeReaddir(root)) {
    const threads = nodePath.join(root, endpoint, "threads");
    for (const thread of safeReaddir(threads)) {
      const directory = nodePath.join(threads, thread);
      try {
        const value: unknown = JSON.parse(
          readFileSync(nodePath.join(directory, "daemon.json"), "utf-8")
        );
        if (isEntry(value)) {
          entries.push({ ...value, directory });
        }
      } catch {
        /* No registry: no worker listening there. */
      }
    }
  }
  return entries;
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isRecord(error) && error.code === "EPERM";
  }
};

const workerAnswers = async (entry: T3WorkerEntry): Promise<boolean> => {
  try {
    const response = await fetch(`http://127.0.0.1:${entry.port}/health`, {
      headers: { authorization: `Bearer ${entry.token}` },
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      return false;
    }
    const body = requireRecord(await response.json());
    return (
      body.pid === entry.pid &&
      body.endpoint === entry.endpoint &&
      body.thread === entry.thread
    );
  } catch {
    return false;
  }
};

export interface T3WorkerStop {
  entry: T3WorkerEntry;
  state: "stopped" | "not_running" | "still_running";
}

/** Stop the running workers (optionally only one endpoint's). Reviews stay open. */
export const stopT3Workers = async (
  dataDir: string,
  endpoint?: string
): Promise<T3WorkerStop[]> => {
  const results: T3WorkerStop[] = [];
  for await (const entry of sequential(listT3Workers(dataDir))) {
    if (endpoint !== undefined && entry.endpoint !== endpoint) {
      continue;
    }
    if (!(await workerAnswers(entry))) {
      results.push({ entry, state: "not_running" });
      continue;
    }
    try {
      await fetch(`http://127.0.0.1:${entry.port}/stop`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${entry.token}`,
          "content-type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      /* It may close the connection while it exits. */
    }
    const deadline = Date.now() + 5000;
    for await (const _step of attempts()) {
      if (!(alive(entry.pid) && Date.now() < deadline)) {
        break;
      }
      await fromCallback((resolve) => {
        setTimeout(resolve, 50);
      });
    }
    results.push({
      entry,
      state:
        alive(entry.pid) && (await workerAnswers(entry))
          ? "still_running"
          : "stopped",
    });
  }
  return results;
};

/** What `stopT3Workers` would stop, for a dry run. */
export const runningT3Workers = async (
  dataDir: string
): Promise<T3WorkerEntry[]> => {
  const running: T3WorkerEntry[] = [];
  await inOrder(listT3Workers(dataDir), async (entry) => {
    if (await workerAnswers(entry)) {
      running.push(entry);
    }
  });
  return running;
};
