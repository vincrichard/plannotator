/**
 * Inline discussion threads in `plannotator review --patch-file`.
 *
 * A patch review used to report `supported: false`, which is what makes the
 * browser fall back to the separate Ask AI panel. The reviewer launched it
 * from the same agent session as any other review, so it must follow the same
 * supported / available / reason rules as a git review, and a question must
 * reach a fork of that session. The fork here is a real child process: a
 * stand-in `claude` on PATH that records what it was asked.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { fromCallback, attempts } from "@plannotator/ai/types";
import { z } from "zod";

import { startReviewServer } from "./review";
import { defined, rows, fields } from "./test-values";
import { getVcsContext } from "./vcs";

const { delimiter, join } = nodePath;

const PARENT_ID = "11111111-1111-4111-8111-111111111111";
const FORK_ID = "22222222-2222-4222-8222-222222222222";
const PATCH = [
  "diff --git a/src/pay.ts b/src/pay.ts",
  "--- a/src/pay.ts",
  "+++ b/src/pay.ts",
  "@@ -1,2 +1,4 @@",
  " import { gateway } from './gateway';",
  "-export const charge = () => gateway.post();",
  "+export function charge(amount: number) {",
  "+  return gateway.post(amount);",
  "+}",
  "",
].join("\n");

const dirs: string[] = [];
const ENV_KEYS = [
  "PATH",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_DISCUSSION_PROVIDER",
  "PLANNOTATOR_DISCUSSION_SESSION_ID",
  "PLANNOTATOR_REMOTE",
];
const savedEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]])
);

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-patch-discussion-"));
  dirs.push(dir);
  return dir;
};

/** A launching Claude session whose fork answers once and records its input. */
const launchFromClaude = (): {
  asked: () => { prompt: string; cwd: string; args: string[] };
} => {
  const root = tempDir();
  const record = join(root, "asked.json");
  mkdirSync(join(root, "bin"));
  writeFileSync(
    join(root, "bin", "claude"),
    `#!/usr/bin/env node
let prompt = '';
process.stdin.on('data', chunk => { prompt += chunk; }).on('end', () => {
  require('node:fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ prompt, cwd: process.cwd(), args: process.argv.slice(2) }));
  for (const event of [
    { type: 'system', subtype: 'init', session_id: '${FORK_ID}' },
    { type: 'result', subtype: 'success', session_id: '${FORK_ID}', result: 'It now takes the amount.' },
  ]) process.stdout.write(JSON.stringify(event) + '\\n');
});
`,
    { mode: 0o700 }
  );
  process.env.PATH = `${join(root, "bin")}${delimiter}${savedEnv.PATH}`;
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  process.env.PLANNOTATOR_DISCUSSION_PROVIDER = "claude";
  process.env.PLANNOTATOR_DISCUSSION_SESSION_ID = PARENT_ID;
  process.env.PLANNOTATOR_REMOTE = "0";
  delete process.env.PLANNOTATOR_AI;
  return {
    asked: () =>
      z
        .object({
          prompt: z.string(),
          cwd: z.string(),
          args: z.array(z.string()),
        })
        .parse(JSON.parse(readFileSync(record, "utf-8"))),
  };
};

type Server = Awaited<ReturnType<typeof startReviewServer>>;
type ServerOptions = Parameters<typeof startReviewServer>[0];

const startPatchReview = async (
  extra: Partial<ServerOptions> = {}
): Promise<Server> =>
  await startReviewServer({
    rawPatch: PATCH,
    gitRef: "reading.diff",
    diffType: "static-patch",
    origin: "claude-code",
    htmlContent: "<html></html>",
    ...extra,
  });

const discussionsOf = async (server: Server) => {
  const response3 = await fetch(`${server.url}/api/review-discussions`);
  return fields(await response3.json());
};

