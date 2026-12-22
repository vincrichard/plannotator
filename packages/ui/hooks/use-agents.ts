import type { Origin } from "@plannotator/core/agents";
import { isRecord } from "@plannotator/core/project";
/**
 * Hook for fetching and validating OpenCode agents
 */
import { useState, useEffect, useCallback } from "react";

import { getAgentSwitchSettings } from "../utils/agent-switch";
import type { AgentSwitchSurface } from "../utils/agent-switch";
import { hasText } from "../utils/values";

export interface Agent {
  id: string;
  name: string;
  description?: string;
}

export interface UseAgentsResult {
  agents: Agent[];
  isLoading: boolean;
  /** Validate if an agent exists (case-insensitive) */
  validateAgent: (agentName: string) => boolean;
  /** Get warning message if current settings point to invalid agent, null if valid */
  getAgentWarning: () => string | null;
}

/**
 * Fetch available agents from OpenCode API
 * Only fetches when origin is 'opencode'
 */
export const useAgents = (
  origin: Origin | null,
  surface: AgentSwitchSurface = "plan"
): UseAgentsResult => {
  const [catalog, setCatalog] = useState<{
    agents: Agent[];
    origin: Origin | null;
  } | null>(null);
  const agents = catalog?.agents ?? EMPTY_AGENTS;
  const isLoading = origin === "opencode" && catalog?.origin !== origin;

  useEffect((): (() => void) | undefined => {
    if (origin !== "opencode") {
      return undefined;
    }

    let active = true;
    void loadAgents()
      .then((loaded) => {
        if (active) {
          setCatalog({ agents: loaded, origin });
        }
        return loaded;
      })
      .catch(() => {
        if (active) {
          setCatalog({ agents: [], origin });
        }
      });
    return () => {
      active = false;
    };
  }, [origin]);

  const validateAgent = useCallback(
    (agentName: string): boolean => {
      if (agents.length === 0) {
        return true;
        // No agents = can't validate, assume ok
      }
      return agents.some((a) => a.id.toLowerCase() === agentName.toLowerCase());
    },
    [agents]
  );

  const getAgentWarning = useCallback((): string | null => {
    if (agents.length === 0) {
      return null;
      // Can't validate without agents
    }

    const settings = getAgentSwitchSettings(surface);

    if (settings.switchTo === "disabled") {
      return null;
    }

    if (settings.switchTo === "custom") {
      if (hasText(settings.customName)) {
        const exists = validateAgent(settings.customName);
        if (!exists) {
          return `Agent "${settings.customName}" not found in OpenCode. It may cause errors.`;
        }
      }
      return null;
    }

    // Regular agent selection
    const exists = validateAgent(settings.switchTo);
    if (!exists) {
      return `Agent "${settings.switchTo}" not found in OpenCode. Select another or it may cause errors.`;
    }

    return null;
  }, [agents, validateAgent, surface]);

  return {
    agents,
    isLoading,
    validateAgent,
    getAgentWarning,
  };
};

const EMPTY_AGENTS: Agent[] = [];
const isAgent = (entry: unknown): entry is Agent =>
  isRecord(entry) &&
  typeof entry.id === "string" &&
  typeof entry.name === "string" &&
  (entry.description === undefined || typeof entry.description === "string");
const loadAgents = async () => {
  const response = await fetch("/api/agents");
  const data: unknown = await response.json();
  return isRecord(data) && Array.isArray(data.agents)
    ? data.agents.filter(isAgent)
    : [];
};
