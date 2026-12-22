/**
 * Agent Jobs — Pi (node:http) server handler.
 *
 * Manages background agent processes (spawn, monitor, kill) and exposes
 * HTTP routes + SSE broadcasting for job status updates.
 *
 * Mirrors packages/server/agent-jobs.ts but uses node:http primitives.
 */

import { spawn, execFileSync, execFile } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Readable } from "node:stream";

import {
  isTerminalStatus,
  jobSource,
  serializeAgentSSEEvent,
  AGENT_HEARTBEAT_COMMENT,
  AGENT_HEARTBEAT_INTERVAL_MS,
} from "../generated/agent-jobs.ts";
import type {
  AgentJobInfo,
  AgentJobEvent,
  AgentCapability,
  AgentCapabilities,
} from "../generated/agent-jobs.ts";
import { fromCallback } from "../generated/ai/types.ts";
import {
  allowedToolsOf,
  CLAUDE_SHELL_BLOCKED_WARNING,
  detectClaudeShellBlocked,
  disallowedToolsOf,
  formatClaudeLogEvent,
} from "../generated/claude-review.ts";
import type { GuideLaunchReview } from "../generated/guide-format.ts";
import { resolveGuideLaunchInstructions } from "../generated/guide-instructions-store.ts";
import {
  MARKER_ENGINES,
  formatMarkerLogEvent,
} from "../generated/marker-review.ts";
import type { MarkerEngine, MarkerModel } from "../generated/marker-review.ts";
import { gitColorFreeEnvironment } from "../generated/review-core.ts";
import { asRecord, hasText, isList } from "../values.ts";
import { json, parseBody } from "./helpers.ts";

// ---------------------------------------------------------------------------
// Route prefixes
// ---------------------------------------------------------------------------

const BASE = "/api/agents";
const JOBS = `${BASE}/jobs`;
const JOBS_STREAM = `${JOBS}/stream`;
const CAPABILITIES = `${BASE}/capabilities`;

// Providers whose command is owned by the server. Client-supplied argv is never
// spawned for these — buildCommand must produce the command or the launch fails.
const SERVER_BUILT_PROVIDERS: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "tour",
  "guide",
  "cursor",
  "opencode",
  "pi",
  "copilot",
]);

// ---------------------------------------------------------------------------
// which() helper for Node.js
// ---------------------------------------------------------------------------

