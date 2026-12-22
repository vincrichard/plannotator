import { spawn, spawnSync } from "node:child_process";
/**
 * Isolated CallDiff execution over immutable review snapshots.
 *
 * CallDiff is a Node-native, synchronous Tree-sitter library. Plannotator runs
 * it in a short-lived Node 22 worker and never imports it into Bun or Pi.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { withCallFlowInstallLock } from "./call-flow-install-lock";
import {
  CALL_FLOW_CORE_LANGUAGE_ID,
  CALL_FLOW_LANGUAGES,
  getCallFlowLanguage,
  getCallFlowLanguageForPath,
  getCallFlowPatchLanguageUsage,
} from "./call-flow-languages";
import type {
  CallFlowLanguageDefinition,
  CallFlowLanguageId,
} from "./call-flow-languages";
import { CALL_FLOW_PACK_LOCKS } from "./call-flow-pack-locks";
import runtimePackageLock from "./call-flow-runtime/package-lock.json" with { type: "json" };
import runtimePackageJson from "./call-flow-runtime/package.json" with { type: "json" };
import {
  CallFlowMissingGrammarError,
  indexCallFlowImpacts,
  parseCallDiffWorkerResult,
} from "./call-flow-types";
import type {
  CallFlowAdvert,
  CallFlowInstallStage,
  CallFlowResponse,
  ParsedCallDiffWorkerResult,
} from "./call-flow-types";
import { getPlannotatorDataDir } from "./data-dir";
import { requireRecord, hasValue, isRecord } from "./project.ts";
import { gitColorFreeEnvironment } from "./review-core";
import {
  fromCallback,
  ignore,
  inOrder,
  repeated,
  sequential,
} from "./single-flight";

export const CALLDIFF_VERSION = "0.4.1";
export const CALLDIFF_COMMIT = "a3194d20ca91ef6a314273d634e9b9c0db1c2707";
export const CALLDIFF_SOURCE_SPEC = `https://github.com/tanishqkancharla/calldiff/archive/${CALLDIFF_COMMIT}.tar.gz`;
export const CALLDIFF_SOURCE_INTEGRITY =
  "sha512-5y6tjre5UE00qPrVFPurnk9RBdk8WlRok+0w41lxLt1MyPLOlNUEaAT2/j/nz2xWlhDm3DfDYvW/5KBD2b9TLg==";
export const CALLDIFF_TREE_SITTER_VERSION = "0.25.1";
const CALLDIFF_ARCHIVE_FILE = `calldiff-${CALLDIFF_COMMIT}.tar.gz`;
const MAX_CALLDIFF_ARCHIVE_BYTES = 20 * 1024 * 1024;
const MAX_PACK_ARCHIVES_BYTES = 256 * 1024 * 1024;

const CORE_GRAMMAR_PACKAGES = [
  "tree-sitter-javascript",
  "tree-sitter-typescript",
] as const;
const CORE_RUNTIME_DEPENDENCIES = [
  {
    packageName: "tree-sitter",
    version: CALLDIFF_TREE_SITTER_VERSION,
    label: "Tree-sitter",
  },
  {
    packageName: "tree-sitter-javascript",
    version: "0.25.0",
    label: "JavaScript",
  },
  {
    packageName: "tree-sitter-typescript",
    version: "0.23.2",
    label: "TypeScript",
  },
] as const;
const CORE_PRUNED_PACKAGES = [
  "@types",
  "typescript",
  "undici-types",
  "node-addon-api",
  "incur",
  "@cfworker",
  "@modelcontextprotocol",
  "@scalar",
  "@toon-format",
  "tokenx",
  "yaml",
  "zod",
] as const;

const WORKER_TIMEOUT_MS = 45_000;
const GIT_TIMEOUT_MS = 20_000;
const MAX_PROCESS_OUTPUT_BYTES = 12 * 1024 * 1024;

export interface CallFlowAnalysisInput {
  snapshotId: string;
  rawPatch: string;
  snapshot: CallFlowSnapshotSource;
  /** Revalidate mutable review state before an ok result can enter the cache. */
  verifySnapshot?: () => Promise<boolean>;
}

export interface CallFlowSnapshotSource {
  materialize: (options: {
    includedExtensions: readonly string[];
    signal?: AbortSignal;
  }) => Promise<SnapshotPlan>;
}

export interface CallFlowRuntime {
  nodePath: string;
  packageEntry: string;
  runtimeDir: string;
  grammarCacheDir: string;
  installedLanguageIds: CallFlowLanguageId[];
  managed: boolean;
  version: string;
}

export type CallFlowRuntimeResolution =
  | { ok: true; runtime: CallFlowRuntime }
  | { ok: false; reason: string; message: string };

export type CallFlowRuntimeInstallResult =
  | {
      ok: true;
      status: "installed" | "already-installed";
      runtimeDir: string;
      languageId: CallFlowLanguageId;
      message: string;
      sizeBeforePruneBytes?: number;
      sizeAfterPruneBytes?: number;
    }
  | { ok: false; status: "failed"; runtimeDir: string; message: string };

export type { CallFlowInstallStage } from "./call-flow-types";

export type CallFlowNodePreflight =
  | { ok: true }
  | { ok: false; reason: "node-unavailable" | "node-version"; message: string };

interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputLimitExceeded: boolean;
  aborted: boolean;
}

export interface SnapshotPlan {
  cwd: string;
  from: string;
  to: string;
  cleanup: () => void;
}

const WORKER_SOURCE = String.raw`
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const request: unknown = JSON.parse(input);
const diagnostics = [];
const originalError = console.error;
console.error = (...values) => {
  diagnostics.push({ level: "warning", message: values.map(String).join(" ") });
};
try {
  for (const grammar of request.grammars) {
    const packageJson = grammar.packageJson;
    if (!existsSync(packageJson)) {
      process.stdout.write(JSON.stringify({ protocol: 1, ok: false, reason: "missing-grammar", message: grammar.message, diagnostics }));
      process.exit(2);
    }
    const installed: unknown = JSON.parse(readFileSync(packageJson, "utf8"));
    if (installed.version !== grammar.version) {
      process.stdout.write(JSON.stringify({ protocol: 1, ok: false, reason: "missing-grammar", message: grammar.message, diagnostics }));
      process.exit(2);
    }
  }
  const moduleUrl = pathToFileURL(request.packageEntry).href;
  const mod = await import(moduleUrl);
  if (typeof mod.runDiff !== "function") throw new Error("CallDiff does not export runDiff().");
  const result = mod.runDiff({
    cwd: request.cwd,
    from: request.from,
    to: request.to,
    maxDepth: request.maxDepth,
    color: false,
    locs: true,
    paths: request.paths,
  });
  process.stdout.write(JSON.stringify({ protocol: 1, ok: true, version: request.version, result, diagnostics }));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stdout.write(JSON.stringify({ protocol: 1, ok: false, message, diagnostics }));
  process.exitCode = 1;
} finally {
  console.error = originalError;
}
`;

export const getCallFlowManagedRuntimeDir = (
  dataDir = getPlannotatorDataDir()
): string =>
  nodePath.join(dataDir, "vendor", "call-flow", `calldiff-${CALLDIFF_VERSION}`);

const getCallFlowGrammarCacheDir = (runtimeDir: string): string =>
  nodePath.join(runtimeDir, "grammar-cache");

const getLanguagePackageRoot = (
  runtimeDir: string,
  language: CallFlowLanguageDefinition
): string => {
  if (language.kind === "core" || language.id === "javascript-typescript") {
    return nodePath.join(runtimeDir, "node_modules", "tree-sitter-typescript");
  }
  return nodePath.join(
    getCallFlowGrammarCacheDir(runtimeDir),
    "node_modules",
    ...(language.packageName ?? "").split("/")
  );
};

const getLanguageLockMarker = (
  runtimeDir: string,
  id: CallFlowLanguageId
): string =>
  nodePath.join(
    getCallFlowGrammarCacheDir(runtimeDir),
    ".plannotator-locks",
    `${id}.json`
  );

const packHasCommittedLock = (
  runtimeDir: string,
  id: Exclude<CallFlowLanguageId, "javascript-typescript">
): boolean => {
  try {
    const installed: unknown = JSON.parse(
      readFileSync(getLanguageLockMarker(runtimeDir, id), "utf-8")
    );
    return (
      JSON.stringify(installed) === JSON.stringify(CALL_FLOW_PACK_LOCKS[id])
    );
  } catch {
    return false;
  }
};

