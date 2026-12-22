import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { attempts } from "./generated/ai/types.ts";
import { openFileInApp } from "./server/open-in-apps.ts";
import { leadingInteger, required } from "./values.ts";

// Launch semantics for the Pi mirror of POST /api/open-in: the launcher must
// be a concurrent side concern of the review session, mirroring the Bun
// runtime (packages/server/open-in.test.ts). Each test shims the per-platform
// launcher command (mac: `open`, linux: the catalog's `code` bin) onto PATH
// and drives the real openFileInApp. Skipped on Windows (no sh shims).

const tempDirs: string[] = [];
const makeDir = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-open-in-launch-"));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
  }
});

const launcherShimName = process.platform === "darwin" ? "open" : "code";
const launchTest = process.platform === "win32" ? test.skip : test;

/** Write the executable launcher shim into `dir`. */
const writeShim = (dir: string, script: string): void => {
  const shim = path.join(dir, launcherShimName);
  writeFileSync(shim, script);
  chmodSync(shim, 0o755);
};

const pgidOf = (pid: number): number => {
  const out = spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], {
    encoding: "utf-8",
  });
  return required(leadingInteger(out.stdout.trim()));
};

const sleep = async (ms: number): Promise<void> => {
  await delay(ms);
};

const waitForPidFile = async (
  pidFile: string,
  timeoutMs = 5000
): Promise<number> => {
  const start = Date.now();
  for await (const _attempt of attempts(() => Date.now() - start < timeoutMs)) {
    try {
      const text = readFileSync(pidFile, "utf-8").trim();
      if (text) {
        return required(leadingInteger(text));
      }
    } catch {
      /* not written yet */
    }
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${pidFile}`);
};

describe("openFileInApp launch semantics (Pi mirror)", () => {
  launchTest(
    "a lingering launcher returns ok within the grace and runs detached from the server's process group",
    async () => {
      const shimDir = makeDir();
      const pidFile = path.join(shimDir, "child.pid");
      writeShim(shimDir, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`);
      const target = path.join(makeDir(), "file.txt");
      writeFileSync(target, "x");

      const oldPath = process.env.PATH;
      process.env.PATH = `${shimDir}${path.delimiter}${oldPath ?? ""}`;
      let childPid: number | null = null;
      try {
        const started = Date.now();
        const result = await openFileInApp(target, "vscode");
        const elapsed = Date.now() - started;

        // Regression guard: the request must not be held until the launcher
        // exits (30s here). It resolves ok at the grace deadline instead.
        expect(result.ok).toBe(true);
        expect(elapsed).toBeLessThan(8000);

        childPid = await waitForPidFile(pidFile);
        // The launcher is still running after we answered ok...
        expect(() => process.kill(required(childPid), 0)).not.toThrow();
        // ...and in its OWN process group, so a signal aimed at this
        // process's group cannot take a cold-started editor down with it.
        expect(pgidOf(childPid)).not.toBe(pgidOf(process.pid));
      } finally {
        process.env.PATH = oldPath;
        if (childPid !== null) {
          try {
            process.kill(childPid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
      }
    },
    15_000
  );

  launchTest(
    "an instantly failing launcher still reports the friendly exit + stderr error",
    async () => {
      const shimDir = makeDir();
      writeShim(
        shimDir,
        `#!/bin/sh\necho "Unable to find application named 'ShimTarget'" >&2\nexit 1\n`
      );
      const target = path.join(makeDir(), "file.txt");
      writeFileSync(target, "x");

      const oldPath = process.env.PATH;
      process.env.PATH = `${shimDir}${path.delimiter}${oldPath ?? ""}`;
      try {
        const result = await openFileInApp(target, "vscode");
        expect(result.ok).toBe(false);
        if (!result.ok) {
          // Same failure shape as the Bun runtime: exit code + stderr.
          expect(result.error).toContain("Failed to open");
          expect(result.error).toContain("exit 1");
          expect(result.error).toContain(
            "Unable to find application named 'ShimTarget'"
          );
        }
      } finally {
        process.env.PATH = oldPath;
      }
    },
    15_000
  );

  launchTest(
    "a chatty launcher (>128KB stderr, then lingers) cannot deadlock the request",
    async () => {
      const shimDir = makeDir();
      const pidFile = path.join(shimDir, "child.pid");
      // Writes far more stderr than a pipe buffer holds, THEN records its pid
      // and lingers. Without a concurrent drain the shim blocks on the full
      // pipe and never reaches sleep, and the request never returns.
      writeShim(
        shimDir,
        `#!/bin/sh\nhead -c 200000 /dev/zero | tr '\\0' e >&2\necho $$ > "${pidFile}"\nexec sleep 30\n`
      );
      const target = path.join(makeDir(), "file.txt");
      writeFileSync(target, "x");

      const oldPath = process.env.PATH;
      process.env.PATH = `${shimDir}${path.delimiter}${oldPath ?? ""}`;
      let childPid: number | null = null;
      try {
        const started = Date.now();
        const result = await openFileInApp(target, "vscode");
        const elapsed = Date.now() - started;
        expect(result.ok).toBe(true);
        expect(elapsed).toBeLessThan(8000);
        childPid = await waitForPidFile(pidFile);
      } finally {
        process.env.PATH = oldPath;
        if (childPid !== null) {
          try {
            process.kill(childPid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
      }
    },
    15_000
  );
});
