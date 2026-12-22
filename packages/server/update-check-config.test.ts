/**
 * The update-notice knob through the Bun servers: Settings turns it off with
 * POST /api/config `{ updateCheck: false }` (boolean only, same-origin guard
 * as every other config write), and /api/plan's serverConfig always reports
 * the config-file value (default true) plus `updateCheckEnv` when
 * PLANNOTATOR_UPDATE_CHECK overrides it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { z } from "zod";

import { startAnnotateServer } from "./annotate";
import { loadConfig } from "./config";
import { startPlannotatorServer } from "./index";
import { startReviewServer } from "./review";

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
] as const;
const saved: Record<string, string | undefined> = {};
let dataDir: string;

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
  }
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-update-check-config-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_AI = "disabled";
  delete process.env.PLANNOTATOR_PORT;
  delete process.env.PLANNOTATOR_UPDATE_CHECK;
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = saved[key];
    }
  }
  rmSync(dataDir, { recursive: true, force: true });
});

const post = async (
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  await fetch(`${url}/api/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

describe("updateCheck through POST /api/config", () => {
  const servers = {
    plan: async () =>
      await startPlannotatorServer({
        plan: "# Plan",
        origin: "claude-code",
        htmlContent: MINIMAL_HTML,
      }),
    review: async () =>
      await startReviewServer({
        rawPatch: PATCH,
        gitRef: "HEAD",
        htmlContent: MINIMAL_HTML,
      }),
    annotate: async () =>
      await startAnnotateServer({
        markdown: "# Test",
        filePath: join(dataDir, "t.md"),
        htmlContent: MINIMAL_HTML,
      }),
  };
  for (const [name, start] of Object.entries(servers)) {
    test(`${name}: the Settings switch writes a boolean; a cross-origin write is refused`, async () => {
      const server = await start();
      try {
        const forged = await post(
          server.url,
          { updateCheck: false },
          { Origin: "https://evil.example" }
        );
        expect(forged.status).toBe(403);
        expect(loadConfig().updateCheck).toBeUndefined();
        const response = await post(server.url, { updateCheck: "no" });
        expect(response.status).toBe(200);
        expect(loadConfig().updateCheck).toBeUndefined();
        const response2 = await post(server.url, { updateCheck: false });
        expect(response2.status).toBe(200);
        expect(loadConfig().updateCheck).toBe(false);
      } finally {
        await server.stop();
      }
    });
  }

  test("serverConfig: on by default, the saved value, and the env override", async () => {
    const server = await startPlannotatorServer({
      plan: "# Plan",
      origin: "claude-code",
      htmlContent: MINIMAL_HTML,
    });
    const config = async () => {
      const response3 = await fetch(`${server.url}/api/plan`);
      return z
        .looseObject({ serverConfig: z.record(z.string(), z.unknown()) })
        .parse(await response3.json()).serverConfig;
    };
    try {
      expect(await config()).toMatchObject({ updateCheck: true });
      const result = await config();
      expect(result.updateCheckEnv).toBeUndefined();
      await post(server.url, { updateCheck: false });
      expect(await config()).toMatchObject({ updateCheck: false });
      process.env.PLANNOTATOR_UPDATE_CHECK = "1";
      expect(await config()).toMatchObject({
        updateCheck: false,
        updateCheckEnv: true,
      });
    } finally {
      await server.stop();
    }
  });
});
