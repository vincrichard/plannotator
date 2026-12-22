import { hasValue } from "@plannotator/core/project";
import {
  CODE_NAV_MAX_FILE_BYTES,
  resolveCodeNav,
  resolveCodeNavHover,
  validateCodeNavRequest,
} from "@plannotator/shared/code-nav";
/**
 * Code navigation — Bun runtime adapter and request handler.
 */
import type {
  CodeNavCorpus,
  CodeNavRequest,
  CodeNavRuntime,
} from "@plannotator/shared/code-nav";
import { readContainedText } from "@plannotator/shared/patch-backing";

import { runtime as gitRuntime } from "./git";

export type {
  CodeNavCorpus,
  CodeNavRequest,
  CodeNavResponse,
  CodeNavHoverResponse,
} from "@plannotator/shared/code-nav";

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
    if (hasValue(options?.timeoutMs)) {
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

  readFile: async (path, options) =>
    await readContainedText(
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
    const body: unknown = await req.json();
    const error = validateCodeNavRequest(body);
    if (hasValue(error) || !isCodeNav(body)) {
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
    const body: unknown = await req.json();
    const error = validateCodeNavRequest(body);
    if (hasValue(error) || !isCodeNav(body)) {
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

export { extractChangedFiles } from "@plannotator/shared/code-nav";

const isCodeNav = (body: unknown): body is CodeNavRequest =>
  typeof body === "object" &&
  body !== null &&
  "symbol" in body &&
  typeof body.symbol === "string" &&
  "filePath" in body &&
  typeof body.filePath === "string" &&
  "side" in body &&
  (body.side === "old" || body.side === "new") &&
  "line" in body &&
  typeof body.line === "number" &&
  "charStart" in body &&
  typeof body.charStart === "number" &&
  (!("language" in body) || typeof body.language === "string");
