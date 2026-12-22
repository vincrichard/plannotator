import { hasValue } from "@plannotator/core/project";

import { nonEmpty } from "./path-utils";
import type { ForkAnswer } from "./read-only-fork";
import { runJsonLines } from "./read-only-fork-process";

/** Print mode resumed with --fork-session, limited to Read, Glob and Grep. */
export const claudeAnswer: ForkAnswer = async (
  parent,
  sessionId,
  prompt,
  signal,
  remember,
  configuredExecutable,
  onActivity
) => {
  const executable = configuredExecutable ?? "claude";
  const env = { ...process.env };
  delete env.CLAUDECODE;
  return await runJsonLines({
    executable,
    cwd: parent.cwd,
    env,
    signal,
    input: prompt,
    label: "Claude discussion",
    hint: "check CLI authentication and session availability",
    args: [
      "--print",
      "--verbose",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--resume",
      sessionId ?? parent.sessionId,
      ...(hasValue(sessionId) ? [] : ["--fork-session"]),
      "--tools",
      "Read,Glob,Grep",
      "--allowedTools",
      "Read,Glob,Grep",
      "--permission-mode",
      "dontAsk",
      "--setting-sources",
      "",
      "--settings",
      '{"disableAllHooks":true}',
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--disable-slash-commands",
    ],
    onLine: (event) => {
      if (event.type === "system" && event.subtype === "init") {
        remember(event.session_id);
      }
      if (
        typeof event.type === "string" &&
        ["system", "assistant", "user", "stream_event", "result"].includes(
          event.type
        )
      ) {
        onActivity?.();
      }
      if (event.type !== "result") {
        return null;
      }
      remember(event.session_id);
      if (hasValue(event.is_error) || event.subtype !== "success") {
        throw new Error(
          nonEmpty(
            Array.isArray(event.errors) ? event.errors.join("\n") : undefined
          ) ?? "Claude did not complete its answer"
        );
      }
      if (typeof event.result !== "string") {
        throw new TypeError("Claude completed without a final answer");
      }
      return event.result;
    },
  });
};
