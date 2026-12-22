/**
 * `plannotator review <bitbucket PR URL>` end to end: a real spawn of the CLI
 * entry against the local fake Bitbucket API (tests/test-fixtures/bitbucket),
 * wired through PLANNOTATOR_BITBUCKET_API_URL. Covers what only the whole
 * chain proves: URL detection → auth → fetch → review server payload →
 * PR context → posting a review back to the platform.
 *
 * The CLI imports the built single-file HTML from ../dist at module load; the
 * API routes under test never serve it, so placeholders are created when a
 * real build is absent and removed afterwards.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  removeStubbedHtml,
  stubHookDistHtml,
} from "../../../tests/helpers/hook-dist-stub";
import { startFakeBitbucket } from "../../../tests/test-fixtures/bitbucket/fake-bitbucket";
import type { FakeBitbucket } from "../../../tests/test-fixtures/bitbucket/fake-bitbucket";
import { ignore } from "../hooks/mod/values";
import {
  at,
  holdsWithin,
  listOf,
  readRecord,
  recordFrom,
  textOf,
} from "../testing/helpers";

const serverDir = import.meta.dir;
const cliEntry = nodePath.join(serverDir, "index.ts");
const fixtures = nodePath.join(
  serverDir,
  "../../../tests/test-fixtures/bitbucket"
);
const TOKEN = "fake-token-for-cli-test-0987654321";
const EMAIL = "ada@example.invalid";

let stubs: string[] = [];
let workDir: string;
let fake: FakeBitbucket;
let proc: Bun.Subprocess | undefined;
let stderr = "";
let base = "";

const waitForReady = async (readyFile: string): Promise<string> => {
  let url = "";
  const ready = await holdsWithin(
    () => {
      if (!existsSync(readyFile)) {
        return false;
      }
      try {
        url = textOf(readRecord(readyFile).url);
        return true;
      } catch {
        // partially written
        return false;
      }
    },
    20_000,
    100
  );
  if (!ready) {
    throw new Error(`review server never became ready:\n${stderr}`);
  }
  return url;
};

const readStderr = async (
  stream: ReadableStream<Uint8Array>
): Promise<void> => {
  for await (const chunk of stream) {
    stderr += new TextDecoder().decode(chunk);
  }
};

/** The `body` of each comment in a list. */
const bodies = (comments: unknown): unknown[] =>
  listOf(comments).map((comment) => at(comment, "body"));

const post = async (body: unknown): Promise<Response> =>
  await fetch(`${base}/api/pr-action`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  stubs = stubHookDistHtml();
  workDir = mkdtempSync(nodePath.join(tmpdir(), "plannotator-bb-cli-"));
  fake = startFakeBitbucket({ email: EMAIL, token: TOKEN });
  const readyFile = nodePath.join(workDir, "ready.json");

  const cli = Bun.spawn(
    [
      process.execPath,
      cliEntry,
      "review",
      "https://bitbucket.org/ws/repo/pull-requests/1",
      "--no-local",
    ],
    {
      cwd: workDir,
      env: {
        ...process.env,
        PLANNOTATOR_CWD: workDir,
        PLANNOTATOR_DATA_DIR: nodePath.join(workDir, "data"),
        PLANNOTATOR_READY_FILE: readyFile,
        PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
        PLANNOTATOR_REMOTE: "0",
        PLANNOTATOR_AI: "disabled",
        PLANNOTATOR_BITBUCKET_API_URL: fake.apiUrl,
        PLANNOTATOR_BITBUCKET_EMAIL: EMAIL,
        PLANNOTATOR_BITBUCKET_TOKEN: TOKEN,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );
  proc = cli;
  readStderr(cli.stderr).catch(ignore);
  const url = await waitForReady(readyFile);
  base = url.replace(/\/$/u, "");
}, 30_000);

afterAll(async () => {
  if (proc) {
    try {
      await fetch(`${base}/api/exit`, { method: "POST" });
    } catch {
      /* already gone */
    }
    const exited = await Promise.race([
      proc.exited,
      Bun.sleep(5000).then(() => null),
    ]);
    if (exited === null) {
      proc.kill();
    }
  }
  fake?.stop();
  // Only the stubs this file wrote; never the dist folder (a build may be writing into it).
  removeStubbedHtml(stubs);
  rmSync(workDir, { recursive: true, force: true });
});

describe("plannotator review <bitbucket PR>", () => {
  test("serves the Bitbucket diff and PR metadata", async () => {
    const diff = await recordFrom(await fetch(`${base}/api/diff`));
    expect(diff.rawPatch).toBe(
      readFileSync(nodePath.join(fixtures, "diff.txt"), "utf-8")
    );
    expect(diff.gitRef).toBe("PR #1");
    expect(diff.prMetadata).toMatchObject({
      platform: "bitbucket",
      workspace: "ws",
      repo: "repo",
      number: 1,
      headSha: "c0a227ce2c516b48f1093561a903bf89f2b4282a",
    });
    expect(diff.platformUser).toBe("Ada Reviewer");
    // The token must never reach the browser or the terminal.
    expect(JSON.stringify(diff)).not.toContain(TOKEN);
    expect(stderr).not.toContain(TOKEN);
  });

  test("serves existing comments as the read-only PR context", async () => {
    const ctx = await recordFrom(await fetch(`${base}/api/pr-context`));
    expect(bodies(ctx.comments)).toContain(
      "General note from the API explorer."
    );
    const thread = listOf(ctx.reviewThreads).find(
      (item) => at(item, "id") === "873432728"
    );
    expect(bodies(at(thread, "comments"))).toEqual([
      "Inline on new line 9.",
      "Reply in thread.",
    ]);
  });

  test("expands context from file contents at the merge base and head", async () => {
    const res = await recordFrom(
      await fetch(`${base}/api/file-content?path=src/math.ts`)
    );
    expect(res.oldContent).not.toContain("mul");
    expect(res.newContent).toContain("export function mul");
  });

  test("posts inline comments + approve, then request changes, to Bitbucket", async () => {
    const approve = await post({
      action: "approve",
      body: "LGTM with one nit.",
      fileComments: [
        {
          path: "src/math.ts",
          line: 9,
          side: "RIGHT",
          body: "nit: `product`?",
        },
      ],
    });
    expect(approve.status).toBe(200);
    expect(at(await approve.json(), "submission")).toEqual({
      status: "complete",
    });

    const changes = await post({
      action: "request_changes",
      body: "Please add tests.",
      fileComments: [],
    });
    expect(changes.status).toBe(200);

    const posted = fake.requests
      .filter((r) => r.method === "POST")
      .map((r) => [
        r.path.replace("/2.0/repositories/ws/repo/pullrequests/1", ""),
        r.body,
      ]);
    // Inline comments before the general comment (#1583: newest-first feed).
    expect(posted).toEqual([
      [
        "/comments",
        {
          content: { raw: "nit: `product`?" },
          inline: { path: "src/math.ts", to: 9 },
        },
      ],
      ["/comments", { content: { raw: "LGTM with one nit." } }],
      ["/approve", undefined],
      ["/comments", { content: { raw: "Please add tests." } }],
      ["/request-changes", undefined],
    ]);
    expect(fake.requests.every((r) => r.auth === "basic")).toBe(true);
  });
});
