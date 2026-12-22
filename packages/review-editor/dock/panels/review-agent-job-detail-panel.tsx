import { isTerminalStatus } from "@plannotator/shared/agent-jobs";
import { jobMatchesReviewContext } from "@plannotator/ui/hooks/use-agent-jobs";
import { SEVERITY_STYLES } from "@plannotator/ui/types";
import type { AgentJobInfo, CodeAnnotation } from "@plannotator/ui/types";
import type { IDockviewPanelProps } from "dockview-react";
import React, { useMemo, useState, useEffect, useCallback } from "react";

import { CopyButton } from "../../components/copy-button";
import { LiveLogViewer } from "../../components/live-log-viewer";
import { ScrollFade } from "../../components/scroll-fade";
import { SelectableCard } from "../../components/selectable-card";
import { useOnChange } from "../../hooks/use-on-change";
import {
  annotationScope,
  commentCopyText,
} from "../../utils/annotation-display";
import { exportReviewFeedback } from "../../utils/export-feedback";
import { isRecord, hasNumber, textOr, hasText } from "../../utils/values";
import { useJobLogs } from "../job-logs-context";
import { useReviewState } from "../review-state-context";

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

type DetailTab = "findings" | "logs";

const SEVERITY_ORDER: Record<string, number> = {
  important: 0,
  nit: 1,
  pre_existing: 2,
};

