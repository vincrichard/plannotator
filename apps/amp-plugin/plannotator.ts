import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath as nodeFileURLToPath } from "node:url";

import type {
  PluginAPI,
  PluginCommandContext,
  ThreadMessage,
} from "@ampcode/plugin";

const CATEGORY = "Plannotator";
const INSTALL_URL = "https://plannotator.ai/docs/getting-started/installation/";
const READY_TIMEOUT_MS = 30_000;
const MIN_READY_FILE_VERSION = "0.19.24";
const MIN_STDIN_LAST_VERSION = "0.19.24";
const RUNTIME = "amp";

const DEFAULT_ANNOTATE_FILE_FEEDBACK_PROMPT =
  "# Markdown Annotations\n\n{{fileHeader}}: {{filePath}}\n\n{{feedback}}\n\nPlease address the annotation feedback above.";
const DEFAULT_ANNOTATE_MESSAGE_FEEDBACK_PROMPT =
  "# Message Annotations\n\n{{feedback}}\n\nPlease address the annotation feedback above.";
// Mirrors DEFAULT_ANNOTATE_APPROVED_WITH_NOTES_PROMPT in packages/shared/prompts.ts,
// which this self-contained plugin cannot import. Keep the two in sync.
const DEFAULT_ANNOTATE_APPROVED_WITH_NOTES_PROMPT =
  "# Approved with Notes\n\nThe artifact is approved. The notes below are non-blocking guidance, not a request for another revision.\n\n{{contextBlock}}{{feedback}}\n\nDo not revise or reopen the artifact solely because of these notes unless the user explicitly requests it. Carry the notes into subsequent work where applicable.";

type CommandContext = PluginCommandContext;
type ReadyResult = "ready" | "exited" | "timeout";

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
  error?: string;
}

interface ReviewDecision {
  decision: "approved" | "dismissed" | "annotated";
  message: string;
}

interface AnnotateDecision {
  decision: "approved" | "dismissed" | "annotated";
  feedback?: string;
  /** A Done with nothing to send (#1701): `feedback` is the zero-state
   *  sentence and nothing is delivered. Absent from an older CLI. */
  nothingToSend?: boolean;
}

interface ExitState {
  done: boolean;
}

interface PlannotatorRuntime {
  command: string[];
  source: "cli" | "source";
  version: string | null;
  features: {
    readyFile: boolean;
    stdinLast: boolean;
  };
}

let runtimePromise: Promise<PlannotatorRuntime> | null = null;

const hasText = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.length > 0;
const parseRecord = (raw: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(raw);
  return typeof value === "object" && value !== null ? { ...value } : {};
};
const normalizeDirectory = (value: string | undefined): string | null => {
  const candidate = value?.trim();
  if (
    !hasText(candidate) ||
    candidate === "undefined" ||
    candidate === "null"
  ) {
    return null;
  }

  try {
    return statSync(candidate).isDirectory() ? path.resolve(candidate) : null;
  } catch {
    return null;
  }
};

const getAmpCacheDir = (): string => {
  const cacheHome = normalizeExecutablePath(process.env.XDG_CACHE_HOME);
  return hasText(cacheHome)
    ? path.join(cacheHome, "amp")
    : path.join(homedir(), ".cache", "amp");
};

const fileUrlToPath = (value: string): string => {
  const url = new URL(value);
  if (url.protocol !== "file:") {
    throw new Error(`Unsupported URL protocol: ${url.protocol}`);
  }
  return nodeFileURLToPath(url);
};

const normalizeWorkspaceRoot = (value: unknown): string | null => {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  try {
    const localPath = value.startsWith("file://")
      ? fileUrlToPath(value)
      : value;
    return normalizeDirectory(localPath);
  } catch {
    return null;
  }
};

