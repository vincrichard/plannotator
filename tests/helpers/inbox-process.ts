/**
 * Signalling an Inbox from a test, only once it is proven to be the Inbox that
 * test started. Every test and spec that stops, kills, pauses or resumes an
 * Inbox goes through here; `tests/never-touch-the-real-inbox.test.ts` fails on
 * a raw `process.kill(<registry pid>, <signal>)` anywhere else.
 *
 * A pid read from an `inbox/inbox.json` proves nothing: the file can outlive
 * its Inbox, the pid can be reused, and a test that read the wrong folder (or
 * ran without its data-dir sandbox) would name the person's own Inbox. So an
 * entry `{ pid, port, serverSession }` is proven for `root` when:
 *
 *  - `root` is a scratch folder (inside the OS temp dir or the test sandbox;
 *    never the person's data dir, default or relocated);
 *  - the process is alive and its command line runs the Inbox
 *    (`.../plannotator inbox ...` or `... index.ts inbox ...`, never
 *    `inbox mcp`);
 *  - `GET http://127.0.0.1:<port>/api/inbox/health` answers that entry's pid
 *    AND serverSession, or nothing answers on the port (stopped with SIGSTOP,
 *    still starting, or shutting down); and
 *  - its working directory is inside `root` (a detached Inbox runs in
 *    `<data dir>/inbox`). This must be readable when nothing answers; when
 *    health answered it is checked whenever `/proc` or `lsof` can read it.
 *
 * Anything else (a reused pid, another Inbox, the person's own) is never
 * signalled. Node-safe (no Bun APIs): the Playwright specs use it too.
 */
import "../setup/sandbox-data-dir";
import { spawnSync } from "node:child_process";
import { readFileSync, readlinkSync, realpathSync } from "node:fs";
import nodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { inOrder, stepsWhile } from "./in-order";
import { isScratchDataDir } from "./real-data-dir";
import { errorCode, hasText, isRecord, required } from "./values";

const { join, resolve, sep } = nodePath;

/** What an Inbox wrote about itself: enough to recognise it again. */
export interface InboxEntry {
  pid: number;
  port: number;
  serverSession: string;
}

/** The entry an `inbox.json` holds, or null when it is missing or malformed. */
export const readInboxEntry = (file: string): InboxEntry | null => {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf-8"));
    if (!isRecord(value)) {
      return null;
    }
    const { pid, port, serverSession } = value;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1) {
      return null;
    }
    if (typeof port !== "number" || typeof serverSession !== "string") {
      return null;
    }
    return { pid, port, serverSession };
  } catch {
    return null;
  }
};

/** The entry in `<dataDir>/inbox/inbox.json`. Refuses the real data directory outright. */
export const inboxEntryOf = (dataDir: string): InboxEntry | null => {
  if (!isScratchDataDir(dataDir)) {
    throw new Error(
      `refusing to read ${dataDir}: not a scratch data dir (it may be a real Inbox)`
    );
  }
  return readInboxEntry(join(dataDir, "inbox", "inbox.json"));
};

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
};

/** The command line runs the Inbox server, never `inbox mcp`. */
const runsInbox = (pid: number): boolean => {
  const args =
    spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf-8" })
      .stdout ?? "";
  return (
    /(?:^|[\s/])(?:plannotator|index\.ts) inbox(?:\s|$)/u.test(args) &&
    !/ inbox mcp(?:\s|$)/u.test(args)
  );
};