const installDirHasCommittedPackLock = (
  installDir: string,
  id: Exclude<CallFlowLanguageId, "javascript-typescript">
): boolean => {
  try {
    const installed: unknown = JSON.parse(
      readFileSync(nodePath.join(installDir, "package-lock.json"), "utf-8")
    );
    return (
      JSON.stringify(installed) === JSON.stringify(CALL_FLOW_PACK_LOCKS[id])
    );
  } catch {
    return false;
  }
};

const readPackageVersion = (packageRoot: string): string | null => {
  try {
    const parsed = requireRecord(
      JSON.parse(
        readFileSync(nodePath.join(packageRoot, "package.json"), "utf-8")
      )
    );
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
};

const isLanguageInstalled = (
  runtimeDir: string,
  language: CallFlowLanguageDefinition,
  managed: boolean
): boolean => {
  if (language.kind === "core" || language.id === "javascript-typescript") {
    return true;
  }
  const packageRoot = managed
    ? getLanguagePackageRoot(runtimeDir, language)
    : nodePath.join(
        runtimeDir,
        "node_modules",
        ...(language.packageName ?? "").split("/")
      );
  if (readPackageVersion(packageRoot) !== language.packageVersion) {
    return false;
  }
  return !managed || packHasCommittedLock(runtimeDir, language.id);
};

const resolvePackageEntry = (packageRoot: string): string | null => {
  // Import the analysis module directly. dist/index.js eagerly exports the
  // CLI, which pulls an otherwise-unused schema/MCP dependency tree into the
  // managed runtime.
  const entry = nodePath.join(packageRoot, "dist", "run.js");
  return existsSync(entry) ? entry : null;
};

const runtimeJson = (value: unknown): string =>
  `${JSON.stringify(value, null, 2)}\n`;

const hasCommittedRuntimeLock = (runtimeDir: string): boolean => {
  try {
    const lock: unknown = JSON.parse(
      readFileSync(nodePath.join(runtimeDir, "package-lock.json"), "utf-8")
    );
    return JSON.stringify(lock) === JSON.stringify(runtimePackageLock);
  } catch {
    return false;
  }
};

const runCommand = async (
  executable: string,
  args: readonly string[],
  options: {
    cwd?: string;
    input?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  } = {}
): Promise<CommandResult> => {
  const maxOutputBytes = options.maxOutputBytes ?? MAX_PROCESS_OUTPUT_BYTES;
  return await fromCallback((resolvePromise) => {
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let outputLimitExceeded = false;
    let aborted = false;
    const kill = (): void => {
      try {
        if (process.platform !== "win32" && hasValue(child.pid)) {
          process.kill(-child.pid, "SIGKILL");
        } else if (process.platform === "win32" && hasValue(child.pid)) {
          const killed = spawnSync(
            "taskkill.exe",
            ["/pid", String(child.pid), "/t", "/f"],
            {
              stdio: "ignore",
              windowsHide: true,
            }
          );
          if (killed.status !== 0) {
            child.kill("SIGKILL");
          }
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* process already exited */
        }
      }
    };
    const append = (
      current: string,
      currentBytes: number,
      chunk: Buffer
    ): { value: string; bytes: number } => {
      if (stdoutBytes + stderrBytes + chunk.length > maxOutputBytes) {
        outputLimitExceeded = true;
        kill();
        return { value: current, bytes: currentBytes };
      }
      return {
        value: current + chunk.toString("utf-8"),
        bytes: currentBytes + chunk.length,
      };
    };
    child.stdout.on("data", (chunk: Buffer) => {
      const next = append(stdout, stdoutBytes, chunk);
      stdout = next.value;
      stdoutBytes = next.bytes;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const next = append(stderr, stderrBytes, chunk);
      stderr = next.value;
      stderrBytes = next.bytes;
    });
    child.on("error", (error) => {
      const next = append(stderr, stderrBytes, Buffer.from(error.message));
      stderr = next.value;
      stderrBytes = next.bytes;
    });
    // A killed process or failed spawn can reject stdin while the child error
    // is already being handled above. Do not let that secondary EPIPE escape.
    child.stdin.on("error", ignore);
    const abort = (): void => {
      aborted = true;
      kill();
    };
    if (options.signal?.aborted === true) {
      abort();
    } else {
      options.signal?.addEventListener("abort", abort, { once: true });
    }
    const timer = hasValue(options.timeoutMs)
      ? setTimeout(() => {
          timedOut = true;
          kill();
        }, options.timeoutMs)
      : null;
    child.on("close", (exitCode) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      options.signal?.removeEventListener("abort", abort);
      resolvePromise({
        exitCode: exitCode ?? 1,
        stdout,
        stderr,
        timedOut,
        outputLimitExceeded,
        aborted,
      });
    });
    if (options.input === undefined) {
      child.stdin.end();
    } else {
      child.stdin.end(options.input);
    }
  });
};

const checkNode22 = async (
  executablePath: string
): Promise<{ ok: true } | { ok: false; message: string }> => {
  const result = await runCommand(executablePath, ["--version"], {
    timeoutMs: 3000,
  });
  const match = /^v(?<major>\d+)/u.exec(result.stdout.trim());
  if (result.exitCode !== 0 || !match) {
    return { ok: false, message: "Node.js could not be started." };
  }
  if (Number(match[1]) < 22) {
    return {
      ok: false,
      message: `Node.js 22 or newer is required (found ${result.stdout.trim()}).`,
    };
  }
  return { ok: true };
};

