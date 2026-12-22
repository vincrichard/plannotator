import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  inOrder,
  fromCallback,
  attempts,
  requireRecord,
  records,
} from "./generated/ai/types.ts";
import { warmFileListCache } from "./generated/resolve-file.ts";
import { parseReviewArgs } from "./generated/review-args.ts";
import { WorkspaceReviewSession } from "./generated/review-workspace.ts";
import {
  canStageFiles,
  getGitContext,
  getVcsContext,
  getVcsDiffFingerprint,
  getVcsFileContentsForDiff,
  prepareLocalReviewDiff,
  runGitDiff,
  runVcsDiff,
  stageFile,
  startAnnotateServer,
  startPlanReviewServer,
  startReviewServer,
  unstageFile,
} from "./server.ts";
import {
  requireList,
  jsonRecord,
  fetchRecord,
  at,
  pluck,
  requireText,
} from "./test-support.ts";
import { hasText, required } from "./values.ts";

const tempDirs: string[] = [];
const originalCwd = process.cwd();
const originalHome = process.env.HOME;
const originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
const originalPort = process.env.PLANNOTATOR_PORT;
const originalSemPath = process.env.PLANNOTATOR_SEM_PATH;
const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;
const originalFileBrowserLimit = process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES;
const originalPath = process.env.PATH;

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const linkDirectory = (target: string, linkPath: string): void => {
  symlinkSync(
    target,
    linkPath,
    process.platform === "win32" ? "junction" : "dir"
  );
};

const writeTempFile = (
  root: string,
  relativePath: string,
  content = "x"
): string => {
  const full = path.join(root, relativePath);
  mkdirSync(path.join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf-8");
  return full;
};

const flattenTree = (nodes: unknown): string[] => {
  const paths: string[] = [];
  for (const node of records(nodes)) {
    if (node.type === "file") {
      paths.push(requireText(node.path));
    } else {
      paths.push(...flattenTree(node.children));
    }
  }
  return paths;
};

const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env });

const git = (cwd: string, args: string[]): string => {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf-8",
    env: childEnv(),
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  }
  return result.stdout.trim();
};

const hasJj = (): boolean =>
  spawnSync("jj", ["--version"], { encoding: "utf-8", env: childEnv() })
    .status === 0;

const jj = (cwd: string, args: string[]): string => {
  const result = spawnSync("jj", ["-R", cwd, ...args], {
    encoding: "utf-8",
    env: childEnv(),
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || `jj ${args.join(" ")} failed`);
  }
  return result.stdout.trim();
};

const initRepo = (): string => {
  const repoDir = makeTempDir("plannotator-pi-review-");
  git(repoDir, ["init"]);
  git(repoDir, ["branch", "-M", "main"]);
  git(repoDir, ["config", "user.email", "pi-review@example.com"]);
  git(repoDir, ["config", "user.name", "Pi Review"]);

  writeFileSync(path.join(repoDir, "tracked.txt"), "before\n", "utf-8");
  git(repoDir, ["add", "tracked.txt"]);
  git(repoDir, ["commit", "-m", "initial"]);

  return repoDir;
};

const makeMockSem = (
  dir: string,
  options: {
    runCwdLogPath?: string;
    inputLogPath?: string;
  } = {}
): string => {
  const semPath = path.join(dir, "sem");
  writeFileSync(
    semPath,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `if [ "\${1:-}" = "--version" ]; then`,
      '  echo "sem 0.8.0"',
      "  exit 0",
      "fi",
      ...(hasText(options.runCwdLogPath)
        ? [`pwd >> ${JSON.stringify(options.runCwdLogPath)}`]
        : []),
      ...(hasText(options.inputLogPath)
        ? [`cat > ${JSON.stringify(options.inputLogPath)}`]
        : ["cat >/dev/null"]),
      "cat <<'JSON'",
      JSON.stringify({
        summary: {
          fileCount: 1,
          added: 1,
          modified: 0,
          deleted: 0,
          moved: 0,
          renamed: 0,
          reordered: 0,
          binary: 0,
          orphan: 0,
          total: 1,
        },
        changes: [
          {
            entityId: "src/app.ts::function::created",
            changeType: "added",
            entityType: "function",
            entityName: "created",
            filePath: "src/app.ts",
            startLine: 1,
            endLine: 3,
          },
        ],
        binaryChanges: [],
      }),
      "JSON",
      "",
    ].join("\n"),
    "utf-8"
  );
  chmodSync(semPath, 0o755);
  return semPath;
};

const makeBlockingSem = (
  dir: string
): {
  semPath: string;
  startedPath: string;
  releasePath: string;
} => {
  const semPath = path.join(dir, "sem-blocking");
  const startedPath = path.join(dir, "started");
  const releasePath = path.join(dir, "release");
  writeFileSync(
    semPath,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `if [ "\${1:-}" = "--version" ]; then`,
      `  : > ${JSON.stringify(startedPath)}`,
      `  while [ ! -f ${JSON.stringify(releasePath)} ]; do sleep 0.02; done`,
      '  echo "sem 0.8.0"',
      "  exit 0",
      "fi",
      "cat >/dev/null",
      "echo '{}'",
      "",
    ].join("\n"),
    "utf-8"
  );
  chmodSync(semPath, 0o755);
  return { semPath, startedPath, releasePath };
};