/** What the port says: the Inbox's own health answer, nothing (refused or no answer), or something else. */
const health = async (
  port: number
): Promise<{ pid: number; serverSession: string } | "nothing" | "other"> => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/health`, {
      signal: AbortSignal.timeout(2000),
    });
    const body: unknown = await response.json();
    return isRecord(body) &&
      typeof body.pid === "number" &&
      typeof body.serverSession === "string"
      ? { pid: body.pid, serverSession: body.serverSession }
      : "other";
  } catch (error) {
    // A refused connection or a timeout is "nothing answers"; a page that is not JSON is someone else.
    return error instanceof SyntaxError ? "other" : "nothing";
  }
};

/** The process's working directory: /proc on Linux, `lsof` elsewhere; null when neither says. */
const cwdOf = (pid: number): string | null => {
  try {
    return readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/u, "");
  } catch {
    // Not Linux, or gone.
  }
  const out =
    spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      encoding: "utf-8",
    }).stdout ?? "";
  const line = out.split("\n").find((l) => l.startsWith("n"));
  return hasText(line) ? line.slice(1).replace(/ \(deleted\)$/u, "") : null;
};

const realOrResolved = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

const inside = (path: string, root: string) =>
  path === root || path.startsWith(`${root}${sep}`);

/** This entry's process is the Inbox the scratch folder `root` started (see the header). */
export const provenInbox = async (
  entry: InboxEntry,
  root: string
): Promise<boolean> => {
  // The test's own folder: a scratch folder, never the person's data dir or a folder holding it.
  if (!isScratchDataDir(root)) {
    return false;
  }
  if (
    entry.pid === process.pid ||
    !isAlive(entry.pid) ||
    !runsInbox(entry.pid)
  ) {
    return false;
  }
  const answer = await health(entry.port);
  if (answer === "other") {
    return false;
  }
  if (
    answer !== "nothing" &&
    (answer.pid !== entry.pid || answer.serverSession !== entry.serverSession)
  ) {
    return false;
  }
  // Its working directory, whenever it can be read, must be inside the test's folder; with nothing
  // answering on the port it is the only evidence left, so it must be readable then.
  const cwd = cwdOf(entry.pid);
  if (cwd === null) {
    return answer !== "nothing";
  }
  const realRoot = realOrResolved(root);
  return inside(cwd, realRoot) || inside(realOrResolved(cwd), realRoot);
};

/**
 * Send `signal` to the entry's Inbox when it is proven for `root`. Returns
 * whether it was sent; a process that is already gone, or cannot be proven,
 * is left alone.
 */
export const signalProvenInbox = async (
  entry: InboxEntry | null,
  root: string,
  signal: NodeJS.Signals
): Promise<boolean> => {
  if (!entry || !(await provenInbox(entry, root))) {
    return false;
  }
  try {
    process.kill(entry.pid, signal);
    return true;
  } catch {
    return false;
  }
};

/** Like `signalProvenInbox`, but a test that means to signal its own Inbox fails when it cannot. */
export const mustSignalInbox = async (
  entry: InboxEntry | null,
  root: string,
  signal: NodeJS.Signals
): Promise<InboxEntry> => {
  if (!entry) {
    throw new Error(`no Inbox entry to ${signal}`);
  }
  if (!(await signalProvenInbox(entry, root, signal))) {
    throw new Error(
      `pid ${entry.pid} is not provably the Inbox started under ${root}; not sending ${signal}`
    );
  }
  return entry;
};

export const waitGone = async (
  pids: number[],
  ms: number
): Promise<number[]> => {
  const deadline = Date.now() + ms;
  let left = pids.filter(isAlive);
  for await (const _step of stepsWhile(
    () => left.length > 0 && Date.now() < deadline
  )) {
    await sleep(100);
    left = left.filter(isAlive);
  }
  return left;
};

/**
 * Stop every proven Inbox among `targets`: SIGTERM (the clean stop takes a
 * tailnet mapping down), then SIGKILL what is still the same proven process
 * after `graceMs`. Signal `SIGKILL` straight away with `{ signal: "SIGKILL" }`.
 */
export const stopProvenInboxes = async (
  targets: readonly { entry: InboxEntry; root: string }[],
  options: { graceMs?: number; signal?: "SIGTERM" | "SIGKILL" } = {}
): Promise<void> => {
  const proven = new Map<number, { entry: InboxEntry; root: string }>();
  for await (const target of inOrder(targets)) {
    if (
      !proven.has(target.entry.pid) &&
      (await provenInbox(target.entry, target.root))
    ) {
      proven.set(target.entry.pid, target);
    }
  }
  const pids = [...proven.keys()];
  const first = options.signal ?? "SIGTERM";
  for (const pid of pids) {
    try {
      process.kill(pid, first);
    } catch {
      // Already gone.
    }
  }
  if (first === "SIGTERM") {
    for await (const pid of inOrder(
      await waitGone(pids, options.graceMs ?? 5000)
    )) {
      // Proven again, so a pid reused meanwhile is never killed.
      const { entry, root } = required(proven.get(pid));
      if (!(await provenInbox(entry, root))) {
        continue;
      }
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
    }
  }
  await waitGone(pids, 2000);
};
