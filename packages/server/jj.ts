import { attempts } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import {
  JJ_COLOR_FREE_ARGS,
  detectJjWorkspace as detectJjWorkspaceCore,
  getJjContext as getJjContextCore,
  getJjFileContentsForDiff as getJjFileContentsForDiffCore,
  runJjDiff as runJjDiffCore,
} from "@plannotator/shared/jj-core";
import type { ReviewJjRuntime } from "@plannotator/shared/jj-core";
import type {
  DiffResult,
  DiffType,
  GitBytesCommandResult,
  GitCommandResult,
  GitContext,
  GitDiffOptions,
} from "@plannotator/shared/review-core";

import { readCappedBytes } from "./git";

export {
  JJ_TRUNK_REVSET,
  getJjDiffArgs,
  jjCompareTargetRevset,
  jjLineBaseRevset,
  parseJjBookmarkList,
  parseJjRemoteBookmarkList,
  parseRemoteBookmark,
  selectDefaultJjCompareTarget,
} from "@plannotator/shared/jj-core";

/**
 * Read stdout with a byte ceiling, killing the command the moment it is passed.
 *
 * Reading the whole stream and measuring it afterwards would let a command that
 * can emit an entire repository tree (a `--from root()` snapshot diff) grow
 * memory without limit before anything rejected it.
 */
const readCappedStdout = async (
  stream: ReadableStream<Uint8Array>,
  kill: () => void,
  maxOutputBytes: number | undefined
): Promise<{ stdout: string; truncated: boolean }> => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let stdout = "";
  let bytes = 0;
  let truncated = false;

  try {
    for await (const _ of attempts(() => true)) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      bytes += value.byteLength;
      if (maxOutputBytes !== undefined && bytes > maxOutputBytes) {
        truncated = true;
        break;
      }
      stdout += decoder.decode(value, { stream: true });
    }
  } finally {
    if (truncated) {
      reader.cancel().catch(() => {
        /* Nothing to do. */
      });
      kill();
    }
    stdout += decoder.decode();
  }

  return { stdout, truncated };
};

const runJj = async (
  args: string[],
  options?: {
    cwd?: string | undefined;
    timeoutMs?: number | undefined;
    maxOutputBytes?: number | undefined;
  }
): Promise<GitCommandResult> => {
  try {
    const proc = Bun.spawn(["jj", ...JJ_COLOR_FREE_ARGS, ...args], {
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
      stdout: "pipe",
      stderr: "pipe",
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    if (hasValue(options?.timeoutMs)) {
      timer = setTimeout(() => {
        proc.kill();
      }, options.timeoutMs);
    }

    const [captured, stderr, exitCode] = await Promise.all([
      readCappedStdout(
        proc.stdout,
        () => {
          proc.kill();
        },
        options?.maxOutputBytes
      ),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    if (timer) {
      clearTimeout(timer);
    }

    return captured.truncated
      ? { stdout: captured.stdout, stderr, exitCode, truncated: true }
      : { stdout: captured.stdout, stderr, exitCode };
  } catch {
    return { stdout: "", stderr: "jj not found", exitCode: 1 };
  }
};

const runJjBytes = async (
  args: string[],
  options?: {
    cwd?: string | undefined;
    timeoutMs?: number | undefined;
    maxOutputBytes?: number | undefined;
  }
): Promise<GitBytesCommandResult> => {
  try {
    const proc = Bun.spawn(["jj", ...JJ_COLOR_FREE_ARGS, ...args], {
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
      stdout: "pipe",
      stderr: "pipe",
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (hasValue(options?.timeoutMs)) {
      timer = setTimeout(() => {
        proc.kill();
      }, options.timeoutMs);
    }
    const [captured, stderr, exitCode] = await Promise.all([
      readCappedBytes(
        proc.stdout,
        () => {
          proc.kill();
        },
        options?.maxOutputBytes
      ),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timer) {
      clearTimeout(timer);
    }
    return captured.truncated
      ? { stdout: captured.bytes, stderr, exitCode, truncated: true }
      : { stdout: captured.bytes, stderr, exitCode };
  } catch {
    return { stdout: new Uint8Array(0), stderr: "jj not found", exitCode: 1 };
  }
};

export const runtime: ReviewJjRuntime = {
  runJj,
  runJjBytes,
};

export const detectJjWorkspace = async (cwd?: string): Promise<string | null> =>
  await detectJjWorkspaceCore(runtime, cwd);

export const getJjContext = async (cwd?: string): Promise<GitContext> =>
  await getJjContextCore(runtime, cwd);

export const runJjDiff = async (
  diffType: DiffType,
  defaultBranch: string,
  cwd?: string,
  options?: GitDiffOptions
): Promise<DiffResult> =>
  await runJjDiffCore(runtime, diffType, defaultBranch, cwd, options);

export const getJjFileContentsForDiff = async (
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath?: string,
  cwd?: string
): Promise<{ oldContent: string | null; newContent: string | null }> =>
  await getJjFileContentsForDiffCore(
    runtime,
    diffType,
    defaultBranch,
    filePath,
    oldPath,
    cwd
  );