const findExecutable = (name: string): string | null => {
  const pathValue = process.env.PATH;
  if (!hasValue(pathValue)) {
    return null;
  }
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
      : [""];
  for (const directory of pathValue.split(
    process.platform === "win32" ? ";" : ":"
  )) {
    if (!directory) {
      continue;
    }
    for (const extension of extensions) {
      const candidate = nodePath.join(directory, `${name}${extension}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
};

/**
 * Cheap Node availability check used before any runtime download starts.
 * The in-app install endpoint runs this preflight synchronously so a
 * missing or too-old Node reports immediately, without background work.
 */
export const preflightCallFlowNode =
  async (): Promise<CallFlowNodePreflight> => {
    const nodeExecutable = findExecutable("node");
    if (!hasValue(nodeExecutable)) {
      return {
        ok: false,
        reason: "node-unavailable",
        message:
          "Call flow requires Node.js 22 or newer, which was not found on PATH.",
      };
    }
    const nodeCheck = await checkNode22(nodeExecutable);
    if (!nodeCheck.ok) {
      return { ok: false, reason: "node-version", message: nodeCheck.message };
    }
    return { ok: true };
  };

/** Resolve the pruned core and report independently installed language packs. */
export const resolveCallFlowRuntime =
  async (): Promise<CallFlowRuntimeResolution> => {
    const nodeExecutable = findExecutable("node");
    if (!hasValue(nodeExecutable)) {
      return {
        ok: false,
        reason: "node-unavailable",
        message: "Call flow requires Node.js 22 or newer.",
      };
    }
    const nodeCheck = await checkNode22(nodeExecutable);
    if (!nodeCheck.ok) {
      return { ok: false, reason: "node-version", message: nodeCheck.message };
    }

    const override = process.env.PLANNOTATOR_CALLDIFF_PATH?.trim();
    if (hasValue(override) && !nodePath.isAbsolute(override)) {
      return {
        ok: false,
        reason: "override-relative",
        message: "PLANNOTATOR_CALLDIFF_PATH must be an absolute path.",
      };
    }
    const runtimeDir = override ?? getCallFlowManagedRuntimeDir();
    const managed = !hasValue(override);
    const packageRoot = hasValue(override)
      ? runtimeDir
      : nodePath.join(runtimeDir, "node_modules", "calldiff");
    const version = readPackageVersion(packageRoot);
    const packageEntry = resolvePackageEntry(packageRoot);
    if (!hasValue(version) || !hasValue(packageEntry)) {
      return {
        ok: false,
        reason: "runtime-unavailable",
        message: hasValue(override)
          ? `PLANNOTATOR_CALLDIFF_PATH does not contain a built CallDiff package: ${runtimeDir}`
          : "The Call flow core is not installed.",
      };
    }
    if (version !== CALLDIFF_VERSION) {
      return {
        ok: false,
        reason: "version-mismatch",
        message: `CallDiff ${version} is installed; Plannotator requires ${CALLDIFF_VERSION}.`,
      };
    }
    if (!hasValue(override)) {
      const revisionPath = nodePath.join(runtimeDir, ".calldiff-revision");
      const installedRevision = existsSync(revisionPath)
        ? readFileSync(revisionPath, "utf-8").trim()
        : "";
      if (installedRevision !== CALLDIFF_COMMIT) {
        return {
          ok: false,
          reason: "revision-mismatch",
          message:
            "The managed Call flow core is stale and needs reinstalling.",
        };
      }
      if (!hasCommittedRuntimeLock(runtimeDir)) {
        return {
          ok: false,
          reason: "runtime-lock-mismatch",
          message:
            "The managed Call flow core dependency lock is stale and needs reinstalling.",
        };
      }
    }
    const invalidCore = CORE_RUNTIME_DEPENDENCIES.filter(
      ({ packageName, version: expected }) =>
        readPackageVersion(
          nodePath.join(runtimeDir, "node_modules", packageName)
        ) !== expected
    );
    if (invalidCore.length > 0) {
      return {
        ok: false,
        reason: "core-incomplete",
        message: `The Call flow core has missing or stale dependencies (${invalidCore.map(({ label }) => label).join(", ")}). Reinstall its managed runtime.`,
      };
    }
    const installedLanguageIds = CALL_FLOW_LANGUAGES.filter((language) =>
      isLanguageInstalled(runtimeDir, language, managed)
    ).map((language) => language.id);
    return {
      ok: true,
      runtime: {
        nodePath: nodeExecutable,
        packageEntry,
        runtimeDir,
        grammarCacheDir: managed
          ? getCallFlowGrammarCacheDir(runtimeDir)
          : runtimeDir,
        installedLanguageIds,
        managed,
        version,
      },
    };
  };

const writeRuntimeManifest = (runtimeDir: string): void => {
  writeFileSync(
    nodePath.join(runtimeDir, "package.json"),
    runtimeJson(runtimePackageJson),
    "utf-8"
  );
  writeFileSync(
    nodePath.join(runtimeDir, "package-lock.json"),
    runtimeJson(runtimePackageLock),
    "utf-8"
  );
};

const removeDirectoryBestEffort = (path: string): void => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Antivirus and native grammar handles can briefly keep Windows directories
    // busy. Cleanup must never replace the caller-visible analysis/install result.
  }
};

const downloadVerifiedCallDiffArchive = async (
  destination: string,
  onStage: (stage: CallFlowInstallStage) => void
): Promise<void> => {
  onStage("downloading");
  const response = await fetch(CALLDIFF_SOURCE_SPEC, {
    redirect: "follow",
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`CallDiff download failed with HTTP ${response.status}.`);
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  const hash = createHash("sha512");
  let totalBytes = 0;
  for await (const { done, value } of repeated(
    async () => await reader.read()
  )) {
    if (done) {
      break;
    }
    const chunk = Buffer.from(value);
    totalBytes += chunk.length;
    if (totalBytes > MAX_CALLDIFF_ARCHIVE_BYTES) {
      await reader.cancel();
      throw new Error(
        "CallDiff source archive exceeded the 20 MB install limit."
      );
    }
    hash.update(chunk);
    chunks.push(chunk);
  }
  onStage("verifying");
  const integrity = `sha512-${hash.digest("base64")}`;
  if (integrity !== CALLDIFF_SOURCE_INTEGRITY) {
    throw new Error(
      "CallDiff source archive failed its repository-pinned SHA-512 check."
    );
  }
  // No archive bytes are written, unpacked, or passed to npm until the digest
  // above matches the repository-owned pin.
  writeFileSync(destination, Buffer.concat(chunks, totalBytes));
};

interface VerifiedLockArtifact {
  url: string;
  integrity: string;
  bytes: Buffer;
}

const downloadVerifiedLockArtifacts = async (
  lock: unknown,
  destination: string,
  onStage: (stage: CallFlowInstallStage) => void
): Promise<string[]> => {
  const { packages } = requireRecord(lock);
  if (!isRecord(packages)) {
    throw new Error("The committed grammar lock has no package records.");
  }
  const specs = new Map<string, { url: string; integrity: string }>();
  for (const entry of Object.values(packages)) {
    if (
      !isRecord(entry) ||
      typeof entry.resolved !== "string" ||
      !entry.resolved.startsWith("https://")
    ) {
      continue;
    }
    if (
      typeof entry.integrity !== "string" ||
      !entry.integrity.startsWith("sha512-")
    ) {
      throw new Error(
        `The committed grammar lock has no SHA-512 integrity for ${entry.resolved}.`
      );
    }
    specs.set(`${entry.resolved}\0${entry.integrity}`, {
      url: entry.resolved,
      integrity: entry.integrity,
    });
  }
  if (specs.size === 0) {
    throw new Error(
      "The committed grammar lock has no downloadable package artifacts."
    );
  }

  onStage("downloading");
  const downloaded: VerifiedLockArtifact[] = [];
  let totalBytes = 0;
  for await (const spec of sequential(specs.values())) {
    const response = await fetch(spec.url, {
      redirect: "follow",
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok || !response.body) {
      throw new Error(
        `Pinned grammar download failed with HTTP ${response.status}.`
      );
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let artifactBytes = 0;
    for await (const { done, value } of repeated(
      async () => await reader.read()
    )) {
      if (done) {
        break;
      }
      const chunk = Buffer.from(value);
      artifactBytes += chunk.length;
      totalBytes += chunk.length;
      if (totalBytes > MAX_PACK_ARCHIVES_BYTES) {
        await reader.cancel();
        throw new Error(
          "Pinned grammar downloads exceeded the 256 MB install limit."
        );
      }
      chunks.push(chunk);
    }
    downloaded.push({ ...spec, bytes: Buffer.concat(chunks, artifactBytes) });
  }

  onStage("verifying");
  mkdirSync(destination, { recursive: true });
  const verifiedPaths: string[] = [];
  for (const [index, artifact] of downloaded.entries()) {
    const integrity = `sha512-${createHash("sha512").update(artifact.bytes).digest("base64")}`;
    if (integrity !== artifact.integrity) {
      throw new Error(
        `Pinned grammar package failed its repository-owned SHA-512 check: ${artifact.url}`
      );
    }
    const path = nodePath.join(destination, `artifact-${index}.tgz`);
    // Only verified bytes become visible to npm.
    writeFileSync(path, artifact.bytes);
    verifiedPaths.push(path);
  }
  return verifiedPaths;
};

const seedVerifiedNpmCache = async (
  npmPath: string,
  installDir: string,
  artifacts: readonly string[]
): Promise<string> => {
  const cacheDir = nodePath.join(installDir, ".verified-npm-cache");
  await inOrder(artifacts, async (artifact) => {
    const cached = await runCommand(
      npmPath,
      ["cache", "add", artifact, "--cache", cacheDir, "--ignore-scripts"],
      {
        cwd: installDir,
        timeoutMs: 60_000,
        maxOutputBytes: 1024 * 1024,
        env: {
          ...process.env,
          npm_config_offline: "true",
          NPM_CONFIG_OFFLINE: "true",
          npm_config_ignore_scripts: "true",
          NPM_CONFIG_IGNORE_SCRIPTS: "true",
        },
      }
    );
    if (cached.exitCode !== 0) {
      throw new Error(
        cached.stderr.trim() ||
          cached.stdout.trim() ||
          "Could not stage a verified grammar package."
      );
    }
  });
  return cacheDir;
};

const PRUNED_PACKAGE_DIRECTORIES = [
  "build",
  "src",
  "vendor",
  "queries",
  "common",
  "grammars",
  "typescript",
  "tsx",
] as const;

const removeDirectoryStrict = (path: string): void => {
  rmSync(path, { recursive: true, force: true });
};

const assertPathRemoved = (path: string, description: string): void => {
  if (existsSync(path)) {
    throw new Error(`Call-flow pruning did not remove ${description}.`);
  }
};

const prunePrebuilds = (packageRoot: string): void => {
  const prebuilds = nodePath.join(packageRoot, "prebuilds");
  if (!existsSync(prebuilds)) {
    return;
  }
  const currentPlatform = `${process.platform}-${process.arch}`;
  for (const entry of readdirSync(prebuilds)) {
    if (entry !== currentPlatform) {
      removeDirectoryStrict(nodePath.join(prebuilds, entry));
    }
  }
};

const assertNativePackagePruned = (packageRoot: string): void => {
  for (const directory of PRUNED_PACKAGE_DIRECTORIES) {
    if (directory !== "build") {
      assertPathRemoved(
        nodePath.join(packageRoot, directory),
        `${nodePath.basename(packageRoot)}/${directory}`
      );
    }
  }
  assertPathRemoved(
    nodePath.join(packageRoot, "node_modules"),
    `${nodePath.basename(packageRoot)}/node_modules`
  );
  for (const file of ["binding.gyp", "grammar.js", "tree-sitter.json"]) {
    assertPathRemoved(
      nodePath.join(packageRoot, file),
      `${nodePath.basename(packageRoot)}/${file}`
    );
  }
  const prebuilds = nodePath.join(packageRoot, "prebuilds");
  if (existsSync(prebuilds)) {
    const currentPlatform = `${process.platform}-${process.arch}`;
    const foreign = readdirSync(prebuilds).filter(
      (entry) => entry !== currentPlatform
    );
    if (foreign.length > 0) {
      throw new Error(
        `Call-flow pruning retained foreign ${nodePath.basename(packageRoot)} prebuilds: ${foreign.join(", ")}.`
      );
    }
  }
  const assertOnlyNativeAddons = (directory: string): void => {
    if (!existsSync(directory)) {
      return;
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = nodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        assertOnlyNativeAddons(path);
      } else if (!entry.isFile() || !entry.name.endsWith(".node")) {
        throw new Error(
          `Call-flow pruning retained a non-runtime build artifact in ${nodePath.basename(packageRoot)}: ${entry.name}.`
        );
      }
    }
  };
  assertOnlyNativeAddons(nodePath.join(packageRoot, "build"));
  const bindings = nodePath.join(packageRoot, "bindings", "node");
  if (existsSync(bindings)) {
    const retainedSource = readdirSync(bindings).find(
      (file) => file === "binding.cc" || file.endsWith("_test.js")
    );
    if (hasValue(retainedSource)) {
      throw new Error(
        `Call-flow pruning retained ${nodePath.basename(packageRoot)}/${retainedSource}.`
      );
    }
  }
  if (existsSync(packageRoot)) {
    const wasm = readdirSync(packageRoot).find((file) =>
      file.endsWith(".wasm")
    );
    if (hasValue(wasm)) {
      throw new Error(
        `Call-flow pruning retained ${nodePath.basename(packageRoot)}/${wasm}.`
      );
    }
  }
};

/** Keep only the loadable native payload for one npm Tree-sitter package. */
export const pruneCallFlowNativePackage = (packageRoot: string): void => {
  const builtAddons: { name: string; bytes: Buffer }[] = [];
  const collectBuiltAddons = (directory: string): void => {
    if (!existsSync(directory)) {
      return;
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = nodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        collectBuiltAddons(path);
      } else if (entry.isFile() && entry.name.endsWith(".node")) {
        builtAddons.push({
          name: nodePath.basename(path),
          bytes: readFileSync(path),
        });
      }
    }
  };
  collectBuiltAddons(nodePath.join(packageRoot, "build"));
  prunePrebuilds(packageRoot);
  for (const directory of PRUNED_PACKAGE_DIRECTORIES) {
    removeDirectoryStrict(nodePath.join(packageRoot, directory));
  }
  removeDirectoryStrict(nodePath.join(packageRoot, "node_modules"));
  const bindings = nodePath.join(packageRoot, "bindings", "node");
  if (existsSync(bindings)) {
    for (const file of readdirSync(bindings)) {
      if (file === "binding.cc" || file.endsWith("_test.js")) {
        rmSync(nodePath.join(bindings, file), { force: true });
      }
    }
  }
  for (const file of ["binding.gyp", "grammar.js", "tree-sitter.json"]) {
    rmSync(nodePath.join(packageRoot, file), { force: true });
  }
  if (builtAddons.length > 0) {
    const releaseDir = nodePath.join(packageRoot, "build", "Release");
    mkdirSync(releaseDir, { recursive: true });
    for (const addon of builtAddons) {
      writeFileSync(nodePath.join(releaseDir, addon.name), addon.bytes);
    }
  }
  if (existsSync(packageRoot)) {
    for (const file of readdirSync(packageRoot)) {
      if (file.endsWith(".wasm")) {
        rmSync(nodePath.join(packageRoot, file), { force: true });
      }
    }
  }
  assertNativePackagePruned(packageRoot);
};

const pruneCoreRuntime = (runtimeDir: string): void => {
  for (const packageName of ["tree-sitter", ...CORE_GRAMMAR_PACKAGES]) {
    pruneCallFlowNativePackage(
      nodePath.join(runtimeDir, "node_modules", packageName)
    );
  }
  const packageRoot = nodePath.join(runtimeDir, "node_modules", "calldiff");
  removeDirectoryStrict(nodePath.join(packageRoot, "src"));
  for (const file of readdirSync(nodePath.join(packageRoot, "dist"))) {
    if (
      file.startsWith("cli.") ||
      file === "index.js" ||
      file === "index.d.ts"
    ) {
      rmSync(nodePath.join(packageRoot, "dist", file), { force: true });
    }
  }
  for (const packagePath of CORE_PRUNED_PACKAGES) {
    removeDirectoryStrict(
      nodePath.join(runtimeDir, "node_modules", ...packagePath.split("/"))
    );
  }
  removeDirectoryStrict(nodePath.join(runtimeDir, "node_modules", ".bin"));
  assertPathRemoved(nodePath.join(packageRoot, "src"), "calldiff/src");
  for (const packagePath of CORE_PRUNED_PACKAGES) {
    assertPathRemoved(
      nodePath.join(runtimeDir, "node_modules", ...packagePath.split("/")),
      `node_modules/${packagePath}`
    );
  }
  assertPathRemoved(
    nodePath.join(runtimeDir, "node_modules", ".bin"),
    "node_modules/.bin"
  );
};

const validationFilesForLanguage = (id: CallFlowLanguageId): string[] => {
  if (id === CALL_FLOW_CORE_LANGUAGE_ID) {
    // Exercise both independently pinned core grammar packages after pruning.
    return ["validation.js", "validation.ts"];
  }
  const [extension] = getCallFlowLanguage(id).extensions;
  return [`validation${extension}`];
};

const createNpmBlocker = async (): Promise<{
  path: string;
  cleanup: () => void;
}> => {
  const root = await mkdtemp(
    nodePath.join(tmpdir(), "plannotator-call-flow-path-")
  );
  if (process.platform === "win32") {
    writeFileSync(
      nodePath.join(root, "npm.cmd"),
      "@echo CallDiff package installation is disabled during analysis. 1>&2\r\n@exit /b 91\r\n",
      "utf-8"
    );
    writeFileSync(nodePath.join(root, "npm.exe"), "", "utf-8");
  } else {
    const blocker = nodePath.join(root, "npm");
    writeFileSync(
      blocker,
      "#!/bin/sh\necho 'CallDiff package installation is disabled during analysis.' >&2\nexit 91\n",
      "utf-8"
    );
    chmodSync(blocker, 0o700);
  }
  return {
    path: root,
    cleanup: () => {
      removeDirectoryBestEffort(root);
    },
  };
};

const validatePrunedLanguage = async (
  nodeExecutable: string,
  runtimeDir: string,
  grammarCacheDir: string,
  ids: readonly CallFlowLanguageId[]
): Promise<void> => {
  const extractEntry = nodePath.join(
    runtimeDir,
    "node_modules",
    "calldiff",
    "dist",
    "extract.js"
  );
  const script = String.raw`
import { pathToFileURL } from "node:url";

const request: unknown = JSON.parse(process.argv[1]);
const mod = await import(pathToFileURL(request.extractEntry).href);
for (const file of request.files) mod.extractFunctions(file, "");
`;
  const npmBlocker = await createNpmBlocker();
  try {
    const result = await runCommand(
      nodeExecutable,
      [
        "--input-type=module",
        "--eval",
        script,
        JSON.stringify({
          extractEntry,
          files: ids.flatMap(validationFilesForLanguage),
        }),
      ],
      {
        cwd: runtimeDir,
        timeoutMs: 20_000,
        maxOutputBytes: 1024 * 1024,
        env: {
          ...process.env,
          // CallDiff runs git itself; keep a user's `color.diff = always` from
          // wrapping its diff in ANSI escapes (#1661).
          ...gitColorFreeEnvironment(process.env),
          PATH: `${npmBlocker.path}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
          CALLDIFF_GRAMMAR_CACHE: grammarCacheDir,
          npm_config_offline: "true",
          NPM_CONFIG_OFFLINE: "true",
          npm_config_ignore_scripts: "true",
          NPM_CONFIG_IGNORE_SCRIPTS: "true",
        },
      }
    );
    if (result.exitCode !== 0) {
      throw new Error(
        result.stderr.trim() ||
          result.stdout.trim() ||
          "The pruned grammar failed runtime validation."
      );
    }
  } finally {
    npmBlocker.cleanup();
  }
};

