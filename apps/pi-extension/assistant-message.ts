import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { hasText } from "./values.ts";

interface AssistantTextBlock {
  type?: string;
  text?: string;
}

interface AssistantMessageLike {
  role?: unknown;
  content?: unknown;
}

interface SessionEntryLike {
  id: string;
  type: string;
  timestamp?: unknown;
  message?: AssistantMessageLike;
}

export interface LastAssistantMessageSnapshot {
  entryId: string;
  text: string;
}

export interface RecentAssistantMessage {
  messageId: string;
  text: string;
  timestamp?: string;
}

// Pi's SDK currently types `SessionEntryBase.timestamp` as `string`, but the
// picker contract everywhere else is ISO and we don't want a silent drift if
// that ever changes. Accept string/number(ms)/Date; drop anything else.
const normalizeTimestamp = (value: unknown): string | undefined => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
};

const isAssistantMessage = (
  message: AssistantMessageLike
): message is { role: "assistant"; content: AssistantTextBlock[] } =>
  message.role === "assistant" && Array.isArray(message.content);

const getTextContent = (message: { content: AssistantTextBlock[] }): string =>
  message.content
    .filter(
      (block): block is { type: "text"; text: string } => block.type === "text"
    )
    .map((block) => block.text)
    .join("\n");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const getAssistantMessageText = (message: unknown): string | null => {
  if (!isRecord(message)) {
    return null;
  }
  const candidate = { role: message.role, content: message.content };
  if (!isAssistantMessage(candidate)) {
    return null;
  }
  const text = getTextContent(candidate);
  return text.trim() ? text : null;
};

const getCurrentBranch = (ctx: ExtensionContext): SessionEntryLike[] =>
  ctx.sessionManager.getBranch();

/**
 * True for the assistant message that holds the tool call `toolCallId`. Pi
 * saves an assistant message at message_end, BEFORE its tool calls run, so
 * while the `plannotator` tool runs `last`, the newest assistant message is the
 * one calling it ("Opening it in Plannotator now."), not the answer the user
 * means; the tool skips it.
 */
export const isAssistantEntryForToolCall = (
  entry: { message?: unknown },
  toolCallId: string
): boolean => {
  const { message } = entry;
  if (
    !isRecord(message) ||
    message.role !== "assistant" ||
    !Array.isArray(message.content)
  ) {
    return false;
  }
  return message.content.some(
    (block: unknown) =>
      isRecord(block) && block.type === "toolCall" && block.id === toolCallId
  );
};

/** Entries the last-message lookups skip (see `isAssistantEntryForToolCall`). */
export type AssistantEntryFilter = (entry: {
  id: string;
  message?: unknown;
}) => boolean;

export const getLastAssistantMessageSnapshot = (
  ctx: ExtensionContext,
  skip?: AssistantEntryFilter
): LastAssistantMessageSnapshot | null => {
  // "Last" means the active conversation branch, not the newest message anywhere
  // in the append-only session file.
  const branch = getCurrentBranch(ctx);
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (!entry || skip?.(entry) === true) {
      continue;
    }
    if (entry.type === "message" && entry.message) {
      const text = getAssistantMessageText(entry.message);
      if (hasText(text)) {
        return { entryId: entry.id, text };
      }
    }
  }
  return null;
};

export const getLastAssistantMessageText = (
  ctx: ExtensionContext
): string | null => getLastAssistantMessageSnapshot(ctx)?.text ?? null;

export const findAssistantMessageByEntryId = (
  ctx: ExtensionContext,
  entryId: string
): LastAssistantMessageSnapshot | null => {
  const branch = getCurrentBranch(ctx);
  for (const entry of branch) {
    if (entry.id !== entryId || entry.type !== "message" || !entry.message) {
      continue;
    }
    const text = getAssistantMessageText(entry.message);
    if (hasText(text)) {
      return { entryId: entry.id, text };
    }
  }
  return null;
};

export const getRecentAssistantMessages = (
  ctx: ExtensionContext,
  limit: number,
  skip?: AssistantEntryFilter
): RecentAssistantMessage[] => {
  const branch = getCurrentBranch(ctx);
  const out: RecentAssistantMessage[] = [];
  for (let i = branch.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const entry = branch[i];
    if (!entry || entry.type !== "message" || !entry.message) {
      continue;
    }
    if (skip?.(entry) === true) {
      continue;
    }
    const text = getAssistantMessageText(entry.message);
    if (!hasText(text)) {
      continue;
    }
    const timestamp = normalizeTimestamp(entry.timestamp);
    out.push({
      messageId: entry.id,
      text,
      ...(timestamp === undefined ? {} : { timestamp }),
    });
  }
  return out;
};

export const hasSessionMovedPastEntry = (
  ctx: ExtensionContext,
  entryId: string
): boolean => {
  if (!ctx.isIdle()) {
    return true;
  }

  const branch = getCurrentBranch(ctx);
  const index = branch.findIndex((entry) => entry.id === entryId);
  if (index === -1) {
    return true;
  }

  return branch.slice(index + 1).some((entry) => entry.type === "message");
};
