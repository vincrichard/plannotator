import { getPRPlatformCapabilities } from "@plannotator/shared/pr-types";
import type {
  Platform,
  PRReviewAction,
  PRReviewFileLevelComment,
  PRReviewSubmissionPartial,
} from "@plannotator/shared/pr-types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@plannotator/ui/components/ui/dialog";
import { useCompactTouchLayout } from "@plannotator/ui/hooks/use-is-mobile";
import type { CodeAnnotation } from "@plannotator/ui/types";
import React, { useRef } from "react";

import { canPostInline } from "../utils/code-annotation-anchor";
import {
  exportReviewFeedback,
  formatCallFlowAnnotationTargets,
  markdownPreviewQuote,
  formatConventionalPrefix,
  OUTDATED_ANNOTATION_LABEL,
} from "../utils/export-feedback";
import { hasText } from "../utils/values";
import { CopyButton } from "./copy-button";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SubmissionTarget {
  prUrl: string;
  prNumber: number;
  prTitle: string;
  prRepo: string;
  fileComments: {
    path: string;
    line: number;
    side: "LEFT" | "RIGHT";
    body: string;
    start_line?: number;
    start_side?: "LEFT" | "RIGHT";
  }[];
  /** GitHub only (#1599): file-scoped comments posted as file-level threads.
   *  On any other platform they stay in `fileScopedBody`. */
  fileLevelComments: PRReviewFileLevelComment[];
  fileScopedBody: string;
  fileCount: number;
  annotationCount: number;
  status: "pending" | "success" | "partial" | "failed" | "blocked";
  error?: string;
  partial?: PRReviewSubmissionPartial;
}

export interface OrphanedFindings {
  reason: "full-stack" | "unmapped";
  annotations: CodeAnnotation[];
  markdown: string;
}

export interface ReviewSubmission {
  targets: SubmissionTarget[];
  orphans: OrphanedFindings[];
}

/** Request body accepted by the review server's platform submission endpoint. */
export interface PRActionRequest {
  action: PRReviewAction;
  body: string;
  fileComments: SubmissionTarget["fileComments"];
  fileLevelComments?: PRReviewFileLevelComment[];
  targetPrUrl?: string;
}

type ReviewPlatform = Platform;

