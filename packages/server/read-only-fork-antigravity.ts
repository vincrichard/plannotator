import { hasValue, isRecord } from "@plannotator/core/project";

import { nonEmpty } from "./path-utils";
import type { ForkAnswer } from "./read-only-fork";
import { runJsonLines } from "./read-only-fork-process";

/**
 * Deny rules hold in every agy mode and for its subagents; `--settings` is per run and never saved.
 * shortcut: agy has no rule or setting for `search_web`, so a question may reach Google Search; deny it once agy offers one.
 */
export const ANTIGRAVITY_READ_ONLY_SETTINGS = JSON.stringify({
  toolPermission: "request-review",
  allowNonWorkspaceAccess: false,
  enableTerminalSandbox: true,
  permissions: {
    allow: ["read_file(*)"],
    deny: [
      "write_file(*)",
      "command(*)",
      "mcp(*)",
      "read_url(*)",
      "execute_url(*)",
      "download_url(*)",
    ],
  },
});
const HINT = "check agy authentication and that the conversation exists";

/** The parent's ANTIGRAVITY_* variables point at its live language server; a fork must not act through it. */
const childEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("ANTIGRAVITY_")
    )
  );

const rpc = (rpcId: number, method: string, params: object) => ({
  jsonrpc: "2.0",
  id: rpcId,
  method,
  params,
});

/** Native ACP fork, then a print-mode turn on the fork under deny rules (ACP takes no settings). */
export const antigravityAnswer: ForkAnswer = async (
  parent,
  sessionId,
  prompt,
  signal,
  remember,
  configuredExecutable,
  onActivity
) => {
  const executable = configuredExecutable ?? "agy";
  signal.throwIfAborted();
  let id = sessionId;
  if (!hasValue(id)) {
    let forked: string | undefined;
    id = remember(
      await runJsonLines({
        executable,
        args: ["acp"],
        cwd: parent.cwd,
        env: childEnv(),
        label: "Antigravity fork",
        hint: HINT,
        signal,
        conversation: true,
        input: `${JSON.stringify(
          rpc(1, "initialize", { protocolVersion: 1, clientCapabilities: {} })
        )}\n`,
        onLine: (message, write) => {
          if (message.method !== undefined) {
            if (message.id !== undefined) {
              write({
                jsonrpc: "2.0",
                id: message.id,
                error: { code: -32_601, message: "Not supported" },
              });
            }
            return null;
          }
          if (message.id === 3) {
            return forked ?? null;
            // Closing saves the fork; a refused close does not undo it.
          }
          if (hasValue(message.error)) {
            throw new Error(
              nonEmpty(
                isRecord(message.error) &&
                  typeof message.error.message === "string"
                  ? message.error.message
                  : undefined
              ) ?? "Antigravity refused to fork the conversation"
            );
          }
          if (message.id === 1) {
            write(
              rpc(2, "session/fork", {
                sessionId: parent.sessionId,
                cwd: parent.cwd,
                mcpServers: [],
              })
            );
          } else if (message.id === 2) {
            if (
              isRecord(message.result) &&
              typeof message.result.sessionId === "string"
            ) {
              forked = message.result.sessionId;
            }
            write(rpc(3, "session/close", { sessionId: forked }));
          }
          return null;
        },
      })
    );
    onActivity?.();
  }
  return await runJsonLines({
    executable,
    cwd: parent.cwd,
    env: childEnv(),
    label: "Antigravity discussion",
    hint: HINT,
    signal,
    args: [
      "--conversation",
      id,
      "--settings",
      ANTIGRAVITY_READ_ONLY_SETTINGS,
      "--disable-slash-commands",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
    ],
    input: `${JSON.stringify({
      event: "user",
      message: { role: "user", content: prompt },
    })}\n`,
    onLine: (message) => {
      if (message.event === "init") {
        remember(message.conversation_id);
      } else if (message.event === "step_update") {
        onActivity?.();
      } else if (message.event === "result") {
        const result = isRecord(message.result) ? message.result : {};
        remember(result.conversation_id);
        if (
          result.status !== "SUCCESS" ||
          typeof result.response !== "string"
        ) {
          throw new Error(
            nonEmpty(
              typeof result.error === "string" ? result.error : undefined
            ) ?? "Antigravity did not complete its answer"
          );
        }
        return result.response;
      }
      return null;
    },
  });
};
