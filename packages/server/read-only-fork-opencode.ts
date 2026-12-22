import { execFile } from "node:child_process";
import type { ExecFileOptionsWithStringEncoding } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { hasValue, requireRecord, isRecord } from "@plannotator/core/project";

import { nonEmpty } from "./path-utils";
import type { ForkAnswer } from "./read-only-fork";
import { STARTUP_TIMEOUT_MS } from "./read-only-fork-process";

const execFileWithOutput = (
  command: string,
  args: string[],
  options: ExecFileOptionsWithStringEncoding,
  done: (error: Error | null, stdout: string) => void
) => {
  execFile(command, args, options, (failure, stdout, stderr) => {
    if (failure) {
      Object.assign(failure, { stderr });
    }
    done(failure, stdout);
  });
};
const exec = promisify(execFileWithOutput);
const READ_PERMISSIONS = [
  { action: "*", resource: "*", effect: "deny" },
  ...["read", "glob", "grep"].map((action) => ({
    action,
    resource: "*",
    effect: "allow",
  })),
];
type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => {
  if (!hasValue(value) || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("OpenCode returned an invalid API response");
  }
  return requireRecord(value);
};

/** Native OpenCode 2 API; owns its fork, never the shared server or parent execution. */
export const opencodeAnswer: ForkAnswer = async (
  parent,
  sessionId,
  prompt,
  signal,
  remember,
  configuredExecutable,
  onActivity
) => {
  const executable = configuredExecutable ?? "opencode";
  const api = async (
    method: string,
    path: string,
    body?: object,
    requestSignal: AbortSignal | null = signal
  ): Promise<JsonObject> => {
    const timeout = new AbortController();
    const timer = setTimeout(() => {
      timeout.abort(
        new Error("OpenCode API request timed out after 2 minutes")
      );
    }, STARTUP_TIMEOUT_MS);
    const combined = requestSignal
      ? AbortSignal.any([requestSignal, timeout.signal])
      : timeout.signal;
    try {
      if (
        body &&
        Buffer.byteLength(JSON.stringify(body), "utf-8") > 96 * 1024
      ) {
        throw new Error(
          "Question or context is too large for the OpenCode CLI. Select fewer lines or shorten the request."
        );
      }
      const stdout = await exec(
        executable,
        [
          "api",
          method,
          path,
          ...(body ? ["--data", JSON.stringify(body)] : []),
        ],
        {
          cwd: parent.cwd,
          encoding: "utf-8",
          signal: combined,
          maxBuffer: 4 * 1024 * 1024,
        }
      );
      if (!stdout.trim()) {
        return {};
      }
      const result = object(JSON.parse(stdout));
      if (typeof result._tag === "string") {
        throw new TypeError(
          typeof result.message === "string" ? result.message : result._tag
        );
      }
      return result;
    } catch (error) {
      combined.throwIfAborted();
      const stderr =
        isRecord(error) && typeof error.stderr === "string"
          ? error.stderr.trim()
          : undefined;
      throw new Error(
        `OpenCode request failed: ${nonEmpty(stderr) ?? (error instanceof Error ? error.message : String(error))}`,
        { cause: error }
      );
    } finally {
      clearTimeout(timer);
    }
  };
  const checkFork = (data: JsonObject) => {
    if (object(data.fork).sessionID !== parent.sessionId) {
      throw new Error(
        "OpenCode did not return a fork of the launching session"
      );
    }
    return remember(data.id);
  };
  signal.throwIfAborted();
  const forkResponse = hasValue(sessionId)
    ? await api("get", `/api/session/${sessionId}`)
    : await api("post", `/api/session/${parent.sessionId}/fork`, {});
  const fork = object(forkResponse.data);
  const id = checkFork(fork);
  const path = `/api/session/${id}`;
  onActivity?.();
  // Session rules take precedence over inherited/global permissions, with the last match winning.
  await api("patch", path, { permissions: READ_PERMISSIONS });
  const result2 = await api("get", path);
  const locked = object(result2.data);
  checkFork(locked);
  if (JSON.stringify(locked.permissions) !== JSON.stringify(READ_PERMISSIONS)) {
    throw new Error("OpenCode did not apply the read-only fork permissions");
  }
  onActivity?.();
  const messages = async (cursor?: string) => {
    const query = hasValue(cursor)
      ? `cursor=${encodeURIComponent(cursor)}&limit=100`
      : "order=desc&limit=100";
    const page = await api("get", `${path}/message?${query}`);
    if (!Array.isArray(page.data)) {
      throw new TypeError("OpenCode returned invalid session messages");
    }
    return { data: page.data.map(object), next: object(page.cursor).next };
  };
  const result3 = await messages();
  const baseline = result3.data[0]?.id;
  let admitted = false;
  let completed = false;
  try {
    signal.throwIfAborted();
    // Finish admission even on cancellation so interrupt cannot race a prompt still being accepted.
    admitted = true;
    const result4 = await api("post", `${path}/prompt`, { text: prompt }, null);
    const question = object(result4.data);
    if (
      typeof question.id !== "string" ||
      !/^msg_[a-zA-Z0-9_-]+$/u.test(question.id) ||
      question.sessionID !== id
    ) {
      throw new Error("OpenCode returned an invalid question identity");
    }
    signal.throwIfAborted();
    onActivity?.();
    let previous = "";
    for await (const _poll of polls()) {
      const current: JsonObject[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      let found = false;

      const readPages = async () => {
        for await (const _page of polls()) {
          const page = await messages(cursor);
          for (const message of page.data) {
            if (message.id === question.id) {
              found = true;
              break;
            }
            if (message.id === baseline) {
              break;
            }
            current.push(message);
          }
          if (found || page.data.some((message) => message.id === baseline)) {
            break;
          }
          cursor =
            typeof page.next === "string" && page.next ? page.next : undefined;
          if (hasValue(cursor) && cursors.has(cursor)) {
            throw new Error("OpenCode returned a repeated message cursor");
          }
          if (hasValue(cursor)) {
            cursors.add(cursor);
          }
          if (!hasValue(cursor)) {
            break;
          }
        }
      };
      await readPages();

      signal.throwIfAborted();
      if (found) {
        const fingerprint = JSON.stringify(current);
        if (fingerprint !== previous) {
          previous = fingerprint;
          onActivity?.();
        }
        if (current.some((message) => message.type === "user")) {
          throw new Error(
            "OpenCode fork received another question while answering"
          );
        }
        const idle = current.find((message) => message.type === "idle");
        if (idle) {
          const readAnswer = () => {
            if (idle.outcome !== "succeeded") {
              throw new Error(
                typeof object(idle.error ?? {}).message === "string"
                  ? String(object(idle.error).message)
                  : "OpenCode answer did not complete"
              );
            }
            const answer = current.find(
              (message) => message.type === "assistant"
            );
            if (
              !answer ||
              answer.finish !== "stop" ||
              typeof object(answer.time).completed !== "number" ||
              hasValue(answer.error) ||
              !Array.isArray(answer.content)
            ) {
              throw new Error("OpenCode completed without a final answer");
            }
            const text = answer.content
              .map(object)
              .filter(
                (part) => part.type === "text" && typeof part.text === "string"
              )
              .map((part) => part.text)
              .join("\n");
            if (!text.trim()) {
              throw new Error("OpenCode completed without a final answer");
            }

            return text;
          };
          const text = readAnswer();
          completed = true;
          return text;
        }
      }
      await delay(1000, undefined, { signal });
    }
    throw new Error("OpenCode polling stopped");
  } finally {
    if (admitted && !completed) {
      // Interrupt only the verified child, including on transport failure; keep it for follow-ups.
      await api("post", `${path}/interrupt`, {}, null).catch(() => {
        /* Nothing to do. */
      });
    }
  }
};
const polls = async function* polls() {
  for (let index = 0; ; index += 1) {
    yield index;
  }
};
