import type { Origin } from "@plannotator/core/agents";
import type React from "react";
import { useState } from "react";

import {
  findSessionBridge,
  getAIProviderSettings,
  resolveAIProviderSelection,
  saveAIProviderSelection,
  savePreferredModel,
} from "../utils/ai-provider";
import type { AIProviderOption } from "../utils/ai-provider";
import {
  ModelSourceHint,
  modelSourceToolForProvider,
} from "./model-source-hint";
import { getProviderMeta } from "./provider-icons";

interface AIProvider extends AIProviderOption {
  capabilities: Record<string, boolean>;
}

interface AISettingsTabProps {
  providers: AIProvider[];
  selectedProviderId: string | null;
  origin?: Origin | null | undefined;
  onProviderChange: (providerId: string | null) => void;
}

export const AISettingsTab: React.FC<AISettingsTabProps> = ({
  providers,
  selectedProviderId,
  origin,
  onProviderChange,
}) => {
  const settings = getAIProviderSettings();
  const originDefault = resolveAIProviderSelection({
    providers,
    origin,
    settings,
  }).providerId;
  const effectiveSelection =
    selectedProviderId ?? originDefault ?? providers[0]?.id ?? null;
  const [preferredModels, setPreferredModels] = useState<
    Record<string, string>
  >(() => getAIProviderSettings().preferredModels);

  const handleSelectProvider = (providerId: string) => {
    onProviderChange(providerId);
    // Persist only the provider choice. Writing the resolved model here would
    // clobber a saved preference the currently-advertised model list doesn't
    // include (e.g. before deferred Codex discovery has run) with the static
    // fallback id — the saved model only changes when the user picks one.
    saveAIProviderSelection({ providerId, model: null, origin });
  };

  const handleModelChange = (providerId: string, modelId: string) => {
    savePreferredModel(providerId, modelId);
    setPreferredModels((prev) => ({ ...prev, [providerId]: modelId }));
  };

  if (providers.length === 0) {
    return (
      <>
        <div>
          <div className="text-sm font-medium">AI Provider</div>
        </div>
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-600 dark:text-amber-400">
          <svg
            className="mt-0.5 h-4 w-4 flex-shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
          <span>
            No AI providers detected. Install the <strong>claude</strong> or{" "}
            <strong>codex</strong> CLI and make sure you&apos;re authenticated.{" "}
            <a
              href="https://plannotator.ai/docs/guides/ai-features/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-amber-700 dark:hover:text-amber-300"
            >
              Setup guide
            </a>
          </span>
        </div>
      </>
    );
  }

  // "Ask this session": the session that opened Plannotator answers Ask AI and
  // nothing else is offered. Nothing here writes a preference, so a saved
  // provider still applies to sessions that have no attached session.
  const sessionBridge = findSessionBridge(providers);
  if (sessionBridge) {
    const meta = getProviderMeta(sessionBridge.name, sessionBridge.label);
    const Icon = meta.icon;
    return (
      <>
        <div>
          <div className="text-sm font-medium">AI Provider</div>
          <div className="text-muted-foreground text-xs">
            Ask AI is answered by the agent session that opened Plannotator.
          </div>
        </div>
        <div
          className="border-primary bg-primary/5 flex items-center gap-3 rounded-lg border p-3"
          data-ai-settings-session-bridge
        >
          <div className="bg-muted text-muted-foreground flex h-6 w-6 items-center justify-center rounded-md">
            <Icon className="h-4 w-4" />
          </div>
          <div className="text-sm font-medium">{meta.label}</div>
        </div>
        <div className="text-muted-foreground/70 text-[10px]">
          Your provider choice applies when Plannotator is opened without an
          attached session.
        </div>
      </>
    );
  }

  return (
    <>
      <div>
        <div className="text-sm font-medium">AI Provider</div>
        <div className="text-muted-foreground text-xs">
          Choose which AI provider and model to use for inline chat
        </div>
      </div>

      <div className="space-y-2">
        {providers.map((p) => {
          const meta = getProviderMeta(p.name, p.label);
          const Icon = meta.icon;
          const isSelected = effectiveSelection === p.id;
          const models = p.models ?? [];
          const defaultModel =
            models.find((m) => Boolean(m.default)) ?? models[0];
          const selectedModel =
            preferredModels[p.id] ?? defaultModel?.id ?? null;

          return (
            <div key={p.id}>
              <button
                type="button"
                onClick={() => {
                  handleSelectProvider(p.id);
                }}
                className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
                  isSelected
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-muted-foreground/30 hover:bg-muted/50"
                } ${models.length > 1 && isSelected ? "rounded-b-none border-b-0" : ""}`}
              >
                <div className="bg-muted text-muted-foreground flex h-6 w-6 items-center justify-center rounded-md">
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{meta.label}</div>
                </div>
                {isSelected && (
                  <svg
                    className="text-primary h-4 w-4 flex-shrink-0"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                )}
              </button>

              {/* Model selector — shown for selected provider when models available */}
              {isSelected && models.length > 1 && (
                <div className="border-primary bg-primary/5 rounded-b-lg border border-t-0 px-3 pt-1 pb-3">
                  <label className="flex items-center gap-2">
                    <span className="text-muted-foreground text-[11px]">
                      Model
                    </span>
                    <select
                      value={selectedModel ?? ""}
                      onChange={(e) => {
                        handleModelChange(p.id, e.target.value);
                      }}
                      className="bg-muted focus:ring-primary/50 flex-1 cursor-pointer rounded px-2 py-1 text-xs focus:ring-1 focus:outline-none"
                    >
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ModelSourceHint
                    tool={modelSourceToolForProvider(p.name)}
                    info={p}
                    className="text-muted-foreground/60 mt-1.5 text-[10px]"
                  />
                </div>
              )}

              {/* Show current model as muted text for unselected providers */}
              {!isSelected && models.length > 0 && (
                <div className="-mt-0.5 px-3">
                  <span className="text-muted-foreground/50 text-[10px]">
                    {models.find(
                      (m) =>
                        m.id === (preferredModels[p.id] ?? defaultModel?.id)
                    )?.label ?? defaultModel?.label}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="text-muted-foreground/70 text-[10px]">
        Providers are detected from installed CLI tools. No API keys are managed
        by Plannotator — you must be authenticated with each CLI independently.{" "}
        <a
          href="https://plannotator.ai/docs/guides/ai-features/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:underline"
        >
          Learn more about AI providers
        </a>
      </div>
    </>
  );
};