const waitForFile = async (filePath: string): Promise<void> => {
  for await (const _attempt of attempts((index) => index < 200)) {
    if (existsSync(filePath)) {
      return;
    }
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${filePath}`);
};

const initJjRepo = (): string => {
  const repoDir = initRepo();
  writeFileSync(path.join(repoDir, "spacey.ts"), "const x = 1;\n", "utf-8");
  git(repoDir, ["add", "spacey.ts"]);
  git(repoDir, ["commit", "-m", "add spacey file"]);

  const init = spawnSync("jj", ["git", "init", "--colocate", repoDir], {
    encoding: "utf-8",
    env: childEnv(),
  });
  if (init.status !== 0) {
    throw new Error(init.stderr || "jj git init --colocate failed");
  }
  jj(repoDir, ["config", "set", "--repo", "user.name", "Pi Review"]);
  jj(repoDir, [
    "config",
    "set",
    "--repo",
    "user.email",
    "pi-review@example.com",
  ]);

  writeFileSync(path.join(repoDir, "last.txt"), "last\n", "utf-8");
  jj(repoDir, ["commit", "-m", "add last change"]);

  writeFileSync(path.join(repoDir, "tracked.txt"), "after\n", "utf-8");
  writeFileSync(path.join(repoDir, "spacey.ts"), "const  x = 1;\n", "utf-8");

  return repoDir;
};

const reservePort = async (): Promise<number> =>
  await fromCallback((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Failed to reserve test port"));
        return;
      }

      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });

// Sandbox every test's data dir so a contributor's ~/.plannotator/config.json
// (e.g. reviewAnalysis.semanticDiff: false) can never change server behavior.
// The root bunfig preload does this too, but not when bun runs from this
// package directory (its own `bun test` script). Tests that need a specific
// dir still override it; afterEach restores the original value.
beforeEach(() => {
  process.env.PLANNOTATOR_DATA_DIR = makeTempDir("plannotator-pi-server-data-");
});

afterEach(() => {
  process.chdir(originalCwd);
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
  if (originalXdgConfigHome === undefined) {
    delete process.env.XDG_CONFIG_HOME;
  } else {
    process.env.XDG_CONFIG_HOME = originalXdgConfigHome;
  }
  if (originalPort === undefined) {
    delete process.env.PLANNOTATOR_PORT;
  } else {
    process.env.PLANNOTATOR_PORT = originalPort;
  }
  if (originalSemPath === undefined) {
    delete process.env.PLANNOTATOR_SEM_PATH;
  } else {
    process.env.PLANNOTATOR_SEM_PATH = originalSemPath;
  }
  if (originalDataDir === undefined) {
    delete process.env.PLANNOTATOR_DATA_DIR;
  } else {
    process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
  }
  if (originalFileBrowserLimit === undefined) {
    delete process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES;
  } else {
    process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES = originalFileBrowserLimit;
  }
  if (originalPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = originalPath;
  }

  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const observePiWarmState = async (
  projectRoot: string
): Promise<"ready" | "warm"> => {
  const warm = warmFileListCache(projectRoot, "code").then(
    () => "warm" as const
  );
  const ready = fromCallback<"ready">((resolve) => {
    queueMicrotask(() => {
      resolve("ready");
    });
  });
  return await Promise.race([warm, ready]);
};

const expectPiReadyBeforeWarm = async (
  start: () => Promise<{ url: string; stop: () => void }>
): Promise<void> => {
  const projectRoot = makeTempDir("plannotator-pi-startup-warm-");
  const dataRoot = makeTempDir("plannotator-pi-startup-data-");
  writeTempFile(projectRoot, "document.md", "# Test\n");
  writeTempFile(projectRoot, "source.ts", "export {};\n");
  process.chdir(projectRoot);
  process.env.PLANNOTATOR_DATA_DIR = dataRoot;
  process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES = "1";
  process.env.PLANNOTATOR_PORT = String(await reservePort());

  const server = await start();
  try {
    expect(await observePiWarmState(process.cwd())).toBe("ready");
    const response = await fetch(`${server.url}/api/plan`);
    expect(response.status).toBe(200);
  } finally {
    server.stop();
  }
};

describe("pi startup file-cache warm", () => {
  test("plan server binds before its cache warm can settle", async () => {
    await expectPiReadyBeforeWarm(
      async () =>
        await startPlanReviewServer({
          plan: "# Test plan",
          origin: "pi",
          htmlContent: "<!doctype html><html><body>plan</body></html>",
        })
    );
  });

  test("annotate server binds before its cache warm can settle", async () => {
    await expectPiReadyBeforeWarm(
      async () =>
        await startAnnotateServer({
          markdown: "# Test document",
          filePath: path.join(process.cwd(), "document.md"),
          htmlContent: "<!doctype html><html><body>annotate</body></html>",
          origin: "pi",
        })
    );
  });
});

describe("pi annotate approval notes", () => {
  test("returns the explicit approval-notes capability", async () => {
    for await (const approvalNotesSupported of inOrder([true, false])) {
      delete process.env.PLANNOTATOR_PORT;
      const server = await startAnnotateServer({
        markdown: "# Test",
        filePath: path.join(
          makeTempDir("plannotator-pi-approval-capability-"),
          "test.md"
        ),
        htmlContent: "<!doctype html><html><body>annotate</body></html>",
        origin: "pi",
        approvalNotesSupported,
      });

      try {
        const response = await fetch(`${server.url}/api/plan`);
        const plan = await jsonRecord(response);
        expect(plan.approvalNotesSupported).toBe(approvalNotesSupported);
      } finally {
        server.stop();
      }
    }
  });

  test("preserves feedback and annotations on approval", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-approval-notes-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
      approvalNotesSupported: true,
    });

    try {
      const response = await fetch(`${server.url}/api/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedback: "Keep the retry bounded.",
          annotations: [{ id: "a1" }],
          draftGeneration: 3,
        }),
      });
      expect(response.status).toBe(200);
      const decision = await server.waitForDecision();
      expect(decision).toEqual({
        approved: true,
        feedback: "Keep the retry bounded.",
        annotations: [{ id: "a1" }],
      });
    } finally {
      server.stop();
    }
  });

  // Pi resolves the anchor message from selectedMessageId/feedbackScope, so
  // approve-with-notes has to carry them exactly like /api/feedback does.
  test("forwards the message scope on approval", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-approval-scope-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
      approvalNotesSupported: true,
    });

    try {
      const response = await fetch(`${server.url}/api/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedback: "Scope this to the picked message.",
          annotations: [],
          selectedMessageId: "message-2",
          feedbackScope: "messages",
        }),
      });
      expect(response.status).toBe(200);
      expect(await server.waitForDecision()).toEqual({
        approved: true,
        feedback: "Scope this to the picked message.",
        annotations: [],
        selectedMessageId: "message-2",
        feedbackScope: "messages",
      });
    } finally {
      server.stop();
    }
  });

  test("keeps bodyless approval compatible", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-approval-bodyless-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
    });

    try {
      const response = await fetch(`${server.url}/api/approve`, {
        method: "POST",
      });
      expect(response.status).toBe(200);
      expect(await server.waitForDecision()).toEqual({
        approved: true,
        feedback: "",
        annotations: [],
      });
    } finally {
      server.stop();
    }
  });

  test("rejects malformed or wrong-type approval bodies without resolving", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-approval-invalid-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
    });

    try {
      const decision = server.waitForDecision();
      const malformed = await fetch(`${server.url}/api/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      });
      expect(malformed.status).toBe(400);
      expect(
        await Promise.race([
          decision.then(() => "resolved"),
          Bun.sleep(25).then(() => "pending"),
        ])
      ).toBe("pending");

      const wrongType = await fetch(`${server.url}/api/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: 42, annotations: [] }),
      });
      expect(wrongType.status).toBe(400);
      expect(
        await Promise.race([
          decision.then(() => "resolved"),
          Bun.sleep(25).then(() => "pending"),
        ])
      ).toBe("pending");

      await fetch(`${server.url}/api/approve`, { method: "POST" });
      expect(await decision).toEqual({
        approved: true,
        feedback: "",
        annotations: [],
      });
    } finally {
      server.stop();
    }
  });
});

/**
 * Connect to the client-lease SSE stream and wait for the ready comment.
 * Returns a `disconnect()` that aborts the underlying request — a plain
 * `reader.cancel()` only stops local reads and does not close the
 * connection the server observes, whereas aborting the fetch closes the
 * socket the way an abandoned browser tab actually would (triggering the
 * node:http response's "close" event).
 */
const connectClientLease = async (
  url: string
): Promise<{ disconnect: () => Promise<void> }> => {
  const controller = new AbortController();
  const response = await fetch(`${url}/api/annotate/client-lease`, {
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const reader = required(response.body).getReader();
  const first = await Promise.race([
    reader.read(),
    fromCallback<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error("Timed out waiting for ready comment"));
      }, 1000);
    }),
  ]);
  expect(first.done).toBe(false);
  return {
    disconnect: async () => {
      controller.abort();
      await reader.cancel().catch(() => {});
    },
  };
};

/** Track whether a promise has settled, without racing it against a timer. */
const trackSettled = <T>(promise: Promise<T>): (() => boolean) => {
  let done = false;
  const track = async (): Promise<void> => {
    await promise;
    done = true;
  };
  void track();
  return () => done;
};

describe("pi annotate client lease", () => {
  test("advertises the effective client-lease capability in /api/plan", async () => {
    for await (const clientLeaseSupported of inOrder([true, false])) {
      delete process.env.PLANNOTATOR_PORT;
      const server = await startAnnotateServer({
        markdown: "# Test",
        filePath: path.join(
          makeTempDir("plannotator-pi-client-lease-capability-"),
          "test.md"
        ),
        htmlContent: "<!doctype html><html><body>annotate</body></html>",
        origin: "pi",
        gate: true,
        approvalNotesSupported: true,
        clientLeaseSupported,
      });

      try {
        const response = await fetch(`${server.url}/api/plan`);
        const plan = await jsonRecord(response);
        if (clientLeaseSupported) {
          expect(plan.clientLease).toEqual({
            enabled: true,
            reconnectGraceMs: 30_000,
          });
        } else {
          expect(plan.clientLease).toEqual({ enabled: false });
        }
      } finally {
        server.stop();
      }
    }
  });

  test("returns 404 for the client-lease stream when the capability is disabled", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-client-lease-disabled-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
    });

    try {
      const response = await fetch(`${server.url}/api/annotate/client-lease`);
      expect(response.status).toBe(404);
    } finally {
      server.stop();
    }
  });

  test("resolves the decision as dismissed after the last client disconnects and the grace period elapses", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-client-lease-expiry-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
      gate: true,
      approvalNotesSupported: true,
      clientLeaseSupported: true,
      clientLeaseTestOverrides: { graceMs: 50 },
    });

    try {
      const decision = server.waitForDecision();
      const isSettled = trackSettled(decision);
      const client = await connectClientLease(server.url);

      // Still connected — no expiry.
      await Bun.sleep(20);
      expect(isSettled()).toBe(false);

      await client.disconnect();

      expect(await decision).toEqual({
        feedback: "",
        annotations: [],
        exit: true,
      });
    } finally {
      server.stop();
    }
  });

  test("a reconnect before the grace deadline cancels the pending expiry", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-client-lease-reconnect-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
      gate: true,
      approvalNotesSupported: true,
      clientLeaseSupported: true,
      clientLeaseTestOverrides: { graceMs: 80 },
    });

    try {
      const decision = server.waitForDecision();
      const isSettled = trackSettled(decision);

      const firstClient = await connectClientLease(server.url);
      await firstClient.disconnect();

      // Reconnect well before the 80ms grace deadline.
      await Bun.sleep(20);
      const secondClient = await connectClientLease(server.url);

      // Even past the original deadline, the reconnect cancelled the pending expiry.
      await Bun.sleep(100);
      expect(isSettled()).toBe(false);

      // A fresh disconnect starts its own full grace window.
      await secondClient.disconnect();
      expect(await decision).toEqual({
        feedback: "",
        annotations: [],
        exit: true,
      });
    } finally {
      server.stop();
    }
  });

  test("an explicit approval wins over a later client-lease expiry", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-client-lease-explicit-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
      gate: true,
      approvalNotesSupported: true,
      clientLeaseSupported: true,
      clientLeaseTestOverrides: { graceMs: 60 },
    });

    try {
      const client = await connectClientLease(server.url);

      const approve = await fetch(`${server.url}/api/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: "Looks good.", annotations: [] }),
      });
      expect(approve.status).toBe(200);
      expect(await server.waitForDecision()).toEqual({
        approved: true,
        feedback: "Looks good.",
        annotations: [],
      });

      // Disconnecting after the explicit decision must not overwrite it once
      // the grace period elapses — the approval already cancelled tracking.
      await client.disconnect();
      await Bun.sleep(120);
      expect(await server.waitForDecision()).toEqual({
        approved: true,
        feedback: "Looks good.",
        annotations: [],
      });
    } finally {
      server.stop();
    }
  });

  test("a decision arriving after the lease expired is rejected instead of reported as applied", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-client-lease-late-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
      gate: true,
      approvalNotesSupported: true,
      clientLeaseSupported: true,
      clientLeaseTestOverrides: { graceMs: 30 },
    });

    try {
      const client = await connectClientLease(server.url);
      await client.disconnect();
      expect(await server.waitForDecision()).toEqual({
        feedback: "",
        annotations: [],
        exit: true,
      });

      for await (const [route, init] of inOrder([
        [
          "/api/approve",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ feedback: "Looks good.", annotations: [] }),
          },
        ],
        [
          "/api/feedback",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              feedback: "Please change this.",
              annotations: [],
            }),
          },
        ],
        ["/api/exit", { method: "POST" }],
      ] as const)) {
        const response = await fetch(`${server.url}${route}`, init);
        expect(response.status).toBe(409);
      }

      expect(await server.waitForDecision()).toEqual({
        feedback: "",
        annotations: [],
        exit: true,
      });
    } finally {
      server.stop();
    }
  });

  test("stopping the server ends live lease streams", async () => {
    delete process.env.PLANNOTATOR_PORT;
    const server = await startAnnotateServer({
      markdown: "# Test",
      filePath: path.join(
        makeTempDir("plannotator-pi-client-lease-stop-"),
        "test.md"
      ),
      htmlContent: "<!doctype html><html><body>annotate</body></html>",
      origin: "pi",
      gate: true,
      approvalNotesSupported: true,
      clientLeaseSupported: true,
    });

    const response = await fetch(`${server.url}/api/annotate/client-lease`);
    expect(response.status).toBe(200);
    const reader = required(response.body).getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe(": ready\n\n");

    server.stop();

    const next = await reader.read();
    expect(next.done).toBe(true);
  });
});

