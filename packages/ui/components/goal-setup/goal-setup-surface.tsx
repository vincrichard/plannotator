import type {
  GoalSetupBundle,
  GoalSetupFactResult,
  GoalSetupFactsBundle,
  GoalSetupInterviewBundle,
  GoalSetupQuestion,
  GoalSetupQuestionAnswer,
} from "@plannotator/core/goal-setup";
import { isRecord } from "@plannotator/core/project";
import {
  Check,
  ChevronDown,
  Copy,
  Edit3,
  MessageSquare,
  Plus,
  TestTube2,
  Trash2,
  X,
} from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { copyTextToClipboard } from "../../utils/clipboard";
import {
  isPresent,
  decimalPrefix,
  hasText,
  nonEmpty,
} from "../../utils/values";
import { CommentPopover } from "../comment-popover";
import { ConfirmDialog } from "../confirm-dialog";
import { Button } from "../core/button";
import { Textarea } from "../core/textarea";

interface GoalSetupSurfaceProps {
  bundle: GoalSetupBundle;
  maxWidth?: number | null;
  onSubmitted?: () => void;
  onActionStateChange?: (state: GoalSetupActionState) => void;
}

type SubmitState = "idle" | "submitting" | "submitted" | "error";

export interface GoalSetupSurfaceHandle {
  submit: () => void;
}

export interface GoalSetupActionState {
  canSubmit: boolean;
  isSubmitting: boolean;
  submitted: boolean;
  submitLabel: string;
}

const cx = (...classes: (string | false | null | undefined)[]): string =>
  classes.filter(Boolean).join(" ");

const submitGoalSetup = async (payload: unknown): Promise<void> => {
  const response = await fetch("/api/goal-setup/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    let message = "Submission failed";
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && typeof body.error === "string") {
        message = body.error;
      }
    } catch {
      // Keep the generic message.
    }
    throw new Error(message);
  }
};

const copyGoalSetupText = async (text: string): Promise<void> => {
  let writeError: unknown;
  try {
    const clipboardWrite = navigator.clipboard?.writeText(text);
    if (isPresent(clipboardWrite)) {
      await clipboardWrite;
      return;
    }
  } catch (error) {
    writeError = error;
  }
  // Clipboard API absent or rejected: try the legacy copy-event fallback.
  if (await copyTextToClipboard(text)) {
    return;
  }
  // All strategies failed. When the API existed but rejected, surface its
  // real error; use the generic message only when the API was absent.
  if (writeError instanceof Error) {
    throw writeError;
  }
  throw new Error("Clipboard is unavailable in this browser");
};

