import { AskSessionSetupHint } from "@plannotator/ui/components/ai/ask-session-setup-hint";
import {
  ModelSourceHint,
  modelSourceToolForProvider,
} from "@plannotator/ui/components/model-source-hint";
import { getProviderMeta } from "@plannotator/ui/components/provider-icons";
import { findSessionBridge } from "@plannotator/ui/utils/ai-provider";
import type { AIProviderOption } from "@plannotator/ui/utils/ai-provider";
import type React from "react";
import { useState, useEffect, useRef } from "react";

import { noop, requireInstance, hasText } from "../utils/values";

interface AIConfigBarProps {
  providers: AIProviderOption[];
  selectedProviderId: string | null;
  selectedModel: string | null;
  selectedReasoningEffort: string | null;
  onProviderChange: (providerId: string) => void;
  onModelChange: (model: string) => void;
  onReasoningEffortChange: (effort: string | null) => void;
  hasSession: boolean;
  /** Optional muted line on how to get "Ask this session" (askSessionSetupHint). */
  setupHint?: string | null;
}

export const AIConfigBar: React.FC<AIConfigBarProps> = ({
  providers: offeredProviders,
  selectedProviderId,
  selectedModel,
  selectedReasoningEffort,
  onProviderChange,
  onModelChange,
  onReasoningEffortChange,
  hasSession,
  setupHint,
}) => {
  // "Ask this session": the session that opened Plannotator is the only thing
  // Ask AI talks to, so the bar shows just its label (one provider, no models).
  const sessionBridge = findSessionBridge(offeredProviders);
  const providers = sessionBridge ? [sessionBridge] : offeredProviders;
  const [showSessionNote, setShowSessionNote] = useState(false);
  const [openMenu, setOpenMenu] = useState<
    "provider" | "model" | "effort" | null
  >(null);
  const [modelSearch, setModelSearch] = useState("");
  const barRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Flash "New chat session" briefly when config changes while a session exists
  useEffect(() => {
    if (showSessionNote) {
      const t = setTimeout(() => {
        setShowSessionNote(false);
      }, 2000);
      return () => {
        clearTimeout(t);
      };
    }

    return noop;
  }, [showSessionNote]);

  // Close menu on click outside
  useEffect(() => {
    if (!openMenu) {
      return noop;
    }
    const handler = (e: MouseEvent) => {
      if (
        barRef.current &&
        !barRef.current.contains(requireInstance(e.target, Node))
      ) {
        setOpenMenu(null);
        setModelSearch("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => {
      document.removeEventListener("mousedown", handler);
    };
  }, [openMenu]);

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

  const currentProvider =
    sessionBridge ??
    providers.find((p) => p.id === selectedProviderId) ??
    providers[0];
  if (!currentProvider) {
    return null;
  }
  const effectiveProviderId = currentProvider.id;

  const meta = getProviderMeta(currentProvider.name, currentProvider.label);
  const Icon = meta.icon;
  const models = currentProvider.models ?? [];
  const defaultModel = models.find((m) => m.default === true) ?? models[0];
  const effectiveModel = selectedModel ?? defaultModel?.id;
  const currentModel =
    models.find((m) => m.id === effectiveModel) ?? defaultModel;
  const currentModelLabel = currentModel?.label;
  const reasoningEfforts = currentModel?.reasoningEfforts ?? [];
  // With nothing picked the bar shows the model's own default effort, or
  // "Auto" when the provider reports none (Pi: its default level is the user's
  // own setting) — never the first listed level, which nothing would send.
  const defaultEffort = currentModel?.defaultReasoningEffort;
  const activeEffort = selectedReasoningEffort ?? defaultEffort ?? "";

  const handleProviderSelect = (id: string) => {
    if (hasSession) {
      setShowSessionNote(true);
    }
    onProviderChange(id);
    setOpenMenu(null);
  };

  const handleModelSelect = (id: string) => {
    if (hasSession) {
      setShowSessionNote(true);
    }
    onModelChange(id);
    setOpenMenu(null);
    setModelSearch("");
  };

  const handleEffortSelect = (id: string | null) => {
    if (hasSession) {
      setShowSessionNote(true);
    }
    onReasoningEffortChange(id);
    setOpenMenu(null);
  };

  const chevron = (
    <svg
      className="text-muted-foreground/40 h-2.5 w-2.5"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2.5}
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  );

  const renderIcon = () => (
    <div
      ref={barRef}
      className="border-border/50 text-muted-foreground relative flex items-center gap-1.5 border-t px-2 py-1.5 text-[11px]"
    >
      {/* Provider selector */}
      {providers.length > 1 ? (
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setOpenMenu(openMenu === "provider" ? null : "provider");
            }}
            className="hover:bg-muted/50 -mx-1 flex items-center gap-1.5 rounded px-1 py-0.5 transition-colors"
          >
            <Icon className="h-3.5 w-3.5 flex-shrink-0" />
            <span>{meta.label}</span>
            {chevron}
          </button>

          {openMenu === "provider" && (
            <div className="ai-config-menu">
              {providers.map((p) => {
                const m = getProviderMeta(p.name, p.label);
                const ProvIcon = m.icon;
                const isActive = p.id === effectiveProviderId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      handleProviderSelect(p.id);
                    }}
                    className={`ai-config-menu-item ${isActive ? "ai-config-menu-item-active" : ""}`}
                  >
                    <ProvIcon className="h-3.5 w-3.5 flex-shrink-0" />
                    <span>{m.label}</span>
                    {isActive && (
                      <svg
                        className="text-primary ml-auto h-3 w-3"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2.5}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M5 13l4 4L19 7"
                        />
                      </svg>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <span className="flex items-center gap-1.5">
          <Icon className="h-3.5 w-3.5 flex-shrink-0" />
          <span>{meta.label}</span>
        </span>
      )}

      {/* Model selector */}
      {(() => {
        if (models.length > 1) {
          return (
            <>
              <span className="text-border/60">·</span>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(openMenu === "model" ? null : "model");
                  }}
                  className="hover:bg-muted/50 -mx-1 flex items-center gap-1 rounded px-1 py-0.5 transition-colors"
                >
                  <span>{currentModelLabel}</span>
                  {chevron}
                </button>

                {openMenu === "model" && (
                  <div className="ai-config-menu">
                    {models.length > 8 && (
                      <div className="ai-config-menu-search">
                        <input
                          ref={searchInputRef}
                          type="text"
                          placeholder="Filter models…"
                          value={modelSearch}
                          onChange={(e) => {
                            setModelSearch(e.target.value);
                          }}
                          autoFocus
                        />
                      </div>
                    )}
                    <div
                      className={
                        models.length > 8 ? "ai-config-menu-scroll" : ""
                      }
                    >
                      {models
                        .filter(
                          (m) =>
                            !modelSearch ||
                            m.label
                              .toLowerCase()
                              .includes(modelSearch.toLowerCase())
                        )
                        .map((m) => {
                          const isActive = m.id === effectiveModel;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                handleModelSelect(m.id);
                              }}
                              className={`ai-config-menu-item ${isActive ? "ai-config-menu-item-active" : ""}`}
                            >
                              <span>{m.label}</span>
                              {isActive && (
                                <svg
                                  className="text-primary ml-auto h-3 w-3"
                                  fill="none"
                                  viewBox="0 0 24 24"
                                  stroke="currentColor"
                                  strokeWidth={2.5}
                                >
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M5 13l4 4L19 7"
                                  />
                                </svg>
                              )}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            </>
          );
        }

        if (hasText(currentModelLabel)) {
          return (
            <>
              <span className="text-border/60">·</span>
              <span>{currentModelLabel}</span>
            </>
          );
        }

        return null;
      })()}

      {/* Reasoning effort — shown when the selected model reports supported efforts */}
      {reasoningEfforts.length > 0 && (
        <>
          <span className="text-border/60">·</span>
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setOpenMenu(openMenu === "effort" ? null : "effort");
              }}
              className="hover:bg-muted/50 -mx-1 flex items-center gap-1 rounded px-1 py-0.5 transition-colors"
              title="Reasoning effort"
            >
              <span>
                {reasoningEfforts.find((e) => e.id === activeEffort)?.label ??
                  "Auto"}
              </span>
              {chevron}
            </button>

            {openMenu === "effort" && (
              <div className="ai-config-menu">
                {!hasText(defaultEffort) && (
                  <button
                    type="button"
                    onClick={() => {
                      handleEffortSelect(null);
                    }}
                    className={`ai-config-menu-item ${activeEffort === "" ? "ai-config-menu-item-active" : ""}`}
                  >
                    <span>Auto</span>
                    {activeEffort === "" && (
                      <svg
                        className="text-primary ml-auto h-3 w-3"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2.5}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M5 13l4 4L19 7"
                        />
                      </svg>
                    )}
                  </button>
                )}
                {reasoningEfforts.map((e) => {
                  const isActive = e.id === activeEffort;
                  return (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => {
                        handleEffortSelect(e.id);
                      }}
                      className={`ai-config-menu-item ${isActive ? "ai-config-menu-item-active" : ""}`}
                    >
                      <span>{e.label}</span>
                      {isActive && (
                        <svg
                          className="text-primary ml-auto h-3 w-3"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={2.5}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M5 13l4 4L19 7"
                          />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* Spacer */}
      <div className="flex-1" />

      {/* Session reset note */}
      {showSessionNote && (
        <span className="animate-pulse text-[10px] text-amber-500">
          New chat session
        </span>
      )}
    </div>
  );
  return (
    <>
      {renderIcon()}
      <ModelSourceHint
        tool={modelSourceToolForProvider(currentProvider.name)}
        info={currentProvider}
        className="text-muted-foreground/50 -mt-1 px-2 pb-1.5 text-[10px]"
      />
      <AskSessionSetupHint text={setupHint} />
    </>
  );
};
