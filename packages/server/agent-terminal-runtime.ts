/**
 * Agent-terminal runtime resolution.
 *
 * Why this exists: Bun cannot dlopen the native `node-pty` addon, so the PTY
 * can't run in-process. Instead it runs in a spawned **Node.js (>=20)** sidecar
 * (`agent-terminal-node-sidecar.mjs`), which imports `@plannotator/webtui`'s
 * server (the package that owns node-pty). This module's job is to locate a
 * usable Node + sidecar + webtui runtime, in one of two modes:
 *
 *   - **bundled (dev):** the sidecar `.mjs` is on real disk next to this source,
 *     so Node resolves webtui/node-pty straight from the repo's node_modules.
 *   - **managed (compiled release binary):** the sidecar is a Bun *virtual*
 *     path (not real disk), so we materialize it to the data dir and rely on a
 *     webtui runtime `npm install`-ed there ahead of time by
 *     `plannotator install-runtime agent-terminal` (run by scripts/install.sh).
 *
 * See ADR adr/implementation/annotate-agent-terminal.md for the full design.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { fromCallback } from "@plannotator/ai/types";
import { requireRecord, hasValue } from "@plannotator/core/project";
import type { AgentTerminalDisabledReason } from "@plannotator/shared/agent-terminal";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";

import nodeAgentTerminalSidecarSource from "./agent-terminal-node-sidecar.mjs" with { type: "text" };

const { join } = nodePath;

export const AGENT_TERMINAL_WEBTUI_VERSION = "0.1.0";

/**
 * The one native dependency in the WebTUI tree. `@plannotator/webtui` pulls it
 * in transitively, and it is the only package in that tree with lifecycle
 * scripts, which is what makes a single-entry `allowScripts` approval enough.
 */
const AGENT_TERMINAL_NATIVE_PACKAGE = "node-pty";

const NODE_VERSION_TIMEOUT_MS = 3000;
const NODE_IMPORT_TIMEOUT_MS = 5000;
const NPM_INSTALL_TIMEOUT_MS = 120_000;
const NPM_REBUILD_TIMEOUT_MS = 120_000;

export interface ResolvedAgentTerminalRuntime {
  ok: true;
  nodePath: string;
  sidecarPath: string;
  sidecarCwd: string;
  webtuiCoreUrl: string;
  webtuiServerUrl: string;
}

export interface UnresolvedAgentTerminalRuntime {
  ok: false;
  reason: AgentTerminalDisabledReason;
  message: string;
}

export type AgentTerminalRuntimeInstallResult =
  | {
      ok: true;
      status: "installed" | "already-installed" | "skipped";
      runtimeDir: string;
      message: string;
    }
  | {
      ok: false;
      status: "failed";
      runtimeDir: string;
      message: string;
    };

interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export const getAgentTerminalManagedRuntimeDir = (
  dataDir = getPlannotatorDataDir()
): string =>
  join(
    dataDir,
    "vendor",
    "agent-terminal",
    `webtui-${AGENT_TERMINAL_WEBTUI_VERSION}`
  );

export const isAgentTerminalRemoteEnabled = (
  env: NodeJS.ProcessEnv = process.env
): boolean => isTruthy(env.PLANNOTATOR_AGENT_TERMINAL_REMOTE);

export const shouldSkipAgentTerminalRuntimeInstall = (
  env: NodeJS.ProcessEnv = process.env
): boolean => isTruthy(env.PLANNOTATOR_SKIP_AGENT_TERMINAL_INSTALL);

export const resolveAgentTerminalRuntime = async (): Promise<
  ResolvedAgentTerminalRuntime | UnresolvedAgentTerminalRuntime