export const resolveAmpWorkspaceRoot = (
  options: { logPath?: string; parentPid?: number } = {}
): string | null => {
  const logPath =
    options.logPath ??
    process.env.AMP_LOG_FILE ??
    path.join(getAmpCacheDir(), "logs", "cli.log");
  if (!existsSync(logPath)) {
    return null;
  }

  const parentPid = options.parentPid ?? process.ppid;
  const lines = readFileSync(logPath, "utf-8").split(/\r?\n/u).filter(Boolean);
  let latestWorkspace: string | null = null;

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const rawLine = lines[i];
    if (rawLine === undefined) {
      continue;
    }
    let entry: { pid?: unknown; workspaceRoot?: unknown };
    try {
      entry = parseRecord(rawLine);
    } catch {
      continue;
    }

    const workspace = normalizeWorkspaceRoot(entry.workspaceRoot);
    if (!hasText(workspace)) {
      continue;
    }

    latestWorkspace ??= workspace;
    if (entry.pid === parentPid) {
      return workspace;
    }
  }

  return latestWorkspace;
};

export const resolveCwd = async (ctx: CommandContext): Promise<string> => {
  const explicitCwd = normalizeDirectory(process.env.PLANNOTATOR_CWD);
  if (hasText(explicitCwd)) {
    return explicitCwd;
  }

  const ampWorkspaceRoot = resolveAmpWorkspaceRoot();
  if (hasText(ampWorkspaceRoot)) {
    return ampWorkspaceRoot;
  }

  try {
    const result = await ctx.$`pwd`;
    const cwd = normalizeDirectory(result.stdout);
    if (hasText(cwd)) {
      return cwd;
    }
  } catch {
    // Fall through to process-level cwd fallbacks.
  }

  const shellPwd = normalizeDirectory(process.env.PWD);
  if (hasText(shellPwd)) {
    return shellPwd;
  }

  return normalizeDirectory(process.cwd()) ?? process.cwd();
};

const findRepoRoot = (startDir: string): string | null => {
  let dir = path.resolve(startDir);

  while (true) {
    const packageJsonPath = path.join(dir, "package.json");
    if (existsSync(packageJsonPath)) {
      try {
        const pkg = parseRecord(readFileSync(packageJsonPath, "utf-8"));
        if (pkg.name === "plannotator") {
          return dir;
        }
      } catch {
        // Ignore malformed package.json while walking upward.
      }
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
};

const findSourceEntry = (startDir: string): string | null => {
  const root = findRepoRoot(startDir);
  if (!hasText(root)) {
    return null;
  }

  const sourceEntry = path.join(root, "apps", "hook", "server", "index.ts");
  return existsSync(sourceEntry) ? sourceEntry : null;
};

const getBunExecutable = (): string => {
  const candidates = [process.execPath, Bun.argv[0], Bun.which?.("bun"), "bun"];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") {
      continue;
    }
    const value = candidate.trim();
    if (!value || value === "undefined" || value === "null") {
      continue;
    }
    return value;
  }

  return "bun";
};

const dedupeStrings = (values: (string | null)[]): string[] => {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values) {
    if (!hasText(value) || seen.has(value)) {
      continue;
    }
    seen.add(value);
    deduped.push(value);
  }
  return deduped;
};

const pathApiForPlatform = (platform: string): typeof path.posix =>
  platform === "win32" ? path.win32 : path.posix;

const deriveHomeFromAmpPluginDir = (
  pluginDir: string,
  platform: string
): string | null => {
  const pathApi = pathApiForPlatform(platform);
  const pluginsDir = pathApi.resolve(pluginDir);
  const ampDir = pathApi.dirname(pluginsDir);
  const configDir = pathApi.dirname(ampDir);

  if (
    pathApi.basename(pluginsDir) === "plugins" &&
    pathApi.basename(ampDir) === "amp" &&
    pathApi.basename(configDir) === ".config"
  ) {
    return pathApi.dirname(configDir);
  }

  return null;
};

const getHomeDirectoryCandidates = (
  env: Record<string, string | undefined>,
  explicitHome: string | undefined,
  pluginDir: string,
  platform: string
): string[] =>
  dedupeStrings([
    normalizeExecutablePath(explicitHome),
    normalizeExecutablePath(env.HOME),
    normalizeExecutablePath(env.USERPROFILE),
    deriveHomeFromAmpPluginDir(pluginDir, platform),
    explicitHome === undefined ? normalizeExecutablePath(homedir()) : null,
  ]);

