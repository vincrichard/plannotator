import type { PRMetadata } from "@plannotator/shared/pr-types";
import { AgentsTab } from "@plannotator/ui/components/agents-tab";
import type {
  AgentLaunchParams,
  AgentLaunchResult,
} from "@plannotator/ui/components/agents-tab";
import type { SessionAskAction } from "@plannotator/ui/components/ai/session-ask-notice";
import { DecisionNoteField } from "@plannotator/ui/components/decision-control";
import { EditorAnnotationCard } from "@plannotator/ui/components/editor-annotation-card";
import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { Button } from "@plannotator/ui/components/ui/button";
import { useComposerDraftState } from "@plannotator/ui/hooks/use-composer-draft-state";
import { useDismissablePopover } from "@plannotator/ui/hooks/use-dismissable-popover";
import type {
  CodeAnnotation,
  CodeAnnotationScope,
  EditorAnnotation,
  Annotation,
  CommentAnnotation,
  AgentJobInfo,
  AgentCapabilities,
} from "@plannotator/ui/types";
import type { AIProviderOption } from "@plannotator/ui/utils/ai-provider";
import { copyTextToClipboard } from "@plannotator/ui/utils/clipboard";
import React, { useRef, useState } from "react";

import type { AIChatEntry, PendingPermission } from "../hooks/use-ai-chat";
import { useReviewDiscussions } from "../hooks/use-review-discussions";
import type { DiffFile } from "../types";
import { commentCopyText } from "../utils/annotation-display";
import {
  artifactAnchorLabel,
  artifactAnnotationQuote,
} from "../utils/artifact-annotations";
import { detectLanguage } from "../utils/detect-language";
import { renderInlineMarkdown } from "../utils/render-inline-markdown";
import { noop, defined, hasNumber, runAsync, hasText } from "../utils/values";
import { AITab } from "./ai-tab";
import { CommentActions } from "./comment-actions";
import { CommentMeta } from "./comment-meta";
import { FileNameChip } from "./file-name-chip";
import { HighlightedCode } from "./highlighted-code";
import { ReviewDiscussionsTab } from "./review-discussion-thread";
import { SelectableCard } from "./selectable-card";

export type ReviewSidebarTab = "annotations" | "ai" | "agents";

interface ReviewSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  presentation?: "panel" | "overlay" | undefined;
  activeTab: ReviewSidebarTab;
  annotations: CodeAnnotation[];
  files: DiffFile[];
  selectedAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  /** Sidebar row click → select AND scroll the diff to the comment. */
  onNavigateToAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  /** Edit an annotation's text from its sidebar card. Offered only on
   *  outdated comments (#1590), which are not drawn on the diff and so have
   *  no inline editor. */
  onEditAnnotationText?: ((id: string, text: string) => void) | undefined;
  /** "+ General comment": commit a durable scope:'general' review-level
   *  comment to the session (spec §3.3). When present, the affordance renders
   *  in the General section header AND in the all-empty state — the state it
   *  is most useful in. */
  onAddGeneralComment?: ((text: string) => void) | undefined;
  feedbackMarkdown?: string | undefined;
  width?: number | undefined;
  editorAnnotations?: EditorAnnotation[] | undefined;
  onDeleteEditorAnnotation?: ((id: string) => void) | undefined;
  // PR description prose annotations (comment-only) — shown in their own group.
  descriptionAnnotations?: Annotation[] | undefined;
  selectedDescriptionAnnotationId?: string | null | undefined;
  onSelectDescriptionAnnotation?: ((id: string | null) => void) | undefined;
  onDeleteDescriptionAnnotation?: ((id: string) => void) | undefined;
  // PR comment annotations (notes on a whole comment) — own group.
  commentAnnotations?: CommentAnnotation[] | undefined;
  selectedCommentAnnotationId?: string | null | undefined;
  onSelectCommentAnnotation?: ((id: string | null) => void) | undefined;
  onDeleteCommentAnnotation?: ((id: string) => void) | undefined;
  prMetadata?: PRMetadata | null | undefined;
  // AI props
  aiAvailable?: boolean | undefined;
  aiMessages?: AIChatEntry[] | undefined;
  isAICreatingSession?: boolean | undefined;
  isAIStreaming?: boolean | undefined;
  onAIStop?: (() => void) | undefined;
  onScrollToAILines?:
    | ((
        filePath: string,
        lineStart: number,
        lineEnd: number,
        side: "old" | "new",
        fileOccurrence?: number
      ) => void)
    | undefined;
  activeFilePath?: string | undefined;
  scrollToQuestionId?: string | null | undefined;
  onAskGeneral?: ((question: string) => void) | undefined;
  aiPermissionRequests?: PendingPermission[] | undefined;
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
  // Agent props
  agentJobs?: AgentJobInfo[] | undefined;
  agentCapabilities?: AgentCapabilities | null | undefined;
  onAgentLaunch?:
    | ((
        params: AgentLaunchParams
      ) => AgentLaunchResult | Promise<AgentLaunchResult>)
    | undefined;
  onAgentKillJob?: ((id: string) => void) | undefined;
  onAgentKillAll?: (() => void) | undefined;
  externalAnnotations?: { source?: string }[] | undefined;
  onOpenJobDetail?: ((jobId: string) => void) | undefined;
  onOpenGuide?: ((jobId: string) => void) | undefined;
  /** Pass-through to AgentsTab — gates the sidebar's Guided Review mode on
   *  file availability, mirroring the header's hasSearchableFiles gate on
   *  the "Guide" badge/shortcut (see app.tsx). */
  guideLaunchable?: boolean | undefined;
  /** Pass-through to AgentsTab — gates each guide job card's "Open guide"
   *  action on whether that job belongs to the current review context. */
  canOpenGuideJob?:
    | ((job: import("@plannotator/ui/types").AgentJobInfo) => boolean)
    | undefined;
}

