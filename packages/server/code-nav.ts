/**
 * Code navigation — Bun runtime adapter and request handler.
 */

import {
  CODE_NAV_MAX_FILE_BYTES,
  resolveCodeNav,
  resolveCodeNavHover,
  validateCodeNavRequest,
  extractChangedFiles,
} from "@plannotator/shared/code-nav";
import type {
  CodeNavCorpus,
  CodeNavRequest,
  CodeNavRuntime,
  CodeNavResponse,
  CodeNavHoverResponse,
} from "@plannotator/shared/code-nav";
import { readContainedText } from "@plannotator/shared/patch-backing";

import { runtime as gitRuntime } from "./git";

export type {
  CodeNavCorpus,
  CodeNavRequest,
  CodeNavResponse,
  CodeNavHoverResponse,
};

const bunCodeNavRuntime: CodeNavRuntime = {
  async runCommand(command, args, options) {
    let proc;
    try {
      proc = Bun.spawn([command, ...args], {
        ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch {
      return { stdout: "", stderr: "command not found", exitCode: 127 };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    if (options?.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        proc.kill();
      }, options.timeoutMs);
    }

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    if (timer) {
      clearTimeout(timer);
    }
    return {
      stdout,
      stderr,
      exitCode,
      interrupted: timedOut || proc.signalCode !== null,
    };
  },

  readFile: (path, options) =>
    readContainedText(
      gitRuntime,
      options?.cwd ?? process.cwd(),
      path,
      CODE_NAV_MAX_FILE_BYTES
    ),
  git: gitRuntime,
};

export const handleCodeNavResolve = async (
  req: Request,
  corpus: CodeNavCorpus,
  changedFiles: string[]
): Promise<Response> => {
  try {
    const body = (await req.json()) as CodeNavRequest;
    const error = validateCodeNavRequest(body);
    if (error) {
      return Response.json({ error }, { status: 400 });
    }

    const result = await resolveCodeNav(
      bunCodeNavRuntime,
      body,
      corpus,
      changedFiles
    );

    return Response.json(result);
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Code navigation failed",
      },
      { status: 500 }
    );
  }
};

/**
 * Hover card resolution. A separate handler from {@link handleCodeNavResolve}
 * on purpose: the two answer different shapes, and Cmd+click's handler stays
 * untouched by construction.
 */
export const handleCodeNavHover = async (
  req: Request,
  corpus: CodeNavCorpus,
  changedFiles: string[]
): Promise<Response> => {
  try {
    const body = (await req.json()) as CodeNavRequest;
    const error = validateCodeNavRequest(body);
    if (error) {
      return Response.json({ error }, { status: 400 });
    }

    const result = await resolveCodeNavHover(
      bunCodeNavRuntime,
      body,
      corpus,
      changedFiles
    );

    return Response.json(result);
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Code navigation failed",
      },
      { status: 500 }
    );
  }
};

export { extractChangedFiles };