export const ReviewAgentJobDetailPanel: React.FC<IDockviewPanelProps> = (
  props
) => {
  const rawParams: unknown = props.params;
  const panelParams = isRecord(rawParams) ? rawParams : undefined;
  const requestedId: unknown = panelParams?.jobId;
  const jobId = typeof requestedId === "string" ? requestedId : "";
  const state = useReviewState();

  const job = useMemo(
    () => state.agentJobs.find((j) => j.id === jobId) ?? null,
    [state.agentJobs, jobId]
  );

  const terminal = job ? isTerminalStatus(job.status) : false;
  const isTour = job?.provider === "tour";
  const isGuide = job?.provider === "guide";
  const [activeTab, setActiveTab] = useState<DetailTab>(
    isTour || isGuide ? "logs" : "findings"
  );

  const { fullCommand, userMessage, systemPrompt } = useMemo(() => {
    const cmd = job?.command ?? [];
    const full = cmd.join(" ");

    // Use job.prompt if available (stored explicitly for all providers),
    // fallback to parsing last command arg (legacy Codex behavior)
    const promptText = textOr(
      job?.prompt,
      cmd.length > 0 ? (cmd.at(-1) ?? "") : ""
    );
    const sep = "\n\n---\n\n";
    const i = promptText.indexOf(sep);
    return {
      fullCommand: full,
      userMessage: i === -1 ? promptText : promptText.slice(i + sep.length),
      systemPrompt: i === -1 ? "" : promptText.slice(0, i),
    };
  }, [job]);

  const [annotationSnapshot, setAnnotationSnapshot] = useState<
    Map<string, { annotation: CodeAnnotation; dismissed: boolean }>
  >(new Map());

  useOnChange(
    useMemo(
      () => [state.externalAnnotations, job],
      [state.externalAnnotations, job]
    ),
    () => {
      if (!job) {
        return;
      }
      const currentIds = new Set(
        state.externalAnnotations
          .filter((a) => a.source === job.source)
          .map((a) => a.id)
      );
      setAnnotationSnapshot((prev) => {
        const next = new Map(prev);
        for (const ann of state.externalAnnotations) {
          if (ann.source !== job.source) {
            continue;
          }
          next.set(ann.id, {
            annotation: ann,
            dismissed: false,
          });
        }
        for (const [id, entry] of next) {
          if (!entry.dismissed && !currentIds.has(id)) {
            next.set(id, { ...entry, dismissed: true });
          }
        }
        return next;
      });
    }
  );

  const displayAnnotations = useMemo(
    () =>
      [...annotationSnapshot.values()].toSorted((a, b) => {
        if (a.dismissed !== b.dismissed) {
          return a.dismissed ? 1 : -1;
        }
        // Sort by severity (important first), then file path, then line
        const sa = SEVERITY_ORDER[a.annotation.severity ?? ""] ?? 3;
        const sb = SEVERITY_ORDER[b.annotation.severity ?? ""] ?? 3;
        if (sa !== sb) {
          return sa - sb;
        }
        return (
          a.annotation.filePath.localeCompare(b.annotation.filePath) ||
          a.annotation.lineStart - b.annotation.lineStart
        );
      }),
    [annotationSnapshot]
  );

  const activeAnnotations = useMemo(
    () =>
      displayAnnotations.filter((d) => !d.dismissed).map((d) => d.annotation),
    [displayAnnotations]
  );
  const dismissedCount = useMemo(
    () => displayAnnotations.filter((d) => d.dismissed).length,
    [displayAnnotations]
  );

  const stateOnNavigateToAnnotation = state.onNavigateToAnnotation;
  const stateOpenDiffFile = state.openDiffFile;
  const handleAnnotationClick = useCallback(
    (ann: CodeAnnotation) => {
      // General comments belong to no file — nothing to open in the diff.
      if (ann.filePath) {
        stateOpenDiffFile(ann.filePath);
      }
      // Navigate (select + scroll): clicking a finding should jump the diff to it,
      // not merely toggle its highlight.
      stateOnNavigateToAnnotation(ann.id);
    },
    [stateOpenDiffFile, stateOnNavigateToAnnotation]
  );

  // Copy All uses the diff context snapshotted on the JOB at launch, not the
  // current UI state — so if the reviewer switches modes/bases after the job
  // ran, the exported markdown still describes the diff the agent actually
  // analyzed. Falls back to current UI state only if the job predates the
  // snapshotting (older jobs without diffContext).
  const copyAllText = useMemo(() => {
    if (activeAnnotations.length === 0) {
      return "";
    }
    const jobMatchesCurrent =
      !hasText(job?.prUrl) || job.prUrl === state.prMetadata?.url;
    return exportReviewFeedback(
      activeAnnotations,
      jobMatchesCurrent ? state.prMetadata : null,
      job?.diffContext ?? state.feedbackDiffContext
    );
  }, [activeAnnotations, state.prMetadata, job, state.feedbackDiffContext]);

  const { jobLogs } = useJobLogs();
  const logContent = jobLogs.get(jobId) ?? "";

  if (!job) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
        Job not found
      </div>
    );
  }

  const isCorrect = job.summary
    ? job.summary.correctness.toLowerCase().includes("correct") &&
      !job.summary.correctness.toLowerCase().includes("incorrect")
    : null;

  const renderStatusDot = () => (
    <div className="bg-background flex h-full flex-col overflow-hidden">
      {/* ── Header ── */}
      <div className="border-border/40 flex-shrink-0 border-b px-8 py-3">
        <div className="flex items-center gap-2">
          <StatusDot status={job.status} />
          <ProviderPill
            provider={job.provider}
            {...(job.engine === undefined ? {} : { engine: job.engine })}
            {...(job.model === undefined ? {} : { model: job.model })}
          />
          <span className="text-foreground truncate text-sm font-medium">
            {job.label}
          </span>
          <span className="text-muted-foreground ml-auto font-mono text-[10px]">
            {terminal && hasNumber(job.endedAt) ? (
              formatDuration(job.endedAt - job.startedAt)
            ) : (
              <ElapsedTime startedAt={job.startedAt} />
            )}
          </span>
        </div>
        {hasText(job.cwd) && (
          <p
            className="text-muted-foreground/50 mt-1 truncate font-mono text-[10px]"
            title={job.cwd}
          >
            {job.cwd}
          </p>
        )}
        {/* Inline details */}
        <div className="text-muted-foreground mt-1.5 flex items-center gap-3 text-[10px]">
          <span>Started {new Date(job.startedAt).toLocaleTimeString()}</span>
          {job.exitCode !== undefined && (
            <span>
              Exit{" "}
              <span
                className={`font-mono ${job.exitCode === 0 ? "text-success" : "text-destructive"}`}
              >
                {job.exitCode}
              </span>
            </span>
          )}
          <CopyButton text={fullCommand} variant="inline" label="Command" />
        </div>
        {hasText(job.warning) && (
          <output
            data-agent-job-warning
            className="bg-warning/10 border-warning/30 text-foreground/80 mt-2 rounded border px-3 py-2 text-xs break-words whitespace-pre-wrap"
          >
            {job.warning}
          </output>
        )}
        {/* Prompt disclosures in header */}
        {userMessage && (
          <div className="mt-3 space-y-1.5">
            <Disclosure title="Prompt" copyText={userMessage} nested>
              <pre className="text-foreground/80 max-h-48 overflow-y-auto font-mono text-xs break-words whitespace-pre-wrap">
                {userMessage}
              </pre>
            </Disclosure>
            {systemPrompt && (
              <Disclosure
                title={(() => {
                  if (isTour) {
                    return "Tour Prompt";
                  }

                  if (isGuide) {
                    return "Guide Prompt";
                  }

                  return "Review Prompt";
                })()}
                copyText={systemPrompt}
                nested
              >
                <pre className="text-foreground/80 max-h-48 overflow-y-auto font-mono text-xs break-words whitespace-pre-wrap">
                  {systemPrompt}
                </pre>
              </Disclosure>
            )}
          </div>
        )}
      </div>

      {/* ── Tabs ── */}
      <div className="border-border/40 flex flex-shrink-0 gap-0.5 border-b px-8">
        {!isTour && !isGuide && (
          <TabButton
            active={activeTab === "findings"}
            onClick={() => {
              setActiveTab("findings");
            }}
          >
            Findings
            {activeAnnotations.length > 0 && ` (${activeAnnotations.length})`}
          </TabButton>
        )}
        {(isTour || isGuide) && (
          <TabButton
            active={activeTab === "findings"}
            onClick={() => {
              setActiveTab("findings");
            }}
          >
            Status
          </TabButton>
        )}
        <TabButton
          active={activeTab === "logs"}
          onClick={() => {
            setActiveTab("logs");
          }}
        >
          Logs
          {!terminal && (
            <span className="bg-primary ml-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full" />
          )}
        </TabButton>
      </div>

      {/* ── Content ── */}
      {(() => {
        if (activeTab === "findings") {
          const renderFindings = () =>
            isGuide ? (
              /* Guide status view — no findings, just status + Open guide button */
              <ScrollFade>
                <div className="max-w-2xl space-y-4 px-8 py-3">
                  <GuideStatusCard
                    job={job}
                    terminal={terminal}
                    jobId={jobId}
                  />
                </div>
              </ScrollFade>
            ) : (
              /* Review findings view */
              <ScrollFade>
                <div className="max-w-2xl space-y-4 px-8 py-3">
                  <VerdictCard
                    summary={job.summary}
                    isCorrect={isCorrect}
                    terminal={terminal}
                  />

                  {displayAnnotations.length > 0 && (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-[10px]">
                          {activeAnnotations.length} finding
                          {activeAnnotations.length === 1 ? "" : "s"}
                          {dismissedCount > 0 &&
                            ` · ${dismissedCount} dismissed`}
                        </span>
                        {copyAllText && (
                          <CopyButton
                            text={copyAllText}
                            variant="inline"
                            label="Copy All"
                          />
                        )}
                      </div>
                      {activeAnnotations.some((a) => a.severity) && (
                        <div className="text-muted-foreground/60 flex items-center gap-3 text-[10px]">
                          <span className="flex items-center gap-1">
                            <span className="bg-destructive h-1.5 w-1.5 rounded-full" />{" "}
                            Important
                          </span>
                          <span className="flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{" "}
                            Nit
                          </span>
                          <span className="flex items-center gap-1">
                            <span className="bg-muted-foreground h-1.5 w-1.5 rounded-full" />{" "}
                            Pre-existing
                          </span>
                        </div>
                      )}
                    </>
                  )}

                  {displayAnnotations.length === 0 ? (
                    <EmptyState terminal={terminal} />
                  ) : (
                    <div className="space-y-2">
                      {displayAnnotations.map(
                        ({ annotation: ann, dismissed }) => (
                          <AnnotationRow
                            key={ann.id}
                            annotation={ann}
                            dismissed={dismissed}
                            onClick={handleAnnotationClick}
                          />
                        )
                      )}
                    </div>
                  )}
                </div>
              </ScrollFade>
            );
          return isTour ? (
            /* Tour status view — no findings, just status + Open Tour button */
            <ScrollFade>
              <div className="max-w-2xl space-y-4 px-8 py-3">
                <TourStatusCard
                  summary={job.summary}
                  terminal={terminal}
                  jobId={jobId}
                />
              </div>
            </ScrollFade>
          ) : (
            renderFindings()
          );
        }

        return (
          <div className="flex min-h-0 flex-1 flex-col px-8 py-3">
            <LiveLogViewer content={logContent} isLive={!terminal} />
            {!logContent && hasText(job.error) && terminal && (
              <div className="mt-2 flex-shrink-0">
                <pre className="text-destructive bg-destructive/5 max-h-48 overflow-y-auto rounded p-3 font-mono text-xs break-words whitespace-pre-wrap">
                  {job.error}
                </pre>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
  return renderStatusDot();
};

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

const VerdictCard = ({
  summary,
  isCorrect,
  terminal,
}: {
  summary: AgentJobInfo["summary"];
  isCorrect: boolean | null;
  terminal: boolean;
}) => {
  if (summary) {
    const verdictText = `${isCorrect === true ? "Correct" : "Incorrect"} (${Math.round(summary.confidence * 100)}% confidence)\n\n${summary.explanation}`;
    return (
      <div
        className={`rounded px-3 py-2.5 ${
          isCorrect === true ? "bg-success/5" : "bg-destructive/5"
        }`}
      >
        <div className="flex items-baseline gap-2">
          <span
            className={`text-xs font-semibold ${isCorrect === true ? "text-success" : "text-destructive"}`}
          >
            {isCorrect === true ? "Correct" : "Incorrect"}
          </span>
          <span className="text-muted-foreground text-[10px]">
            Confidence {Math.round(summary.confidence * 100)}%
          </span>
          <span className="ml-auto">
            <CopyButton text={verdictText} variant="inline" />
          </span>
        </div>
        <p className="text-foreground/80 mt-1.5 text-xs leading-relaxed">
          {summary.explanation}
        </p>
      </div>
    );
  }

  return (
    <div className="bg-muted/10 rounded px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground/50 text-[10px] font-semibold tracking-wider uppercase">
          Review Verdict
        </span>
        {!terminal && (
          <span className="text-muted-foreground/40 animate-pulse text-[10px]">
            Pending...
          </span>
        )}
      </div>
      {terminal ? (
        <p className="text-muted-foreground/50 mt-1 text-xs">
          No verdict available.
        </p>
      ) : (
        <p className="text-muted-foreground/50 mt-1 text-xs">
          Will appear when the review completes.
        </p>
      )}
    </div>
  );
};

const TourStatusCard = ({
  summary,
  terminal,
  jobId,
}: {
  summary: AgentJobInfo["summary"];
  terminal: boolean;
  jobId: string;
}) => {
  const state = useReviewState();

  if (summary) {
    return (
      <div className="space-y-3">
        <div className="bg-success/5 rounded px-3 py-2.5">
          <div className="flex items-baseline gap-2">
            <span className="text-success text-xs font-semibold">
              Tour Generated
            </span>
          </div>
          <p className="text-foreground/80 mt-1.5 text-xs leading-relaxed">
            {summary.explanation}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            state.openTourPanel(jobId);
          }}
          className="bg-primary text-primary-foreground hover:bg-primary/90 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-medium transition-colors active:scale-[0.98]"
        >
          Open Tour
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path
              d="M3 7h8M8 3.5L11 7l-3 3.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    );
  }

  return (
    <div className="bg-muted/10 rounded px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground/50 text-[10px] font-semibold tracking-wider uppercase">
          Tour Status
        </span>
        {!terminal && (
          <span className="text-muted-foreground/40 animate-pulse text-[10px]">
            Generating...
          </span>
        )}
      </div>
      {terminal ? (
        <p className="text-muted-foreground/50 mt-1 text-xs">
          Tour generation failed.
        </p>
      ) : (
        <p className="text-muted-foreground/50 mt-1 text-xs">
          The tour will be ready when the agent finishes.
        </p>
      )}
    </div>
  );
};

const GuideStatusCard = ({
  job,
  terminal,
  jobId,
}: {
  job: AgentJobInfo;
  terminal: boolean;
  jobId: string;
}) => {
  const state = useReviewState();
  const { summary } = job;
  // Opening only sets activeGuideJobId/guideOpen — it does NOT switch PRs or
  // worktrees — so a guide from another review context can't meaningfully
  // open from here.
  const inContext = jobMatchesReviewContext(
    job,
    state.prMetadata?.url,
    state.currentWorktreePath ?? null
  );

  if (summary) {
    return (
      <div className="space-y-3">
        <div className="bg-success/5 rounded px-3 py-2.5">
          <div className="flex items-baseline gap-2">
            <span className="text-success text-xs font-semibold">
              {summary.correctness} · {summary.explanation}
            </span>
          </div>
        </div>
        {inContext ? (
          <button
            type="button"
            onClick={() => state.openGuide?.(jobId)}
            className="bg-primary text-primary-foreground hover:bg-primary/90 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-medium transition-colors active:scale-[0.98]"
          >
            Open guide
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path
                d="M3 7h8M8 3.5L11 7l-3 3.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ) : (
          <p className="text-muted-foreground/60 text-[11px] leading-snug">
            {hasText(job.prUrl)
              ? "This guide belongs to a different PR — switch to it to open the guide."
              : "This guide belongs to the local diff — leave PR mode to open it."}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="bg-muted/10 rounded px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground/50 text-[10px] font-semibold tracking-wider uppercase">
          Guide Status
        </span>
        {!terminal && (
          <span className="text-muted-foreground/40 animate-pulse text-[10px]">
            Generating...
          </span>
        )}
      </div>
      {terminal ? (
        <>
          <p className="text-muted-foreground/50 mt-1 text-xs">
            {textOr(job.error, "Guide generation failed.")}
          </p>
          <p className="text-muted-foreground/40 mt-1 text-[11px]">
            Open the Guide screen for recovery options — it can fix the captured
            output or run a fresh attempt.
          </p>
        </>
      ) : (
        <p className="text-muted-foreground/50 mt-1 text-xs">
          The guide will be ready when the agent finishes.
        </p>
      )}
    </div>
  );
};

const StatusDot = ({ status }: { status: AgentJobInfo["status"] }) => {
  if (status === "starting" || status === "running") {
    return (
      <span className="relative flex h-2 w-2 flex-shrink-0">
        <span className="bg-primary absolute inline-flex h-full w-full animate-ping rounded-full opacity-40" />
        <span className="bg-primary relative inline-flex h-2 w-2 rounded-full" />
      </span>
    );
  }
  const c: Record<string, string> = {
    done: "bg-success",
    failed: "bg-destructive",
    killed: "bg-muted-foreground",
  };
  return (
    <span
      className={`inline-flex h-2 w-2 flex-shrink-0 rounded-full ${c[status] ?? c.killed}`}
    />
  );
};

const ProviderPill = ({
  provider,
  engine,
  model,
}: {
  provider: string;
  engine?: string;
  model?: string;
}) => {
  let label: string;
  if (provider === "tour") {
    const engineLabel = engine === "codex" ? "Codex" : "Claude";
    label =
      hasText(model) && engine !== "codex"
        ? `Tour · ${engineLabel} ${model.charAt(0).toUpperCase() + model.slice(1)}`
        : `Tour · ${engineLabel}`;
  } else if (provider === "guide") {
    // Guide's engine union is wider than Tour's (marker engines included) —
    // only show the model for Claude, mirroring Tour's own "skip it for
    // engines with verbose/technical model ids" convention.
    const resolveEngineLabel = () => {
      if (engine === "codex") {
        return "Codex";
      }

      if (engine === "cursor") {
        return "Cursor";
      }

      if (engine === "opencode") {
        return "OpenCode";
      }

      if (engine === "pi") {
        return "Pi";
      }

      if (engine === "copilot") {
        return "Copilot";
      }

      return "Claude";
    };
    const engineLabel = resolveEngineLabel();
    label =
      hasText(model) && engine === "claude"
        ? `Guide · ${engineLabel} ${model.charAt(0).toUpperCase() + model.slice(1)}`
        : `Guide · ${engineLabel}`;
  } else {
    label = (() => {
      if (provider === "claude") {
        return "Claude";
      }

      if (provider === "codex") {
        return "Codex";
      }

      if (provider === "cursor") {
        return "Cursor";
      }

      if (provider === "opencode") {
        return "OpenCode";
      }

      if (provider === "pi") {
        return "Pi";
      }

      if (provider === "copilot") {
        return "Copilot";
      }

      return "Shell";
    })();
  }
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wider uppercase ${
        provider === "tour" || provider === "guide"
          ? "bg-accent/10 text-accent"
          : "bg-muted text-muted-foreground"
      }`}
    >
      {label}
    </span>
  );
};

const TabButton = ({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`-mb-px flex items-center gap-1 border-b-2 px-3 py-2 text-xs font-medium transition-all duration-150 ${
      active
        ? "border-primary text-foreground"
        : "text-muted-foreground hover:text-foreground border-transparent"
    }`}
  >
    {children}
  </button>
);

const Disclosure = ({
  title,
  copyText,
  nested,
  children,
}: {
  title: string;
  copyText?: string;
  nested?: boolean;
  children: React.ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <div className={nested === true ? "" : "mt-2 pt-4"}>
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => {
            setOpen(!open);
          }}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-[10px] transition-colors duration-150"
        >
          <svg
            className={`h-2.5 w-2.5 transition-transform duration-150 ${open ? "rotate-90" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 5l7 7-7 7"
            />
          </svg>
          <span className="font-medium tracking-wider uppercase">{title}</span>
        </button>
        {open && hasText(copyText) && (
          <CopyButton text={copyText} variant="inline" />
        )}
      </div>
      {open && <div className="mt-2 ml-4">{children}</div>}
    </div>
  );
};

const AnnotationRow = ({
  annotation: ann,
  dismissed,
  onClick,
}: {
  annotation: CodeAnnotation;
  dismissed: boolean;
  onClick: (ann: CodeAnnotation) => void;
}) => {
  const scope = annotationScope(ann);
  const copyText = hasText(ann.text) ? commentCopyText(ann, scope) : "";
  const severity = ann.severity ? SEVERITY_STYLES[ann.severity] : null;
  return (
    <SelectableCard
      actionLabel="Select finding"
      className={`group/finding bg-card w-full rounded border px-3 py-2.5 text-left shadow-[0_1px_3px_rgba(0,0,0,0.06)] transition-all duration-150 ${
        dismissed
          ? "border-border/20 cursor-default opacity-30"
          : "border-border/40 cursor-pointer hover:shadow-[0_2px_6px_rgba(0,0,0,0.08)]"
      }`}
      onClick={() => {
        if (!dismissed) {
          onClick(ann);
        }
      }}
    >
      <div className="flex items-center gap-2 text-[10px]">
        {severity && (
          <span
            className={`h-2 w-2 flex-shrink-0 rounded-full ${severity.dot}`}
            title={severity.label}
          />
        )}
        {scope === "general" ? (
          <span
            className={`flex-shrink-0 font-mono tracking-wider uppercase ${dismissed ? "text-muted-foreground line-through" : "text-primary"}`}
          >
            general
          </span>
        ) : (
          <>
            <span
              className={`truncate font-mono ${dismissed ? "text-muted-foreground line-through" : "text-primary"}`}
            >
              {ann.filePath}
            </span>
            {scope === "file" ? (
              <span className="text-muted-foreground flex-shrink-0 tracking-wider uppercase">
                file
              </span>
            ) : (
              <span className="text-muted-foreground flex-shrink-0">
                L{ann.lineStart}
                {ann.lineEnd === ann.lineStart ? "" : `–${ann.lineEnd}`}
              </span>
            )}
          </>
        )}
        {hasText(ann.reviewProfileLabel) && (
          <span className="bg-accent/10 text-accent/90 flex-shrink-0 rounded px-1.5 py-0.5 text-[9px] tracking-wider uppercase">
            {ann.reviewProfileLabel}
          </span>
        )}
        {dismissed && (
          <span className="bg-muted text-muted-foreground/60 rounded px-1 py-0.5 text-[10px] tracking-wider uppercase">
            dismissed
          </span>
        )}
        {!dismissed && copyText && (
          <span
            role="presentation"
            className="ml-auto opacity-0 transition-opacity group-hover/finding:opacity-100"
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <CopyButton text={copyText} variant="inline" />
          </span>
        )}
      </div>
      {hasText(ann.text) && (
        <p
          className={`mt-1 text-xs leading-relaxed [overflow-wrap:anywhere] break-words ${dismissed ? "text-muted-foreground/40" : "text-foreground/80"}`}
        >
          {ann.text}
        </p>
      )}
      {hasText(ann.reasoning) && (
        <p className="text-muted-foreground/60 mt-1.5 text-[11px] leading-relaxed [overflow-wrap:anywhere] break-words">
          {ann.reasoning}
        </p>
      )}
    </SelectableCard>
  );
};

const EmptyState = ({ terminal }: { terminal: boolean }) => (
  <div className="py-8 text-center">
    <p className="text-muted-foreground text-xs">
      {terminal
        ? "No findings were produced."
        : "Findings will appear as the agent works."}
    </p>
  </div>
);

const ElapsedTime = ({ startedAt }: { startedAt: number }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return <>{formatDuration(now - startedAt)}</>;
};

const formatDuration = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  if (s < 60) {
    return `${s}s`;
  }
  return `${Math.floor(s / 60)}m ${s % 60}s`;
};
