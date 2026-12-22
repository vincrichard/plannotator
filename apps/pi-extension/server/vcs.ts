import { spawn, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";

import { attempts, fromCallback } from "../generated/ai/types.ts";
import type { ReviewGitButlerRuntime } from "../generated/gitbutler-core.ts";
import { JJ_COLOR_FREE_ARGS } from "../generated/jj-core.ts";
import type { ReviewJjRuntime } from "../generated/jj-core.ts";
import {
  getGitContext as getGitContextCore,
  prepareGitCommand,
  runGitDiff as runGitDiffCore,
} from "../generated/review-core.ts";
import type {
  DiffResult,
  DiffType,
  GitBytesCommandResult,
  GitCommandResult,
  GitCommandOptions,
  GitContext,
  GitDiffOptions,
  PreparedGitCommand,
  ReviewGitRuntime,
} from "../generated/review-core.ts";
import {
  createGitButlerProvider,
  createGitProvider,
  createJjProvider,
  createVcsApi,
} from "../generated/vcs-core.ts";
import { isExecutableMode, required } from "../values.ts";

export {
  resolveAvailableDiffType,
  resolveInitialDiffType,
} from "../generated/vcs-core.ts";
export type { VcsSelection } from "../generated/vcs-core.ts";

/**
 * Process-group leaders of commands started with `interaction: "forbid"`
 * (#1553). Mirrors packages/server/git.ts: those run detached so a timeout can
 * kill the whole transport tree, but a server exiting mid-flight left the
 * git/ssh pair orphaned — the parent-side timer dies with the parent, so
 * nothing was ever going to reap them.
 *
 * POSIX only: the negative-pid group signal has no Windows equivalent, and the
 * timeout path already special-cases win32 with taskkill.
 */
const isolatedProcessGroups = new Set<number>();
let isolatedExitHookInstalled = false;

const reapIsolatedProcessGroups = (): void => {
  for (const pid of isolatedProcessGroups) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone, or the leader exited between the last read and here.
    }
  }
  isolatedProcessGroups.clear();
};

const trackIsolatedProcessGroup = (pid: number): (() => void) => {
  if (process.platform === "win32") {
    return () => {
      // Intentionally empty.
    };
  }
  if (!isolatedExitHookInstalled) {
    isolatedExitHookInstalled = true;
    // "exit" only: it runs on every process.exit(), and the callback must be
    // synchronous — process.kill is.
    process.on("exit", reapIsolatedProcessGroups);
  }
  isolatedProcessGroups.add(pid);
  return () => {
    isolatedProcessGroups.delete(pid);
  };
};

const runCommand = async (
  command: string,
  args: string[],
  notFoundMessage: string,
  options?: GitCommandOptions,
  preparedGitCommand?: PreparedGitCommand,
  commandEnvironment?: NodeJS.ProcessEnv,
  isolateProcessGroup = preparedGitCommand?.isolateProcessGroup ?? false
): Promise<GitCommandResult> => {
  const result = await runCommandBytes(
    command,
    args,
    notFoundMessage,
    options,
    preparedGitCommand,
    commandEnvironment,
    isolateProcessGroup
  );
  return {
    ...result,
    stdout: Buffer.from(
      result.stdout.buffer,
      result.stdout.byteOffset,
      result.stdout.byteLength
    ).toString("utf-8"),
  };
};

/**
 * The shared spawn: stdout comes back undecoded, so binary blobs (image
 * previews) survive intact; `runCommand` decodes it for every text caller.
 */