const useGoalSetupCopy = (onError: (message: string) => void) => {
  const [copied, setCopied] = useState<string | null>(null);

  useEffect((): (() => void) | undefined => {
    if (!hasText(copied)) {
      return undefined;
    }
    const timeout = window.setTimeout(() => {
      setCopied(null);
    }, 1400);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [copied]);

  const copy = useCallback(
    async (id: string, text: string) => {
      try {
        await copyGoalSetupText(text);
        onError("");
        setCopied(id);
      } catch (error) {
        onError(error instanceof Error ? error.message : "Copy failed");
      }
    },
    [onError]
  );

  return { copied, copy };
};

export const GoalSetupSurface = React.forwardRef<
  GoalSetupSurfaceHandle,
  GoalSetupSurfaceProps
>(({ bundle, maxWidth = 880, onSubmitted, onActionStateChange }, ref) => (
  <div
    className="w-full"
    style={
      maxWidth === null || maxWidth === undefined ? undefined : { maxWidth }
    }
  >
    {bundle.stage === "interview" ? (
      <InterviewSurface
        ref={ref}
        bundle={bundle}
        onSubmitted={onSubmitted}
        onActionStateChange={onActionStateChange}
      />
    ) : (
      <FactsSurface
        ref={ref}
        bundle={bundle}
        onSubmitted={onSubmitted}
        onActionStateChange={onActionStateChange}
      />
    )}
  </div>
));
GoalSetupSurface.displayName = "GoalSetupSurface";

const emptyQuestionAnswer = (questionId: string): GoalSetupQuestionAnswer => ({
  questionId,
  selectedOptionIds: [],
  customAnswer: "",
  note: "",
  answer: "",
  completed: false,
});

const InterviewSurface = React.forwardRef<
  GoalSetupSurfaceHandle,
  {
    bundle: GoalSetupInterviewBundle;
    onSubmitted?: (() => void) | undefined;
    onActionStateChange?: ((state: GoalSetupActionState) => void) | undefined;
  }
>(({ bundle, onSubmitted, onActionStateChange }, ref) => {
  const [answers, setAnswers] = useState<
    Record<string, GoalSetupQuestionAnswer>
  >(() =>
    Object.fromEntries(
      bundle.questions.map((question) => [
        question.id,
        emptyQuestionAnswer(question.id),
      ])
    )
  );
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(
    () => bundle.questions[0]?.id ?? null
  );
  const [skippedIds, setSkippedIds] = useState<Set<string>>(new Set());
  const [noteOpenForId, setNoteOpenForId] = useState<string | null>(null);
  const [recommendationActionForId, setRecommendationActionForId] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const questionRefs = useRef(new Map<string, HTMLDivElement>());
  const didAutoFocus = useRef(false);
  const [submitState, setSubmitState] = useState<SubmitState>("idle");
  const [error, setError] = useState("");
  const { copied, copy } = useGoalSetupCopy(setError);

  const focusQuestionControl = useCallback(
    (questionId: string, options?: { scroll?: boolean }) => {
      requestAnimationFrame(() => {
        const row = questionRefs.current.get(questionId);
        if (!row) {
          return;
        }
        if (options?.scroll === true) {
          row.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        const focusTarget =
          row.querySelector<HTMLElement>(".goal-answer-focus");
        if (focusTarget) {
          requestAnimationFrame(() => {
            focusTarget.focus();
          });
        }
      });
    },
    []
  );

  useEffect(() => {
    if (didAutoFocus.current || !hasText(activeQuestionId)) {
      return;
    }
    didAutoFocus.current = true;
    focusQuestionControl(activeQuestionId);
  }, [activeQuestionId, focusQuestionControl]);

  const answerList = useMemo(
    () =>
      bundle.questions.map((question) => {
        const answer = answers[question.id] ?? emptyQuestionAnswer(question.id);
        const completed = hasAnswer(question, answer);
        return {
          ...answer,
          answer: buildAnswerText(question, answer),
          completed,
          skipped: skippedIds.has(question.id) && !completed,
        };
      }),
    [answers, bundle.questions, skippedIds]
  );

  const completedCount = answerList.filter((answer) => answer.completed).length;
  const [showIncompleteWarning, setShowIncompleteWarning] = useState(false);

  const copyInterviewJson = useCallback(() => {
    void copy(
      "interview-json",
      JSON.stringify(buildInterviewCopyPayload(bundle, answerList), null, 2)
    );
  }, [answerList, bundle, copy]);

  const copyInterviewMarkdown = useCallback(() => {
    void copy(
      "interview-markdown",
      formatInterviewMarkdown(bundle, answerList)
    );
  }, [answerList, bundle, copy]);

  const incompleteQuestions = useMemo(
    () =>
      bundle.questions.filter(
        (q) =>
          q.required !== false &&
          !hasAnswer(q, answers[q.id] ?? emptyQuestionAnswer(q.id)) &&
          !skippedIds.has(q.id)
      ),
    [bundle.questions, answers, skippedIds]
  );
  const skippedQuestions = useMemo(
    () =>
      bundle.questions.filter(
        (q) =>
          skippedIds.has(q.id) &&
          !hasAnswer(q, answers[q.id] ?? emptyQuestionAnswer(q.id))
      ),
    [bundle.questions, answers, skippedIds]
  );

  const updateAnswer = useCallback(
    (questionId: string, patch: Partial<GoalSetupQuestionAnswer>) => {
      const answerFieldsChanged =
        Object.hasOwn(patch, "answer") ||
        Object.hasOwn(patch, "customAnswer") ||
        Object.hasOwn(patch, "selectedOptionIds");
      setAnswers((current) => ({
        ...current,
        [questionId]: {
          ...(current[questionId] ?? emptyQuestionAnswer(questionId)),
          ...patch,
        },
      }));
      setSkippedIds((current) => {
        if (!answerFieldsChanged || !current.has(questionId)) {
          return current;
        }
        const next = new Set(current);
        next.delete(questionId);
        return next;
      });
    },
    []
  );

  const doSubmit = async () => {
    if (submitState === "submitting") {
      return;
    }
    setShowIncompleteWarning(false);
    setSubmitState("submitting");
    setError("");
    try {
      await submitGoalSetup({
        stage: "interview",
        title: bundle.title,
        goalSlug: bundle.goalSlug,
        answers: answerList,
      });
      setSubmitState("submitted");
      onSubmitted?.();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Submission failed");
      setSubmitState("error");
    }
  };

  const handleSubmit = () => {
    if (submitState === "submitting") {
      return;
    }
    if (incompleteQuestions.length > 0 || skippedQuestions.length > 0) {
      setShowIncompleteWarning(true);
      return;
    }
    void doSubmit();
  };

  const handleSubmitRef = useRef(handleSubmit);
  React.useLayoutEffect(() => {
    handleSubmitRef.current = handleSubmit;
  });

  React.useImperativeHandle(
    ref,
    () => ({
      submit: () => {
        handleSubmitRef.current();
      },
    }),
    []
  );

  useEffect(() => {
    onActionStateChange?.({
      canSubmit: true,
      isSubmitting: submitState === "submitting",
      submitted: submitState === "submitted",
      submitLabel: "Submit Answers",
    });
  }, [onActionStateChange, submitState]);

  const advance = useCallback(
    (delta: 1 | -1) => {
      const ids = bundle.questions.map((q) => q.id);
      if (ids.length === 0) {
        return;
      }
      const currentIndex = hasText(activeQuestionId)
        ? ids.indexOf(activeQuestionId)
        : -1;
      const getNextIndex = () => {
        if (currentIndex === -1) {
          if (delta === 1) {
            return 0;
          }
          return ids.length - 1;
        }
        return Math.max(0, Math.min(ids.length - 1, currentIndex + delta));
      };
      const nextIndex = getNextIndex();
      const nextId = ids[nextIndex];
      if (nextId === undefined) {
        return;
      }
      setActiveQuestionId(nextId);
      focusQuestionControl(nextId, { scroll: true });
    },
    [bundle.questions, activeQuestionId, focusQuestionControl]
  );

  const skipQuestion = useCallback(
    (questionId: string) => {
      setSkippedIds((current) => new Set([...current, questionId]));
      advance(1);
    },
    [advance]
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Ctrl+letter shortcuts — work from anywhere, including inside text fields
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        hasText(activeQuestionId)
      ) {
        const key = event.key.toLowerCase();
        if (key === "u") {
          event.preventDefault();
          setRecommendationActionForId({
            id: activeQuestionId,
            nonce: Date.now(),
          });
          return;
        }
        if (key === "k") {
          event.preventDefault();
          skipQuestion(activeQuestionId);
          return;
        }
        if (key === "j") {
          event.preventDefault();
          setNoteOpenForId(activeQuestionId);
          requestAnimationFrame(() => {
            const row = questionRefs.current.get(activeQuestionId);
            const noteInput = row?.querySelector<HTMLElement>(
              ".goal-note-textarea"
            );
            if (noteInput) {
              requestAnimationFrame(() => {
                noteInput.focus();
              });
            }
          });
          return;
        }
      }

      // Escape — blur current input so shortcuts work again
      const handleFocusKey = () => {
        if (event.key === "Escape") {
          const el = event.target;
          if (
            el instanceof HTMLElement &&
            (el.tagName === "INPUT" || el.tagName === "TEXTAREA")
          ) {
            event.preventDefault();
            el.blur();
          }
          return;
        }

        // Tab / Shift+Tab — advance between questions
        if (event.key === "Tab") {
          const { target } = event;
          if (!(target instanceof HTMLElement)) {
            return;
          }
          if (!target.closest(".goal-row")) {
            return;
          }
          event.preventDefault();
          advance(event.shiftKey ? -1 : 1);
        }
      };
      if (event.key === "Escape" || event.key === "Tab") {
        handleFocusKey();
        return;
      }

      // Number keys — toggle options on the active question
      const handleOptionKey = () => {
        if (!hasText(activeQuestionId)) {
          return;
        }
        const editing = () => {
          const el = event.target;
          return (
            el instanceof HTMLElement &&
            (el.tagName === "INPUT" ||
              el.tagName === "TEXTAREA" ||
              el.isContentEditable)
          );
        };
        if (editing()) {
          return;
        }

        const activeQuestion = bundle.questions.find(
          (q) => q.id === activeQuestionId
        );
        if (!activeQuestion?.options || activeQuestion.options.length === 0) {
          return;
        }
        const mode = nonEmpty(activeQuestion.answerMode) ?? "text";
        const isMulti = mode === "multi" || mode === "multi-custom";

        // "/" — focus the custom input for the active question
        const focusCustom = () =>
          event.key === "/" &&
          (mode === "custom" ||
            mode === "single-custom" ||
            mode === "multi-custom");
        if (focusCustom()) {
          event.preventDefault();
          const row = questionRefs.current.get(activeQuestionId);
          const customInput =
            row?.querySelector<HTMLElement>(".goal-custom-input");
          customInput?.focus();
          return;
        }

        const digit = decimalPrefix(event.key);
        if (
          Number.isNaN(digit) ||
          digit < 1 ||
          digit > activeQuestion.options.length
        ) {
          return;
        }
        event.preventDefault();

        const option = activeQuestion.options[digit - 1];
        if (!option) {
          return;
        }
        const current =
          answers[activeQuestionId] ?? emptyQuestionAnswer(activeQuestionId);
        if (isMulti) {
          updateAnswer(activeQuestionId, {
            selectedOptionIds: current.selectedOptionIds.includes(option.id)
              ? current.selectedOptionIds.filter((id) => id !== option.id)
              : [...current.selectedOptionIds, option.id],
          });
        } else {
          updateAnswer(activeQuestionId, {
            selectedOptionIds: current.selectedOptionIds.includes(option.id)
              ? []
              : [option.id],
            customAnswer: "",
          });
        }
      };
      handleOptionKey();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    advance,
    activeQuestionId,
    bundle.questions,
    answers,
    updateAnswer,
    skipQuestion,
  ]);

  return (
    <section className="w-full">
      <ConfirmDialog
        isOpen={showIncompleteWarning}
        onClose={() => {
          setShowIncompleteWarning(false);
        }}
        onConfirm={(...args) => {
          void doSubmit(...args);
        }}
        variant="warning"
        title="Submit with incomplete answers?"
        message={
          <>
            {skippedQuestions.length > 0 && (
              <span>
                {skippedQuestions.length} skipped question
                {skippedQuestions.length === 1 ? "" : "s"} will be sent as
                skipped, including any notes.{" "}
              </span>
            )}
            {incompleteQuestions.length > 0 && (
              <span>
                {incompleteQuestions.length} required question
                {incompleteQuestions.length === 1 ? "" : "s"}{" "}
                {incompleteQuestions.length === 1 ? "is" : "are"} still
                unanswered.{" "}
              </span>
            )}
            <span>The agent will work with whatever you&apos;ve provided.</span>
          </>
        }
        confirmText="Submit anyway"
        cancelText="Go back"
        showCancel
      />

      <div
        className="goal-shell"
        data-has-active={activeQuestionId === null ? "false" : "true"}
      >
        <header className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-muted-foreground text-[10px] font-medium tracking-[0.14em] uppercase">
              Goal interview
            </div>
            <h1 className="text-foreground mt-0.5 truncate text-lg leading-tight font-medium">
              {nonEmpty(bundle.title) ?? "Answer the setup questions"}
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1">
              <GoalCopyButton
                onClick={copyInterviewJson}
                copied={copied === "interview-json"}
                format="JSON"
                title="Copy all questions and answers as raw JSON"
              />
              <GoalCopyButton
                onClick={copyInterviewMarkdown}
                copied={copied === "interview-markdown"}
                format="Markdown"
                title="Copy all questions and answers as markdown"
              />
            </div>
            <div className="text-muted-foreground font-mono text-[11px]">
              {completedCount}/{bundle.questions.length} answered
            </div>
          </div>
        </header>

        {error && (
          <div className="border-destructive/30 bg-destructive/10 text-destructive mb-3 rounded-md border px-3 py-2 text-xs">
            {error}
          </div>
        )}
        {bundle.questions.map((question) => {
          const answer =
            answers[question.id] ?? emptyQuestionAnswer(question.id);
          const isActive = activeQuestionId === question.id;
          const complete = hasAnswer(question, answer);
          const skipped = skippedIds.has(question.id) && !complete;
          const noteSummary = answer.note?.trim();
          const getSummary = () => {
            if (skipped) {
              if (hasText(noteSummary)) {
                return `Skipped · ${noteSummary}`;
              }
              return "Skipped";
            }
            if (complete) {
              return buildAnswerText(question, answer)
                .replaceAll(/\s*\n+\s*/gu, " · ")
                .trim();
            }
            return "";
          };
          const summary = getSummary();

          return (
            <div
              key={question.id}
              ref={(node) => {
                if (node) {
                  questionRefs.current.set(question.id, node);
                } else {
                  questionRefs.current.delete(question.id);
                }
              }}
              className={cx(
                "goal-row",
                isActive && "active",
                complete && "answered",
                skipped && "skipped"
              )}
            >
              <button
                type="button"
                onClick={() => {
                  setActiveQuestionId((current) =>
                    current === question.id ? null : question.id
                  );
                }}
                tabIndex={-1}
                aria-expanded={isActive}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-left focus-visible:outline-none"
              >
                <StatusDot complete={complete} skipped={skipped} />
                <span className="min-w-0 flex-1">
                  <span className="text-foreground block text-[13.5px] leading-snug font-medium">
                    {question.prompt}
                  </span>
                  {!isActive && summary && (
                    <span
                      className={cx(
                        "mt-0.5 block truncate text-[12px] leading-snug",
                        skipped ? "text-warning" : "text-muted-foreground"
                      )}
                    >
                      {summary}
                    </span>
                  )}
                </span>
                {question.required === false && !complete && !skipped && (
                  <span className="text-muted-foreground shrink-0 text-[9px] font-medium tracking-wider uppercase">
                    opt
                  </span>
                )}
                {skipped && (
                  <Check className="text-warning h-3.5 w-3.5 shrink-0" />
                )}
                {complete && !skipped && (
                  <Check className="text-success/85 h-3.5 w-3.5 shrink-0" />
                )}
                <ChevronDown
                  className={cx(
                    "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                    isActive && "rotate-180"
                  )}
                />
              </button>

              <div className={cx("goal-question-body", isActive && "expanded")}>
                <div className="goal-question-body-inner">
                  <div className="goal-row-divider" />
                  <QuestionAnswerControls
                    question={question}
                    answer={answer}
                    onChange={(patch) => {
                      updateAnswer(question.id, patch);
                    }}
                    noteOpen={noteOpenForId === question.id}
                    onNoteOpenChange={(open) => {
                      setNoteOpenForId(open ? question.id : null);
                    }}
                    onSkip={() => {
                      skipQuestion(question.id);
                    }}
                    recommendationCommand={
                      recommendationActionForId?.id === question.id
                        ? recommendationActionForId
                        : null
                    }
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <GoalShortcutPill />
    </section>
  );
});
InterviewSurface.displayName = "InterviewSurface";

const QuestionAnswerControls: React.FC<{
  question: GoalSetupQuestion;
  answer: GoalSetupQuestionAnswer;
  onChange: (patch: Partial<GoalSetupQuestionAnswer>) => void;
  noteOpen: boolean;
  onNoteOpenChange: (open: boolean) => void;
  onSkip: () => void;
  recommendationCommand: { nonce: number } | null;
}> = ({
  question,
  answer,
  onChange,
  noteOpen,
  onNoteOpenChange,
  onSkip,
  recommendationCommand,
}) => {
  const mode = nonEmpty(question.answerMode) ?? "text";
  const options = nonEmpty(question.options) ?? [];
  const supportsOptions =
    mode === "single" ||
    mode === "multi" ||
    mode === "single-custom" ||
    mode === "multi-custom";
  const supportsCustom =
    mode === "custom" || mode === "single-custom" || mode === "multi-custom";
  const supportsText = mode === "text";
  const isMulti = mode === "multi" || mode === "multi-custom";
  const textValue = supportsText ? answer.answer : answer.customAnswer;
  const showTextArea = supportsText || mode === "custom";
  const showCustomOption = supportsOptions && supportsCustom;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const hasAnyAnswer = hasAnswer(question, answer);
  const canUseRecommendation =
    showTextArea ||
    supportsCustom ||
    Boolean(question.recommendedOptionIds?.length);

  const noteOpenRef = useRef(noteOpen);
  React.useLayoutEffect(() => {
    noteOpenRef.current = noteOpen;
  });
  const onNoteOpenChangeRef = useRef(onNoteOpenChange);
  React.useLayoutEffect(() => {
    onNoteOpenChangeRef.current = onNoteOpenChange;
  });

  useEffect(() => {
    if (hasText(answer.note) && !noteOpenRef.current) {
      onNoteOpenChangeRef.current(true);
    }
  }, [answer.note]);

  const toggleOption = (optionId: string) => {
    if (isMulti) {
      onChange({
        selectedOptionIds: answer.selectedOptionIds.includes(optionId)
          ? answer.selectedOptionIds.filter((id) => id !== optionId)
          : [...answer.selectedOptionIds, optionId],
      });
      return;
    }
    onChange({
      selectedOptionIds: answer.selectedOptionIds.includes(optionId)
        ? []
        : [optionId],
      customAnswer: "",
    });
  };

  const updateTextValue = (value: string) => {
    if (supportsText) {
      onChange({ answer: value });
    } else {
      onChange({ customAnswer: value });
    }
  };

  const updateCustomOption = (value: string) => {
    onChange({
      customAnswer: value,
      ...(mode === "single-custom" && value.trim()
        ? { selectedOptionIds: [] }
        : {}),
    });
  };

  const applyRecommendation = () => {
    const patch: Partial<GoalSetupQuestionAnswer> = {};
    const hasRecommendedOptions =
      Boolean(question.recommendedOptionIds?.length) && supportsOptions;
    const firstRecommendedOption = question.recommendedOptionIds?.[0];
    if (
      question.recommendedOptionIds &&
      question.recommendedOptionIds.length > 0 &&
      firstRecommendedOption !== undefined &&
      supportsOptions
    ) {
      patch.selectedOptionIds = isMulti
        ? question.recommendedOptionIds
        : [firstRecommendedOption];
      if (!isMulti) {
        patch.customAnswer = "";
      }
    }
    if (hasText(question.recommendedAnswer)) {
      if (supportsText) {
        patch.answer = question.recommendedAnswer;
      } else if (mode === "custom") {
        patch.customAnswer = question.recommendedAnswer;
      } else if (supportsCustom && !hasRecommendedOptions) {
        patch.customAnswer = question.recommendedAnswer;
        if (mode === "single-custom") {
          patch.selectedOptionIds = [];
        }
      }
    }
    if (Object.keys(patch).length === 0) {
      return;
    }
    onChange(patch);
    if (showTextArea) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  };

  const applyRecommendationRef = useRef(applyRecommendation);
  React.useLayoutEffect(() => {
    applyRecommendationRef.current = applyRecommendation;
  });
  const recommendationNonce = recommendationCommand?.nonce;

  useEffect(() => {
    if (recommendationNonce === undefined) {
      return;
    }
    applyRecommendationRef.current();
  }, [recommendationNonce]);

  const renderNote = () => (
    <div className="mt-3">
      {noteOpen ? (
        <div className="bg-muted/25 rounded-md p-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-muted-foreground text-[10px] font-medium tracking-wider uppercase">
              Note
            </span>
            <button
              type="button"
              onClick={() => {
                onChange({ note: "" });
                onNoteOpenChange(false);
              }}
              className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex h-6 w-6 items-center justify-center rounded"
              title="Remove note"
              aria-label="Remove note"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <Textarea
            value={answer.note ?? ""}
            onChange={(event) => {
              onChange({ note: event.target.value });
            }}
            placeholder="Add context, constraints, or questions for the agent"
            className="goal-note-textarea min-h-16 border-0 bg-transparent focus:ring-0"
          />
          <div className="mt-2 flex justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={onSkip}>
              {hasText(answer.note?.trim()) ? "Skip with note" : "Skip"}
              <ChevronDown className="h-3 w-3 -rotate-90" />
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onNoteOpenChange(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add note
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onSkip}>
            Skip
            <ChevronDown className="h-3 w-3 -rotate-90" />
          </Button>
        </div>
      )}
    </div>
  );
  const renderAnswerInput = () =>
    showTextArea && (
      <Textarea
        ref={textareaRef}
        value={textValue}
        onChange={(event) => {
          updateTextValue(event.target.value);
        }}
        placeholder={nonEmpty(question.recommendedAnswer) ?? "Type your answer"}
        className="goal-answer-focus"
      />
    );
  const renderAnswerOptions = () =>
    supportsOptions &&
    options.length > 0 && (
      <div className="mb-2.5 space-y-0.5">
        {options.map((option, optionIndex) => {
          const selected = answer.selectedOptionIds.includes(option.id);
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                toggleOption(option.id);
              }}
              className={cx(
                "goal-answer-focus flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left transition-colors",
                selected
                  ? "bg-primary/10 text-foreground"
                  : "text-foreground/85 hover:bg-muted/30"
              )}
            >
              <span
                className={cx(
                  "flex h-3.5 w-3.5 flex-none items-center justify-center transition-colors",
                  isMulti ? "rounded-sm" : "rounded-full",
                  selected
                    ? "bg-primary text-primary-foreground"
                    : "border-[1.5px] border-muted-foreground/35"
                )}
              >
                {selected && <Check className="h-2 w-2" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1 text-[13px] leading-snug">
                <span className="font-medium">{option.label}</span>
                {hasText(option.description) && (
                  <span className="text-muted-foreground">
                    {" "}
                    — {option.description}
                  </span>
                )}
              </span>
              <kbd className="goal-shortcut-pill border-border/40 bg-muted/40 text-muted-foreground ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px]">
                {optionIndex + 1}
              </kbd>
            </button>
          );
        })}
        {showCustomOption && (
          <label
            className={cx(
              "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 transition-colors",
              answer.customAnswer.trim() ? "bg-primary/10" : "hover:bg-muted/30"
            )}
          >
            <span
              className={cx(
                "flex h-3.5 w-3.5 flex-none items-center justify-center transition-colors",
                isMulti ? "rounded-sm" : "rounded-full",
                answer.customAnswer.trim()
                  ? "bg-primary text-primary-foreground"
                  : "border-[1.5px] border-muted-foreground/35"
              )}
            >
              {answer.customAnswer.trim() ? (
                <Check className="h-2 w-2" strokeWidth={3} />
              ) : (
                <Plus className="h-2 w-2" strokeWidth={3} />
              )}
            </span>
            <input
              value={answer.customAnswer}
              onChange={(event) => {
                updateCustomOption(event.target.value);
              }}
              placeholder="Other…"
              className="goal-answer-focus goal-custom-input text-foreground placeholder:text-muted-foreground/50 min-w-0 flex-1 bg-transparent text-[13px] leading-snug outline-none"
            />
            <kbd className="goal-shortcut-pill border-border/40 bg-muted/40 text-muted-foreground ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px]">
              /
            </kbd>
          </label>
        )}
      </div>
    );
  const renderRecommendation = () =>
    (hasText(question.recommendedAnswer) ||
      (question.recommendedOptionIds?.length ?? 0) > 0) &&
    !hasAnyAnswer && (
      <div className="bg-muted/30 mb-2.5 flex items-start gap-2.5 rounded-md px-3 py-2">
        <div className="min-w-0 flex-1">
          <RecommendedBadge label="Recommended" />
          <p className="text-muted-foreground mt-1 text-[13px] leading-relaxed">
            {nonEmpty(question.recommendedAnswer) ??
              (question.recommendedOptionIds ?? [])
                .map(
                  (id) =>
                    question.options?.find((o) => o.id === id)?.label ?? id
                )
                .join(", ")}
          </p>
        </div>
        {canUseRecommendation && (
          <button
            type="button"
            onClick={applyRecommendation}
            className="bg-primary/15 text-primary hover:bg-primary/25 mt-0.5 shrink-0 rounded-md px-2.5 py-1 text-[12px] font-medium"
          >
            Use
          </button>
        )}
      </div>
    );
  return (
    <div className="px-3 pt-2.5 pb-3">
      {hasText(question.description) && (
        <p className="text-muted-foreground mb-2.5 text-[12.5px] leading-snug">
          {question.description}
        </p>
      )}
      {renderRecommendation()}

      {renderAnswerOptions()}

      {renderAnswerInput()}

      {renderNote()}
    </div>
  );
};

const FACTS_HELP_ITEMS = [
  {
    icon: Check,
    label: "Accept",
    color: "text-success",
    description:
      "Mark a fact as accepted. Accepted facts become part of the final fact sheet.",
  },
  {
    icon: Edit3,
    label: "Edit",
    color: "text-primary",
    description:
      "Edit the fact text before accepting. Click again to finish editing.",
  },
  {
    icon: MessageSquare,
    label: "Comment",
    color: "text-primary",
    description:
      "Add a note or context to a fact. The agent sees your comments alongside the fact.",
  },
  {
    icon: TestTube2,
    label: "Auto-verify",
    color: "text-primary",
    description:
      "Flag this fact for automated verification. The agent will write concrete test checks for flagged facts in the plan.",
  },
  {
    icon: Trash2,
    label: "Remove",
    color: "text-destructive",
    description:
      "Remove a fact entirely. It won't appear in the final fact sheet or plan.",
  },
];

const FactsSurface = React.forwardRef<
  GoalSetupSurfaceHandle,
  {
    bundle: GoalSetupFactsBundle;
    onSubmitted?: (() => void) | undefined;
    onActionStateChange?: ((state: GoalSetupActionState) => void) | undefined;
  }
>(({ bundle, onSubmitted, onActionStateChange }, ref) => {
  // Product choice: facts stay visible after acceptance so later review passes keep context.
  // `showAccepted` is legacy model state and does not hide rows in this surface.
  const [facts, setFacts] = useState<GoalSetupFactResult[]>(() =>
    bundle.facts.map((fact) => ({
      id: fact.id,
      text: fact.text,
      accepted: fact.accepted,
      removed: fact.removed,
      ...(fact.comment === undefined ? {} : { comment: fact.comment }),
      automatedVerification: fact.automatedVerification,
      ...(fact.recommendedAutomatedVerification === undefined
        ? {}
        : {
            recommendedAutomatedVerification:
              fact.recommendedAutomatedVerification,
          }),
    }))
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [commentTarget, setCommentTarget] = useState<{
    id: string;
    anchor: HTMLButtonElement;
  } | null>(null);
  const commentingId = commentTarget?.id ?? null;
  const [showHelp, setShowHelp] = useState(false);
  const [submitState, setSubmitState] = useState<SubmitState>("idle");
  const [error, setError] = useState("");
  const { copied, copy } = useGoalSetupCopy(setError);
  const commentDrafts = useRef(new Map<string, string>());

  const liveFacts = facts.filter((fact) => !fact.removed);
  const acceptedCount = liveFacts.filter((fact) => fact.accepted).length;
  const commentingFact = hasText(commentingId)
    ? facts.find((fact) => fact.id === commentingId)
    : undefined;
  const commentingAnchor = commentTarget?.anchor;

  const updateFact = useCallback(
    (id: string, patch: Partial<GoalSetupFactResult>) => {
      setFacts((current) =>
        current.map((fact) => (fact.id === id ? { ...fact, ...patch } : fact))
      );
    },
    []
  );

  const withOpenCommentDraft = useCallback(
    (sourceFacts: GoalSetupFactResult[]) => {
      if (!hasText(commentingId)) {
        return sourceFacts;
      }
      const draft = commentDrafts.current.get(commentingId);
      if (draft === undefined) {
        return sourceFacts;
      }
      return sourceFacts.map((fact) =>
        fact.id === commentingId
          ? { ...fact, comment: draft.trim() ? draft : "" }
          : fact
      );
    },
    [commentingId]
  );

  const submitFacts = useCallback(
    async (nextFacts = facts) => {
      if (submitState === "submitting") {
        return;
      }
      const factsToSubmit = withOpenCommentDraft(nextFacts);
      const blankFact = factsToSubmit.find(
        (fact) => !fact.removed && !fact.text.trim()
      );
      if (blankFact) {
        setError(
          "Fact text cannot be empty. Edit the blank fact or remove it before submitting."
        );
        setEditingId(blankFact.id);
        return;
      }
      setError("");
      setSubmitState("submitting");
      try {
        await submitGoalSetup({
          stage: "facts",
          title: bundle.title,
          goalSlug: bundle.goalSlug,
          facts: factsToSubmit,
        });
        setSubmitState("submitted");
        onSubmitted?.();
      } catch (error_) {
        setError(
          error_ instanceof Error ? error_.message : "Submission failed"
        );
        setSubmitState("error");
      }
    },
    [
      bundle.goalSlug,
      bundle.title,
      facts,
      onSubmitted,
      submitState,
      withOpenCommentDraft,
    ]
  );

  const handleSubmit = useCallback(() => {
    void submitFacts();
  }, [submitFacts]);

  const acceptAllFacts = useCallback(() => {
    setFacts((current) =>
      current.map((fact) => (fact.removed ? fact : { ...fact, accepted: true }))
    );
  }, []);

  const copyFactsJson = useCallback(() => {
    void copy(
      "facts-json",
      JSON.stringify(
        buildFactsCopyPayload(bundle, withOpenCommentDraft(facts)),
        null,
        2
      )
    );
  }, [bundle, copy, facts, withOpenCommentDraft]);

  const copyFactsMarkdown = useCallback(() => {
    void copy(
      "facts-markdown",
      formatFactsMarkdown(bundle, withOpenCommentDraft(facts))
    );
  }, [bundle, copy, facts, withOpenCommentDraft]);

  const handleSubmitRef = useRef(handleSubmit);
  React.useLayoutEffect(() => {
    handleSubmitRef.current = handleSubmit;
  });

  React.useImperativeHandle(
    ref,
    () => ({
      submit: () => {
        handleSubmitRef.current();
      },
    }),
    []
  );

  useEffect(() => {
    onActionStateChange?.({
      canSubmit: true,
      isSubmitting: submitState === "submitting",
      submitted: submitState === "submitted",
      submitLabel: "Submit Facts",
    });
  }, [onActionStateChange, submitState]);

  return (
    <section className="w-full">
      <div className="goal-shell">
        <header className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-muted-foreground text-[10px] font-medium tracking-[0.14em] uppercase">
              Fact review
            </div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <h1 className="text-foreground truncate text-lg leading-tight font-medium">
                {nonEmpty(bundle.title) ?? "Review the facts"}
              </h1>
              <button
                type="button"
                onClick={() => {
                  setShowHelp(true);
                }}
                className="text-muted-foreground hover:text-foreground shrink-0 text-[11px]"
              >
                help
              </button>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1">
              <GoalCopyButton
                onClick={copyFactsJson}
                copied={copied === "facts-json"}
                format="JSON"
                title="Copy all facts as raw JSON"
              />
              <GoalCopyButton
                onClick={copyFactsMarkdown}
                copied={copied === "facts-markdown"}
                format="Markdown"
                title="Copy all facts as markdown"
              />
              <GoalHeaderButton
                onClick={acceptAllFacts}
                disabled={
                  liveFacts.length === 0 || submitState === "submitting"
                }
                title="Accept every visible fact"
                className="text-success hover:bg-success/10 hover:text-success gap-1.5"
              >
                <Check className="h-3.5 w-3.5" />
                Accept all
              </GoalHeaderButton>
            </div>
            <div className="text-muted-foreground font-mono text-[11px]">
              {acceptedCount}/{liveFacts.length} accepted
            </div>
          </div>
        </header>

        <ConfirmDialog
          isOpen={showHelp}
          onClose={() => {
            setShowHelp(false);
          }}
          title="Fact actions"
          variant="info"
          wide
          confirmText="Got it"
          message={
            <div className="space-y-3">
              {FACTS_HELP_ITEMS.map((item) => (
                <div key={item.label} className="flex items-start gap-2.5">
                  <item.icon
                    className={cx("mt-0.5 h-4 w-4 shrink-0", item.color)}
                  />
                  <div>
                    <div className="text-foreground text-sm font-medium">
                      {item.label}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {item.description}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          }
        />

        {error && (
          <div className="border-destructive/30 bg-destructive/10 text-destructive mb-3 rounded-md border px-3 py-2 text-xs">
            {error}
          </div>
        )}

        {liveFacts.map((fact) => {
          const editing = editingId === fact.id;
          return (
            <div
              key={fact.id}
              className={cx(
                "goal-row flex items-center gap-2.5 px-3 py-2.5",
                fact.accepted && "answered"
              )}
            >
              <button
                type="button"
                onClick={() => {
                  updateFact(fact.id, { accepted: !fact.accepted });
                }}
                title={fact.accepted ? "Unaccept" : "Accept"}
                className="shrink-0"
              >
                <StatusDot complete={fact.accepted} />
              </button>

              <div className="min-w-0 flex-1">
                {editing ? (
                  <Textarea
                    value={fact.text}
                    onChange={(event) => {
                      updateFact(fact.id, { text: event.target.value });
                    }}
                    className="min-h-12"
                  />
                ) : (
                  <p className="text-foreground text-[13.5px] leading-snug">
                    {fact.text}
                  </p>
                )}
                {hasText(fact.comment) && (
                  <p className="text-muted-foreground mt-1.5 text-[12px] leading-snug">
                    {fact.comment}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    updateFact(fact.id, { accepted: !fact.accepted });
                  }}
                  title={fact.accepted ? "Unaccept" : "Accept"}
                  className={cx(
                    "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors",
                    fact.accepted
                      ? "bg-success/15 text-success"
                      : "text-muted-foreground hover:bg-success/10 hover:text-success"
                  )}
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(editing ? null : fact.id);
                  }}
                  title={editing ? "Done editing" : "Edit"}
                  className={cx(
                    "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors",
                    editing
                      ? "bg-primary/10 text-primary"
                      : "hover:bg-muted hover:text-foreground"
                  )}
                >
                  <Edit3 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    setCommentTarget({
                      id: fact.id,
                      anchor: event.currentTarget,
                    });
                  }}
                  title="Comment"
                  className={cx(
                    "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors",
                    hasText(fact.comment)
                      ? "bg-primary/10 text-primary"
                      : "hover:bg-muted hover:text-foreground"
                  )}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateFact(fact.id, {
                      automatedVerification: !fact.automatedVerification,
                    });
                  }}
                  title={
                    fact.automatedVerification
                      ? "Disable auto-verify"
                      : "Enable auto-verify"
                  }
                  className={cx(
                    "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors",
                    fact.automatedVerification
                      ? "bg-primary/10 text-primary"
                      : "hover:bg-muted hover:text-foreground"
                  )}
                >
                  <TestTube2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateFact(fact.id, { removed: true, accepted: false });
                  }}
                  title="Remove"
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}

        {liveFacts.length === 0 && (
          <div className="goal-row text-muted-foreground px-4 py-8 text-center text-sm">
            All facts have been removed.
          </div>
        )}
      </div>

      {commentingFact && (
        <CommentPopover
          key={commentingFact.id}
          anchorEl={commentingAnchor}
          contextText={commentingFact.text}
          isGlobal={false}
          initialText={commentingFact.comment ?? ""}
          draftKey={goalFactCommentDraftKey(bundle, commentingFact.id)}
          allowImages={false}
          allowEmptySubmit
          onDraftChange={(text) => {
            commentDrafts.current.set(commentingFact.id, text);
          }}
          onSubmit={(text) => {
            commentDrafts.current.delete(commentingFact.id);
            updateFact(commentingFact.id, { comment: text.trim() ? text : "" });
            setCommentTarget(null);
          }}
          onClose={() => {
            commentDrafts.current.delete(commentingFact.id);
            setCommentTarget(null);
          }}
        />
      )}
    </section>
  );
});
FactsSurface.displayName = "FactsSurface";

const GoalHeaderButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement>
> = ({ className, ...props }) => (
  <button
    type="button"
    className={cx(
      "inline-flex h-6 items-center rounded-md px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40",
      className
    )}
    {...props}
  />
);

const GoalCopyButton: React.FC<
  {
    copied: boolean;
    format: "JSON" | "Markdown";
  } & React.ButtonHTMLAttributes<HTMLButtonElement>
> = ({ copied, format, className, title, ...props }) => (
  <GoalHeaderButton
    className={cx(
      "gap-1.5 bg-muted/50 px-2.5",
      copied &&
        "bg-success/10 text-success hover:bg-success/10 hover:text-success",
      className
    )}
    title={copied ? `Copied ${format}` : title}
    aria-label={`Copy ${format}`}
    {...props}
  >
    {copied ? (
      <Check className="h-3.5 w-3.5" aria-hidden="true" />
    ) : (
      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
    )}
    <span>Copy {format}</span>
  </GoalHeaderButton>
);

const GoalShortcutPill: React.FC = () => (
  <output
    aria-label="Keyboard shortcuts"
    className="goal-shortcut-pill border-border/50 bg-popover/85 text-muted-foreground pointer-events-none fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-lg border px-3 py-1.5 text-[10px] shadow-xl backdrop-blur-md"
  >
    <kbd>tab</kbd>
    <span>next</span>
    <span className="text-muted-foreground/40">·</span>
    <span className="flex">
      <kbd>ctrl</kbd>
      <kbd>u</kbd>
    </span>
    <span>use rec</span>
    <span className="text-muted-foreground/40">·</span>
    <span className="flex">
      <kbd>ctrl</kbd>
      <kbd>k</kbd>
    </span>
    <span>skip</span>
    <span className="text-muted-foreground/40">·</span>
    <span className="flex">
      <kbd>ctrl</kbd>
      <kbd>j</kbd>
    </span>
    <span>note</span>
    <span className="text-muted-foreground/40">·</span>
    <span className="flex">
      <kbd>cmd</kbd>
      <kbd>enter</kbd>
    </span>
    <span>submit</span>
  </output>
);

const RecommendedBadge: React.FC<{ label: string }> = ({ label }) => (
  <span className="border-primary/25 bg-primary/10 text-primary inline-flex items-center self-start rounded-full border px-2 py-0.5 text-[11px] font-medium">
    {label}
  </span>
);

const StatusDot: React.FC<{ complete: boolean; skipped?: boolean }> = ({
  complete,
  skipped,
}) => {
  const stepColor = () => {
    if (complete) {
      return "bg-success text-success-foreground";
    }
    if (skipped === true) {
      return "bg-warning text-warning-foreground";
    }
    return "border-[1.5px] border-muted-foreground/30 bg-transparent";
  };
  return (
    <span
      aria-hidden="true"
      className={cx(
        "flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full transition-colors",
        stepColor()
      )}
    >
      {(complete || skipped === true) && (
        <Check className="h-2.5 w-2.5" strokeWidth={3} />
      )}
    </span>
  );
};

const hasAnswer = (
  question: GoalSetupQuestion,
  answer: GoalSetupQuestionAnswer
): boolean => {
  const text = buildAnswerText(question, answer);
  return text.trim().length > 0;
};

const buildAnswerText = (
  question: GoalSetupQuestion,
  answer: GoalSetupQuestionAnswer
): string => {
  const selectedLabels =
    nonEmpty(
      question.options
        ?.filter((option) => answer.selectedOptionIds.includes(option.id))
        .map((option) => option.label)
    ) ?? [];
  const freeText =
    (nonEmpty(question.answerMode) ?? "text") === "text"
      ? answer.answer.trim()
      : answer.customAnswer.trim();
  return [...selectedLabels, freeText].filter(Boolean).join("\n");
};

const buildInterviewCopyPayload = (
  bundle: GoalSetupInterviewBundle,
  answers: GoalSetupQuestionAnswer[]
) => ({
  stage: "interview",
  title: bundle.title,
  goalSlug: bundle.goalSlug,
  questions: bundle.questions,
  answers,
});

const buildFactsCopyPayload = (
  bundle: GoalSetupFactsBundle,
  facts: GoalSetupFactResult[]
) => ({
  stage: "facts",
  title: bundle.title,
  goalSlug: bundle.goalSlug,
  facts,
});

const formatInterviewMarkdown = (
  bundle: GoalSetupInterviewBundle,
  answers: GoalSetupQuestionAnswer[]
): string => {
  const answerById = new Map(
    answers.map((answer) => [answer.questionId, answer])
  );
  const lines = [
    `# ${nonEmpty(bundle.title) ?? "Goal interview"}`,
    "",
    "## Questions",
  ];

  for (const [index, question] of bundle.questions.entries()) {
    const answer = answerById.get(question.id);
    const answerText = answer?.answer?.trim() ?? "";
    const note = answer?.note?.trim() ?? "";
    const getStatus = () => {
      if (answer?.skipped === true) {
        return "skipped";
      }
      if (answer?.completed === true) {
        return "answered";
      }
      return "unanswered";
    };
    const status = getStatus();

    lines.push(
      "",
      `${index + 1}. ${question.prompt}`,
      `   - Status: ${status}`
    );

    if (hasText(question.description)) {
      lines.push(`   - Context: ${question.description}`);
    }

    if (hasText(question.recommendedAnswer)) {
      lines.push(
        "   - Recommended answer:",
        ...indentMarkdownBlock(question.recommendedAnswer, "     ")
      );
    }

    const appendOptions = () => {
      if (question.options && question.options.length > 0) {
        lines.push("   - Options:");
        for (const option of question.options) {
          const selected =
            answer?.selectedOptionIds.includes(option.id) ?? false;
          const recommended =
            question.recommendedOptionIds?.includes(option.id) ?? false;
          const description = hasText(option.description)
            ? ` - ${option.description}`
            : "";
          lines.push(
            `     - [${selected ? "x" : " "}] ${option.label}${recommended ? " (recommended)" : ""}${description}`
          );
        }
      }
    };
    appendOptions();

    lines.push(
      "   - Answer:",
      ...indentMarkdownBlock(answerText || "_No answer yet_", "     ")
    );

    if (note) {
      lines.push("   - Note:", ...indentMarkdownBlock(note, "     "));
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
};

const formatFactsMarkdown = (
  bundle: GoalSetupFactsBundle,
  facts: GoalSetupFactResult[]
): string => {
  const lines = [`# ${nonEmpty(bundle.title) ?? "Facts"}`, "", "## Facts"];

  if (facts.length === 0) {
    lines.push("", "No facts.");
    return `${lines.join("\n").trimEnd()}\n`;
  }

  for (const fact of facts) {
    const getStatus = () => {
      if (fact.removed) {
        return "removed";
      }
      if (fact.accepted) {
        return "accepted";
      }
      return "pending";
    };
    const status = getStatus();
    const checkbox = fact.accepted && !fact.removed ? "x" : " ";
    const factText = fact.removed ? `~~${fact.text}~~` : fact.text;
    const verification = `${fact.automatedVerification ? "yes" : "no"}${
      fact.recommendedAutomatedVerification === true ? " (recommended)" : ""
    }`;

    lines.push(
      "",
      `- [${checkbox}] ${factText}`,
      `  - Status: ${status}`,
      `  - Automated verification: ${verification}`
    );

    if (hasText(fact.comment?.trim())) {
      lines.push("  - Comment:", ...indentMarkdownBlock(fact.comment, "    "));
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
};

const indentMarkdownBlock = (text: string, prefix: string): string[] => {
  const trimmed = text.trim();
  if (!trimmed) {
    return [`${prefix}_None_`];
  }
  return trimmed.split(/\r?\n/u).map((line) => `${prefix}${line}`);
};

const goalFactCommentDraftKey = (
  bundle: GoalSetupFactsBundle,
  factId: string
): string => {
  const scope =
    nonEmpty(bundle.goalSlug) ?? nonEmpty(bundle.title) ?? "untitled-goal";
  return `goal-fact-${scope}-${factId}`;
};