const SuggestionPreview: React.FC<{
  code: string;
  originalCode?: string | undefined;
  language?: string | undefined;
}> = ({ code, originalCode, language }) => {
  const diffStats = hasText(originalCode)
    ? {
        removed: originalCode.split("\n").length,
        added: code.split("\n").length,
      }
    : null;

  return (
    <div className="suggestion-block compact">
      <div className="suggestion-block-header">
        <svg
          className="h-2.5 w-2.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M4 6h16M4 12h16m-7 6h7"
          />
        </svg>
        Suggestion
        {diffStats && (
          <span className="ml-auto font-mono text-[9px]">
            <span style={{ color: "var(--success)" }}>+{diffStats.added}</span>{" "}
            <span style={{ color: "var(--destructive)" }}>
              -{diffStats.removed}
            </span>
          </span>
        )}
      </div>
      <pre className="suggestion-block-code">
        <HighlightedCode code={code} language={language} />
      </pre>
    </div>
  );
};

/**
 * "+ General comment" — the human producer for a durable review-level comment
 * (the sole producer before this was Call Flow). The SAME button renders in
 * both placements (General section header, all-empty state); the composer is
 * the shared `DecisionNoteField` in a small anchored popover — the third
 * consumer of the note field, which is why it is a separate export from
 * `DecisionControl`.
 *
 * Fully controlled: `open`/`text` live in ReviewSidebar, shared by both
 * placements, so the draft survives a dismissal (outside click / Escape), a
 * placement flip (an external annotation arriving over SSE mid-sentence
 * unmounts the empty-state instance and mounts the section-header one), and a
 * tab switch. Only a commit clears it; collapsing the sidebar discards it
 * (accepted). An empty commit never fires the callback — it refocuses the
 * field, the same contract as the decision composers.
 */