const joinForPlatform = (platform: string): typeof path.posix.join =>
  pathApiForPlatform(platform).join;

const normalizeExecutablePath = (value: string | undefined): string | null => {
  const candidate = value?.trim();
  if (
    !hasText(candidate) ||
    candidate === "undefined" ||
    candidate === "null"
  ) {
    return null;
  }
  return candidate;
};

const dedupeCommands = (commands: string[][]): string[][] => {
  const seen = new Set<string>();
  const deduped: string[][] = [];
  for (const command of commands) {
    const key = command.join("\0");
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(command);
  }
  return deduped;
};

export const getPlannotatorCommandCandidates = (
  options: {
    env?: Record<string, string | undefined>;
    home?: string;
    pluginDir?: string;
    platform?: string;
  } = {}
): string[][] => {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homes = getHomeDirectoryCandidates(
    env,
    options.home,
    options.pluginDir ?? import.meta.dir,
    platform
  );
  const pathJoin = joinForPlatform(platform);
  const candidates: string[][] = [];

  const explicitBin = normalizeExecutablePath(env.PLANNOTATOR_BIN);
  if (hasText(explicitBin)) {
    candidates.push([explicitBin]);
  }

  if (platform === "win32") {
    const localAppData = normalizeExecutablePath(env.LOCALAPPDATA);
    if (hasText(localAppData)) {
      candidates.push([
        pathJoin(localAppData, "plannotator", "plannotator.exe"),
      ]);
    }

    for (const home of homes) {
      candidates.push([pathJoin(home, ".local", "bin", "plannotator.exe")]);
    }
  } else {
    for (const home of homes) {
      candidates.push([pathJoin(home, ".local", "bin", "plannotator")]);
    }
  }

  candidates.push(["plannotator"]);
  return dedupeCommands(candidates);
};

const isPathLike = (command: string): boolean =>
  command.includes("/") || command.includes("\\");

const detectPlannotatorVersion = (command: string[]): string | null => {
  try {
    const result = Bun.spawnSync([...command, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) {
      return null;
    }

    const output = new TextDecoder().decode(result.stdout).trim();
    const match = /\b(?<version>\d+\.\d+\.\d+)\b/u.exec(output);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
};

const resolvePlannotatorCommand = (): {
  command: string[];
  version: string | null;
} => {
  const candidates = getPlannotatorCommandCandidates();
  let fallback = candidates.at(-1) ?? ["plannotator"];

  for (const command of candidates) {
    const [executable] = command;
    if (!hasText(executable)) {
      continue;
    }

    if (isPathLike(executable)) {
      if (!existsSync(executable)) {
        continue;
      }
      const version = detectPlannotatorVersion(command);
      return { command, version };
    }

    fallback = command;
    const version = detectPlannotatorVersion(command);
    if (hasText(version)) {
      return { command, version };
    }
  }

  return { command: fallback, version: detectPlannotatorVersion(fallback) };
};

const semverGte = (actual: string | null, minimum: string): boolean => {
  if (!hasText(actual)) {
    return false;
  }
  const actualParts = actual.split(".").map(Number);
  const minimumParts = minimum.split(".").map(Number);

  for (let i = 0; i < 3; i += 1) {
    const actualPart = actualParts[i] ?? 0;
    const minimumPart = minimumParts[i] ?? 0;
    if (actualPart > minimumPart) {
      return true;
    }
    if (actualPart < minimumPart) {
      return false;
    }
  }

  return true;
};

const resolvePlannotatorRuntime = (): PlannotatorRuntime => {
  const explicitSource = process.env.PLANNOTATOR_AMP_SOURCE_ENTRY;
  let sourceEntry: string | null = null;
  if (hasText(explicitSource)) {
    sourceEntry = path.resolve(explicitSource);
  } else if (process.env.PLANNOTATOR_AMP_USE_SOURCE === "1") {
    sourceEntry = findSourceEntry(import.meta.dir);
  }

  if (hasText(sourceEntry) && existsSync(sourceEntry)) {
    return {
      command: [getBunExecutable(), sourceEntry],
      source: "source",
      version: "source",
      features: { readyFile: true, stdinLast: true },
    };
  }

  const { command, version } = resolvePlannotatorCommand();
  return {
    command,
    source: "cli",
    version,
    features: {
      readyFile: semverGte(version, MIN_READY_FILE_VERSION),
      stdinLast: semverGte(version, MIN_STDIN_LAST_VERSION),
    },
  };
};

const getPlannotatorRuntime = async (): Promise<PlannotatorRuntime> => {
  runtimePromise ??= Promise.resolve(resolvePlannotatorRuntime());
  return await runtimePromise;
};

export const buildEnv = (
  extra: Record<string, string>
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      env[key] = value;
    }
  }
  delete env.BUN_BE_BUN;
  return { ...env, ...extra };
};

