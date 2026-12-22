/**
 * The review windows' update notice through the Bun servers: the payload's
 * `updateAvailable` comes from the machine's cached check (never a network
 * call on a page load), only for the compiled CLI, only while update checks
 * are on; the action follows the host; POST /api/update is same-origin only
 * and runs the installer at most once (update.lock). The installer never
 * runs here: the managed-binary case holds the lock first.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { inOrder, fromCallback } from "@plannotator/ai/types";
import { saveConfig } from "@plannotator/shared/config";
import { writeUpdateState } from "@plannotator/shared/update-check";
import { z } from "zod";

import { startAnnotateServer } from "./annotate";
import {
  cliNoticeVersion,
  setCliNoticeVersionForTests,
  updateActionFor,
} from "./auto-update";
import { startPlannotatorServer } from "./index";
import { startReviewServer } from "./review";
import { fields } from "./test-values";

const { join } = nodePath;

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const PATCH =
  "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n";
const KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_UPDATE_CHECK",
  "PLANNOTATOR_AI",
  "HOME",
  "PLANNOTATOR_INSTALL_SCRIPT_URL",
] as const;
const saved: Record<string, string | undefined> = {};
let dataDir: string;
let savedNotice: string | undefined;

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
  }
  savedNotice = cliNoticeVersion();
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-update-advert-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_AI = "disabled";
  delete process.env.PLANNOTATOR_PORT;
  delete process.env.PLANNOTATOR_UPDATE_CHECK;
  writeUpdateState(
    { latestRelease: { tag: "0.28.12", fetchedAt: Date.now() } },
    dataDir
  );
});

afterEach(() => {
  setCliNoticeVersionForTests(savedNotice);
  for (const key of KEYS) {
    if (saved[key] === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = saved[key];
    }
  }
  rmSync(dataDir, { recursive: true, force: true });
});

const planPayload = async (url: string) => {
  const response4 = await fetch(`${url}/api/plan`);
  return z.record(z.string(), z.unknown()).parse(await response4.json());
};

describe("updateAvailable on the payloads", () => {
  test("plan, annotate and review carry it from the cache when the compiled CLI runs", async () => {
    setCliNoticeVersionForTests("0.28.10");
    const plan = await startPlannotatorServer({
      plan: "# Plan",
      origin: "claude-code",
      htmlContent: MINIMAL_HTML,
    });
    const annotate = await startAnnotateServer({
      markdown: "# T",
      filePath: join(dataDir, "t.md"),
      htmlContent: MINIMAL_HTML,
      origin: "claude-code",
    });
    const review = await startReviewServer({
      rawPatch: PATCH,
      gitRef: "HEAD",
      htmlContent: MINIMAL_HTML,
      origin: "claude-code",
    });
    try {
      for await (const url of inOrder([plan.url, annotate.url])) {
        const result = await planPayload(url);
        expect(result.updateAvailable).toMatchObject({
          version: "0.28.12",
          current: "0.28.10",
          releaseUrl: expect.stringContaining("v0.28.12") as unknown,
        });
      }
      const response = await fetch(`${review.url}/api/diff`);
      const diff = z
        .record(z.string(), z.unknown())
        .parse(await response.json());
      expect(diff.updateAvailable).toMatchObject({ version: "0.28.12" });
    } finally {
      await plan.stop();
      annotate.stop();
      review.stop();
    }
  });

  test("nothing when checks are off, when up to date, or outside the compiled CLI", async () => {
    const server = await startPlannotatorServer({
      plan: "# Plan",
      origin: "claude-code",
      htmlContent: MINIMAL_HTML,
    });
    try {
      setCliNoticeVersionForTests(undefined);
      const result2 = await planPayload(server.url);
      expect(result2.updateAvailable).toBeUndefined();
      setCliNoticeVersionForTests("0.28.12");
      const result3 = await planPayload(server.url);
      expect(result3.updateAvailable).toBeUndefined();
      setCliNoticeVersionForTests("0.28.10");
      saveConfig({ updateCheck: false });
      const result4 = await planPayload(server.url);
      expect(result4.updateAvailable).toBeUndefined();
      saveConfig({ updateCheck: true });
      process.env.PLANNOTATOR_UPDATE_CHECK = "0";
      const result5 = await planPayload(server.url);
      expect(result5.updateAvailable).toBeUndefined();
    } finally {
      await server.stop();
    }
  });

  test("the action follows the host: OpenCode copies the install command; an unmanaged binary copies it too", async () => {
    setCliNoticeVersionForTests("0.28.10");
    const server = await startPlannotatorServer({
      plan: "# Plan",
      origin: "opencode",
      htmlContent: MINIMAL_HTML,
    });
    try {
      const result6 = await planPayload(server.url);
      const advert = z
        .record(z.string(), z.string())
        .parse(result6.updateAvailable);
      expect(advert.action).toBe("opencode");
      expect(advert.command).toContain("plannotator.ai/install");
    } finally {
      await server.stop();
    }
    expect(updateActionFor("claude-code", true)).toBe("script");
    expect(updateActionFor("claude-code", false)).toBe("copy");
    expect(updateActionFor("pi", true)).toBe("pi");
  });
});

describe("POST /api/update", () => {
  test("cross-origin is refused; a dev build and an unmanaged binary cannot update", async () => {
    const server = await startReviewServer({
      rawPatch: PATCH,
      gitRef: "HEAD",
      htmlContent: MINIMAL_HTML,
    });
    try {
      setCliNoticeVersionForTests("0.28.10");
      const forged = await fetch(`${server.url}/api/update`, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          Origin: "https://evil.example",
        },
        body: "{}",
      });
      expect(forged.status).toBe(403);
      const unmanaged = await fetch(`${server.url}/api/update`, {
        method: "POST",
        body: "{}",
      });
      expect(unmanaged.status).toBe(409);
      const payload2 = fields(await unmanaged.json());
      expect(payload2.code).toBe("update_unmanaged");
      setCliNoticeVersionForTests(undefined);
      const response2 = await fetch(`${server.url}/api/update`, {
        method: "POST",
        body: "{}",
      });
      const payload3 = fields(await response2.json());
      expect(payload3.code).toBe("update_dev_build");
    } finally {
      server.stop();
    }
  });

  test("a managed binary while an update runs: refused, nothing started (once, under update.lock)", async () => {
    // HOME whose ~/.local/bin/plannotator is this bun: the running binary counts as the install script's.
    const home = mkdtempSync(join(tmpdir(), "plannotator-update-advert-home-"));
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    symlinkSync(
      realpathSync(process.execPath),
      join(home, ".local", "bin", "plannotator")
    );
    process.env.HOME = home;
    writeFileSync(join(dataDir, "update.lock"), "1");
    setCliNoticeVersionForTests("0.28.10");
    const server = await startAnnotateServer({
      markdown: "# T",
      filePath: join(dataDir, "t.md"),
      htmlContent: MINIMAL_HTML,
    });
    try {
      const result7 = await planPayload(server.url);
      expect(result7.updateAvailable).toMatchObject({
        action: "script",
      });
      const res = await fetch(`${server.url}/api/update`, {
        method: "POST",
        body: "{}",
      });
      expect(res.status).toBe(409);
      const payload4 = fields(await res.json());
      expect(payload4.code).toBe("update_locked");
    } finally {
      server.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

/** A managed binary: HOME whose ~/.local/bin/plannotator is this bun. */
const managedHome = (): string => {
  const home = mkdtempSync(join(tmpdir(), "plannotator-update-advert-home-"));
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  symlinkSync(
    realpathSync(process.execPath),
    join(home, ".local", "bin", "plannotator")
  );
  process.env.HOME = home;
  return home;
};

