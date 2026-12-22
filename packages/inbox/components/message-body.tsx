import type {
  InboxAttachment,
  InboxMessageWire,
  InboxProjectRepo,
} from "@plannotator/core/inbox-types";
import type {
  IndexedQuestion,
  QuestionAnswer,
  QuestionStatus,
} from "@plannotator/core/question-block";
import type { LocalLinkResolver } from "@plannotator/ui/components/local-link-context";
import { Viewer } from "@plannotator/ui/components/viewer";
import { parseMarkdownToBlocks } from "@plannotator/ui/utils/parser";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactElement } from "react";

import { inboxMessageImageBase, markTallImage } from "../images";
import { noCleanup, useLatest } from "../lifecycle";
import {
  NOT_ATTACHED_TITLE,
  attachmentDeepLink,
  attachmentDisplayPath,
  attachmentForLink,
  openAttachmentTitle,
  useRefRepo,
} from "../links";
import { hasText, noop } from "../values";

const NO_ANNOTATIONS: never[] = [];
/** An unsent pick's tag on its card (MessageBody's statusLabel). */
const NOT_SENT_STATUS = { label: "Not sent", tone: "open" } as const;

/** One message's text, with its question cards (exported for its DOM test). */
export const MessageBody = ({
  message,
  projectRoot,
  repo,
  onOpenAttachment,
  readOnly,
  answers,
  onPick,
  footerFor,
  recordingOf,
  onToggleDecision,
  onOpenDecision,
  renderReplacedCard,
  renderReplacesLine,
}: {
  message: InboxMessageWire;
  /** The thread's project root: relative links start there or at the message's own folder. */
  projectRoot: string;
  /** The project's git `origin` (the thread payload's `project.repo`): bare `#123` refs link into it. */
  repo?: InboxProjectRepo | null;
  /** A link in the body to one of this message's attachments was followed. */
  onOpenAttachment: (attachment: InboxAttachment) => void;
  readOnly: boolean;
  answers: ReadonlyMap<string, QuestionAnswer>;
  onPick: (key: string, answer: QuestionAnswer | null) => void;
  footerFor: (key: string) => string | null;
  /** The switch's state per question key (the stored one, or a click not yet saved). */
  recordingOf: (key: string) => boolean | undefined;
  onToggleDecision: (key: string, next: boolean) => void;
  onOpenDecision: (key: string, anchor: HTMLElement) => void;
  /** A superseded question's card in place of its answer card (the question's key and number), or undefined to keep it. */
  renderReplacedCard?: (
    key: string,
    number: number
  ) => ReactElement | undefined;
  /** The "Replaces …" line under a question's prompt, or null. */
  renderReplacesLine?: (key: string) => ReactElement | null;
}) => {
  const blocks = useMemo(
    () => parseMarkdownToBlocks(message.body, { frontmatter: false }),
    [message.body]
  );
  const refRepo = useRefRepo(repo);
  // A tall screenshot in the body shows its top, cropped like the gallery's
  // (inbox.css); a click still opens it whole.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return noCleanup;
    }
    const onLoad = (event: Event) => {
      if (event.target instanceof HTMLImageElement) {
        markTallImage(event.target);
      }
    };
    for (const img of body.querySelectorAll("img")) {
      if (img.complete) {
        markTallImage(img);
      }
    }
    // Load does not bubble: a capture listener on the body hears every image in it.
    body.addEventListener("load", onLoad, true);
    return () => {
      body.removeEventListener("load", onLoad, true);
    };
  }, []);
  // A link to a file this message attached opens it beside the thread; any
  // other local link is inert text (links.ts). Kept stable across renders,
  // so raw-HTML blocks do not redraw their links on every pick.

  const openRef = useLatest(onOpenAttachment);
  const resolveLocalLink = useCallback<LocalLinkResolver>(
    (href) => {
      const attachment = attachmentForLink(href, {
        attachments: message.attachments ?? [],
        root: projectRoot,
        base: message.base_path ?? null,
      });
      if (!attachment) {
        return { kind: "unavailable", title: NOT_ATTACHED_TITLE };
      }
      return {
        kind: "open",
        title: openAttachmentTitle(
          attachmentDisplayPath(attachment, projectRoot)
        ),
        href: attachmentDeepLink(message.thread_id, attachment.id),
        open: () => {
          openRef.current(attachment);
        },
      };
    },
    [
      message.attachments,
      message.base_path,
      message.thread_id,
      projectRoot,
      openRef,
    ]
  );
  const renderFooter = useCallback(
    (question: IndexedQuestion) => {
      const text = footerFor(question.question.key);
      return hasText(text) ? <span className="ib-qfoot-st">{text}</span> : null;
    },
    [footerFor]
  );
  // Every question carries the tag (the record's 3.1): its switch is kept on
  // the question record (on by default where the block says `Decision: when
  // answered`, off elsewhere); a linked decision (`Decision: [statement](url)`)
  // is already recorded and keeps its own tag.
  const recording = useCallback(
    (question: IndexedQuestion) =>
      question.question.decision
        ? undefined
        : recordingOf(question.question.key),
    [recordingOf]
  );
  // Replaced questions: the host's Quiet card in place of the answer card, and
  // the newer card's "Replaces …" line.
  const questionCard = useMemo(
    () =>
      renderReplacedCard &&
      (({ question, number }: IndexedQuestion) =>
        renderReplacedCard(question.key, number)),
    [renderReplacedCard]
  );
  const belowPrompt = useMemo(
    () =>
      renderReplacesLine &&
      (({ question }: IndexedQuestion) => renderReplacesLine(question.key)),
    [renderReplacesLine]
  );

  // Read-only per question: a sent answer's tag is a plain tag while an open
  // question in the same message keeps its switch and card.
  const locked = useCallback(
    (question: IndexedQuestion) => {
      const wire = message.questions?.find(
        (q) => q.key === question.question.key
      );
      return (
        wire !== undefined &&
        (wire.state === "sent" || wire.decision_id !== null)
      );
    },
    [message.questions]
  );

  // A pick not sent yet tags its card "Not sent", not "Answered" (the footer says when it was picked);
  // a sent answer, and a question a Mark read closed, keep the card's own tag.
  const statusLabel = useCallback(
    (question: IndexedQuestion, status: QuestionStatus) => {
      const wire = message.questions?.find(
        (q) => q.key === question.question.key
      );
      return (status === "answered" || status === "skipped") &&
        (wire?.state === "open" || wire?.state === "picked")
        ? NOT_SENT_STATUS
        : undefined;
    },
    [message.questions]
  );

  return (
    <div className="ib-body" data-message-id={message.id} ref={bodyRef}>
      <Viewer
        blocks={blocks}
        markdown={message.body}
        annotations={NO_ANNOTATIONS}
        onAddAnnotation={noop}
        onSelectAnnotation={noop}
        selectedAnnotationId={null}
        mode="selection"
        taterMode={false}
        maxWidth={null}
        stickyActions={false}
        disableCodePathValidation
        imageBaseDir={inboxMessageImageBase(message.id)}
        resolveLocalLink={resolveLocalLink}
        refRepo={refRepo}
        answerOnly
        readOnly={readOnly}
        questionAnswers={answers}
        onAnswerQuestion={(_blockId, answer, key) => {
          onPick(key, answer);
        }}
        renderQuestionFooter={renderFooter}
        questionDecisionScope="any"
        questionDecisionRecording={recording}
        onToggleQuestionDecisionRecording={onToggleDecision}
        onOpenQuestionDecision={onOpenDecision}
        questionDecisionLocked={locked}
        questionStatusLabel={statusLabel}
        renderQuestionCard={questionCard}
        renderQuestionBelowPrompt={belowPrompt}
      />
    </div>
  );
};