describe("pi review server", () => {
  const testIfJj = hasJj() ? test : test.skip;
  const testIfUnix = process.platform === "win32" ? test.skip : test;
  const semanticRawPatch = [
    "diff --git a/src/app.ts b/src/app.ts",
    "new file mode 100644",
    "index 0000000..1111111",
    "--- /dev/null",
    "+++ b/src/app.ts",
    "@@ -0,0 +1,3 @@",
    "+export function created() {",
    "+  return true;",
    "+}",
    "",
  ].join("\n");

  testIfUnix(
    "parses and serves an explicitly forced GitButler review through Pi",
    async () => {
      expect(parseReviewArgs("--gitbutler")).toMatchObject({
        vcsType: "gitbutler",
      });

      const repoDir = initRepo();
      const mergeBase = git(repoDir, ["rev-parse", "HEAD"]);
      git(repoDir, ["checkout", "-b", "feature-a"]);
      writeFileSync(path.join(repoDir, "feature.txt"), "feature\n", "utf-8");
      git(repoDir, ["add", "feature.txt"]);
      git(repoDir, ["commit", "-m", "feature"]);
      const tip = git(repoDir, ["rev-parse", "HEAD"]);
      git(repoDir, ["checkout", "-b", "gitbutler/workspace"]);
      git(repoDir, [
        "config",
        "gitbutler.project.targetref",
        "refs/remotes/origin/main",
      ]);

      const binDir = makeTempDir("plannotator-pi-but-bin-");
      const butPath = path.join(binDir, "but");
      const status = JSON.stringify({
        uncommittedChanges: [],
        stacks: [
          {
            cliId: "i0",
            assignedChanges: [],
            branches: [
              {
                cliId: "g0",
                name: "feature-a",
                commits: [{ commitId: tip }],
                upstreamCommits: [],
              },
            ],
          },
        ],
        mergeBase: { commitId: mergeBase },
      });
      const statusPath = path.join(binDir, "status.json");
      writeFileSync(statusPath, status, "utf-8");
      writeFileSync(
        butPath,
        [
          "#!/bin/sh",
          `if [ "\${1:-}" = "--version" ]; then`,
          '  echo "but 0.21.0"',
          "  exit 0",
          "fi",
          `cat ${JSON.stringify(statusPath)}`,
          "",
        ].join("\n"),
        "utf-8"
      );
      chmodSync(butPath, 0o755);
      process.env.PATH = `${binDir}:${originalPath ?? ""}`;

      const prepared = await prepareLocalReviewDiff({
        cwd: repoDir,
        vcsType: "gitbutler",
        configuredDiffType: "since-base",
      });
      expect(prepared).toMatchObject({
        diffType: "gitbutler:workspace",
        base: mergeBase,
        gitContext: { vcsType: "gitbutler" },
      });
      expect(prepared.rawPatch).toContain(
        "diff --git a/feature.txt b/feature.txt"
      );

      process.env.PLANNOTATOR_PORT = String(await reservePort());
      const server = await startReviewServer({
        rawPatch: prepared.rawPatch,
        gitRef: prepared.gitRef,
        error: prepared.error,
        diffType: prepared.diffType,
        gitContext: prepared.gitContext,
        initialBase: prepared.base,
        initialFingerprint: prepared.fingerprint,
        origin: "pi",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });
      try {
        const initial = await fetchRecord(`${server.url}/api/diff`);
        expect(initial.diffType).toBe("gitbutler:workspace");
        expect(at(initial, "gitContext", "vcsType")).toBe("gitbutler");
        expect(pluck(at(initial, "gitContext", "diffOptions"), "id")).toContain(
          "gitbutler:branch:feature-a"
        );
        const nextResponse = await fetch(
          `${server.url}/api/editor-annotation`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filePath: "feature.txt",
              selectedText: "feature",
              lineStart: 1,
              lineEnd: 1,
            }),
          }
        );
        expect(nextResponse.status).toBe(200);

        const updatedStatus = requireRecord(JSON.parse(status));
        requireList(at(updatedStatus, "stacks", 0, "branches")).unshift({
          cliId: "h0",
          name: "empty-new-top",
          commits: [],
          upstreamCommits: [],
        });
        writeFileSync(statusPath, JSON.stringify(updatedStatus), "utf-8");
        await Bun.sleep(1050);

        const refreshedResponse = await fetch(`${server.url}/api/diff/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ diffType: "gitbutler:workspace" }),
        });
        expect(refreshedResponse.status).toBe(200);
        const refreshed = await jsonRecord(refreshedResponse);
        expect(refreshed.rawPatch).toBe(initial.rawPatch);
        expect(refreshed.snapshotId).not.toBe(initial.snapshotId);
        expect(
          pluck(at(refreshed, "gitContext", "diffOptions"), "id")
        ).toContain("gitbutler:stack:feature-a");
        const refreshedSnapshotProbe = await fetchRecord(
          `${server.url}/api/diff/fresh?snapshot=${encodeURIComponent(requireText(refreshed.snapshotId))}`
        );
        expect(refreshedSnapshotProbe.fresh).toBe(true);
        const oldSnapshotProbe = await fetchRecord(
          `${server.url}/api/diff/fresh?snapshot=${encodeURIComponent(requireText(initial.snapshotId))}`
        );
        expect(oldSnapshotProbe.fresh).toBe(false);
        const reloaded = await fetchRecord(`${server.url}/api/diff`);
        expect(reloaded.snapshotId).toBe(refreshed.snapshotId);
        expect(
          pluck(at(reloaded, "gitContext", "diffOptions"), "id")
        ).toContain("gitbutler:stack:feature-a");

        const crossProviderSwitch = await fetch(
          `${server.url}/api/diff/switch`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ diffType: "uncommitted" }),
          }
        );
        expect(crossProviderSwitch.status).toBe(400);
        const stageAttempt = await fetch(`${server.url}/api/git-add`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filePath: "feature.txt" }),
        });
        expect(stageAttempt.status).toBe(400);

        const switchedResponse = await fetch(`${server.url}/api/diff/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ diffType: "gitbutler:branch:feature-a" }),
        });
        expect(switchedResponse.status).toBe(200);
        const switched = await jsonRecord(switchedResponse);
        expect(switched.diffType).toBe("gitbutler:branch:feature-a");
        expect(switched.rawPatch).toContain("feature.txt");
        expect(switched.semanticDiff).toEqual({ available: false });
        expect(
          await fetch(`${server.url}/api/semantic-diff`).then(
            async (response) => await jsonRecord(response)
          )
        ).toMatchObject({
          status: "unavailable",
          reason: "gitbutler-committed-view",
        });
        expect(
          await fetch(`${server.url}/api/editor-annotations`).then(
            async (response) => await jsonRecord(response)
          )
        ).toEqual({
          annotations: [],
        });
        const thirdResponse = await fetch(
          `${server.url}/api/editor-annotation`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filePath: "feature.txt",
              selectedText: "feature",
              lineStart: 1,
              lineEnd: 1,
            }),
          }
        );
        expect(thirdResponse.status).toBe(400);
        const fourthResponse = await fetch(`${server.url}/api/open-in`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filePath: "feature.txt" }),
        });
        expect(fourthResponse.status).toBe(400);
        const fifthResponse = await fetch(
          `${server.url}/api/code-nav/resolve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              symbol: "feature",
              filePath: "feature.txt",
              line: 1,
              column: 1,
            }),
          }
        );
        expect(fifthResponse.status).toBe(400);
        const sixthResponse = await fetch(
          `${server.url}/api/code-nav/file?path=${encodeURIComponent("feature.txt")}`
        );
        expect(sixthResponse.status).toBe(400);

        requireRecord(updatedStatus.mergeBase).commitId = tip;
        writeFileSync(statusPath, JSON.stringify(updatedStatus), "utf-8");
        await Bun.sleep(1050);
        const rebasedResponse = await fetch(`${server.url}/api/diff/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ diffType: "gitbutler:workspace" }),
        });
        expect(rebasedResponse.status).toBe(200);
        const rebased = await jsonRecord(rebasedResponse);
        expect(rebased.base).toBe(tip);
        expect(at(rebased, "gitContext", "defaultBranch")).toBe(tip);
        expect(rebased.rawPatch).toBe("");
        const restoredEditorAnnotations = await fetchRecord(
          `${server.url}/api/editor-annotations`
        );
        expect(restoredEditorAnnotations.annotations).toHaveLength(1);
      } finally {
        server.stop();
      }
    },
    15_000
  );

  testIfUnix(
    "does not partially commit a valid switch superseded by an invalid request",
    async () => {
      const repoDir = initRepo();
      writeFileSync(path.join(repoDir, "tracked.txt"), "dirty\n", "utf-8");
      const gitContext = await getVcsContext(repoDir, "git");
      const semDir = makeTempDir("plannotator-pi-switch-atomic-sem-");
      const blocker = makeBlockingSem(semDir);
      process.env.PLANNOTATOR_SEM_PATH = blocker.semPath;
      process.env.PLANNOTATOR_PORT = String(await reservePort());
      const initialPatch = "diff --git a/initial.txt b/initial.txt\n";
      const server = await startReviewServer({
        rawPatch: initialPatch,
        gitRef: "Initial snapshot",
        diffType: "uncommitted",
        gitContext,
        origin: "pi",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });

      try {
        const validSwitch = fetch(`${server.url}/api/diff/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ diffType: "last-commit" }),
        });
        await waitForFile(blocker.startedPath);
        const invalid = await fetch(`${server.url}/api/diff/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        expect(invalid.status).toBe(400);
        writeFileSync(blocker.releasePath, "release\n", "utf-8");
        expect(
          await validSwitch.then(async (response) => await jsonRecord(response))
        ).toEqual({ superseded: true });

        const current = await fetchRecord(`${server.url}/api/diff`);
        expect(current).toMatchObject({
          rawPatch: initialPatch,
          diffType: "uncommitted",
          gitRef: "Initial snapshot",
        });
      } finally {
        if (!existsSync(blocker.releasePath)) {
          writeFileSync(blocker.releasePath, "release\n", "utf-8");
        }
        server.stop();
      }
    },
    10_000
  );

  test("advertises semantic diff availability and serves parsed sem output", async () => {
    const dir = makeTempDir("plannotator-pi-sem-server-");
    const dataDir = makeTempDir("plannotator-pi-sem-data-");
    const cwdLogPath = path.join(dir, "cwd-log");
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.PLANNOTATOR_SEM_PATH = makeMockSem(dir, {
      runCwdLogPath: cwdLogPath,
    });
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    const server = await startReviewServer({
      rawPatch: semanticRawPatch,
      gitRef: "test",
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const diffPayload = await fetchRecord(`${server.url}/api/diff`);
      expect(diffPayload.semanticDiff).toMatchObject({
        available: true,
        semVersion: "0.8.0",
        semSource: "env",
      });

      const semanticPayload = await fetchRecord(
        `${server.url}/api/semantic-diff?fileExt=.ts`
      );
      expect(semanticPayload).toMatchObject({
        status: "ok",
        summary: { added: 1, fileCount: 1 },
        changes: [
          {
            entityType: "function",
            entityName: "created",
            filePath: "src/app.ts",
          },
        ],
      });
      expect(realpathSync(readFileSync(cwdLogPath, "utf-8").trim())).toBe(
        realpathSync(path.join(dataDir, "semantic-diff", "patch-only"))
      );
    } finally {
      server.stop();
    }
  });

  test("runs semantic diff from the local agent cwd when one is available", async () => {
    const dir = makeTempDir("plannotator-pi-sem-agent-");
    const agentCwd = makeTempDir("plannotator-pi-sem-agent-cwd-");
    const cwdLogPath = path.join(dir, "cwd-log");
    process.env.PLANNOTATOR_SEM_PATH = makeMockSem(dir, {
      runCwdLogPath: cwdLogPath,
    });
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    const server = await startReviewServer({
      rawPatch: semanticRawPatch,
      gitRef: "test",
      origin: "pi",
      agentCwd,
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const semanticPayload = await fetchRecord(
        `${server.url}/api/semantic-diff`
      );
      expect(semanticPayload.status).toBe("ok");
      expect(realpathSync(readFileSync(cwdLogPath, "utf-8").trim())).toBe(
        realpathSync(agentCwd)
      );
    } finally {
      server.stop();
    }
  });

  test("runs semantic diff from the local git context cwd in local review mode", async () => {
    const dir = makeTempDir("plannotator-pi-sem-local-");
    const repoDir = initRepo();
    const cwdLogPath = path.join(dir, "cwd-log");
    const gitContext = await getVcsContext(repoDir);
    process.env.PLANNOTATOR_SEM_PATH = makeMockSem(dir, {
      runCwdLogPath: cwdLogPath,
    });
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    const server = await startReviewServer({
      rawPatch: semanticRawPatch,
      gitRef: "test",
      origin: "pi",
      diffType: "unstaged",
      gitContext,
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const semanticPayload = await fetchRecord(
        `${server.url}/api/semantic-diff`
      );
      expect(semanticPayload.status).toBe("ok");
      expect(realpathSync(readFileSync(cwdLogPath, "utf-8").trim())).toBe(
        realpathSync(repoDir)
      );
    } finally {
      server.stop();
    }
  });

  test("hides semantic diff from /api/diff when sem cannot be resolved", async () => {
    const dir = makeTempDir("plannotator-pi-sem-missing-server-");
    process.env.PLANNOTATOR_SEM_PATH = path.join(dir, "missing-sem");
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    const server = await startReviewServer({
      rawPatch: semanticRawPatch,
      gitRef: "test",
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const diffPayload = await fetchRecord(`${server.url}/api/diff`);
      expect(diffPayload.semanticDiff).toEqual({ available: false });

      const semanticPayload = await fetchRecord(
        `${server.url}/api/semantic-diff`
      );
      expect(semanticPayload).toMatchObject({
        status: "unavailable",
        reason: "sem-path-missing",
      });
    } finally {
      server.stop();
    }
  });

  test("serves review diff parity endpoints including drafts, uploads, and editor annotations", async () => {
    const homeDir = makeTempDir("plannotator-pi-home-");
    const repoDir = initRepo();
    process.env.HOME = homeDir;
    process.chdir(repoDir);
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    writeFileSync(path.join(repoDir, "tracked.txt"), "after\n", "utf-8");
    writeFileSync(path.join(repoDir, "untracked.txt"), "brand new\n", "utf-8");

    const gitContext = await getGitContext();
    const diff = await runGitDiff("uncommitted", gitContext.defaultBranch);

    const server = await startReviewServer({
      rawPatch: diff.patch,
      gitRef: diff.label,
      error: diff.error,
      diffType: "uncommitted",
      gitContext,
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const diffResponse = await fetch(`${server.url}/api/diff`);
      expect(diffResponse.status).toBe(200);
      const diffPayload = await jsonRecord(diffResponse);
      expect(diffPayload.origin).toBe("pi");
      expect(diffPayload.rawPatch).toContain(
        "diff --git a/untracked.txt b/untracked.txt"
      );
      const optionIds = pluck(
        at(diffPayload, "gitContext", "diffOptions"),
        "id"
      );
      for (const id of ["uncommitted", "staged", "unstaged", "last-commit"]) {
        expect(optionIds).toContain(id);
      }
      expect(at(diffPayload, "repoInfo", "display")).toBeTruthy();

      const fileContentResponse = await fetch(
        `${server.url}/api/file-content?path=tracked.txt&snapshot=${encodeURIComponent(requireText(diffPayload.snapshotId))}`
      );
      const fileContent = await jsonRecord(fileContentResponse);
      expect(fileContent.oldContent).toBe("before\n");
      expect(fileContent.newContent).toBe("after\n");
      const staleContentResponse = await fetch(
        `${server.url}/api/file-content?path=tracked.txt&snapshot=stale-snapshot`
      );
      expect(staleContentResponse.status).toBe(409);

      const draftBody = { annotations: [{ id: "draft-1" }] };
      const draftSave = await fetch(`${server.url}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftBody),
      });
      expect(draftSave.status).toBe(200);

      const draftLoad = await fetch(`${server.url}/api/draft`);
      expect(draftLoad.status).toBe(200);
      expect(await jsonRecord(draftLoad)).toEqual(draftBody);

      const annotationCreate = await fetch(
        `${server.url}/api/editor-annotation`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filePath: "tracked.txt",
            selectedText: "after",
            lineStart: 1,
            lineEnd: 1,
            comment: "Check wording",
          }),
        }
      );
      expect(annotationCreate.status).toBe(200);
      const createdAnnotation = await jsonRecord(annotationCreate);
      expect(createdAnnotation.id).toBeTruthy();

      const annotationsList = await fetch(
        `${server.url}/api/editor-annotations`
      );
      const annotationsPayload = await jsonRecord(annotationsList);
      expect(annotationsPayload.annotations).toHaveLength(1);
      expect(at(required(at(annotationsPayload, "annotations", 0)), "id")).toBe(
        createdAnnotation.id
      );

      const annotationDelete = await fetch(
        `${server.url}/api/editor-annotation?id=${encodeURIComponent(requireText(createdAnnotation.id))}`,
        { method: "DELETE" }
      );
      expect(annotationDelete.status).toBe(200);

      const agentsResponse = await fetch(`${server.url}/api/agents`);
      expect(await jsonRecord(agentsResponse)).toEqual({ agents: [] });

      const formData = new FormData();
      formData.append(
        "file",
        new File(["png-bytes"], "diagram.png", { type: "image/png" })
      );
      const uploadResponse = await fetch(`${server.url}/api/upload`, {
        method: "POST",
        body: formData,
      });
      expect(uploadResponse.status).toBe(200);
      const uploadPayload = await jsonRecord(uploadResponse);
      expect(uploadPayload.originalName).toBe("diagram.png");

      const imageResponse = await fetch(
        `${server.url}/api/image?path=${encodeURIComponent(requireText(uploadPayload.path))}`
      );
      expect(imageResponse.status).toBe(200);
      expect(await imageResponse.text()).toBe("png-bytes");

      const draftDelete = await fetch(`${server.url}/api/draft`, {
        method: "DELETE",
      });
      expect(draftDelete.status).toBe(200);

      const draftMissing = await fetch(`${server.url}/api/draft`);
      expect(draftMissing.status).toBe(404);

      const generatedDraft = {
        codeAnnotations: [{ id: "stale-draft" }],
        draftGeneration: 5,
      };
      const generatedDraftSave = await fetch(`${server.url}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(generatedDraft),
      });
      expect(generatedDraftSave.status).toBe(200);

      const feedbackResponse = await fetch(`${server.url}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          draftGeneration: 5,
          approved: false,
          feedback: "Please update the diff",
          annotations: [{ id: "note-1" }],
        }),
      });
      expect(feedbackResponse.status).toBe(200);

      const lateDraftSave = await fetch(`${server.url}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(generatedDraft),
      });
      expect(lateDraftSave.status).toBe(200);
      const lateDraftLoad = await fetch(`${server.url}/api/draft`);
      expect(lateDraftLoad.status).toBe(404);
      expect(await jsonRecord(lateDraftLoad)).toEqual({
        found: false,
        draftGeneration: 5,
      });

      expect(await server.waitForDecision()).toEqual({
        approved: false,
        feedback: "Please update the diff",
        annotations: [{ id: "note-1" }],
      });
    } finally {
      server.stop();
    }
  });

  test("exit endpoint resolves decision with exit flag", async () => {
    const homeDir = makeTempDir("plannotator-pi-home-");
    const repoDir = initRepo();
    process.env.HOME = homeDir;
    process.chdir(repoDir);
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    const gitContext = await getGitContext();
    const diff = await runGitDiff("uncommitted", gitContext.defaultBranch);

    const server = await startReviewServer({
      rawPatch: diff.patch,
      gitRef: diff.label,
      error: diff.error,
      diffType: "uncommitted",
      gitContext,
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const exitResponse = await fetch(`${server.url}/api/exit`, {
        method: "POST",
      });
      expect(exitResponse.status).toBe(200);
      expect(await jsonRecord(exitResponse)).toEqual({ ok: true });

      const decision = await server.waitForDecision();
      expect(decision.agentSwitch).toBeUndefined();
      expect(decision).toEqual({
        exit: true,
        approved: false,
        feedback: "",
        annotations: [],
      });
    } finally {
      server.stop();
    }
  });

  test("git-add endpoint stages and unstages files in review mode", async () => {
    const homeDir = makeTempDir("plannotator-pi-home-");
    const repoDir = initRepo();
    process.env.HOME = homeDir;
    process.chdir(repoDir);
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    writeFileSync(path.join(repoDir, "stage-me.txt"), "new file\n", "utf-8");

    const gitContext = await getGitContext();
    const diff = await runGitDiff("uncommitted", gitContext.defaultBranch);

    const server = await startReviewServer({
      rawPatch: diff.patch,
      gitRef: diff.label,
      error: diff.error,
      diffType: "uncommitted",
      gitContext,
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const stageResponse = await fetch(`${server.url}/api/git-add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: "stage-me.txt" }),
      });
      expect(stageResponse.status).toBe(200);
      expect(git(repoDir, ["diff", "--staged", "--name-only"])).toContain(
        "stage-me.txt"
      );

      const unstageResponse = await fetch(`${server.url}/api/git-add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: "stage-me.txt", undo: true }),
      });
      expect(unstageResponse.status).toBe(200);
      expect(git(repoDir, ["diff", "--staged", "--name-only"])).not.toContain(
        "stage-me.txt"
      );
      expect(git(repoDir, ["status", "--short"])).toContain("?? stage-me.txt");

      await fetch(`${server.url}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approved: true,
          feedback: "LGTM - no changes requested.",
          annotations: [],
        }),
      });
      await server.waitForDecision();
    } finally {
      server.stop();
    }
  }, 15_000);

  test("workspace mode maps prefixed paths to child repos", async () => {
    const homeDir = makeTempDir("plannotator-pi-home-");
    const root = makeTempDir("plannotator-pi-workspace-");
    const apiTarget = makeTempDir("plannotator-pi-workspace-api-");
    const apiDir = path.join(root, "api");
    const semDir = makeTempDir("plannotator-pi-workspace-switch-sem-");
    const cwdLogPath = path.join(semDir, "cwd-log");
    const inputLogPath = path.join(semDir, "input.patch");
    linkDirectory(apiTarget, apiDir);
    process.env.HOME = homeDir;
    process.env.PLANNOTATOR_PORT = String(await reservePort());
    process.env.PLANNOTATOR_SEM_PATH = makeMockSem(semDir, {
      runCwdLogPath: cwdLogPath,
      inputLogPath,
    });

    git(apiDir, ["init"]);
    git(apiDir, ["branch", "-M", "main"]);
    git(apiDir, ["config", "user.email", "pi-review@example.com"]);
    git(apiDir, ["config", "user.name", "Pi Review"]);
    writeFileSync(path.join(apiDir, "tracked.txt"), "before\n", "utf-8");
    git(apiDir, ["add", "tracked.txt"]);
    git(apiDir, ["commit", "-m", "initial"]);
    writeFileSync(path.join(apiDir, "tracked.txt"), "after\n", "utf-8");

    const workspace = await WorkspaceReviewSession.create(
      {
        getVcsContext,
        runVcsDiff,
        getVcsFileContentsForDiff,
        getVcsDiffFingerprint,
        canStageFiles,
        stageFile,
        unstageFile,
      },
      root
    );
    const getFingerprint = workspace.getFingerprint.bind(workspace);
    let fingerprintCalls = 0;
    workspace.getFingerprint = async () => {
      fingerprintCalls += 1;
      await Bun.sleep(25);
      return await getFingerprint();
    };

    const server = await startReviewServer({
      rawPatch: workspace.rawPatch,
      gitRef: workspace.gitRef,
      error: workspace.error,
      diffType: workspace.diffType,
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
      workspace,
      agentCwd: root,
    });

    try {
      const diffResponse = await fetch(`${server.url}/api/diff`);
      const diffPayload = await jsonRecord(diffResponse);
      expect(diffPayload.mode).toBe("workspace");
      expect(diffPayload.diffType).toBe("workspace-current");
      expect(pluck(diffPayload.diffOptions, "id")).toContain("workspace-last");
      expect(diffPayload.agentCwd).toBe(root);
      expect(diffPayload.semanticDiff).toEqual(
        expect.objectContaining({ available: true })
      );
      expect("workspace" in diffPayload).toBe(false);

      const semanticPayload = await fetchRecord(
        `${server.url}/api/semantic-diff`
      );
      expect(semanticPayload.status).toBe("ok");
      expect(realpathSync(readFileSync(cwdLogPath, "utf-8").trim())).toBe(
        realpathSync(root)
      );
      expect(readFileSync(inputLogPath, "utf-8")).toContain(
        "diff --git a/api/tracked.txt b/api/tracked.txt"
      );

      const switchResponse = await fetch(`${server.url}/api/diff/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          diffType: "workspace-last",
          hideWhitespace: true,
        }),
      });
      expect(switchResponse.status).toBe(200);
      const switched = await jsonRecord(switchResponse);
      expect(switched.diffType).toBe("workspace-last");
      expect(pluck(switched.diffOptions, "id")).toContain("workspace-current");
      expect(switched.semanticDiff).toEqual(
        expect.objectContaining({ available: true })
      );

      const currentResponse = await fetch(`${server.url}/api/diff/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          diffType: "workspace-current",
          hideWhitespace: false,
        }),
      });
      expect(currentResponse.status).toBe(200);
      const currentPayload = await jsonRecord(currentResponse);
      fingerprintCalls = 0;

      const concurrentExpansions = await Promise.all(
        Array.from(
          { length: 6 },
          async () =>
            await fetch(
              `${server.url}/api/file-content?path=api/tracked.txt&snapshot=${encodeURIComponent(requireText(currentPayload.snapshotId))}`
            )
        )
      );
      expect(
        concurrentExpansions.every((response) => response.status === 200)
      ).toBe(true);
      // All six expansion requests share one probe after the switch capture.
      expect(fingerprintCalls).toBe(1);

      const fileContentResponse = await fetch(
        `${server.url}/api/file-content?path=api/tracked.txt`
      );
      expect(fileContentResponse.status).toBe(200);
      const fileContent = await jsonRecord(fileContentResponse);
      expect(fileContent.oldContent).toBe("before\n");
      expect(fileContent.newContent).toBe("after\n");

      const stageResponse = await fetch(`${server.url}/api/git-add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: "api/tracked.txt" }),
      });
      expect(stageResponse.status).toBe(200);
      expect(git(apiDir, ["diff", "--staged", "--name-only"])).toContain(
        "tracked.txt"
      );

      const invalidStageResponse = await fetch(`${server.url}/api/git-add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: "api/../tracked.txt" }),
      });
      expect(invalidStageResponse.status).toBe(400);
    } finally {
      server.stop();
    }
  }, 15_000);

  test("round-trips the active base branch through /api/diff and /api/diff/switch", async () => {
    const homeDir = makeTempDir("plannotator-pi-home-");
    const repoDir = initRepo();
    process.env.HOME = homeDir;
    process.chdir(repoDir);
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    // Create a second branch the picker can switch to, then branch off it so
    // currentBranch !== defaultBranch and the branch/merge-base options appear.
    git(repoDir, ["checkout", "-b", "develop"]);
    writeFileSync(path.join(repoDir, "develop-file.txt"), "develop\n", "utf-8");
    git(repoDir, ["add", "develop-file.txt"]);
    git(repoDir, ["commit", "-m", "develop commit"]);
    git(repoDir, ["checkout", "-b", "feature/x"]);
    writeFileSync(path.join(repoDir, "feature-file.txt"), "feature\n", "utf-8");
    git(repoDir, ["add", "feature-file.txt"]);
    git(repoDir, ["commit", "-m", "feature commit"]);

    const gitContext = await getGitContext();
    const diff = await runGitDiff("uncommitted", gitContext.defaultBranch);

    const server = await startReviewServer({
      rawPatch: diff.patch,
      gitRef: diff.label,
      error: diff.error,
      diffType: "uncommitted",
      gitContext,
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      // Initial load: server echoes the detected default as the active base.
      const initial = await fetchRecord(`${server.url}/api/diff`);
      expect(initial.base).toBe(gitContext.defaultBranch);
      expect(initial.base).toBe(at(initial, "gitContext", "defaultBranch"));

      // Switch to a custom base — response must echo the resolved base.
      const switchResponse = await fetch(`${server.url}/api/diff/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diffType: "branch", base: "develop" }),
      });
      expect(switchResponse.status).toBe(200);
      const switched = await jsonRecord(switchResponse);
      expect(switched.base).toBe("develop");
      expect(switched.diffType).toBe("branch");

      const stageWhileOnBranch = await fetch(`${server.url}/api/git-add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: "feature-file.txt" }),
      });
      expect(stageWhileOnBranch.status).toBe(400);
      expect(await jsonRecord(stageWhileOnBranch)).toEqual({
        error: "Staging not available",
      });

      // Subsequent /api/diff load reflects the switched base — this is what
      // survives a page refresh / reconnect.
      const rehydrate = await fetchRecord(`${server.url}/api/diff`);
      expect(rehydrate.base).toBe("develop");

      // Unknown refs pass through verbatim — the resolver trusts callers so
      // unusual-but-valid refs (tags, SHAs, non-origin remotes) work. Truly
      // invalid refs surface via the diff error, not via a silent swap.
      const unknownResponse = await fetch(`${server.url}/api/diff/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          diffType: "branch",
          base: "nope-does-not-exist",
        }),
      });
      const unknown = await jsonRecord(unknownResponse);
      expect(unknown.base).toBe("nope-does-not-exist");
      expect(unknown.error).toBeTruthy();

      // Feedback to clean up the waitForDecision promise.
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
    } finally {
      server.stop();
    }
  }, 15_000);

  test("initialBase overrides gitContext.defaultBranch in server state", async () => {
    // Simulates a programmatic caller (Pi event bus, other extensions) that
    // opens a review against a non-default base. The server's currentBase —
    // which drives /api/diff, agent prompts, and file-content fetches — must
    // honor that override instead of falling back to the detected default.
    const homeDir = makeTempDir("plannotator-pi-home-");
    const repoDir = initRepo();
    process.env.HOME = homeDir;
    process.chdir(repoDir);
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    git(repoDir, ["checkout", "-b", "develop"]);
    writeFileSync(path.join(repoDir, "develop-file.txt"), "develop\n", "utf-8");
    git(repoDir, ["add", "develop-file.txt"]);
    git(repoDir, ["commit", "-m", "develop commit"]);
    git(repoDir, ["checkout", "-b", "feature/x"]);

    const gitContext = await getGitContext();
    // Detected default is "main"; caller explicitly wants "develop".
    expect(gitContext.defaultBranch).toBe("main");
    const diff = await runGitDiff("branch", "develop");

    const server = await startReviewServer({
      rawPatch: diff.patch,
      gitRef: diff.label,
      error: diff.error,
      diffType: "branch",
      gitContext,
      initialBase: "develop",
      origin: "pi",
      htmlContent: "<!doctype html><html><body>review</body></html>",
    });

    try {
      const payload = await fetchRecord(`${server.url}/api/diff`);
      // The server must echo the caller's override, not the detected default.
      expect(payload.base).toBe("develop");
      expect(at(payload, "gitContext", "defaultBranch")).toBe("main");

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
    } finally {
      server.stop();
    }
  }, 15_000);

  testIfJj(
    "supports JJ local review modes through the Pi server",
    async () => {
      const homeDir = makeTempDir("plannotator-pi-home-");
      process.env.HOME = homeDir;
      process.env.XDG_CONFIG_HOME = path.join(homeDir, ".config");
      const repoDir = initJjRepo();
      process.chdir(repoDir);
      process.env.PLANNOTATOR_PORT = String(await reservePort());

      const vcsContext = await getVcsContext(repoDir);
      expect(vcsContext.vcsType).toBe("jj");
      const expectedJjBase = vcsContext.defaultBranch;
      const prepared = await prepareLocalReviewDiff({
        cwd: repoDir,
        requestedDiffType: "merge-base",
        requestedBase: "main",
        configuredDiffType: "unstaged",
      });
      expect(prepared.gitContext.vcsType).toBe("jj");
      expect(prepared.diffType).toBe("jj-current");
      expect(prepared.base).toBe(expectedJjBase);

      const forcedGit = await prepareLocalReviewDiff({
        cwd: repoDir,
        vcsType: "git",
        requestedDiffType: "unstaged",
        configuredDiffType: "unstaged",
      });
      expect(forcedGit.gitContext.vcsType).toBe("git");
      expect(forcedGit.diffType).toBe("unstaged");
      expect(forcedGit.rawPatch).toContain("tracked.txt");

      const forcedGitServer = await startReviewServer({
        rawPatch: forcedGit.rawPatch,
        gitRef: forcedGit.gitRef,
        error: forcedGit.error,
        diffType: forcedGit.diffType,
        gitContext: forcedGit.gitContext,
        initialBase: forcedGit.base,
        origin: "pi",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });
      try {
        const switchResponse = await fetch(
          `${forcedGitServer.url}/api/diff/switch`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ diffType: "merge-base", base: "main" }),
          }
        );
        expect(switchResponse.status).toBe(200);
        const switched = await jsonRecord(switchResponse);
        expect(at(switched, "gitContext", "vcsType")).toBe("git");
        expect(
          pluck(at(switched, "gitContext", "diffOptions"), "id")
        ).toContain("merge-base");
        expect(
          pluck(at(switched, "gitContext", "diffOptions"), "id")
        ).not.toContain("jj-current");
      } finally {
        forcedGitServer.stop();
      }

      process.env.PLANNOTATOR_PORT = String(await reservePort());
      const server = await startReviewServer({
        rawPatch: prepared.rawPatch,
        gitRef: prepared.gitRef,
        error: prepared.error,
        diffType: prepared.diffType,
        gitContext: prepared.gitContext,
        initialBase: prepared.base,
        origin: "pi",
        htmlContent: "<!doctype html><html><body>review</body></html>",
      });

      try {
        const initial = await fetchRecord(`${server.url}/api/diff`);
        expect(initial.diffType).toBe("jj-current");
        expect(initial.base).toBe(expectedJjBase);
        expect(at(initial, "gitContext", "vcsType")).toBe("jj");
        const optionIds =
          pluck(at(initial, "gitContext", "diffOptions"), "id") ?? [];
        expect(optionIds).toContain("jj-current");
        expect(optionIds).toContain("jj-last");
        expect(optionIds).toContain("jj-line");
        expect(optionIds).toContain("jj-all");
        expect(initial.rawPatch).toContain("tracked.txt");
        expect(initial.rawPatch).toContain("+after");

        const lastResponse = await fetch(`${server.url}/api/diff/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ diffType: "jj-last" }),
        });
        expect(lastResponse.status).toBe(200);
        const last = await jsonRecord(lastResponse);
        expect(last.diffType).toBe("jj-last");
        expect(last.rawPatch).toContain("last.txt");

        const automaticLineResponse = await fetch(
          `${server.url}/api/diff/switch`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ diffType: "jj-line" }),
          }
        );
        expect(automaticLineResponse.status).toBe(200);
        const automaticLine = await jsonRecord(automaticLineResponse);
        expect(automaticLine.diffType).toBe("jj-current");
        // Deliberate copy pin: the sentence is the only discriminator between
        // the root-fork and ambiguous-fork fallback branches on the wire.
        expect(at(automaticLine, "gitContext", "diffFallback")).toEqual({
          requestedDiffType: "jj-line",
          effectiveDiffType: "jj-current",
          message:
            "The line of work starts at the repository root. Showing Current change instead.",
        });

        for await (const nextType of inOrder(["jj-line", "jj-all"] as const)) {
          const response = await fetch(`${server.url}/api/diff/switch`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              nextType === "jj-line"
                ? {
                    diffType: nextType,
                    base: expectedJjBase,
                    explicitBase: true,
                  }
                : { diffType: nextType }
            ),
          });
          expect(response.status).toBe(200);
          const payload = await jsonRecord(response);
          expect(payload.diffType).toBe(nextType);
          expect(payload.rawPatch).toContain("tracked.txt");
        }

        const hideWhitespaceResponse = await fetch(
          `${server.url}/api/diff/switch`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              diffType: "jj-current",
              hideWhitespace: true,
            }),
          }
        );
        expect(hideWhitespaceResponse.status).toBe(200);
        const hidden = await jsonRecord(hideWhitespaceResponse);
        expect(hidden.rawPatch).toContain("+after");
        expect(hidden.rawPatch).not.toContain("+const  x = 1;");

        const fileContentResponse = await fetch(
          `${server.url}/api/file-content?path=tracked.txt`
        );
        expect(fileContentResponse.status).toBe(200);
        const fileContent = await jsonRecord(fileContentResponse);
        expect(fileContent.oldContent).toBe("before\n");
        expect(fileContent.newContent).toBe("after\n");

        const stageResponse = await fetch(`${server.url}/api/git-add`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filePath: "tracked.txt" }),
        });
        expect(stageResponse.status).toBe(400);
        expect(await jsonRecord(stageResponse)).toEqual({
          error: "Staging not available",
        });

        await fetch(`${server.url}/api/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            approved: true,
            feedback: "LGTM",
            annotations: [],
          }),
        });
        await server.waitForDecision();
      } finally {
        server.stop();
      }
    },
    20_000
  );
});

