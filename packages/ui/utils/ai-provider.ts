import {
  AGENT_CONFIG,
  getAgentAIProviderTypes,
} from "@plannotator/core/agents";
/**
 * AI Provider Settings Utility
 *
 * Manages the user's default AI provider and per-provider model preferences.
 * Uses cookies (not localStorage) because each hook invocation runs on a
 * random port, and localStorage is scoped by origin including port.
 */
import type { Origin } from "@plannotator/core/agents";
import { resolveModelChoice } from "@plannotator/core/model-catalog";
import type { CatalogModel } from "@plannotator/core/model-catalog";
import { isRecord } from "@plannotator/core/project";

import { storage } from "./storage";
import { nonEmpty, hasText } from "./values";

const PROVIDER_KEY = "plannotator-ai-provider";
const MODELS_KEY = "plannotator-ai-models";
const PROVIDER_BY_ORIGIN_KEY = "plannotator-ai-provider-by-origin";

/** A provider-reported model — the shared catalog shape. */
export type AIProviderModel = CatalogModel;

export interface AIProviderOption {
  id: string;
  name: string;
  models?: AIProviderModel[];
  /** Where `models` came from, when the server says (`/api/ai/capabilities`). */
  modelsSource?: "fallback" | "discovered";
  /** The installed CLI's version, when the server reports it. */
  toolVersion?: string;
  /** Display label overriding the name lookup (e.g. "Ask this session · Pi"). */
  label?: string;
  /** Present only on the "Ask this session" provider: the host session's live status. */
  sessionBridge?: SessionBridgeInfo;
}

/** "Ask this session": Ask AI answered by the agent session that opened Plannotator. */
export const SESSION_BRIDGE_PROVIDER_NAME = "session-bridge";

export interface SessionBridgeInfo {
  host: string;
  status: "ready" | "busy" | "blocked" | "gone";
  modes: { turn: boolean; transient: boolean };
  /** `false` when the host never interrupts the session (Stop only stops listening). Absent = it can. */
  interruptible?: boolean;
}

/** Whether any listed "Ask this session" provider says it cannot interrupt its session. */
export const hasNonInterruptibleSession = (
  providers: readonly { sessionBridge?: SessionBridgeInfo }[]
): boolean =>
  providers.some((provider) => provider.sessionBridge?.interruptible === false);

/** Error codes "Ask this session" answers with that the panel turns into actions. */
export const SESSION_ASK_ERROR_CODES = {
  agentBusy: "agent_busy",
  blocked: "session_blocked",
  gone: "session_gone",
  /** The person typed into the session while it answered: a note under the partial answer, not an error. */
  takenOver: "session_taken_over",
} as const;

export const isSessionBridgeProvider = (
  provider: Pick<AIProviderOption, "name" | "sessionBridge"> | null | undefined
): boolean =>
  !!provider &&
  (provider.name === SESSION_BRIDGE_PROVIDER_NAME || !!provider.sessionBridge);

/**
 * The "Ask this session" provider, whatever its status. A server that has one
 * offers nothing else (the session that opened Plannotator is the only thing
 * Ask AI talks to), so when it is present it is the selection.
 */
export const findSessionBridge = (
  providers: AIProviderOption[]
): AIProviderOption | null => providers.find(isSessionBridgeProvider) ?? null;

export interface AIProviderSettings {
  /** The provider instance ID to use, or null for server default. */
  providerId: string | null;
  /** Preferred model per provider. Key = provider instance ID, value = model ID. */
  preferredModels: Record<string, string>;
  /** Preferred provider per detected agent origin. Key = Origin, value = provider instance ID. */
  providerByOrigin: Partial<Record<Origin, string>>;
}

export interface AIProviderSelection {
  providerId: string | null;
  model: string | null;
}

export const originHasDedicatedAIProvider = (
  origin: Origin | null | undefined
): boolean => getAgentAIProviderTypes(origin).length > 0;

/**
 * Get current AI provider settings from storage
 */
export const getAIProviderSettings = (): AIProviderSettings => {
  const providerId = nonEmpty(storage.getItem(PROVIDER_KEY)) ?? null;
  let preferredModels: Record<string, string> = {};
  const providerByOrigin: Partial<Record<Origin, string>> = {};
  try {
    const raw = storage.getItem(MODELS_KEY);
    if (hasText(raw)) {
      const models: unknown = JSON.parse(raw);
      if (isRecord(models)) {
        preferredModels = Object.fromEntries(
          Object.entries(models).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string"
          )
        );
      }
    }
  } catch {
    // Invalid JSON — start fresh
  }
  try {
    const raw = storage.getItem(PROVIDER_BY_ORIGIN_KEY);
    if (hasText(raw)) {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        for (const [origin, value] of Object.entries(parsed)) {
          if (isOrigin(origin) && typeof value === "string") {
            providerByOrigin[origin] = value;
          }
        }
      }
    }
  } catch {
    // Invalid JSON — start fresh
  }
  return { providerId, preferredModels, providerByOrigin };
};

