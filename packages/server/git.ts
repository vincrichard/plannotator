import { lstat, open, readlink, realpath } from "node:fs/promises";
/**
 * Git utilities for code review
 *
 * Centralized git operations for diff collection and branch detection.
 * Used by both Claude Code hook and OpenCode plugin.
 */
import nodePath from "node:path";

import { attempts } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import {
  getCurrentBranch as getCurrentBranchCore,
  getDefaultBranch as getDefaultBranchCore,
  getWorktrees as getWorktreesCore,
  getGitContext as getGitContextCore,
  getFileContentsForDiff as getFileContentsForDiffCore,
  gitAddFile as gitAddFileCore,
  gitResetFile as gitResetFileCore,
  prepareGitCommand,
  runGitDiff as runGitDiffCore,
  runGitDiffWithContext as runGitDiffWithContextCore,
} from "@plannotator/shared/review-core";
import type {
  DiffResult,
  DiffType,
  GitBytesCommandResult,
  GitCommandResult,
  GitCommandOptions,
  GitContext,
  GitDiffOptions,
  ReviewGitRuntime,
  WorktreeInfo,
} from "@plannotator/shared/review-core";

const { resolve: resolvePath } = nodePath;

export type {
  DiffOption,
  DiffType,
  DiffResult,
  GitContext,
  GitDiffOptions,
  WorktreeInfo,
} from "@plannotator/shared/review-core";

/**
 * Process-group leaders of git commands started with `interaction: "forbid"`
 * (#1553). Those run detached in their own group so a timeout can kill the
 * whole transport tree — but a server that exits while one is still in flight
 * left the git/ssh pair orphaned: the parent-side timer dies with the parent,
 * so nothing was ever going to reap them. On a smartcard-backed SSH setup the
 * orphan keeps the agent busy long after the review window closed.
 *
 * POSIX only: the negative-pid group signal has no Windows equivalent, and the
 * timeout path already special-cases win32 with taskkill. A Windows exit is
 * left as it was rather than spawning a process from an exit handler.
 */
const isolatedGitGroups = new Set<number>();
let isolatedGitExitHookInstalled = false;

const reapIsolatedGitGroups = (): void => {
  for (const pid of isolatedGitGroups) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone, or the group leader exited between the last read and here.
    }
  }
  isolatedGitGroups.clear();
};

const trackIsolatedGitGroup = (pid: number): (() => void) => {
  if (process.platform === "win32") {
    return () => {
      /* Nothing to do. */
    };
  }
  if (!isolatedGitExitHookInstalled) {
    isolatedGitExitHookInstalled = true;
    // "exit" only: it runs on every process.exit(), which is where this
    // server's SIGINT/SIGTERM handling already routes, and the callback must
    // be synchronous — process.kill is.
    process.on("exit", reapIsolatedGitGroups);
  }
  isolatedGitGroups.add(pid);
  return () => {
    isolatedGitGroups.delete(pid);
  };
};

const runGit = async (
  args: string[],
  options?: GitCommandOptions
): Promise<GitCommandResult> => {
  const command = prepareGitCommand(args, options, process.env);
  const proc = Bun.spawn(["git", ...command.args], {
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    detached: command.isolateProcessGroup,
    ...(command.env === undefined ? {} : { env: command.env }),
    stdin:
      options?.stdin === undefined
        ? "ignore"
        : new TextEncoder().encode(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  const untrack = command.isolateProcessGroup
    ? trackIsolatedGitGroup(proc.pid)
    : undefined;

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (hasValue(options?.timeoutMs)) {
    timer = setTimeout(() => {
      if (command.isolateProcessGroup && process.platform !== "win32") {
        try {
          process.kill(-proc.pid, "SIGKILL");
          return;
        } catch {
          // Fall through when the process exited between the timer and signal.
        }
      }
      if (command.isolateProcessGroup && process.platform === "win32") {
        const killed = Bun.spawnSync(
          ["taskkill.exe", "/pid", String(proc.pid), "/t", "/f"],
          {
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            windowsHide: true,
          }
        );
        if (killed.exitCode === 0) {
          return;
        }
      }
      proc.kill("SIGKILL");
    }, options.timeoutMs);
  }

  // try/finally so a rejected stream read cannot leave the group leader in the
  // exit reaper's set (the node:http mirror untracks on both "close" and
  // "error" for the same reason): a stale pid there is a pid that could be
  // recycled before the process exits.
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, exitCode };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    untrack?.();
  }
};

/**
 * Drain a stream as raw bytes, stopping (and killing the producer) once
 * `maxBytes` is passed so an oversized blob is never held in full.
 */
export const readCappedBytes = async (
  stream: ReadableStream<Uint8Array>,
  kill: () => void,
  maxBytes: number | undefined
): Promise<{ bytes: Uint8Array; truncated: boolean }> => {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for await (const _ of attempts(() => true)) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        truncated = true;
        break;
      }
      chunks.push(value);
    }
  } finally {
    if (truncated) {
      reader.cancel().catch(() => {
        /* Nothing to do. */
      });
      kill();
    }
  }
  if (truncated) {
    return { bytes: new Uint8Array(0), truncated };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
};

