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

/** Native ACP fork, then a print-mode turn on the fork under deny rules (ACP takes no settings). */
export const antigravityAnswer: ForkAnswer = async (
  parent,
  sessionId,
  prompt,
  signal,
  remember,
  executable = "agy",
  onActivity
) => {
  signal.throwIfAborted();
  let id = sessionId;
  if (!id) {
    let forked: unknown;
    const rpc = (rpcId: number, method: string, params: object) => ({
      jsonrpc: "2.0",
      id: rpcId,
      method,
      params,
    });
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
            return;
          }
          if (message.id === 3) {
            return forked;
            // Closing saves the fork; a refused close does not undo it.
          }
          if (message.error) {
            throw new Error(
              message.error.message ||
                "Antigravity refused to fork the conversation"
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
            forked = message.result?.sessionId;
            write(rpc(3, "session/close", { sessionId: forked }));
          }
        },
      })
    );
    onActivity?.();
  }
  return (await runJsonLines({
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
        remember(message.result?.conversation_id);
        if (
          message.result?.status !== "SUCCESS" ||
          typeof message.result.response !== "string"
        ) {
          throw new Error(
            message.result?.error || "Antigravity did not complete its answer"
          );
        }
        return message.result.response;
      }
    },
  })) as string;
};
