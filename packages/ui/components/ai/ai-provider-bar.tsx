import React from "react";

import { findSessionBridge } from "../../utils/ai-provider";
import type { AIProviderOption } from "../../utils/ai-provider";
import {
  ModelSourceHint,
  modelSourceToolForProvider,
} from "../model-source-hint";
import { getProviderMeta } from "../provider-icons";
import { AskSessionSetupHint } from "./ask-session-setup-hint";

interface AIProviderBarProps {
  providers: AIProviderOption[];
  selectedProviderId: string | null;
  selectedModel: string | null;
  selectedReasoningEffort?: string | null | undefined;
  onProviderChange: (providerId: string) => void;
  onModelChange: (model: string) => void;
  onReasoningEffortChange?: ((effort: string | null) => void) | undefined;
  /**
   * Optional muted line under the bar saying how to get "Ask this session"
   * (see askSessionSetupHint). Absent: the bar renders exactly as before.
   */
  setupHint?: string | null | undefined;
}

export const AIProviderBar: React.FC<AIProviderBarProps> = ({
  providers,
  selectedProviderId,
  selectedModel,
  selectedReasoningEffort,
  onProviderChange,
  onModelChange,
  onReasoningEffortChange,
  setupHint,
}) => {
  if (providers.length === 0) {
    return (
      <>
        <div className="border-border/50 text-muted-foreground/50 border-t px-2 py-1.5 text-[11px]">
          No AI providers available
        </div>
        <AskSessionSetupHint text={setupHint} />
      </>
    );
  }

  // "Ask this session": the session that opened Plannotator is the only thing
  // Ask AI talks to, so there is no provider or model to choose. Show its label.
  const sessionBridge = findSessionBridge(providers);
  if (sessionBridge) {
    const bridgeMeta = getProviderMeta(sessionBridge.name, sessionBridge.label);
    const BridgeIcon = bridgeMeta.icon;
    return (
      <div
        className="border-border/50 text-muted-foreground flex items-center gap-1.5 border-t px-2 py-1.5 text-[11px]"
        data-ai-provider-session-bridge
      >
        <BridgeIcon className="h-3.5 w-3.5 flex-shrink-0" />
        <span className="text-foreground min-w-0 truncate">
          {bridgeMeta.label}
        </span>
      </div>
    );
  }

  const resolveSelection = () => {
    const currentProvider =
      providers.find((p) => p.id === selectedProviderId) ?? providers[0];
    const effectiveProviderId = currentProvider?.id ?? "";
    const models = currentProvider?.models ?? [];
    const defaultModel = models.find((m) => Boolean(m.default)) ?? models[0];
    const effectiveModel = selectedModel ?? defaultModel?.id ?? "";
    const currentModel =
      models.find((m) => m.id === effectiveModel) ?? defaultModel;
    const reasoningEfforts = currentModel?.reasoningEfforts ?? [];
    const meta = getProviderMeta(
      currentProvider?.name ?? "AI",
      currentProvider?.label
    );
    return {
      currentProvider,
      effectiveProviderId,
      models,
      effectiveModel,
      currentModel,
      reasoningEfforts,
      meta,
    };
  };
  const {
    currentProvider,
    effectiveProviderId,
    models,
    effectiveModel,
    reasoningEfforts,
    meta,
  } = resolveSelection();
  const Icon = meta.icon;
  // Show only when the selected model actually reports reasoning efforts.
  const showReasoningEffort =
    !!onReasoningEffortChange && reasoningEfforts.length > 0;

  return (
    <>
      <div className="border-border/50 text-muted-foreground flex items-center gap-1.5 border-t px-2 py-1.5 text-[11px]">
        <Icon className="h-3.5 w-3.5 flex-shrink-0" />
        <select
          value={effectiveProviderId ?? ""}
          onChange={(event) => {
            onProviderChange(event.target.value);
          }}
          className="text-foreground [&>option]:bg-card [&>option]:text-foreground max-w-[8rem] min-w-0 bg-transparent text-[11px] focus:outline-none"
          aria-label="AI provider"
        >
          {providers.map((provider) => {
            const providerMeta = getProviderMeta(provider.name, provider.label);
            return (
              <option key={provider.id} value={provider.id}>
                {providerMeta.label}
              </option>
            );
          })}
        </select>

        {models.length > 0 && (
          <select
            value={effectiveModel}
            onChange={(event) => {
              onModelChange(event.target.value);
            }}
            className="text-foreground [&>option]:bg-card [&>option]:text-foreground min-w-0 flex-1 bg-transparent text-[11px] focus:outline-none"
            aria-label="AI model"
          >
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}
              </option>
            ))}
          </select>
        )}

        {showReasoningEffort && (
          <select
            value={selectedReasoningEffort ?? ""}
            onChange={(event) => {
              onReasoningEffortChange?.(event.target.value || null);
            }}
            className="text-foreground [&>option]:bg-card [&>option]:text-foreground w-16 bg-transparent text-[11px] focus:outline-none"
            aria-label="Reasoning effort"
          >
            <option value="">Auto</option>
            {reasoningEfforts.map((effort) => (
              <option key={effort.id} value={effort.id}>
                {effort.label}
              </option>
            ))}
          </select>
        )}
      </div>
      <ModelSourceHint
        tool={modelSourceToolForProvider(currentProvider?.name)}
        info={currentProvider}
        className="text-muted-foreground/50 -mt-1 px-2 pb-1.5 text-[10px]"
      />
      <AskSessionSetupHint text={setupHint} />
    </>
  );
};
