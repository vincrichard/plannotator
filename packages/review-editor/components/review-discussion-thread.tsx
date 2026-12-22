import React, { useEffect, useState } from "react";

import type { ReviewDiscussion } from "../../core/review-discussions";
import { useReviewDiscussions } from "../hooks/use-review-discussions";
import { DiscussionMarkdown, DiscussionResponse } from "./discussion-response";

const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

export const ReviewDiscussionThread = ({
  thread,
}: {
  thread: ReviewDiscussion;
}) => {
  const discussions = useReviewDiscussions()!;
  const expanded = discussions.expandedThreads[thread.id] ?? false;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [converting, setConverting] = useState(false);
  const [now, setNow] = useState(Date.now);
  const answering = thread.status === "answering";
  useEffect(() => {
    if (!answering) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [answering]);
  const { activity } = thread;
  const startedAt = activity?.startedAt ?? thread.updatedAt;
  const quiet =
    answering &&
    !discussions.disconnected &&
    now -
      Math.max(
        startedAt,
        activity?.lastActivityAt ?? 0,
        activity?.waitRequestedAt ?? 0
      ) >=
      3 * 60_000;
  const draft = discussions.drafts[thread.id] ?? "";
  const readonly = thread.snapshotId !== discussions.snapshotId;
  const busy = pending || thread.status === "answering" || discussions.ended;
  const unread =
    thread.status === "answered" &&
    discussions.seen[thread.id] !== thread.updatedAt;
  const awaitingReply =
    thread.messages.length === 1 && thread.messages[0]?.role === "assistant";
  const latestQuestionIndex = thread.messages.reduce(
    (latest, message, index) => (message.role === "user" ? index : latest),
    0
  );
  const latestQuestion = thread.messages[latestQuestionIndex];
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
  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    setError(undefined);
    try {
      await action();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : String(error_));
    } finally {
      setPending(false);
    }
  };
  const send = () =>
    run(async () => {
      await discussions.send(thread.id, draft.trim());
      discussions.setDraft(thread.id, "");
    });
  return (
    <section className="review-comment" data-discussion-id={thread.id}>
      <button
        className="flex w-full items-center gap-2 text-left text-xs"
        aria-expanded={expanded}
        onClick={() => {
          discussions.setThreadExpanded(thread.id, !expanded);
          discussions.markRead(thread);
        }}
      >
        <span className="font-medium">Discussion</span>
        <span className="text-muted-foreground">
          {answering
            ? discussions.disconnected
              ? "Connection lost"
              : quiet
                ? "No activity received"
                : "Answering…"
            : thread.status === "answered"
              ? awaitingReply
                ? "Awaiting your reply"
                : "Answered"
              : thread.status === "resolved"
                ? "Resolved"
                : "Needs attention"}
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
          {answering && !discussions.ended && (
            <div className="text-muted-foreground space-y-2 text-xs">
              <p>
                Elapsed: {elapsed(now - startedAt)} ·{" "}
                {activity?.lastActivityAt
                  ? `Last activity: ${elapsed(now - activity.lastActivityAt)} ago`
                  : "Waiting for first activity"}
              </p>
              {quiet && (
                <p role="status">
                  No activity received for at least 3 minutes. The agent may
                  still be working. Waiting continues until you cancel or the
                  agent finishes.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {quiet && (
                  <button
                    className="review-toolbar-btn"
                    disabled={pending}
                    onClick={() =>
                      void run(() =>
                        discussions.update(thread.id, "keep-waiting")
                      )
                    }
                  >
                    Keep waiting
                  </button>
                )}
                <button
                  className="review-toolbar-btn"
                  disabled={pending || discussions.disconnected}
                  onClick={() =>
                    void run(() => discussions.update(thread.id, "cancel"))
                  }
                >
                  Cancel answer
                </button>
              </div>
            </div>
          )}
          {discussions.connectionError && !discussions.ended && (
            <p role="alert" className="text-destructive text-xs">
              {discussions.connectionError}
            </p>
          )}
          {(discussions.ended || error || thread.error) && (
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
          {thread.status === "resolved" ? (
            <button
              className="review-toolbar-btn"
              disabled={pending || readonly}
              onClick={() =>
                void run(() => discussions.update(thread.id, "reopen"))
              }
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
                  aria-label={
                    converting ? "Change request" : "Follow-up question"
                  }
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
                      className="review-toolbar-btn primary"
                      disabled={
                        busy ||
                        readonly ||
                        !draft.trim() ||
                        !discussions.conversionReady
                      }
                      onClick={() =>
                        void run(async () => {
                          await discussions.update(
                            thread.id,
                            "convert",
                            draft.trim()
                          );
                          discussions.setDraft(thread.id, "");
                        })
                      }
                    >
                      Save change request
                    </button>
                    <button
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
                      className="review-toolbar-btn primary"
                      disabled={
                        busy ||
                        readonly ||
                        !draft.trim() ||
                        !discussions.available
                      }
                      onClick={() => void send()}
                    >
                      Send question
                    </button>
                    <button
                      className="review-toolbar-btn"
                      disabled={
                        busy || readonly || !discussions.conversionReady
                      }
                      onClick={() => {
                        setConverting(true);
                        if (!draft.trim()) {
                          discussions.setDraft(
                            thread.id,
                            [...thread.messages]
                              .reverse()
                              .find((message) => message.role === "user")
                              ?.text ?? ""
                          );
                        }
                      }}
                    >
                      Request change
                    </button>
                    <button
                      className="review-toolbar-btn"
                      disabled={pending}
                      onClick={() =>
                        void run(() => discussions.update(thread.id, "resolve"))
                      }
                    >
                      Resolve
                    </button>
                  </>
                )}
              </div>
            </>
          )}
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
  const discussions = useReviewDiscussions()!;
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
        <p role="status" className="text-xs">
          {discussions.reason ??
            "Agent discussions are unavailable for this review."}
        </p>
      )}
      {discussions.error && (
        <p role="alert" className="text-destructive text-xs">
          {discussions.error}
        </p>
      )}
      {Object.values(discussions.failedQuestions).map((question) => (
        <div key={question.id} className="text-xs">
          <p>{question.text}</p>
          <button
            className="review-toolbar-btn"
            onClick={() =>
              void discussions.create(
                question.anchor,
                question.text,
                question.codeContext,
                question.guideContext,
                question
              )
            }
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
        className="review-toolbar-btn primary"
        disabled={sending || !discussions.available || !generalDraft.trim()}
        onClick={() => void sendGeneral()}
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