> => {
  const nodeExecutable = Bun.which("node");
  if (!hasValue(nodeExecutable)) {
    return {
      ok: false,
      reason: "pty-unavailable",
      message:
        "Node.js 20 or newer is required for the annotate agent terminal.",
    };
  }

  const nodeCheck = await checkNodeVersion(nodeExecutable);
  if (!nodeCheck.ok) {
    return nodeCheck;
  }

  // Prefer the bundled (dev) sidecar when it's on real disk; fall back to the
  // managed runtime otherwise. `resolveBundledAgentTerminalSidecarPath` returns
  // null when the path is a Bun *virtual* path — i.e. we're running from the
  // compiled binary — which is exactly how we distinguish dev from a release
  // build. Bundled resolution can also fail its preflight (e.g. webtui not in
  // the repo node_modules), in which case we still try the managed runtime.
  const bundledSidecarPath = resolveBundledAgentTerminalSidecarPath();
  if (hasValue(bundledSidecarPath)) {
    const bundledRuntime = await resolveBundledAgentTerminalRuntime(
      nodeExecutable,
      bundledSidecarPath
    );
    if (bundledRuntime.ok) {
      return bundledRuntime;
    }
  }

  return await resolveManagedAgentTerminalRuntime(nodeExecutable);
};

export const resolveBundledAgentTerminalSidecarPath = (
  moduleUrl = import.meta.url
): string | null => {
  const bundledSidecarPath = fileURLToPath(
    new URL("agent-terminal-node-sidecar.mjs", moduleUrl)
  );
  if (isBunVirtualPath(bundledSidecarPath)) {
    return null;
  }
  return existsSync(bundledSidecarPath) ? bundledSidecarPath : null;
};

const resolveBundledAgentTerminalRuntime = async (
  nodeExecutable: string,
  bundledSidecarPath: string
): Promise<ResolvedAgentTerminalRuntime | UnresolvedAgentTerminalRuntime> => {
  const webtuiCoreUrl = resolveImportUrl("@plannotator/webtui/core");
  const webtuiServerUrl = resolveImportUrl("@plannotator/webtui/server");
  const preflight = await preflightNodeImports(nodeExecutable, {
    cwd: process.cwd(),
    webtuiCoreUrl,
    webtuiServerUrl,
  });
  if (!preflight.ok) {
    return preflight;
  }
  return {
    ok: true,
    nodePath: nodeExecutable,
    sidecarPath: bundledSidecarPath,
    sidecarCwd: process.cwd(),
    webtuiCoreUrl,
    webtuiServerUrl,
  };
};

const resolveManagedAgentTerminalRuntime = async (
  nodeExecutable: string
): Promise<ResolvedAgentTerminalRuntime | UnresolvedAgentTerminalRuntime> => {
  const runtimeDir = getAgentTerminalManagedRuntimeDir();
  const installedVersion = readInstalledWebTuiVersion(runtimeDir);
  if (installedVersion !== AGENT_TERMINAL_WEBTUI_VERSION) {
    return {
      ok: false,
      reason: "runtime-unavailable",
      message: hasValue(installedVersion)
        ? `Agent terminal runtime has @plannotator/webtui ${installedVersion}; expected ${AGENT_TERMINAL_WEBTUI_VERSION}. Run plannotator install-runtime agent-terminal.`
        : "Agent terminal runtime is not installed. Run plannotator install-runtime agent-terminal or reinstall Plannotator.",
    };
  }

  const sidecarPath = tryMaterializeAgentTerminalSidecar(runtimeDir);
  if (!sidecarPath.ok) {
    return sidecarPath;
  }
  const preflight = await preflightNodeImports(nodeExecutable, {
    cwd: runtimeDir,
    webtuiCoreUrl: "@plannotator/webtui/core",
    webtuiServerUrl: "@plannotator/webtui/server",
  });
  if (!preflight.ok) {
    return preflight;
  }

  return {
    ok: true,
    nodePath: nodeExecutable,
    sidecarPath: sidecarPath.path,
    sidecarCwd: runtimeDir,
    webtuiCoreUrl: "@plannotator/webtui/core",
    webtuiServerUrl: "@plannotator/webtui/server",
  };
};