export const whichCmd = (cmd: string): boolean => {
  try {
    const bin = process.platform === "win32" ? "where" : "which";
    // Pass the live env explicitly: under Bun, execFileSync without `env` looks
    // the binary up on the STARTUP PATH, not the current process.env.PATH.
    execFileSync(bin, [cmd], {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** What a server-side builder decided for one launch. */
export interface BuiltJobCommand {
  command: string[];
  outputPath?: string;
  captureStdout?: boolean;
  stdinPrompt?: string;
  cwd?: string;
  prompt?: string;
  label?: string;
  /** Underlying engine used (e.g., "claude" or "codex"). Stored on AgentJobInfo for UI display. */
  engine?: string;
  /** Model used (e.g., "sonnet", "opus"). Stored on AgentJobInfo for UI display. */
  model?: string;
  /** Claude --effort level. */
  effort?: string;
  /** Codex reasoning effort level. */
  reasoningEffort?: string;
  /** Whether Codex fast mode was enabled. */
  fastMode?: boolean;
  /** Pi's unified reasoning level (marker engines only). */
  thinking?: string;
  /** PR URL at launch time. */
  prUrl?: string;
  /** PR diff scope at launch time. */
  diffScope?: string;
  /** Diff context snapshot at launch (stored on AgentJobInfo for per-job "Copy All"). */
  diffContext?: AgentJobInfo["diffContext"];
  /** Resolved review profile id at launch time. Stored on AgentJobInfo. */
  reviewProfileId?: string;
  /** Resolved review profile label at launch time. Stored on AgentJobInfo. */
  reviewProfileLabel?: string;
  /** Changed-file paths as of launch time (guide provider only) — stored per
   *  job so onJobComplete can validate refs against the SAME file set the
   *  model planned section placement against, not whatever patch is on
   *  screen when the job happens to finish. */
  changedFilesSnapshot?: string[];
  /** Launch-time review-target snapshot (guide provider only) — stored on
   *  AgentJobInfo so guide persistence labels the envelope with the context
   *  the guide was generated against (see AgentJobInfo.guideContext). */
  guideContext?: AgentJobInfo["guideContext"];
  /** Launch-time review (patch + labels + source) the guide describes (guide
   *  provider only). Kept server-side like changedFilesSnapshot — NEVER on
   *  AgentJobInfo, which is broadcast over SSE — and handed to
   *  onJobComplete for persistence beside the guide (portable export). */
  launchReview?: GuideLaunchReview;
}

export interface AgentJobHandlerOptions {
  mode: "plan" | "review" | "annotate";
  /**
   * Returns the server's base URL for spawned subprocesses (e.g.,
   * "http://127.0.0.1:12345"). Late-bound. Jobs run on the same machine, so
   * this must stay loopback-reachable regardless of any advertised-URL host
   * override.
   */
  getServerUrl: () => string;
  getCwd: () => string;
  /** Build the command server-side for a given provider. */
  buildCommand?: (
    provider: string,
    config?: Record<string, unknown>
  ) => Promise<BuiltJobCommand | null>;
  /** Called when a job completes successfully — parse results and push annotations. */
  onJobComplete?: (
    job: AgentJobInfo,
    meta: {
      outputPath?: string;
      stdout?: string;
      cwd?: string;
      changedFilesSnapshot?: string[];
      launchReview?: GuideLaunchReview;
    }
  ) => void | Promise<void>;
}

/**
 * Best-effort model catalog for a marker engine, spawned once. The spawn lives
 * HERE (per-runtime — child_process execFile) rather than in marker-review.ts,
 * which must stay Bun-free for the Pi vendor build. ASYNC so it never blocks the
 * event loop on the /capabilities request path (a slow/hanging CLI would otherwise
 * freeze every other in-flight request for up to the timeout). Empty when discovery
 * fails or the CLI is unauthenticated / has no providers configured — the UI falls
 * back to the engine's default picker. Account/config-specific, so never hardcoded.
 */
const discoverMarkerModels = async (
  engine: MarkerEngine
): Promise<MarkerModel[]> => {
  try {
    const stdout = await fromCallback<string>((resolve, reject) => {
      execFile(
        engine.binary,
        engine.modelsArgv,
        { timeout: 5000, encoding: "utf-8" },
        (failure, output) => {
          if (failure) {
            reject(failure);
          } else {
            resolve(output);
          }
        }
      );
    });
    return engine.parseModels(stdout);
  } catch {
    return [];
  }
};

const markerEngineOf = (id: string | undefined): MarkerEngine | undefined =>
  Object.values(MARKER_ENGINES).find((engine) => engine.id === id);

const launchFields = (build: BuiltJobCommand): Partial<AgentJobInfo> => ({
  ...(hasText(build.engine) && { engine: build.engine }),
  ...(hasText(build.model) && { model: build.model }),
  ...(hasText(build.effort) && { effort: build.effort }),
  ...(hasText(build.reasoningEffort) && {
    reasoningEffort: build.reasoningEffort,
  }),
  ...(build.fastMode === true && { fastMode: build.fastMode }),
  ...(hasText(build.thinking) && { thinking: build.thinking }),
});

const contextFields = (build: BuiltJobCommand): Partial<AgentJobInfo> => ({
  ...(hasText(build.prUrl) && { prUrl: build.prUrl }),
  ...(hasText(build.diffScope) && { diffScope: build.diffScope }),
  ...(build.diffContext && { diffContext: build.diffContext }),
  ...(build.guideContext && { guideContext: build.guideContext }),
  ...(hasText(build.reviewProfileId) && {
    reviewProfileId: build.reviewProfileId,
  }),
  ...(hasText(build.reviewProfileLabel) && {
    reviewProfileLabel: build.reviewProfileLabel,
  }),
});

const isResultEvent = (line: string): boolean => {
  try {
    return asRecord(JSON.parse(line))?.type === "result";
  } catch {
    // Not JSON: forwarded as a raw log line.
    return false;
  }
};

/**
 * One complete stdout line as a live-log line, or null when it shows nothing
 * (blank lines, and result events, which onJobComplete handles).
 */
const formatLogLine = (
  line: string,
  provider: string,
  engine: string | undefined
): string | null => {
  if (!line.trim()) {
    return null;
  }
  // Tour jobs with the Claude engine also stream Claude JSONL.
  if (provider === "claude" || engine === "claude") {
    return formatClaudeLogEvent(line);
  }
  // Marker engines (Cursor, OpenCode, Pi): map their NDJSON stream events
  // into readable log deltas via the engine's own formatter (Cursor
  // applies the partial-output dedup rule; OpenCode reads text parts;
  // Pi reads message_end/tool_execution_start).
  // Guide jobs keep provider: "guide" and carry the marker engine on
  // the launch's engine instead — fall back to that lookup so guide
  // logs get the same readable formatting as review jobs.
  const markerEngine = markerEngineOf(provider) ?? markerEngineOf(engine);
  if (markerEngine) {
    return formatMarkerLogEvent(line, markerEngine);
  }
  return isResultEvent(line) ? null : line;
};

/**
 * Collect a job's stdout and log it line by line. The output is NDJSON and
 * chunk boundaries are arbitrary, so the trailing partial line is carried until
 * a later chunk completes it; otherwise records split across chunks are dropped
 * from live logs.
 */
const collectStdout = (
  stdout: Readable,
  emitLine: (line: string) => void
): { text: () => string } => {
  let collected = "";
  let carry = "";
  stdout.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    collected += text;
    const lines = (carry + text).split("\n");
    carry = lines.pop() ?? "";
    for (const line of lines) {
      emitLine(line);
    }
  });
  stdout.on("end", () => {
    if (carry) {
      emitLine(carry);
    }
  });
  return { text: () => collected };
};

/** Keep the tail of a job's stderr for its error, and log it in batches. */
const collectStderr = (
  stderr: Readable | null,
  emit: (delta: string) => void
): { tail: () => string; flush: () => void } => {
  let tail = "";
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (pending) {
      emit(pending);
      pending = "";
    }
  };
  stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    tail = (tail + text).slice(-500);
    pending += text;
    timer ??= setTimeout(flush, 200);
  });
  return { tail: () => tail, flush };
};