export const buildPlannotatorEnv = (
  cwd: string,
  readyFile: string | null
): Record<string, string> => ({
  PLANNOTATOR_ORIGIN: RUNTIME,
  PLANNOTATOR_CWD: cwd,
  ...(hasText(readyFile) ? { PLANNOTATOR_READY_FILE: readyFile } : {}),
});

const urlsInOrder = async function* urlsInOrder(matches: string[]) {
  yield* matches;
};
const notifyUrls = async (
  ctx: CommandContext,
  text: string,
  seenUrls: Set<string>
): Promise<void> => {
  const matches = text.match(/https?:\/\/[^\s)]+/gu) ?? [];
  for await (const rawUrl of urlsInOrder(matches)) {
    const url = rawUrl.replace(/[.,;]+$/u, "");
    if (!seenUrls.has(url)) {
      seenUrls.add(url);
      await ctx.ui.notify(`Plannotator link:\n${url}`);
    }
  }
};

const collectStderr = async (
  amp: PluginAPI,
  ctx: CommandContext,
  stream: ReadableStream<Uint8Array>
): Promise<string> => {
  const decoder = new TextDecoder();
  const seenUrls = new Set<string>();
  let output = "";
  let lineBuffer = "";

  for await (const value of stream) {
    const text = decoder.decode(value, { stream: true });
    output += text;
    lineBuffer += text;

    const lines = lineBuffer.split(/\r?\n/u);
    lineBuffer = lines.pop() ?? "";
    await notifyUrls(ctx, lines.join("\n"), seenUrls);
  }

  const tail = decoder.decode();
  output += tail;
  if (tail) {
    lineBuffer += tail;
  }
  if (lineBuffer) {
    await notifyUrls(ctx, lineBuffer, seenUrls);
  }

  if (output.trim()) {
    amp.logger.log(output.trim());
  }
  return output;
};

const waitForReadyFile = async (
  readyFile: string,
  exitState: ExitState
): Promise<ReadyResult> => {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  const seen = new Set<string>();

  const poll = async (): Promise<ReadyResult> => {
    if (Date.now() >= deadline) {
      return "timeout";
    }
    if (existsSync(readyFile)) {
      const lines = readFileSync(readyFile, "utf-8")
        .split(/\r?\n/u)
        .filter(Boolean);
      for (const line of lines) {
        let payload: { url?: unknown };
        try {
          payload = parseRecord(line);
        } catch {
          // Keep polling; the writer may still be appending the line.
          continue;
        }

        if (typeof payload.url !== "string" || seen.has(payload.url)) {
          continue;
        }
        seen.add(payload.url);
        return "ready";
      }
    }

    if (exitState.done) {
      return "exited";
    }
    await sleep(100);
    return await poll();
  };
  return await poll();
};

