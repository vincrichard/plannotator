import { randomBytes } from "node:crypto";

import { attempts, fromCallback } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import { buildAgentTerminalWsPath } from "@plannotator/shared/agent-terminal";
import type {
  AgentTerminalAgent,
  AgentTerminalCapability,
} from "@plannotator/shared/agent-terminal";
import { z } from "zod";

import {
  isAgentTerminalRemoteEnabled,
  resolveAgentTerminalRuntime,
} from "./agent-terminal-runtime";
import type { ResolvedAgentTerminalRuntime } from "./agent-terminal-runtime";
import { isRemoteSession } from "./remote";

interface AgentTerminalSocketData {
  upstream: WebSocket | null;
  pending: string[];
}

const MAX_PENDING_MESSAGES = 100;

type WebTuiCore = typeof import("@plannotator/webtui/core");

interface NodeAgentTerminalSidecar {
  wsUrl: string;
  exited: Promise<void>;
  dispose: () => void;
}

export interface BunAgentTerminalBridge {
  capability: AgentTerminalCapability;
  matches: (pathname: string) => boolean;
  upgrade: (
    req: Request,
    server: Bun.Server<AgentTerminalSocketData>
  ) => boolean;
  websocket: Bun.WebSocketHandler<AgentTerminalSocketData>;
  dispose: () => void;
}