const spawnJobProcess = (
  build: BuiltJobCommand,
  source: string,
  cwd: string,
  serverUrl: string
): ChildProcess => {
  const [executable, ...args] = build.command;
  if (!hasText(executable)) {
    throw new Error('Missing "command" executable');
  }
  const proc = spawn(executable, args, {
    cwd,
    stdio: [
      hasText(build.stdinPrompt) ? "pipe" : "ignore",
      build.captureStdout === true ? "pipe" : "ignore",
      "pipe",
    ],
    env: {
      ...process.env,
      // The agent runs `git diff` / `git log` itself through a pipe; keep a
      // user's `color.diff = always` from filling its context with ANSI
      // escapes (#1661).
      ...gitColorFreeEnvironment(process.env),
      // PWD must name the spawn cwd, not the server's own directory (#1609):
      // OpenCode 1.x resolves its session directory as `process.env.PWD ??
      // process.cwd()`, so an inherited PWD would silently run the agent in
      // the server's directory instead of the review's (PR pool checkouts,
      // worktrees, workspace roots). A shell sets PWD to its cwd; so do we.
      PWD: path.resolve(cwd),
      PLANNOTATOR_AGENT_SOURCE: source,
      PLANNOTATOR_API_URL: serverUrl,
    },
  });
  // Write prompt to stdin and close (for providers that read prompt from stdin)
  if (hasText(build.stdinPrompt) && proc.stdin) {
    proc.stdin.write(build.stdinPrompt);
    proc.stdin.end();
  }
  return proc;
};

// Reject unknown fields rather than silently ignoring them (per the
// custom-reviews spec — a typo'd field should fail loud, not no-op).
const KNOWN_JOB_FIELDS: ReadonlySet<string> = new Set([
  "provider",
  "command",
  "label",
  "engine",
  "model",
  "reasoningEffort",
  "effort",
  "thinking",
  "fastMode",
  "reviewProfileId",
  "repairOf",
  "instructions",
]);

