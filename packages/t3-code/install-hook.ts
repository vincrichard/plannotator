import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import {
  parseT3HookCommand,
  T3_SETTINGS_BACKUP_SUFFIX,
  t3HookCommand,
} from "@plannotator/shared/t3-hook-command";

import { requireRecord } from "./required.ts";

const { dirname, resolve } = nodePath;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? requireRecord(value)
    : undefined;

const readSettings = (
  file: string
): {
  settings: Record<string, unknown>;
  original?: string;
  mode: number;
} => {
  if (!existsSync(file)) {
    return { settings: {}, mode: 0o600 };
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Claude settings must be a regular JSON file: ${file}`);
  }
  const original = readFileSync(file, "utf-8");
  const settings = record(JSON.parse(original) as unknown);
  if (!settings) {
    throw new Error(`Claude settings must contain a JSON object: ${file}`);
  }
  return { settings, original, mode: stat.mode % 0o1000 };
};

const ownedHook = (value: unknown): boolean => {
  const hook = record(value);
  return (
    hook?.type === "command" &&
    typeof hook.command === "string" &&
    parseT3HookCommand(hook.command) !== undefined
  );
};

const removeOwnedHooks = (entries: unknown[]) => {
  let removed = false;
  const nextEntries: unknown[] = [];
  for (const value of entries) {
    const entry = record(value);
    if (entry?.matcher !== "Bash") {
      nextEntries.push(value);
      continue;
    }
    if (!Array.isArray(entry.hooks)) {
      throw new TypeError(
        "Claude Bash hooks must be an array; existing settings were preserved."
      );
    }
    const retained = entry.hooks.filter((hook) => !ownedHook(hook));
    if (retained.length === entry.hooks.length) {
      nextEntries.push(value);
      continue;
    }
    removed = true;
    const hasCustomFields = Object.keys(entry).some(
      (key) => key !== "matcher" && key !== "hooks"
    );
    if (retained.length || hasCustomFields) {
      nextEntries.push({ ...entry, hooks: retained });
    }
  }
  return { removed, nextEntries };
};
export const configureT3Hook = (
  file: string,
  executable: string,
  dataDir: string,
  enabled: boolean
): boolean => {
  const { settings, original, mode } = readSettings(file);
  const hooks = settings.hooks === undefined ? {} : record(settings.hooks);
  if (!hooks) {
    throw new Error(
      "Claude hooks must be an object; existing settings were preserved."
    );
  }
  const entries = hooks.PreToolUse === undefined ? [] : hooks.PreToolUse;
  if (!Array.isArray(entries)) {
    throw new TypeError(
      "Claude PreToolUse hooks must be an array; existing settings were preserved."
    );
  }
  const { removed, nextEntries } = removeOwnedHooks(entries);
  if (!enabled && !removed) {
    return false;
  }
  if (enabled) {
    nextEntries.push({
      matcher: "Bash",
      hooks: [
        {
          type: "command",
          command: t3HookCommand(resolve(executable), resolve(dataDir)),
          timeout: 10,
        },
      ],
    });
  }
  if (nextEntries.length) {
    hooks.PreToolUse = nextEntries;
  } else {
    delete hooks.PreToolUse;
  }
  if (Object.keys(hooks).length) {
    settings.hooks = hooks;
  } else {
    delete settings.hooks;
  }
  const next = `${JSON.stringify(settings, null, 2)}\n`;
  if (next === original) {
    return false;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (original !== undefined) {
    try {
      writeFileSync(file + T3_SETTINGS_BACKUP_SUFFIX, original, {
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST"
      )) {
        throw error;
      }
    }
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, next, { flag: "wx", mode });
    const current = existsSync(file) ? readFileSync(file, "utf-8") : undefined;
    if (current !== original) {
      throw new Error(
        "Claude settings changed during installation; retry without overwriting them."
      );
    }
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return true;
};

export const hasPlanHookOverlap = (file: string): boolean => {
  const { settings } = readSettings(file);
  const hooks = record(settings.hooks);
  if (!hooks) {
    return false;
  }
  const eventPairs: readonly (readonly [string, string])[] = [
    ["PermissionRequest", "ExitPlanMode"],
    ["PreToolUse", "EnterPlanMode"],
  ];
  for (const [event, matcher] of eventPairs) {
    const entries = hooks[event];
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const value of entries) {
      const entry = record(value);
      if (!entry || entry.matcher !== matcher || !Array.isArray(entry.hooks)) {
        continue;
      }
      if (
        entry.hooks.some((candidate) => {
          const hook = record(candidate);
          return (
            hook?.type === "command" &&
            typeof hook.command === "string" &&
            /\bplannotator(?:\.exe)?\b/u.test(hook.command)
          );
        })
      ) {
        return true;
      }
    }
  }
  return false;
};