const runPlannotator = async (
  amp: PluginAPI,
  ctx: CommandContext,
  args: string[],
  options: { stdin?: string; runtime?: PlannotatorRuntime } = {}
): Promise<RunResult> => {
  const cwd = await resolveCwd(ctx);
  const runtime = options.runtime ?? (await getPlannotatorRuntime());
  const readyFile = runtime.features.readyFile
    ? path.join(
        tmpdir(),
        `plannotator-amp-${process.pid}-${Date.now()}-${randomUUID()}.jsonl`
      )
    : null;
  const command = [...runtime.command, ...args];
  const env = buildEnv(buildPlannotatorEnv(cwd, readyFile));

  let proc: Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">;
  try {
    proc = Bun.spawn(command, {
      cwd,
      env,
      stdin: hasText(options.stdin) ? "pipe" : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    return {
      status: 1,
      stdout: "",
      stderr: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (hasText(options.stdin) && proc.stdin) {
    void proc.stdin.write(options.stdin);
    void proc.stdin.end();
  }

  const exitState: ExitState = { done: false };
  const stdoutPromise = new Response(proc.stdout).text();
  const stderrPromise = collectStderr(amp, ctx, proc.stderr);
  const exitedPromise = proc.exited.finally(() => {
    exitState.done = true;
  });

  let readyPromise: Promise<ReadyResult> | null = null;
  if (hasText(readyFile)) {
    readyPromise = waitForReadyFile(readyFile, exitState);
    const readyResult = await readyPromise;
    if (readyResult === "timeout") {
      try {
        proc.kill();
      } catch {
        // Process may already have exited.
      }
    }
  }

  const status = await exitedPromise;
  const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);

  try {
    if (hasText(readyFile)) {
      unlinkSync(readyFile);
    }
  } catch {
    // Temporary ready file may not exist if the command failed early.
  }

  const readyTimedOut = readyPromise
    ? (await readyPromise) === "timeout"
    : false;
  return {
    status,
    stdout,
    stderr,
    ...(readyTimedOut
      ? {
          error:
            "Timed out waiting for Plannotator to publish its browser URL.",
        }
      : {}),
  };
};

const notifyFailure = async (
  ctx: CommandContext,
  result: RunResult,
  mode: "review" | "annotate"
): Promise<boolean> => {
  if (!hasText(result.error) && result.status === 0) {
    return false;
  }

  const details = [result.error, result.stderr.trim(), result.stdout.trim()]
    .filter(Boolean)
    .join("\n")
    .trim();
  const missingExecutable =
    /\bENOENT\b/iu.test(details) ||
    /executable not found/iu.test(details) ||
    /command not found/iu.test(details);
  const installHint = missingExecutable
    ? `\n\nInstall the CLI first: ${INSTALL_URL}`
    : "";

  await ctx.ui.notify(
    `Plannotator ${mode} failed.${details ? `\n\n${details}` : ""}${installHint}`
  );
  return true;
};

const notifyInvalidStructuredOutput = async (
  ctx: CommandContext,
  result: RunResult,
  mode: "review" | "annotate"
): Promise<void> => {
  const stderr = result.stderr ? `\n\nCLI stderr:\n${result.stderr}` : "";
  await ctx.ui.notify(
    `Plannotator ${mode} returned invalid structured output. Update the Plannotator CLI and reload the Amp plugin: ${INSTALL_URL}\n\nNo decision was delivered to the thread. Captured output is included below so you can recover any feedback manually.\n\nCLI stdout:\n${result.stdout || "(empty stdout)"}${stderr}`
  );
};

const appendFeedback = async (
  ctx: CommandContext,
  content: string
): Promise<void> => {
  if (!ctx.thread) {
    await ctx.ui.notify(
      "Plannotator produced feedback, but there is no active Amp thread."
    );
    return;
  }

  await ctx.thread.append([{ type: "user-message", content }]);
};

const handleReviewResult = async (
  ctx: CommandContext,
  result: RunResult
): Promise<void> => {
  if (await notifyFailure(ctx, result, "review")) {
    return;
  }

  const decision = parseReviewDecision(result.stdout);
  if (!decision) {
    await notifyInvalidStructuredOutput(ctx, result, "review");
    return;
  }
  if (decision.decision === "dismissed") {
    await ctx.ui.notify(decision.message);
    return;
  }

  await appendFeedback(ctx, decision.message);
};

export const parseReviewTargetInput = (
  target: string | undefined
): string[] | null => {
  if (target === undefined) {
    return null;
  }
  return target.trim() ? splitCommandArgs(target) : [];
};

export const splitCommandArgs = (input: string): string[] => {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  const text = input.trim();
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === undefined) {
      continue;
    }

    if (char === "\\" && quote !== "'") {
      const next = text[i + 1];
      const escapesNext =
        next !== undefined &&
        (next === "\\" ||
          /\s/u.test(next) ||
          next === quote ||
          (!quote && (next === "'" || next === '"')));

      if (escapesNext) {
        current += next;
        i += 1;
      } else {
        current += char;
      }
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }

    if (/\s/u.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (current) {
    args.push(current);
  }
  return args;
};

export const findFirstPositionalArg = (args: string[]): string | null => {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      return args[i + 1] ?? null;
    }
    if (arg === "--browser") {
      i += 1;
      continue;
    }
    if (!arg.startsWith("-")) {
      return arg;
    }
  }

  return null;
};

const handleAnnotateResult = async (
  ctx: CommandContext,
  result: RunResult,
  options: { kind: "file"; filePath: string } | { kind: "message" }
): Promise<void> => {
  if (await notifyFailure(ctx, result, "annotate")) {
    return;
  }

  const decision = parseAnnotateDecision(result.stdout);
  if (!decision) {
    await notifyInvalidStructuredOutput(ctx, result, "annotate");
    return;
  }
  if (decision.decision === "approved") {
    // Approve-with-Notes (#1092): surface the reviewer's notes instead of
    // silently dropping them. A note-less approval keeps the old behavior.
    const feedback = formatAnnotationFeedback(decision, options);
    await (hasText(feedback)
      ? appendFeedback(ctx, feedback)
      : ctx.ui.notify("Approved."));
    return;
  }
  if (decision.decision === "dismissed") {
    await ctx.ui.notify("Annotation session closed.");
    return;
  }

  const feedback = formatAnnotationFeedback(decision, options);

  if (!hasText(feedback)) {
    await ctx.ui.notify("Annotation session closed without feedback.");
    return;
  }

  await appendFeedback(ctx, feedback);
};

const getLatestAssistantText = async (
  ctx: CommandContext
): Promise<string | null> => {
  if (!ctx.thread) {
    return null;
  }

  const latest = await ctx.thread.messages({
    from: "end",
    limit: 1,
    roles: ["assistant"],
  });
  const latestText = latest.map(extractTextFromThreadMessage).find(Boolean);
  if (hasText(latestText)) {
    return latestText;
  }

  const recent = await ctx.thread.messages({
    from: "end",
    limit: 20,
    roles: ["assistant"],
  });
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const msg = recent[i];
    if (!msg) {
      continue;
    }
    const text = extractTextFromThreadMessage(msg);
    if (text) {
      return text;
    }
  }

  return null;
};