interface ReviewSubmissionDialogProps {
  isOpen: boolean;
  action: PRReviewAction;
  /**
   * #1611: when given (and the dialog is not approving), the dialog offers a
   * Comment / Request changes choice and reports the pick here. The primary
   * "Post Comments" opens without it, so that flow is unchanged.
   */
  onActionChange?:
    | ((action: "comment" | "request_changes") => void)
    | undefined;
  /**
   * Why Request changes cannot be chosen (GitLab has no such review; GitHub
   * refuses it on your own PR). Set ⇒ the option renders disabled with this
   * reason under it.
   */
  requestChangesUnavailableReason?: string | undefined;
  submission: ReviewSubmission;
  generalComment: string;
  onGeneralCommentChange: (value: string) => void;
  platformOpenPR: boolean;
  onPlatformOpenPRChange: (value: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
  isSubmitting: boolean;
  recoveryPersistsRefresh: boolean;
  mrLabel: string;
  platformLabel: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// A line comment posted in the review body instead of inline: outdated (#1590),
// or stamped on a snapshot the session knows its PR has moved past.
const inBody = (a: CodeAnnotation, withheld: ReadonlySet<string>) =>
  a.outdated === true || withheld.has(a.id);

const buildAnnotationFileComments = (
  annotations: CodeAnnotation[],
  withheld: ReadonlySet<string>
): SubmissionTarget["fileComments"] =>
  annotations
    // Outdated comments (#1590) carry line numbers from an earlier version of
    // the PR; posting them inline would pin them to whatever code sits there
    // now. They ride the review body instead (buildFileScopedBody).
    .filter((a) => (a.scope ?? "line") === "line" && !inBody(a, withheld))
    .map((ann) => {
      const ccPrefix = formatConventionalPrefix(
        ann.conventionalLabel,
        ann.decorations
      );
      let body = ccPrefix + (ann.text ?? "");
      body += formatCallFlowAnnotationTargets(ann);
      if (hasText(ann.suggestedCode)) {
        body += `\n\n\`\`\`suggestion\n${ann.suggestedCode}\n\`\`\``;
      }
      const side: "LEFT" | "RIGHT" = ann.side === "old" ? "LEFT" : "RIGHT";
      const isMultiLine =
        ann.lineStart !== null &&
        ann.lineStart !== undefined &&
        ann.lineEnd !== null &&
        ann.lineEnd !== undefined &&
        ann.lineStart !== ann.lineEnd;
      return {
        path: ann.filePath,
        line: ann.lineEnd ?? ann.lineStart,
        side,
        body: body.trim(),
        ...(isMultiLine && { start_line: ann.lineStart, start_side: side }),
      };
    })
    .filter((c) => c.body.length > 0);

// File-scoped comments posted as GitHub file-level review threads (#1599). The
// body is the same text the review body fold uses, minus the path prefix.
const buildFileLevelComments = (
  annotations: CodeAnnotation[]
): PRReviewFileLevelComment[] =>
  annotations
    // A comment made in a Markdown preview quotes rendered text, not lines:
    // it always rides the review body (see buildFileScopedBody).
    .filter((a) => a.scope === "file" && !a.markdownPreview)
    .map((a) => ({
      path: a.filePath,
      body: `${a.text ?? ""}${formatCallFlowAnnotationTargets(a)}`.trim(),
    }))
    .filter((c) => c.path.length > 0 && c.body.length > 0);

// The review-level body: file-scoped comments (prefixed with their path) plus
// general (review-wide) comments, which belong to no file. Both ride here so
// neither is dropped from a PR submission. With `fileLevel` (GitHub), file-scoped
// comments post as file-level threads instead and are left out of the body.
const buildFileScopedBody = (
  annotations: CodeAnnotation[],
  withheld: ReadonlySet<string>,
  fileLevel: boolean
): string => {
  const parts: string[] = [];
  for (const a of annotations) {
    const scope = a.scope ?? "line";
    const callFlowContext = formatCallFlowAnnotationTargets(a);
    const hasComment = hasText(a.text) || Boolean(callFlowContext);
    if (scope === "file" && a.markdownPreview && hasText(a.text)) {
      // Never inline and never a file-level thread: the quote is rendered
      // text, which maps to no line the platform could anchor to.
      parts.push(
        `**${a.filePath} (rendered Markdown):**\n\n${markdownPreviewQuote(a.markdownPreview)}\n${a.text}`.trim()
      );
    } else if (scope === "file" && !fileLevel && hasComment) {
      parts.push(`**${a.filePath}:** ${a.text ?? ""}${callFlowContext}`.trim());
    } else if (scope === "general" && hasComment) {
      parts.push(`${a.text ?? ""}${callFlowContext}`.trim());
    } else if (
      scope === "line" &&
      inBody(a, withheld) &&
      (hasText(a.text) || hasText(a.suggestedCode) || callFlowContext)
    ) {
      const formatLineComment = () => {
        const lines =
          a.lineStart === a.lineEnd
            ? `L${a.lineStart}`
            : `L${a.lineStart}-L${a.lineEnd}`;
        const suggestion = hasText(a.suggestedCode)
          ? `\n\nSuggested code:\n\`\`\`\n${a.suggestedCode}\n\`\`\``
          : "";
        // The code the comment was written on, so the PR reader can find it
        // even though the line numbers no longer point there.
        const commentedOn =
          a.anchorText === undefined
            ? ""
            : `\n\nCommented on:\n\`\`\`\n${a.anchorText}\n\`\`\``;
        // The Outdated label only for a comment an anchor check marked outdated.
        const label =
          a.outdated === true ? `${OUTDATED_ANNOTATION_LABEL} ` : "";
        parts.push(
          `**${a.filePath} (${lines}, ${a.side}):** ${label}${a.text ?? ""}${callFlowContext}${commentedOn}${suggestion}`.trim()
        );
      };
      formatLineComment();
    }
  }
  return parts.join("\n\n");
};

const buildFailedCommentsMarkdown = (
  partial: PRReviewSubmissionPartial
): string =>
  partial.failedFileComments
    .map(({ comment, error }) =>
      [
        `### ${comment.path}:${comment.line}`,
        comment.body,
        "",
        `Posting error: ${error}`,
      ].join("\n")
    )
    .join("\n\n");

/**
 * Build the top-level review body without adding product attribution.
 * GitHub requires a body for COMMENT and REQUEST_CHANGES reviews, so an inline-only review gets a
 * neutral pointer. Approvals and GitLab discussions can remain bodyless.
 */
/** What a narrowed retry will send, for the partial-submission notice. */
export const describePartialRetry = (
  partial: PRReviewSubmissionPartial,
  mrLabel: string
): string => {
  const { retry } = partial;
  const parts: string[] = [];
  if (retry.fileComments.length > 0) {
    parts.push(
      `the ${retry.fileComments.length} unposted inline comment${retry.fileComments.length === 1 ? "" : "s"}`
    );
  }
  if (retry.body !== undefined) {
    parts.push("the unposted general comment");
  }
  if (partial.approval === "failed") {
    parts.push(`the ${mrLabel} decision`);
  }
  const what =
    parts.length > 1
      ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
      : (parts[0] ?? "nothing");
  const notAgain =
    retry.body === undefined
      ? "posted comments and the general note are not sent again."
      : "posted comments are not sent again.";
  return `Retry sends only ${what}; ${notAgain}`;
};

export const buildPlatformReviewBody = (
  action: PRReviewAction,
  platform: ReviewPlatform,
  generalComment: string | undefined,
  target: Pick<SubmissionTarget, "fileComments" | "fileScopedBody"> &
    Partial<Pick<SubmissionTarget, "fileLevelComments">>
): string => {
  const parts: string[] = [];
  if (hasText(generalComment?.trim())) {
    parts.push(generalComment);
  }
  if (target.fileScopedBody.trim()) {
    parts.push(target.fileScopedBody);
  }

  if (parts.length > 0) {
    return parts.join("\n\n");
  }
  const threadCount =
    target.fileComments.length + (target.fileLevelComments?.length ?? 0);
  // GitHub requires a body on COMMENT and REQUEST_CHANGES reviews alike.
  if (
    action !== "approve" &&
    getPRPlatformCapabilities({ platform }).reviewBodyRequired &&
    threadCount > 0
  ) {
    return "See inline comments.";
  }
  return "";
};

/**
 * Build either the original platform request or the exact retry-safe subset
 * returned by the server after a partial GitLab submission.
 */
export const buildPRActionRequest = (
  action: PRReviewAction,
  body: string,
  target: SubmissionTarget
): PRActionRequest => {
  if (target.status === "partial" && !target.partial) {
    throw new Error(
      "Partial review target is missing its server-authorized retry"
    );
  }
  const retry = target.partial?.retry;
  // A narrowed retry (GitLab/Bitbucket partial) resends only its own inline
  // comments, plus the general comment when the server reports it unposted.
  const fileLevelComments = retry ? [] : target.fileLevelComments;
  return {
    action: retry?.action ?? action,
    body: retry ? (retry.body ?? "") : body,
    fileComments: retry?.fileComments ?? target.fileComments,
    ...(fileLevelComments.length > 0 ? { fileLevelComments } : {}),
    ...(target.prUrl ? { targetPrUrl: target.prUrl } : {}),
  };
};

export const buildReviewSubmission = (
  allAnnotations: CodeAnnotation[],
  editorAnnotations: {
    filePath: string;
    lineStart: number;
    lineEnd: number;
    comment?: string;
    selectedText?: string;
  }[],
  currentPrUrl: string | undefined,
  currentDiffPaths: Set<string>,
  currentPrMeta?: { number: number; title: string; repo: string },
  /** PR url → snapshot id of the diff last seen for that PR's layer view
   *  (#1590). When given, a line comment is posted inline only if its
   *  `anchorSnapshot` equals that snapshot; anything else (outdated, or
   *  coordinates from a diff we cannot vouch for) goes in the review body. */
  knownSnapshots?: ReadonlyMap<string, string>,
  /** Target platform. Only platforms with the `fileLevelComments` capability
   *  (GitHub) post file-scoped comments as file-level
   *  threads (#1599); anything else folds them into the review body. */
  platform?: ReviewPlatform
): ReviewSubmission => {
  const fileLevel =
    platform !== undefined &&
    getPRPlatformCapabilities({ platform }).fileLevelComments;
  const targets: SubmissionTarget[] = [];
  const orphanAnnotations: {
    reason: "full-stack" | "unmapped";
    ann: CodeAnnotation;
  }[] = [];

  // Separate postable (layer) from orphaned (full-stack)
  const layerAnnotations: CodeAnnotation[] = [];
  const separateLayerAnnotations = () => {
    for (const ann of allAnnotations) {
      if (ann.diffScope === "full-stack") {
        orphanAnnotations.push({ reason: "full-stack", ann });
      } else {
        layerAnnotations.push(ann);
      }
    }
  };
  separateLayerAnnotations();

  // Group layer annotations by prUrl
  const byPR = new Map<string, CodeAnnotation[]>();
  const hasMultiplePRs =
    new Set(layerAnnotations.map((a) => a.prUrl).filter(Boolean)).size > 1;

  const groupAnnotationsByPR = () => {
    for (const ann of layerAnnotations) {
      const key = ann.prUrl ?? currentPrUrl ?? "_current";
      if (!hasText(ann.prUrl) && hasMultiplePRs) {
        orphanAnnotations.push({ reason: "unmapped", ann });
        continue;
      }
      const group = byPR.get(key) ?? [];
      group.push(ann);
      byPR.set(key, group);
    }
  };
  groupAnnotationsByPR();

  // Build editor file comments (always attached to the current PR)
  const editorFileComments: SubmissionTarget["fileComments"] = [];
  const editorFiles = new Set<string>();
  const collectEditorComments = () => {
    for (const ea of editorAnnotations) {
      if (!currentDiffPaths.has(ea.filePath)) {
        continue;
      }
      const body = hasText(ea.comment)
        ? `> ${ea.selectedText}\n\n${ea.comment}`
        : `> ${ea.selectedText}`;
      if (!body.trim()) {
        continue;
      }
      const isMultiLine = ea.lineStart !== ea.lineEnd;
      editorFileComments.push({
        path: ea.filePath,
        line: ea.lineEnd,
        side: "RIGHT" as const,
        body,
        ...(isMultiLine && {
          start_line: ea.lineStart,
          start_side: "RIGHT" as const,
        }),
      });
      editorFiles.add(ea.filePath);
    }
  };
  collectEditorComments();

  // Build targets from PR groups
  const currentKey = currentPrUrl ?? "_current";
  let editorCommentsAttached = false;

  const appendReviewTargets = () => {
    for (const [prUrl, annotations] of byPR) {
      const withheld = new Set(
        annotations
          .filter(
            (ann) =>
              (ann.scope ?? "line") === "line" &&
              ann.outdated !== true &&
              !canPostInline(ann, knownSnapshots, currentPrUrl)
          )
          .map((ann) => ann.id)
      );
      const [sample] = annotations;
      const fileComments = buildAnnotationFileComments(annotations, withheld);
      const fileLevelComments = fileLevel
        ? buildFileLevelComments(annotations)
        : [];
      const fileScopedBody = buildFileScopedBody(
        annotations,
        withheld,
        fileLevel
      );
      // Exclude the "" sentinel path of general (review-level) comments so they
      // don't inflate the file count.
      const uniqueFiles = new Set(
        annotations.map((a) => a.filePath).filter((p) => p.length > 0)
      );

      if (prUrl === currentKey && editorFileComments.length > 0) {
        fileComments.push(...editorFileComments);
        for (const f of editorFiles) {
          uniqueFiles.add(f);
        }
        editorCommentsAttached = true;
      }

      targets.push({
        prUrl: prUrl === "_current" ? (currentPrUrl ?? "") : prUrl,
        prNumber: sample?.prNumber ?? 0,
        prTitle: sample?.prTitle ?? "",
        prRepo: sample?.prRepo ?? "",
        fileComments,
        fileLevelComments,
        fileScopedBody,
        fileCount: uniqueFiles.size,
        annotationCount: annotations.length,
        status: "pending",
      });
    }
  };
  appendReviewTargets();

  // Editor-only case: no regular annotations but has editor annotations
  if (!editorCommentsAttached && editorFileComments.length > 0) {
    targets.push({
      prUrl: currentPrUrl ?? "",
      prNumber: currentPrMeta?.number ?? 0,
      prTitle: currentPrMeta?.title ?? "",
      prRepo: currentPrMeta?.repo ?? "",
      fileComments: editorFileComments,
      fileLevelComments: [],
      fileScopedBody: "",
      fileCount: editorFiles.size,
      annotationCount: 0,
      status: "pending",
    });
  }

  // Build orphan groups
  const orphans: OrphanedFindings[] = [];
  const fullStackOrphans = orphanAnnotations
    .filter((o) => o.reason === "full-stack")
    .map((o) => o.ann);
  const unmappedOrphans = orphanAnnotations
    .filter((o) => o.reason === "unmapped")
    .map((o) => o.ann);

  if (fullStackOrphans.length > 0) {
    orphans.push({
      reason: "full-stack",
      annotations: fullStackOrphans,
      markdown: exportReviewFeedback(fullStackOrphans),
    });
  }
  if (unmappedOrphans.length > 0) {
    orphans.push({
      reason: "unmapped",
      annotations: unmappedOrphans,
      markdown: exportReviewFeedback(unmappedOrphans),
    });
  }

  return { targets, orphans };
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const ReviewSubmissionDialog = ({
  isOpen,
  action,
  onActionChange,
  requestChangesUnavailableReason,
  submission,
  generalComment,
  onGeneralCommentChange,
  platformOpenPR,
  onPlatformOpenPRChange,
  onConfirm,
  onCancel,
  isSubmitting,
  recoveryPersistsRefresh,
  mrLabel,
  platformLabel,
}: ReviewSubmissionDialogProps) => {
  const isCompactTouchLayout = useCompactTouchLayout();
  const generalCommentRef = useRef<HTMLTextAreaElement>(null);
  if (!isOpen) {
    return null;
  }

  const isApprove = action === "approve";
  const totalOrphans = submission.orphans.reduce(
    (n, g) => n + g.annotations.length,
    0
  );
  const hasTargets = submission.targets.length > 0;
  const allSucceeded =
    hasTargets && submission.targets.every((t) => t.status === "success");
  const hasFailed = submission.targets.some((t) => t.status === "failed");
  const hasPartial = submission.targets.some((t) => t.status === "partial");
  const hasBlocked = submission.targets.some((t) => t.status === "blocked");
  const bodyLocked = hasPartial || hasBlocked;
  const isRequestChanges = action === "request_changes";
  // #1611: the Comment / Request changes choice. It locks once any target may
  // have been posted, so a retry (or the rest of a stacked submission) always
  // carries the event the first attempt used; after a plain failure nothing
  // was posted, so the reviewer can still switch (e.g. to Comment after
  // GitHub refused Request changes).
  const showEventChoice = !isApprove && onActionChange !== undefined;
  const eventChoiceLocked =
    isSubmitting ||
    submission.targets.some(
      (t) =>
        t.status === "success" ||
        t.status === "partial" ||
        t.status === "blocked"
    );
  const eventOptions: {
    value: "comment" | "request_changes";
    label: string;
    disabled: boolean;
  }[] = [
    { value: "comment", label: "Comment", disabled: eventChoiceLocked },
    {
      value: "request_changes",
      label: "Request changes",
      disabled:
        eventChoiceLocked || requestChangesUnavailableReason !== undefined,
    },
  ];

  const renderDialog = () => (
    <Dialog
      open={isOpen}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !isSubmitting) {
          onCancel();
        }
      }}
    >
      <DialogContent
        hideClose
        initialFocus={
          isCompactTouchLayout || bodyLocked
            ? false
            : () => generalCommentRef.current
        }
        backdropClassName="bg-background/80 backdrop-blur-sm"
        className="bg-card text-foreground !max-h-full max-w-md rounded-xl p-0 shadow-2xl transition-none"
      >
        <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
          <DialogTitle className="mb-1 font-semibold">
            {(() => {
              if (isApprove) {
                return `Approve ${mrLabel}`;
              }

              if (isRequestChanges) {
                return "Request Changes";
              }

              return "Post Review Comments";
            })()}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground mb-3 text-sm">
            {isApprove
              ? "Add a general comment to the approval (optional)."
              : "Review what will be posted."}
          </DialogDescription>

          {/* The native radios stay visible, so keyboard focus keeps the
            browser's own focus ring. No new utility classes here: the
            guides.show viewer scans this file and pins its CSS. */}
          {showEventChoice && (
            <fieldset data-review-event-choice className="mb-3">
              <legend className="sr-only">Review type</legend>
              <div className="bg-muted grid grid-cols-2 gap-1 rounded-md p-1">
                {eventOptions.map((option) => {
                  const checked = action === option.value;
                  return (
                    <label
                      key={option.value}
                      data-pn-touch-target
                      className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-sm font-medium select-none ${
                        checked
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground"
                      } ${option.disabled ? "cursor-not-allowed opacity-50" : "hover:text-foreground cursor-pointer"}`}
                    >
                      <input
                        type="radio"
                        name="review-event"
                        value={option.value}
                        checked={checked}
                        disabled={option.disabled}
                        aria-describedby={
                          option.value === "request_changes" &&
                          hasText(requestChangesUnavailableReason)
                            ? "review-request-changes-reason"
                            : undefined
                        }
                        onChange={() => {
                          onActionChange?.(option.value);
                        }}
                        className="shrink-0"
                      />
                      {option.label}
                    </label>
                  );
                })}
              </div>
              {hasText(requestChangesUnavailableReason) && (
                <p
                  id="review-request-changes-reason"
                  className="text-muted-foreground mt-1 text-xs"
                >
                  {requestChangesUnavailableReason}
                </p>
              )}
            </fieldset>
          )}

          {/* General comment */}
          <textarea
            ref={generalCommentRef}
            data-pn-mobile-editable
            value={generalComment}
            onChange={(e) => {
              onGeneralCommentChange(e.target.value);
            }}
            placeholder="Leave a comment..."
            rows={3}
            disabled={bodyLocked}
            aria-describedby={
              bodyLocked ? "review-general-comment-lock" : undefined
            }
            className="border-border bg-background focus:ring-primary w-full resize-none rounded-md border px-3 py-2 text-sm focus:ring-1 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
          {bodyLocked && (
            <div
              id="review-general-comment-lock"
              className="text-warning mt-1 mb-3 text-xs"
            >
              {hasBlocked
                ? `General comment locked because ${platformLabel} may already have received it. Automatic retry is blocked until you inspect the ${mrLabel}.`
                : "General comment locked because it may already be posted. Safe retry never resends it."}
            </div>
          )}
          {!bodyLocked && <div className="mb-3" />}

          {/* Targets */}
          {submission.targets.length > 0 && (
            <div className="mb-3">
              <div className="text-muted-foreground mb-2 text-xs font-medium tracking-wide uppercase">
                Posting to
              </div>
              <div className="space-y-1.5">
                {submission.targets.map((target) => {
                  const renderCopyButton = () => (
                    <div className="border-warning/30 bg-warning/10 mt-2 rounded-md border p-2 text-xs">
                      <div className="text-warning font-medium">
                        Automatic retry blocked
                      </div>
                      <div className="text-muted-foreground mt-1 break-words">
                        {target.error ??
                          `The ${mrLabel} may already contain part of this review. Inspect it before starting another submission.`}
                      </div>
                      {target.partial &&
                        target.partial.failedFileComments.length > 0 && (
                          <CopyButton
                            text={buildFailedCommentsMarkdown(target.partial)}
                            variant="inline"
                            label="Copy last known unposted comments"
                            className="mt-1"
                          />
                        )}
                      {hasText(target.partial?.recoveryFile) && (
                        <div className="text-muted-foreground mt-1">
                          Last recovery copy:{" "}
                          <code className="text-foreground break-all">
                            {target.partial.recoveryFile}
                          </code>
                        </div>
                      )}
                      <div className="text-muted-foreground mt-1">
                        {recoveryPersistsRefresh
                          ? "Closing and reopening this dialog, or refreshing this tab, keeps the block in tab-scoped recovery storage."
                          : "Closing the dialog keeps this block on the current page. Keep the page open because tab-scoped refresh recovery is unavailable."}
                      </div>
                    </div>
                  );

                  return (
                    <div
                      key={target.prUrl}
                      className="flex items-start gap-2 text-sm"
                    >
                      <span className="mt-0.5 shrink-0">
                        {(() => {
                          if (target.status === "success") {
                            return (
                              <svg
                                className="text-success h-4 w-4"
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
                            );
                          }

                          if (target.status === "partial") {
                            return (
                              <svg
                                className="text-warning h-4 w-4"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2}
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M12 9v4m0 4h.01M10.3 3.6l-7.4 13A2 2 0 004.7 19h14.6a2 2 0 001.8-2.4l-7.4-13a2 2 0 00-3.4 0z"
                                />
                              </svg>
                            );
                          }

                          if (target.status === "failed") {
                            return (
                              <svg
                                className="text-destructive h-4 w-4"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2}
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M6 18L18 6M6 6l12 12"
                                />
                              </svg>
                            );
                          }

                          if (target.status === "blocked") {
                            return (
                              <svg
                                className="text-warning h-4 w-4"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2}
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M12 9v4m0 4h.01M10.3 3.6l-7.4 13A2 2 0 004.7 19h14.6a2 2 0 001.8-2.4l-7.4-13a2 2 0 00-3.4 0z"
                                />
                              </svg>
                            );
                          }

                          return (
                            <svg
                              className="text-muted-foreground h-4 w-4"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              strokeWidth={2}
                            >
                              <circle cx="12" cy="12" r="10" />
                            </svg>
                          );
                        })()}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-medium">
                          {target.prRepo}#{target.prNumber}
                          {target.prTitle ? ` — ${target.prTitle}` : ""}
                        </div>
                        <div className="text-muted-foreground text-xs">
                          {target.annotationCount} comment
                          {target.annotationCount === 1 ? "" : "s"} across{" "}
                          {target.fileCount} file
                          {target.fileCount === 1 ? "" : "s"}
                        </div>
                        {(target.status === "failed" ||
                          target.status === "partial") &&
                          hasText(target.error) && (
                            <div className="text-destructive mt-0.5 text-xs">
                              {target.error}
                            </div>
                          )}
                        {target.status === "partial" && target.partial && (
                          <div className="border-warning/30 bg-warning/10 mt-2 rounded-md border p-2 text-xs">
                            <div className="text-warning font-medium">
                              Review partially posted
                            </div>
                            <div className="text-muted-foreground mt-1">
                              This attempt posted{" "}
                              {target.partial.postedFileCommentCount} inline
                              comment
                              {target.partial.postedFileCommentCount === 1
                                ? ""
                                : "s"}
                              {target.partial.reviewBodyPosted
                                ? " and the general comment"
                                : ""}
                              .
                            </div>
                            {target.partial.failedFileComments.length > 0 && (
                              <>
                                <div className="text-muted-foreground mt-1">
                                  {target.partial.failedFileComments.length}{" "}
                                  inline comment
                                  {target.partial.failedFileComments.length ===
                                  1
                                    ? ""
                                    : "s"}{" "}
                                  failed:
                                </div>
                                <ul className="mt-1 space-y-1">
                                  {target.partial.failedFileComments.map(
                                    ({ comment, error }) => (
                                      <li
                                        key={`${comment.path}:${comment.line}:${comment.body}`}
                                        className="min-w-0"
                                      >
                                        <div className="font-mono break-all">
                                          {comment.path}:{comment.line}
                                        </div>
                                        <div
                                          className="text-foreground truncate"
                                          title={comment.body}
                                        >
                                          {comment.body}
                                        </div>
                                        <div className="text-destructive break-words">
                                          {error}
                                        </div>
                                      </li>
                                    )
                                  )}
                                </ul>
                                <CopyButton
                                  text={buildFailedCommentsMarkdown(
                                    target.partial
                                  )}
                                  variant="inline"
                                  label="Copy failed comments"
                                  className="mt-1"
                                />
                              </>
                            )}
                            {hasText(target.partial.reviewBodyError) && (
                              <div className="text-destructive mt-1 break-words">
                                {target.partial.reviewBodyError}
                              </div>
                            )}
                            {target.partial.approval === "failed" && (
                              <div className="text-destructive mt-1">
                                {target.partial.approvalError ??
                                  `Failed to approve ${mrLabel}.`}
                              </div>
                            )}
                            <div className="text-muted-foreground mt-1">
                              {describePartialRetry(target.partial, mrLabel)}
                            </div>
                            <div className="text-muted-foreground mt-1">
                              {recoveryPersistsRefresh
                                ? "You can close and reopen this dialog or refresh this tab; Plannotator keeps this narrowed retry in tab-scoped recovery storage."
                                : "You can close and reopen this dialog on this page. Keep the page open because tab-scoped refresh recovery is unavailable."}
                            </div>
                            {hasText(target.partial.recoveryFile) && (
                              <div className="text-muted-foreground mt-1">
                                Recovery copy:{" "}
                                <code className="text-foreground break-all">
                                  {target.partial.recoveryFile}
                                </code>
                              </div>
                            )}
                          </div>
                        )}
                        {target.status === "blocked" && renderCopyButton()}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Orphaned annotations */}
          {totalOrphans > 0 && (
            <div className="bg-warning/10 border-warning/20 mb-3 rounded-md border p-3">
              <div className="text-warning mb-1 text-xs font-medium tracking-wide uppercase">
                Cannot post inline ({totalOrphans})
              </div>
              {submission.orphans.map((group) => (
                <div
                  key={group.reason}
                  className="text-muted-foreground mb-2 text-xs"
                >
                  {group.reason === "full-stack"
                    ? `${group.annotations.length} finding${group.annotations.length === 1 ? "" : "s"} from full-stack view — line numbers don't map to a single ${mrLabel}'s diff.`
                    : `${group.annotations.length} annotation${group.annotations.length === 1 ? "" : "s"} not attributed to a specific ${mrLabel}.`}
                </div>
              ))}
              <div className="flex gap-2">
                {submission.orphans.map((group) => (
                  <CopyButton
                    key={group.reason}
                    text={group.markdown}
                    variant="inline"
                    label={
                      submission.orphans.length > 1
                        ? `Copy ${group.reason === "full-stack" ? "full-stack" : "unmapped"}`
                        : "Copy as Markdown"
                    }
                  />
                ))}
              </div>
            </div>
          )}

          {/* Open PR checkbox */}
          <label
            data-pn-touch-target
            className="text-muted-foreground mb-4 flex cursor-pointer items-center gap-2 text-sm select-none"
          >
            <input
              type="checkbox"
              checked={platformOpenPR}
              onChange={(e) => {
                onPlatformOpenPRChange(e.target.checked);
              }}
              className="border-border rounded"
            />
            View on {platformLabel} after submitting
          </label>
        </div>

        {/* Actions */}
        <div className="border-border/50 bg-card flex shrink-0 justify-end gap-2 border-t px-4 pt-3 pb-4 sm:px-6 sm:pb-6">
          <button
            type="button"
            data-pn-touch-target
            onClick={onCancel}
            disabled={isSubmitting}
            className="bg-muted text-muted-foreground hover:bg-muted/80 rounded-md px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            {hasPartial || hasBlocked ? "Close" : "Cancel"}
          </button>
          <button
            type="button"
            data-pn-touch-target
            onClick={onConfirm}
            disabled={
              isSubmitting ||
              hasBlocked ||
              (!hasTargets && !isApprove && !generalComment.trim()) ||
              allSucceeded
            }
            className={`rounded-md px-4 py-2 text-sm font-medium transition-opacity ${(() => {
              if (
                isSubmitting ||
                hasBlocked ||
                (!hasTargets && !isApprove && !generalComment.trim()) ||
                allSucceeded
              ) {
                return "bg-muted text-muted-foreground cursor-not-allowed opacity-50";
              }

              if (isApprove) {
                return "bg-success text-success-foreground hover:opacity-90";
              }

              return "bg-primary text-primary-foreground hover:opacity-90";
            })()}`}
          >
            {(() => {
              if (isSubmitting) {
                return "Posting...";
              }

              if (hasBlocked) {
                return "Retry blocked";
              }

              if (hasPartial) {
                return "Retry Unposted";
              }

              if (hasFailed) {
                return "Retry Failed";
              }

              if (isApprove) {
                return "Approve";
              }

              if (isRequestChanges) {
                return "Request Changes";
              }

              return "Post Comments";
            })()}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
  return renderDialog();
};
