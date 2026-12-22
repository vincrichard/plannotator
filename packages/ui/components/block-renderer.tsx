import {
  indexQuestionBlocks,
  isQuestionDirectiveKind,
} from "@plannotator/core/question-block";
import type {
  IndexedQuestion,
  QuestionAnswer,
} from "@plannotator/core/question-block";
import React from "react";

import type { Block } from "../types";
import { AlertBlock } from "./blocks/alert-block";
import { BlockquoteBlock } from "./blocks/blockquote-block";
import { Callout } from "./blocks/callout";
import { CodeBlock } from "./blocks/code-block";
import { HtmlBlock } from "./blocks/html-block";
import { MathBlock } from "./blocks/math-block";
import { QuestionBlock } from "./blocks/question-block";
import type { QuestionBlockProps } from "./blocks/question-block";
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
  switch (block.type) {
    case "heading": {
      const Tag = `h${block.level || 1}` as React.ElementType;
      const styles =
        {
          1: "text-2xl font-bold mb-4 mt-6 first:mt-0 tracking-tight",
          2: "text-xl font-semibold mb-3 mt-8 text-foreground/90",
          3: "text-base font-semibold mb-2 mt-6 text-foreground/80",
        }[block.level || 1] || "text-base font-semibold mb-2 mt-4";
      return (
        <Tag
          id={headingAnchorId}
          className={styles}
          data-block-id={block.id}
          data-block-type="heading"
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
        </Tag>
      );
    }

    case "blockquote": {
      if (block.alertKind) {
        return (
          <AlertBlock
            blockId={block.id}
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
          block={block}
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
      // 1.25rem per level
      const indent = (block.level || 0) * 1.25;
      const isCheckbox = block.checked !== undefined;
      const isChecked = checkboxOverrides?.has(block.id)
        ? checkboxOverrides.get(block.id)
        : block.checked;
      const isInteractive = isCheckbox && !!onToggleCheckbox;
      const textClass = `text-sm leading-relaxed ${isCheckbox && isChecked ? "text-muted-foreground line-through" : "text-foreground/90"}`;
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
          data-block-id={block.id}
          style={{ marginLeft: `${indent}rem` }}
        >
          <ListItemBody
            level={block.level || 0}
            ordered={block.ordered}
            orderedIndex={orderedIndex}
            checked={isChecked}
            interactive={isInteractive}
            onToggle={
              isInteractive
                ? () => {
                    onToggleCheckbox(block.id, !isChecked);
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
      return <hr className="border-border/30 my-8" data-block-id={block.id} />;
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
      const kind = block.directiveKind || "note";
      if (isQuestionDirectiveKind(kind)) {
        // An unparseable question (no prompt) falls through to the callout.
        const indexed = question ?? standaloneQuestion(block);
        if (indexed) {
          return (
            <QuestionBlock
              blockId={block.id}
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
          blockId={block.id}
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

    default: {
      return (
        <p
          className="text-foreground/90 mb-4 text-[15px] leading-relaxed"
          data-block-id={block.id}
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
  }
};