/**
 * Save AI provider settings to storage
 */
export const saveAIProviderSettings = (settings: AIProviderSettings): void => {
  if (hasText(settings.providerId)) {
    storage.setItem(PROVIDER_KEY, settings.providerId);
  } else {
    storage.removeItem(PROVIDER_KEY);
  }
  storage.setItem(MODELS_KEY, JSON.stringify(settings.preferredModels));
  const providerByOrigin = settings.providerByOrigin ?? {};
  if (Object.keys(providerByOrigin).length > 0) {
    storage.setItem(PROVIDER_BY_ORIGIN_KEY, JSON.stringify(providerByOrigin));
  } else {
    storage.removeItem(PROVIDER_BY_ORIGIN_KEY);
  }
};

/**
 * Get the preferred model for a specific provider
 */
export const getPreferredModel = (providerId: string): string | null => {
  const { preferredModels } = getAIProviderSettings();
  return preferredModels[providerId] ?? null;
};

/**
 * Save the preferred model for a specific provider (without changing other preferences)
 */
export const savePreferredModel = (
  providerId: string,
  modelId: string
): void => {
  const settings = getAIProviderSettings();
  settings.preferredModels[providerId] = modelId;
  saveAIProviderSettings(settings);
};

/**
 * Find the first available provider that naturally matches the current origin.
 * Instance IDs can be custom, so we match both the registry ID and provider type.
 */
export const findOriginAIProvider = (
  providers: AIProviderOption[],
  origin: Origin | null | undefined
): AIProviderOption | null => {
  const providerTypes = getAgentAIProviderTypes(origin);
  for (const providerType of providerTypes) {
    const provider = providers.find(
      (p) => p.id === providerType || p.name === providerType
    );
    if (provider) {
      return provider;
    }
  }
  return null;
};

export const resolveAIModelForProvider = (
  provider: AIProviderOption | null | undefined,
  preferredModels: Record<string, string>
): string | null => {
  if (!provider) {
    return null;
  }
  const models = provider.models ?? [];
  const preferredModel = preferredModels[provider.id] ?? "";
  // Providers that report no models take the saved pick verbatim; otherwise
  // the shared resolver (same one the server and the launchers use).
  if (models.length === 0) {
    return preferredModel || null;
  }
  return resolveModelChoice(preferredModel, models) || null;
};

export const resolveAIProviderSelection = (options: {
  providers: AIProviderOption[];
  origin?: Origin | null | undefined;
  settings?: AIProviderSettings | undefined;
  serverDefaultProvider?: string | null | undefined;
}): AIProviderSelection => {
  const { providers, origin, serverDefaultProvider } = options;
  const settings = options.settings ?? getAIProviderSettings();
  if (providers.length === 0) {
    return { providerId: null, model: null };
  }

  const byId = (id: string | null | undefined) =>
    hasText(id)
      ? (providers.find((provider) => provider.id === id) ?? null)
      : null;

  // "Ask this session" is the only choice when the server offers it, even when
  // the session is busy, blocked or gone: a saved pick never routes a question
  // anywhere else (and is not rewritten, so it still applies to sessions with
  // no bridge). Without a bridge this is the previous order.
  const sessionBridge = findSessionBridge(providers);
  const provider =
    sessionBridge ??
    byId(origin ? settings.providerByOrigin[origin] : null) ??
    findOriginAIProvider(providers, origin) ??
    byId(settings.providerId) ??
    byId(serverDefaultProvider) ??
    providers[0] ??
    null;

  return {
    providerId: provider?.id ?? null,
    model: resolveAIModelForProvider(provider, settings.preferredModels),
  };
};

export const saveAIProviderSelection = (options: {
  providerId: string | null;
  model?: string | null | undefined;
  origin?: Origin | null | undefined;
  settings?: AIProviderSettings | undefined;
}): void => {
  const settings = options.settings ?? getAIProviderSettings();
  saveAIProviderSettings(applyAIProviderSelection(settings, options));
};

export const applyAIProviderSelection = (
  settings: AIProviderSettings,
  options: {
    providerId: string | null;
    model?: string | null | undefined;
    origin?: Origin | null | undefined;
  }
): AIProviderSettings => {
  const preferredModels = { ...settings.preferredModels };
  if (hasText(options.providerId) && hasText(options.model)) {
    preferredModels[options.providerId] = options.model;
  }

  const providerByOrigin = { ...settings.providerByOrigin };
  let { providerId } = settings;
  const hasOriginDefault = originHasDedicatedAIProvider(options.origin);

  if (options.origin && hasOriginDefault) {
    if (hasText(options.providerId)) {
      providerByOrigin[options.origin] = options.providerId;
    } else {
      Reflect.deleteProperty(providerByOrigin, options.origin);
    }
  } else {
    ({ providerId } = options);
  }

  return {
    ...settings,
    providerId,
    preferredModels,
    providerByOrigin,
  };
};
const isOrigin = (value: string): value is Origin =>
  Object.hasOwn(AGENT_CONFIG, value);
