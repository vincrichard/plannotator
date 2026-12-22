import type {
  CodeAnnotationType,
  ConventionalDecoration,
  ConventionalLabel,
  TokenAnnotationMeta,
} from "@plannotator/ui/types";
import React, { useMemo, useCallback, useRef } from "react";

import type {
  LineAnnotationComposeRequest,
  ReviewState,
} from "../dock/review-state-context";
import type { AIChatEntry } from "../hooks/use-ai-chat";
import { useOnChange } from "../hooks/use-on-change";
import type { DiffFile } from "../types";
import { ToolbarHost } from "./toolbar-host";
import type { ToolbarHostHandle } from "./toolbar-host";

interface ExternalLineAnnotationComposerProps {
  readonly request: LineAnnotationComposeRequest;
  readonly file: DiffFile;
  readonly onLineSelection: ReviewState["onLineSelection"];
  readonly onAddAnnotationForFile: ReviewState["onAddAnnotationForFile"];
  readonly onEditAnnotation: ReviewState["onEditAnnotation"];
  readonly aiAvailable: boolean;
  readonly onAskAIForFile: ReviewState["onAskAIForFile"];
  readonly isAILoading: boolean;
  readonly onViewAIResponse: ReviewState["onViewAIResponse"];
  readonly aiHistoryMessages: AIChatEntry[];
}

/**
 * Hosts the ordinary code-review ToolbarHost for a source selection made on a
 * non-diff surface. The resulting annotation follows the exact same draft,
 * sidebar, feedback-export, and hosted-review path as a Pierre line selection.
 */
export const ExternalLineAnnotationComposer = ({
  request,
  file,
  onLineSelection,
  onAddAnnotationForFile,
  onEditAnnotation,
  aiAvailable,
  onAskAIForFile,
  isAILoading,
  onViewAIResponse,
  aiHistoryMessages,
}: ExternalLineAnnotationComposerProps) => {
  const toolbarRef = useRef<ToolbarHostHandle>(null);

  useOnChange(
    useMemo(() => [request.id, request.range], [request.id, request.range]),
    () => {
      toolbarRef.current?.openLineAnnotation(request.range);
    }
  );

  const addAnnotation = useCallback(
    (
      type: CodeAnnotationType,
      text?: string,
      suggestedCode?: string,
      originalCode?: string,
      conventionalLabel?: ConventionalLabel,
      decorations?: ConventionalDecoration[],
      tokenMeta?: TokenAnnotationMeta
    ) => {
      onAddAnnotationForFile(
        file.path,
        type,
        text,
        suggestedCode,
        originalCode,
        conventionalLabel,
        decorations,
        tokenMeta
      );
    },
    [file.path, onAddAnnotationForFile]
  );

  const askAI = useCallback(
    (question: string): Promise<boolean | undefined> | undefined =>
      onAskAIForFile(file.path, question),
    [file.path, onAskAIForFile]
  );

  return (
    <ToolbarHost
      ref={toolbarRef}
      patch={file.patch}
      filePath={file.path}
      isFocused
      onLineSelection={onLineSelection}
      onAddAnnotation={addAnnotation}
      onEditAnnotation={onEditAnnotation}
      aiAvailable={aiAvailable}
      onAskAI={askAI}
      isAILoading={isAILoading}
      onViewAIResponse={onViewAIResponse}
      aiHistoryMessages={aiHistoryMessages}
    />
  );
};
