import {
  SessionAskActions,
  SessionAskNote,
  SessionAskStatus,
  sessionAskErrorTone,
} from "@plannotator/ui/components/ai/session-ask-notice";
import type { SessionAskAction } from "@plannotator/ui/components/ai/session-ask-notice";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { SparklesIcon } from "@plannotator/ui/components/sparkles-icon";
import { hasNonInterruptibleSession } from "@plannotator/ui/utils/ai-provider";
import type { AIProviderOption } from "@plannotator/ui/utils/ai-provider";
import { submitHint } from "@plannotator/ui/utils/platform";
import React, {
  useRef,
  useEffect,
  useState,
  useMemo,
  useCallback,
  memo,
} from "react";

import type { AIChatEntry, PendingPermission } from "../hooks/use-ai-chat";
import { formatLineRange } from "../utils/format-line-range";
import { formatRelativeTime } from "../utils/format-relative-time";
import { renderChatMarkdown } from "../utils/render-chat-markdown";
import { AIConfigBar } from "./ai-config-bar";
import { CopyButton } from "./copy-button";
import { CountBadge } from "./count-badge";
import { FileNameChip } from "./file-name-chip";
import { PermissionCard } from "./permission-card";

interface AITabProps {
  messages: AIChatEntry[];
  isCreatingSession: boolean;
  isStreaming: boolean;
  activeFilePath?: string | undefined;
  scrollToQuestionId?: string | null | undefined;
  onScrollToLines: (
    filePath: string,
    lineStart: number,
    lineEnd: number,
    side: "old" | "new"
  ) => void;
  onAskGeneral?: ((question: string) => void) | undefined;
  /** Stop the in-flight answer. When provided, the input shows a Stop button while streaming. */
  onStop?: (() => void) | undefined;
  permissionRequests?: PendingPermission[] | undefined;
  onRespondToPermission?:
    | ((requestId: string, allow: boolean) => void)
    | undefined;
  aiProviders?: AIProviderOption[] | undefined;
  aiConfig?:
    | {
        providerId: string | null;
        model: string | null;
        reasoningEffort?: string | null;
      }
    | undefined;
  onAIConfigChange?:
    | ((config: {
        providerId?: string | null;
        model?: string | null;
        reasoningEffort?: string | null;
      }) => void)
    | undefined;
  hasAISession?: boolean | undefined;
  /** "Ask this session": the reviewer's choice on a busy answer. */
  onSessionAskAction?:
    | ((questionId: string, action: SessionAskAction) => void)
    | undefined;
  /** Optional note on how to get "Ask this session" (askSessionSetupHint). */
  askSessionSetupHint?: string | null | undefined;
}

interface FileGroup {
  filePath: string;
  messages: AIChatEntry[];
}

const getQuestionScope = (
  q: AIChatEntry["question"]
): "general" | "file" | "line" => {
  if (!q.filePath) {
    return "general";
  }
  if (q.lineStart == null) {
    return "file";
  }
  return "line";
};

