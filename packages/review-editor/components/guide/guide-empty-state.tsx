import { GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS } from "@plannotator/shared/guide";
import type { SavedGuideListEntry } from "@plannotator/shared/guide";
import {
  groupModelOptions,
  labelWithinGroup,
  SEARCHABLE_THRESHOLD,
} from "@plannotator/ui/components/agent-controls";
import {
  PI_THINKING,
  REVIEW_ENGINE_LABEL,
} from "@plannotator/ui/components/agents-tab";
import { ModelSourceHint } from "@plannotator/ui/components/model-source-hint";
import type { AgentLaunchParams } from "@plannotator/ui/hooks/use-agent-jobs";
// Claude/Codex options come from the same discovered catalogs AgentsTab and
// Ask AI use (useGuideLaunch → useModelCatalogs).
import {
  effortSelectOptions,
  modelSelectOptions,
} from "@plannotator/ui/hooks/use-model-catalogs";
import type { AgentCapabilities } from "@plannotator/ui/types";
import { ChevronDown, ChevronRight } from "lucide-react";
import React, { useEffect, useState } from "react";

import {
  isGuideEngine,
  useGuideLaunch,
} from "../../hooks/guide/use-guide-launch";
import { useOnChange } from "../../hooks/use-on-change";
import { readObject } from "../../utils/api-responses";
import {
  isRecord,
  readJson,
  consume,
  withCleanup,
  noop,
  runAsync,
  hasText,
} from "../../utils/values";

interface Option {
  value: string;
  label: string;
}

/** "2d ago" style age for the previous-guides rows (local convention — same
 *  shape as PRCommentsTab's formatRelativeTime, taking epoch ms instead). */
