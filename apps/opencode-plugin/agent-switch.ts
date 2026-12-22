import { supportsSwitchAgent, supportsSwitchModel } from "./v2-client";
import type { V2ContextLike } from "./v2-client";
import { hasText, isCatchable } from "./values";

/** OpenCode's durable model selection associated with an agent. */
export interface OpenCodeAgentModel {
  providerID: string;
  id: string;
  variant?: string;
}

export interface OpenCodeAgentLike {
  name?: string;
  model?: OpenCodeAgentModel;
}

interface OpenCodeClientLike {
  app?: {
    agents?: (input?: {
      query?: { directory?: string };
    }) => Promise<{ data?: readonly { name?: string }[] | undefined }>;
    log?: (entry: { level: "info" | "error"; message: string }) => unknown;
  };
  tui?: {
    showToast?: (input: {
      body: { title: string; message: string; variant: "warning" };
    }) => unknown;
  };
}

/** What the omitted agent switch would have applied to, used in the warning copy. */
export type AgentSwitchDelivery = "feedback" | "plan-approval";

export const resolveTargetAgent = (
  agentSwitch?: string
): string | undefined => {
  const trimmed = agentSwitch?.trim();
  return hasText(trimmed) && trimmed !== "disabled" ? trimmed : undefined;
};

const warnAgentUnavailable = (
  client: OpenCodeClientLike,
  targetAgent: string,
  delivery: AgentSwitchDelivery
): void => {
  const action =
    delivery === "plan-approval" ? "approving the plan" : "sending feedback";
  const message =
    `Configured OpenCode agent "${targetAgent}" is not available; ` +
    `${action} without switching agents.`;

  try {
    void client.app?.log?.({
      level: "info",
      message: `[Plannotator] ${message}`,
    });
  } catch {
    // OpenCode logging is best-effort.
  }

  try {
    const result = client.tui?.showToast?.({
      body: { title: "Plannotator", message, variant: "warning" },
    });
    if (isCatchable(result)) {
      result.catch(() => {
        // Toast delivery is best-effort.
      });
    }
  } catch {
    // Toast delivery is best-effort.
  }
};

export const resolveValidatedTargetAgent = async (input: {
  client: OpenCodeClientLike;
  targetAgent?: string;
  directory?: string;
  delivery?: AgentSwitchDelivery;
}): Promise<string | undefined> => {
  const targetAgent = resolveTargetAgent(input.targetAgent);
  if (!hasText(targetAgent)) {
    return undefined;
  }

  try {
    const response = await input.client.app?.agents?.(
      input.directory === undefined
        ? undefined
        : { query: { directory: input.directory } }
    );
    const agents = response?.data ?? [];
    if (agents.some((agent) => agent.name === targetAgent)) {
      return targetAgent;
    }
  } catch {
    // Treat validation failures as unavailable: better to omit the agent than
    // send a stale/invalid target that OpenCode may reject.
  }

  warnAgentUnavailable(input.client, targetAgent, input.delivery ?? "feedback");
  return undefined;
};

/**
 * OpenCode 2 agent switch.
 *
 * `ctx.session.switchAgent` arrived with the same plugin-API generation as
 * native command execution, so it is duck-typed rather than imported: on a host
 * without it the plan is still approved and the caller is told the switch was
 * skipped. An agent's configured model is a separate durable session selection
 * in OpenCode, so this applies both selections in the same order as its clients.
 * A missing or failing model capability does not undo a successful agent switch.
 * Returns the agent actually switched to, or undefined when the session's agent
 * was left alone.
 */
export const switchV2SessionAgent = async (input: {
  ctx: V2ContextLike;
  sessionID: string;
  requestedAgent?: string;
  getAgents: () => Promise<OpenCodeAgentLike[]>;
  warn?: (message: string) => void;
}): Promise<string | undefined> => {
  const warn =
    input.warn ??
    ((message: string) => {
      console.error(message);
    });
  const targetAgent = resolveTargetAgent(input.requestedAgent);
  if (!hasText(targetAgent)) {
    return undefined;
  }

  const agents = await input.getAgents();
  const selected = agents.find((agent) => agent.name === targetAgent);
  if (!selected) {
    warn(
      `[Plannotator] Configured OpenCode agent "${targetAgent}" is not available; ` +
        "approving the plan without switching agents."
    );
    return undefined;
  }

  if (!supportsSwitchAgent(input.ctx) || !input.ctx.session?.switchAgent) {
    warn(
      "[Plannotator] This OpenCode 2 host does not expose agent switching to plugins; " +
        "approving the plan without switching agents."
    );
    return undefined;
  }

  try {
    await input.ctx.session.switchAgent({
      sessionID: input.sessionID,
      agent: targetAgent,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    warn(
      `[Plannotator] Could not switch the OpenCode session to "${targetAgent}": ${detail}`
    );
    return undefined;
  }

  if (!selected.model) {
    return targetAgent;
  }

  if (!supportsSwitchModel(input.ctx) || !input.ctx.session?.switchModel) {
    warn(
      `[Plannotator] Switched the OpenCode session to "${targetAgent}", but this host cannot ` +
        "select its configured model."
    );
    return targetAgent;
  }

  try {
    await input.ctx.session.switchModel({
      sessionID: input.sessionID,
      model: selected.model,
    });
  } catch (error) {
    warn(
      `[Plannotator] Switched the OpenCode session to "${targetAgent}", but could not select ` +
        `its configured model: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return targetAgent;
};
