import { hasValue, requireRecord, isRecord } from "@plannotator/core/project";

import { CodexAppServerProcess } from "../ai/providers/codex-app-server";
import type { ForkAnswer } from "./read-only-fork";
import { STARTUP_TIMEOUT_MS, runWithResult } from "./read-only-fork-process";

const messageOf = (value: unknown) =>
  isRecord(value) && typeof value.message === "string" ? value.message : "";

/** App-server fork in a read-only sandbox with hooks, apps, plugins, subagents and MCP servers off. */
export const codexAnswer: ForkAnswer = async (
  parent,
  sessionId,
  prompt,
  signal,
  remember,
  configuredExecutable,
  onActivity
) => {
  const executable = configuredExecutable ?? "codex";
  const proc = new CodexAppServerProcess();
  const abort = () => {
    proc.kill();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    await proc.start(
      executable,
      parent.cwd,
      STARTUP_TIMEOUT_MS,
      ["hooks", "apps", "plugins", "multi_agent"].flatMap((feature) => [
        "-c",
        `features.${feature}=false`,
      ])
    );
    signal.throwIfAborted();
    onActivity?.();
    const { config } = await proc.sendAndWait(
      { method: "config/read", params: { cwd: parent.cwd } },
      STARTUP_TIMEOUT_MS
    );
    onActivity?.();
    const servers =
      isRecord(config) && isRecord(config.mcp_servers)
        ? config.mcp_servers
        : {};
    const overrides = {
      mcp_servers: Object.fromEntries(
        Object.entries(servers ?? {}).map(([name]) => [
          name,
          { enabled: false },
        ])
      ),
    };
    const result = await proc.sendAndWait(
      {
        method: hasValue(sessionId) ? "thread/resume" : "thread/fork",
        params: {
          threadId: sessionId ?? parent.sessionId,
          cwd: parent.cwd,
          sandbox: "read-only",
          approvalPolicy: "never",
          config: overrides,
          excludeTurns: true,
        },
      },
      STARTUP_TIMEOUT_MS
    );
    const id = remember(requireRecord(result.thread)?.id);
    onActivity?.();
    signal.throwIfAborted();
    return await runWithResult<string>((resolve, reject) => {
      let finalText = "";
      let lastLegacyText = "";
      let turnId: string | undefined;
      let finished = false;
      const finish = (error?: Error) => {
        if (finished) {
          return;
        }
        finished = true;
        unsubscribe();
        unrequest();
        signal.removeEventListener("abort", cancelled);
        if (error) {
          reject(error);
        } else {
          resolve(finalText || lastLegacyText);
        }
      };
      const cancelled = () => {
        finish(new Error("Answer cancelled"));
      };
      const unsubscribe = proc.onEvent(({ method, params }) => {
        if (hasValue(params.threadId) && params.threadId !== id) {
          return;
        }
        const otherTurn = () =>
          hasValue(turnId) &&
          hasValue(params.turnId) &&
          params.turnId !== turnId;
        if (otherTurn()) {
          return;
        }
        const isActivity = () =>
          method.startsWith("item/") ||
          method.startsWith("turn/") ||
          (method === "error" && params.willRetry === true);
        if (isActivity()) {
          onActivity?.();
        }
        if (method === "item/completed") {
          const collectAnswer = () => {
            const item = requireRecord(params.item);
            if (
              item?.type === "agentMessage" &&
              typeof item.text === "string"
            ) {
              if (item.phase === "final_answer") {
                finalText = item.text;
              } else if (!hasValue(item.phase)) {
                lastLegacyText = item.text;
              }
            }
          };
          collectAnswer();
        } else if (method === "turn/completed") {
          const turn = requireRecord(params.turn);
          if (hasValue(turnId) && turn?.id !== turnId) {
            return;
          }
          finish(
            turn?.status === "completed"
              ? undefined
              : new Error(
                  messageOf(turn.error) || "Agent turn did not complete"
                )
          );
        } else if (method === "process_exited") {
          finish(
            new Error(
              typeof params.message === "string"
                ? params.message
                : "Codex exited before answering"
            )
          );
        } else if (method === "error" && params.willRetry !== true) {
          finish(new Error(messageOf(params.error) || "Codex failed"));
        }
      });
      const unrequest = proc.onRequest((method, requestId) => {
        if (method === "item/permissions/requestApproval") {
          proc.respond(requestId, { permissions: {}, scope: "turn" });
        } else if (method.endsWith("/requestApproval")) {
          proc.respond(requestId, { decision: "decline" });
        } else {
          proc.respondError(
            requestId,
            "Discussion tools cannot request input or additional permissions"
          );
        }
      });
      signal.addEventListener("abort", cancelled, { once: true });
      proc
        .sendAndWait(
          {
            method: "turn/start",
            params: {
              threadId: id,
              approvalPolicy: "never",
              sandboxPolicy: { type: "readOnly", networkAccess: false },
              input: [{ type: "text", text: prompt, text_elements: [] }],
            },
          },
          STARTUP_TIMEOUT_MS
        )
        .then((reply) => {
          if (isRecord(reply.turn) && typeof reply.turn.id === "string") {
            turnId = reply.turn.id;
          }
          if (!finished) {
            onActivity?.();
          }

          return reply;
        })
        .catch((error: unknown) => {
          finish(error instanceof Error ? error : new Error(String(error)));
        });
    });
  } finally {
    signal.removeEventListener("abort", abort);
    proc.kill();
  }
};
