import { normalizeEditPermission } from "./plan-mode";
import { hasText } from "./values";

export type WorkflowMode =
  | "manual"
  | "user-managed"
  | "plan-agent"
  | "all-agents";
export type RuntimeMode = "auto" | "embedded" | "cli";

export interface PlannotatorOpenCodeOptions {
  workflow?: unknown;
  planningAgents?: unknown;
  runtime?: unknown;
}

export interface NormalizedWorkflowOptions {
  workflow: WorkflowMode;
  planningAgents: string[];
  planningAgentSet: Set<string>;
  runtime: RuntimeMode;
}

const WORKFLOWS = new Set<WorkflowMode>([
  "manual",
  "user-managed",
  "plan-agent",
  "all-agents",
]);
const RUNTIMES = new Set<RuntimeMode>(["auto", "embedded", "cli"]);
const DEFAULT_WORKFLOW: WorkflowMode = "plan-agent";
const DEFAULT_RUNTIME: RuntimeMode = "auto";
const BUILTIN_PLAN_AGENT = "plan";

type Permissions = Record<string, unknown> & {
  edit?: string | Record<string, string>;
};
interface AgentConfig {
  mode?: string;
  permission?: Permissions;
  [key: string]: unknown;
}

export interface OpenCodeConfig {
  experimental?: {
    primary_tools?: unknown;
    [key: string]: unknown;
  };
  agent?: Record<string, AgentConfig | undefined>;
  [key: string]: unknown;
}

export const normalizeWorkflowOptions = (
  rawOptions: PlannotatorOpenCodeOptions | null | undefined
): NormalizedWorkflowOptions => {
  const rawWorkflow =
    typeof rawOptions?.workflow === "string" ? rawOptions.workflow.trim() : "";
  const workflow =
    [...WORKFLOWS].find((mode) => mode === rawWorkflow) ?? DEFAULT_WORKFLOW;

  const planningAgents = normalizePlanningAgents(rawOptions?.planningAgents);
  const runtime = normalizeRuntime(rawOptions?.runtime);
  return {
    workflow,
    planningAgents,
    planningAgentSet: new Set(planningAgents),
    runtime,
  };
};

const normalizeRuntime = (value: unknown): RuntimeMode => {
  const rawRuntime = typeof value === "string" ? value.trim() : "";
  return [...RUNTIMES].find((mode) => mode === rawRuntime) ?? DEFAULT_RUNTIME;
};

const normalizePlanningAgents = (value: unknown): string[] => {
  const seen = new Set<string>();
  const agents: string[] = [BUILTIN_PLAN_AGENT];
  seen.add(BUILTIN_PLAN_AGENT);

  if (!Array.isArray(value)) {
    return agents;
  }

  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    agents.push(trimmed);
  }

  return agents;
};

const normalizePrimaryTools = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();
  const tools: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    tools.push(trimmed);
  }

  return tools;
};

export const isPlanningAgent = (
  agentName: string | undefined,
  options: NormalizedWorkflowOptions
): boolean => hasText(agentName) && options.planningAgentSet.has(agentName);

/** A planning agent reviews plans; only non-planning agents receive an implementation handoff. */
export const shouldStartImplementationForAgent = (
  agentName: string | undefined,
  options: NormalizedWorkflowOptions
): boolean => hasText(agentName) && !isPlanningAgent(agentName, options);

export const shouldRegisterSubmitPlan = (
  options: NormalizedWorkflowOptions
): boolean => options.workflow !== "manual";

export const shouldModifyPrompts = (
  options: NormalizedWorkflowOptions
): boolean =>
  options.workflow !== "manual" && options.workflow !== "user-managed";

export const shouldApplyToolDefinitionRewrites = (
  options: NormalizedWorkflowOptions
): boolean =>
  options.workflow !== "manual" && options.workflow !== "user-managed";

export const shouldInjectFullPlanningPrompt = (
  agentName: string | undefined,
  options: NormalizedWorkflowOptions
): boolean =>
  shouldModifyPrompts(options) && isPlanningAgent(agentName, options);

export const shouldInjectGenericPlanReminder = (
  agentName: string | undefined,
  isSubagent: boolean,
  options: NormalizedWorkflowOptions
): boolean => {
  if (options.workflow !== "all-agents") {
    return false;
  }
  if (!hasText(agentName) || isSubagent) {
    return false;
  }
  if (agentName === "build") {
    return false;
  }
  return !isPlanningAgent(agentName, options);
};

