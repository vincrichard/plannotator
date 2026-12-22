import { hasText } from "./has-text";

export interface AnnotateFeedbackTarget {
  /** "Files" names every file of a review of several files. */
  fileHeader: "File" | "Folder" | "Files";
  filePath: string;
}

export interface AgentTerminalDeliveryRecord {
  terminalSessionId: number;
  feedbackKey: string;
  targetPath: string | null;
}

export interface TerminalAskPromptParams {
  scopedQuestion: string;
  documentPath: string;
  /** The reviewer's unsubmitted annotations as a plain list
   *  (`formatDraftAnnotationsForAsk`), only when the terminal agent has not
   *  seen this list yet; '' once to clear drafts it saw earlier. */
  draftAnnotations?: string | undefined;
  readableFilePath?: string | null | undefined;
  inlineDocument?:
    | {
        label: string;
        content: string;
      }
    | null
    | undefined;
}

export const textKey = (value: string): string => {
  const hash = new Uint32Array([0x81_1c_9d_c5]);
  for (let i = 0; i < value.length; i += 1) {
    // FNV-1a is defined here over UTF-16 units, including each half of a pair.
    Atomics.xor(hash, 0, value.slice(i, i + 1).codePointAt(0) ?? 0);
    hash[0] = Math.imul(hash[0] ?? 0, 0x01_00_01_93);
  }
  return `${value.length}:${(hash[0] ?? 0).toString(16).padStart(8, "0")}`;
};

export const buildAgentTerminalDeliveryRecord = (options: {
  terminalSessionId: number;
  feedback: string;
  targetPath?: string | null;
}): AgentTerminalDeliveryRecord => ({
  terminalSessionId: options.terminalSessionId,
  feedbackKey: textKey(options.feedback),
  targetPath: options.targetPath ?? null,
});

export const isMatchingAgentTerminalDelivery = (
  delivered: AgentTerminalDeliveryRecord | null,
  current: AgentTerminalDeliveryRecord | null
): boolean =>
  !!delivered &&
  !!current &&
  delivered.terminalSessionId === current.terminalSessionId &&
  delivered.feedbackKey === current.feedbackKey &&
  delivered.targetPath === current.targetPath;

export const shouldSendAgentTerminalFeedback = (
  delivered: AgentTerminalDeliveryRecord | null,
  current: AgentTerminalDeliveryRecord | null
): boolean => !isMatchingAgentTerminalDelivery(delivered, current);

// The terminal agent is the one the feedback is sent to, with its tools, so
// drafts reach it framed exactly as "Ask this session" frames them
// (SESSION_ASK_DRAFTS_* in packages/ai/session-bridge.ts; a test keeps the
// two equal), never as the submitted-feedback export (#1748).
export const ASK_DRAFTS_LABEL =
  "[Draft annotations the reviewer has not submitted yet. They are context for the question only. Do not act on them; the reviewer will send them when ready. This list replaces any draft list sent earlier.]";
export const ASK_DRAFTS_END = "[End of draft annotations]";
export const ASK_DRAFTS_CLEARED =
  "[The reviewer has no draft annotations now. Disregard any draft list sent earlier.]";

/** Text inside a draft list that reads like the end marker (same rule as
 *  the bridge's frame). */
const ASK_DRAFTS_END_LOOKALIKE =
  /\[\s*end\s+of\s+(?:the\s+)?draft\s+annotations?\b[^\]\n]*\]/giu;

const terminalDraftBlock = (draftAnnotations: string | undefined): string => {
  if (draftAnnotations === undefined) {
    return "";
  }
  const list = draftAnnotations
    .replaceAll(ASK_DRAFTS_END_LOOKALIKE, "(quoted: end of draft annotations)")
    .trim();
  return list
    ? [ASK_DRAFTS_LABEL, list, ASK_DRAFTS_END].join("\n")
    : ASK_DRAFTS_CLEARED;
};

export const buildTerminalAskPrompt = (
  params: TerminalAskPromptParams
): string => {
  const hasReadableFile = hasText(params.readableFilePath);
  const parts = [
    "# Plannotator Ask",
    hasReadableFile
      ? `Before answering, read this file from the current workspace: ${params.readableFilePath}. Use the selected/context text below to understand what the user is asking about.`
      : "No reliable workspace file is available for this question. Use the inline document/context below.",
    `Current document: ${params.documentPath}`,
    terminalDraftBlock(params.draftAnnotations),
    !hasReadableFile && hasText(params.inlineDocument?.content)
      ? `${params.inlineDocument.label}:\n\`\`\`\n${params.inlineDocument.content}\n\`\`\``
      : "",
    `Question:\n${params.scopedQuestion}`,
  ];
  return parts.filter(Boolean).join("\n\n");
};
