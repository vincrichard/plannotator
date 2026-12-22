import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { hasValue } from "../types.ts";

type Platform = NodeJS.Platform;
type ExistsFn = (path: string) => boolean;
type TaskkillFn = (
  command: string,
  args: string[],
  options: { stdio: "ignore"; windowsHide: boolean }
) => { status: number | null; error?: Error };

const WINDOWS_EXECUTABLE_EXTENSIONS = [".cmd", ".exe", ".bat", ".com"] as const;
const WINDOWS_SHELL_EXTENSIONS = new Set([".cmd", ".bat"]);

const trimCommandPath = (commandPath: string): string => commandPath.trim();

const getKnownWindowsExtension = (commandPath: string): string | null => {
  const match = /\.(?<extension>cmd|exe|bat|com)$/iu.exec(
    trimCommandPath(commandPath)
  );
  return hasValue(match?.[1]) ? `.${match[1].toLowerCase()}` : null;
};

export const resolveWindowsCommandShim = (
  commandPath: string,
  platform: Platform = process.platform,
  exists: ExistsFn = existsSync
): string => {
  const candidate = trimCommandPath(commandPath);
  if (
    !candidate ||
    platform !== "win32" ||
    hasValue(getKnownWindowsExtension(candidate))
  ) {
    return candidate;
  }

  for (const ext of WINDOWS_EXECUTABLE_EXTENSIONS) {
    const pathWithExtension = `${candidate}${ext}`;
    if (exists(pathWithExtension)) {
      return pathWithExtension;
    }
  }

  return candidate;
};

export const resolveCommandFromWhichOutput = (
  output: string,
  platform: Platform = process.platform,
  exists: ExistsFn = existsSync
): string | null => {
  const candidates = output
    .split(/\r?\n/u)
    .map(trimCommandPath)
    .filter(Boolean);

  if (candidates.length === 0) {
    return null;
  }
  if (platform !== "win32") {
    return candidates[0] ?? null;
  }

  for (const candidate of candidates) {
    const resolved = resolveWindowsCommandShim(candidate, platform, exists);
    if (hasValue(getKnownWindowsExtension(resolved))) {
      return resolved;
    }
  }

  return (
    resolveWindowsCommandShim(candidates[0] ?? "", platform, exists) || null
  );
};

export const shouldSpawnViaShell = (
  commandPath: string,
  platform: Platform = process.platform
): boolean => {
  if (platform !== "win32") {
    return false;
  }
  const ext = getKnownWindowsExtension(commandPath);
  return hasValue(ext) ? WINDOWS_SHELL_EXTENSIONS.has(ext) : false;
};

const quoteWindowsShellArg = (arg: string): string => {
  if (!arg || /[\s"&()^|<>]/u.test(arg)) {
    return `"${arg.replaceAll('"', '\\"')}"`;
  }
  return arg;
};

export const buildWindowsCommandScriptSpawnCommand = (
  commandPath: string,
  args: string[],
  platform: Platform = process.platform,
  comspec: string | undefined = process.env.ComSpec
): [string, ...string[]] | null => {
  if (!shouldSpawnViaShell(commandPath, platform)) {
    return null;
  }

  return [
    (comspec ?? "") || "cmd.exe",
    "/d",
    "/s",
    "/c",
    [commandPath, ...args].map(quoteWindowsShellArg).join(" "),
  ];
};

export const killWindowsProcessTree = (
  pid: number | null | undefined,
  platform: Platform = process.platform,
  runTaskkill: TaskkillFn = spawnSync
): boolean => {
  if (
    platform !== "win32" ||
    typeof pid !== "number" ||
    !Number.isFinite(pid) ||
    pid <= 0
  ) {
    return false;
  }

  const result = runTaskkill("taskkill", ["/pid", String(pid), "/t", "/f"], {
    stdio: "ignore",
    windowsHide: true,
  });
  return !result.error && result.status === 0;
};
