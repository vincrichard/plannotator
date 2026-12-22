import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  parseT3HookCommand,
  t3HookCommand,
} from "@plannotator/shared/t3-hook-command";
import * as z from "zod";

import { configureT3Hook, hasPlanHookOverlap } from "./install-hook";
import { required, hasValue } from "./required.ts";

const settingsSchema = z.looseObject({
  hooks: z.looseObject({
    PreToolUse: z.array(
      z.looseObject({ hooks: z.array(z.looseObject({ command: z.string() })) })
    ),
  }),
});
const readSettings = (file: string) =>
  settingsSchema.parse(JSON.parse(readFileSync(file, "utf-8")));
const commandAt = (file: string, index: number) =>
  required(readSettings(file).hooks.PreToolUse[index]?.hooks[0]?.command);

const { join, resolve } = nodePath;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-t3-hook-settings-"));
  roots.push(root);
  const profile = join(root, "Claude's profile");
  mkdirSync(profile);
  return {
    file: join(profile, "settings.json"),
    executable: join(root, "bin", "plannotator"),
    dataDir: join(root, "Review data's home"),
  };
};

test("install updates only the T3 hook, preserving shared settings and mixed Bash hooks", () => {
  const { file, executable, dataDir } = fixture();
  const custom = { type: "command", command: "custom-check" };
  const original = {
    theme: "dark",
    permissions: { deny: ["Bash(rm *)"] },
    hooks: {
      PermissionRequest: [
        {
          matcher: "ExitPlanMode",
          hooks: [{ type: "command", command: "plannotator" }],
        },
      ],
      PreToolUse: [
        {
          matcher: "Bash",
          custom: true,
          hooks: [custom, { type: "command", command: "plannotator t3-hook" }],
        },
      ],
    },
  };
  const before = JSON.stringify(original);
  writeFileSync(file, before, { mode: 0o640 });
  expect(configureT3Hook(file, executable, dataDir, true)).toBe(true);
  const settings = readSettings(file);
  expect(settings.permissions).toEqual(original.permissions);
  expect(settings.hooks.PermissionRequest).toEqual(
    original.hooks.PermissionRequest
  );
  expect(settings.hooks.PreToolUse[0]).toEqual({
    matcher: "Bash",
    custom: true,
    hooks: [custom],
  });
  const command = commandAt(file, 1);
  expect(parseT3HookCommand(command)).toEqual({ executable });
  expect(statSync(file).mode % 0o1000).toBe(0o640);
  expect(readFileSync(`${file}.plannotator-t3.bak`, "utf-8")).toBe(before);
  expect(configureT3Hook(file, executable, dataDir, true)).toBe(false);
  expect(configureT3Hook(file, executable, dataDir, false)).toBe(true);
  expect(readSettings(file).hooks.PreToolUse).toEqual([
    { matcher: "Bash", custom: true, hooks: [custom] },
  ]);
  expect(configureT3Hook(file, executable, dataDir, false)).toBe(false);
});

test("remove without an installed hook writes nothing and malformed settings stay intact", () => {
  const { file, executable, dataDir } = fixture();
  expect(configureT3Hook(file, executable, dataDir, false)).toBe(false);
  expect(existsSync(file)).toBe(false);
  for (const before of [
    "{malformed",
    '{"hooks":{"PreToolUse":"custom"}}',
    '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":null}]}}',
  ]) {
    writeFileSync(file, before);
    expect(() => configureT3Hook(file, executable, dataDir, true)).toThrow();
    expect(readFileSync(file, "utf-8")).toBe(before);
  }
});

test("an optional T3 hook never creates a false plan-hook overlap, including compact mixed JSON", () => {
  const { file, executable, dataDir } = fixture();
  configureT3Hook(file, executable, dataDir, true);
  expect(hasPlanHookOverlap(file)).toBe(false);
  const settings = readSettings(file);
  settings.hooks.PermissionRequest = [
    {
      matcher: "ExitPlanMode",
      hooks: [{ type: "command", command: "plannotator" }],
    },
  ];
  writeFileSync(file, JSON.stringify(settings));
  expect(hasPlanHookOverlap(file)).toBe(true);
});

