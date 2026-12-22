import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { AIChatEntry, PendingPermission } from "../../hooks/use-ai-chat";
import {
  formatRelativeTime,
  renderChatMarkdown,
} from "../../utils/ai-chat-format";
import { hasNonInterruptibleSession } from "../../utils/ai-provider";
import type { AIProviderOption } from "../../utils/ai-provider";
import { submitHint } from "../../utils/platform";
import { isPresent, hasText, nonEmpty } from "../../utils/values";
import { OverlayScrollArea } from "../overlay-scroll-area";
import { SparklesIcon } from "../sparkles-icon";
import { AIProviderBar } from "./ai-provider-bar";
import {
  SessionAskActions,
  SessionAskNote,
  SessionAskStatus,
  sessionAskErrorTone,
} from "./session-ask-notice";
import type { SessionAskAction } from "./session-ask-notice";

const emptyAiProviders: never[] = [];
const emptyPermissionRequests: never[] = [];
interface DocumentAIChatPanelProps {
  messages: AIChatEntry[];
  isCreatingSession: boolean;
  isStreaming: boolean;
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
        reasoningEffort?: string | null | undefined;
      }
    | undefined;
  onAIConfigChange?:
    | ((config: {
        providerId?: string | null;
        model?: string | null;
        reasoningEffort?: string | null;
      }) => void)
    | undefined;
  /** "Ask this session": the reviewer's choice on a busy answer. */
  onSessionAskAction?:
    | ((questionId: string, action: SessionAskAction) => void)
    | undefined;
  /** Optional note under the provider bar on how to get "Ask this session" (askSessionSetupHint). */
  askSessionSetupHint?: string | null | undefined;
}

