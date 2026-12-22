// Runs under Node.js, not Bun: it hosts node-pty, a native addon Bun can't
// load. The parent Bun server spawns this sidecar (see agent-terminal-runtime.ts).
import { createServer } from "node:http";
/** @param {string|undefined} value Environment setting */
const nonEmpty = (value) => (value === "" ? undefined : value);

const webtuiCoreUrl =
  nonEmpty(process.env.PLANNOTATOR_AGENT_WEBTUI_CORE_URL) ??
  "@plannotator/webtui/core";
const webtuiServerUrl =
  nonEmpty(process.env.PLANNOTATOR_AGENT_WEBTUI_SERVER_URL) ??
  "@plannotator/webtui/server";
/** @typedef {typeof import("@plannotator/webtui/core")} WebCore */
/** @typedef {typeof import("@plannotator/webtui/server")} WebServer */
/** @typedef {InstanceType<WebServer["NodePtyBackend"]>} Backend */
/** @typedef {Parameters<Backend["spawn"]>[0]} Options */
/** @typedef {Awaited<ReturnType<Backend["spawn"]>>} Session */
/** @typedef {Parameters<Session["onExit"]>[0]} ExitHandler */
/** @param {unknown} mod Imported WebTUI core module
 * @returns {mod is WebCore} Whether the launch API is present
 */
const isCore = (mod) =>
  typeof mod === "object" &&
  mod !== null &&
  "buildAgentLaunchPlan" in mod &&
  typeof mod.buildAgentLaunchPlan === "function" &&
  "listBuiltInAgents" in mod &&
  typeof mod.listBuiltInAgents === "function";
/** @param {unknown} mod Imported WebTUI server module
 * @returns {mod is WebServer} Whether the backend API is present
 */
const isServer = (mod) =>
  typeof mod === "object" &&
  mod !== null &&
  "NodePtyBackend" in mod &&
  typeof mod.NodePtyBackend === "function" &&
  "createNodePtyWebSocketServer" in mod &&
  typeof mod.createNodePtyWebSocketServer === "function";
/** @type {unknown} */
const coreModule = await import(webtuiCoreUrl);
/** @type {unknown} */
const serverModule = await import(webtuiServerUrl);
if (!isCore(coreModule) || !isServer(serverModule)) {
  throw new Error("Invalid terminal runtime");
}
const { buildAgentLaunchPlan, listBuiltInAgents } = coreModule;
const { createNodePtyWebSocketServer, NodePtyBackend } = serverModule;

const cwd = nonEmpty(process.env.PLANNOTATOR_AGENT_CWD) ?? process.cwd();
const wsPath =
  nonEmpty(process.env.PLANNOTATOR_AGENT_WS_PATH) ?? "/api/agent-terminal/pty";
/** @type {Set<string>} */
const allowedAgents = new Set(listBuiltInAgents());
/** @type {Set<Session>} */
const sessions = new Set();
let spawnInFlight = false;

const baseBackend = new NodePtyBackend();
/** @type {Pick<Backend, "spawn">} */
const backend = {
  async spawn(options) {
    if (spawnInFlight || sessions.size > 0) {
      throw new Error("An agent terminal is already running.");
    }
    const normalized = normalizeSpawnOptions(options);
    spawnInFlight = true;
    try {
      const session = wrapPtySession(await baseBackend.spawn(normalized));
      sessions.add(session);
      session.onExit(() => {
        sessions.delete(session);
      });
      return session;
    } finally {
      spawnInFlight = false;
    }
  },
};

const server = createServer((_, res) => {
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});
const ptyServer = createNodePtyWebSocketServer({
  server,
  path: wsPath,
  backend,
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address === null || typeof address === "string") {
    writeReady({
      ok: false,
      error: "Agent terminal sidecar did not bind a TCP port.",
    });
    return;
  }
  writeReady({ ok: true, wsUrl: `ws://127.0.0.1:${address.port}${wsPath}` });
});

server.on("error", (err) => {
  writeReady({
    ok: false,
    error: err instanceof Error ? err.message : String(err),
  });
});

/** @param {Options} options Requested launch options */
const normalizeSpawnOptions = (options) => {
  if (options.agent === undefined || options.agent === "") {
    throw new Error("Agent terminal requires a built-in WebTUI agent.");
  }
  if (!allowedAgents.has(options.agent)) {
    throw new Error(`Unknown WebTUI agent: ${options.agent}`);
  }
  const launch = buildAgentLaunchPlan({
    agent: options.agent,
    allowEmptyPromptLaunch: true,
  });
  /** @type {Options} */
  const normalized = {
    agent: launch.agent,
    command: launch.command,
    cwd,
    startupCommandMode: "shell-ready",
  };
  const cols = normalizeTerminalDimension(options.cols);
  if (cols !== undefined) {
    normalized.cols = cols;
  }
  const rows = normalizeTerminalDimension(options.rows);
  if (rows !== undefined) {
    normalized.rows = rows;
  }
  if (Object.keys(launch.env).length > 0) {
    normalized.env = launch.env;
  }
  if (launch.preflightTrust) {
    normalized.preflightTrust = launch.preflightTrust;
  }
  return normalized;
};

/** @param {unknown} value Requested terminal size */
const normalizeTerminalDimension = (value) =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? Math.min(value, 1000)
    : undefined;

/** @param {Session} session Native session
 * @returns {Session} Session with managed cleanup */
const wrapPtySession = (session) => {
  let exited = false;
  /** @type {Set<ExitHandler>} */
  const exitListeners = new Set();
  /** @type {null | (()=>void)} */
  let underlyingExitUnsubscribe = null;

  /** @type {ExitHandler} */
  const markExited = (exit) => {
    if (exited) {
      return;
    }
    exited = true;
    for (const listener of exitListeners) {
      listener(exit);
    }
    exitListeners.clear();
    underlyingExitUnsubscribe?.();
    underlyingExitUnsubscribe = null;
  };

  const markClosed = () => {
    markExited({ exitCode: null, signal: "closed" });
  };

  return {
    id: session.id,
    write(data) {
      if (exited) {
        return;
      }
      try {
        session.write(data);
      } catch {
        markClosed();
      }
    },
    resize(cols, rows) {
      if (exited) {
        return;
      }
      try {
        session.resize(cols, rows);
      } catch {
        markClosed();
      }
    },
    kill(signal) {
      if (exited) {
        return;
      }
      try {
        session.kill(signal);
      } catch {
        markClosed();
      }
    },
    onData(listener) {
      return session.onData(listener);
    },
    onExit(listener) {
      exitListeners.add(listener);
      underlyingExitUnsubscribe ??= session.onExit(markExited);
      return () => {
        exitListeners.delete(listener);
      };
    },
    ...(session.getForegroundProcess
      ? {
          getForegroundProcess: async () => {
            if (exited || !session.getForegroundProcess) {
              return null;
            }
            try {
              return await session.getForegroundProcess();
            } catch {
              return null;
            }
          },
        }
      : {}),
    ...(session.hasChildProcesses
      ? {
          hasChildProcesses: async () => {
            if (exited || !session.hasChildProcesses) {
              return false;
            }
            try {
              return await session.hasChildProcesses();
            } catch {
              return false;
            }
          },
        }
      : {}),
  };
};

/** @param {unknown} payload Startup result */
const writeReady = (payload) => {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
};

const shutdown = () => {
  for (const session of sessions) {
    try {
      session.kill();
    } catch {
      // Best effort during process shutdown.
    }
  }
  sessions.clear();
  void ptyServer.close().catch(() => {
    /* Nothing to do. */
  });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 250).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.stdin.resume();
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
export default server;
