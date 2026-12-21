/**
 * `plannotator review --patch-file`, run as the real process: launched from
 * the repository a patch was made for (any folder of it), references reach
 * the rest of that repository; launched from anywhere else they stay within
 * the patch. Covers the direct command and the OpenCode bridge.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  removeStubbedHtml,
  stubHookDistHtml,
} from "../../../tests/helpers/hook-dist-stub";

const entry = resolve(import.meta.dir, "index.ts");
let stubs: string[] = [];
let root = "";
let patchFile = "";

beforeAll(() => {
  stubs = stubHookDistHtml();
  root = mkdtempSync(join(tmpdir(), "plannotator-patch-backing-cli-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(root, "elsewhere"));
  const git = (...args: string[]) => {
    const result = spawnSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd: repo, encoding: "utf-8" }
    );
    if (result.status !== 0) {
      throw new Error(result.stderr);
    }
    return result.stdout;
  };
  git("init", "-q");
  writeFileSync(join(repo, "src/pay.ts"), "export function charge() {}\n");
  writeFileSync(join(repo, "src/unchanged.ts"), "charge();\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  writeFileSync(
    join(repo, "src/pay.ts"),
    "export function charge(amount: number) {}\n"
  );
  patchFile = join(root, "change.patch");
  writeFileSync(patchFile, git("diff"));
  git("checkout", "-q", "--", ".");
});
afterAll(() => {
  removeStubbedHtml(stubs);
  rmSync(root, { recursive: true, force: true });
});

async function unchangedFileFrom(
  command: "review" | "opencode-review",
  cwd: string
): Promise<number> {
  const ready = join(mkdtempSync(join(root, "ready-")), "ready");
  const proc = Bun.spawn(
    [
      process.execPath,
      "run",
      entry,
      command,
      ...(command === "review" ? ["--patch-file", patchFile] : []),
    ],
    {
      cwd,
      env: {
        ...(process.env as Record<string, string>),
        PLANNOTATOR_CWD: cwd,
        PLANNOTATOR_DATA_DIR: join(root, "data"),
        PLANNOTATOR_READY_FILE: ready,
        PLANNOTATOR_PORT: "0",
        PLANNOTATOR_REMOTE: "0",
        PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
        PLANNOTATOR_AI: "disabled",
        PLANNOTATOR_SHARE: "disabled",
        PLANNOTATOR_UPDATE_CHECK: "0",
      },
      stdin:
        command === "review"
          ? "ignore"
          : new TextEncoder().encode(
              JSON.stringify({ arguments: `--patch-file ${patchFile}` })
            ),
      stdout: "pipe",
      stderr: "pipe",
    }
  );
  try {
    for (const deadline = Date.now() + 20_000; !existsSync(ready);) {
      if (proc.exitCode !== null || Date.now() > deadline) {
        throw new Error(
          `did not start: ${await new Response(proc.stderr).text()}`
        );
      }
      await Bun.sleep(25);
    }
    const readyLine = readFileSync(ready, "utf-8").split("\n")[0];
    if (readyLine === undefined) {
      throw new Error("Expected ready line");
    }
    const { port } = JSON.parse(readyLine) as { port: number };
    return (
      await fetch(
        `http://localhost:${port}/api/code-nav/file?path=src/unchanged.ts`
      )
    ).status;
  } finally {
    proc.kill();
    await proc.exited;
  }
}

describe("review --patch-file from the patch's repository", () => {
  for (const command of ["review", "opencode-review"] as const) {
    test(`${command} reads the repository it was launched in, and nothing from an unrelated folder`, async () => {
      expect(await unchangedFileFrom(command, join(root, "repo", "src"))).toBe(
        200
      );
      expect(await unchangedFileFrom(command, join(root, "elsewhere"))).toBe(
        400
      );
    }, 60_000);
  }
});