const ensureGrammarCacheManifest = (cacheDir: string): void => {
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(
    nodePath.join(cacheDir, "package.json"),
    runtimeJson({
      name: "plannotator-calldiff-grammar-cache",
      private: true,
    }),
    "utf-8"
  );
};

const preserveValidatedLanguagePacks = async (
  nodeExecutable: string,
  currentRuntimeDir: string,
  candidateRuntimeDir: string
): Promise<void> => {
  const candidateCache = getCallFlowGrammarCacheDir(candidateRuntimeDir);
  ensureGrammarCacheManifest(candidateCache);
  for await (const language of sequential(CALL_FLOW_LANGUAGES)) {
    if (
      language.kind !== "pack" ||
      !isLanguageInstalled(currentRuntimeDir, language, true)
    ) {
      continue;
    }
    const packId = language.id;
    const currentRoot = getLanguagePackageRoot(currentRuntimeDir, language);
    const candidateRoot = getLanguagePackageRoot(candidateRuntimeDir, language);
    mkdirSync(nodePath.dirname(candidateRoot), { recursive: true });
    cpSync(currentRoot, candidateRoot, { recursive: true, force: true });
    try {
      await validatePrunedLanguage(
        nodeExecutable,
        candidateRuntimeDir,
        candidateCache,
        [language.id]
      );
      const marker = getLanguageLockMarker(candidateRuntimeDir, language.id);
      mkdirSync(nodePath.dirname(marker), { recursive: true });
      writeFileSync(marker, runtimeJson(CALL_FLOW_PACK_LOCKS[packId]), "utf-8");
    } catch {
      // A pack whose files no longer load is not independently verified and
      // must not cross the atomic core repair boundary.
      removeDirectoryStrict(candidateRoot);
    }
  }
};

