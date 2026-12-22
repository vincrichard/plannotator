import {
  indexQuestionBlocks,
  isQuestionDirectiveKind,
} from "@plannotator/core/question-block";
import type {
  IndexedQuestion,
  QuestionAnswer,
} from "@plannotator/core/question-block";
import React, { useMemo, useContext, createContext } from "react";

import type { Block } from "../types";
import {
  groupBlocks,
  computeListIndices,
  parseMarkdownToBlocks,
} from "../utils/parser";
import { renderedId, anonymous } from "../utils/render-block";
import { headingTag, nonEmpty } from "../utils/values";
import { AlertBlock } from "./blocks/alert-block";
import { Callout } from "./blocks/callout";
import { CodeBlock } from "./blocks/code-block";
import { HtmlBlock } from "./blocks/html-block";
import { MathBlock } from "./blocks/math-block";
import { QuestionCard } from "./blocks/question-card";
import type {
  QuestionBlockProps,
  QuestionContextProps,
} from "./blocks/question-card";
import { TableBlock } from "./blocks/table-block";
import { InlineMarkdown } from "./inline-markdown";
import { ListItemBody } from "./list-item-body";

/** A question block rendered outside a Viewer's document index (plan diff,
 *  other markdown surfaces): parsed alone, unnumbered. */
const standaloneQuestion = (block: Block): IndexedQuestion | undefined => {
  const [indexed] = indexQuestionBlocks([block]);
  return indexed ? { ...indexed, number: 0 } : undefined;
};

