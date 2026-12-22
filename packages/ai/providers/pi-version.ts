import { execFile } from "node:child_process";

import {
  cliVersionFrom,
  piCatalogFromRpc,
  piThinkingLevelsSupported,
} from "@plannotator/core/model-catalog";
import type { CatalogModel, PiRpcModel } from "@plannotator/core/model-catalog";

import { buildSystemPrompt } from "../context.ts";
import {
  fromCallback,
  hasValue,
  records,
  unsupportedSession,
} from "../types.ts";
import type {
  PiSDKConfig,
  AIProvider,
  AIProviderCapabilities,
  CreateSessionOptions,
} from "../types.ts";
/**
 * The installed `pi`'s version, for the Bun and Node Pi providers.
 *
 * `pi --version` prints the bare version ("0.85.1") and exits right after
 * argument parsing, before any session or model setup. The version decides
 * whether Ask AI may set a thinking level at all (`piThinkingLevelsSupported`
 * in core/model-catalog): older pi persisted RPC `set_thinking_level` as the
 * user's global default.
 *
 * `node:child_process` works under both Bun and Node (jiti), so one module
 * serves both providers.
 */
import {
  buildWindowsCommandScriptSpawnCommand,
  resolveWindowsCommandShim,
} from "./command-path.ts";
import { PiSDKSession } from "./pi-events.ts";
import type { PiProcess } from "./pi-events.ts";

const PI_VERSION_TIMEOUT_MS = 10_000;

/** Run `pi --version`; undefined on any failure or unparseable output. Never throws. */
export const probePiVersion = async (
  piPath: string
): Promise<string | undefined> =>
  await fromCallback((resolve) => {
    try {
      const commandPath = resolveWindowsCommandShim(piPath);
      const [file, ...args] = buildWindowsCommandScriptSpawnCommand(
        commandPath,
        ["--version"]
      ) ?? [commandPath, "--version"];
      execFile(
        file,
        args,
        { timeout: PI_VERSION_TIMEOUT_MS, windowsHide: true },
        (err, stdout) => {
          resolve(err ? undefined : cliVersionFrom(stdout));
        }
      );
    } catch {
      resolve(undefined);
    }
  });

/**
 * One version probe per provider: discovery and a session that wants to set a
 * thinking level share it, and a failure is retried on the next call (a
 * success is kept for the process, like the model list).
 */
export const createPiVersionProbe = (piPath: () => string) => {
  let pending: Promise<string | undefined> | null = null;
  let known: string | undefined;
  return {
    get version(): string | undefined {
      return known;
    },
    async ensure(): Promise<string | undefined> {
      if (hasValue(known)) {
        return await Promise.resolve(known);
      }
      pending ??= probePiVersion(piPath()).then((version) => {
        pending = null;
        if (hasValue(version)) {
          known = version;
        }
        return version;
      });
      return await pending;
    },
  };
};

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

// The Bun and Node providers differ only in how they start and communicate with Pi.
const isModel = (
  model: Record<string, unknown>
): model is PiRpcModel & Record<string, unknown> =>
  typeof model.provider === "string" && typeof model.id === "string";
export const createPiProvider = (Process: new () => PiProcess) =>
  class PiSDKProvider implements AIProvider {
    readonly name = "pi-sdk";
    readonly capabilities: AIProviderCapabilities = {
      fork: false,
      resume: false,
      streaming: true,
      tools: true,
    };
    models?: CatalogModel[];

    private readonly config: PiSDKConfig;
    private readonly sessions = new Map<string, PiSDKSession>();
    private readonly versionProbe = createPiVersionProbe(
      () => this.config.piExecutablePath ?? "pi"
    );

    /** The installed pi's version, once `pi --version` has answered. */
    get toolVersion(): string | undefined {
      return this.versionProbe.version;
    }

    constructor(config: PiSDKConfig) {
      this.config = config;
    }

    async createSession(options: CreateSessionOptions): Promise<PiSDKSession> {
      const model = options.model ?? this.config.model;
      const session = new PiSDKSession({
        createProcess: () => new Process(),
        systemPrompt: buildSystemPrompt(options.context),
        cwd: options.cwd ?? this.config.cwd ?? process.cwd(),
        parentSessionId: null,
        piExecutablePath: this.config.piExecutablePath ?? "pi",
        ...(model !== undefined && { model }),
        ...(options.reasoningEffort !== undefined && {
          reasoningEffort: options.reasoningEffort,
        }),
        thinkingLevelsSupported: async () =>
          piThinkingLevelsSupported(await this.versionProbe.ensure()),
      });
      this.sessions.set(session.id, session);
      return await Promise.resolve(session);
    }

    forkSession = unsupportedSession(
      "Pi does not support session forking. The endpoint layer should fall back to createSession()."
    );
    resumeSession = unsupportedSession("Pi does not support session resuming.");

    dispose(): void {
      for (const session of this.sessions.values()) {
        session.killProcess();
      }
      this.sessions.clear();
    }

    /** Fetch available models from Pi. Call before registering the provider. */
    async fetchModels(): Promise<void> {
      const piPath = this.config.piExecutablePath ?? "pi";
      // `pi --version` runs alongside discovery; it decides whether thinking
      // levels are offered (see piThinkingLevelsSupported).
      const versionProbe = this.versionProbe.ensure();

      let proc: PiProcess | undefined;

      try {
        proc = new Process();
        await proc.spawn(piPath, this.config.cwd ?? process.cwd());

        const data = await Promise.race([
          proc.sendAndWait({ type: "get_available_models" }),
          fromCallback<never>((_, reject) => {
            setTimeout(() => {
              reject(new Error("Timeout"));
            }, 10_000);
          }),
        ]);

        const rawModels = records(data.models).filter(isModel);
        if (rawModels.length > 0) {
          // Levels are offered only once the version says pi takes them
          // session-scoped; the probe ran alongside get_available_models.
          const models = piCatalogFromRpc(rawModels, await versionProbe);
          if (models.length > 0) {
            this.models = models;
          }
        }
      } catch {
        // Pi not configured or no models available
      } finally {
        proc?.kill();
      }
    }
  };