export const AITab: React.FC<AITabProps> = ({
  messages,
  isCreatingSession,
  isStreaming,
  activeFilePath,
  scrollToQuestionId,
  onScrollToLines,
  onAskGeneral,
  onStop,
  permissionRequests = [],
  onRespondToPermission,
  aiProviders = [],
  aiConfig,
  onAIConfigChange,
  hasAISession = false,
  onSessionAskAction,
  askSessionSetupHint,
}) => {
  // A session that is never interrupted (T3 Code): Stop only stops listening.
  const listenOnly = hasNonInterruptibleSession(aiProviders);
  const scrollRef = useRef<HTMLDivElement>(null);
  // File chat groups default to expanded; this tracks the ones the user has
  // explicitly collapsed (inverted set), so a freshly-shown file's chat is
  // visible without a click.
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(new Set());
  const [generalInput, setGeneralInput] = useState("");
  const [highlightFilePath, setHighlightFilePath] = useState<string | null>(
    null
  );

  // Group messages by file
  const { fileGroups, generalMessages } = useMemo(() => {
    const grouped = new Map<string, AIChatEntry[]>();
    const general: AIChatEntry[] = [];

    for (const msg of messages) {
      if (msg.question.filePath) {
        const existing = grouped.get(msg.question.filePath) || [];
        existing.push(msg);
        grouped.set(msg.question.filePath, existing);
      } else {
        general.push(msg);
      }
    }

    const fileGroups: FileGroup[] = [];
    for (const [filePath, msgs] of grouped) {
      msgs.sort((a, b) => {
        const aScope = getQuestionScope(a.question);
        const bScope = getQuestionScope(b.question);
        if (aScope !== bScope) {
          return aScope === "file" ? -1 : 1;
        }
        return (a.question.lineStart ?? 0) - (b.question.lineStart ?? 0);
      });
      fileGroups.push({ filePath, messages: msgs });
    }

    return { fileGroups, generalMessages: general };
  }, [messages]);

  // Navigating to a file re-expands its group even if the user had collapsed it.
  useEffect(() => {
    if (activeFilePath) {
      setCollapsedFiles((prev) => {
        if (!prev.has(activeFilePath)) {
          return prev;
        }
        const next = new Set(prev);
        next.delete(activeFilePath);
        return next;
      });
    }
  }, [activeFilePath]);

  // Scroll to specific question and flash-highlight its file group header
  useEffect(() => {
    if (!scrollToQuestionId || !scrollRef.current) {
      return;
    }

    const msg = messages.find((m) => m.question.id === scrollToQuestionId);
    const filePath = msg?.question.filePath;

    if (filePath) {
      const header = scrollRef.current.querySelector(
        `[data-file-group="${CSS.escape(filePath)}"]`
      );
      if (header) {
        header.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      setHighlightFilePath(filePath);
      setTimeout(() => {
        setHighlightFilePath(null);
      }, 1200);
    }

    if (filePath && !collapsedFiles.has(filePath)) {
      setTimeout(() => {
        const el = scrollRef.current?.querySelector(
          `[data-question-id="${scrollToQuestionId}"]`
        );
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 300);
    }
  }, [scrollToQuestionId]);

  // Auto-scroll when new messages arrive or the latest response streams in.
  const latestMessage = messages[messages.length - 1];
  const latestResponseText = latestMessage?.response.text ?? "";
  useEffect(() => {
    if (!scrollRef.current) {
      return;
    }
    if (latestMessage) {
      const latestQA = scrollRef.current.querySelector(
        `[data-question-id="${CSS.escape(latestMessage.question.id)}"]`
      );
      latestQA?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [latestMessage?.question.id, latestResponseText, messages.length]);

  const toggleFile = (filePath: string) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) {
        next.delete(filePath);
      } else {
        next.add(filePath);
      }
      return next;
    });
  };

  const handleGeneralSubmit = () => {
    if (!generalInput.trim() || !onAskGeneral) {
      return;
    }
    onAskGeneral(generalInput.trim());
    setGeneralInput("");
  };

  // Empty state
  if (messages.length === 0 && !isCreatingSession) {
    return (
      <div className="flex h-full flex-col">
        <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
          <div className="bg-muted/50 mb-3 flex h-10 w-10 items-center justify-center rounded-full">
            <SparklesIcon className="h-5 w-5" />
          </div>
          <p className="text-xs">
            Select lines and click <strong>Ask AI</strong>, or ask a general
            question below.
          </p>
        </div>
        <AIConfigBar
          providers={aiProviders}
          selectedProviderId={aiConfig?.providerId ?? null}
          selectedModel={aiConfig?.model ?? null}
          onProviderChange={(providerId) => onAIConfigChange?.({ providerId })}
          onModelChange={(model) => onAIConfigChange?.({ model })}
          selectedReasoningEffort={aiConfig?.reasoningEffort ?? null}
          onReasoningEffortChange={(effort) =>
            onAIConfigChange?.({ reasoningEffort: effort })
          }
          hasSession={hasAISession}
          {...(askSessionSetupHint === undefined
            ? {}
            : { setupHint: askSessionSetupHint })}
        />
        {onAskGeneral && (
          <GeneralInput
            value={generalInput}
            onChange={setGeneralInput}
            onSubmit={handleGeneralSubmit}
            disabled={isStreaming}
            isStreaming={isStreaming}
            {...(onStop === undefined ? {} : { onStop })}
            observationOnly={listenOnly}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <OverlayScrollArea className="min-h-0 flex-1">
        <div ref={scrollRef} className="p-2">
          {isCreatingSession && messages.length === 0 && (
            <div className="text-muted-foreground py-4 text-center text-xs">
              <span className="ai-streaming-cursor" /> Starting AI session...
            </div>
          )}

          {/* File-grouped questions */}
          {fileGroups.map(({ filePath, messages: fileMessages }) => {
            const isExpanded = !collapsedFiles.has(filePath);
            const basename = filePath.split("/").pop() || filePath;

            return (
              <div key={filePath} className="mb-1">
                <button
                  data-file-group={filePath}
                  className={`hover:bg-muted flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors ${highlightFilePath === filePath ? "ai-file-group-highlight" : ""}`}
                  onClick={() => {
                    toggleFile(filePath);
                  }}
                >
                  <svg
                    className={`text-muted-foreground/50 h-3 w-3 flex-shrink-0 transition-transform ${isExpanded ? "rotate-90" : ""}`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M9 5l7 7-7 7"
                    />
                  </svg>
                  <span className="text-foreground truncate font-medium">
                    {basename}
                  </span>
                  <CountBadge
                    count={fileMessages.length}
                    className="text-muted-foreground/50 ml-auto flex-shrink-0"
                  />
                </button>

                {isExpanded && (
                  <div className="border-border/30 mt-1 ml-3 space-y-2 border-l pl-2">
                    {fileMessages.map(({ question, response }) => (
                      <QAPair
                        key={question.id}
                        question={question}
                        response={response}
                        canInterrupt={!listenOnly}
                        onScrollToLines={onScrollToLines}
                        onSessionAskAction={onSessionAskAction}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {/* General questions */}
          {generalMessages.length > 0 && (
            <div className="mt-2 mb-3">
              {fileGroups.length > 0 && (
                <div className="mb-1.5 flex items-center gap-2 px-2">
                  <div className="border-border/40 flex-1 border-t" />
                  <span className="text-muted-foreground/50 text-[10px] font-medium tracking-wider uppercase">
                    General
                  </span>
                  <div className="border-border/40 flex-1 border-t" />
                </div>
              )}
              <div className="space-y-2">
                {generalMessages.map(({ question, response }) => (
                  <QAPair
                    key={question.id}
                    question={question}
                    response={response}
                    canInterrupt={!listenOnly}
                    onScrollToLines={onScrollToLines}
                    onSessionAskAction={onSessionAskAction}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </OverlayScrollArea>

      {/* Pending permission requests — pinned just above the input/config bar
          so the user sees them right where they act, not buried in the scroll. */}
      {permissionRequests.filter((p) => !p.decided).length > 0 && (
        <div className="border-border/50 space-y-2 border-t p-2">
          {permissionRequests
            .filter((p) => !p.decided)
            .map((perm) => (
              <PermissionCard
                key={perm.requestId}
                requestId={perm.requestId}
                toolName={perm.toolName}
                toolInput={perm.toolInput}
                {...(perm.title === undefined ? {} : { title: perm.title })}
                {...(perm.displayName === undefined
                  ? {}
                  : { displayName: perm.displayName })}
                {...(perm.description === undefined
                  ? {}
                  : { description: perm.description })}
                onRespond={onRespondToPermission ?? (() => {})}
              />
            ))}
        </div>
      )}

      {/* Config bar */}
      <AIConfigBar
        providers={aiProviders}
        selectedProviderId={aiConfig?.providerId ?? null}
        selectedModel={aiConfig?.model ?? null}
        onProviderChange={(providerId) => onAIConfigChange?.({ providerId })}
        onModelChange={(model) => onAIConfigChange?.({ model })}
        selectedReasoningEffort={aiConfig?.reasoningEffort ?? null}
        onReasoningEffortChange={(effort) =>
          onAIConfigChange?.({ reasoningEffort: effort })
        }
        hasSession={hasAISession}
        {...(askSessionSetupHint === undefined
          ? {}
          : { setupHint: askSessionSetupHint })}
      />

      {/* General question input */}
      {onAskGeneral && (
        <GeneralInput
          value={generalInput}
          onChange={setGeneralInput}
          onSubmit={handleGeneralSubmit}
          disabled={isStreaming}
          isStreaming={isStreaming}
          {...(onStop === undefined ? {} : { onStop })}
          observationOnly={listenOnly}
        />
      )}
    </div>
  );
};

/** General question input pinned at bottom — textarea grows upward on multi-line */
const GeneralInput: React.FC<{
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  isStreaming?: boolean;
  onStop?: () => void;
  observationOnly?: boolean;
}> = ({
  value,
  onChange,
  onSubmit,
  disabled,
  isStreaming,
  onStop,
  observationOnly = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = "auto";
    // Cap at ~6 lines (6 * 16px line-height + padding)
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, []);

  useEffect(() => {
    autoResize();
  }, [value, autoResize]);

  return (
    <div className="border-border/50 border-t p-2">
      <div className="flex items-end gap-1.5">
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          placeholder="Ask about the overall changes..."
          rows={1}
          className="bg-muted text-foreground placeholder:text-muted-foreground/50 focus:ring-primary/50 flex-1 resize-none rounded-md px-2.5 py-1.5 text-xs leading-relaxed focus:ring-1 focus:outline-none"
          style={{ maxHeight: 120 }}
          disabled={disabled}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              (e.metaKey || e.ctrlKey) &&
              !e.nativeEvent.isComposing &&
              !disabled
            ) {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
        {isStreaming && onStop ? (
          <button
            onClick={onStop}
            className="text-muted-foreground hover:text-foreground hover:bg-muted mb-px flex-shrink-0 rounded-md p-1.5 transition-colors"
            title={
              observationOnly
                ? "Stop listening; the question keeps running in the session"
                : "Stop generating"
            }
            aria-label={observationOnly ? "Stop listening" : "Stop generating"}
          >
            {observationOnly && (
              <span className="mr-1 text-[10px]">Stop listening</span>
            )}
            <svg
              className="h-3.5 w-3.5"
              fill="currentColor"
              viewBox="0 0 24 24"
            >
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          </button>
        ) : (
          <button
            onClick={onSubmit}
            disabled={disabled || !value.trim()}
            className="text-muted-foreground hover:text-foreground hover:bg-muted mb-px flex-shrink-0 rounded-md p-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-30"
            title={`Send (${submitHint})`}
          >
            <svg
              className="h-3.5 w-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5"
              />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
};

/** Single Q&A pair — memoized to avoid re-parsing markdown on sibling updates */
const QAPair = memo<{
  question: AIChatEntry["question"];
  response: AIChatEntry["response"];
  onScrollToLines: AITabProps["onScrollToLines"];
  onSessionAskAction?: AITabProps["onSessionAskAction"];
  canInterrupt?: boolean;
}>(
  ({
    question,
    response,
    onScrollToLines,
    onSessionAskAction,
    canInterrupt,
  }) => {
    const scope = getQuestionScope(question);
    const renderedResponse = useMemo(
      () => (response.text ? renderChatMarkdown(response.text) : null),
      [response.text]
    );

    return (
      <div data-question-id={question.id} className="flex flex-col gap-1.5">
        {/* Question */}
        <div className="hover:bg-muted/30 rounded-lg border border-transparent p-2.5 transition-colors">
          <div className="mb-1 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              {scope === "line" &&
                question.filePath &&
                question.lineStart != null &&
                question.lineEnd != null && (
                  <button
                    className="ai-line-ref"
                    onClick={() => {
                      onScrollToLines(
                        question.filePath!,
                        question.lineStart!,
                        question.lineEnd!,
                        question.side ?? "new"
                      );
                    }}
                  >
                    {formatLineRange(question.lineStart, question.lineEnd)}
                  </button>
                )}
              {scope === "file" && question.filePath && (
                <FileNameChip path={question.filePath} />
              )}
            </div>
            <span className="text-muted-foreground/50 text-[10px]">
              {formatRelativeTime(question.createdAt)}
            </span>
          </div>
          <p className="text-foreground/80 text-xs">{question.prompt}</p>
        </div>

        {/* Response */}
        <div className="group border-border/50 bg-popover/50 hover:bg-muted/30 relative rounded-lg border p-2.5 transition-colors">
          {response.error ? (
            <>
              <p className={`text-xs ${sessionAskErrorTone(response)}`}>
                {response.error}
              </p>
              <SessionAskActions
                response={response}
                canInterrupt={canInterrupt}
                onAction={
                  onSessionAskAction
                    ? (action) => {
                        onSessionAskAction(question.id, action);
                      }
                    : undefined
                }
              />
            </>
          ) : response.text ? (
            <>
              <div className="review-comment-body text-xs">
                {renderedResponse}
                {response.isStreaming && (
                  <span className="ai-streaming-cursor ml-0.5 inline-block" />
                )}
              </div>
              {!response.isStreaming && <CopyButton text={response.text} />}
            </>
          ) : response.status ? (
            <SessionAskStatus response={response} />
          ) : response.isStreaming ? (
            <span className="text-muted-foreground text-xs">
              <span className="ai-streaming-cursor" /> Thinking...
            </span>
          ) : null}
          {!response.error && <SessionAskNote response={response} />}
        </div>
      </div>
    );
  }
);