export const installAgentTerminalRuntime =
  async (): Promise<AgentTerminalRuntimeInstallResult> => {
    const runtimeDir = getAgentTerminalManagedRuntimeDir();

    if (shouldSkipAgentTerminalRuntimeInstall()) {
      return {
        ok: true,
        status: "skipped",
        runtimeDir,
        message:
          "Skipping agent terminal runtime install (PLANNOTATOR_SKIP_AGENT_TERMINAL_INSTALL is set).",
      };
    }

    const nodeExecutable = Bun.which("node");
    if (!hasValue(nodeExecutable)) {
      return fail(
        runtimeDir,
        "Skipping agent terminal runtime install (Node.js 20 or newer was not found)."
      );
    }

    const nodeCheck = await checkNodeVersion(nodeExecutable);
    if (!nodeCheck.ok) {
      return fail(
        runtimeDir,
        `Skipping agent terminal runtime install (${nodeCheck.message})`
      );
    }

    const npmPath = Bun.which("npm");
    if (!hasValue(npmPath)) {
      return fail(
        runtimeDir,
        "Skipping agent terminal runtime install (npm was not found)."
      );
    }

    try {
      mkdirSync(runtimeDir, { recursive: true });
      writeRuntimePackageJson(runtimeDir);
      materializeAgentTerminalSidecar(runtimeDir);
    } catch (error) {
      return fail(
        runtimeDir,
        `Skipping agent terminal runtime install (${formatError(error)}).`
      );
    }

    if (
      readInstalledWebTuiVersion(runtimeDir) === AGENT_TERMINAL_WEBTUI_VERSION
    ) {
      const preflight = await preflightNodeImports(nodeExecutable, {
        cwd: runtimeDir,
        webtuiCoreUrl: "@plannotator/webtui/core",
        webtuiServerUrl: "@plannotator/webtui/server",
      });
      if (preflight.ok) {
        return {
          ok: true,
          status: "already-installed",
          runtimeDir,
          message: `Agent terminal runtime already installed at ${runtimeDir}.`,
        };
      }
    }

    const install = await runCommand(
      npmPath,
      [
        "install",
        "--omit=dev",
        "--no-audit",
        "--no-fund",
        `@plannotator/webtui@${AGENT_TERMINAL_WEBTUI_VERSION}`,
      ],
      { cwd: runtimeDir, timeoutMs: NPM_INSTALL_TIMEOUT_MS }
    );
    if (install.exitCode !== 0) {
      return fail(
        runtimeDir,
        `Skipping agent terminal runtime install (${summarizeCommandFailure(install)}).`
      );
    }

    // npm leaves an already-populated node_modules alone ("up to date"), so a
    // runtime installed before the allowScripts approval existed keeps its
    // unbuilt node-pty through a plain reinstall. One targeted rebuild is what
    // turns the approval we just wrote into an actual native binary; if it does
    // not, the check below still reports the failure with the manual remedy.
    let native = verifyAgentTerminalNativeBinary(runtimeDir);
    if (!native.ok) {
      await runCommand(npmPath, ["rebuild", AGENT_TERMINAL_NATIVE_PACKAGE], {
        cwd: runtimeDir,
        timeoutMs: NPM_REBUILD_TIMEOUT_MS,
      });
      native = verifyAgentTerminalNativeBinary(runtimeDir);
    }
    if (!native.ok) {
      return fail(
        runtimeDir,
        `Agent terminal runtime install failed (${native.message}).`
      );
    }

    const preflight = await preflightNodeImports(nodeExecutable, {
      cwd: runtimeDir,
      webtuiCoreUrl: "@plannotator/webtui/core",
      webtuiServerUrl: "@plannotator/webtui/server",
    });
    if (!preflight.ok) {
      return fail(
        runtimeDir,
        `Skipping agent terminal runtime install (${preflight.message})`
      );
    }

    return {
      ok: true,
      status: "installed",
      runtimeDir,
      message: `Agent terminal runtime installed to ${runtimeDir}.`,
    };
  };

const materializeAgentTerminalSidecar = (runtimeDir: string): string => {
  mkdirSync(runtimeDir, { recursive: true });
  const sidecarPath = join(runtimeDir, "agent-terminal-node-sidecar.mjs");
  writeFileSync(sidecarPath, nodeAgentTerminalSidecarSource, "utf-8");
  return sidecarPath;
};

const tryMaterializeAgentTerminalSidecar = (
  runtimeDir: string
): { ok: true; path: string } | UnresolvedAgentTerminalRuntime => {
  try {
    return { ok: true, path: materializeAgentTerminalSidecar(runtimeDir) };
  } catch (error) {
    return {
      ok: false,
      reason: "runtime-unavailable",
      message: `Agent terminal runtime sidecar could not be written (${formatError(error)}). Run plannotator install-runtime agent-terminal or reinstall Plannotator.`,
    };
  }
};