/** Recursively measure installed bytes for size regression tests and release evidence. */
export const measureCallFlowDirectoryBytes = (path: string): number => {
  if (!existsSync(path)) {
    return 0;
  }
  const stat = statSync(path);
  if (!stat.isDirectory()) {
    return stat.size;
  }
  return readdirSync(path).reduce(
    (total, entry) =>
      total + measureCallFlowDirectoryBytes(nodePath.join(path, entry)),
    0
  );
};

const installCallFlowRuntimeUnlocked = async (
  onStage: (stage: CallFlowInstallStage) => void
): Promise<CallFlowRuntimeInstallResult> => {
  const runtimeDir = getCallFlowManagedRuntimeDir();
  const nodeExecutable = findExecutable("node");
  const npmPath = findExecutable("npm");
  if (!hasValue(nodeExecutable) || !hasValue(npmPath)) {
    return {
      ok: false,
      status: "failed",
      runtimeDir,
      message: "Call-flow runtime requires Node.js 22+ and npm.",
    };
  }
  const nodeCheck = await checkNode22(nodeExecutable);
  if (!nodeCheck.ok) {
    return {
      ok: false,
      status: "failed",
      runtimeDir,
      message: nodeCheck.message,
    };
  }

  const existing = await resolveCallFlowRuntime();
  if (existing.ok && existing.runtime.runtimeDir === runtimeDir) {
    return {
      ok: true,
      status: "already-installed",
      runtimeDir,
      languageId: CALL_FLOW_CORE_LANGUAGE_ID,
      message: `Call-flow core already installed at ${runtimeDir}.`,
    };
  }
  const runtimeParent = nodePath.dirname(runtimeDir);
  mkdirSync(runtimeParent, { recursive: true });
  const installDir = await mkdtemp(
    nodePath.join(runtimeParent, ".calldiff-install-")
  );
  const backupDir = `${runtimeDir}.previous-${process.pid}-${Date.now()}`;
  try {
    writeRuntimeManifest(installDir);
    await downloadVerifiedCallDiffArchive(
      nodePath.join(installDir, CALLDIFF_ARCHIVE_FILE),
      onStage
    );

    onStage("installing-deps");
    const install = await runCommand(
      npmPath,
      [
        "ci",
        "--ignore-scripts",
        "--omit=dev",
        "--no-audit",
        "--no-fund",
        "--legacy-peer-deps",
      ],
      { cwd: installDir, timeoutMs: 240_000, maxOutputBytes: 4 * 1024 * 1024 }
    );
    checkInstallCommand(install, "npm ci failed");

    // npm ci intentionally ran with every lifecycle script disabled. Only the
    // integrity-locked parser packages are rebuilt, as one explicit step.
    const rebuild = await runCommand(
      npmPath,
      [
        "rebuild",
        "--no-audit",
        "--no-fund",
        "--legacy-peer-deps",
        "tree-sitter",
        ...CORE_GRAMMAR_PACKAGES,
      ],
      {
        cwd: installDir,
        timeoutMs: 240_000,
        maxOutputBytes: 4 * 1024 * 1024,
        env: {
          ...process.env,
          npm_config_ignore_scripts: "false",
          NPM_CONFIG_IGNORE_SCRIPTS: "false",
        },
      }
    );
    checkInstallCommand(rebuild, "grammar rebuild failed");

    onStage("building");
    const packageRoot = nodePath.join(installDir, "node_modules", "calldiff");
    const tscPath =
      process.platform === "win32"
        ? nodePath.join(installDir, "node_modules", ".bin", "tsc.cmd")
        : nodePath.join(installDir, "node_modules", ".bin", "tsc");
    const build = await runCommand(tscPath, ["-p", "tsconfig.json"], {
      cwd: packageRoot,
      timeoutMs: 120_000,
      maxOutputBytes: 4 * 1024 * 1024,
    });
    checkInstallCommand(build, "CallDiff TypeScript build failed");

    rmSync(nodePath.join(installDir, CALLDIFF_ARCHIVE_FILE), { force: true });
    writeFileSync(
      nodePath.join(installDir, ".calldiff-revision"),
      `${CALLDIFF_COMMIT}\n`,
      "utf-8"
    );
    if (
      readPackageVersion(packageRoot) !== CALLDIFF_VERSION ||
      !hasValue(resolvePackageEntry(packageRoot))
    ) {
      throw new Error(
        "The verified CallDiff package did not produce the expected runtime entry."
      );
    }
    if (!hasCommittedRuntimeLock(installDir)) {
      throw new Error("npm changed the committed call-flow dependency lock.");
    }
    const sizeBeforePruneBytes = measureCallFlowDirectoryBytes(installDir);
    pruneCoreRuntime(installDir);
    ensureGrammarCacheManifest(getCallFlowGrammarCacheDir(installDir));
    await validatePrunedLanguage(
      nodeExecutable,
      installDir,
      getCallFlowGrammarCacheDir(installDir),
      [CALL_FLOW_CORE_LANGUAGE_ID]
    );
    const sizeAfterPruneBytes = measureCallFlowDirectoryBytes(installDir);

    // A core repair preserves only packs whose exact marker, package version,
    // and native payload all still validate against the candidate core.
    const nextCache = getCallFlowGrammarCacheDir(installDir);
    await preserveValidatedLanguagePacks(
      nodeExecutable,
      runtimeDir,
      installDir
    );
    ensureGrammarCacheManifest(nextCache);

    if (existsSync(runtimeDir)) {
      renameSync(runtimeDir, backupDir);
    }
    try {
      renameSync(installDir, runtimeDir);
    } catch (error) {
      if (existsSync(backupDir)) {
        renameSync(backupDir, runtimeDir);
      }
      throw error;
    }
    removeDirectoryBestEffort(backupDir);
    return {
      ok: true,
      status: "installed",
      runtimeDir,
      languageId: CALL_FLOW_CORE_LANGUAGE_ID,
      sizeBeforePruneBytes,
      sizeAfterPruneBytes,
      message: `Installed the pruned CallDiff ${CALLDIFF_VERSION} core at ${runtimeDir}.`,
    };
  } catch (error) {
    return {
      ok: false,
      status: "failed",
      runtimeDir,
      message: (error instanceof Error ? error.message : String(error)).slice(
        0,
        2000
      ),
    };
  } finally {
    removeDirectoryBestEffort(installDir);
  }
};

export const installCallFlowRuntime = async (
  onStage: (stage: CallFlowInstallStage) => void = ignore
): Promise<CallFlowRuntimeInstallResult> =>
  await withCallFlowInstallLock(
    async () => await installCallFlowRuntimeUnlocked(onStage)
  );

