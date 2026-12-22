import type { Origin } from "@plannotator/core/agents";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  getAIProviderSettings,
  resolveAIProviderSelection,
  resolveAIModelForProvider,
  saveAIProviderSelection,
} from "../utils/ai-provider";
import type { AIProviderOption } from "../utils/ai-provider";
import { hasText } from "../utils/values";

/**
 * Shared AI provider/model/reasoning-effort selection state for the plan and
 * code-review apps. Previously each app.tsx kept its own copy of this logic,
 * which drifted (e.g. a per-model effort fix landed in one app but not the
 * other). This owns the config logic in one place:
 *
 * - initial selection from saved settings,
 * - auto-resolving provider/model once capabilities load,
 * - per-model reasoning effort (a level set on one model never leaks to another),
 * - persistence of the provider/model choice.
 *
 * It deliberately does NOT reset the AI session: `useAIChat` needs `aiConfig`,
 * and its `resetSession` in turn would depend on this hook — a cycle. So the
 * caller composes the reset (`applyConfigChange(c); resetSession()`), keeping
 * session lifecycle with the app and config logic here.
 */
export interface AIProviderConfig {
  providerId: string | null;
  model: string | null;
  reasoningEffort: string | null;
}

interface UseAIProviderConfigOptions {
  providers: AIProviderOption[];
  defaultProvider: string | null;
  available: boolean;
  origin: Origin | null | undefined;
}

export const useAIProviderConfig = ({
  providers,
  defaultProvider,
  available,
  origin,
}: UseAIProviderConfigOptions) => {
  const [aiConfig, setAiConfig] = useState<{
    providerId: string | null;
    model: string | null;
    reasoningEffort: string | null;
    reasoningEffortByModel: Record<string, string>;
  }>(() => {
    const saved = getAIProviderSettings();
    const pid = saved.providerId;
    return {
      providerId: pid,
      model: hasText(pid) ? (saved.preferredModels[pid] ?? null) : null,
      reasoningEffort: null,
      // Reasoning effort is tracked per model so switching models can't carry a
      // stale (possibly unsupported) level across to a different model.
      reasoningEffortByModel: {},
    };
  });

  // A provider picked for this page only (`applyConfigChange(..., { persist:
  // false })`): never written to the cookie, but kept across capability
  // refreshes so the resolver does not flip back.
  const sessionPickRef = useRef<string | null>(null);

  // Auto-resolve provider/model once capabilities are known.
  useEffect(() => {
    if (!available || providers.length === 0) {
      return;
    }
    const saved = getAIProviderSettings();
    const sessionPick = hasText(sessionPickRef.current)
      ? (providers.find((p) => p.id === sessionPickRef.current) ?? null)
      : null;
    const selection = sessionPick
      ? {
          providerId: sessionPick.id,
          model: resolveAIModelForProvider(sessionPick, saved.preferredModels),
        }
      : resolveAIProviderSelection({
          providers,
          ...(origin === undefined ? {} : { origin }),
          settings: saved,
          serverDefaultProvider: defaultProvider,
        });

    setAiConfig((prev) => {
      if (
        prev.providerId === selection.providerId &&
        prev.model === selection.model
      ) {
        return prev;
      }
      return {
        ...prev,
        providerId: selection.providerId,
        model: selection.model,
        reasoningEffort: hasText(selection.model)
          ? (prev.reasoningEffortByModel[selection.model] ?? null)
          : null,
      };
    });
  }, [available, providers, defaultProvider, origin]);

  // Update the selection (provider/model/effort). Does NOT reset the session —
  // the caller composes that (see the cycle note above).
  const applyConfigChange = useCallback(
    (
      config: {
        providerId?: string | null;
        model?: string | null;
        reasoningEffort?: string | null;
      },
      options?: { persist?: boolean }
    ) => {
      const persist = options?.persist !== false;
      if (!persist && hasText(config.providerId)) {
        sessionPickRef.current = config.providerId;
      } else if (persist && config.providerId !== undefined) {
        sessionPickRef.current = null;
      }
      setAiConfig((prev) => {
        const saved = getAIProviderSettings();
        const providerId =
          config.providerId === undefined ? prev.providerId : config.providerId;
        const providerChanged =
          config.providerId !== undefined &&
          config.providerId !== prev.providerId;
        const provider = providers.find((p) => p.id === providerId) ?? null;
        const getModel = () => {
          if (providerChanged) {
            if (config.model === undefined) {
              return resolveAIModelForProvider(provider, saved.preferredModels);
            }
            return config.model;
          }
          if (config.model === undefined) {
            return prev.model;
          }
          return config.model;
        };
        const model = getModel();
        // Per-model reasoning effort: record an explicit change against the
        // current model, then derive the effective level from the (possibly new)
        // model — so a provider/model switch never carries a stale level across.
        const reasoningEffortByModel = { ...prev.reasoningEffortByModel };
        if (config.reasoningEffort !== undefined && hasText(prev.model)) {
          if (config.reasoningEffort === null) {
            Reflect.deleteProperty(reasoningEffortByModel, prev.model);
          } else {
            reasoningEffortByModel[prev.model] = config.reasoningEffort;
          }
        }
        const reasoningEffort = hasText(model)
          ? (reasoningEffortByModel[model] ?? null)
          : null;
        const next = {
          ...prev,
          providerId,
          model,
          reasoningEffort,
          reasoningEffortByModel,
        };
        // Only an explicit model pick is persisted. A resolver-derived model
        // (e.g. the static fallback a lazily-discovered provider advertises
        // before activation) must never overwrite the user's saved preference
        // — the session request may fall back, the cookie may not.
        if (persist) {
          saveAIProviderSelection({
            providerId: next.providerId,
            model: config.model === undefined ? null : next.model,
            ...(origin === undefined ? {} : { origin }),
            settings: saved,
          });
        }
        return next;
      });
    },
    [providers, origin]
  );

  return { aiConfig, applyConfigChange };
};