const TEXT_CONFIG_FIELDS = [
  "engine",
  "model",
  "reasoningEffort",
  "effort",
  "thinking",
  "reviewProfileId",
  "repairOf",
] as const;

/** Thread the launch settings of a POST body to buildCommand; undefined when it names none. */
const launchConfig = (
  provider: string,
  body: Record<string, unknown>
): Record<string, unknown> | undefined => {
  const config: Record<string, unknown> = {};
  for (const field of TEXT_CONFIG_FIELDS) {
    if (typeof body[field] === "string") {
      config[field] = body[field];
    }
  }
  if (body.fastMode === true) {
    config.fastMode = true;
  }
  // Guide extra instructions (#1265): explicit launch text wins,
  // else the server-stored standing instructions apply; neither
  // yields text and launches build the exact same prompts as before.
  const instructions =
    provider === "guide"
      ? resolveGuideLaunchInstructions(body.instructions)
      : undefined;
  if (instructions !== undefined) {
    config.instructions = instructions;
  }
  return Object.keys(config).length > 0 ? config : undefined;
};

/** What onJobComplete needs from the launch, kept server-side until the job ends. */
interface JobLaunchRecord {
  outputPath?: string;
  cwd?: string;
  changedFilesSnapshot?: string[];
  launchReview?: GuideLaunchReview;
}

