import {
  installCallFlowLanguagePack,
  installCallFlowRuntime,
  preflightCallFlowNode,
} from "./call-flow";
import type {
  CallFlowNodePreflight,
  CallFlowRuntimeInstallResult,
} from "./call-flow";
import type { CallFlowLanguageId } from "./call-flow-languages";
import type {
  CallFlowInstallStage,
  CallFlowInstallStatus,
} from "./call-flow-types";
/**
 * In-app CallDiff runtime install coordination.
 *
 * The runtime is strictly opt-in and is not installed by default. Enabling
 * Call flow is the consent that lets a review session install it on demand
 * through POST /api/call-flow/install. This coordinator single-flights
 * concurrent POSTs (a newly required pack, explicit retry, or second tab in
 * this server), which join the active install and never start a second
 * download. The data-dir lease in call-flow-install-lock.ts separately
 * serializes verified publication across server processes.
 */
import { isSameOriginOrNoOrigin } from "./request-origin";
import { firstAnswer } from "./single-flight";

export type { CallFlowInstallStatus } from "./call-flow-types";

/** Injectable boundaries used by tests; production callers omit them. */
export interface CallFlowInstallCoordinatorOptions {
  readonly install?: (
    id: CallFlowLanguageId,
    onStage: (stage: CallFlowInstallStage) => void
  ) => Promise<CallFlowRuntimeInstallResult>;
  readonly preflight?: () => Promise<CallFlowNodePreflight>;
  /** Fires once per settled install attempt; ok is true only on success. */
  readonly onSettled?: (ok: boolean) => void;
}

export class CallFlowInstallCoordinator {
  private status: CallFlowInstallStatus = { state: "idle" };
  private startGate: Promise<CallFlowInstallStatus> | null = null;
  private readonly pending = new Set<CallFlowLanguageId>();
  private readonly requested = new Set<CallFlowLanguageId>();
  private readonly install: NonNullable<
    CallFlowInstallCoordinatorOptions["install"]
  >;
  private readonly preflight: NonNullable<
    CallFlowInstallCoordinatorOptions["preflight"]
  >;
  private readonly onSettled: CallFlowInstallCoordinatorOptions["onSettled"];

  constructor(options: CallFlowInstallCoordinatorOptions = {}) {
    this.install =
      options.install ??
      (async (id, onStage) =>
        id === "javascript-typescript"
          ? await installCallFlowRuntime(onStage)
          : await installCallFlowLanguagePack(id, onStage));
    this.preflight = options.preflight ?? preflightCallFlowNode;
    this.onSettled = options.onSettled;
  }

  /**
   * Current install status. done preserves the completed target set; error
   * persists until the next start() retries.
   */
  getStatus(): CallFlowInstallStatus {
    return this.status;
  }

  /**
   * Start the runtime install in the background, or join the one already
   * running. Resolves as soon as the install is running (or has failed its
   * preflight), never when the download completes.
   */
  async start(
    languageIds: readonly CallFlowLanguageId[]
  ): Promise<CallFlowInstallStatus> {
    for (const id of languageIds) {
      // requested spans the whole active flight, including the target now
      // installing and targets already completed. Repeated POSTs must not
      // requeue either one after runInstall has removed it from pending.
      if (!this.requested.has(id)) {
        this.pending.add(id);
      }
      this.requested.add(id);
    }
    if (languageIds.length === 0) {
      return await Promise.resolve(this.status);
    }
    if (this.status.state === "running") {
      this.status = { ...this.status, languageIds: [...this.requested] };
      return await Promise.resolve(this.status);
    }
    if (this.startGate) {
      return await this.startGate;
    }
    const gate = (async (): Promise<CallFlowInstallStatus> => {
      const node = await this.preflight();
      if (!node.ok) {
        this.status = {
          state: "error",
          error: node.message,
          reason: node.reason,
          languageIds: [...this.requested],
        };
        this.startGate = null;
        // The failed attempt belongs to the review that requested it. A later
        // retry may come from a different view with a different language set.
        this.pending.clear();
        this.requested.clear();
        this.onSettled?.(false);
        return this.status;
      }
      this.status = {
        state: "running",
        stage: "downloading",
        languageIds: [...this.requested],
      };
      void this.runInstall();
      return this.status;
    })();
    this.startGate = gate;
    return await gate;
  }

  private async runInstall(): Promise<void> {
    let ok = false;
    let currentLanguageId: CallFlowLanguageId | undefined;
    try {
      // A pack requested while another installs joins the set being walked.
      const refused = await firstAnswer(this.pending, async (id) => {
        currentLanguageId = id;
        this.pending.delete(id);
        const result = await this.install(id, (stage) => {
          if (this.status.state === "running") {
            this.status = {
              state: "running",
              stage,
              languageIds: [...this.requested],
              currentLanguageId: id,
            };
          }
        });
        return result.ok ? null : { id, message: result.message };
      });
      if (refused) {
        this.status = {
          state: "error",
          error: refused.message,
          languageIds: [...this.requested],
          currentLanguageId: refused.id,
        };
        return;
      }
      ok = true;
      this.status = { state: "done", languageIds: [...this.requested] };
    } catch (error) {
      this.status = {
        state: "error",
        error: error instanceof Error ? error.message : String(error),
        languageIds: [...this.requested],
        ...(currentLanguageId && { currentLanguageId }),
      };
    } finally {
      this.startGate = null;
      this.pending.clear();
      this.requested.clear();
      this.onSettled?.(ok);
    }
  }
}

/**
 * Cheap cross-origin guard for the install endpoint. Starting the install
 * triggers a native download and build, so a drive-by cross-origin POST must
 * not be able to start it: when an Origin header is present it must match
 * the request host. Same-origin requests and non-browser clients (no Origin
 * header) pass.
 */
export const callFlowInstallOriginAllowed = (
  originHeader: string | null | undefined,
  requestHost: string,
  fetchSite?: string | string[] | null
): boolean => isSameOriginOrNoOrigin(originHeader, requestHost, fetchSite);