const plannotatorAmpPlugin = (amp: PluginAPI) => {
  amp.logger.log("[plannotator] Amp plugin initialized");

  amp.registerCommand(
    "plannotator-review",
    {
      title: "Review changes",
      category: CATEGORY,
      description:
        "Open Plannotator code review for the current workspace changes.",
    },
    async (ctx) => {
      const result = await runPlannotator(amp, ctx, ["review", "--json"]);
      await handleReviewResult(ctx, result);
    }
  );

  amp.registerCommand(
    "plannotator-review-target",
    {
      title: "Review changes or PR",
      category: CATEGORY,
      description:
        "Open Plannotator code review for local changes, another directory, or a PR/MR URL.",
    },
    async (ctx) => {
      const target = await ctx.ui.input({
        title: "Review changes or PR",
        helpText:
          "Leave blank for local git changes, or enter one directory (quote paths with spaces), a PR/MR URL, or review arguments such as --git or --base <ref> (open against a specific base, session-only).",
        submitButtonText: "Review",
      });

      const reviewArgs = parseReviewTargetInput(target);
      if (!reviewArgs) {
        return;
      }

      const result = await runPlannotator(amp, ctx, [
        "review",
        ...reviewArgs,
        "--json",
      ]);
      await handleReviewResult(ctx, result);
    }
  );

  amp.registerCommand(
    "plannotator-annotate",
    {
      title: "Annotate file",
      category: CATEGORY,
      description:
        "Open Plannotator annotation UI for a markdown/html file, folder, or URL.",
    },
    async (ctx) => {
      const target = await ctx.ui.input({
        title: "Annotate",
        helpText: "Enter a markdown/html file, folder, or URL.",
        submitButtonText: "Annotate",
      });
      if (!hasText(target) || !target.trim()) {
        return;
      }

      const args = splitCommandArgs(target);
      const [firstArg] = args;
      if (!hasText(firstArg)) {
        return;
      }
      const filePath = findFirstPositionalArg(args) ?? firstArg;

      const result = await runPlannotator(amp, ctx, [
        "annotate",
        ...args,
        "--json",
      ]);
      await handleAnnotateResult(ctx, result, { kind: "file", filePath });
    }
  );

  amp.registerCommand(
    "plannotator-last",
    {
      title: "Annotate last answer",
      category: CATEGORY,
      description:
        "Open Plannotator annotation UI for Amp's latest assistant message.",
    },
    async (ctx) => {
      if (!ctx.thread) {
        await ctx.ui.notify("No active Amp thread.");
        return;
      }

      const message = await getLatestAssistantText(ctx);
      if (!hasText(message)) {
        await ctx.ui.notify("No assistant message found in this thread.");
        return;
      }

      const runtime = await getPlannotatorRuntime();
      let tempFile: string | null = null;
      let result: RunResult;

      try {
        if (runtime.features.stdinLast) {
          result = await runPlannotator(
            amp,
            ctx,
            ["annotate-last", "--stdin", "--json"],
            { stdin: message, runtime }
          );
        } else {
          tempFile = path.join(
            tmpdir(),
            `plannotator-amp-last-${process.pid}-${Date.now()}-${randomUUID()}.md`
          );
          writeFileSync(tempFile, message, "utf-8");
          result = await runPlannotator(
            amp,
            ctx,
            ["annotate", tempFile, "--json"],
            { runtime }
          );
        }
      } finally {
        if (hasText(tempFile)) {
          try {
            unlinkSync(tempFile);
          } catch {
            // Best-effort cleanup for the fallback message file.
          }
        }
      }

      await handleAnnotateResult(ctx, result, { kind: "message" });
    }
  );
};
export default plannotatorAmpPlugin;

