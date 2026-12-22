import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NATIVE_COMMANDS } from "../native-commands";
import packageJson from "../package.json" with { type: "json" };
import { freePort, findPlugin } from "../test-utils";
import { hasText, parseObject, isList, isRecord } from "../values";

const [opencodeBin, pluginTarball] = Bun.argv.slice(2);
if (!hasText(opencodeBin) || !hasText(pluginTarball)) {
  throw new Error(
    "Usage: bun fixtures/v2-installed-smoke.ts <opencode2-bin> <packed-plugin.tgz>"
  );
}

// OpenCode 2 installs the configured plugin through the throwaway registry below before the
// plugin can appear in /api/plugin, and it answers its status endpoint only once the server
// has finished booting. On a warm macOS dev box that is ~0.8s to healthy and ~6s to activated;
// on a cold Linux CI runner the measured numbers are ~9s and ~47s. These budgets are sized for
// the slow path with headroom — the job's own timeout is the real backstop against a genuine
// hang.
//
// The status endpoint moved: current OpenCode 2 serves /api/info (upstream 13453f2da,
// "refactor(protocol): consolidate server status", removed /api/health), while older builds
// only have /api/health. The readiness poll tries them newest first, so the smoke runs against
// either.
const STATUS_ENDPOINTS = ["/api/info", "/api/health"] as const;

const readTimeout = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (!(raw ?? "")) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const HEALTH_TIMEOUT_MS = readTimeout(
  "PLANNOTATOR_SMOKE_HEALTH_TIMEOUT_MS",
  120_000
);
const PLUGIN_TIMEOUT_MS = readTimeout(
  "PLANNOTATOR_SMOKE_PLUGIN_TIMEOUT_MS",
  300_000
);
// Per-request cap so one wedged request can never swallow the whole budget: the loop has to
// keep polling (and keep reporting) instead of blocking on a single fetch that never settles.
const REQUEST_TIMEOUT_MS = readTimeout(
  "PLANNOTATOR_SMOKE_REQUEST_TIMEOUT_MS",
  15_000
);
// The reclaim that takes the three command names back from the markdown stubs
// runs on a bounded schedule AFTER setup, with its last tick landing about
// 15.5s in (RECLAIM_SCHEDULE_MS in native-commands.ts). Reading ownership once,
// the instant the plugin activates, races that window and reports a shadowing
// failure that a moment later is not one. This budget has to clear the final
// tick with headroom.
const COMMAND_TIMEOUT_MS = readTimeout(
  "PLANNOTATOR_SMOKE_COMMAND_TIMEOUT_MS",
  30_000
);
const SHUTDOWN_TIMEOUT_MS = 10_000;
const PROGRESS_INTERVAL_MS = 15_000;

const root = mkdtempSync(path.join(tmpdir(), "plannotator-opencode-v2-smoke-"));

const port = await freePort();
const registryPort = await freePort();
const serverUrl = `http://127.0.0.1:${port}`;
const registryUrl = `http://127.0.0.1:${registryPort}`;
mkdirSync(path.join(root, "config"), { recursive: true });
mkdirSync(path.join(root, "data"), { recursive: true });
mkdirSync(path.join(root, "cache"), { recursive: true });

// Reproduce a NORMAL install: scripts/install.sh (and the package postinstall)
// write the three markdown stubs into ~/.config/opencode/commands, which is
// exactly where OpenCode 2's own ConfigCommandPlugin scans. Without them the
// sandbox is a shape no user has, and the contest between the config-loaded
// stubs and the plugin's native definitions never happens here.
const stubsDir = path.join(root, "config", "opencode", "commands");
mkdirSync(stubsDir, { recursive: true });
const stubSource = path.join(import.meta.dir, "..", "commands");
for (const entry of readdirSync(stubSource)) {
  if (entry.endsWith(".md")) {
    copyFileSync(path.join(stubSource, entry), path.join(stubsDir, entry));
  }
}

// Set when the host is known to ship the post-#44765 command API, including the
// stable @opencode/cli used in CI. Older V2 hosts can still exercise the fallback.
const expectNativeCommands =
  process.env.PLANNOTATOR_SMOKE_EXPECT_NATIVE === "1";