export const createBunAgentTerminalBridge = async (args: {
  enabled: boolean;
  cwd: string;
  /** Loopback-bound session published across the tailnet via --tailscale. */
  tailnetPublished?: boolean;
}): Promise<BunAgentTerminalBridge> => {
  if (!args.enabled) {
    return createDisabledBridge({
      enabled: false,
      reason: "not-annotate-mode",
    });
  }

  // Remote mode and --tailscale sessions share one exposure: the PTY is
  // reachable by network peers, and its token is not an auth boundary
  // (wsPath ships in the /api/plan capability payload). Both therefore share
  // the same explicit opt-in.
  if (isRemoteSession() && !isAgentTerminalRemoteEnabled()) {
    return createDisabledBridge({
      enabled: false,
      reason: "remote-disabled",
      message:
        "Agent terminal is disabled in remote mode. Set PLANNOTATOR_AGENT_TERMINAL_REMOTE=1 to enable it.",
    });
  }
  if (args.tailnetPublished === true && !isAgentTerminalRemoteEnabled()) {
    return createDisabledBridge({
      enabled: false,
      reason: "remote-disabled",
      message:
        "Agent terminal is disabled for --tailscale sessions because the session is reachable across your tailnet. Set PLANNOTATOR_AGENT_TERMINAL_REMOTE=1 to enable it.",
    });
  }

  let core: WebTuiCore;
  try {
    core = await import("@plannotator/webtui/core");
  } catch (error) {
    return createDisabledBridge({
      enabled: false,
      reason: "webtui-unavailable",
      message: error instanceof Error ? error.message : String(error),
    });
  }

  const runtime = await resolveAgentTerminalRuntime();
  if (!runtime.ok) {
    return createDisabledBridge({
      enabled: false,
      reason: runtime.reason,
      message: runtime.message,
    });
  }
  const resolvedRuntime = runtime;

  const wsPath = buildAgentTerminalWsPath(randomBytes(18).toString("hex"));
  const upstreams = new Set<WebSocket>();
  let disposed = false;
  let connectingClients = 0;
  let sidecar: NodeAgentTerminalSidecar | null = null;
  let sidecarPromise: Promise<NodeAgentTerminalSidecar> | null = null;
  const capability: AgentTerminalCapability = {
    enabled: true,
    cwd: args.cwd,
    wsPath,
    agents: listAgents(core),
  };

  const getSidecar = async (): Promise<NodeAgentTerminalSidecar> => {
    if (sidecar) {
      return await Promise.resolve(sidecar);
    }
    if (!sidecarPromise) {
      const handleFailure = (reason: unknown) => {
        if (sidecarPromise === promise) {
          sidecarPromise = null;
        }
        throw reason;
      };
      const promise = startNodeAgentTerminalSidecar(
        args.cwd,
        resolvedRuntime,
        wsPath
      )
        .then((activeSidecar) => {
          if (disposed) {
            activeSidecar.dispose();
            throw new Error("Agent terminal bridge was disposed.");
          }
          sidecar = activeSidecar;
          void activeSidecar.exited.finally(() => {
            const wasCurrent =
              sidecar === activeSidecar || sidecarPromise === promise;
            if (sidecar === activeSidecar) {
              sidecar = null;
            }
            if (sidecarPromise === promise) {
              sidecarPromise = null;
            }
            if (wasCurrent) {
              for (const upstream of upstreams) {
                upstream.close();
              }
              upstreams.clear();
            }
          });
          return activeSidecar;
        })
        .catch(handleFailure);
      sidecarPromise = promise;
    }
    return await sidecarPromise;
  };
  const releaseSidecarIfIdle = (
    activeSidecar: NodeAgentTerminalSidecar | null = sidecar
  ): void => {
    if (!activeSidecar || disposed) {
      return;
    }
    if (connectingClients > 0 || upstreams.size > 0) {
      return;
    }
    if (sidecar === activeSidecar) {
      sidecar = null;
    }
    sidecarPromise = null;
    activeSidecar.dispose();
  };
  return {
    capability,
    matches(pathname) {
      return pathname === wsPath;
    },
    upgrade(req, server) {
      if (!isAllowedOrigin(req)) {
        return false;
      }
      return server.upgrade(req, {
        data: { upstream: null, pending: [] },
      });
    },
    websocket: {
      open(ws) {
        connectingClients += 1;
        const reportConnectionFailure = (reason: unknown) => {
          connectingClients = Math.max(0, connectingClients - 1);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "error",
                message:
                  reason instanceof Error ? reason.message : String(reason),
              })
            );
            ws.close();
          }
        };
        void getSidecar()
          .then((activeSidecar) => {
            connectingClients = Math.max(0, connectingClients - 1);
            if (disposed || ws.readyState !== WebSocket.OPEN) {
              releaseSidecarIfIdle(activeSidecar);
              return activeSidecar;
            }
            const upstream = new WebSocket(activeSidecar.wsUrl);
            ws.data.upstream = upstream;
            upstreams.add(upstream);

            upstream.addEventListener("open", () => {
              const queued = ws.data.pending;
              ws.data.pending = [];
              for (const payload of queued) {
                upstream.send(payload);
              }
            });

            upstream.addEventListener("message", (event) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(toWebSocketPayload(event.data));
              }
            });

            upstream.addEventListener("close", () => {
              upstreams.delete(upstream);
              if (ws.readyState === WebSocket.OPEN) {
                ws.close();
              }
              releaseSidecarIfIdle(activeSidecar);
            });

            upstream.addEventListener("error", () => {
              upstreams.delete(upstream);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: "error",
                    message: "Agent terminal backend failed.",
                  })
                );
                ws.close();
              }
              releaseSidecarIfIdle(activeSidecar);
            });

            return activeSidecar;
          })
          .catch(reportConnectionFailure);
      },
      message(ws, raw) {
        const payload = typeof raw === "string" ? raw : raw.toString("utf-8");
        const { upstream } = ws.data;
        if (upstream?.readyState === WebSocket.OPEN) {
          upstream.send(payload);
          return;
        }
        if (ws.data.pending.length >= MAX_PENDING_MESSAGES) {
          ws.send(
            JSON.stringify({
              type: "error",
              message: "Agent terminal backend is still starting.",
            })
          );
          ws.close();
          return;
        }
        ws.data.pending.push(payload);
      },
      close(ws) {
        ws.data.pending = [];
        const { upstream } = ws.data;
        ws.data.upstream = null;
        if (upstream) {
          upstreams.delete(upstream);
          upstream.close();
        }
        releaseSidecarIfIdle();
      },
    },
    dispose() {
      disposed = true;
      for (const upstream of upstreams) {
        upstream.close();
      }
      upstreams.clear();
      sidecar?.dispose();
      void sidecarPromise
        ?.then((activeSidecar) => {
          activeSidecar.dispose();
          return activeSidecar;
        })
        .catch(() => {
          /* Nothing to do. */
        });
    },
  };
};