export const extractTextFromThreadMessage = (
  message: ThreadMessage
): string => {
  if (message.role !== "assistant") {
    return "";
  }
  return message.content
    .filter(
      (block): block is { type: "text"; text: string } =>
        block.type === "text" && block.text.trim().length > 0
    )
    .map((block) => block.text.trim())
    .join("\n\n")
    .trim();
};

const parseReviewDecision = (raw: string): ReviewDecision | null => {
  try {
    const parsed = parseRecord(raw);
    if (
      (parsed.decision === "approved" ||
        parsed.decision === "dismissed" ||
        parsed.decision === "annotated") &&
      typeof parsed.message === "string"
    ) {
      return { decision: parsed.decision, message: parsed.message };
    }
  } catch {
    return null;
  }

  return null;
};

const parseAnnotateDecision = (raw: string): AnnotateDecision | null => {
  try {
    const parsed = parseRecord(raw);
    if (
      (parsed.decision === "approved" ||
        parsed.decision === "dismissed" ||
        parsed.decision === "annotated") &&
      (parsed.feedback === undefined || typeof parsed.feedback === "string")
    ) {
      return {
        decision: parsed.decision,
        ...(parsed.feedback === undefined ? {} : { feedback: parsed.feedback }),
        ...(parsed.nothingToSend === true && { nothingToSend: true }),
      };
    }
  } catch {
    return null;
  }

  return null;
};

