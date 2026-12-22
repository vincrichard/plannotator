/**
 * Caller-pinned review open state (--base / --diff-type) — dual-runtime
 * (Bun + Pi) server flow.
 *
 * Guards:
 *  1. `initialBase` + `initialBaseExplicit` seed the session verbatim — the
 *     server must serve and echo the caller's base, not the detected default.
 *  2. The startup base upgrade must NOT rewrite an explicitly-pinned local
 *     default name to origin/* (the exact regression the explicit bit exists
 *     to prevent), while an unpinned forwarded local name keeps upgrading
 *     (Pi's documented forward-and-let-it-upgrade behavior).
 *  3. `resolveReviewBase` canonicalization stays off for the session, so an
 *     unrelated switch echoing the pinned bare name does not revert it.
 *  4. `openStatePinned` rides /api/diff only when the caller set it — absent
 *     otherwise, so the client guards stay unreachable for ordinary sessions.
 *  5. A pinned session writes nothing to config.json (the maintainer's
 *     no-persistence constraint).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { fromCallback, attempts } from "@plannotator/ai/types";
import { z } from "zod";

import { startReviewServer as startPiReviewServer } from "../../apps/pi-extension/server";
import { startReviewServer as startBunReviewServer } from "./review";
import { fields } from "./test-values";
import { getVcsContext, runVcsDiff } from "./vcs";

const { join } = nodePath;

const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;
const originalPort = process.env.PLANNOTATOR_PORT;
const tempDirs: string[] = [];

const RUNTIMES = [
  ["Bun", startBunReviewServer],
  ["Pi", startPiReviewServer],
] as const;

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const git = (cwd: string, args: string[]): void => {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  }
};

const initRepo = (): string => {
  const repoDir = makeTempDir("plannotator-open-state-repo-");
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["branch", "-M", "main"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "Test"]);
  writeFileSync(join(repoDir, "README.md"), "# repo\n");
  git(repoDir, ["add", "README.md"]);
  git(repoDir, ["commit", "-q", "-m", "initial"]);
  return repoDir;
};

/** A repo whose detected remote default resolves to origin/main via a local bare origin. */
const initRepoWithOrigin = (): string => {
  const repoDir = initRepo();
  const bareDir = makeTempDir("plannotator-open-state-origin-");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", bareDir], {
    encoding: "utf-8",
  });
  git(repoDir, ["remote", "add", "origin", bareDir]);
  git(repoDir, ["push", "-q", "-u", "origin", "main"]);
  // A feature branch with an extra commit so branch-vs-main has content and
  // "main" vs "origin/main" are both meaningful names.
  git(repoDir, ["checkout", "-q", "-b", "feature/x"]);
  writeFileSync(join(repoDir, "feature.txt"), "feature\n");
  git(repoDir, ["add", "feature.txt"]);
  git(repoDir, ["commit", "-q", "-m", "feature"]);
  return repoDir;
};

