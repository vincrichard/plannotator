import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { link, lstat, open, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import nodePath from "node:path";

import { hasText, ignore } from "../hooks/mod/values";

export interface AnnotateOutcome {
  feedback: string;
  exit?: boolean;
  approved?: boolean;
  /** The editor's Done with nothing to send. Read only by the host result
   *  record; stdout, `--json` and the strict gate keep `feedback` as is. */
  nothingToSend?: boolean;
  /** The submitted annotations; the non-strict `--json` record reports their count. */
  annotations?: unknown[];
}

/**
 * Exit code for gate errors, following the grep convention:
 * `0` = approved, `1` = negative human outcome (annotated/dismissed under
 * `--require-approval`), `2` = the gate itself was misconfigured, could not
 * start, or could not publish its result file (usage, startup, validation, and
 * publication failures). Exit `2` never reports a reviewer outcome; when the
 * decision itself completed, the stdout record is still emitted before exiting.
 */
export const STRICT_GATE_ERROR_EXIT_CODE = 2;

export interface StrictAnnotateFlags {
  requireApproval: boolean;
  resultFile?: string | undefined;
}

/**
 * True when the invocation carries a strict flag (`--require-approval` /
 * `--result-file`, neither of which the CLI accepts without `--gate --json`).
 *
 * Strict invocations own the exit-code contract below, which is why tolerant
 * annotate argument resolution is bypassed for them: quietly annotating a
 * later argument because the first one was a typo would let a gate publish
 * "approved" for a document the caller never named. A typo must keep exiting
 * 2 here. This predicate is the single definition both the exit-code path
 * and the tolerance bypass read, so the two can never drift.
 */
export const isStrictAnnotateInvocation = (
  flags: StrictAnnotateFlags
): boolean => flags.requireApproval || hasText(flags.resultFile);

/**
 * Exit code for an annotate startup failure (missing path, unreachable URL,
 * empty folder, ambiguous name, missing file, oversized file).
 *
 * Legacy invocations keep exiting `1`. Under a strict flag, `1` is reserved for
 * "the reviewer did not approve", so a startup failure must exit with the gate
 * error code instead — otherwise automation reads a typo'd path as a rejection.
 */
export const annotateStartupFailureExitCode = (
  strict: StrictAnnotateFlags
): number =>
  isStrictAnnotateInvocation(strict) ? STRICT_GATE_ERROR_EXIT_CODE : 1;

export const serializeStrictAnnotateResult = (
  result: AnnotateOutcome
): string => {
  if (result.approved === true) {
    return JSON.stringify({
      decision: "approved",
      ...(result.feedback ? { feedback: result.feedback } : {}),
    });
  }
  if (result.exit === true) {
    return JSON.stringify({ decision: "dismissed" });
  }
  return JSON.stringify({
    decision: "annotated",
    feedback: result.feedback || "",
  });
};

export const annotateOutcomeExitCode = (
  result: AnnotateOutcome,
  requireApproval: boolean
): number => (requireApproval && result.approved !== true ? 1 : 0);

export const resolveResultFilePath = (
  resultFile: string,
  invocationCwd: string
): string => nodePath.resolve(invocationCwd, resultFile);

export const assertResultPathAvailable = async (
  resultFile: string
): Promise<void> => {
  let destinationExists = existsSync(resultFile);
  if (!destinationExists) {
    try {
      await lstat(resultFile);
      destinationExists = true;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      ) {
        throw error;
      }
    }
  }
  if (destinationExists) {
    throw new Error(`Result file already exists: ${resultFile}`);
  }
  const parent = nodePath.dirname(resultFile);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    throw new Error(`Result file parent does not exist: ${parent}`);
  }
};

interface ResultFileOperations {
  open: typeof open;
  link: typeof link;
  unlink: typeof unlink;
  write: (handle: FileHandle, contents: string) => Promise<unknown>;
}

const defaultResultFileOperations: ResultFileOperations = {
  open,
  link,
  unlink,
  write: async (handle, contents) => {
    await handle.writeFile(contents, "utf-8");
  },
};

export const writeAnnotateResultFile = async (
  resultFile: string,
  serialized: string,
  operations: ResultFileOperations = defaultResultFileOperations
): Promise<void> => {
  const temporary = nodePath.join(
    nodePath.dirname(resultFile),
    `.${nodePath.basename(resultFile)}.${process.pid}.${randomUUID()}.tmp`
  );
  let handle: FileHandle | null = null;
  try {
    handle = await operations.open(temporary, "wx", 0o600);
    await operations.write(handle, `${serialized}\n`);
    await handle.sync();
    await handle.close();
    handle = null;
    await operations.link(temporary, resultFile);
    await operations.unlink(temporary);
  } catch (error) {
    await handle?.close().catch(ignore);
    await operations.unlink(temporary).catch(ignore);
    throw error;
  }
};