export const getPlannotatorDataDir = (): string => {
  const home = homedir();

  const value = process.env.PLANNOTATOR_DATA_DIR?.trim();
  if (hasText(value)) {
    if (value === "~") {
      return home;
    }
    if (value.startsWith("~/") || value.startsWith("~\\")) {
      return path.join(home, value.slice(2));
    }
    return path.resolve(value);
  }

  // Legacy-first: an existing ~/.plannotator always wins so current
  // installs never move. Only when it is absent AND XDG_DATA_HOME is
  // explicitly set to an absolute path does the XDG location apply.
  const legacyDir = path.join(home, ".plannotator");
  if (existsSync(legacyDir)) {
    return legacyDir;
  }

  const xdgDataHome = process.env.XDG_DATA_HOME?.trim();
  if (hasText(xdgDataHome) && path.isAbsolute(xdgDataHome)) {
    return path.join(xdgDataHome, "plannotator");
  }

  return legacyDir;
};

const loadPlannotatorConfig = (): PromptConfig => {
  try {
    const configPath = path.join(getPlannotatorDataDir(), "config.json");
    if (!existsSync(configPath)) {
      return {};
    }

    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf-8"));
    return parsed !== null && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const normalizePrompt = (prompt: unknown): string | undefined => {
  if (typeof prompt !== "string") {
    return undefined;
  }
  return prompt.trim() ? prompt : undefined;
};

const getConfiguredPrompt = (
  config: PromptConfig,
  key: "fileFeedback" | "messageFeedback" | "approvedWithNotes",
  fallback: string
): string => {
  const annotate = config.prompts?.annotate;
  const runtimePrompt = normalizePrompt(annotate?.runtimes?.[RUNTIME]?.[key]);
  const genericPrompt = normalizePrompt(annotate?.[key]);
  return runtimePrompt ?? genericPrompt ?? fallback;
};

const resolveTemplate = (
  template: string,
  vars: Record<string, string | undefined>
): string =>
  template.replaceAll(/\{\{(?<key>\w+)\}\}/gu, (match: string, key: string) => {
    const value = vars[key];
    return value ?? match;
  });

export const formatAnnotationFeedback = (
  decision: AnnotateDecision,
  options: { kind: "file"; filePath: string } | { kind: "message" }
): string | null => {
  // Approved-with-notes carries reviewer guidance in `feedback` (#1092); only
  // dismissed decisions and note-less approvals have nothing to surface.
  if (decision.decision !== "annotated" && decision.decision !== "approved") {
    return null;
  }
  // A Done with nothing to send carries the zero-state sentence as feedback;
  // there is nothing for the agent (#1701).
  if (decision.decision === "annotated" && decision.nothingToSend === true) {
    return null;
  }

  const feedback = decision.feedback?.trim();
  if (!hasText(feedback)) {
    return null;
  }

  const config = loadPlannotatorConfig();

  if (decision.decision === "approved") {
    const template = getConfiguredPrompt(
      config,
      "approvedWithNotes",
      DEFAULT_ANNOTATE_APPROVED_WITH_NOTES_PROMPT
    );
    const context = options.kind === "file" ? `File: ${options.filePath}` : "";
    return resolveTemplate(template, {
      context,
      contextBlock: context ? `${context}\n\n` : "",
      feedback,
    });
  }

  if (options.kind === "file") {
    const template = getConfiguredPrompt(
      config,
      "fileFeedback",
      DEFAULT_ANNOTATE_FILE_FEEDBACK_PROMPT
    );
    return resolveTemplate(template, {
      fileHeader: "File",
      filePath: options.filePath,
      feedback,
    });
  }

  const template = getConfiguredPrompt(
    config,
    "messageFeedback",
    DEFAULT_ANNOTATE_MESSAGE_FEEDBACK_PROMPT
  );
  return resolveTemplate(template, { feedback });
};

interface PromptConfig {
  prompts?: {
    annotate?: {
      fileFeedback?: unknown;
      messageFeedback?: unknown;
      approvedWithNotes?: unknown;
      runtimes?: Partial<
        Record<
          typeof RUNTIME,
          {
            fileFeedback?: unknown;
            messageFeedback?: unknown;
            approvedWithNotes?: unknown;
          }
        >
      >;
    };
  };
}