const runCommandBytes = async (
  command: string,
  args: string[],
  notFoundMessage: string,
  options?: GitCommandOptions,
  preparedGitCommand?: PreparedGitCommand,
  commandEnvironment?: NodeJS.ProcessEnv,
  isolateProcessGroup = preparedGitCommand?.isolateProcessGroup ?? false
): Promise<GitBytesCommandResult> =>
  await fromCallback((resolve) => {
    const proc = spawn(command, args, {
      cwd: options?.cwd,
      detached: isolateProcessGroup,
      env: preparedGitCommand?.env ?? commandEnvironment,
      stdio: [options?.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const isolatedPid = isolateProcessGroup ? proc.pid : undefined;
    const untrack =
      isolatedPid === undefined
        ? undefined
        : trackIsolatedProcessGroup(isolatedPid);

    let timer: ReturnType<typeof setTimeout> | undefined;
    if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (isolatedPid !== undefined && process.platform !== "win32") {
          try {
            process.kill(-isolatedPid, "SIGKILL");
            return;
          } catch {
            // Fall through when the process exited between the timer and signal.
          }
        }
        if (isolatedPid !== undefined && process.platform === "win32") {
          const killed = spawnSync(
            "taskkill.exe",
            ["/pid", String(isolatedPid), "/t", "/f"],
            { stdio: "ignore", windowsHide: true }
          );
          if (killed.status === 0) {
            return;
          }
        }
        proc.kill("SIGKILL");
      }, options.timeoutMs);
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    // Stop buffering AND kill at `maxOutputBytes`, so a command that can emit
    // an entire repository tree bounds real memory growth instead of being
    // measured and rejected after it is already held in full.
    let stdoutBytes = 0;
    let truncated = false;
    required(proc.stdout).on("data", (chunk: Buffer) => {
      if (truncated) {
        return;
      }
      stdoutBytes += chunk.byteLength;
      if (
        options?.maxOutputBytes !== undefined &&
        stdoutBytes > options.maxOutputBytes
      ) {
        truncated = true;
        proc.kill("SIGKILL");
        return;
      }
      stdoutChunks.push(chunk);
    });
    required(proc.stderr).on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    if (options?.stdin !== undefined) {
      // A timeout-killed process can reject the stdin write while close is
      // already being handled. Do not let that secondary EPIPE escape.
      required(proc.stdin).on("error", () => {
        // Intentionally empty.
      });
      required(proc.stdin).end(options.stdin);
    }

    proc.on("close", (code) => {
      if (timer) {
        clearTimeout(timer);
      }
      untrack?.();
      resolve({
        stdout: new Uint8Array(Buffer.concat(stdoutChunks)),
        stderr: Buffer.concat(stderrChunks).toString("utf-8"),
        exitCode: code ?? 1,
        ...(truncated ? { truncated: true } : {}),
      });
    });

    proc.on("error", () => {
      if (timer) {
        clearTimeout(timer);
      }
      untrack?.();
      resolve({
        stdout: new Uint8Array(0),
        stderr: notFoundMessage,
        exitCode: 1,
      });
    });
  });

export const reviewRuntime: ReviewGitRuntime = {
  async runGit(
    args: string[],
    options?: GitCommandOptions
  ): Promise<GitCommandResult> {
    const command = prepareGitCommand(args, options, process.env);
    return await runCommand(
      "git",
      command.args,
      "git not found",
      options,
      command
    );
  },

  async runGitBytes(
    args: string[],
    options?: GitCommandOptions
  ): Promise<GitBytesCommandResult> {
    const command = prepareGitCommand(args, options, process.env);
    return await runCommandBytes(
      "git",
      command.args,
      "git not found",
      options,
      command
    );
  },

  async readTextFile(filePath: string): Promise<string | null> {
    try {
      return await Promise.resolve(readFileSync(filePath, "utf-8"));
    } catch {
      return null;
    }
  },

  async readFileBytes(
    filePath: string,
    maxBytes: number
  ): Promise<Uint8Array | null> {
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(filePath, "r");
      const { size } = await handle.stat();
      const buffer = new Uint8Array(Math.min(size, maxBytes) + 1);
      let offset = 0;
      for await (const _attempt of attempts(() => offset < buffer.byteLength)) {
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
        // Intentionally empty.
      });
    }
  },

  async realPath(filePath: string): Promise<string | null> {
    try {
      return await realpath(filePath);
    } catch {
      return null;
    }
  },

  async getFileInfo(basePath, filePath) {
    const fullPath = path.resolve(basePath ?? "", filePath);
    try {
      const fileStat = lstatSync(fullPath);
      return await Promise.resolve({
        path: fullPath,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
        isFile: fileStat.isFile(),
        isSymbolicLink: fileStat.isSymbolicLink(),
        isExecutable: isExecutableMode(fileStat.mode),
      });
    } catch {
      return null;
    }
  },

  async readLink(filePath: string): Promise<string | null> {
    try {
      return await Promise.resolve(readlinkSync(filePath));
    } catch {
      return null;
    }
  },
};

export const jjRuntime: ReviewJjRuntime = {
  async runJj(
    args: string[],
    options?: { cwd?: string | undefined; timeoutMs?: number | undefined }
  ): Promise<GitCommandResult> {
    return await runCommand(
      "jj",
      [...JJ_COLOR_FREE_ARGS, ...args],
      "jj not found",
      options
    );
  },
  async runJjBytes(
    args: string[],
    options?: {
      cwd?: string | undefined;
      timeoutMs?: number | undefined;
      maxOutputBytes?: number | undefined;
    }
  ): Promise<GitBytesCommandResult> {
    return await runCommandBytes(
      "jj",
      [...JJ_COLOR_FREE_ARGS, ...args],
      "jj not found",
      options
    );
  },
};

/** Node Git + GitButler runtime used by the Pi review server. */
export const gitButlerRuntime: ReviewGitButlerRuntime = {
  ...reviewRuntime,
  async runBut(
    args: string[],
    options?: GitCommandOptions
  ): Promise<GitCommandResult> {
    return await runCommand(
      "but",
      args,
      "but not found",
      options,
      undefined,
      { ...process.env, NO_BG_TASKS: "1" },
      true
    );
  },
};

const api = createVcsApi([
  createJjProvider(jjRuntime, reviewRuntime),
  createGitButlerProvider(gitButlerRuntime),
  createGitProvider(reviewRuntime),
]);

export const detectVcs = api.detectVcs.bind(api);
export const detectManagedVcs = api.detectManagedVcs.bind(api);
export const vcsOwnsDiffType = api.vcsOwnsDiffType.bind(api);
export const getVcsContext = api.getVcsContext.bind(api);
export const detectRemoteDefaultCompareTarget =
  api.detectRemoteDefaultCompareTarget.bind(api);
export const prepareLocalReviewDiff = api.prepareLocalReviewDiff.bind(api);
export const runVcsDiff = api.runVcsDiff.bind(api);
export const getVcsFileContentsForDiff =
  api.getVcsFileContentsForDiff.bind(api);
export const getVcsFileBytesForDiff = api.getVcsFileBytesForDiff.bind(api);
export const getVcsDiffFingerprint = api.getVcsDiffFingerprint.bind(api);
export const canStageFiles = api.canStageFiles.bind(api);
export const stageFile = api.stageFile.bind(api);
export const unstageFile = api.unstageFile.bind(api);
export const resolveVcsCwd = api.resolveVcsCwd.bind(api);
export const vcsSupportsSnapshot = api.vcsSupportsSnapshot.bind(api);
export const materializeVcsSnapshot = api.materializeVcsSnapshot.bind(api);

export const getGitContext = async (cwd?: string): Promise<GitContext> =>
  await getGitContextCore(reviewRuntime, cwd);

export const runGitDiff = async (
  diffType: DiffType,
  defaultBranch = "main",
  cwd?: string,
  options?: GitDiffOptions
): Promise<DiffResult> =>
  await runGitDiffCore(reviewRuntime, diffType, defaultBranch, cwd, options);