const reservePort = async (): Promise<number> => {
  const server = createServer();
  await fromCallback((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await fromCallback((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
};

const preparePiPort = async (runtime: "Bun" | "Pi"): Promise<void> => {
  if (runtime === "Pi") {
    process.env.PLANNOTATOR_PORT = String(await reservePort());
  }
};

const finishSession = async (server: {
  url: string;
  waitForDecision: () => Promise<unknown>;
}): Promise<void> => {
  await fetch(`${server.url}/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      approved: false,
      feedback: "done",
      annotations: [],
    }),
  });
  await server.waitForDecision();
};

const fetchDiff = async (url: string) =>
  z
    .looseObject({
      base: z.string().optional(),
      openStatePinned: z.boolean().optional(),
      gitContext: z.looseObject({ defaultBranch: z.string() }).optional(),
    })
    .parse(
      await fetch(`${url}/api/diff`).then(async (r) => fields(await r.json()))
    );

const waitForBase = async (
  url: string,
  predicate: (base: string | undefined) => boolean,
  timeoutMs: number
): Promise<string | undefined> => {
  const deadline = Date.now() + timeoutMs;
  let base: string | undefined;
  for await (const _ of attempts(() => Date.now() < deadline)) {
    const result2 = await fetchDiff(url);
    ({ base } = result2);
    if (predicate(base)) {
      return base;
    }
    await Bun.sleep(100);
  }
  return base;
};

afterEach(() => {
  if (originalDataDir === undefined) {
    delete process.env.PLANNOTATOR_DATA_DIR;
  } else {
    process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
  }
  if (originalPort === undefined) {
    delete process.env.PLANNOTATOR_PORT;
  } else {
    process.env.PLANNOTATOR_PORT = originalPort;
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("caller-pinned review open state", () => {
  for (const [runtime, startServer] of RUNTIMES) {
    test(`${runtime}: initialBase + explicit is served verbatim over the detected default`, async () => {
      // Failure caught: the server ignoring the caller's base and serving the
      // patch under the detected default — a mixed-base review.
      process.env.PLANNOTATOR_DATA_DIR = makeTempDir(
        "plannotator-open-state-data-"
      );
      await preparePiPort(runtime);
      const repoDir = initRepo();
      git(repoDir, ["checkout", "-q", "-b", "develop"]);
      writeFileSync(join(repoDir, "develop.txt"), "develop\n");
      git(repoDir, ["add", "develop.txt"]);
      git(repoDir, ["commit", "-q", "-m", "develop"]);
      git(repoDir, ["checkout", "-q", "-b", "feature/x"]);

      const gitContext = await getVcsContext(repoDir, "git");
      expect(gitContext.defaultBranch).toBe("main");
      const diff = await runVcsDiff("branch", "develop", repoDir);

      const server = await startServer({
        rawPatch: diff.patch,
        gitRef: diff.label,
        ...(diff.error === undefined ? {} : { error: diff.error }),
        diffType: "branch",
        gitContext,
        initialBase: "develop",
        initialBaseExplicit: true,
        openStatePinned: true,
        origin: runtime === "Pi" ? "pi" : "claude-code",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });
      try {
        const payload = await fetchDiff(server.url);
        expect(payload.base).toBe("develop");
        expect(payload.gitContext?.defaultBranch).toBe("main");
        expect(payload.openStatePinned).toBe(true);
        await finishSession(server);
      } finally {
        server.stop();
      }
    }, 15_000);

    test(`${runtime}: startup upgrade honors the explicit bit and canonicalization stays off`, async () => {
      // Failure caught: `--base main` on a repo with origin/main silently
      // rewritten to origin/main after the patch was computed against local
      // main (review.ts startup upgrade), and resolveReviewBase reverting the
      // pinned name on the first unrelated non-explicit switch echo.
      process.env.PLANNOTATOR_DATA_DIR = makeTempDir(
        "plannotator-open-state-data-"
      );
      await preparePiPort(runtime);
      const repoDir = initRepoWithOrigin();
      const gitContext = await getVcsContext(repoDir, "git");
      const diff = await runVcsDiff("branch", "main", repoDir);

      const server = await startServer({
        rawPatch: diff.patch,
        gitRef: diff.label,
        ...(diff.error === undefined ? {} : { error: diff.error }),
        diffType: "branch",
        gitContext,
        initialBase: "main",
        initialBaseExplicit: true,
        openStatePinned: true,
        origin: runtime === "Pi" ? "pi" : "claude-code",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });
      try {
        // Give the startup probe ample time to have fired (the unpinned
        // control test below proves it fires well inside this window).
        await Bun.sleep(1500);
        const result3 = await fetchDiff(server.url);
        expect(result3.base).toBe("main");

        // A non-explicit switch echoing the pinned bare name (a diff-type or
        // whitespace toggle re-sends the current base without explicitBase)
        // must not be canonicalized back to origin/main.
        const switched = z.looseObject({ base: z.string().optional() }).parse(
          await fetch(`${server.url}/api/diff/switch`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ diffType: "branch", base: "main" }),
          }).then(async (r) => fields(await r.json()))
        );
        expect(switched.base).toBe("main");
        await finishSession(server);
      } finally {
        server.stop();
      }
    }, 20_000);

    test(`${runtime}: without the explicit bit a forwarded local name still upgrades`, async () => {
      // Failure caught: the new option accidentally changing Pi's documented
      // forward-the-local-name-and-let-it-upgrade behavior. Also the control
      // proving the probe fires inside the pinned test's wait window.
      process.env.PLANNOTATOR_DATA_DIR = makeTempDir(
        "plannotator-open-state-data-"
      );
      await preparePiPort(runtime);
      const repoDir = initRepoWithOrigin();
      const gitContext = await getVcsContext(repoDir, "git");
      const diff = await runVcsDiff("branch", "main", repoDir);

      const server = await startServer({
        rawPatch: diff.patch,
        gitRef: diff.label,
        ...(diff.error === undefined ? {} : { error: diff.error }),
        diffType: "branch",
        gitContext,
        initialBase: "main",
        origin: runtime === "Pi" ? "pi" : "claude-code",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });
      try {
        const base = await waitForBase(
          server.url,
          (b) => b === "origin/main",
          10_000
        );
        expect(base).toBe("origin/main");
        await finishSession(server);
      } finally {
        server.stop();
      }
    }, 20_000);

    test(`${runtime}: openStatePinned is absent for ordinary sessions`, async () => {
      // Failure caught: pinning every session, which would disable the
      // first-run dialog and the panel-pair self-heal for everyone.
      process.env.PLANNOTATOR_DATA_DIR = makeTempDir(
        "plannotator-open-state-data-"
      );
      await preparePiPort(runtime);
      const repoDir = initRepo();
      const gitContext = await getVcsContext(repoDir, "git");
      const diff = await runVcsDiff("uncommitted", "main", repoDir);

      const server = await startServer({
        rawPatch: diff.patch,
        gitRef: diff.label,
        ...(diff.error === undefined ? {} : { error: diff.error }),
        diffType: "uncommitted",
        gitContext,
        origin: runtime === "Pi" ? "pi" : "claude-code",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });
      try {
        const payload = await fetchDiff(server.url);
        expect(payload.openStatePinned).toBeUndefined();
        await finishSession(server);
      } finally {
        server.stop();
      }
    }, 15_000);

    test(`${runtime}: a pinned session leaves config.json byte-identical`, async () => {
      // Failure caught: someone "helpfully" persisting the flag as
      // diffOptions.defaultDiffType — the maintainer's stated constraint.
      const dataDir = makeTempDir("plannotator-open-state-data-");
      process.env.PLANNOTATOR_DATA_DIR = dataDir;
      await preparePiPort(runtime);
      const configPath = join(dataDir, "config.json");
      mkdirSync(dataDir, { recursive: true });
      const configBytes = JSON.stringify({ displayName: "Reviewer" }, null, 2);
      writeFileSync(configPath, configBytes);

      const repoDir = initRepoWithOrigin();
      const gitContext = await getVcsContext(repoDir, "git");
      const diff = await runVcsDiff("merge-base", "main", repoDir);

      const server = await startServer({
        rawPatch: diff.patch,
        gitRef: diff.label,
        ...(diff.error === undefined ? {} : { error: diff.error }),
        diffType: "merge-base",
        gitContext,
        initialBase: "main",
        initialBaseExplicit: true,
        openStatePinned: true,
        origin: runtime === "Pi" ? "pi" : "claude-code",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });
      try {
        await Bun.sleep(500);
        await finishSession(server);
      } finally {
        server.stop();
      }
      expect(readFileSync(configPath, "utf-8")).toBe(configBytes);
    }, 15_000);
  }
});