const GeneralCommentComposer: React.FC<{
  onAdd: (text: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  text: string;
  onTextChange: (text: string) => void;
  /** Popover alignment relative to the button: section header anchors right,
   *  the centered empty-state button anchors center. */
  align: "right" | "center";
  /** The sidebar panel's width when it is a fixed-width panel; undefined in
   *  the full-screen overlay presentation (the 100vw class guard covers it). */
  panelWidth?: number | undefined;
  touchTarget?: boolean | undefined;
}> = ({
  onAdd,
  open,
  onOpenChange,
  text,
  onTextChange,
  align,
  panelWidth,
  touchTarget,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useDismissablePopover({
    enabled: open,
    ref,
    onDismiss: () => {
      onOpenChange(false);
    },
  });

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      ref.current
        ?.querySelector<HTMLTextAreaElement>("[data-decision-note-input]")
        ?.focus();
      return;
    }
    onAdd(trimmed);
    onTextChange("");
    onOpenChange(false);
  };

  // Width clamp — the popover lives inside OverlayScrollArea (overflow-x
  // hidden) in a panel the user can persist anywhere in 200-600px, so an
  // unclamped w-64 (256px) clips unrecoverably below ~276px. Cap it to the
  // panel width minus 32px. Geometry at the extremes: the section-header
  // anchor's right edge sits 24px in from the panel's right (p-2 + p-2 + px-2
  // nesting), so at 200px the clamped 168px popover's left edge lands at
  // 200-24-168 = 8px; the empty-state anchor is panel-centered, 100±84 =
  // 16..184px. At 288px the clamp equals w-64 (256px, left edge 8px); wider
  // panels keep the 256px cap. Inline style so it tracks live resizes.
  const clampStyle =
    panelWidth === undefined ? undefined : { maxWidth: panelWidth - 32 };

  return (
    <div
      ref={ref}
      className="relative"
      data-review-general-composer={open ? "open" : "closed"}
    >
      <button
        type="button"
        data-pn-touch-target={touchTarget === true || undefined}
        data-add-general-comment
        onClick={() => {
          onOpenChange(!open);
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Add a review-level comment"
        className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors"
      >
        + General comment
      </button>
      {open && (
        <div
          className={`border-border bg-popover absolute top-full z-30 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-lg border p-2 shadow-xl ${
            align === "right" ? "right-0" : "left-1/2 -translate-x-1/2"
          }`}
          style={clampStyle}
        >
          <DecisionNoteField
            text={text}
            onTextChange={onTextChange}
            onSubmit={submit}
            onCancel={() => {
              onOpenChange(false);
            }}
            placeholder="Add a general comment..."
          />
          <div className="mt-2 flex items-center justify-end gap-2">
            <Button
              size="xs"
              data-general-comment-add
              onClick={submit}
              title="Add the comment to this review"
            >
              Add comment
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

const SCOPE_ORDER = { general: 0, file: 1, line: 2 } as const;

const getAnnotationScope = (annotation: CodeAnnotation): CodeAnnotationScope =>
  annotation.scope ?? "line";

const compareCodeAnnotations = (
  a: CodeAnnotation,
  b: CodeAnnotation
): number => {
  const aScope = getAnnotationScope(a);
  const bScope = getAnnotationScope(b);

  if (aScope !== bScope) {
    return SCOPE_ORDER[aScope] - SCOPE_ORDER[bScope];
  }

  return aScope === "line"
    ? a.lineStart - b.lineStart
    : b.createdAt - a.createdAt;
};

const emptyAiPermissionRequests: never[] = [];
const emptyAiMessages: never[] = [];
const renderProseAnnotationCard = (opts: {
  id: string;
  label: string;
  quote?: string | undefined;
  quoteClamp?: string | undefined;
  note?: string | undefined;
  author?: string | undefined;
  createdAt: number;
  source?: string | undefined;
  isSelected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) => {
  const {
    id,
    label,
    quote,
    quoteClamp = "line-clamp-2",
    note,
    author,
    createdAt,
    source,
    isSelected,
    onSelect,
    onDelete,
  } = opts;
  return (
    <SelectableCard
      actionLabel="Select comment"
      key={id}
      onClick={onSelect}
      className={`group relative cursor-pointer rounded border p-2.5 transition-colors duration-150 ${
        isSelected
          ? "bg-primary/5 border-primary/30"
          : "hover:bg-muted/30 border-transparent"
      }`}
    >
      <CommentMeta
        leading={
          <span className="bg-primary/10 text-primary rounded px-1.5 py-0.5 text-[9px] font-semibold tracking-wider uppercase">
            {label}
          </span>
        }
        source={source}
        author={author}
        createdAt={createdAt}
      />
      {hasText(quote) && (
        <div
          className={`border-border/40 text-muted-foreground/80 mt-1 mb-1 border-l-2 pl-1.5 text-[11px] italic ${quoteClamp}`}
        >
          {quote}
        </div>
      )}
      {hasText(note) && (
        <div className="text-foreground/80 review-comment-markdown line-clamp-2 text-xs">
          {renderInlineMarkdown(note)}
        </div>
      )}
      <CommentActions
        copyText={hasText(note) ? note : undefined}
        onDelete={onDelete}
      />
    </SelectableCard>
  );
};

const getReviewSidebarDefaults = ({
  presentation = "panel",
  aiMessages = emptyAiMessages,
  isAICreatingSession = false,
  isAIStreaming = false,
  aiPermissionRequests = emptyAiPermissionRequests,
}: ReviewSidebarProps) => ({
  presentation,
  aiMessages,
  isAICreatingSession,
  isAIStreaming,
  aiPermissionRequests,
});

export const ReviewSidebar: React.FC<ReviewSidebarProps> = (props) => {
  const {
    isOpen,
    onClose,
    activeTab,
    annotations,
    selectedAnnotationId,
    onNavigateToAnnotation,
    onDeleteAnnotation,
    onEditAnnotationText,
    onAddGeneralComment,
    feedbackMarkdown,
    width,
    editorAnnotations,
    onDeleteEditorAnnotation,
    descriptionAnnotations,
    selectedDescriptionAnnotationId,
    onSelectDescriptionAnnotation,
    onDeleteDescriptionAnnotation,
    commentAnnotations,
    selectedCommentAnnotationId,
    onSelectCommentAnnotation,
    onDeleteCommentAnnotation,
    onAIStop,
    onScrollToAILines,
    activeFilePath,
    scrollToQuestionId,
    onAskGeneral,
    onRespondToPermission,
    aiProviders,
    aiConfig,
    onAIConfigChange,
    hasAISession,
    onSessionAskAction,
    askSessionSetupHint,
    agentJobs,
    agentCapabilities,
    onAgentLaunch,
    onAgentKillJob,
    onAgentKillAll,
    externalAnnotations,
    onOpenJobDetail,
    onOpenGuide,
    guideLaunchable,
    canOpenGuideJob,
  } = props;
  const {
    presentation,
    aiMessages,
    isAICreatingSession,
    isAIStreaming,
    aiPermissionRequests,
  } = getReviewSidebarDefaults(props);
  const discussions = useReviewDiscussions();
  const resolveTotalCount = () =>
    annotations.length +
    (editorAnnotations?.length ?? 0) +
    (descriptionAnnotations?.length ?? 0) +
    (commentAnnotations?.length ?? 0);
  const totalCount = resolveTotalCount();
  const [copied, setCopied] = useState(false);
  // General-comment composer state lives HERE, not in GeneralCommentComposer:
  // the two placements (empty state vs section header) are different branches,
  // so a totalCount 0→1 flip mid-sentence (an external annotation arriving
  // over SSE) or a tab switch unmounts the instance — parent state keeps the
  // draft and open popover across both. Collapsing the sidebar unmounts this
  // component and discards the draft (accepted).
  const [generalComposerOpen, setGeneralComposerOpen] = useState(false);
  // Inline editor for an outdated comment's text (the only cards editable here).
  const [editingOutdated, setEditingOutdated] = useComposerDraftState<{
    id: string;
    draft: string;
  } | null>("outdated-edit", null);
  const [generalDraft, setGeneralDraft] = useComposerDraftState(
    "sidebar-general",
    ""
  );
  // Available panel width for the popover clamp; the overlay presentation is
  // full-screen, where the 100vw class guard applies instead.
  const resolveGeneralComposerPanelWidth = () =>
    presentation === "overlay" ? undefined : (width ?? 288);
  const generalComposerPanelWidth = resolveGeneralComposerPanelWidth();

  const handleQuickCopy = async () => {
    if (!hasText(feedbackMarkdown)) {
      return;
    }
    if (await copyTextToClipboard(feedbackMarkdown)) {
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } else {
      console.error("Failed to copy");
    }
  };

  // Split out general (review-level) comments — they belong to no file — then
  // group the rest by file, optionally by PR first.
  const { generalAnnotations, groupedAnnotations, prGroups, isMultiPR } =
    React.useMemo(() => {
      const general: CodeAnnotation[] = [];
      const placed: CodeAnnotation[] = [];
      for (const ann of annotations) {
        if ((ann.scope ?? "line") === "general") {
          general.push(ann);
        } else {
          placed.push(ann);
        }
      }
      general.sort((a, b) => b.createdAt - a.createdAt);

      const prUrls = new Set(placed.map((a) => a.prUrl).filter(Boolean));
      const multiPR = prUrls.size > 1;

      const grouped = new Map<string, CodeAnnotation[]>();
      for (const ann of placed) {
        const existing = grouped.get(ann.filePath) ?? [];
        existing.push(ann);
        grouped.set(ann.filePath, existing);
      }
      for (const [, anns] of grouped) {
        anns.sort(compareCodeAnnotations);
      }

      let prs: Map<string, Map<string, CodeAnnotation[]>> | null = null;
      if (multiPR) {
        prs = new Map();
        for (const ann of placed) {
          const prKey = ann.prUrl ?? "_none";
          if (!prs.has(prKey)) {
            prs.set(prKey, new Map());
          }
          const fileMap = defined(prs.get(prKey));
          const existing = fileMap.get(ann.filePath) ?? [];
          existing.push(ann);
          fileMap.set(ann.filePath, existing);
        }
        for (const fileMap of prs.values()) {
          for (const anns of fileMap.values()) {
            anns.sort(compareCodeAnnotations);
          }
        }
      }

      return {
        generalAnnotations: general,
        groupedAnnotations: grouped,
        prGroups: prs,
        isMultiPR: multiPR,
      };
    }, [annotations]);

  if (!isOpen) {
    return null;
  }

  const saveOutdatedEdit = () => {
    if (!editingOutdated) {
      return;
    }
    const trimmed = editingOutdated.draft.trim();
    const current = annotations.find((a) => a.id === editingOutdated.id);
    if (trimmed && current && trimmed !== (current.text ?? "")) {
      onEditAnnotationText?.(editingOutdated.id, trimmed);
    }
    setEditingOutdated(null);
  };

  const renderAnnotationCard = (annotation: CodeAnnotation) => {
    const isSelected = selectedAnnotationId === annotation.id;
    const scope = getAnnotationScope(annotation);
    const isFileScope = scope === "file";
    const isGeneralScope = scope === "general";
    const renderLeading = () => {
      if (isGeneralScope && hasNumber(annotation.callFlowTargets?.length)) {
        return (
          <span className="bg-primary/10 text-primary rounded px-1.5 py-0.5 text-[9px] font-semibold tracking-wider uppercase">
            flow · {annotation.callFlowTargets.length}{" "}
            {annotation.callFlowTargets.length === 1 ? "step" : "steps"}
          </span>
        );
      }

      if (isGeneralScope) {
        return (
          <span className="bg-primary/10 text-primary rounded px-1.5 py-0.5 text-[9px] font-semibold tracking-wider uppercase">
            general
          </span>
        );
      }

      if (isFileScope) {
        return (
          <span className="inline-flex items-center gap-1.5">
            <FileNameChip path={annotation.filePath} />
            {annotation.markdownPreview && (
              <span
                data-annotation-markdown-preview=""
                className="bg-primary/10 text-primary rounded px-1.5 py-0.5 text-[9px] font-semibold tracking-wider uppercase"
                title="Made in the rendered Markdown (Changes or Read)"
              >
                rendered
              </span>
            )}
            {hasNumber(annotation.callFlowTargets?.length) ? (
              <span className="text-primary/80 text-[9px]">
                flow · {annotation.callFlowTargets.length}{" "}
                {annotation.callFlowTargets.length === 1 ? "step" : "steps"}
              </span>
            ) : null}
          </span>
        );
      }

      return (
        <span className="text-muted-foreground font-mono text-[10px]">
          {hasNumber(annotation.callFlowTargets?.length) ? (
            <span className="text-primary/80 mr-1">
              flow · {annotation.callFlowTargets.length}{" "}
              {annotation.callFlowTargets.length === 1 ? "step" : "steps"} ·
            </span>
          ) : null}
          {annotation.lineStart === annotation.lineEnd
            ? `L${annotation.lineStart}`
            : `L${annotation.lineStart}-${annotation.lineEnd}`}
          {hasText(annotation.tokenText) && (
            <span className="text-primary/70 ml-1">{`\`${annotation.tokenText.length > 30 ? `${annotation.tokenText.slice(0, 27)}...` : annotation.tokenText}\``}</span>
          )}
          {annotation.outdated === true && (
            <span
              data-annotation-outdated="true"
              className="bg-muted text-muted-foreground ml-1.5 rounded px-1.5 py-0.5 font-sans text-[9px] font-medium"
              title="The code changed after this comment was written; its line numbers refer to an earlier version"
            >
              Outdated
            </span>
          )}
        </span>
      );
    };
    return (
      <SelectableCard
        actionLabel="Select comment"
        key={annotation.id}
        onClick={() => {
          onNavigateToAnnotation(annotation.id);
        }}
        className={`group relative cursor-pointer rounded border p-2.5 transition-colors duration-150 ${
          isSelected
            ? "bg-primary/5 border-primary/30"
            : "hover:bg-muted/30 border-transparent"
        }`}
      >
        <CommentMeta
          leading={renderLeading()}
          conventionalLabel={annotation.conventionalLabel}
          decorations={annotation.decorations}
          reviewProfileLabel={annotation.reviewProfileLabel}
          source={annotation.source}
          author={annotation.author}
          createdAt={annotation.createdAt}
        />
        {annotation.markdownPreview && (
          <div className="border-border/40 text-muted-foreground/80 mt-1 mb-1 line-clamp-2 border-l-2 pl-1.5 text-[11px] italic">
            {annotation.markdownPreview.originalText}
          </div>
        )}
        {editingOutdated?.id === annotation.id ? (
          <div
            role="presentation"
            className="mt-1"
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <textarea
              autoFocus
              aria-label="Edit comment"
              value={editingOutdated.draft}
              onChange={(e) => {
                setEditingOutdated({
                  id: annotation.id,
                  draft: e.target.value,
                });
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setEditingOutdated(null);
                } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  saveOutdatedEdit();
                }
              }}
              className="border-border bg-background focus:ring-primary/40 min-h-[64px] w-full resize-y rounded border p-2 text-xs leading-relaxed focus:ring-1 focus:outline-none"
            />
            <div className="mt-1 flex items-center justify-end gap-2">
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground hover:bg-muted rounded px-2 py-1 text-xs"
                onClick={() => {
                  setEditingOutdated(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="bg-primary/15 text-primary hover:bg-primary/25 rounded px-2 py-1 text-xs"
                onClick={saveOutdatedEdit}
              >
                Save
              </button>
            </div>
          </div>
        ) : (
          hasText(annotation.text) && (
            <div className="text-foreground/80 review-comment-markdown line-clamp-2 text-xs">
              {renderInlineMarkdown(annotation.text)}
            </div>
          )
        )}
        {hasText(annotation.suggestedCode) && !isGeneralScope && (
          <div className="mt-1.5">
            <SuggestionPreview
              code={annotation.suggestedCode}
              originalCode={annotation.originalCode}
              language={detectLanguage(annotation.filePath)}
            />
          </div>
        )}
        {editingOutdated?.id !== annotation.id && (
          <CommentActions
            onEdit={
              annotation.outdated === true && onEditAnnotationText
                ? () => {
                    setEditingOutdated({
                      id: annotation.id,
                      draft: annotation.text ?? "",
                    });
                  }
                : undefined
            }
            copyText={
              hasText(annotation.text)
                ? commentCopyText(annotation, scope)
                : undefined
            }
            onDelete={() => {
              onDeleteAnnotation(annotation.id);
            }}
          />
        )}
      </SelectableCard>
    );
  };

  // Prose annotations on the PR description — comment-only, anchored to selected
  // text (no file/line). Mirrors renderAnnotationCard for visual consistency.
  // Shared card shell for prose annotations (PR description + PR comment): a
  // scope label, the quoted source text, the reviewer's note, select + delete.
  // Thin per-type call sites below map their fields onto it.

  const renderDescriptionAnnotationCard = (annotation: Annotation) =>
    renderProseAnnotationCard({
      id: annotation.id,
      label: annotation.artifact
        ? `${annotation.artifact.artifactKind} · ${artifactAnchorLabel(annotation.artifact.anchor)}`
        : "PR description",
      quote: annotation.artifact
        ? artifactAnnotationQuote(annotation.artifact)
        : annotation.originalText,
      quoteClamp: "line-clamp-1",
      note: annotation.text,
      author: annotation.author,
      createdAt: annotation.createdA,
      source: annotation.source,
      isSelected: selectedDescriptionAnnotationId === annotation.id,
      onSelect: () => onSelectDescriptionAnnotation?.(annotation.id),
      onDelete: () => onDeleteDescriptionAnnotation?.(annotation.id),
    });

  const renderCommentAnnotationCard = (annotation: CommentAnnotation) =>
    renderProseAnnotationCard({
      id: annotation.id,
      label: annotation.artifact
        ? `${annotation.artifact.artifactKind} · ${artifactAnchorLabel(annotation.artifact.anchor)}`
        : "PR comment",
      quote: annotation.artifact
        ? artifactAnnotationQuote(annotation.artifact)
        : annotation.commentBody,
      note: annotation.text,
      author: annotation.commentAuthor,
      createdAt: annotation.createdAt,
      isSelected: selectedCommentAnnotationId === annotation.id,
      onSelect: () => onSelectCommentAnnotation?.(annotation.id),
      onDelete: () => onDeleteCommentAnnotation?.(annotation.id),
    });

  const renderGeneralCommentComposer = () =>
    totalCount === 0 ? (
      <div className="flex h-40 flex-col items-center justify-center px-4 text-center">
        <div className="bg-muted/50 mb-3 flex h-10 w-10 items-center justify-center rounded-full">
          <svg
            className="text-muted-foreground h-5 w-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"
            />
          </svg>
        </div>
        <p className="text-muted-foreground text-xs">
          {presentation === "overlay"
            ? "Tap a line to add an annotation"
            : "Click on lines to add annotations"}
        </p>
        {onAddGeneralComment && (
          <div className="mt-3">
            <GeneralCommentComposer
              onAdd={onAddGeneralComment}
              open={generalComposerOpen}
              onOpenChange={setGeneralComposerOpen}
              text={generalDraft}
              onTextChange={setGeneralDraft}
              align="center"
              panelWidth={generalComposerPanelWidth}
              touchTarget={presentation === "overlay"}
            />
          </div>
        )}
      </div>
    ) : (
      <div className="space-y-4 p-2">
        {(generalAnnotations.length > 0 || onAddGeneralComment) && (
          <div>
            {/* z above the file/PR sticky headers (z-10/z-20) so the
                          anchored composer popover is never painted under a
                          later section's header. */}
            <div className="bg-background/95 sticky top-0 z-[25] flex items-center justify-between gap-2 px-2 py-1 backdrop-blur-sm">
              <span className="text-muted-foreground text-xs font-medium">
                General
              </span>
              {onAddGeneralComment && (
                <GeneralCommentComposer
                  onAdd={onAddGeneralComment}
                  open={generalComposerOpen}
                  onOpenChange={setGeneralComposerOpen}
                  text={generalDraft}
                  onTextChange={setGeneralDraft}
                  align="right"
                  panelWidth={generalComposerPanelWidth}
                  touchTarget={presentation === "overlay"}
                />
              )}
            </div>
            {generalAnnotations.length > 0 && (
              <div className="space-y-1">
                {generalAnnotations.map((annotation) =>
                  renderAnnotationCard(annotation)
                )}
              </div>
            )}
          </div>
        )}
        {isMultiPR && prGroups
          ? [...prGroups.entries()].map(([prUrl, fileMap]) => {
              const sample = fileMap.values().next().value?.[0];
              const prLabel =
                prUrl === "_none"
                  ? "Local Changes"
                  : `${hasText(sample?.prRepo) ? sample.prRepo : ""}#${sample?.prNumber ?? "?"} ${sample?.prTitle ?? ""}`;
              return (
                <div key={prUrl}>
                  <div className="bg-background/95 text-accent/80 border-border/30 sticky top-0 z-20 mb-1 border-b px-2 py-1.5 text-[10px] font-medium backdrop-blur-sm">
                    {prLabel}
                  </div>
                  <div className="space-y-4">
                    {[...fileMap.entries()].map(
                      ([filePath, fileAnnotations]) => (
                        <div key={filePath}>
                          <div className="bg-background/95 text-muted-foreground sticky top-7 z-10 truncate px-2 py-1 font-mono text-xs backdrop-blur-sm">
                            {filePath.split("/").pop()}
                          </div>
                          <div className="space-y-1">
                            {fileAnnotations.map((annotation) =>
                              renderAnnotationCard(annotation)
                            )}
                          </div>
                        </div>
                      )
                    )}
                  </div>
                </div>
              );
            })
          : [...groupedAnnotations.entries()].map(
              ([filePath, fileAnnotations]) => (
                <div key={filePath}>
                  <div className="bg-background/95 text-muted-foreground sticky top-0 z-10 truncate px-2 py-1 font-mono text-xs backdrop-blur-sm">
                    {filePath.split("/").pop()}
                  </div>
                  <div className="space-y-1">
                    {fileAnnotations.map((annotation) =>
                      renderAnnotationCard(annotation)
                    )}
                  </div>
                </div>
              )
            )}
      </div>
    );
  const renderReviewDiscussionsTab = () =>
    activeTab === "ai" &&
    (discussions?.supported === true ? (
      <ReviewDiscussionsTab
        {...(onScrollToAILines === undefined
          ? {}
          : { onNavigate: onScrollToAILines })}
      />
    ) : (
      <AITab
        messages={aiMessages}
        isCreatingSession={isAICreatingSession}
        isStreaming={isAIStreaming}
        activeFilePath={activeFilePath}
        scrollToQuestionId={scrollToQuestionId}
        onScrollToLines={onScrollToAILines ?? noop}
        onAskGeneral={onAskGeneral}
        onStop={onAIStop}
        permissionRequests={aiPermissionRequests}
        onRespondToPermission={onRespondToPermission}
        aiProviders={aiProviders}
        aiConfig={aiConfig}
        onAIConfigChange={onAIConfigChange}
        hasAISession={hasAISession}
        onSessionAskAction={onSessionAskAction}
        askSessionSetupHint={askSessionSetupHint}
      />
    ));
  const renderAgentsTab = () =>
    activeTab === "agents" && (
      <AgentsTab
        jobs={agentJobs ?? []}
        capabilities={agentCapabilities ?? null}
        onLaunch={onAgentLaunch ?? (() => null)}
        onKillJob={onAgentKillJob ?? noop}
        onKillAll={onAgentKillAll ?? noop}
        externalAnnotations={externalAnnotations ?? []}
        {...(onOpenJobDetail === undefined ? {} : { onOpenJobDetail })}
        {...(onOpenGuide === undefined ? {} : { onOpenGuide })}
        {...(guideLaunchable === undefined ? {} : { guideLaunchable })}
        {...(canOpenGuideJob === undefined ? {} : { canOpenGuideJob })}
      />
    );
  const renderActiveTab = () =>
    activeTab === "annotations" &&
    hasText(feedbackMarkdown) &&
    totalCount > 0 && (
      <div className="border-border/50 border-t p-2">
        <button
          type="button"
          data-pn-touch-target={presentation === "overlay" || undefined}
          onClick={runAsync(handleQuickCopy)}
          className="text-muted-foreground hover:text-foreground hover:bg-muted/50 flex w-full items-center justify-center gap-2 rounded px-3 py-2 text-xs font-medium transition-all"
        >
          {copied ? (
            <>
              <svg
                className="text-success h-3.5 w-3.5"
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
              Copied
            </>
          ) : (
            <>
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
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
              Copy Feedback
            </>
          )}
        </button>
      </div>
    );
  const resolveStyle = () =>
    presentation === "overlay" ? undefined : { width: width ?? 288 };
  const renderOverlayScrollArea = () => (
    <OverlayScrollArea className="min-h-0 flex-1">
      {/* Annotations tab */}
      {activeTab === "annotations" && (
        <div className="space-y-1.5 p-2">
          {renderGeneralCommentComposer()}

          {/* Editor annotations (VS Code) */}
          {editorAnnotations && editorAnnotations.length > 0 && (
            <>
              {annotations.length > 0 && (
                <div className="flex items-center gap-2 pt-2 pb-1">
                  <div className="border-border/30 flex-1 border-t" />
                  <span className="text-muted-foreground/60 text-[9px] font-semibold tracking-wider uppercase">
                    Editor
                  </span>
                  <div className="border-border/30 flex-1 border-t" />
                </div>
              )}
              {editorAnnotations.map((ann) => (
                <EditorAnnotationCard
                  key={ann.id}
                  annotation={ann}
                  variant="code-review"
                  onDelete={() => onDeleteEditorAnnotation?.(ann.id)}
                />
              ))}
            </>
          )}

          {/* PR description annotations */}
          {descriptionAnnotations && descriptionAnnotations.length > 0 && (
            <>
              {(annotations.length > 0 ||
                (editorAnnotations?.length ?? 0) > 0) && (
                <div className="flex items-center gap-2 pt-2 pb-1">
                  <div className="border-border/30 flex-1 border-t" />
                  <span className="text-muted-foreground/60 text-[9px] font-semibold tracking-wider uppercase">
                    PR description
                  </span>
                  <div className="border-border/30 flex-1 border-t" />
                </div>
              )}
              <div className="space-y-1">
                {descriptionAnnotations.map(renderDescriptionAnnotationCard)}
              </div>
            </>
          )}

          {/* PR comment annotations */}
          {commentAnnotations && commentAnnotations.length > 0 && (
            <>
              {(annotations.length > 0 ||
                (editorAnnotations?.length ?? 0) > 0 ||
                (descriptionAnnotations?.length ?? 0) > 0) && (
                <div className="flex items-center gap-2 pt-2 pb-1">
                  <div className="border-border/30 flex-1 border-t" />
                  <span className="text-muted-foreground/60 text-[9px] font-semibold tracking-wider uppercase">
                    PR comments
                  </span>
                  <div className="border-border/30 flex-1 border-t" />
                </div>
              )}
              <div className="space-y-1">
                {commentAnnotations.map(renderCommentAnnotationCard)}
              </div>
            </>
          )}
        </div>
      )}

      {/* AI tab */}
      {renderReviewDiscussionsTab()}

      {/* Agents tab */}
      {renderAgentsTab()}
    </OverlayScrollArea>
  );
  return (
    <aside
      data-pn-review-transient-overlay={presentation === "overlay" || undefined}
      role={presentation === "overlay" ? "dialog" : undefined}
      aria-label={presentation === "overlay" ? "Review sidebar" : undefined}
      className={
        presentation === "overlay"
          ? "bg-background absolute inset-0 z-40 flex min-w-0 flex-col"
          : "border-border/50 bg-card/30 flex flex-shrink-0 flex-col border-l backdrop-blur-sm"
      }
      style={resolveStyle()}
    >
      {/* Header */}
      <div
        className={`border-border/50 flex items-center border-b px-3 ${presentation === "overlay" ? "min-h-[52px]" : ""}`}
        style={
          presentation === "overlay"
            ? undefined
            : { height: "var(--panel-header-h)" }
        }
      >
        <div className="flex w-full min-w-0 items-center gap-2">
          <h2 className="text-muted-foreground truncate text-xs font-semibold tracking-wider uppercase">
            {(() => {
              if (activeTab === "annotations") {
                return "Annotations";
              }

              if (activeTab === "ai") {
                if (discussions?.supported === true) {
                  return "Discussions";
                }

                return "AI";
              }

              return "Review Agents";
            })()}
          </h2>
          {activeTab === "annotations" && totalCount > 0 && (
            <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px]">
              {totalCount}
            </span>
          )}
          {activeTab === "agents" && (agentJobs?.length ?? 0) > 0 && (
            <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px]">
              {defined(agentJobs).length}
            </span>
          )}
          {activeTab === "ai" && aiMessages.length > 0 && (
            <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px]">
              {aiMessages.length}
            </span>
          )}
          {presentation === "overlay" && (
            <button
              data-pn-touch-target
              data-pn-touch-target-icon
              autoFocus
              type="button"
              onClick={onClose}
              className="text-muted-foreground hover:bg-muted hover:text-foreground ml-auto inline-flex shrink-0 items-center justify-center rounded-md"
              aria-label="Close review sidebar"
            >
              <svg
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.25}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      {renderOverlayScrollArea()}

      {/* Quick Copy Footer — annotations tab only */}
      {renderActiveTab()}
    </aside>
  );
};