/** A raw request with any Host header (fetch would rewrite it). */
const rawPost = async (
  port: number,
  host: string,
  body = "{}"
): Promise<{ status: number; body: Record<string, unknown> }> => {
  const { connect } = await import("node:net");
  return await fromCallback((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(
        `POST /api/update HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`
      );
    });
    let data = "";
    socket.on("data", (c) => {
      data += c.toString();
    });
    socket.on("error", reject);
    socket.on("end", () => {
      const status = Number(/^HTTP\/1\.1 (?<capture1>\d+)/u.exec(data)?.[1]);
      const text = data.slice(data.indexOf("\r\n\r\n") + 4);
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      resolve({
        status,
        body: json
          ? z.record(z.string(), z.unknown()).parse(JSON.parse(json))
          : {},
      });
    });
  });
};

describe("POST /api/update answers only this computer, and only for a session nobody else can reach", () => {
  test("remote mode: a LAN Host is refused before anything else; the advert shows the command instead of Update", async () => {
    const home = managedHome();
    setCliNoticeVersionForTests("0.28.10");
    process.env.PLANNOTATOR_REMOTE = "1";
    process.env.PLANNOTATOR_PORT = String(
      30_000 + Math.floor(Math.random() * 20_000)
    );
    const server = await startReviewServer({
      rawPatch: PATCH,
      gitRef: "HEAD",
      htmlContent: MINIMAL_HTML,
      origin: "claude-code",
    });
    try {
      const { port } = server;
      const lan = await rawPost(port, `192.168.1.50:${port}`);
      expect([lan.status, lan.body.code]).toEqual([403, "forbidden_host"]);
      const local = await rawPost(port, `localhost:${port}`);
      expect([local.status, local.body.code]).toEqual([403, "update_exposed"]);
      const response3 = await fetch(`http://127.0.0.1:${port}/api/diff`);
      const diff = z
        .record(z.string(), z.unknown())
        .parse(await response3.json());
      expect(diff.updateAvailable).toMatchObject({ action: "copy" });
      expect(existsSync(join(dataDir, "update.lock"))).toBe(false);
    } finally {
      server.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("--tailscale: the advert shows the command, and Update is refused even on loopback", async () => {
    const home = managedHome();
    setCliNoticeVersionForTests("0.28.10");
    const server = await startAnnotateServer({
      markdown: "# T",
      filePath: join(dataDir, "t.md"),
      htmlContent: MINIMAL_HTML,
      origin: "claude-code",
      tailnetPublished: true,
    });
    try {
      const result8 = await planPayload(server.url);
      expect(result8.updateAvailable).toMatchObject({
        action: "copy",
      });
      const res = await fetch(`${server.url}/api/update`, {
        method: "POST",
        body: "{}",
      });
      const payload5 = fields(await res.json());
      expect([res.status, payload5.code]).toEqual([403, "update_exposed"]);
      expect(existsSync(join(dataDir, "update.lock"))).toBe(false);
    } finally {
      server.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a tab left open on an older session (another serverSession) gets 409 and starts nothing", async () => {
    const home = managedHome();
    setCliNoticeVersionForTests("0.28.10");
    const server = await startPlannotatorServer({
      plan: "# Plan",
      origin: "claude-code",
      htmlContent: MINIMAL_HTML,
    });
    try {
      const res = await fetch(`${server.url}/api/update`, {
        method: "POST",
        body: JSON.stringify({ serverSession: "0".repeat(32) }),
      });
      const payload6 = fields(await res.json());
      expect([res.status, payload6.code]).toEqual([409, "session_mismatch"]);
      expect(existsSync(join(dataDir, "update.lock"))).toBe(false);
    } finally {
      await server.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
