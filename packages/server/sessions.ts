import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  existsSync,
} from "node:fs";
/**
 * Session Registry
 *
 * Tracks active Plannotator server sessions in ~/.plannotator/sessions/
 * so users can discover and reopen closed browser tabs.
 */
import nodePath from "node:path";

import { isRecord } from "@plannotator/core/project";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";

const { join } = nodePath;

export interface SessionInfo {
  pid: number;
  port: number;
  url: string;
  mode: "plan" | "review" | "annotate" | "archive" | "goal-setup";
  project: string;
  startedAt: string;
  label: string;
  /** The agent session that started this one, when the host tagged it (`claude-code:<session id>`). */
  hostSession?: string;
  /** The `pn-` id the host gave this review (`PLANNOTATOR_HOST_REVIEW_ID`), when a host started it. */
  reviewId?: string;
  /** What the session is of, in full: an absolute path, URL, PR URL or reviewed directory (a bundle's files joined with ", "). */
  target?: string;
}

const getSessionsDir = (): string => {
  const dir = join(getPlannotatorDataDir(), "sessions");
  mkdirSync(dir, { recursive: true });
  return dir;
};

const sessionPath = (pid: number): string =>
  join(getSessionsDir(), `${pid}.json`);

/**
 * Check if a process is still alive.
 */
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Register the current server session. Best-effort: the registry only powers
 * `plannotator sessions` discovery, so an unwritable data dir (read-only
 * mount, disk full) must never take the server down with it.
 */
export const registerSession = (info: SessionInfo): void => {
  try {
    writeFileSync(
      sessionPath(info.pid),
      JSON.stringify(info, null, 2),
      "utf-8"
    );
  } catch {
    // Session discovery is unavailable; the session itself is unaffected.
  }
};

/**
 * Unregister the current process's session. No-op if not found.
 */
export const unregisterSession = (pid: number = process.pid): void => {
  try {
    const filePath = sessionPath(pid);
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
  } catch {
    // Ignore delete failures (including an unwritable sessions dir).
  }
};

/**
 * List all active sessions. Automatically removes stale entries.
 */
export const listSessions = (): SessionInfo[] => {
  const active: SessionInfo[] = [];

  let entries: string[];
  let dir: string;
  try {
    dir = getSessionsDir();
    entries = readdirSync(dir);
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.endsWith(".json")) {
      continue;
    }

    const filePath = join(dir, entry);
    try {
      const data: unknown = JSON.parse(readFileSync(filePath, "utf-8"));
      if (!isSession(data)) {
        continue;
      }

      if (isAlive(data.pid)) {
        active.push(data);
      } else {
        // Stale session — clean up
        try {
          unlinkSync(filePath);
        } catch {
          /* Nothing to do. */
        }
      }
    } catch {
      // Corrupt file — remove it
      try {
        unlinkSync(filePath);
      } catch {
        /* Nothing to do. */
      }
    }
  }

  // Sort by most recent first
  return active.toSorted(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );
};
const isSession = (value: unknown): value is SessionInfo =>
  isRecord(value) &&
  typeof value.pid === "number" &&
  typeof value.port === "number" &&
  ["plan", "review", "archive", "annotate", "goal-setup"].some(
    (mode) => mode === value.mode
  ) &&
  [value.project, value.url, value.startedAt, value.label].every(
    (field) => typeof field === "string"
  ) &&
  [value.target, value.hostSession, value.reviewId].every(
    (field) => field === undefined || typeof field === "string"
  );