const env = {
  ...process.env,
  XDG_CONFIG_HOME: path.join(root, "config"),
  XDG_DATA_HOME: path.join(root, "data"),
  XDG_CACHE_HOME: path.join(root, "cache"),
  OPENCODE_DB: path.join(root, "opencode.db"),
  OPENCODE_CONFIG_CONTENT: JSON.stringify({
    plugins: [
      {
        package: `${packageJson.name}@${packageJson.version}`,
        options: { workflow: "plan-agent" },
      },
    ],
  }),
  OPENCODE_LOG_LEVEL: "DEBUG",
  OPENCODE_PASSWORD: "plannotator-smoke",
  OPENCODE_SERVER_PASSWORD: "plannotator-smoke",
  NPM_CONFIG_REGISTRY: registryUrl,
  npm_config_registry: registryUrl,
};

const registry = Bun.serve({
  hostname: "127.0.0.1",
  port: registryPort,
  async fetch(request) {
    const requestUrl = new URL(request.url);
    const packageName = decodeURIComponent(requestUrl.pathname.slice(1));
    if (packageName === packageJson.name) {
      return Response.json({
        name: packageJson.name,
        "dist-tags": { latest: packageJson.version },
        versions: {
          [packageJson.version]: {
            ...packageJson,
            dist: { tarball: `${registryUrl}/plannotator-opencode.tgz` },
          },
        },
      });
    }
    if (requestUrl.pathname === "/plannotator-opencode.tgz") {
      return new Response(Bun.file(path.resolve(pluginTarball)));
    }

    const upstream = await fetch(
      `https://registry.npmjs.org${requestUrl.pathname}${requestUrl.search}`
    );
    const headers = new Headers(upstream.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    return new Response(upstream.body, {
      status: upstream.status,
      headers,
    });
  },
});

const resolveOpencodeVersion = (): string => {
  try {
    const result = Bun.spawnSync([opencodeBin, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const output =
      `${result.stdout.toString()}${result.stderr.toString()}`.trim();
    return output || `exit ${result.exitCode}`;
  } catch (error) {
    return `version lookup failed: ${error instanceof Error ? error.message : String(error)}`;
  }
};

console.error(`opencode2 binary: ${opencodeBin} (${resolveOpencodeVersion()})`);
console.error(`plugin tarball: ${path.resolve(pluginTarball)}`);
console.error(`plugin package: ${packageJson.name}@${packageJson.version}`);
console.error(
  `server ${serverUrl} · throwaway registry ${registryUrl} · sandbox ${root}`
);

const startedAt = Date.now();
const server = Bun.spawn(
  [opencodeBin, "serve", "--hostname", "127.0.0.1", "--port", String(port)],
  {
    cwd: process.cwd(),
    env,
    stdout: "pipe",
    stderr: "pipe",
  }
);
const readStream = async (
  stream: ReadableStream<Uint8Array>,
  label: string
) => {
  try {
    return await new Response(stream).text();
  } catch (error) {
    return `<${label} unavailable: ${String(error)}>`;
  }
};
const serverStdout = readStream(server.stdout, "stdout");
const serverStderr = readStream(server.stderr, "stderr");
let failed = false;

const withTimeout = async <T>(
  promise: Promise<T>,
  ms: number,
  fallback: T
): Promise<T> =>
  await Promise.race([promise, Bun.sleep(ms).then(() => fallback)]);

// A stuck teardown used to turn a failing smoke into a multi-minute CI wall-clock burn that
// hid the diagnostics behind the job timeout. Every step here is bounded and escalates.
const shutdown = async (): Promise<void> => {
  server.kill();
  if (
    !(await withTimeout(
      server.exited.then(() => true),
      SHUTDOWN_TIMEOUT_MS,
      false
    ))
  ) {
    console.error("opencode2 ignored SIGTERM; sending SIGKILL");
    server.kill("SIGKILL");
    await withTimeout(
      server.exited.then(() => true),
      SHUTDOWN_TIMEOUT_MS,
      false
    );
  }
  // `true` closes connections the in-flight plugin install may still be holding open.
  await withTimeout(
    Promise.resolve(registry.stop(true)),
    SHUTDOWN_TIMEOUT_MS,
    undefined
  );
};

/**
 * Assert the three slash commands resolve, and report WHICH definition owns
 * each name.
 *
 * Ownership is readable from the description: the plugin's native definitions
 * and the markdown stubs' frontmatter deliberately differ (pinned by
 * native-commands.test.ts), so a stub description means the config-loaded
 * command won the name. On a `next` host that is correct and expected; on a
 * host with the post-#44765 command API it is the shadowing bug, which is what
 * PLANNOTATOR_SMOKE_EXPECT_NATIVE makes fatal.
 *
 * This POLLS rather than reading once. Activation is not the end of the story:
 * the reclaim runs on its own bounded schedule afterwards, so an immediate read
 * under PLANNOTATOR_SMOKE_EXPECT_NATIVE reported a shadowing bug the reclaim
 * had simply not got to yet. Called only after /api/plugin reports the plugin
 * loaded, so the loop is waiting on the reclaim and nothing else.
 */
const checkCommands = async (url: string): Promise<void> => {
  const deadline = Date.now() + COMMAND_TIMEOUT_MS;
  let lastReport = Date.now();
  const readUntilReady = async (): Promise<CommandOwnership> => {
    const state = await readCommandOwnership(url);
    if (
      (state.missing.length === 0 &&
        (!expectNativeCommands || state.shadowed.length === 0)) ||
      Date.now() >= deadline
    ) {
      return state;
    }
    if (Date.now() - lastReport >= PROGRESS_INTERVAL_MS) {
      lastReport = Date.now();
      const pending = [
        ...state.missing,
        ...(expectNativeCommands ? state.shadowed : []),
      ];
      console.error(
        `still waiting for the command reclaim after ${elapsed()} — pending: ${pending.join(", ")}`
      );
    }
    await Bun.sleep(500);
    return await readUntilReady();
  };
  const state = await readUntilReady();

  for (const owner of state.owners) {
    console.error(
      `/${owner.name}: ${owner.native ? "plugin definition" : "markdown stub"}`
    );
  }

  if (state.missing.length > 0) {
    throw new Error(
      `OpenCode 2 resolved no command for: ${state.missing.join(", ")} within ${COMMAND_TIMEOUT_MS}ms ` +
        `(waited ${elapsed()}). Full list: ${state.body.slice(0, 800)}`
    );
  }
  if (expectNativeCommands && state.shadowed.length > 0) {
    throw new Error(
      `The markdown stubs shadowed the plugin's native definitions for: ${state.shadowed.join(", ")} ` +
        `after ${COMMAND_TIMEOUT_MS}ms. ` +
        "The command names must be reclaimed after OpenCode's ConfigCommandPlugin activates."
    );
  }
};

const waitForPlugin = async (url: string): Promise<unknown> => {
  const deadline = Date.now() + PLUGIN_TIMEOUT_MS;
  let lastReport = Date.now();
  let lastOutput = "";
  const check = async (): Promise<unknown> => {
    if (Date.now() >= deadline) {
      throw new Error(
        `Plannotator did not activate in OpenCode 2 within ${PLUGIN_TIMEOUT_MS}ms (waited ${elapsed()}). ` +
          `Last response: ${lastOutput}`
      );
    }
    let httpResponse: Response;
    try {
      httpResponse = await fetch(`${url}/api/plugin`, {
        headers: {
          ...authHeaders(),
          "x-opencode-directory": encodeURIComponent(process.cwd()),
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastOutput = String(error);
      await Bun.sleep(250);
      return await check();
    }
    lastOutput = await httpResponse.text();
    if (!httpResponse.ok) {
      throw new Error(
        `OpenCode plugin API returned ${httpResponse.status}: ${lastOutput}`
      );
    }
    const response = parseObject(lastOutput);
    const entry = findPlugin(response);
    if (entry !== undefined) {
      // A plugin whose setup threw still LISTS here. Without this check the
      // smoke passed on a plugin that took the whole command registration down
      // with it, which is the exact failure a wrong capability probe produces.
      // Plugin.Info carries status/error at the TOP level; `state` is read as a
      // fallback only, so this keeps working whichever shape the host serves.
      const info = typeof entry === "string" ? undefined : entry;
      const state = isRecord(info?.state) ? info.state : undefined;
      const status = info?.status ?? state?.status;
      if (status === "failed") {
        const error = info?.error ?? state?.error ?? "no error reported";
        throw new Error(
          `Plannotator activated as failed in OpenCode 2: ${typeof error === "string" ? error : JSON.stringify(error)}`
        );
      }
      console.error(`plannotator activated after ${elapsed()}`);
      return response;
    }
    if (Date.now() - lastReport >= PROGRESS_INTERVAL_MS) {
      lastReport = Date.now();
      console.error(
        `still installing/activating the plugin after ${elapsed()} — ` +
          `${isList(response.data) ? response.data.length : 0} plugins registered so far`
      );
    }
    await Bun.sleep(250);
    return await check();
  };
  return await check();
};

const waitForHealthyServer = async (url: string): Promise<void> => {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastReport = Date.now();
  let lastSeen = "no response yet";
  const probe = async (): Promise<void> => {
    if (Date.now() >= deadline) {
      throw new Error(
        `OpenCode 2 smoke server did not become healthy within ${HEALTH_TIMEOUT_MS}ms (waited ${elapsed()}). ` +
          `Last status result: ${lastSeen}`
      );
    }
    const attempts: string[] = [];
    const tryEndpoint = async (index: number): Promise<boolean> => {
      const endpoint = STATUS_ENDPOINTS[index];
      if (endpoint === undefined) {
        return false;
      }
      try {
        const response = await fetch(`${url}${endpoint}`, {
          headers: authHeaders(),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const responseText = await response.text();
        const body = responseText.slice(0, 500);
        if (response.ok) {
          console.error(`healthy (${endpoint}) after ${elapsed()}`);
          return true;
        }
        attempts.push(`${endpoint} HTTP ${response.status}: ${body}`);
      } catch (error) {
        attempts.push(`${endpoint} ${String(error)}`);
      }
      return await tryEndpoint(index + 1);
    };
    if (await tryEndpoint(0)) {
      return;
    }
    lastSeen = attempts.join(" | ");
    if (Date.now() - lastReport >= PROGRESS_INTERVAL_MS) {
      lastReport = Date.now();
      console.error(
        `still waiting for ${STATUS_ENDPOINTS.join(" or ")} after ${elapsed()} — last: ${lastSeen}`
      );
    }
    await Bun.sleep(250);
    await probe();
  };
  await probe();
};

interface CommandOwnership {
  body: string;
  missing: string[];
  shadowed: string[];
  owners: { name: string; native: boolean }[];
}

/** One read of /api/command, classified by which definition owns each name. */
const readCommandOwnership = async (url: string): Promise<CommandOwnership> => {
  const response = await fetch(`${url}/api/command`, {
    headers: {
      ...authHeaders(),
      "x-opencode-directory": encodeURIComponent(process.cwd()),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `OpenCode command API returned ${response.status}: ${body}`
    );
  }

  const { data } = parseObject(body);
  const commands = isList(data) ? data.filter(isRecord) : [];
  const missing: string[] = [];
  const shadowed: string[] = [];
  const owners: { name: string; native: boolean }[] = [];
  for (const command of NATIVE_COMMANDS) {
    const found = commands.find((entry) => entry.name === command.name);
    if (!found) {
      missing.push(command.name);
      continue;
    }
    const native = found.description === command.description;
    if (!native) {
      shadowed.push(command.name);
    }
    owners.push({ name: command.name, native });
  }
  return { body, missing, shadowed, owners };
};

const elapsed = (): string =>
  `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;

const authHeaders = (): Record<string, string> => ({
  Authorization: `Basic ${Buffer.from("opencode:plannotator-smoke").toString("base64")}`,
});

try {
  await waitForHealthyServer(serverUrl);
  const plugins = await waitForPlugin(serverUrl);
  await checkCommands(serverUrl);
  console.log(JSON.stringify(plugins));
} catch (error) {
  failed = true;
  throw error;
} finally {
  await shutdown();
  const stdout = await withTimeout(
    serverStdout,
    SHUTDOWN_TIMEOUT_MS,
    "<stdout drain timed out>"
  );
  const stderr = await withTimeout(
    serverStderr,
    SHUTDOWN_TIMEOUT_MS,
    "<stderr drain timed out>"
  );
  if (failed) {
    console.error(
      `--- opencode2 exit code: ${server.exitCode ?? "unknown"} ---`
    );
    console.error("--- opencode2 stdout ---");
    console.error(stdout);
    console.error("--- opencode2 stderr ---");
    console.error(stderr);
  }
  if (process.env.PLANNOTATOR_KEEP_SMOKE === "1") {
    console.error(`Smoke artifacts: ${root}`);
  } else {
    rmSync(root, { recursive: true, force: true });
  }
}