const formatSavedAge = (savedAt: number): string => {
  if (!savedAt) {
    return "";
  }
  const diff = Date.now() - savedAt;
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  if (hours < 24) {
    return `${hours}h ago`;
  }
  if (days < 30) {
    return `${days}d ago`;
  }
  return new Date(savedAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
};

/** Inline "Label: Value ▾" picker — the wireframe's compact select pill.
 *  Long catalogs (marker-engine model lists can run to hundreds) automatically
 *  gain a type-to-filter input, a wider popover, and provider group headers. */
const InlinePicker = ({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange: (v: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const current = options.find((o) => o.value === value);
  const searchable = options.length > SEARCHABLE_THRESHOLD;

  const q = query.trim().toLowerCase();
  const filtered = q
    ? options.filter(
        (o) =>
          o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)
      )
    : options;
  const grouped = groupModelOptions(filtered);

  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const select = (v: string) => {
    onChange(v);
    close();
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          if (open) {
            close();
          } else {
            setOpen(true);
          }
        }}
        className="border-border/50 bg-background hover:border-border flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors"
      >
        <span className="text-muted-foreground">{label}:</span>
        <span className="text-foreground max-w-[260px] truncate">
          {current?.label ?? value}
        </span>
        <ChevronDown
          className={`text-muted-foreground/40 transition-transform ${open ? "rotate-180" : ""}`}
          size={11}
        />
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close menu"
            className="fixed inset-0 z-10"
            onClick={close}
          />
          <div
            className={`border-border/50 bg-popover absolute top-full left-0 z-20 mt-1 rounded-lg border shadow-xl ${
              searchable ? "w-[340px]" : "min-w-[140px]"
            }`}
          >
            {searchable && (
              <div className="p-1 pb-0">
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") {
                      close();
                    }
                    if (e.key === "Enter" && filtered[0]) {
                      select(filtered[0].value);
                    }
                  }}
                  placeholder="Type to filter…"
                  className="border-border/40 bg-background text-foreground placeholder:text-muted-foreground/40 focus:border-border w-full rounded-md border px-2.5 py-1.5 text-xs outline-none"
                />
              </div>
            )}
            <div
              className={`overflow-y-auto p-1 ${searchable ? "max-h-80" : "max-h-56"}`}
            >
              {filtered.length === 0 && (
                <div className="text-muted-foreground/50 px-2.5 py-2 text-xs">
                  No matches
                </div>
              )}
              {grouped.map((group) => (
                <React.Fragment key={group.label ?? "__flat"}>
                  {hasText(group.label) && (
                    <div className="text-muted-foreground/40 px-2.5 pt-1.5 pb-0.5 font-mono text-[9px] tracking-wider uppercase">
                      {group.label}
                    </div>
                  )}
                  {group.options.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      onClick={() => {
                        select(o.value);
                      }}
                      className={`flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                        value === o.value
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {labelWithinGroup(o.label, group.label)}
                      </span>
                    </button>
                  ))}
                </React.Fragment>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

interface GuideFailure {
  jobId: string;
  engine?: string;
  error: string;
}

interface GuideEmptyStateProps {
  capabilities: AgentCapabilities | null;
  launchJob: (params: AgentLaunchParams) => Promise<unknown>;
  /** Return to the normal diff workspace (closes the takeover). */
  onBack: () => void;
  /** Set when the most recent guide job failed (or was killed) rather than
   *  never having been launched — rendered as a recovery panel above the
   *  launch controls: the failure reason, an optional "Fix output" repair
   *  launch (offered once a captured payload is confirmed via the output
   *  probe below), and an editable "Show output" disclosure for manually
   *  correcting and resubmitting that payload. */
  failure?: GuideFailure;
  /** Navigate to a guide by job id once a manually-fixed output is accepted by
   *  the server (POST /api/guide/:jobId/submit → 200). */
  onOpenFixedGuide?: (jobId: string) => void;
  /** Open a persisted guide from the previous-guides list — receives the
   *  `saved:{id}` pseudo job id understood by the guide endpoints (#1112). */
  onOpenSavedGuide?: (jobId: string) => void;
}

/**
 * Guided Review's landing page — shown when there is no completed or running
 * guide job yet. A clean, roomy, Notion-like page: heading, one paragraph, a
 * quiet "Model defaults" card with inline Engine / Model / Effort pickers
 * (the same persisted guide settings AgentsTab's launch panel edits), and a
 * primary Generate button.
 */
const isSavedGuide = (value: unknown): value is SavedGuideListEntry =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.label === "string" &&
  typeof value.title === "string" &&
  typeof value.savedAt === "number" &&
  isRecord(value.progress) &&
  typeof value.progress.total === "number" &&
  typeof value.progress.reviewed === "number" &&
  typeof value.moved === "boolean";
const putInstructions = (value: string) => {
  void fetch("/api/agents/guide-instructions", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ instructions: value }),
  }).catch(noop);
};

export const GuideEmptyState: React.FC<GuideEmptyStateProps> = ({
  capabilities,
  launchJob,
  onBack,
  failure,
  onOpenFixedGuide,
  onOpenSavedGuide,
}) => {
  // Engine/model resolution + launch-param shapes are shared with GuideView's
  // "Regenerate" hint via useGuideLaunch — this component keeps only the
  // picker UI on top of it.
  const launch = useGuideLaunch(capabilities);
  const {
    guideClaudeModel,
    guideClaudeEffort,
    guideCodexModel,
    guideCodexReasoning,
    guidePiThinking,
    setGuideEngine,
    setGuideClaudeModel,
    setGuideClaudeEffort,
    setGuideCodexModel,
    setGuideCodexReasoning,
    setGuideCursorModel,
    setGuideOpencodeModel,
    setGuidePiModel,
    setGuidePiThinking,
    setGuideCopilotModel,
  } = launch.settings;

  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  // Extra instructions (#1265): a quiet, collapsed-by-default disclosure below
  // the Model defaults card. Persisted via its own cookie (write-through on
  // every edit) so a standing team preference never needs retyping; launches
  // read the persisted value fresh (useGuideLaunch.buildParams), so this local
  // state is only the textarea's view of it.
  const [instructions, setInstructions] = useState("");
  const [showInstructions, setShowInstructions] = useState(false);
  const hasInstructions = instructions.trim().length > 0;
  // Server-stored (#1265, GET/PUT /api/agents/guide-instructions): the text
  // is consumed by the server at launch time, and a data-dir file has none
  // of a cookie's size ceiling. Saves are debounced; launches carry the LIVE
  // textarea value (explicit wins server-side), so a just-typed preference
  // can never race a pending save.
  const instructionsRef = React.useRef("");
  const instructionsSaveTimer = React.useRef<ReturnType<
    typeof setTimeout
  > | null>(null);

  useOnChange(undefined, () => {
    let cancelled = false;
    consume(
      fetch("/api/agents/guide-instructions").then(async (r) =>
        r.ok ? await readJson(r) : null
      ),
      (data) => {
        if (
          !cancelled &&
          isRecord(data) &&
          typeof data.instructions === "string"
        ) {
          setInstructions(data.instructions);
          instructionsRef.current = data.instructions;
        }
      }
    ).catch(noop);
    return () => {
      cancelled = true;
      // Flush a pending debounced save so the last keystrokes before
      // navigating away still persist for the next session.
      if (instructionsSaveTimer.current) {
        clearTimeout(instructionsSaveTimer.current);
        instructionsSaveTimer.current = null;
        putInstructions(instructionsRef.current);
      }
    };
  });
  const handleInstructionsChange = (value: string) => {
    setInstructions(value);
    instructionsRef.current = value;
    if (instructionsSaveTimer.current) {
      clearTimeout(instructionsSaveTimer.current);
    }
    instructionsSaveTimer.current = setTimeout(() => {
      instructionsSaveTimer.current = null;
      putInstructions(value);
    }, 400);
  };

  // Previous guides persisted for this repo (#1112). Null until the list
  // resolves; an empty list hides the section entirely. Standalone/demo mode
  // has no backend — the fetch failure leaves the section hidden.
  const [savedGuides, setSavedGuides] = useState<SavedGuideListEntry[] | null>(
    null
  );
  useEffect(() => {
    let alive = true;
    consume(
      fetch("/api/guides").then(async (res) =>
        res.ok ? await readJson(res) : null
      ),
      (data) => {
        if (alive && Array.isArray(data) && data.every(isSavedGuide)) {
          setSavedGuides(data);
        }
      }
    ).catch(noop);
    return () => {
      alive = false;
    };
  }, []);

  const handleDeleteSaved = async (id: string) => {
    // Optimistic removal — a failed delete just resurfaces on the next open.
    setSavedGuides((prev) => (prev ? prev.filter((g) => g.id !== id) : prev));
    try {
      await fetch(`/api/guides/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    } catch {
      // Best-effort.
    }
  };

  // Failure-recovery panel state (only relevant when `failure` is set — see
  // GuideScreen, which remounts this component fresh, keyed on jobId, for
  // each failed guide job so this state never leaks across failures).
  //
  // `capturedPayload` doubles as the probe result: null means "not yet probed,
  // or the server has nothing captured for this job" (404) — either way,
  // "Fix output" and the output editor stay hidden until it resolves to a
  // string.
  const [capturedPayload, setCapturedPayload] = useState<string | null>(null);
  const [editedPayload, setEditedPayload] = useState("");
  const [showOutput, setShowOutput] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useOnChange(failure?.jobId, () => {
    if (!failure) {
      return noop;
    }
    let alive = true;
    consume(
      fetch(`/api/guide/${encodeURIComponent(failure.jobId)}/output`),
      async (res) => {
        if (!alive || !res.ok) {
          return;
        }
        const data = await readObject(res).catch(() => null);
        if (data && typeof data.payload === "string") {
          setCapturedPayload(data.payload);
          setEditedPayload(data.payload);
        }
      }
    ).catch(() => {
      // 404/network error ⇒ no captured output to offer — leave hidden.
    });
    return () => {
      alive = false;
    };
  });

  const handleFixOutput = async () => {
    if (!failure || repairing) {
      return;
    }
    setRepairing(true);
    setLaunchError(null);
    await withCleanup(
      async () => {
        try {
          await launchJob({
            provider: "guide",
            label: "Guide Repair",
            repairOf: failure.jobId,
            ...(hasText(failure.engine) ? { engine: failure.engine } : {}),
          });
          // A successful launch lands as a new running guide job — GuideScreen's
          // existing running-job branch takes over from here automatically.
        } catch (error) {
          setLaunchError(
            error instanceof Error
              ? error.message
              : "Could not start the repair."
          );
        }
      },
      () => {
        setRepairing(false);
      }
    );
  };

  const handleSubmitFixedOutput = async () => {
    if (!failure || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    await withCleanup(
      async () => {
        try {
          const res = await fetch(
            `/api/guide/${encodeURIComponent(failure.jobId)}/submit`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ payload: editedPayload }),
            }
          );
          if (res.ok) {
            onOpenFixedGuide?.(failure.jobId);
            return;
          }
          const data = await readObject(res).catch(() => null);
          setSubmitError(
            typeof data?.error === "string"
              ? data.error
              : "Could not submit the fixed output."
          );
        } catch (error) {
          setSubmitError(
            error instanceof Error
              ? error.message
              : "Could not submit the fixed output."
          );
        }
      },
      () => {
        setSubmitting(false);
      }
    );
  };

  const {
    guideAvailable,
    availableEngines,
    engine,
    cursorOptions,
    opencodeOptions,
    piOptions,
    copilotOptions,
    effectiveCursorModel,
    effectiveOpencodeModel,
    effectivePiModel,
    effectiveCopilotModel,
  } = launch;

  const { catalogs } = launch;
  // While the engine's catalog settles, show a loading entry instead of an
  // empty picker (Generate is held until it does).
  const loadingPicker = {
    value: "",
    options: [{ value: "", label: "Loading models…" }],
    onChange: noop,
  };
  const resolveModelPicker = (): {
    value: string;
    options: Option[];
    onChange: (v: string) => void;
  } => {
    if (engine === "claude") {
      if (catalogs.claude.settled) {
        return {
          value: guideClaudeModel,
          options: modelSelectOptions(catalogs.claude.models, guideClaudeModel),
          onChange: setGuideClaudeModel,
        };
      }

      return loadingPicker;
    }

    if (engine === "codex") {
      if (catalogs.codex.settled) {
        return {
          value: guideCodexModel,
          options: modelSelectOptions(catalogs.codex.models, guideCodexModel),
          onChange: setGuideCodexModel,
        };
      }

      return loadingPicker;
    }

    if (engine === "cursor") {
      return {
        value: effectiveCursorModel,
        options: cursorOptions,
        onChange: setGuideCursorModel,
      };
    }

    if (engine === "opencode") {
      return {
        value: effectiveOpencodeModel,
        options: opencodeOptions,
        onChange: setGuideOpencodeModel,
      };
    }

    if (engine === "copilot") {
      return {
        value: effectiveCopilotModel,
        options: copilotOptions,
        onChange: setGuideCopilotModel,
      };
    }

    return {
      value: effectivePiModel,
      options: piOptions,
      onChange: setGuidePiModel,
    };
  };
  const modelPicker: {
    value: string;
    options: Option[];
    onChange: (v: string) => void;
  } = resolveModelPicker();

  const canLaunch = launch.canLaunch && !launching;

  const handleGenerate = async () => {
    if (!canLaunch) {
      return;
    }
    setLaunching(true);
    setLaunchError(null);
    // Launch-param shapes live in useGuideLaunch (shared with GuideView's
    // Regenerate hint) and mirror AgentsTab's buildGuideLaunch exactly.
    const params: AgentLaunchParams = launch.buildParams(instructions);
    await withCleanup(
      async () => {
        try {
          await launchJob(params);
        } catch (error) {
          setLaunchError(
            error instanceof Error
              ? error.message
              : "Could not start the guide."
          );
        }
      },
      () => {
        setLaunching(false);
      }
    );
  };

  const renderInlinePicker = () =>
    !guideAvailable ||
    (!launch.forkProvider && availableEngines.length === 0) ? (
      <p className="text-muted-foreground/70 mt-8 text-xs">
        Guided review needs an agent CLI (Claude, Codex, Cursor, OpenCode, Pi,
        or Copilot) available on this machine.
      </p>
    ) : (
      <>
        {launch.forkProvider ? (
          <p className="text-muted-foreground mt-6 text-xs">
            Uses a fork of your {REVIEW_ENGINE_LABEL[launch.forkProvider]}{" "}
            session with its conversation context.
          </p>
        ) : (
          <div className="border-border/50 bg-card/50 mt-6 w-fit max-w-full rounded-lg border px-4 py-3.5">
            <div className="text-muted-foreground/60 mb-2.5 font-mono text-[10px] tracking-widest uppercase">
              Model defaults
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <InlinePicker
                label="Engine"
                value={engine}
                options={availableEngines.map((e) => ({
                  value: e,
                  label: REVIEW_ENGINE_LABEL[e],
                }))}
                onChange={(v) => {
                  if (isGuideEngine(v)) {
                    setGuideEngine(v);
                  }
                }}
              />
              <InlinePicker label="Model" {...modelPicker} />
              {engine === "claude" &&
                effortSelectOptions(catalogs.claude.models, guideClaudeModel)
                  .length > 0 && (
                  <InlinePicker
                    label="Effort"
                    value={guideClaudeEffort}
                    options={effortSelectOptions(
                      catalogs.claude.models,
                      guideClaudeModel
                    )}
                    onChange={setGuideClaudeEffort}
                  />
                )}
              {engine === "codex" &&
                effortSelectOptions(catalogs.codex.models, guideCodexModel)
                  .length > 0 && (
                  <InlinePicker
                    label="Reasoning"
                    value={guideCodexReasoning}
                    options={effortSelectOptions(
                      catalogs.codex.models,
                      guideCodexModel
                    )}
                    onChange={setGuideCodexReasoning}
                  />
                )}
              {engine === "pi" && (
                <InlinePicker
                  label="Thinking"
                  value={guidePiThinking}
                  options={PI_THINKING}
                  onChange={setGuidePiThinking}
                />
              )}
            </div>
            {(engine === "claude" || engine === "codex") &&
              catalogs[engine].settled && (
                <ModelSourceHint
                  tool={engine}
                  info={catalogs[engine]}
                  className="text-muted-foreground/60 mt-2.5 text-[11px] leading-snug"
                />
              )}
            <p className="text-muted-foreground/60 mt-2.5 text-[11px] leading-snug">
              Newer models with lower effort are recommended — guides generate
              quicker.
            </p>
          </div>
        )}

        <div className="mt-3">
          <button
            type="button"
            onClick={() => {
              setShowInstructions((v) => !v);
            }}
            aria-expanded={showInstructions}
            className="text-muted-foreground/70 hover:text-foreground flex items-center gap-1 rounded-md px-1 py-1 text-[11.5px] transition-colors"
          >
            <ChevronRight
              className={`transition-transform ${showInstructions ? "rotate-90" : ""}`}
              size={12}
            />
            Custom instructions
            {hasInstructions && !showInstructions && (
              <span className="border-border/50 bg-muted/40 text-muted-foreground/60 ml-1 rounded border px-1 py-px font-mono text-[9px] tracking-wider uppercase">
                on
              </span>
            )}
          </button>
          {showInstructions && (
            <div className="mt-1.5 max-w-[560px]">
              <textarea
                value={instructions}
                onChange={(e) => {
                  handleInstructionsChange(e.target.value);
                }}
                maxLength={GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS}
                rows={3}
                spellCheck={false}
                placeholder='Standing preferences for guide generation, e.g. "prefer product vocabulary over internal codenames".'
                className="border-border/50 bg-background text-foreground placeholder:text-muted-foreground/40 focus:border-border w-full resize-y rounded-md border p-2.5 text-xs leading-relaxed outline-none"
              />
              <p className="text-muted-foreground/60 mt-1 text-[11px] leading-snug">
                Added on top of the built-in guide methodology for every guide
                you generate. Saved for next time.
              </p>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={runAsync(handleGenerate)}
            disabled={!canLaunch}
            className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-md px-4 py-2 text-[12.5px] font-semibold transition-colors active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {(() => {
              if (launching) {
                return "Starting…";
              }

              if (failure) {
                return "Regenerate guide";
              }

              return "Generate guide";
            })()}
          </button>
          <button
            type="button"
            onClick={onBack}
            className="border-border/50 text-muted-foreground hover:bg-muted/40 hover:text-foreground rounded-md border px-3 py-2 text-[12.5px] transition-colors"
          >
            Back to diff
          </button>
        </div>
        {hasText(launchError) && (
          <p className="text-destructive/80 mt-2 text-xs leading-snug">
            {launchError}
          </p>
        )}
      </>
    );
  return (
    // Full-width page: this content sits in the header zone (where the guide
    // title lands once generated) rather than a centered island.
    <div className="w-full px-10 py-8">
      <h1 className="text-foreground text-[22px] font-semibold tracking-tight">
        Start a guided review?
      </h1>
      <p className="text-muted-foreground mt-2 max-w-[72ch] text-[13px] leading-relaxed">
        Large changesets are hard to even start reading. A guide orders this one
        by importance — the core of the change first, glue and low-signal edits
        last — so you can understand it in one sitting. Each chapter tells you
        what changed, why it exists, and what it implies, right next to the
        diffs, ready to annotate.
      </p>

      {failure && (
        <div className="mt-6 max-w-[820px]">
          <div className="border-destructive/20 bg-destructive/10 text-destructive w-fit max-w-full rounded-md border px-3 py-2 text-xs leading-snug">
            {failure.error}
          </div>

          {capturedPayload !== null && (
            <div className="mt-2.5 flex items-center gap-3">
              <button
                type="button"
                onClick={runAsync(handleFixOutput)}
                disabled={repairing}
                className="border-border/50 text-foreground hover:bg-muted/40 rounded-md border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
              >
                {repairing ? "Starting repair…" : "Fix output"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowOutput((v) => !v);
                }}
                aria-expanded={showOutput}
                className="text-muted-foreground/70 hover:text-foreground flex items-center gap-1 rounded-md px-2 py-1.5 text-[11.5px] transition-colors"
              >
                <ChevronRight
                  className={`transition-transform ${showOutput ? "rotate-90" : ""}`}
                  size={12}
                />
                {showOutput ? "Hide output" : "Show output"}
              </button>
            </div>
          )}

          {showOutput && capturedPayload !== null && (
            <div className="mt-2.5 w-full">
              <textarea
                value={editedPayload}
                onChange={(e) => {
                  setEditedPayload(e.target.value);
                }}
                spellCheck={false}
                className="border-border/50 bg-background text-foreground focus:border-border h-[320px] w-full resize-none overflow-y-auto rounded-md border p-2.5 font-mono text-[11px] leading-relaxed outline-none"
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={runAsync(handleSubmitFixedOutput)}
                  disabled={submitting}
                  className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-md px-3 py-1.5 text-[11.5px] font-semibold transition-colors active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? "Submitting…" : "Submit fixed output"}
                </button>
              </div>
              {hasText(submitError) && (
                <p className="text-destructive/80 mt-1.5 text-[11px] leading-snug">
                  {submitError}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {renderInlinePicker()}

      {savedGuides && savedGuides.length > 0 && (
        <div className="mt-10 max-w-[820px]">
          <div className="text-muted-foreground/60 mb-2.5 font-mono text-[10px] tracking-widest uppercase">
            Previous guides
          </div>
          <div className="divide-border/30 border-border/50 bg-card/50 divide-y overflow-hidden rounded-lg border">
            {savedGuides.map((entry) => (
              <div
                key={entry.id}
                className="group flex items-center gap-3 px-3.5 py-2.5"
              >
                <button
                  type="button"
                  onClick={() => onOpenSavedGuide?.(`saved:${entry.id}`)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <span className="border-border/50 bg-muted/40 text-muted-foreground shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px]">
                    {entry.label}
                  </span>
                  <span className="text-foreground group-hover:text-primary min-w-0 flex-1 truncate text-[12.5px] transition-colors">
                    {entry.title}
                  </span>
                  <span className="text-muted-foreground/60 shrink-0 font-mono text-[10.5px]">
                    {formatSavedAge(entry.savedAt)}
                  </span>
                  <span className="text-muted-foreground/60 shrink-0 font-mono text-[10.5px]">
                    {entry.progress.reviewed}/{entry.progress.total}
                  </span>
                  {entry.moved && (
                    <span
                      className="shrink-0 font-mono text-[10px] text-amber-600/80 dark:text-amber-500/70"
                      title="The diff has changed since this guide was generated"
                    >
                      diff changed
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={runAsync(async () => {
                    await handleDeleteSaved(entry.id);
                  })}
                  aria-label={`Delete saved guide "${entry.title}"`}
                  className="text-muted-foreground/40 hover:text-destructive shrink-0 rounded px-1 text-sm leading-none transition-colors"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