describe("pi plan archive server", () => {
  test("serves an empty archived plan as a found plan", async () => {
    const archiveDir = makeTempDir("plannotator-pi-archive-");
    const filename = "2026-01-02-empty-approved.md";
    writeFileSync(path.join(archiveDir, filename), "", "utf-8");
    process.env.PLANNOTATOR_PORT = String(await reservePort());

    const server = await startPlanReviewServer({
      plan: "",
      origin: "pi",
      htmlContent: "<!doctype html><html><body>archive</body></html>",
      mode: "archive",
      customPlanPath: archiveDir,
    });

    try {
      const url = new URL(`${server.url}/api/archive/plan`);
      url.searchParams.set("filename", filename);
      url.searchParams.set("customPath", archiveDir);
      const response = await fetch(url);
      const payload = await jsonRecord(response);

      expect(response.status).toBe(200);
      expect(payload.markdown).toBe("");
      expect(payload.filepath).toBe(filename);
    } finally {
      server.stop();
    }
  });
});

describe("pi plan server file browser", () => {
  test("filters excluded folders from tree and workspace status", async () => {
    const repo = makeTempDir("plannotator-pi-files-");
    const dataDir = makeTempDir("plannotator-pi-files-data-");
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.PLANNOTATOR_PORT = String(await reservePort());
    process.chdir(repo);

    git(repo, ["init"]);
    git(repo, ["branch", "-M", "main"]);
    git(repo, ["config", "user.email", "pi-files@example.com"]);
    git(repo, ["config", "user.name", "Pi Files"]);
    writeTempFile(repo, "docs/visible.md", "visible\n");
    writeTempFile(repo, "dist/generated.md", "before\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "initial"]);

    writeTempFile(repo, "dist/generated.md", "after\n");
    writeTempFile(repo, "packages/app/node_modules/pkg/readme.md", "hidden\n");

    const server = await startPlanReviewServer({
      plan: "# Plan",
      origin: "pi",
      htmlContent: "<!doctype html><html><body>plan</body></html>",
    });

    try {
      const url = new URL(`${server.url}/api/reference/files`);
      url.searchParams.set("dirPath", repo);
      const response = await fetch(url);
      const payload = await jsonRecord(response);

      expect(response.status).toBe(200);
      expect(flattenTree(payload.tree)).toEqual(["docs/visible.md"]);
      expect(at(payload, "workspaceStatus", "totals", "files")).toBe(0);
      expect(at(payload, "workspaceStatus", "files")).toEqual({});
    } finally {
      server.stop();
    }
  });
});
