import { expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { attempts, fromCallback } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import {
  GUIDE_SNAPSHOT_SCRIPT_ID,
  parseGuideSnapshotJson,
} from "@plannotator/shared/guide-format";
import * as bunGuideStore from "@plannotator/shared/guide-store";

import * as piGuideStore from "../../apps/pi-extension/generated/guide-store";
import { startReviewServer as startPi } from "../../apps/pi-extension/server/server-review";
import { startReviewServer as startBun } from "./review";
import { defined, textValue, fields, rows, numericValue } from "./test-values";

const { join } = nodePath;

const patch =
  `diff --git a/long.ts b/long.ts\nnew file mode 100644\n--- /dev/null\n+++ b/long.ts\n@@ -0,0 +1,900 @@\n${Array.from({ length: 900 }, (_, i) => `+step(${i + 1});`).join("\n")}\n` +
  "diff --git a/end.ts b/end.ts\nnew file mode 100644\n--- /dev/null\n+++ b/end.ts\n@@ -0,0 +1 @@\n+finish();\n";
const output = {
  focused: true,
  title: "Task lifecycle",
  intent: "Start, run, finish.",
  sections: [
    {
      title: "Run",
      overview: "Run the task in stages.",
      diffs: [
        {
          id: "run",
          file: "long.ts",
          summary: "Run all steps.",
          newRange: { start: 1, end: 900 },
        },
      ],
    },
    {
      title: "Finish",
      overview: "Release the task.",
      diffs: [
        {
          id: "end",
          file: "end.ts",
          summary: "Finish.",
          newRange: { start: 1, end: 1 },
        },
      ],
    },
  ],
  unplacedFiles: [],
};
const envKeys = [
  "PATH",
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_DISCUSSION_PROVIDER",
  "PLANNOTATOR_GUIDE_HISTORY",
  "PLANNOTATOR_AI",
] as const;

const finished = async (url: string, id: string) => {
  for await (const _ of attempts((i) => i < 300)) {
    const response2 = await fetch(`${url}/api/agents/jobs`);
    const body = fields(await response2.json());
    const job = rows(body.jobs).find((candidate) => candidate.id === id);
    if (job && !["starting", "running"].includes(textValue(job.status))) {
      return job;
    }
    await Bun.sleep(20);
  }
  throw new Error("Guide job did not settle");
};

const snapshot = (html: string) => {
  const match = new RegExp(
    `<script id="${GUIDE_SNAPSHOT_SCRIPT_ID}" type="application/json">([\\s\\S]*?)</script>`,
    "u"
  ).exec(html);
  expect(match).not.toBeNull();
  const parsed = parseGuideSnapshotJson(defined(defined(match)[1]));
  if (!parsed.ok) {
    throw new Error(`${parsed.error.path}: ${parsed.error.message}`);
  }
  return parsed.value;
};

for (const [host, start] of [
  ["Bun", startBun],
  ["Pi", startPi],
] as const) {
  test(`${host}: focused guide coverage, guarded partial repair and durable export preserve review comments`, async () => {
    const previousCwd = process.cwd();
    const previous = Object.fromEntries(
      envKeys.map((key) => [key, process.env[key]])
    );
    const directory = mkdtempSync(join(tmpdir(), "guide-block-http-"));
    const storeModule = host === "Bun" ? bunGuideStore : piGuideStore;
    const createStore = storeModule.createGuideStoreSession;
    let releaseSave: (() => void) | undefined;
    let markSaving: (() => void) | undefined;
    let holdSave = false;
    const saveStarted = fromCallback((resolve) => {
      markSaving = resolve;
    });
    const saveGate = fromCallback((resolve) => {
      releaseSave = resolve;
    });
    const storeSpy = spyOn(
      storeModule,
      "createGuideStoreSession"
    ).mockImplementation((options) => {
      const store = createStore(options);
      const save = store.saveForJob.bind(store);
      store.saveForJob = async (...args) => {
        if (holdSave) {
          defined(markSaving)();
          await saveGate;
        }
        await save(...args);
      };
      return store;
    });
    let server:
      | Awaited<ReturnType<typeof startBun>>
      | Awaited<ReturnType<typeof startPi>>
      | undefined;
    try {
      execFileSync("git", ["init", "-q"], { cwd: directory });
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "--allow-empty",
          "-qm",
          "base",
        ],
        { cwd: directory }
      );
      writeFileSync(
        join(directory, "claude"),
        `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${JSON.stringify({ type: "result", is_error: false, structured_output: output })}'\n`,
        { mode: 0o755 }
      );
      process.chdir(directory);
      process.env.PATH = `${directory}:${previous.PATH ?? ""}`;
      process.env.PLANNOTATOR_DATA_DIR = join(directory, "data");
      process.env.PLANNOTATOR_REMOTE = "0";
      process.env.PLANNOTATOR_DISCUSSION_PROVIDER = "";
      process.env.PLANNOTATOR_GUIDE_HISTORY = "1";
      delete process.env.PLANNOTATOR_AI;
      delete process.env.PLANNOTATOR_PORT;
      const options = {
        rawPatch: patch,
        gitRef: "fixture..HEAD",
        diffType: "static-patch" as const,
        htmlContent: "<html>Fixture</html>",
        hostControlToken: "c".repeat(40),
      };
      server = await start(options);
      const request = async (
        path: string,
        method = "GET",
        body?: unknown,
        origin?: string
      ) =>
        await fetch(`${defined(server).url}${path}`, {
          method,
          headers: {
            "content-type": "application/json",
            ...(hasValue(origin) ? { Origin: origin } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      const response3 = await request("/api/diff");
      const { serverSession } = fields(await response3.json());
      expect(typeof serverSession).toBe("string");
      const comment = {
        id: "keep-comment",
        filePath: "long.ts",
        type: "comment",
        side: "new",
        lineStart: 10,
        lineEnd: 10,
        text: "Keep this review comment.",
      };
      const response4 = await request("/api/draft", "POST", {
        annotations: [],
        codeAnnotations: [comment],
        globalAttachments: [],
      });
      expect(response4.status).toBe(200);
      const launch = await request("/api/agents/jobs", "POST", {
        provider: "guide",
        engine: "claude",
      });
      expect(launch.status).toBe(201);
      const { job } = fields(await launch.json());
      const response5 = await finished(server.url, textValue(fields(job).id));
      expect(response5.status).toBe("failed");
      const response6 = await request(`/api/guide/${String(fields(job).id)}`);
      expect(response6.status).toBe(404);
      const path = `/api/guide/${String(fields(job).id)}`;
      const response7 = await request(`${path}/coverage`);
      const draft = fields(await response7.json());
      expect(fields(draft.coverage).complete).toBe(false);
      expect(fields(draft.coverage).issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "oversized",
            file: "long.ts",
            blockId: "run",
          }),
        ])
      );
      expect(fields(draft.coverage).totalLines).toBe(901);
      const response8 = await request(`${path}/reviewed`, "PUT", {
        reviewed: [true, true],
      });
      expect(response8.status).toBe(200);
      const updates = Array.from({ length: 4 }, (_, i) => ({
        sectionIndex: 0,
        block: {
          id: i ? `run-${i}` : "run",
          file: "long.ts",
          summary: `Task stage ${i + 1}.`,
          newRange: { start: i * 225 + 1, end: (i + 1) * 225 },
        },
      }));
      const body = { serverSession, revision: draft.revision, updates };
      const response9 = await request(`${path}/blocks`, "PATCH", {
        ...body,
        serverSession: "stale",
      });
      expect(response9.status).toBe(409);
      const response10 = await request(
        `${path}/blocks`,
        "PATCH",
        body,
        "https://unrelated.invalid"
      );
      expect(response10.status).toBe(403);
      const response11 = await request(`${path}/blocks`, "PATCH", {
        ...body,
        revision: numericValue(draft.revision) - 1,
      });
      expect(response11.status).toBe(409);
      holdSave = true;
      const pendingRepair = request(`${path}/blocks`, "PATCH", body);
      await saveStarted;
      const response12 = await request(`${path}/coverage`);
      const inFlight = fields(await response12.json());
      const competing = await request(`${path}/blocks`, "PATCH", {
        ...body,
        revision: inFlight.revision,
      });
      expect(competing.status).toBe(409);
      const payload2 = fields(await competing.json());
      expect(payload2.error).toContain("being saved");
      const response13 = await request(`${path}/submit`, "POST", {
        payload: JSON.stringify(inFlight.guide),
      });
      expect(response13.status).toBe(409);
      const response14 = await request(`${path}/reviewed`, "PUT", {
        reviewed: [true, true],
      });
      expect(response14.status).toBe(409);
      const response15 = await request(`${path}/blocks`, "PATCH", {
        ...body,
        revision: inFlight.revision,
      });
      expect(response15.status).toBe(409);
      holdSave = false;
      defined(releaseSave)();
      const repairedResponse = await pendingRepair;
      expect(repairedResponse.status).toBe(200);
      const repaired = fields(await repairedResponse.json());
      expect(repaired.coverage).toMatchObject({
        complete: true,
        coveredLines: 901,
        totalLines: 901,
      });
      expect(
        defined(rows(fields(repaired.guide).sections)[0]).diffs
      ).toHaveLength(4);
      const response16 = await finished(server.url, textValue(fields(job).id));
      expect(response16.status).toBe("done");
      const response17 = await request(`${path}/blocks`, "PATCH", body);
      expect(response17.status).toBe(409);
      const response18 = await request(path);
      const live = fields(await response18.json());
      expect(live.reviewed).toEqual([false, true]);
      const response19 = await request("/api/draft");
      const payload3 = fields(await response19.json());
      expect(payload3.codeAnnotations).toEqual([comment]);
      const exported = await request(`${path}/export`);
      expect(exported.status).toBe(200);
      const portable = snapshot(await exported.text());
      expect(portable.review.rawPatch).toBe(patch);
      expect(defined(portable.guide.sections[0]).diffs).toHaveLength(4);
      expect(portable.guide.reviewed).toEqual([false, true]);
      const response20 = await request("/api/guides");
      const saved = rows(await response20.json());
      expect(saved).toHaveLength(1);
      const savedId = fields(saved[0]).id;
      // A request begun before close must not mutate the guide when its body arrives afterward.
      const delayedBody = JSON.stringify({
        ...body,
        revision: repaired.revision,
      });
      let delayed: ReturnType<typeof httpRequest> | undefined;
      const lateResponse = fromCallback<number>((resolve, reject) => {
        delayed = httpRequest(
          `${defined(server).url}${path}/blocks`,
          { method: "PATCH", headers: { "content-type": "application/json" } },
          (response) => {
            response.resume();
            response.on("end", () => {
              resolve(defined(response.statusCode));
            });
          }
        );
        delayed.on("error", reject);
        delayed.write(delayedBody.slice(0, 1));
      });
      await Bun.sleep(30);
      const closed = await fetch(`${server.url}/api/host/close`, {
        method: "POST",
        headers: { Authorization: `Bearer ${"c".repeat(40)}` },
      });
      expect(closed.status).toBe(200);
      defined(delayed).end(delayedBody.slice(1));
      expect(await lateResponse).toBe(409);
      const response21 = await request(`${path}/coverage`);
      const payload4 = fields(await response21.json());
      expect(payload4.revision).toBe(repaired.revision);
      server.stop();
      server = await start({ ...options, rawPatch: "" });
      const restored = await request(
        `/api/guide/saved:${String(savedId)}/export`
      );
      expect(restored.status).toBe(200);
      const restoredGuide = snapshot(await restored.text());
      expect(restoredGuide.review.rawPatch).toBe(patch);
      expect(defined(restoredGuide.guide.sections[0]).diffs).toHaveLength(4);
      expect(restoredGuide.guide.reviewed).toEqual([false, true]);
    } finally {
      releaseSave?.();
      storeSpy.mockRestore();
      server?.stop();
      process.chdir(previousCwd);
      for (const key of envKeys) {
        if (previous[key] === undefined) {
          Reflect.deleteProperty(process.env, key);
        } else {
          process.env[key] = previous[key];
        }
      }
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);
}
