import { CodexAppServerProcess } from "../ai/providers/codex-app-server";
import type { RpcMessage } from "../ai/providers/codex-app-server";
import type { ForkAnswer } from "./read-only-fork";
import { STARTUP_TIMEOUT_MS } from "./read-only-fork-process";

/** App-server fork in a read-only sandbox with hooks, apps, plugins, subagents and MCP servers off. */
export const codexAnswer: ForkAnswer = async (
  parent,
  sessionId,
  prompt,
  signal,
  remember,
  executable = "codex",
  onActivity
) => {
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
    const servers = (config as RpcMessage)?.mcp_servers as
      | RpcMessage
      | undefined;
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
        method: sessionId ? "thread/resume" : "thread/fork",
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
    const id = remember((result.thread as RpcMessage)?.id);
    onActivity?.();
    signal.throwIfAborted();
    return await new Promise<string>((resolve, reject) => {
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
        if (params.threadId && params.threadId !== id) {
          return;
        }
        if (turnId && params.turnId && params.turnId !== turnId) {
          return;
        }
        if (
          method.startsWith("item/") ||
          method.startsWith("turn/") ||
          (method === "error" && params.willRetry === true)
        ) {
          onActivity?.();
        }
        if (method === "item/completed") {
          const item = params.item as RpcMessage;
          if (item?.type === "agentMessage" && typeof item.text === "string") {
            if (item.phase === "final_answer") {
              finalText = item.text;
            } else if (!item.phase) {
              lastLegacyText = item.text;
            }
          }
        } else if (method === "turn/completed") {
          const turn = params.turn as RpcMessage;
          if (turnId && turn?.id !== turnId) {
            return;
          }
          finish(
            turn?.status === "completed"
              ? undefined
              : new Error(
                  ((turn?.error as RpcMessage)?.message as string) ||
                    "Agent turn did not complete"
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
          finish(
            new Error(
              ((params.error as RpcMessage)?.message as string) ||
                "Codex failed"
            )
          );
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
        .then(
          (result) => {
            turnId = (result.turn as RpcMessage)?.id as string;
            if (!finished) {
              onActivity?.();
            }
          },
          (error) => {
            finish(error);
          }
        );
    });
  } finally {
    signal.removeEventListener("abort", abort);
    proc.kill();
  }
};
