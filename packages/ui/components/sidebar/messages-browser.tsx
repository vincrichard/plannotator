import React from "react";
/**
 * MessagesBrowser — Sidebar list of recent assistant messages.
 *
 * Used by annotate-last. Lets the user pick which assistant message to
 * annotate when the newest transcript entry isn't the one they intended
 * (e.g., after `/rewind`).
 */

import { hasText } from "../../utils/values";

export interface PickerMessage {
  messageId: string;
  text: string;
  timestamp?: string;
}

interface MessagesBrowserProps {
  messages: PickerMessage[];
  selectedMessageId: string | null;
  onSelect: (messageId: string) => void;
  annotationCounts?: Map<string, number> | undefined;
}

// Hard cap for browsers where line-clamp is unavailable, and to avoid huge sidebar text nodes.
const PREVIEW_MAX_CHARS = 140;

const previewText = (text: string): string => {
  const normalized = text.replaceAll(/\s+/gu, " ").trim();
  return normalized.length > PREVIEW_MAX_CHARS
    ? `${normalized.slice(0, PREVIEW_MAX_CHARS).trimEnd()}…`
    : normalized;
};

const formatTimestamp = (ts?: string): string | null => {
  if (!hasText(ts)) {
    return null;
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) {
    return null;
  }
  return d.toLocaleString([], {
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  });
};

export const MessagesBrowser: React.FC<MessagesBrowserProps> = ({
  messages,
  selectedMessageId,
  onSelect,
  annotationCounts,
}) => {
  if (messages.length === 0) {
    return (
      <div className="text-muted-foreground p-4 text-center text-xs">
        No recent assistant messages found.
      </div>
    );
  }

  return (
    <div className="p-2">
      <div className="text-muted-foreground px-2 pt-1 pb-2 text-[10px] font-medium tracking-wider uppercase">
        Recent messages — newest first
      </div>
      <div className="space-y-0.5">
        {messages.map((msg, idx) => {
          const isSelected = msg.messageId === selectedMessageId;
          const isDefault = idx === 0;
          const ts = formatTimestamp(msg.timestamp);
          const annotationCount = annotationCounts?.get(msg.messageId) ?? 0;
          return (
            <button
              type="button"
              key={msg.messageId}
              onClick={() => {
                onSelect(msg.messageId);
              }}
              className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors ${
                isSelected
                  ? "bg-primary/10 text-primary border-primary/30 border"
                  : "text-foreground hover:bg-muted/50 border border-transparent"
              }`}
            >
              <span className="text-muted-foreground w-8 shrink-0 pt-0.5 text-right font-mono text-[10px]">
                #{idx + 1}
                {isDefault ? " ★" : ""}
              </span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 leading-snug">
                  {previewText(msg.text)}
                </span>
                {hasText(ts) && (
                  <span className="text-muted-foreground mt-0.5 block text-[10px]">
                    {ts}
                  </span>
                )}
              </span>
              {annotationCount > 0 && (
                <span
                  className="bg-primary/10 text-primary border-primary/30 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border px-1 text-[10px] font-semibold"
                  title={`${annotationCount} annotation${annotationCount === 1 ? "" : "s"}`}
                >
                  {annotationCount}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