const packManifest = (
  id: Exclude<CallFlowLanguageId, "javascript-typescript">
): Record<string, unknown> => {
  const root = CALL_FLOW_PACK_LOCKS[id].packages[""];
  if (!isRecord(root) || Array.isArray(root)) {
    throw new Error(`The committed ${id} grammar lock has no root package.`);
  }
  const record = root;
  return {
    name: record.name,
    version: record.version,
    private: true,
    dependencies: record.dependencies,
  };
};

const installCallFlowLanguagePackUnlocked = async (
  id: Exclude<CallFlowLanguageId, "javascript-typescript">,
  onStage: (stage: CallFlowInstallStage) => void
): Promise<CallFlowRuntimeInstallResult> => {
  const runtimeDir = getCallFlowManagedRuntimeDir();
  const language = getCallFlowLanguage(id);
  const nodeExecutable = findExecutable("node");
  const npmPath = findExecutable("npm");
  if (!hasValue(nodeExecutable) || !hasValue(npmPath)) {
    return {
      ok: false,
      status: "failed",
      runtimeDir,
      message: "Call-flow language packs require Node.js 22+ and npm.",
    };
  }
  const runtime = await resolveCallFlowRuntime();
  if (
    !runtime.ok ||
    !runtime.runtime.managed ||
    runtime.runtime.runtimeDir !== runtimeDir
  ) {
    return {
      ok: false,
      status: "failed",
      runtimeDir,
      message: runtime.ok
        ? "Language packs cannot be installed into PLANNOTATOR_CALLDIFF_PATH."
        : runtime.message,
    };
  }
  if (runtime.runtime.installedLanguageIds.includes(id)) {
    return {
      ok: true,
      status: "already-installed",
      runtimeDir,
      languageId: id,
      message: `${language.label} support is already installed.`,
    };
  }

  const runtimeParent = nodePath.dirname(runtimeDir);
  const installDir = await mkdtemp(
    nodePath.join(runtimeParent, `.calldiff-${id}-install-`)
  );
  const stagingCache = await mkdtemp(
    nodePath.join(runtimeDir, `.grammar-cache-${id}-`)
  );
  const packageRoot = nodePath.join(
    installDir,
    "node_modules",
    ...(language.packageName ?? "").split("/")
  );
  const stagedPackageRoot = nodePath.join(
    stagingCache,
    "node_modules",
    ...(language.packageName ?? "").split("/")
  );
  const finalPackageRoot = getLanguagePackageRoot(runtimeDir, language);
  const backupPackageRoot = `${finalPackageRoot}.previous-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(
      nodePath.join(installDir, "package.json"),
      runtimeJson(packManifest(id)),
      "utf-8"
    );
    writeFileSync(
      nodePath.join(installDir, "package-lock.json"),
      runtimeJson(CALL_FLOW_PACK_LOCKS[id]),
      "utf-8"
    );
    const verifiedArtifacts = await downloadVerifiedLockArtifacts(
      CALL_FLOW_PACK_LOCKS[id],
      nodePath.join(installDir, ".verified-artifacts"),
      onStage
    );
    const npmCacheDir = await seedVerifiedNpmCache(
      npmPath,
      installDir,
      verifiedArtifacts
    );
    onStage("installing-deps");
    const install = await runCommand(
      npmPath,
      [
        "ci",
        "--offline",
        "--cache",
        npmCacheDir,
        "--ignore-scripts",
        "--omit=dev",
        "--no-audit",
        "--no-fund",
        "--legacy-peer-deps",
      ],
      {
        cwd: installDir,
        timeoutMs: 240_000,
        maxOutputBytes: 4 * 1024 * 1024,
        env: {
          ...process.env,
          npm_config_offline: "true",
          NPM_CONFIG_OFFLINE: "true",
          npm_config_ignore_scripts: "true",
          NPM_CONFIG_IGNORE_SCRIPTS: "true",
        },
      }
    );
    checkInstallCommand(install, "npm ci failed");

    if (!installDirHasCommittedPackLock(installDir, id)) {
      throw new Error(
        `npm changed the committed ${language.label} dependency lock.`
      );
    }

    onStage("building");
    const rebuild = await runCommand(
      npmPath,
      [
        "rebuild",
        "--no-audit",
        "--no-fund",
        "--legacy-peer-deps",
        language.packageName ?? "",
      ],
      {
        cwd: installDir,
        timeoutMs: 240_000,
        maxOutputBytes: 4 * 1024 * 1024,
        env: {
          ...process.env,
          npm_config_ignore_scripts: "false",
          NPM_CONFIG_IGNORE_SCRIPTS: "false",
        },
      }
    );
    checkInstallCommand(rebuild, "grammar rebuild failed");

    if (readPackageVersion(packageRoot) !== language.packageVersion) {
      throw new Error(
        `${language.label} did not install at the repository-pinned version.`
      );
    }
    const sizeBeforePruneBytes = measureCallFlowDirectoryBytes(packageRoot);
    pruneCallFlowNativePackage(packageRoot);
    const sizeAfterPruneBytes = measureCallFlowDirectoryBytes(packageRoot);
    mkdirSync(nodePath.dirname(stagedPackageRoot), { recursive: true });
    cpSync(packageRoot, stagedPackageRoot, { recursive: true });
    ensureGrammarCacheManifest(stagingCache);
    await validatePrunedLanguage(nodeExecutable, runtimeDir, stagingCache, [
      id,
    ]);

    ensureGrammarCacheManifest(getCallFlowGrammarCacheDir(runtimeDir));
    mkdirSync(nodePath.dirname(finalPackageRoot), { recursive: true });
    if (existsSync(finalPackageRoot)) {
      renameSync(finalPackageRoot, backupPackageRoot);
    }
    try {
      renameSync(stagedPackageRoot, finalPackageRoot);
      mkdirSync(nodePath.dirname(getLanguageLockMarker(runtimeDir, id)), {
        recursive: true,
      });
      writeFileSync(
        getLanguageLockMarker(runtimeDir, id),
        runtimeJson(CALL_FLOW_PACK_LOCKS[id]),
        "utf-8"
      );
    } catch (error) {
      removeDirectoryBestEffort(finalPackageRoot);
      if (existsSync(backupPackageRoot)) {
        renameSync(backupPackageRoot, finalPackageRoot);
      }
      throw error;
    }
    removeDirectoryBestEffort(backupPackageRoot);
    return {
      ok: true,
      status: "installed",
      runtimeDir,
      languageId: id,
      sizeBeforePruneBytes,
      sizeAfterPruneBytes,
      message: `Installed pruned ${language.label} support.`,
    };
  } catch (error) {
    return {
      ok: false,
      status: "failed",
      runtimeDir,
      message: (error instanceof Error ? error.message : String(error)).slice(
        0,
        2000
      ),
    };
  } finally {
    removeDirectoryBestEffort(installDir);
    removeDirectoryBestEffort(stagingCache);
  }
};

/** Install one optional grammar through its own integrity-locked pipeline. */
export const installCallFlowLanguagePack = async (
  id: Exclude<CallFlowLanguageId, "javascript-typescript">,
  onStage: (stage: CallFlowInstallStage) => void = ignore
): Promise<CallFlowRuntimeInstallResult> =>
  await withCallFlowInstallLock(
    async () => await installCallFlowLanguagePackUnlocked(id, onStage)
  );

const grammarChecksForLanguages = (
  runtime: CallFlowRuntime,
  ids: readonly CallFlowLanguageId[]
): {
  packageJson: string;
  version: string;
  message: string;
}[] => {
  const checks = new Map<
    string,
    { packageJson: string; version: string; message: string }
  >();
  const callDiffRoot = runtime.managed
    ? nodePath.join(runtime.runtimeDir, "node_modules", "calldiff")
    : runtime.runtimeDir;
  checks.set("calldiff", {
    packageJson: nodePath.join(callDiffRoot, "package.json"),
    version: CALLDIFF_VERSION,
    message: `CallDiff ${CALLDIFF_VERSION} is not installed.`,
  });
  // These are the core runtime boundary even for a review that currently
  // analyzes only an optional language. CallDiff imports its grammar loader
  // before runDiff(), so the worker validates every hard dependency first.
  for (const dependency of CORE_RUNTIME_DEPENDENCIES) {
    checks.set(dependency.packageName, {
      packageJson: nodePath.join(
        runtime.runtimeDir,
        "node_modules",
        dependency.packageName,
        "package.json"
      ),
      version: dependency.version,
      message: `${dependency.label} support is not installed at the required version.`,
    });
  }
  for (const id of ids) {
    const language = getCallFlowLanguage(id);
    if (
      language.kind !== "pack" ||
      !hasValue(language.packageName) ||
      !hasValue(language.packageVersion)
    ) {
      continue;
    }
    const packageRoot = runtime.managed
      ? getLanguagePackageRoot(runtime.runtimeDir, language)
      : nodePath.join(
          runtime.runtimeDir,
          "node_modules",
          ...language.packageName.split("/")
        );
    checks.set(language.packageName, {
      packageJson: nodePath.join(packageRoot, "package.json"),
      version: language.packageVersion,
      message: `${language.label} support is not installed.`,
    });
  }
  return [...checks.values()];
};

const executeWorker = async (
  runtime: CallFlowRuntime,
  plan: SnapshotPlan,
  paths: readonly string[],
  languageIds: readonly CallFlowLanguageId[],
  signal: AbortSignal
): Promise<ParsedCallDiffWorkerResult> => {
  const request = JSON.stringify({
    packageEntry: runtime.packageEntry,
    version: runtime.version,
    cwd: plan.cwd,
    from: plan.from,
    to: plan.to,
    maxDepth: 10,
    paths,
    grammars: grammarChecksForLanguages(runtime, languageIds),
  });
  const npmBlocker = await createNpmBlocker();
  let result: CommandResult;
  try {
    result = await runCommand(
      runtime.nodePath,
      [
        "--max-old-space-size=512",
        "--input-type=module",
        "--eval",
        WORKER_SOURCE,
      ],
      {
        cwd: runtime.runtimeDir,
        input: request,
        timeoutMs: WORKER_TIMEOUT_MS,
        signal,
        env: {
          ...process.env,
          // CallDiff runs git itself; keep a user's `color.diff = always` from
          // wrapping its diff in ANSI escapes (#1661).
          ...gitColorFreeEnvironment(process.env),
          PATH: `${npmBlocker.path}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
          CALLDIFF_GRAMMAR_CACHE: runtime.grammarCacheDir,
          npm_config_offline: "true",
          NPM_CONFIG_OFFLINE: "true",
          npm_config_ignore_scripts: "true",
          NPM_CONFIG_IGNORE_SCRIPTS: "true",
        },
      }
    );
  } finally {
    npmBlocker.cleanup();
  }
  if (result.aborted) {
    throw new Error(
      "Call-flow analysis was superseded by a newer review snapshot."
    );
  }
  if (result.timedOut) {
    throw new Error("CallDiff exceeded the 45 second analysis limit.");
  }
  if (result.outputLimitExceeded) {
    throw new Error(
      "CallDiff result exceeded Plannotator's 12 MB output limit."
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error(
      (result.stderr.trim() || "CallDiff worker returned invalid JSON.").slice(
        0,
        2000
      )
    );
  }
  if (
    isRecord(parsed) &&
    !Array.isArray(parsed) &&
    parsed.reason === "missing-grammar"
  ) {
    const { message } = parsed;
    throw new CallFlowMissingGrammarError(
      typeof message === "string"
        ? message
        : "Call flow language support is not installed."
    );
  }
  return parseCallDiffWorkerResult(parsed);
};