export const createAgentJobHandler = (options: AgentJobHandlerOptions) => {
  const { mode, getServerUrl, getCwd } = options;

  // --- State ---
  const jobs = new Map<
    string,
    { info: AgentJobInfo; proc: ChildProcess | null }
  >();
  const jobLaunches = new Map<string, JobLaunchRecord>();
  const subscribers = new Set<ServerResponse>();
  let version = 0;

  // --- Capability detection (run once) ---
  const capabilities: AgentCapability[] = [
    { id: "claude", name: "Claude Code", available: whichCmd("claude") },
    { id: "codex", name: "Codex CLI", available: whichCmd("codex") },
    {
      id: "tour",
      name: "Code Tour",
      available: whichCmd("claude") || whichCmd("codex"),
    },
    {
      id: "guide",
      name: "Guided Review",
      // Guided Review also runs on the marker engines (Cursor, OpenCode, Pi) —
      // same review-mode + binary-on-PATH gating as their own capability
      // entries below (NOTE: cursor's binary is `agent`).
      available:
        whichCmd("claude") ||
        whichCmd("codex") ||
        (mode === "review" &&
          Object.values(MARKER_ENGINES).some((engine) =>
            whichCmd(engine.binary)
          )),
    },
  ];
  // Marker engines (Cursor, OpenCode, Pi) — same shape, one loop. Available
  // only in review mode when the binary is on PATH (NOTE: cursor's binary is `agent`).
  // Model catalogs are discovered LAZILY (see buildCapabilitiesResponse) so a
  // slow/unauthenticated `<binary> models` spawn never blocks startup.
  for (const engine of Object.values(MARKER_ENGINES)) {
    capabilities.push({
      id: engine.id,
      name: engine.name,
      available: mode === "review" && whichCmd(engine.binary),
    });
  }

  const markerModelsCache = new Map<string, MarkerModel[]>();
  const buildCapabilitiesResponse = async (): Promise<AgentCapabilities> => {
    const providers = await Promise.all(
      capabilities.map(async (c) => {
        const engine = c.available ? markerEngineOf(c.id) : undefined;
        if (!engine) {
          return c;
        }
        let models = markerModelsCache.get(engine.id);
        if (!models) {
          models = await discoverMarkerModels(engine);
          markerModelsCache.set(engine.id, models);
        }
        return { ...c, models };
      })
    );
    return { mode, providers, available: providers.some((p) => p.available) };
  };

  // --- SSE broadcasting ---
  const broadcast = (event: AgentJobEvent): void => {
    version += 1;
    const data = serializeAgentSSEEvent(event);
    for (const res of subscribers) {
      try {
        res.write(data);
      } catch {
        subscribers.delete(res);
      }
    }
  };

  // --- Process lifecycle ---
  const ingestResult = async (
    info: AgentJobInfo,
    stdout: string | undefined
  ): Promise<void> => {
    try {
      await options.onJobComplete?.(info, {
        ...jobLaunches.get(info.id),
        ...(stdout === undefined ? {} : { stdout }),
      });
    } catch (error) {
      // Claude/Codex REVIEW jobs stay fail-open by design: annotations may
      // already be partially ingested by the time something throws, and
      // flipping the job to "failed" would hide a review the user can
      // otherwise still see/use. Cursor, OpenCode, and Pi are fail-closed —
      // an unexpected throw during prompt-enforced ingestion must fail the
      // job, not pass it. (Their handlers normally fail by mutation and
      // never throw; this guards future refactors.) Tour and guide widen
      // that fail-closed rule too: both are single-shot, all-or-nothing
      // outputs with nothing meaningful partially ingested, so an
      // unexpected throw means the whole result is unusable.
      if (markerEngineOf(info.provider)) {
        info.status = "failed";
        info.error =
          error instanceof Error
            ? error.message
            : `${info.provider} result ingestion failed`;
      } else if (info.provider === "tour" || info.provider === "guide") {
        info.status = "failed";
        info.error = `Result ingestion failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  };

  /** A job's process closed: record how, ingest its result, then announce it. */
  const finishJob = async (
    id: string,
    exitCode: number | null,
    output: { stdout: string | undefined; stderrTail: string }
  ): Promise<void> => {
    const entry = jobs.get(id);
    if (!entry || isTerminalStatus(entry.info.status)) {
      return;
    }
    const { info } = entry;

    info.endedAt = Date.now();
    if (exitCode === null) {
      delete info.exitCode;
    } else {
      info.exitCode = exitCode;
    }
    info.status = exitCode === 0 ? "done" : "failed";

    if (exitCode !== 0 && output.stderrTail) {
      info.error = output.stderrTail;
    }

    // #1627: a Claude job whose every shell command was refused (sandbox that
    // cannot start, under dontAsk) otherwise finishes looking normal.
    if (
      output.stdout !== undefined &&
      (info.provider === "claude" || info.engine === "claude") &&
      detectClaudeShellBlocked(
        output.stdout,
        allowedToolsOf(info.command),
        disallowedToolsOf(info.command)
      )
    ) {
      info.warning = CLAUDE_SHELL_BLOCKED_WARNING;
    }

    // Ingest results before broadcasting completion
    if (exitCode === 0) {
      await ingestResult(info, output.stdout);
    }
    jobLaunches.delete(id);
    broadcast({ type: "job:completed", job: { ...info } });
  };

  const watchJob = (
    info: AgentJobInfo,
    proc: ChildProcess,
    captureStdout: boolean
  ): void => {
    const { id } = info;
    const log = (delta: string): void => {
      broadcast({ type: "job:log", jobId: id, delta });
    };
    // --- Stdout capture (Claude/Cursor stream-json) ---
    const stdout =
      captureStdout && proc.stdout
        ? collectStdout(proc.stdout, (line) => {
            const formatted = formatLogLine(line, info.provider, info.engine);
            if (formatted !== null) {
              log(`${formatted}\n`);
            }
          })
        : undefined;
    // --- Stderr: buffer tail for errors + live log streaming ---
    const stderr = collectStderr(proc.stderr, log);

    // Monitor process close (fires after stdio streams are fully drained,
    // unlike 'exit' which fires before — critical for stdout capture)
    proc.on("close", (exitCode) => {
      stderr.flush();
      void finishJob(id, exitCode, {
        stdout: captureStdout ? (stdout?.text() ?? "") : undefined,
        stderrTail: stderr.tail(),
      });
    });

    // Handle spawn errors after process starts
    proc.on("error", (err) => {
      if (isTerminalStatus(info.status)) {
        return;
      }
      info.status = "failed";
      info.endedAt = Date.now();
      info.error = err.message;
      broadcast({ type: "job:completed", job: { ...info } });
    });
  };

  const spawnJob = (
    provider: string,
    label: string,
    build: BuiltJobCommand
  ): AgentJobInfo => {
    const id = crypto.randomUUID();
    const source = jobSource(id);

    const info: AgentJobInfo = {
      id,
      source,
      provider,
      label,
      status: "starting",
      startedAt: Date.now(),
      command: build.command,
      cwd: getCwd(),
      ...launchFields(build),
      ...contextFields(build),
    };

    try {
      const cwd = build.cwd ?? getCwd();
      const proc = spawnJobProcess(build, source, cwd, getServerUrl());

      info.status = "running";
      info.cwd = cwd;
      if (hasText(build.prompt)) {
        info.prompt = build.prompt;
      }
      jobs.set(id, { info, proc });
      jobLaunches.set(id, {
        ...(hasText(build.outputPath) ? { outputPath: build.outputPath } : {}),
        ...(hasText(build.cwd) ? { cwd: build.cwd } : {}),
        ...(build.changedFilesSnapshot
          ? { changedFilesSnapshot: build.changedFilesSnapshot }
          : {}),
        ...(build.launchReview ? { launchReview: build.launchReview } : {}),
      });
      broadcast({ type: "job:started", job: { ...info } });
      watchJob(info, proc, build.captureStdout ?? false);
    } catch (error) {
      jobs.set(id, { info, proc: null });
      broadcast({ type: "job:started", job: { ...info } });

      info.status = "failed";
      info.endedAt = Date.now();
      info.error = error instanceof Error ? error.message : String(error);
      broadcast({ type: "job:completed", job: { ...info } });
    }

    return { ...info };
  };

  const killJob = (id: string): boolean => {
    const entry = jobs.get(id);
    if (!entry || isTerminalStatus(entry.info.status)) {
      return false;
    }

    if (entry.proc) {
      try {
        entry.proc.kill();
      } catch {
        // Process may have already exited
      }
    }

    entry.info.status = "killed";
    entry.info.endedAt = Date.now();
    jobLaunches.delete(id);
    broadcast({ type: "job:completed", job: { ...entry.info } });
    return true;
  };

  const killAll = (): number => {
    let count = 0;
    for (const [id, entry] of jobs) {
      if (!isTerminalStatus(entry.info.status)) {
        killJob(id);
        count += 1;
      }
    }
    return count;
  };

  const getAllJobs = (): AgentJobInfo[] =>
    [...jobs.values()].map((e) => ({ ...e.info }));

  const getJob = (id: string): AgentJobInfo | undefined => {
    const entry = jobs.get(id);
    return entry ? { ...entry.info } : undefined;
  };

  const completeJobExternally = (
    id: string,
    summary: AgentJobInfo["summary"]
  ): boolean => {
    const entry = jobs.get(id);
    if (!entry) {
      return false;
    }
    if (entry.info.status !== "failed" && entry.info.status !== "killed") {
      return false;
    }

    entry.info.status = "done";
    delete entry.info.error;
    if (summary === undefined) {
      delete entry.info.summary;
    } else {
      entry.info.summary = summary;
    }
    // The FAILED run's exit code would otherwise survive the manual repair —
    // the job detail UI keys its "Exit N" chip off it, so a successfully
    // repaired guide kept flagging Exit 1. The job's OUTCOME is now success;
    // the original process's exit lives on in the captured logs.
    entry.info.exitCode = 0;
    broadcast({ type: "job:completed", job: { ...entry.info } });
    return true;
  };

  const streamJobs = (res: ServerResponse): void => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    res.setTimeout(0);

    // Send current state as snapshot
    const snapshot: AgentJobEvent = { type: "snapshot", jobs: getAllJobs() };
    res.write(serializeAgentSSEEvent(snapshot));

    subscribers.add(res);

    // Heartbeat to keep connection alive
    const heartbeatTimer = setInterval(() => {
      try {
        res.write(AGENT_HEARTBEAT_COMMENT);
      } catch {
        clearInterval(heartbeatTimer);
        subscribers.delete(res);
      }
    }, AGENT_HEARTBEAT_INTERVAL_MS);

    // Clean up on disconnect
    res.on("close", () => {
      clearInterval(heartbeatTimer);
      subscribers.delete(res);
    });
  };

  const listJobs = (res: ServerResponse, url: URL): void => {
    if (url.searchParams.get("since") === String(version)) {
      res.writeHead(304);
      res.end();
      return;
    }
    json(res, { jobs: getAllJobs(), version });
  };

  const launchJob = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const body = await parseBody(req);
    const unknown = Object.keys(body).filter((k) => !KNOWN_JOB_FIELDS.has(k));
    if (unknown.length > 0) {
      json(res, { error: `Unknown field(s): ${unknown.join(", ")}` }, 400);
      return;
    }

    const provider = typeof body.provider === "string" ? body.provider : "";
    const requestedLabel =
      typeof body.label === "string" ? body.label : `${provider} agent`;

    // Validate provider is a known, available capability
    const cap = capabilities.find((c) => c.id === provider);
    if (cap?.available !== true) {
      json(res, { error: `Unknown or unavailable provider: ${provider}` }, 400);
      return;
    }

    // Fail-closed enforcement for server-owned providers: the command MUST
    // be built server-side. Client-supplied argv is never spawned for these
    // providers — a null/throwing builder becomes an error, not a fallback.
    const isServerBuilt = SERVER_BUILT_PROVIDERS.has(provider);
    if (isServerBuilt && !options.buildCommand) {
      json(
        res,
        { error: `Provider ${provider} requires server-built command` },
        400
      );
      return;
    }

    const built = await options.buildCommand?.(
      provider,
      launchConfig(provider, body)
    );
    // Any client-supplied argv is discarded for a server-owned provider, so a
    // null build cleanly hits the "Missing command" answer below.
    const clientCommand =
      !isServerBuilt && isList(body.command)
        ? body.command.filter((c): c is string => typeof c === "string")
        : [];
    const build = built ?? { command: clientCommand };
    if (build.command.length === 0) {
      json(res, { error: 'Missing "command" array' }, 400);
      return;
    }

    const label = hasText(build.label) ? build.label : requestedLabel;
    json(res, { job: spawnJob(provider, label, build) }, 201);
  };

  const handleLaunch = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    try {
      await launchJob(req, res);
    } catch (error) {
      // buildCommand can refuse a launch (e.g. PR checkout unavailable) —
      // surface its message instead of mislabeling it a JSON error.
      if (error instanceof SyntaxError) {
        json(res, { error: "Invalid JSON" }, 400);
        return;
      }
      json(
        res,
        {
          error:
            error instanceof Error ? error.message : "Failed to launch agent",
        },
        503
      );
    }
  };

  const handleKill = (res: ServerResponse, id: string): void => {
    if (!id) {
      json(res, { error: "Missing job ID" }, 400);
    } else if (killJob(id)) {
      json(res, { ok: true });
    } else {
      json(res, { error: "Job not found or already terminal" }, 404);
    }
  };

  // --- HTTP handler ---
  return {
    killAll,
    getJob,
    completeJobExternally,

    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      url: URL
    ): Promise<boolean> {
      const { pathname } = url;
      switch (`${req.method} ${pathname}`) {
        case `GET ${CAPABILITIES}`: {
          json(res, await buildCapabilitiesResponse());
          return true;
        }
        case `GET ${JOBS_STREAM}`: {
          // The response stays open: SSE.
          streamJobs(res);
          return true;
        }
        case `GET ${JOBS}`: {
          // Snapshot / polling fallback
          listJobs(res, url);
          return true;
        }
        case `POST ${JOBS}`: {
          await handleLaunch(req, res);
          return true;
        }
        case `DELETE ${JOBS}`: {
          json(res, { ok: true, killed: killAll() });
          return true;
        }
        default: {
          break;
        }
      }

      // --- DELETE /api/agents/jobs/:id (kill one) ---
      if (
        req.method === "DELETE" &&
        pathname.startsWith(`${JOBS}/`) &&
        pathname !== JOBS_STREAM
      ) {
        handleKill(res, pathname.slice(JOBS.length + 1));
        return true;
      }

      // Not handled
      return false;
    },
  };
};
