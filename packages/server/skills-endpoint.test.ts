import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
/**
 * /api/skills — end-to-end route wiring, both runtimes.
 *
 * Same class of guard as annotate.test.ts (#844): a handler that exists but is
 * not wired into a server's route table falls through to the SPA HTML
 * catch-all (plan/annotate) and the composer silently loses skill references.
 * This boots the real Bun and Pi plan + annotate servers — the four surfaces
 * that serve the comment composer — against isolated skill roots and asserts
 * the route answers with the real discovered catalog as JSON.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { inOrder } from "@plannotator/ai/types";
import { z } from "zod";

import {
  startAnnotateServer as startPiAnnotateServer,
  startPlanReviewServer as startPiPlanServer,
} from "../../apps/pi-extension/server";
// Distinct module key so unrelated mock.module() tests cannot replace the
// real server (same pattern as api-404-guard.test.ts).
import { startAnnotateServer as startBunAnnotateServer } from "./annotate.ts?skills-endpoint";
import { startPlannotatorServer as startBunPlanServer } from "./index";
import { registerCases } from "./test-values";

const { join } = nodePath;

const SPA_HTML = "<!doctype html><html><body>SPA fallback</body></html>";

let base = "";
let home = "";
let archivePath = "";
const ENV_KEYS = [
  "HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
  {};

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "plannotator-skills-endpoint-"));
  home = join(base, "home");
  archivePath = join(base, "plans");
  mkdirSync(home, { recursive: true });
  mkdirSync(archivePath, { recursive: true });

  // One model-invocable and one human-only skill in the isolated Claude root.
  const root = join(home, ".claude", "skills");
  for (const [name, fm] of [
    ["endpoint-skill", "description: A test skill."],
    ["endpoint-human-only", "disable-model-invocation: true"],
  ] as const) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\n${fm}\n---\n# ${name}\n`
    );
  }
  // A real file outside every skill root, for the traversal probe below.
  writeFileSync(join(home, "outside.md"), "must never be served");
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  process.env.CODEX_HOME = join(home, ".codex");
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  process.env.PLANNOTATOR_DATA_DIR = join(base, "data");
  delete process.env.PLANNOTATOR_PORT;
  process.env.PLANNOTATOR_REMOTE = "0";
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = value;
    }
  }
});

const serverCases = [
  {
    name: "Bun plan",
    start: async () =>
      await startBunPlanServer({
        plan: "# Test Plan",
        origin: "claude-code",
        htmlContent: SPA_HTML,
        mode: "archive",
        customPlanPath: archivePath,
      }),
  },
  {
    name: "Bun annotate",
    start: async () =>
      await startBunAnnotateServer({
        markdown: "# Test Document",
        filePath: join(tmpdir(), "test.md"),
        origin: "claude-code",
        htmlContent: SPA_HTML,
      }),
  },
  {
    name: "Pi plan",
    start: async () =>
      await startPiPlanServer({
        plan: "# Test Plan",
        origin: "pi",
        htmlContent: SPA_HTML,
        mode: "archive",
        customPlanPath: archivePath,
      }),
  },
  {
    name: "Pi annotate",
    start: async () =>
      await startPiAnnotateServer({
        markdown: "# Test Document",
        filePath: join(tmpdir(), "test.md"),
        origin: "pi",
        htmlContent: SPA_HTML,
      }),
  },
] as const;

describe("GET /api/skills route wiring", () => {
  registerCases(serverCases, (serverCase) => {
    test(`${serverCase.name}: served as JSON with the discovered catalog, not the SPA catch-all`, async () => {
      const server = await serverCase.start();
      try {
        const response = await fetch(`${server.url}/api/skills`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain(
          "application/json"
        );

        const body = z
          .looseObject({
            skills: z
              .looseObject({
                name: z.string(),
                root: z.string(),
                humanOnly: z.boolean(),
              })
              .array(),
          })
          .parse(await response.json());
        expect(Array.isArray(body.skills)).toBe(true);
        const byName = new Map(body.skills.map((s) => [s.name, s]));
        expect(byName.get("endpoint-skill")).toMatchObject({
          root: "claude",
          humanOnly: false,
          description: "A test skill.",
          dir: join(home, ".claude", "skills", "endpoint-skill"),
        });
        expect(byName.get("endpoint-human-only")).toMatchObject({
          root: "claude",
          humanOnly: true,
          dir: join(home, ".claude", "skills", "endpoint-human-only"),
        });
      } finally {
        await server.stop();
      }
    });
  });
});

describe("GET /api/skills/content route wiring", () => {
  registerCases(serverCases, (serverCase) => {
    test(`${serverCase.name}: serves the frontmatter-stripped body, 404s the unknown, rejects traversal`, async () => {
      const server = await serverCase.start();
      try {
        const dir = join(home, ".claude", "skills", "endpoint-human-only");
        const ok = await fetch(
          `${server.url}/api/skills/content?name=endpoint-human-only`
        );
        expect(ok.status).toBe(200);
        expect(ok.headers.get("content-type")).toContain("application/json");
        const body = z
          .looseObject({ skill: z.record(z.string(), z.unknown()) })
          .parse(await ok.json());
        expect(body.skill).toMatchObject({
          name: "endpoint-human-only",
          dir,
          path: join(dir, "SKILL.md"),
          content: "# endpoint-human-only",
          truncated: false,
          humanOnly: true,
        });

        const missing = await fetch(
          `${server.url}/api/skills/content?name=nope`
        );
        expect(missing.status).toBe(404);

        // Traversal: a name is only ever MATCHED against discovered skills,
        // never used as a path — outside.md must be unreachable.
        for await (const name of inOrder([
          "../../outside.md",
          "..%2F..%2Foutside.md",
          "/etc/hosts",
        ])) {
          const res = await fetch(
            `${server.url}/api/skills/content?name=${encodeURIComponent(name)}`
          );
          expect(res.status).toBe(404);
          expect(await res.text()).not.toContain("must never be served");
        }
      } finally {
        await server.stop();
      }
    });
  });
});