const gitRaw = async (
  cwd: string,
  args: readonly string[]
): Promise<string> => {
  const result = await runCommand("git", args, {
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024 * 1024,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      (
        result.stderr.trim() ||
        result.stdout.trim() ||
        `git ${args[0]} failed`
      ).slice(0, 2000)
    );
  }
  return result.stdout;
};

const snapshotPathsForLanguages = async (
  plan: SnapshotPlan,
  languageIds: ReadonlySet<CallFlowLanguageId>
): Promise<string[]> => {
  const files = new Set<string>();
  await inOrder([plan.from, plan.to], async (ref) => {
    const output = await gitRaw(plan.cwd, [
      "ls-tree",
      "-r",
      "--name-only",
      "-z",
      ref,
    ]);
    for (const filePath of output.split("\0")) {
      const language = getCallFlowLanguageForPath(filePath);
      if (language && languageIds.has(language.id)) {
        files.add(filePath);
      }
    }
  });
  return [...files].toSorted();
};

const executeCallFlowAnalysis = async (
  runtime: CallFlowRuntime,
  input: CallFlowAnalysisInput,
  signal: AbortSignal
): Promise<ParsedCallDiffWorkerResult> => {
  let plan: SnapshotPlan | undefined;
  try {
    const installed = new Set(runtime.installedLanguageIds);
    const analyzedLanguageIds = getCallFlowPatchLanguageUsage(input.rawPatch)
      .map(({ language }) => language.id)
      .filter((id) => installed.has(id));
    const includedExtensions = analyzedLanguageIds.flatMap(
      (id) => getCallFlowLanguage(id).extensions
    );
    plan = await input.snapshot.materialize({ includedExtensions, signal });
    if (signal.aborted) {
      throw new Error(
        "Call-flow analysis was superseded by a newer review snapshot."
      );
    }
    if (analyzedLanguageIds.length === 0) {
      return {
        version: runtime.version,
        from: plan.from,
        to: plan.to,
        message: "No installed language support matched the changed files.",
        raw: "",
        trees: [],
        diagnostics: [],
      };
    }
    const paths = await snapshotPathsForLanguages(
      plan,
      new Set(analyzedLanguageIds)
    );
    if (paths.length === 0) {
      return {
        version: runtime.version,
        from: plan.from,
        to: plan.to,
        message:
          "No supported source files were found in the review snapshots.",
        raw: "",
        trees: [],
        diagnostics: [],
      };
    }
    return await executeWorker(
      runtime,
      plan,
      paths,
      analyzedLanguageIds,
      signal
    );
  } finally {
    plan?.cleanup();
  }
};

/** Injectable boundaries used to verify CallFlowService concurrency and cache policy. */
export interface CallFlowServiceOptions {
  readonly now?: () => number;
  readonly runtimeProbeTtlMs?: number;
  readonly resolveRuntime?: () => Promise<CallFlowRuntimeResolution>;
  readonly executeAnalysis?: (
    runtime: CallFlowRuntime,
    input: CallFlowAnalysisInput,
    signal: AbortSignal
  ) => Promise<ParsedCallDiffWorkerResult>;
}

/** Session-local cache + single execution slot for a review server. */
export class CallFlowService {
  private readonly cache = new Map<
    string,
    Extract<CallFlowResponse, { status: "ok" }>
  >();
  private readonly failureCache = new Map<
    string,
    { expiresAt: number; response: CallFlowResponse }
  >();
  private readonly inFlight = new Map<string, Promise<CallFlowResponse>>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly now: () => number;
  private readonly runtimeProbeTtlMs: number;
  private readonly resolveRuntime: () => Promise<CallFlowRuntimeResolution>;
  private readonly executeAnalysis: NonNullable<
    CallFlowServiceOptions["executeAnalysis"]
  >;
  private runtimeProbe:
    | { expiresAt: number; result: Promise<CallFlowRuntimeResolution> }
    | undefined;
  private queue: Promise<void> = Promise.resolve();

  /** Create one session-owned service; omitted boundaries use the production runtime. */
  constructor(options: CallFlowServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.runtimeProbeTtlMs = options.runtimeProbeTtlMs ?? 30_000;
    this.resolveRuntime = options.resolveRuntime ?? resolveCallFlowRuntime;
    this.executeAnalysis = options.executeAnalysis ?? executeCallFlowAnalysis;
  }

  private static analysisKey(input: CallFlowAnalysisInput): string {
    return input.snapshotId;
  }