test("hook command quoting executes safely with spaces and apostrophes and pins its data directory", () => {
  const { executable, dataDir } = fixture();
  mkdirSync(join(executable, ".."), { recursive: true });
  writeFileSync(
    executable,
    '#!/bin/sh\nprintf "%s\\n%s\\n" "$PLANNOTATOR_DATA_DIR" "$1"\n',
    { mode: 0o755 }
  );
  const run = (entrypoint?: string) =>
    Bun.spawnSync(["/bin/sh", "-c", t3HookCommand(executable, dataDir)], {
      env: {
        PATH: "/usr/bin:/bin",
        ...(entrypoint === undefined
          ? {}
          : { CLAUDE_CODE_ENTRYPOINT: entrypoint }),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
  for (const entrypoint of ["sdk-ts", "sdk-py"]) {
    const result = run(entrypoint);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe(`${dataDir}\nt3-hook\n`);
  }
  // Every other Claude session: the shell answers, the binary never starts.
  for (const entrypoint of ["cli", "claude-desktop", "", undefined]) {
    const result = run(entrypoint);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("");
  }
  expect(
    parseT3HookCommand(
      `${t3HookCommand(executable, dataDir)} && echo unrelated`
    )
  ).toBeUndefined();
  expect(parseT3HookCommand("/other/custom-command t3-hook")).toBeUndefined();
  expect(
    parseT3HookCommand(
      'case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) /other/custom-command t3-hook;; esac'
    )
  ).toBeUndefined();
  // The ungated form earlier builds wrote is still recognized, so reinstall and uninstall replace it.
  expect(
    parseT3HookCommand(`PLANNOTATOR_DATA_DIR='/data' '${executable}' t3-hook`)
  ).toEqual({ executable });
});

test.skipIf(!hasValue(process.env.T3_TEST_EXECUTABLE))(
  "the compiled installer helper registers an executable hook and removes only its registration",
  () => {
    const { file, executable, dataDir } = fixture();
    mkdirSync(join(executable, ".."), { recursive: true });
    symlinkSync(resolve(required(process.env.T3_TEST_EXECUTABLE)), executable);
    const env = {
      HOME: join(file, ".."),
      PLANNOTATOR_DATA_DIR: dataDir,
      PATH: "/usr/bin:/bin",
    };
    const installed = Bun.spawnSync(
      [
        executable,
        "t3-hook",
        "install",
        "--settings",
        file,
        "--executable",
        executable,
      ],
      { env, stdout: "pipe", stderr: "pipe" }
    );
    expect(installed.exitCode).toBe(0);
    const command = commandAt(file, 0);
    const hook = (entrypoint: string) =>
      Bun.spawnSync(["/bin/sh", "-c", command], {
        env: { ...env, CLAUDE_CODE_ENTRYPOINT: entrypoint },
        stdin: Buffer.from(
          JSON.stringify({
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_use_id: "toolu_fixture",
            session_id: "fixture",
            cwd: join(file, ".."),
            tool_input: { command: "plannotator annotate notes.md --gate" },
          })
        ),
        stdout: "pipe",
        stderr: "pipe",
      });
    const hooked = hook("sdk-ts");
    expect(hooked.exitCode).toBe(0);
    expect(JSON.parse(hooked.stdout.toString())).toEqual({});
    const interactive = hook("cli");
    expect(interactive.exitCode).toBe(0);
    expect(interactive.stdout.toString()).toBe("");
    // The binary's own gate, for a hook registered without the shell's: `{}` before any startup work.
    const direct = Bun.spawnSync([executable, "t3-hook"], {
      env: { ...env, CLAUDE_CODE_ENTRYPOINT: "cli" },
      stdin: Buffer.from("not json"),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(direct.exitCode).toBe(0);
    expect(JSON.parse(direct.stdout.toString())).toEqual({});
    expect(direct.stderr.toString()).toBe("");
    const removed = Bun.spawnSync(
      [executable, "t3-hook", "remove", "--settings", file],
      { env, stdout: "pipe", stderr: "pipe" }
    );
    expect(removed.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({});
  }
);