const truncate = (text: string, max = 180): string => {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max).trimEnd()}...`;
};

const formatToolInput = (
  toolName: string,
  input: Record<string, unknown>
): string | null => {
  if (!isPresent(input) || Object.keys(input).length === 0) {
    return null;
  }

  if (toolName === "Bash" && typeof input.command === "string") {
    return input.command;
  }
  if (
    (toolName === "Read" || toolName === "Write" || toolName === "Edit") &&
    typeof input.file_path === "string"
  ) {
    return input.file_path;
  }
  if (toolName === "Glob" && typeof input.pattern === "string") {
    return input.pattern;
  }
  if (toolName === "Grep" && typeof input.pattern === "string") {
    const path = typeof input.path === "string" ? ` in ${input.path}` : "";
    return `${input.pattern}${path}`;
  }
  if (
    (toolName === "WebFetch" || toolName === "WebSearch") &&
    typeof input.url === "string"
  ) {
    return input.url;
  }

  try {
    return truncate(JSON.stringify(input), 240);
  } catch {
    return Object.prototype.toString.call(input);
  }
};

export const DocumentAIChatPanel: React.FC<DocumentAIChatPanelProps> = ({
  messages,
  isCreatingSession,
  isStreaming,
  onAskGeneral,
  onStop,
  permissionRequests = emptyPermissionRequests,
  onRespondToPermission,
  aiProviders = emptyAiProviders,
  aiConfig,
  onAIConfigChange,
  onSessionAskAction,
  askSessionSetupHint,
}) => {
  // A session that is never interrupted (T3 Code): Stop only stops listening.
  const listenOnly = hasNonInterruptibleSession(aiProviders);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [generalInput, setGeneralInput] = useState("");
  const latestMessage = messages.at(-1);
  const latestResponseText = latestMessage?.response.text ?? "";

  useEffect(() => {
    if (
      !scrollRef.current ||
      (messages.length === 0 && latestResponseText === "")
    ) {
      return;
    }
    const last = scrollRef.current.querySelector(
      "[data-ai-message]:last-child"
    );
    last?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, latestResponseText]);

  const handleGeneralSubmit = useCallback(() => {
    const question = generalInput.trim();
    if (!question || !onAskGeneral) {
      return;
    }
    onAskGeneral(question);
    setGeneralInput("");
  }, [generalInput, onAskGeneral]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <OverlayScrollArea className="min-h-0 flex-1">
        <div ref={scrollRef} className="space-y-3 p-2">
          {messages.length === 0 && !isCreatingSession && (
            <div className="text-muted-foreground flex h-48 flex-col items-center justify-center px-4 text-center">
              <div className="bg-muted/50 mb-3 flex h-10 w-10 items-center justify-center rounded-full">
                <SparklesIcon className="h-5 w-5" />
              </div>
              <p className="text-xs">
                {onAskGeneral ? (
                  <>
                    Select text and click <strong>Ask AI</strong>, or ask a
                    general question below.
                  </>
                ) : (
                  <>
                    Select text and click <strong>Ask AI</strong>.
                  </>
                )}
              </p>
            </div>
          )}

          {isCreatingSession && messages.length === 0 && (
            <div className="text-muted-foreground py-4 text-center text-xs">
              <span className="ai-streaming-cursor" /> Starting AI session...
            </div>
          )}

          {messages.map((entry) => (
            <DocumentQAPair
              key={entry.question.id}
              entry={entry}
              canInterrupt={!listenOnly}
              onSessionAskAction={onSessionAskAction}
            />
          ))}
        </div>
      </OverlayScrollArea>

      {/* Pending permission requests — pinned just above the input/model bar so
          the user sees them right where they act, not buried at the top. */}
      {permissionRequests.some((p) => !p.decided) && (
        <div className="border-border/50 space-y-2 border-t p-2">
          {permissionRequests
            .filter((p) => !p.decided)
            .map((permission) => (
              <PermissionCard
                key={permission.requestId}
                permission={permission}
                onRespond={
                  onRespondToPermission ??
                  (() => {
                    /* No action required. */
                  })
                }
              />
            ))}
        </div>
      )}

      <AIProviderBar
        providers={aiProviders}
        selectedProviderId={aiConfig?.providerId ?? null}
        selectedModel={aiConfig?.model ?? null}
        selectedReasoningEffort={aiConfig?.reasoningEffort ?? null}
        onProviderChange={(providerId) => {
          onAIConfigChange?.({ providerId });
        }}
        onModelChange={(model) => {
          onAIConfigChange?.({ model });
        }}
        onReasoningEffortChange={(reasoningEffort) => {
          onAIConfigChange?.({ reasoningEffort });
        }}
        setupHint={askSessionSetupHint}
      />

      {onAskGeneral && (
        <GeneralInput
          value={generalInput}
          onChange={setGeneralInput}
          onSubmit={handleGeneralSubmit}
          disabled={isStreaming}
          isStreaming={isStreaming}
          onStop={onStop}
          observationOnly={listenOnly}
        />
      )}
    </div>
  );
};

const DocumentQAPair = memo<{
  entry: AIChatEntry;
  onSessionAskAction?:
    | ((questionId: string, action: SessionAskAction) => void)
    | undefined;
  canInterrupt?: boolean | undefined;
}>(({ entry, onSessionAskAction, canInterrupt }) => {
  const { question, response } = entry;
  const renderedResponse = useMemo(
    (): React.ReactNode =>
      response.text ? renderChatMarkdown(response.text) : null,
    [response.text]
  );
  const { scope } = question;

  const renderResponseContent = () => {
    if (hasText(response.error)) {
      return (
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
      );
    }
    if (response.text) {
      return (
        <div className="text-xs">
          {renderedResponse}
          {response.isStreaming && (
            <span className="ai-streaming-cursor ml-0.5 inline-block" />
          )}
        </div>
      );
    }
    if (response.status) {
      return <SessionAskStatus response={response} />;
    }
    if (response.isStreaming) {
      return (
        <span className="text-muted-foreground text-xs">
          <span className="ai-streaming-cursor" /> Thinking...
        </span>
      );
    }
    return null;
  };
  return (
    <div
      data-ai-message
      data-question-id={question.id}
      className="flex flex-col gap-1.5"
    >
      <div className="hover:bg-muted/30 rounded-lg border border-transparent p-2.5 transition-colors">
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {scope?.kind === "selection" && (
              <span className="bg-primary/10 text-primary rounded px-1.5 py-0.5 text-[9px] font-semibold tracking-wider uppercase">
                selection
              </span>
            )}
            {hasText(scope?.label) && (
              <span className="text-muted-foreground truncate text-[10px]">
                {scope.label}
              </span>
            )}
          </div>
          <span className="text-muted-foreground/50 flex-shrink-0 text-[10px]">
            {formatRelativeTime(question.createdAt)}
          </span>
        </div>
        {hasText(scope?.text) && (
          <p className="text-muted-foreground/70 border-border mb-1.5 line-clamp-3 border-l pl-2 text-[10px]">
            {truncate(scope.text)}
          </p>
        )}
        <p className="text-foreground/80 text-xs whitespace-pre-wrap">
          {question.prompt}
        </p>
      </div>

      <div className="group border-border/50 bg-popover/50 hover:bg-muted/30 relative rounded-lg border p-2.5 transition-colors">
        {renderResponseContent()}
        {!hasText(response.error) && <SessionAskNote response={response} />}
      </div>
    </div>
  );
});
DocumentQAPair.displayName = "DocumentQAPair";

const PermissionCard: React.FC<{
  permission: PendingPermission;
  onRespond: (requestId: string, allow: boolean) => void;
}> = ({ permission, onRespond }) => {
  const label =
    nonEmpty(permission.title) ??
    nonEmpty(permission.displayName) ??
    permission.toolName;
  const toolInput = formatToolInput(permission.toolName, permission.toolInput);

  return (
    <div className="border-warning/30 bg-warning/5 rounded-lg border p-2.5">
      <p className="text-warning mb-1 text-[10px] font-medium tracking-wider uppercase">
        Permission Request
      </p>
      <p className="text-foreground/80 font-mono text-xs break-all">{label}</p>
      {hasText(toolInput) && (
        <p className="bg-background/60 border-warning/20 text-foreground/80 mt-1 rounded border px-2 py-1 font-mono text-[10px] break-all">
          {toolInput}
        </p>
      )}
      {hasText(permission.description) && (
        <p className="text-muted-foreground mt-0.5 text-[10px]">
          {permission.description}
        </p>
      )}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => {
            onRespond(permission.requestId, true);
          }}
          className="bg-primary text-primary-foreground flex-1 rounded-md px-2 py-1.5 text-[10px] font-medium transition-opacity hover:opacity-90"
        >
          Allow
        </button>
        <button
          type="button"
          onClick={() => {
            onRespond(permission.requestId, false);
          }}
          className="bg-muted text-foreground hover:bg-muted/80 flex-1 rounded-md px-2 py-1.5 text-[10px] font-medium transition-colors"
        >
          Deny
        </button>
      </div>
    </div>
  );
};

const GeneralInput: React.FC<{
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled?: boolean | undefined;
  isStreaming?: boolean | undefined;
  onStop?: (() => void) | undefined;
  observationOnly?: boolean | undefined;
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

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || el.value !== value) {
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [value]);

  return (
    <div className="border-border/50 border-t p-2">
      <div className="flex items-end gap-1.5">
        <textarea
          data-pn-mobile-editable="true"
          ref={textareaRef}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          placeholder="Ask about this document..."
          rows={1}
          className="bg-muted text-foreground placeholder:text-muted-foreground/50 focus:ring-primary/50 flex-1 resize-none rounded-md px-2.5 py-1.5 text-xs leading-relaxed focus:ring-1 focus:outline-none"
          style={{ maxHeight: 120 }}
          disabled={disabled}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing &&
              !(disabled === true)
            ) {
              event.preventDefault();
              onSubmit();
            }
          }}
        />
        {isStreaming === true && onStop ? (
          <button
            type="button"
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
            type="button"
            onClick={onSubmit}
            disabled={disabled === true || !value.trim()}
            className="text-muted-foreground hover:text-foreground hover:bg-muted mb-px flex-shrink-0 rounded-md p-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-30"
            title={`Send (${submitHint})`}
            aria-label="Send AI question"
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