  async getAdvert(
    enabled: boolean,
    input?: { snapshotSupported: boolean; rawPatch: string }
  ): Promise<CallFlowAdvert> {
    if (input && !input.snapshotSupported) {
      return {
        enabled,
        available: false,
        state: enabled ? "unsupported" : "disabled",
        provider: "calldiff",
        reason: "view-unsupported",
        message: "Call flow is not available for this review view.",
      };
    }
    const usage = getCallFlowPatchLanguageUsage(input?.rawPatch ?? "");
    const required = new Map(
      usage.map(({ language, files }) => [language.id, files.length])
    );
    if (!enabled) {
      const managed = !hasValue(process.env.PLANNOTATOR_CALLDIFF_PATH);
      const consentIds = [
        CALL_FLOW_CORE_LANGUAGE_ID,
        ...usage
          .filter(({ language }) => language.kind === "pack")
          .map(({ language }) => language.id),
      ];
      const languageIds = [...new Set(consentIds)];
      return {
        enabled: false,
        available: false,
        state: "disabled",
        provider: "calldiff",
        installable: managed,
        ...(managed && {
          consentPlan: {
            languageIds,
            labels: languageIds.map((id) => getCallFlowLanguage(id).label),
            changedFiles: usage.reduce(
              (total, { files }) => total + files.length,
              0
            ),
            installSizeBytes: languageIds.reduce(
              (total, id) => total + getCallFlowLanguage(id).installSizeBytes,
              0
            ),
          },
        }),
      };
    }
    const resolved = await this.resolveRuntimeCached();
    const managedInstallState =
      !hasValue(process.env.PLANNOTATOR_CALLDIFF_PATH) &&
      [
        "node-unavailable",
        "node-version",
        "runtime-unavailable",
        "revision-mismatch",
        "runtime-lock-mismatch",
        "core-incomplete",
      ].includes(resolved.ok ? "" : resolved.reason);
    const installed = new Set(
      resolved.ok ? resolved.runtime.installedLanguageIds : []
    );
    const languages = CALL_FLOW_LANGUAGES.map((language) => ({
      id: language.id,
      label: language.label,
      kind: language.kind,
      installed: installed.has(language.id),
      required: required.has(language.id),
      changedFiles: required.get(language.id) ?? 0,
      installSizeBytes: language.installSizeBytes,
    }));
    const missingRequired = languages.filter(
      (language) => language.required && !language.installed
    );
    const installIds = (() => {
      if (resolved.ok) {
        return missingRequired.map((language) => language.id);
      }
      if (managedInstallState) {
        return [
          CALL_FLOW_CORE_LANGUAGE_ID,
          ...missingRequired
            .filter((language) => language.kind === "pack")
            .map((language) => language.id),
        ];
      }
      return [];
    })();
    const installPlan =
      installIds.length > 0
        ? {
            languageIds: [...new Set(installIds)],
            labels: [
              ...new Set(installIds.map((id) => getCallFlowLanguage(id).label)),
            ],
            changedFiles: missingRequired.reduce(
              (total, language) => total + language.changedFiles,
              0
            ),
            installSizeBytes: [...new Set(installIds)].reduce(
              (total, id) => total + getCallFlowLanguage(id).installSizeBytes,
              0
            ),
          }
        : undefined;
    if (!resolved.ok) {
      return {
        enabled: true,
        available: false,
        state: "unavailable",
        provider: "calldiff",
        reason: resolved.reason,
        message: resolved.message,
        installable: managedInstallState,
        languages,
        ...(installPlan && { installPlan }),
      };
    }
    return {
      enabled: true,
      available: true,
      state: "available",
      provider: "calldiff",
      version: resolved.runtime.version,
      installable: resolved.runtime.managed,
      languages,
      ...(installPlan && { installPlan }),
    };
  }

  async analyze(input: CallFlowAnalysisInput): Promise<CallFlowResponse> {
    const key = CallFlowService.analysisKey(input);
    const cached = this.cache.get(key);
    if (cached) {
      return await Promise.resolve(cached);
    }
    const failed = this.failureCache.get(key);
    if (failed && failed.expiresAt > this.now()) {
      return await Promise.resolve(failed.response);
    }
    if (failed) {
      this.failureCache.delete(key);
    }
    const running = this.inFlight.get(key);
    const runningController = this.controllers.get(key);
    if (running && runningController?.signal.aborted !== true) {
      return await running;
    }
    for (const [analysisKey, controller] of this.controllers) {
      if (analysisKey !== key) {
        controller.abort();
      }
    }
    const controller = new AbortController();
    this.controllers.set(key, controller);
    const work = this.withSlot(
      async () => await this.analyzeUncached(input, controller.signal)
    );
    this.inFlight.set(key, work);
    try {
      const response = await work;
      if (response.status === "error") {
        this.failureCache.set(key, {
          expiresAt: this.now() + 30_000,
          response,
        });
        while (this.failureCache.size > 4) {
          const oldest = this.failureCache.keys().next().value;
          if (oldest === undefined) {
            break;
          }
          this.failureCache.delete(oldest);
        }
      }
      return response;
    } finally {
      this.finish(key, controller);
    }
  }
  cancelAll(): void {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
  }

  /**
   * Drop the cached runtime probe so the next capability advert re-resolves
   * from disk. Called when an in-app runtime install completes; without this,
   * the 30 second probe cache would keep advertising unavailable after a
   * successful install.
   */
  invalidateRuntimeProbe(): void {
    this.runtimeProbe = undefined;
  }

  /**
   * Reconcile a completed core/pack install with the live review session.
   * A partial result for this same snapshot must not survive the install or
   * the client retry would replay its old skipped-language set.
   */
  invalidateRuntimeState(): void {
    this.cancelAll();
    this.runtimeProbe = undefined;
    this.cache.clear();
    this.failureCache.clear();
  }

  private finish(key: string, controller: AbortController): void {
    if (this.controllers.get(key) !== controller) {
      return;
    }
    this.controllers.delete(key);
    this.inFlight.delete(key);
  }

  private async withSlot<T>(operation: () => Promise<T>): Promise<T> {
    let release: (() => void) | undefined;
    const previous = this.queue;
    this.queue = fromCallback((resolveQueue) => {
      release = resolveQueue;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release?.();
    }
  }

  private async resolveRuntimeCached(): Promise<CallFlowRuntimeResolution> {
    const current = this.runtimeProbe;
    if (current && current.expiresAt > this.now()) {
      return await current.result;
    }
    const result = this.resolveRuntime();
    this.runtimeProbe = {
      expiresAt: this.now() + this.runtimeProbeTtlMs,
      result,
    };
    return await result;
  }

  private async analyzeUncached(
    input: CallFlowAnalysisInput,
    signal: AbortSignal
  ): Promise<CallFlowResponse> {
    if (signal.aborted) {
      return {
        status: "stale",
        reason: "snapshot-superseded",
        message:
          "Call-flow analysis was superseded by a newer review snapshot.",
      };
    }
    const runtime = await this.resolveRuntimeCached();
    if (!runtime.ok) {
      return {
        status: "unavailable",
        reason: runtime.reason,
        message: runtime.message,
      };
    }
    try {
      const parsed = await this.executeAnalysis(runtime.runtime, input, signal);
      const installed = new Set(runtime.runtime.installedLanguageIds);
      const skippedLanguages = getCallFlowPatchLanguageUsage(input.rawPatch)
        .filter(({ language }) => !installed.has(language.id))
        .map(({ language, files }) => ({
          id: language.id,
          label: language.label,
          files: [...files],
          installSizeBytes: language.installSizeBytes,
        }));
      const indexed = indexCallFlowImpacts(parsed.trees);
      const response: Extract<CallFlowResponse, { status: "ok" }> = {
        status: "ok",
        snapshotId: input.snapshotId,
        provider: "calldiff",
        version: parsed.version,
        from: parsed.from,
        to: parsed.to,
        ...(hasValue(parsed.message) && { message: parsed.message }),
        raw: parsed.raw,
        trees: parsed.trees,
        fileImpacts: indexed.fileImpacts,
        summary: {
          ...indexed.summary,
          warnings: parsed.diagnostics.filter(
            (diagnostic) => diagnostic.level === "warning"
          ).length,
        },
        diagnostics: parsed.diagnostics,
        skippedLanguages,
      };
      if (signal.aborted) {
        return {
          status: "stale",
          reason: "snapshot-superseded",
          message:
            "Call-flow analysis was superseded by a newer review snapshot.",
        };
      }
      if (input.verifySnapshot && !(await input.verifySnapshot())) {
        return {
          status: "stale",
          reason: "snapshot-changed",
          message:
            "The files changed during call-flow analysis. Refresh and run it again.",
        };
      }
      this.cache.set(CallFlowService.analysisKey(input), response);
      while (this.cache.size > 4) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        this.cache.delete(oldest);
      }
      return response;
    } catch (error) {
      if (signal.aborted) {
        return {
          status: "stale",
          reason: "snapshot-superseded",
          message:
            "Call-flow analysis was superseded by a newer review snapshot.",
        };
      }
      if (error instanceof CallFlowMissingGrammarError) {
        this.invalidateRuntimeProbe();
        return {
          status: "unavailable",
          reason: error.reason,
          message: error.message,
        };
      }
      return {
        status: "error",
        reason: "analysis-failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

const checkInstallCommand = (
  result: { exitCode: number; stderr: string; stdout: string },
  message: string
) => {
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || message);
  }
};