export const shouldRejectSubmitPlanForAgent = (
  agentName: string | undefined,
  options: NormalizedWorkflowOptions
): boolean =>
  options.workflow === "plan-agent" && !isPlanningAgent(agentName, options);

export const applyWorkflowConfig = (
  opencodeConfig: OpenCodeConfig,
  options: NormalizedWorkflowOptions,
  allowSubagents: boolean
): void => {
  if (options.workflow === "manual" || options.workflow === "user-managed") {
    return;
  }

  if (!allowSubagents) {
    const existingPrimaryTools = normalizePrimaryTools(
      opencodeConfig.experimental?.primary_tools
    );
    opencodeConfig.experimental = {
      ...opencodeConfig.experimental,
      primary_tools: existingPrimaryTools.includes("submit_plan")
        ? existingPrimaryTools
        : [...existingPrimaryTools, "submit_plan"],
    };
  }

  opencodeConfig.agent ??= {};

  const planningAgentConfigKeys = new Set<string>();
  for (const agentName of options.planningAgents) {
    planningAgentConfigKeys.add(
      resolveAgentConfigKey(opencodeConfig, agentName)
    );
    allowPlanningAgent(opencodeConfig, agentName);
  }

  if (options.workflow === "all-agents") {
    return;
  }

  if (!options.planningAgentSet.has("build")) {
    denySubmitPlan(opencodeConfig, "build");
  }

  for (const [agentName, agentConfig] of Object.entries(opencodeConfig.agent)) {
    if (
      options.planningAgentSet.has(agentName) ||
      planningAgentConfigKeys.has(agentName)
    ) {
      allowPlanningAgent(opencodeConfig, agentName);
      continue;
    }

    if (agentConfig && isPrimaryCapableAgent(agentConfig, allowSubagents)) {
      denySubmitPlan(opencodeConfig, agentName);
    }
  }
};

const allowPlanningAgent = (
  opencodeConfig: OpenCodeConfig,
  agentName: string
): void => {
  const agent = ensureAgentConfig(opencodeConfig, agentName);
  const permission = ensurePermission(agent);
  permission.submit_plan = "allow";
  permission.edit = {
    ...normalizeEditPermission(permission.edit),
    "*.md": "allow",
  };
};

const denySubmitPlan = (
  opencodeConfig: OpenCodeConfig,
  agentName: string
): void => {
  const agent = ensureAgentConfig(opencodeConfig, agentName);
  ensurePermission(agent).submit_plan = "deny";
};

const normalizeAgentLookupKey = (value: string): string =>
  value
    .replaceAll(/[\u200B-\u200D\uFEFF]/gu, "")
    .trim()
    .toLowerCase();

const resolveAgentConfigKey = (
  opencodeConfig: OpenCodeConfig,
  agentName: string
): string => {
  opencodeConfig.agent ??= {};

  if (Object.hasOwn(opencodeConfig.agent, agentName)) {
    return agentName;
  }

  const normalizedTarget = normalizeAgentLookupKey(agentName);
  for (const existingKey of Object.keys(opencodeConfig.agent)) {
    const normalizedExisting = normalizeAgentLookupKey(existingKey);
    if (normalizedExisting === normalizedTarget) {
      return existingKey;
    }
    if (
      normalizedExisting.startsWith(`${normalizedTarget} -`) ||
      normalizedExisting.startsWith(`${normalizedTarget} (`)
    ) {
      return existingKey;
    }
  }

  return agentName;
};

const ensureAgentConfig = (
  opencodeConfig: OpenCodeConfig,
  agentName: string
): AgentConfig => {
  opencodeConfig.agent ??= {};
  const resolvedAgentName = resolveAgentConfigKey(opencodeConfig, agentName);
  let existing = opencodeConfig.agent[resolvedAgentName];
  if (!existing) {
    existing = {};
    opencodeConfig.agent[resolvedAgentName] = existing;
  }
  return existing;
};

const ensurePermission = (agent: AgentConfig): Permissions => {
  if (
    !agent.permission ||
    typeof agent.permission !== "object" ||
    Array.isArray(agent.permission)
  ) {
    agent.permission = {};
  }
  return agent.permission;
};

const isPrimaryCapableAgent = (
  agent: AgentConfig,
  allowSubagents: boolean
): boolean => {
  const mode = typeof agent.mode === "string" ? agent.mode : "all";
  if (mode === "subagent") {
    return allowSubagents;
  }
  return mode === "primary" || mode === "all" || !hasText(agent.mode);
};