export const BlockRenderer: React.FC<{
  block: Block;
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  onToggleCheckbox?: ((blockId: string, checked: boolean) => void) | undefined;
  checkboxOverrides?: Map<string, boolean> | undefined;
  orderedIndex?: number | null | undefined;
  githubRepo?: string | undefined;
  repoHost?: string | undefined;
  headingAnchorId?: string | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
  /** `:::question` blocks: this block's entry in the document's question
   *  index (numbering, key, prompt line) and the document's question count.
   *  Absent, a question block is parsed on its own and shows no "N of M". */
  question?: IndexedQuestion | undefined;
  questionTotal?: number | undefined;
  /** The answer to draw (from the annotation carrying `questionAnswer`). */
  questionAnswer?: QuestionAnswer | undefined;
  /** Absent: question blocks render read-only. */
  onAnswerQuestion?:
    | ((blockId: string, answer: QuestionAnswer | null, key: string) => void)
    | undefined;
  /** Explicit save mode for question cards (see `QuestionBlock`). */
  onSaveQuestionAnswer?: QuestionBlockProps["onSaveAnswer"] | undefined;
  /** Label of the explicit-save-mode Save button (see `QuestionBlock`). */
  saveQuestionAnswerLabel?: QuestionBlockProps["saveLabel"] | undefined;
  /** Host actions in a question card's footer (see `QuestionBlock`). */
  renderQuestionFooter?: QuestionBlockProps["renderFooter"] | undefined;
  /** Whether answering this question records a decision (see `QuestionBlock`). */
  questionDecisionRecording?:
    | QuestionBlockProps["decisionRecording"]
    | undefined;
  /** `'any'` lets a question without a decision line carry the tag (see `QuestionBlock`). */
  questionDecisionScope?: QuestionBlockProps["decisionScope"] | undefined;
  /** Makes the "Records a decision" tag a toggle (see `QuestionBlock`). */
  onToggleQuestionDecisionRecording?:
    | QuestionBlockProps["onToggleDecisionRecording"]
    | undefined;
  /** Opens the host's decision card from the tag's words (see `QuestionBlock`). */
  onOpenQuestionDecision?: QuestionBlockProps["onOpenDecision"] | undefined;
  /** `'none'` hides the card's own status tag (see `QuestionBlock`). */
  questionStatusTag?: QuestionBlockProps["statusTag"] | undefined;
  /** The host's words for a question's status tag (see `QuestionBlock`). */
  questionStatusLabel?: QuestionBlockProps["statusLabel"] | undefined;
  /** Host content under a question's prompt (see `QuestionBlock`). */
  renderQuestionBelowPrompt?:
    | QuestionBlockProps["renderBelowPrompt"]
    | undefined;
}> = ({
  block,
  onOpenLinkedDoc,
  onOpenCodeFile,
  imageBaseDir,
  onImageClick,
  onToggleCheckbox,
  checkboxOverrides,
  orderedIndex,
  githubRepo,
  repoHost,
  headingAnchorId,
  onNavigateAnchor,
  question,
  questionTotal,
  questionAnswer,
  onAnswerQuestion,
  onSaveQuestionAnswer,
  saveQuestionAnswerLabel,
  renderQuestionFooter,
  questionDecisionRecording,
  questionDecisionScope,
  onToggleQuestionDecisionRecording,
  onOpenQuestionDecision,
  questionStatusTag,
  questionStatusLabel,
  renderQuestionBelowPrompt,
}) => {
  const renderListItem = () => {
    // 1.25rem per level
    const indent = (block.level ?? 0) * 1.25;
    const isCheckbox = block.checked !== undefined;
    const isChecked =
      checkboxOverrides?.has(block.id) === true
        ? checkboxOverrides.get(block.id)
        : block.checked;
    const isInteractive = isCheckbox && !!onToggleCheckbox;
    const textClass = `text-sm leading-relaxed ${isCheckbox && isChecked === true ? "text-muted-foreground line-through" : "text-foreground/90"}`;
    const inlineProps = {
      imageBaseDir,
      onImageClick,
      onOpenLinkedDoc,
      onOpenCodeFile,
      githubRepo,
      repoHost,
      onNavigateAnchor,
    };
    return (
      <div
        className="my-1.5 flex items-start gap-3"
        data-block-id={renderedId(block)}
        style={{ marginLeft: `${indent}rem` }}
      >
        <ListItemBody
          level={block.level ?? 0}
          ordered={block.ordered}
          orderedIndex={orderedIndex}
          checked={isChecked}
          interactive={isInteractive}
          onToggle={
            isInteractive
              ? () => {
                  onToggleCheckbox(block.id, isChecked !== true);
                }
              : undefined
          }
          textClassName={textClass}
          content={block.content}
          renderInline={(text) => (
            <InlineMarkdown {...inlineProps} text={text} />
          )}
        />
      </div>
    );
  };
  switch (block.type) {
    case "heading": {
      const styles =
        {
          1: "text-2xl font-bold mb-4 mt-6 first:mt-0 tracking-tight",
          2: "text-xl font-semibold mb-3 mt-8 text-foreground/90",
          3: "text-base font-semibold mb-2 mt-6 text-foreground/80",
        }[nonEmpty(block.level) ?? 1] ?? "text-base font-semibold mb-2 mt-4";
      return React.createElement(
        headingTag(nonEmpty(block.level) ?? 1),
        {
          id: headingAnchorId,
          className: styles,
          "data-block-id": renderedId(block),
          "data-block-type": "heading",
        },
        <InlineMarkdown
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          text={block.content}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          githubRepo={githubRepo}
          repoHost={repoHost}
          onNavigateAnchor={onNavigateAnchor}
        />
      );
    }

    case "blockquote": {
      if (block.alertKind) {
        return (
          <AlertBlock
            blockId={renderedId(block)}
            kind={block.alertKind}
            body={block.content}
            onOpenLinkedDoc={onOpenLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            githubRepo={githubRepo}
            repoHost={repoHost}
            onNavigateAnchor={onNavigateAnchor}
          />
        );
      }
      // One quote whatever it holds: its content is the quote's own markdown
      // (paragraphs, code fences, lists, nested quotes), see BlockquoteBlock.
      return (
        <BlockquoteBlock
          block={{ ...block, id: renderedId(block) }}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          githubRepo={githubRepo}
          repoHost={repoHost}
          onNavigateAnchor={onNavigateAnchor}
        />
      );
    }

    case "list-item": {
      return renderListItem();
    }
    case "code": {
      return <CodeBlock block={block} isHovered={false} />;
    }

    case "table": {
      return (
        <TableBlock
          block={block}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          githubRepo={githubRepo}
          repoHost={repoHost}
          onNavigateAnchor={onNavigateAnchor}
        />
      );
    }

    case "math": {
      return <MathBlock block={block} />;
    }

    case "hr": {
      return (
        <hr
          className="border-border/30 my-8"
          data-block-id={renderedId(block)}
        />
      );
    }

    case "html": {
      return (
        <HtmlBlock
          block={block}
          imageBaseDir={imageBaseDir}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          onNavigateAnchor={onNavigateAnchor}
        />
      );
    }

    case "directive": {
      const kind = nonEmpty(block.directiveKind) ?? "note";
      if (isQuestionDirectiveKind(kind)) {
        // An unparseable question (no prompt) falls through to the callout.
        const indexed = question ?? standaloneQuestion(block);
        if (indexed) {
          return (
            <QuestionBlock
              blockId={renderedId(block)}
              indexed={indexed}
              total={questionTotal ?? 0}
              answer={questionAnswer}
              onAnswer={onAnswerQuestion}
              onSaveAnswer={onSaveQuestionAnswer}
              saveLabel={saveQuestionAnswerLabel}
              renderFooter={renderQuestionFooter}
              decisionRecording={questionDecisionRecording}
              decisionScope={questionDecisionScope}
              onToggleDecisionRecording={onToggleQuestionDecisionRecording}
              onOpenDecision={onOpenQuestionDecision}
              statusTag={questionStatusTag}
              statusLabel={questionStatusLabel}
              renderBelowPrompt={renderQuestionBelowPrompt}
              onOpenLinkedDoc={onOpenLinkedDoc}
              onOpenCodeFile={onOpenCodeFile}
              imageBaseDir={imageBaseDir}
              onImageClick={onImageClick}
              githubRepo={githubRepo}
              repoHost={repoHost}
              onNavigateAnchor={onNavigateAnchor}
            />
          );
        }
      }
      return (
        <Callout
          blockId={renderedId(block)}
          kind={kind}
          body={block.content}
          containerClassName={`directive directive-${kind} my-4 px-4 py-3 rounded-md border`}
          blockType="directive"
          kindAttribute={kind}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          githubRepo={githubRepo}
          repoHost={repoHost}
          onNavigateAnchor={onNavigateAnchor}
        />
      );
    }

    case "paragraph": {
      return (
        <p
          className="text-foreground/90 mb-4 text-[15px] leading-relaxed"
          data-block-id={renderedId(block)}
        >
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={block.content}
            onOpenLinkedDoc={onOpenLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            githubRepo={githubRepo}
            repoHost={repoHost}
            onNavigateAnchor={onNavigateAnchor}
          />
        </p>
      );
    }
    default: {
      return null;
    }
  }
};

/** The quote's look. Shared by both render paths so they cannot drift. */
export const BLOCKQUOTE_CLASS_NAME =
  "border-l-2 border-primary/50 pl-4 my-4 text-muted-foreground italic";

/**
 * Spacing and tone for a quote whose content has block structure. A
 * stylesheet rather than Tailwind arbitrary variants for the reason
 * QuestionContext gives: no new utilities in every bundle that scans
 * `packages/ui/components`, and a host gets the rules without Tailwind setup.
 * Unlayered, so it outranks the inner renderers' own margins (a code block's
 * `my-5`, a nested quote's `my-4`): children sit flush with the bar's ends
 * and half a line apart, like the paragraphs of a prose quote.
 */
const QUOTE_BODY_CSS = `
.pn-quote-body > * { margin-top: 0; margin-bottom: 0; }
.pn-quote-body > * + * { margin-top: 0.5rem; }
.pn-quote-body pre, .pn-quote-body table { font-style: normal; }
.pn-quote-body [data-quote-list] span { color: inherit; }
`;

/** The quote's inner markdown, split the way the document is split. */
export const parseQuoteBody = (content: string): Block[] =>
  parseMarkdownToBlocks(content, { frontmatter: false });

/**
 * Whether a quote's inner blocks are only paragraphs. Such a quote renders
 * exactly as quotes always have (one `<p>` per paragraph, nothing else); any
 * other block (a code fence, a list, a nested quote, a table, a heading…)
 * takes the structured path.
 */
export const isProseQuote = (inner: readonly Block[]): boolean =>
  inner.every((block) => block.type === "paragraph");

/**
 * How deep quotes may nest before the rest renders as text. Each level is a
 * component and a parse of its own, so `>>>>…` thousands deep (a third-party
 * PR comment can hold anything) would otherwise overflow the stack and
 * unmount the tree. GitHub stops drawing distinct levels long before this.
 */
export const MAX_QUOTE_DEPTH = 12;

/** The number of quotes around the one rendering (0 at the top). */
const QuoteDepthContext = createContext(0);

export interface BlockquoteBlockProps {
  block: Omit<Block, "id"> & { id?: string | undefined };
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  githubRepo?: string | undefined;
  repoHost?: string | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
}

/**
 * A (non-alert) blockquote: one `<blockquote>` with one bar, carrying the
 * block's id, whatever its content holds.
 *
 * The inner blocks belong to the quote. They render through the document's
 * own renderers but carry no `data-block-id`, so a selection, a pinpoint, a
 * restore or an export inside them resolves to the quote block (the
 * QuestionContext rule). A `:::question` written inside a quote is not a
 * question block (`findQuestionBlocks` agrees): it renders as a callout.
 */
export const BlockquoteBlock: React.FC<BlockquoteBlockProps> = ({
  block,
  ...inlineProps
}) => {
  const depth = useContext(QuoteDepthContext);
  // Past the cap the content is not parsed again: it renders as prose text,
  // its remaining `>` markers included.
  const atCap = depth + 1 >= MAX_QUOTE_DEPTH;
  const inner = useMemo(
    () => (atCap ? [] : parseQuoteBody(block.content)),
    [atCap, block.content]
  );

  if (atCap || isProseQuote(inner)) {
    // The prose quote, unchanged: split on blank-line paragraph breaks so
    // `> a\n>\n> b` renders as two <p> children. Lines are trimmed as the
    // parser used to trim them, so the text is what it always was.
    const paragraphs = block.content
      .split("\n")
      .map((line) => line.trim())
      .join("\n")
      .split(/\n\n+/u);
    return (
      <blockquote className={BLOCKQUOTE_CLASS_NAME} data-block-id={block.id}>
        {paragraphs.map((para, i) => (
          <p key={i} className={i > 0 ? "mt-2" : ""}>
            <InlineMarkdown text={para} {...inlineProps} />
          </p>
        ))}
      </blockquote>
    );
  }

  return (
    <blockquote
      className={`${BLOCKQUOTE_CLASS_NAME} pn-quote-body`}
      data-block-id={block.id}
    >
      {/* React hoists this into <head> once for every quote. */}
      <style href="plannotator-quote-body" precedence="default">
        {QUOTE_BODY_CSS}
      </style>
      <QuoteDepthContext.Provider value={depth + 1}>
        <QuoteBody inner={inner} {...inlineProps} />
      </QuoteDepthContext.Provider>
    </blockquote>
  );
};

const QuoteBody: React.FC<
  Omit<BlockquoteBlockProps, "block"> & { inner: Block[] }
> = ({ inner, ...inlineProps }) => (
  <>
    {groupBlocks(inner).map((group, i) => {
      if (group.type === "list-group") {
        const indices = computeListIndices(group.blocks);
        return (
          <div key={`l-${i}`} data-quote-list="">
            {group.blocks.map((block, j) => (
              <BlockRenderer
                key={j}
                block={anonymous(block)}
                orderedIndex={indices[j]}
                {...inlineProps}
              />
            ))}
          </div>
        );
      }
      const { block } = group;
      if (block.type === "paragraph") {
        // The prose quote's paragraph, so text reads the same with or
        // without a fence beside it.
        return (
          <p key={`b-${i}`}>
            <InlineMarkdown text={block.content} {...inlineProps} />
          </p>
        );
      }
      if (
        block.type === "directive" &&
        isQuestionDirectiveKind(block.directiveKind)
      ) {
        const kind = block.directiveKind || "note";
        return (
          <Callout
            key={`b-${i}`}
            blockId={undefined}
            kind={kind}
            body={block.content}
            containerClassName={`directive directive-${kind} my-4 px-4 py-3 rounded-md border`}
            blockType="directive"
            kindAttribute={kind}
            {...inlineProps}
          />
        );
      }
      return (
        <BlockRenderer
          key={`b-${i}`}
          block={anonymous(block)}
          {...inlineProps}
        />
      );
    })}
  </>
);
/**
 * The document renderers at the card's scale and tone. A stylesheet rather
 * than Tailwind arbitrary variants on purpose: those would add utilities to
 * every bundle whose Tailwind scans `packages/ui/components` (the guides.show
 * viewer among them, which never renders a question card), and a host gets
 * these rules without any Tailwind setup. Unlayered, so it outranks the
 * renderers' utility classes.
 */
const QUESTION_CONTEXT_CSS = `
.question-context > * { margin-top: 0.5rem; margin-bottom: 0.5rem; }
.question-context > :first-child { margin-top: 0; }
.question-context > :last-child { margin-bottom: 0; }
.question-context p, .question-context .text-sm { font-size: 13px; line-height: 1.5; }
.question-context p, .question-context [data-question-context-list] span { color: inherit; }
.question-context h1, .question-context h2, .question-context h3 { margin: 0.75rem 0 0.25rem; font-size: 14px; }
.question-context h3 { font-size: 13.5px; }
`;

/**
 * A question card's context, rendered as the document renders markdown: the
 * same block parser and the same block renderers, so a table, a list, a code
 * fence, a quote or an image in the context looks the way it does in the
 * document instead of collapsing into one paragraph.
 *
 * The blocks belong to the card: they carry no `data-block-id` of their own,
 * so a selection or pinpoint inside them resolves to the card (and its
 * `data-question-part="context"` part), never to a block id that also names a
 * real document block. The card sets the scale: muted 13px prose, tight
 * spacing.
 */
export const QuestionContext: React.FC<QuestionContextProps> = ({
  id,
  markdown,
  ...inlineProps
}) => {
  const groups = useMemo(
    (): ({ list: Block[]; indices: (number | null)[] } | { block: Block })[] =>
      groupBlocks(parseMarkdownToBlocks(markdown, { frontmatter: false })).map(
        (group) =>
          group.type === "list-group"
            ? {
                list: group.blocks.map(anonymous),
                indices: computeListIndices(group.blocks),
              }
            : { block: anonymous(group.block) }
      ),
    [markdown]
  );

  return (
    <div
      id={id}
      className="question-context text-muted-foreground mt-1 text-[13px] leading-normal"
      data-question-part="context"
    >
      {/* React hoists this into <head> once for every card. */}
      <style href="plannotator-question-context" precedence="default">
        {QUESTION_CONTEXT_CSS}
      </style>
      {groups.map((group, i) =>
        "list" in group ? (
          <div key={`l-${i}`} data-question-context-list="">
            {group.list.map((block, j) => (
              <BlockRenderer
                key={j}
                block={block}
                orderedIndex={group.indices[j]}
                {...inlineProps}
              />
            ))}
          </div>
        ) : (
          <BlockRenderer key={`b-${i}`} block={group.block} {...inlineProps} />
        )
      )}
    </div>
  );
};
export const QuestionBlock: React.FC<QuestionBlockProps> = (props) => (
  <QuestionCard {...props} QuestionContext={QuestionContext} />
);