/**
 * The manifest the managed runtime is installed from.
 *
 * `allowScripts` exists because npm 12 stopped running dependency lifecycle
 * scripts (`preinstall` / `install` / `postinstall`, and implicit node-gyp
 * builds) unless the installing project approves the package by name (#1409).
 * node-pty ships prebuilds for macOS and Windows only, so on Linux its
 * `install` script is what compiles `build/Release/pty.node`. Without the
 * approval npm reports a successful install, and WebTUI then fails to load at
 * the point the Agent tab is opened.
 *
 * Two deliberate choices:
 *
 *   - The entry is name-only (`node-pty`), not version-pinned
 *     (`node-pty@1.1.0`). npm matches these keys as exact strings, so a pinned
 *     entry stops matching the moment `@plannotator/webtui`'s `^1.1.0` range
 *     resolves to a newer patch, silently reintroducing this bug in a fresh
 *     install. The approval is still narrow: exactly one package, never a
 *     blanket allow.
 *   - The field is inert on npm releases that predate it: older npm ignores
 *     unknown top-level manifest keys and preserves them when it rewrites the
 *     file, and its scripts-run-by-default behavior is unchanged.
 */
export const buildAgentTerminalRuntimePackageJson = () => ({
  private: true,
  type: "module",
  dependencies: {
    "@plannotator/webtui": AGENT_TERMINAL_WEBTUI_VERSION,
  },
  allowScripts: {
    [AGENT_TERMINAL_NATIVE_PACKAGE]: true,
  },
});

const writeRuntimePackageJson = (runtimeDir: string): void => {
  const packageJsonPath = join(runtimeDir, "package.json");
  const packageJson = buildAgentTerminalRuntimePackageJson();
  writeFileSync(
    packageJsonPath,
    `${JSON.stringify(packageJson, null, 2)}\n`,
    "utf-8"
  );
};

/**
 * Post-install check that the native PTY addon actually exists.
 *
 * npm's script blocking is silent: the tree installs, `npm install` exits 0,
 * and only a later `import` of WebTUI fails. This mirrors node-pty's own
 * resolution order (`lib/utils.js`: build/Release, build/Debug, then
 * prebuilds/<platform>-<arch>) so a runtime that cannot load is reported as a
 * provisioning failure with the actual remedy instead of as a WebTUI import
 * error surfaced hours later in the Agent tab.
 *
 * When node-pty is not in the tree at all the check passes: nothing to verify,
 * and refusing to install a tree we do not recognize would be worse than
 * letting the existing import preflight judge it.
 */
export const verifyAgentTerminalNativeBinary = (
  runtimeDir: string
): { ok: true } | { ok: false; message: string } => {
  const packageDir = resolveNativePackageDir(runtimeDir);
  if (!hasValue(packageDir)) {
    return { ok: true };
  }

  const platformDir = `${process.platform}-${process.arch}`;
  const candidates = [
    join("build", "Release", "pty.node"),
    join("build", "Debug", "pty.node"),
    join("prebuilds", platformDir, "pty.node"),
  ];
  if (candidates.some((candidate) => existsSync(join(packageDir, candidate)))) {
    return { ok: true };
  }

  return {
    ok: false,
    message:
      `${AGENT_TERMINAL_NATIVE_PACKAGE} installed without its native binary (no pty.node under ` +
      `build/Release, build/Debug, or prebuilds/${platformDir} in ${packageDir}). ` +
      "npm 12 and newer block dependency install scripts unless the installing project approves " +
      `them, and ${AGENT_TERMINAL_NATIVE_PACKAGE} needs its install script to compile pty.node on ` +
      "this platform. Repair it with: cd " +
      `${runtimeDir} && npm install-scripts approve ${AGENT_TERMINAL_NATIVE_PACKAGE} && npm rebuild ${AGENT_TERMINAL_NATIVE_PACKAGE}`,
  };
};