const ask = async (server: Server, body: Record<string, unknown> = {}) => {
  const response = await fetch(`${server.url}/api/diff`);
  const { serverSession, snapshotId } = fields(await response.json());
  const created = await fetch(`${server.url}/api/review-discussions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      serverSession,
      snapshotId,
      id: "question-1",
      text: "Why does charge take an amount?",
      anchor: { filePath: "src/pay.ts", lineStart: 2, lineEnd: 2, side: "new" },
      ...body,
    }),
  });
  for await (const _ of attempts((attempt) => attempt < 200)) {
    const { threads } = await discussionsOf(server);
    if (rows(threads)[0] && defined(rows(threads)[0]).status !== "answering") {
      return { status: created.status, thread: rows(threads)[0] };
    }
    await fromCallback((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  throw new Error(
    `No answer: ${created.status} ${JSON.stringify(await discussionsOf(server))}`
  );
};

const availability = async (server: Server) => {
  const { supported, available, provider, reason } =
    await discussionsOf(server);
  return { supported, available, provider, reason };
};

describe("static patch review discussions", () => {
  test("reports the same availability as a git review launched from the same session", async () => {
    const repo = tempDir();
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    const gitContext = await getVcsContext(repo, "git");
    const compare = async () => {
      const gitReview = await startReviewServer({
        rawPatch: PATCH,
        gitRef: "Working tree",
        diffType: "uncommitted",
        gitContext,
        origin: "claude-code",
        htmlContent: "<html></html>",
      });
      const patchReview = await startPatchReview();
      try {
        return {
          git: await availability(gitReview),
          patch: await availability(patchReview),
        };
      } finally {
        gitReview.stop();
        patchReview.stop();
      }
    };

    launchFromClaude();
    const launched = await compare();
    expect(launched.patch).toEqual({
      supported: true,
      available: true,
      provider: "claude",
      reason: undefined,
    });
    expect(launched.patch).toEqual(launched.git);

    // Without a parent session both stay `supported` (so neither falls back to
    // Ask AI) and both say what is missing.
    process.env.PLANNOTATOR_DISCUSSION_SESSION_ID = "";
    const orphaned = await compare();
    expect(orphaned.patch.supported).toBe(true);
    expect(orphaned.patch.available).toBe(false);
    expect(orphaned.patch).toEqual(orphaned.git);
  }, 20_000);

  test("a question is answered by a fork of the launching session, in the launch directory", async () => {
    const claude = launchFromClaude();
    const server = await startPatchReview();
    try {
      const { status, thread } = await ask(server);
      expect(status).toBe(201);
      expect(defined(thread).status).toBe("answered");
      expect(
        rows(defined(thread).messages).map((message) => [
          message.role,
          message.text,
        ])
      ).toEqual([
        ["user", "Why does charge take an amount?"],
        ["assistant", "It now takes the amount."],
      ]);
      const asked = claude.asked();
      expect(asked.args).toContain("--fork-session");
      expect(asked.args[asked.args.indexOf("--resume") + 1]).toBe(PARENT_ID);
      // Agent CLIs find a session by the directory it was launched from.
      expect(realpathSync(asked.cwd)).toBe(realpathSync(process.cwd()));
      expect(asked.prompt).toContain(
        "export function charge(amount: number) {"
      );
      // Nothing on disk was verified, so the fork must not be sent to read it.
      expect(asked.prompt).toContain("NOT the reviewed code");
      expect(asked.prompt).not.toContain("Read code if needed");
    } finally {
      server.stop();
    }
  }, 20_000);

  test("a verified checkout is named to the fork without becoming its directory or the review's", async () => {
    const claude = launchFromClaude();
    const checkout = tempDir();
    const server = await startPatchReview({
      patchBacking: { kind: "checkout", root: checkout },
    });
    try {
      const response2 = await fetch(`${server.url}/api/diff`);
      const diff = fields(await response2.json());
      // agentCwd is what turns on open-in-app and the other live-workspace actions.
      expect(diff.agentCwd).toBeUndefined();
      await ask(server);
      const asked = claude.asked();
      expect(asked.prompt).toContain(checkout);
      expect(asked.prompt).toContain("may not be applied");
      expect(realpathSync(asked.cwd)).toBe(realpathSync(process.cwd()));
    } finally {
      server.stop();
    }
  }, 20_000);
});
