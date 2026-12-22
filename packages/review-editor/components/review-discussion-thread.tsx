import React, { useState } from "react";

import type { ReviewDiscussion } from "../../core/review-discussions";
import { useOnChange } from "../hooks/use-on-change";
import { useReviewDiscussions } from "../hooks/use-review-discussions";
import {
  withCleanup,
  noop,
  defined,
  hasNumber,
  hasText,
} from "../utils/values";
import { DiscussionMarkdown, DiscussionResponse } from "./discussion-response";

const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

const renderMessage = (message: ReviewDiscussion["messages"][number]) => (
  <div key={message.id}>
    {message.role === "assistant" ? (
      <DiscussionResponse text={message.text} />
    ) : (
      <>
        <div className="text-muted-foreground text-xs">You</div>
        <DiscussionMarkdown text={message.text} />
      </>
    )}
  </div>
);

export const ReviewDiscussionThread = ({
  thread,
}: {
  thread: ReviewDiscussion;
}) => {
  const discussions = defined(useReviewDiscussions());
  const expanded = discussions.expandedThreads[thread.id] ?? false;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [converting, setConverting] = useState(false);
  const [now, setNow] = useState(Date.now);
  const answering = thread.status === "answering";
  useOnChange(answering, () => {
    if (!answering) {
      return noop;
    }
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  });
  const { activity } = thread;
  const startedAt = activity?.startedAt ?? thread.updatedAt;
  const resolveQuiet = () =>
    answering &&
    !discussions.disconnected &&
    now -
      Math.max(
        startedAt,
        activity?.lastActivityAt ?? 0,
        activity?.waitRequestedAt ?? 0
      ) >=
      3 * 60_000;
  const quiet = resolveQuiet();
  const draft = discussions.drafts[thread.id] ?? "";
  const readonly = thread.snapshotId !== discussions.snapshotId;
  const resolveBusy = () =>
    pending || thread.status === "answering" || discussions.ended;
  const busy = resolveBusy();
  const unread =
    thread.status === "answered" &&
    discussions.seen[thread.id] !== thread.updatedAt;
  const resolveAwaitingReply = () =>
    thread.messages.length === 1 && thread.messages[0]?.role === "assistant";
  const awaitingReply = resolveAwaitingReply();
  const latestQuestionIndex = Math.max(
    0,
    thread.messages.findLastIndex((message) => message.role === "user")
  );
  const latestQuestion = thread.messages[latestQuestionIndex];

  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    setError(undefined);
    await withCleanup(
      async () => {
        try {
          await action();
        } catch (error_) {
          setError(error_ instanceof Error ? error_.message : String(error_));
        }
      },
      () => {
        setPending(false);
      }
    );
  };
  const send = async () => {
    await run(async () => {
      await discussions.send(thread.id, draft.trim());
      discussions.setDraft(thread.id, "");
    });
  };
  const renderHasNumber = () =>
    answering &&
    !discussions.ended && (
      <div className="text-muted-foreground space-y-2 text-xs">
        <p>
          Elapsed: {elapsed(now - startedAt)} ·{" "}
          {hasNumber(activity?.lastActivityAt)
            ? `Last activity: ${elapsed(now - activity.lastActivityAt)} ago`
            : "Waiting for first activity"}
        </p>
        {quiet && (
          <output>
            No activity received for at least 3 minutes. The agent may still be
            working. Waiting continues until you cancel or the agent finishes.
          </output>
        )}
        <div className="flex flex-wrap gap-2">
          {quiet && (
            <button
              type="button"
              className="review-toolbar-btn"
              disabled={pending}
              onClick={() => {
                void run(
                  async () =>
                    await discussions.update(thread.id, "keep-waiting")
                );
              }}
            >
              Keep waiting
            </button>
          )}
          <button
            type="button"
            className="review-toolbar-btn"
            disabled={pending || discussions.disconnected}
            onClick={() => {
              void run(
                async () => await discussions.update(thread.id, "cancel")
              );
            }}
          >
            Cancel answer
          </button>
        </div>
      </div>
    );
  const renderOnClick = () =>
    thread.status === "resolved" ? (
      <button
        type="button"
        className="review-toolbar-btn"
        disabled={pending || readonly}
        onClick={() => {
          void run(async () => await discussions.update(thread.id, "reopen"));
        }}
      >
        Reopen
      </button>
    ) : (
      <>
        <label className="block text-xs">
          {converting
            ? "Change request (sent with final feedback)"
            : "Follow-up question"}
          <textarea
            className="bg-muted mt-1 w-full rounded p-2 text-xs"
            aria-label={converting ? "Change request" : "Follow-up question"}
            rows={3}
            value={draft}
            disabled={pending || readonly}
            onChange={(event) => {
              discussions.setDraft(thread.id, event.target.value);
            }}
            onKeyDown={(event) => {
              if (
                !converting &&
                event.key === "Enter" &&
                (event.metaKey || event.ctrlKey) &&
                !event.nativeEvent.isComposing &&
                draft.trim() &&
                !busy
              ) {
                event.preventDefault();
                void send();
              }
            }}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          {converting ? (
            <>
              <button
                type="button"
                className="review-toolbar-btn primary"
                disabled={
                  busy ||
                  readonly ||
                  !draft.trim() ||
                  !discussions.conversionReady
                }
                onClick={() => {
                  void run(async () => {
                    await discussions.update(
                      thread.id,
                      "convert",
                      draft.trim()
                    );
                    discussions.setDraft(thread.id, "");
                  });
                }}
              >
                Save change request
              </button>
              <button
                type="button"
                className="review-toolbar-btn"
                onClick={() => {
                  setConverting(false);
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="review-toolbar-btn primary"
                disabled={
                  busy || readonly || !draft.trim() || !discussions.available
                }
                onClick={() => {
                  void send();
                }}
              >
                Send question
              </button>
              <button
                type="button"
                className="review-toolbar-btn"
                disabled={busy || readonly || !discussions.conversionReady}
                onClick={() => {
                  setConverting(true);
                  if (!draft.trim()) {
                    discussions.setDraft(
                      thread.id,
                      [...thread.messages]
                        .toReversed()
                        .find((message) => message.role === "user")?.text ?? ""
                    );
                  }
                }}
              >
                Request change
              </button>
              <button
                type="button"
                className="review-toolbar-btn"
                disabled={pending}
                onClick={() => {
                  void run(
                    async () => await discussions.update(thread.id, "resolve")
                  );
                }}
              >
                Resolve
              </button>
            </>
          )}
        </div>
      </>
    );
  return (
    <section className="review-comment" data-discussion-id={thread.id}>
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left text-xs"
        aria-expanded={expanded}
        onClick={() => {
          discussions.setThreadExpanded(thread.id, !expanded);
          discussions.markRead(thread);
        }}
      >
        <span className="font-medium">Discussion</span>
        <span className="text-muted-foreground">
          {(() => {
            if (answering) {
              if (discussions.disconnected) {
                return "Connection lost";
              }

              if (quiet) {
                return "No activity received";
              }

              return "Answering…";
            }

            if (thread.status === "answered") {
              if (awaitingReply) {
                return "Awaiting your reply";
              }

              return "Answered";
            }

            if (thread.status === "resolved") {
              return "Resolved";
            }

            return "Needs attention";
          })()}
        </span>
        {unread && <span className="text-primary">Unread</span>}
        <span className="ml-auto truncate">{latestQuestion?.text}</span>
      </button>
      {expanded && (
        <div className="mt-3 space-y-3">
          {latestQuestionIndex > 0 && latestQuestion && (
            <details key={latestQuestion.id}>
              <summary className="text-muted-foreground cursor-pointer text-xs">
                Previous messages ({latestQuestionIndex})
              </summary>
              <div className="mt-3 space-y-3">
                {thread.messages
                  .slice(0, latestQuestionIndex)
                  .map(renderMessage)}
              </div>
            </details>
          )}
          {thread.messages.slice(latestQuestionIndex).map(renderMessage)}
          {renderHasNumber()}
          {hasText(discussions.connectionError) && !discussions.ended && (
            <p role="alert" className="text-destructive text-xs">
              {discussions.connectionError}
            </p>
          )}
          {(discussions.ended || hasText(error) || hasText(thread.error)) && (
            <p role="alert" className="text-destructive text-xs">
              {discussions.ended ? discussions.error : (error ?? thread.error)}
            </p>
          )}
          {!discussions.conversionReady && (
            <p className="text-muted-foreground text-xs">
              {discussions.conversionUnavailableReason}
            </p>
          )}
          {readonly && (
            <p className="text-muted-foreground text-xs">
              This discussion belongs to another review snapshot.
            </p>
          )}
          {renderOnClick()}
        </div>
      )}
    </section>
  );
};

export const ReviewDiscussionsTab = ({
  onNavigate,
}: {
  onNavigate?: (
    file: string,
    start: number,
    end: number,
    side: "old" | "new",
    fileOccurrence?: number
  ) => void;
}) => {
  const discussions = defined(useReviewDiscussions());
  const [showResolved, setShowResolved] = useState(false);
  const [sending, setSending] = useState(false);
  const generalDraft = discussions.drafts.general ?? "";
  const sendGeneral = async () => {
    setSending(true);
    if (
      await discussions.create(
        {
          scope: "general",
          filePath: "",
          lineStart: 0,
          lineEnd: 0,
          side: "new",
        },
        generalDraft.trim()
      )
    ) {
      discussions.setDraft("general", "");
    }
    setSending(false);
  };
  const threads = discussions.threads.filter(
    (thread) =>
      thread.status !== "converted" &&
      (showResolved || thread.status !== "resolved")
  );
  return (
    <div className="space-y-3 p-3">
      <p className="text-muted-foreground text-xs">
        Ask agent on selected code. Answers appear here while you keep
        reviewing. Change requests are sent with final feedback.
      </p>
      {!discussions.available && (
        <output className="text-xs">
          {discussions.reason ??
            "Agent discussions are unavailable for this review."}
        </output>
      )}
      {hasText(discussions.error) && (
        <p role="alert" className="text-destructive text-xs">
          {discussions.error}
        </p>
      )}
      {Object.values(discussions.failedQuestions).map((question) => (
        <div key={question.id} className="text-xs">
          <p>{question.text}</p>
          <button
            type="button"
            className="review-toolbar-btn"
            onClick={() => {
              void discussions.create(
                question.anchor,
                question.text,
                question.codeContext,
                question.guideContext,
                question
              );
            }}
          >
            Retry question
          </button>
        </div>
      ))}
      <label className="block text-xs">
        Ask about this review
        <textarea
          aria-label="Ask about this review"
          className="bg-muted mt-1 w-full rounded p-2 text-xs"
          value={generalDraft}
          onChange={(event) => {
            discussions.setDraft("general", event.target.value);
          }}
        />
      </label>
      <button
        type="button"
        className="review-toolbar-btn primary"
        disabled={sending || !discussions.available || !generalDraft.trim()}
        onClick={() => {
          void sendGeneral();
        }}
      >
        Ask agent
      </button>
      <label className="flex gap-2 text-xs">
        <input
          type="checkbox"
          checked={showResolved}
          onChange={(event) => {
            setShowResolved(event.target.checked);
          }}
        />
        Show resolved
      </label>
      {threads.map((thread) => (
        <div key={thread.id}>
          <button
            type="button"
            className="text-primary mb-1 text-xs"
            disabled={thread.snapshotId !== discussions.snapshotId}
            onClick={() =>
              onNavigate?.(
                thread.anchor.filePath,
                thread.anchor.lineStart,
                thread.anchor.lineEnd,
                thread.anchor.side,
                thread.anchor.fileOccurrence
              )
            }
          >
            {thread.anchor.scope === "general"
              ? "Review discussion"
              : `${thread.anchor.filePath}:${thread.anchor.lineStart}–${thread.anchor.lineEnd} (${thread.anchor.side})`}
          </button>
          <ReviewDiscussionThread thread={thread} />
        </div>
      ))}
    </div>
  );
};