const createDisabledBridge = (
  capability: AgentTerminalCapability
): BunAgentTerminalBridge => ({
  capability,
  matches() {
    return false;
  },
  upgrade() {
    return false;
  },
  websocket: {
    message() {
      /* Nothing to do. */
    },
  },
  dispose() {
    /* Nothing to do. */
  },
});

const startNodeAgentTerminalSidecar = async (
  cwd: string,
  runtime: ResolvedAgentTerminalRuntime,
  wsPath: string
): Promise<NodeAgentTerminalSidecar> => {
  const proc = Bun.spawn([runtime.nodePath, runtime.sidecarPath], {
    cwd: runtime.sidecarCwd,
    env: {
      ...process.env,
      PLANNOTATOR_AGENT_CWD: cwd,
      PLANNOTATOR_AGENT_WS_PATH: wsPath,
      PLANNOTATOR_AGENT_WEBTUI_CORE_URL: runtime.webtuiCoreUrl,
      PLANNOTATOR_AGENT_WEBTUI_SERVER_URL: runtime.webtuiServerUrl,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });

  try {
    const line = await withTimeout(readFirstLine(proc.stdout), 5000);
    const ready = z
      .looseObject({
        ok: z.boolean().optional(),
        wsUrl: z.string().optional(),
        error: z.string().optional(),
      })
      .parse(JSON.parse(line));
    if (!(ready.ok === true) || !hasValue(ready.wsUrl)) {
      throw new Error(
        ready.error ?? "Agent terminal sidecar did not report a WebSocket URL."
      );
    }
    let didDispose = false;
    return {
      wsUrl: ready.wsUrl,
      exited: proc.exited.then(ignoreExitCode).catch(() => {
        /* Nothing to do. */
      }),
      dispose() {
        if (didDispose) {
          return;
        }
        didDispose = true;
        proc.kill();
      },
    };
  } catch (error) {
    proc.kill();
    throw error;
  }
};

const readFirstLine = async (
  stream: ReadableStream<Uint8Array> | null
): Promise<string> => {
  if (!stream) {
    throw new Error("Agent terminal sidecar stdout was unavailable.");
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for await (const _ of attempts(() => true)) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      text += decoder.decode(value, { stream: true });
      const newline = text.indexOf("\n");
      if (newline !== -1) {
        return text.slice(0, newline).trim();
      }
    }
  } finally {
    reader.releaseLock();
  }
  throw new Error("Agent terminal sidecar exited before reporting ready.");
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = fromCallback<T>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Agent terminal sidecar timed out."));
    }, timeoutMs);
  });
  return await Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
};

const toWebSocketPayload = (data: unknown): string | ArrayBuffer => {
  if (typeof data === "string") {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return Uint8Array.from(data).buffer;
  }
  if (data instanceof Uint8Array) {
    return data.buffer instanceof ArrayBuffer
      ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      : Uint8Array.from(data).buffer;
  }
  return String(data);
};

const isAllowedOrigin = (req: Request): boolean => {
  const origin = req.headers.get("origin");
  if (!hasValue(origin)) {
    return true;
  }
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
};

const listAgents = (core: WebTuiCore): AgentTerminalAgent[] =>
  core.listBuiltInAgents().map((id) => {
    const config = core.BUILT_IN_AGENTS[id];
    return {
      id,
      name: formatAgentName(id),
      available: hasValue(Bun.which(config.detectCommand)),
    };
  });

const formatAgentName = (id: string): string => {
  const overrides: Record<string, string> = {
    amp: "Amp",
    claude: "Claude",
    codex: "Codex",
    copilot: "GitHub Copilot",
    gemini: "Gemini",
    opencode: "OpenCode",
    pi: "Pi",
  };
  if (hasValue(overrides[id])) {
    return overrides[id];
  }
  return id
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
};
const ignoreExitCode = (): void => {
  /* Process has exited. */
};