/** The git runner with undecoded stdout and a hard `maxOutputBytes` ceiling (image blobs). */
const runGitBytes = async (
  args: string[],
  options?: GitCommandOptions
): Promise<GitBytesCommandResult> => {
  const command = prepareGitCommand(args, options, process.env);
  const proc = Bun.spawn(["git", ...command.args], {
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(command.env === undefined ? {} : { env: command.env }),
    stdin:
      options?.stdin === undefined
        ? "ignore"
        : new TextEncoder().encode(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (hasValue(options?.timeoutMs)) {
    timer = setTimeout(() => {
      proc.kill("SIGKILL");
    }, options.timeoutMs);
  }
  try {
    const [captured, stderr, exitCode] = await Promise.all([
      readCappedBytes(
        proc.stdout,
        () => {
          proc.kill("SIGKILL");
        },
        options?.maxOutputBytes
      ),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return captured.truncated
      ? { stdout: captured.bytes, stderr, exitCode, truncated: true }
      : { stdout: captured.bytes, stderr, exitCode };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

/** Read at most `maxBytes + 1` bytes, so a caller can tell "over the cap". */
export const readFileBytesCapped = async (
  path: string,
  maxBytes: number
): Promise<Uint8Array | null> => {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, "r");
    const { size } = await handle.stat();
    const buffer = new Uint8Array(Math.min(size, maxBytes) + 1);
    let offset = 0;
    for await (const _ of attempts(() => offset < buffer.byteLength)) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.byteLength - offset,
        null
      );
      if (bytesRead === 0) {
        break;
      }
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {
      /* Nothing to do. */
    });
  }
};

/** Bun-based git runtime. Exported for use with shared utilities (worktree, etc.) */
export const runtime: ReviewGitRuntime = {
  runGit,
  runGitBytes,
  readFileBytes: readFileBytesCapped,
  async realPath(path: string): Promise<string | null> {
    try {
      return await realpath(path);
    } catch {
      return null;
    }
  },
  async readTextFile(path: string): Promise<string | null> {
    try {
      return await Bun.file(path).text();
    } catch {
      return null;
    }
  },
  async getFileInfo(basePath, path) {
    const fullPath = resolvePath(basePath ?? "", path);
    try {
      const fileStat = await lstat(fullPath);
      return {
        path: fullPath,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
        isFile: fileStat.isFile(),
        isSymbolicLink: fileStat.isSymbolicLink(),
        isExecutable:
          (fileStat.mode
            .toString(8)
            .slice(-3)
            .search(/[1357]/u) >= 0
            ? 1
            : 0) !== 0,
      };
    } catch {
      return null;
    }
  },
  async readLink(path: string): Promise<string | null> {
    try {
      return await readlink(path);
    } catch {
      return null;
    }
  },
};

export const getCurrentBranch = async (): Promise<string> =>
  await getCurrentBranchCore(runtime);

export const getDefaultBranch = async (): Promise<string> =>
  await getDefaultBranchCore(runtime);

export const getWorktrees = async (): Promise<WorktreeInfo[]> =>
  await getWorktreesCore(runtime);

export const getGitContext = async (cwd?: string): Promise<GitContext> =>
  await getGitContextCore(runtime, cwd);

export const runGitDiff = async (
  diffType: DiffType,
  defaultBranch = "main",
  cwd?: string,
  options?: GitDiffOptions
): Promise<DiffResult> =>
  await runGitDiffCore(runtime, diffType, defaultBranch, cwd, options);

export const runGitDiffWithContext = async (
  diffType: DiffType,
  gitContext: GitContext,
  options?: GitDiffOptions
): Promise<DiffResult> =>
  await runGitDiffWithContextCore(runtime, diffType, gitContext, options);

export const getFileContentsForDiff = async (
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath?: string,
  cwd?: string
): Promise<{ oldContent: string | null; newContent: string | null }> =>
  await getFileContentsForDiffCore(
    runtime,
    diffType,
    defaultBranch,
    filePath,
    oldPath,
    cwd
  );

export const gitAddFile = async (
  filePath: string,
  cwd?: string
): Promise<void> => {
  await gitAddFileCore(runtime, filePath, cwd);
};

export const gitResetFile = async (
  filePath: string,
  cwd?: string
): Promise<void> => {
  await gitResetFileCore(runtime, filePath, cwd);
};

export {
  parseWorktreeDiffType,
  validateFilePath,
} from "@plannotator/shared/review-core";