const resolveNativePackageDir = (runtimeDir: string): string | null => {
  const candidates = [
    join(runtimeDir, "node_modules", AGENT_TERMINAL_NATIVE_PACKAGE),
    join(
      runtimeDir,
      "node_modules",
      "@plannotator",
      "webtui",
      "node_modules",
      AGENT_TERMINAL_NATIVE_PACKAGE
    ),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
};

const readInstalledWebTuiVersion = (runtimeDir: string): string | null => {
  const packageJsonPath = join(
    runtimeDir,
    "node_modules",
    "@plannotator",
    "webtui",
    "package.json"
  );
  if (!existsSync(packageJsonPath)) {
    return null;
  }
  try {
    const parsed = requireRecord(
      JSON.parse(readFileSync(packageJsonPath, "utf-8"))
    );
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
};

const checkNodeVersion = async (
  nodeExecutable: string
): Promise<{ ok: true } | UnresolvedAgentTerminalRuntime> => {
  const result = await runCommand(
    nodeExecutable,
    [
      "-e",
      "const major = Number(process.versions.node.split('.')[0]); process.exit(major >= 20 ? 0 : 1);",
    ],
    { timeoutMs: NODE_VERSION_TIMEOUT_MS }
  );
  if (result.exitCode === 0) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: "pty-unavailable",
    message: `Node.js 20 or newer is required for the annotate agent terminal (${summarizeCommandFailure(result)}).`,
  };
};

const preflightNodeImports = async (
  nodeExecutable: string,
  args: {
    cwd: string;
    webtuiCoreUrl: string;
    webtuiServerUrl: string;
  }
): Promise<{ ok: true } | UnresolvedAgentTerminalRuntime> => {
  const script = [
    `await import(${JSON.stringify(args.webtuiCoreUrl)});`,
    `await import(${JSON.stringify(args.webtuiServerUrl)});`,
  ].join(" ");
  const result = await runCommand(
    nodeExecutable,
    ["--input-type=module", "-e", script],
    {
      cwd: args.cwd,
      timeoutMs: NODE_IMPORT_TIMEOUT_MS,
    }
  );
  if (result.exitCode === 0) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: "runtime-unavailable",
    message: `Agent terminal runtime could not load WebTUI (${summarizeCommandFailure(result)}).`,
  };
};

const runCommand = async (
  command: string,
  args: string[],
  options: {
    cwd?: string;
    timeoutMs: number;
  }
): Promise<CommandResult> => {
  let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    proc = Bun.spawn([command, ...args], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      timedOut: false,
    };
  }

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = fromCallback<number>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
      resolve(124);
    }, options.timeoutMs);
  });

  const [exitCode, stdout, stderr] = await Promise.all([
    Promise.race([proc.exited, timeout]),
    readStream(proc.stdout),
    readStream(proc.stderr),
  ]);
  if (timer) {
    clearTimeout(timer);
  }

  return {
    exitCode,
    stdout,
    stderr,
    timedOut,
  };
};

const readStream = async (
  stream: ReadableStream<Uint8Array> | null
): Promise<string> => {
  if (!stream) {
    return "";
  }
  return await new Response(stream).text();
};

const summarizeCommandFailure = (result: CommandResult): string => {
  if (result.timedOut) {
    return "timed out";
  }
  const text = (result.stderr || result.stdout).trim();
  if (text) {
    return text.split(/\r?\n/u).slice(-3).join(" ").trim();
  }
  return `exit ${result.exitCode}`;
};

const fail = (
  runtimeDir: string,
  message: string
): AgentTerminalRuntimeInstallResult => ({
  ok: false,
  status: "failed",
  runtimeDir,
  message,
});

const resolveImportUrl = (specifier: string): string => {
  try {
    return import.meta.resolve(specifier);
  } catch {
    return specifier;
  }
};

const isBunVirtualPath = (path: string): boolean => {
  const normalized = path.replaceAll("\\", "/");
  return (
    normalized.startsWith("/$bunfs/") ||
    /^[A-Za-z]:\/(?:\$bunfs|~BUN)\//iu.test(normalized) ||
    /^\/[A-Za-z]:\/(?:\$bunfs|~BUN)\//iu.test(normalized)
  );
};

const isTruthy = (value: string | undefined): boolean =>
  value === "1" ||
  value?.toLowerCase() === "true" ||
  value?.toLowerCase() === "yes";

const formatError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);
